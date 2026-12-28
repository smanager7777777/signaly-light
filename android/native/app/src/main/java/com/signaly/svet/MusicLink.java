package com.signaly.svet;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Разбор музыки на ноутбуке: телефон держит список «что разобрать», ноутбук сам подключается (windows/jobs.js), сверяет его, забирает файл
 * и приносит партитуру. Здесь только передача: список, состояние и партитура — готовый текст, понимает их страница (music-pc.js).
 * Без Android: проверяется обычной Java вместе с настоящим windows/jobs.js (tests/link.js).
 */
public class MusicLink {

    /** what: state — ноутбук рассказал, что делает; done — партитура пришла; bye — программу закрыли. */
    public interface Say { void music(String what); }

    private static final int MAX = 30_000_000;
    private static final long POLL = 8000, OTHER = 20000;
    private final File dir;
    private final Say say;
    private final String boot = UUID.randomUUID().toString().substring(0, 8);
    private final Map<String, File> files = new ConcurrentHashMap<>(), done = new ConcurrentHashMap<>();
    private final Object lock = new Object();
    private String want = null; // пока страница «Музыка» не открыта, список неизвестен — это не «ничего не нужно»
    private int rev = 0, waiting = 0;
    private volatile long seen = 0;
    private volatile boolean bye = false;
    private volatile String pc = "", state = "";

    public MusicLink(File dir, Say say) {
        this.dir = dir;
        this.say = say;
        File[] l = dir.listFiles(); // остатки прошлого запуска: список и файлы страница даст заново, готовое ноутбук принесёт ещё раз
        if (l != null) for (File f : l) f.delete();
    }

    private static boolean good(String key) {
        return key.matches("[a-z0-9]{8,40}");
    }

    // ---------- сторона страницы ----------
    public void want(String w) {
        synchronized (lock) {
            if (w.equals(want)) return;
            want = w;
            rev++;
            lock.notifyAll();
        }
    }

    public synchronized void part(String key, byte[] b, boolean first, boolean last) throws IOException {
        if (!good(key)) throw new IOException("ключ?");
        File f = new File(dir, key + ".trk");
        if (first) files.remove(key);
        try (FileOutputStream o = new FileOutputStream(f, !first)) { o.write(b); }
        if (last) files.put(key, f);
    }

    public void drop(String key) {
        files.remove(key);
        if (good(key)) new File(dir, key + ".trk").delete();
    }

    public List<String> done() {
        List<String> l = new ArrayList<>(done.keySet());
        Collections.sort(l);
        return l;
    }

    public String take(String key) throws IOException {
        File f = done.get(key);
        if (f == null) return "";
        try (InputStream in = new FileInputStream(f)) { return new String(body(in, (int) f.length()), StandardCharsets.UTF_8); }
    }

    public void used(String key) {
        File f = done.remove(key);
        if (f != null) f.delete();
    }

    public boolean on() {
        synchronized (lock) { return waiting > 0 || System.currentTimeMillis() - seen < 3000; }
    }

    public boolean bye() {
        return bye;
    }

    public String state() {
        return state;
    }

    // ---------- сторона ноутбука ----------
    private static String arg(String url, String name) {
        int q = url.indexOf('?');
        if (q >= 0) for (String s : url.substring(q + 1).split("&")) if (s.startsWith(name + "=")) return s.substring(name.length() + 1);
        return "";
    }

    private static void head(OutputStream out, int code, String type, long len) throws IOException {
        out.write(("HTTP/1.1 " + code + " X\r\nContent-Type: " + type + "\r\nContent-Length: " + len + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
    }

    private static void reply(OutputStream out, int code, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        head(out, code, "application/json; charset=utf-8", b.length);
        out.write(b);
        out.flush();
    }

    private static byte[] body(InputStream in, int len) throws IOException {
        byte[] b = new byte[len];
        for (int at = 0, k; at < len; at += k) if ((k = in.read(b, at, len - at)) < 0) throw new IOException("обрыв");
        return b;
    }

    public void serve(String method, String url, int len, InputStream in, OutputStream out) throws IOException {
        String path = url.split("\\?")[0], me = arg(url, "pc"), key = arg(url, "key");
        boolean post = method.equals("POST");
        synchronized (lock) { // один ноутбук за раз; другой — когда первый давно молчит
            if (!me.equals(pc)) {
                if (!pc.isEmpty() && (waiting > 0 || System.currentTimeMillis() - seen < OTHER)) { reply(out, 423, "{}"); return; }
                pc = me;
                state = "";
            }
        }
        if (len < 0 || len > MAX) { reply(out, 413, "{}"); return; }
        if (post && path.equals("/music/state")) {
            String s = new String(body(in, len), StandardCharsets.UTF_8);
            seen = System.currentTimeMillis();
            bye = false;
            state = s;
            reply(out, 200, "{}");
            say.music("state");
        } else if (!post && path.equals("/music/next")) {
            String r = null;
            synchronized (lock) {
                waiting++;
                try {
                    long end = System.currentTimeMillis() + POLL;
                    for (long t; (want == null || arg(url, "rev").equals(boot + "." + rev)) && (t = end - System.currentTimeMillis()) > 0; ) lock.wait(t);
                    if (want != null && !arg(url, "rev").equals(boot + "." + rev)) r = "{\"boot\":\"" + boot + "\",\"rev\":\"" + boot + "." + rev + "\",\"want\":" + want + "}";
                } catch (InterruptedException e) { throw new IOException("закрыто"); } finally { waiting--; seen = System.currentTimeMillis(); }
            }
            reply(out, r == null ? 204 : 200, r == null ? "" : r);
        } else if (!post && path.equals("/music/file")) {
            File f = files.get(key);
            if (f == null || !f.isFile()) { reply(out, 404, "{}"); return; }
            try (InputStream s = new FileInputStream(f)) {
                head(out, 200, "application/octet-stream", f.length());
                byte[] b = new byte[65536];
                for (int k; (k = s.read(b)) > 0; ) { out.write(b, 0, k); seen = System.currentTimeMillis(); }
                out.flush();
            }
        } else if (post && path.equals("/music/done") && good(key) && len > 0) {
            String w;
            synchronized (lock) { w = want; }
            byte[] b = body(in, len); // дочитать до ответа: иначе ноутбук увидит обрыв
            if (w == null) { reply(out, 503, "{}"); return; }
            if (!w.contains("\"" + key + "\"")) { reply(out, 410, "{}"); return; }
            File f = new File(dir, key + ".json");
            try (FileOutputStream o = new FileOutputStream(f)) { o.write(b); }
            done.put(key, f);
            seen = System.currentTimeMillis();
            reply(out, 200, "{}");
            say.music("done");
        } else if (post && path.equals("/music/bye")) {
            bye = true;
            synchronized (lock) { pc = ""; seen = 0; }
            reply(out, 200, "{}");
            say.music("bye");
        } else reply(out, 404, "{}");
    }
}
