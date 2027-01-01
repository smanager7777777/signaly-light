package com.signaly.svet;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * Телефон спрашивает ноутбук: текст фразы → приказ свету; ответ помощника → звук его голоса (say.js). Ноутбук сам подключается к телефону (windows/link.js) и ждёт —
 * поэтому Windows ничего не спрашивает про брандмауэр. Только домашняя сеть.
 * GET /voice/next?pc=имя&can=llm,say — до 25 с ждёт фразу: 200 {id, q} или 204; POST /voice/answer {id, a}.
 * Пути /game/… — пульт мастера (GameLink).
 * Пути /music/… — треки на разбор (MusicLink): та же дверь, от «Моделей голоса» не зависит.
 */
public class VoiceLink {

    /** Разбор музыки на ноутбуке; null — путей /music/ нет. */
    volatile MusicLink music = null;

    /** Пульт мастера (игровой режим); null — путей /game/ нет. */
    volatile GameLink game = null;

    private static class Ask {
        int id;
        String q;
        final LinkedBlockingQueue<String> a = new LinkedBlockingQueue<>(1);
    }

    private final LinkedBlockingQueue<Ask> queue = new LinkedBlockingQueue<>();
    private volatile Ask cur = null;
    private volatile ServerSocket server = null;
    private volatile int waiting = 0, last = 0;
    private volatile long seen = 0;
    private volatile String pc = "", can = "llm"; // прежние версии ноутбука умеют только понимать фразы

    /** Постоянный порт: ноутбук находит телефон и перебором адресов, когда роутер не пропускает mDNS (windows/link.js, PORT). */
    static final int PORT = 47812;

    public synchronized int start() throws IOException {
        return start(PORT);
    }

    synchronized int start(int port) throws IOException {
        if (server != null) return server.getLocalPort();
        ServerSocket t0 = new ServerSocket();
        t0.setReuseAddress(true);
        try { t0.bind(new InetSocketAddress(port), 16); } catch (IOException e) { // занят — любой другой, остаётся mDNS
            t0.close();
            t0 = new ServerSocket();
            t0.bind(new InetSocketAddress(0), 16);
        }
        final ServerSocket s = t0;
        server = s;
        Thread t = new Thread(() -> {
            while (server == s) try {
                final Socket c = s.accept();
                Thread w = new Thread(() -> serve(c), "svet-link");
                w.setDaemon(true);
                w.start();
            } catch (IOException e) { if (server != s) return; }
        }, "svet-link-accept");
        t.setDaemon(true);
        t.start();
        return s.getLocalPort();
    }

    public synchronized void stop() {
        ServerSocket s = server;
        server = null;
        if (s != null) try { s.close(); } catch (IOException e) { /* уже закрыт */ }
    }

    /** Ноутбук ждёт фразу прямо сейчас, думает над ней (беседа — до минуты) или только что ждал и подключается снова. */
    public boolean on() {
        return waiting > 0 || cur != null || System.currentTimeMillis() - seen < 2500;
    }

    public String name() {
        return pc;
    }

    public String can() {
        return can;
    }

    private static String arg(String path, String key) throws IOException {
        int i = path.indexOf("&" + key + "=");
        if (i < 0) i = path.indexOf("?" + key + "=");
        return i < 0 ? null : URLDecoder.decode(path.substring(i + key.length() + 2).split("&")[0], "UTF-8");
    }

    /** Фраза → ответ ноутбука (JSON) или исключение. */
    public synchronized String ask(String q, int ms) throws Exception {
        Ask a = new Ask();
        a.id = ++last;
        a.q = q;
        cur = a;
        queue.clear();
        queue.add(a);
        try {
            String r = a.a.poll(ms, TimeUnit.MILLISECONDS);
            if (r == null) throw new IOException("ноутбук не ответил");
            return r;
        } finally {
            queue.remove(a);
            cur = null;
        }
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c; (c = in.read()) != '\n'; ) {
            if (c < 0) throw new IOException("обрыв");
            if (c != '\r') b.write(c);
            if (b.size() > 4096) throw new IOException("длинный заголовок");
        }
        return new String(b.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private static void reply(OutputStream out, int code, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        out.write(("HTTP/1.1 " + code + " X\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        out.write(b);
        out.flush();
    }

    private void serve(Socket c) {
        try (Socket s = c) {
            InetAddress from = s.getInetAddress();
            if (!from.isSiteLocalAddress() && !from.isLoopbackAddress()) return; // только домашняя сеть
            s.setSoTimeout(10000);
            s.setTcpNoDelay(true);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();
            String[] r = line(in).split(" ");
            int len = 0;
            boolean ours = false;
            for (String h; !(h = line(in)).isEmpty(); ) {
                if (h.toLowerCase().startsWith("content-length:")) len = Integer.parseInt(h.substring(15).trim());
                if (h.toLowerCase().startsWith("x-svet:")) ours = true; // страница из браузера такой заголовок без спроса не пошлёт
            }
            MusicLink m = music;
            if (m != null && ours && r.length > 1 && r[1].startsWith("/music/")) {
                m.serve(r[0], r[1], len, in, out);
                return;
            }
            GameLink g = game;
            if (g != null && ours && r.length > 1 && r[1].startsWith("/game/")) {
                g.serve(r[0], r[1], len, in, out);
                return;
            }
            if (r.length > 1 && r[0].equals("GET") && r[1].startsWith("/voice/next")) {
                String n = arg(r[1], "pc"), c1 = arg(r[1], "can");
                if (n != null) pc = n;
                can = c1 == null ? "llm" : c1;
                Ask a;
                synchronized (queue) { waiting++; }
                try { a = queue.poll(25, TimeUnit.SECONDS); } finally { synchronized (queue) { waiting--; } seen = System.currentTimeMillis(); }
                if (a == null) reply(out, 204, "");
                else reply(out, 200, new JSONObject().put("id", a.id).put("q", new JSONObject(a.q)).toString());
            } else if (r.length > 1 && r[0].equals("POST") && r[1].startsWith("/voice/answer") && len > 0 && len < 12000000) { // звук фразы — до минуты
                byte[] b = new byte[len];
                for (int at = 0, k; at < len; at += k) if ((k = in.read(b, at, len - at)) < 0) throw new IOException("обрыв");
                JSONObject j = new JSONObject(new String(b, StandardCharsets.UTF_8));
                Ask a = cur;
                if (a != null && a.id == j.optInt("id")) a.a.offer(String.valueOf(j.opt("a")));
                seen = System.currentTimeMillis();
                reply(out, 200, "{}");
            } else reply(out, 404, "{}");
        } catch (Exception e) { /* ноутбук отключился — подключится снова */ }
    }
}
