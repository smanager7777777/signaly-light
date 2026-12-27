package com.signaly.svet;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Языковая модель телефона: llama-server (llama.cpp, MIT) отдельной программой, слушает только 127.0.0.1, интернет не нужен.
 * Начало подсказки у всех фраз одно: первый раз модель его читает (секунды), дальше берёт готовым из файла — и при следующем запуске тоже.
 */
public class Llm {

    static final long IDLE = 5 * 60000L;
    private final File exe, libs, work;
    private Process p = null;
    private int port = 0;
    private String state = "", log = "", model = "";
    private volatile long used = 0;
    volatile String step = "off";
    volatile long load = 0;
    volatile String why = "";

    public Llm(File exe, File libs, File work) {
        this.exe = exe;
        this.libs = libs;
        this.work = work;
    }

    public boolean can() {
        return exe.exists();
    }

    private static byte[] all(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        for (int n; (n = in.read(b)) > 0; ) o.write(b, 0, n);
        return o.toByteArray();
    }

    private String http(String path, String body, int ms) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + port + path).openConnection();
        c.setConnectTimeout(2000);
        c.setReadTimeout(ms);
        try {
            if (body != null) {
                byte[] b = body.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(b.length);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream o = c.getOutputStream()) { o.write(b); }
            }
            int code = c.getResponseCode();
            try (InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream()) {
                String t = in == null ? "" : new String(all(in), StandardCharsets.UTF_8);
                if (code != 200) throw new IOException("ответ " + code + " " + t.substring(0, Math.min(160, t.length())));
                return t;
            }
        } finally { c.disconnect(); }
    }

    private boolean alive() {
        if (p == null) return false;
        try { p.exitValue(); return false; } catch (IllegalThreadStateException e) { return true; }
    }

    /** Запустить и подготовить; warm — тело любого запроса: из него берётся общее начало подсказки. */
    public synchronized void ready(File gguf, String warm) throws Exception {
        used = System.currentTimeMillis();
        if (alive() && model.equals(gguf.getPath())) return;
        stop();
        long t0 = System.currentTimeMillis();
        step = "load";
        why = "";
        try {
            try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) { port = s.getLocalPort(); }
            work.mkdirs();
            int th = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2));
            ProcessBuilder b = new ProcessBuilder(exe.getPath(), "-m", gguf.getPath(), "--host", "127.0.0.1", "--port", "" + port, "-c", "4096", "-np", "1", "-t", "" + th, "--no-webui", "--reasoning", "off", "--cache-ram", "0", "--slot-save-path", work.getPath() + "/");
            b.environment().put("LD_LIBRARY_PATH", libs.getPath());
            b.environment().put("HOME", work.getPath());
            b.directory(libs.isDirectory() ? libs : work);
            b.redirectErrorStream(true);
            log = "";
            final Process q = p = b.start();
            q.getOutputStream().close();
            Thread t = new Thread(() -> {
                byte[] x = new byte[4096];
                try (InputStream in = q.getInputStream()) {
                    for (int n; (n = in.read(x)) > 0; ) { String l = log + new String(x, 0, n, StandardCharsets.UTF_8); log = l.substring(Math.max(0, l.length() - 3000)); }
                } catch (IOException e) { /* остановлена */ }
            }, "svet-llm-log");
            t.setDaemon(true);
            t.start();
            for (;;) {
                if (!alive()) throw new IOException("модель не запустилась: " + tail());
                try { http("/health", null, 2000); break; } catch (IOException e) { if (System.currentTimeMillis() - t0 > 90000) throw new IOException("модель не загрузилась за полторы минуты"); Thread.sleep(150); }
            }
            JSONObject w = new JSONObject(warm);
            JSONArray m = w.getJSONArray("messages");
            String user = m.getJSONObject(m.length() - 1).getString("content"), text = new JSONObject(http("/apply-template", warm, 10000)).getString("prompt");
            int i = text.lastIndexOf(user);
            String head = (i > 0 ? text.substring(0, i) : "").replaceAll("\\s+$", "");
            state = "svet-" + Integer.toHexString(head.hashCode()) + "-" + Long.toHexString(gguf.length()) + ".bin";
            model = gguf.getPath();
            if (!restore()) {
                File[] old = work.listFiles();
                if (old != null) for (File f : old) if (f.getName().endsWith(".bin")) f.delete();
                http("/completion", new JSONObject().put("prompt", head).put("n_predict", 0).put("cache_prompt", true).toString(), 120000);
                try { http("/slots/0?action=save", new JSONObject().put("filename", state).toString(), 20000); } catch (IOException e) { state = ""; }
            }
            load = System.currentTimeMillis() - t0;
            step = "on";
        } catch (Exception e) {
            stop();
            why = e.getMessage() == null ? e.toString() : e.getMessage();
            throw e;
        }
        watch();
    }

    private boolean restore() {
        if (state.isEmpty() || !new File(work, state).exists()) return false;
        try { http("/slots/0?action=restore", new JSONObject().put("filename", state).toString(), 20000); return true; } catch (Exception e) { new File(work, state).delete(); return false; }
    }

    private String tail() {
        String[] l = log.trim().split("\n");
        return l[l.length - 1].substring(0, Math.min(160, l[l.length - 1].length()));
    }

    public synchronized String ask(File gguf, String warm, String body, int ms) throws Exception {
        ready(gguf, warm);
        restore();
        used = System.currentTimeMillis();
        try { return http("/v1/chat/completions", body, ms); } catch (IOException e) { if (!alive()) { stop(); throw new IOException("модель остановилась: " + tail()); } throw e; }
    }

    /** Память телефона нужна не только нам: пять минут без вопросов — закрыть. */
    private void watch() {
        final Process q = p;
        Thread t = new Thread(() -> {
            try {
                while (p == q && System.currentTimeMillis() - used < IDLE) Thread.sleep(5000);
            } catch (InterruptedException e) { /* закрываемся */ }
            synchronized (Llm.this) { if (p == q && System.currentTimeMillis() - used >= IDLE) stop(); }
        }, "svet-llm-idle");
        t.setDaemon(true);
        t.start();
    }

    public void stop() {
        Process q = p;
        p = null;
        model = "";
        step = "off";
        if (q != null) q.destroy();
    }
}
