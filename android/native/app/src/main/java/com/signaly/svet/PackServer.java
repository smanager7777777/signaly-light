package com.signaly.svet;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * «Получить с компьютера»: маленький HTTP-приём пакета. Чистая Java без Android — проверяется в tests/PackServerTest.java.
 * GET /svet → {"app":"svet","name":…,"v":1}; POST /svet/pack (заголовок X-Svet: 1) — тело пакета в файл.
 * Работает, только пока на телефоне открыт приём; полученный пакет открывается после вопроса на экране.
 */
public class PackServer {

    public interface Sink {
        void received(File file, String name, String from);
    }

    static final long MAX = 1024L * 1024 * 1024;
    private final File dir;
    private final String title;
    private final Sink sink;
    private volatile ServerSocket server;
    private boolean busy = false;

    public PackServer(File dir, String title, Sink sink) {
        this.dir = dir;
        this.title = title;
        this.sink = sink;
    }

    /** Открыть приём; порт занят — любой свободный (компьютер узнаёт его по mDNS). */
    public synchronized int start(int port) throws IOException {
        if (server != null) return server.getLocalPort();
        ServerSocket s = new ServerSocket();
        s.setReuseAddress(true);
        try {
            s.bind(new InetSocketAddress(port), 8);
        } catch (IOException e) {
            s.close();
            s = new ServerSocket();
            s.bind(new InetSocketAddress(0), 8);
        }
        server = s;
        final ServerSocket me = s;
        Thread t = new Thread(() -> {
            while (server == me) {
                try {
                    final Socket c = me.accept();
                    Thread w = new Thread(() -> serve(c), "svet-pack");
                    w.setDaemon(true);
                    w.start();
                } catch (IOException e) {
                    if (server != me) return;
                }
            }
        }, "svet-accept");
        t.setDaemon(true);
        t.start();
        return s.getLocalPort();
    }

    public synchronized void stop() {
        ServerSocket s = server;
        server = null;
        if (s != null) {
            try { s.close(); } catch (IOException e) { /* уже закрыт */ }
        }
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (;;) {
            int c = in.read();
            if (c < 0) throw new IOException("обрыв");
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 8192) throw new IOException("длинный заголовок");
        }
        return new String(b.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    static String json(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 32) b.append(' ');
            else b.append(c);
        }
        return b.append('"').toString();
    }

    /** Имя файла без путей и служебных знаков. */
    public static String cleanName(String s) {
        String n = s == null ? "" : s.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").trim();
        while (n.startsWith(".")) n = n.substring(1);
        if (n.length() > 120) n = n.substring(n.length() - 120);
        return n.isEmpty() ? "пакет.svetpack" : n;
    }

    private static String header(Map<String, String> h, String k) {
        String v = h.get(k);
        if (v == null) return "";
        try { return URLDecoder.decode(v, "UTF-8"); } catch (Exception e) { return ""; }
    }

    private static void reply(Socket c, int code, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        OutputStream o = c.getOutputStream();
        o.write(("HTTP/1.1 " + code + (code == 200 ? " OK" : " Error") + "\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + b.length
            + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        o.write(b);
        o.flush();
    }

    private void serve(Socket c) {
        File f = null;
        boolean mine = false;
        try {
            c.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(c.getInputStream(), 65536);
            String[] rq = line(in).split(" ");
            Map<String, String> h = new HashMap<>();
            for (;;) {
                String l = line(in);
                if (l.isEmpty()) break;
                int i = l.indexOf(':');
                if (i > 0 && h.size() < 100) h.put(l.substring(0, i).trim().toLowerCase(), l.substring(i + 1).trim());
            }
            String path = rq.length > 1 ? rq[1] : "";
            if (rq[0].equals("GET") && path.equals("/svet")) {
                reply(c, 200, "{\"app\":\"svet\",\"v\":1,\"name\":" + json(title) + "}");
                return;
            }
            if (!rq[0].equals("POST") || !path.equals("/svet/pack") || !"1".equals(h.get("x-svet"))) { // без своего заголовка — чужая страница в браузере
                reply(c, 404, "{}");
                return;
            }
            long len;
            try { len = Long.parseLong(h.get("content-length")); } catch (NumberFormatException e) { len = -1; }
            if (len <= 0 || len > MAX || len > dir.getUsableSpace() - 50L * 1024 * 1024) {
                reply(c, 413, "{\"error\":\"нет места или пакет слишком большой\"}");
                return;
            }
            synchronized (this) {
                if (busy) { reply(c, 409, "{\"error\":\"уже принимается другой пакет\"}"); return; }
                busy = mine = true;
            }
            f = File.createTempFile("recv", ".svetpack", dir);
            byte[] b = new byte[65536];
            long left = len;
            try (FileOutputStream o = new FileOutputStream(f)) {
                while (left > 0) {
                    int n = in.read(b, 0, (int) Math.min(b.length, left));
                    if (n < 0) throw new IOException("обрыв");
                    o.write(b, 0, n);
                    left -= n;
                }
            }
            reply(c, 200, "{\"ok\":true}");
            File done = f;
            f = null;
            sink.received(done, cleanName(header(h, "x-svet-name")), cleanName(header(h, "x-svet-from")));
        } catch (Exception e) {
            /* обрыв: недокачанный файл удаляется ниже, компьютер увидит ошибку сам */
        } finally {
            if (mine) synchronized (this) { busy = false; }
            if (f != null) f.delete();
            try { c.close(); } catch (IOException e) { /* уже закрыт */ }
        }
    }
}
