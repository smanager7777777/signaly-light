package com.signaly.svet;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Пульт мастера на телефоне: каждый ноутбук с программой «Свет» сам подключается (windows/game-phone.js), рассказывает, что на ленте, и забирает команды.
 * POST /game/state?id=… — состояние ноутбука; GET /game/next?id=… — до 25 с ждёт команду: 200 {cmd, a} или 204. Дверь та же, что у голоса (VoiceLink).
 * Чистая Java: проверяется без Android (tests/game-net.js).
 */
public class GameLink {

    interface Told { void changed(); }

    private static class Pc {
        volatile String state = "";
        volatile long seen = 0;
        final LinkedBlockingQueue<Object[]> queue = new LinkedBlockingQueue<>(20); // {когда, команда}
    }

    private static final long ALIVE = 12000, FRESH = 5000; // ноутбук молчит дольше — его нет; команда старше — уже не нужна
    private final Map<String, Pc> pcs = new LinkedHashMap<>();
    private final Told told;

    GameLink(Told told) { this.told = told; }

    private Pc of(String id) {
        synchronized (pcs) {
            Pc p = pcs.get(id);
            if (p == null) {
                if (pcs.size() > 20) pcs.clear();
                pcs.put(id, p = new Pc());
            }
            return p;
        }
    }

    /** Ноутбуки на связи: строки «номер \t состояние (JSON)». */
    public String[] list() {
        long now = System.currentTimeMillis();
        synchronized (pcs) {
            java.util.ArrayList<String> l = new java.util.ArrayList<>();
            for (Map.Entry<String, Pc> e : pcs.entrySet()) if (now - e.getValue().seen < ALIVE && !e.getValue().state.isEmpty()) l.add(e.getKey() + "\t" + e.getValue().state);
            return l.toArray(new String[0]);
        }
    }

    /** Команда ноутбуку {cmd, a}; id пусто — всем (аварийный свет). false — такого сейчас нет. */
    public boolean send(String id, String json) {
        boolean any = false;
        for (String s : list()) {
            String who = s.substring(0, s.indexOf('\t'));
            if (!id.isEmpty() && !id.equals(who)) continue;
            any |= of(who).queue.offer(new Object[]{System.currentTimeMillis(), json});
        }
        return any;
    }

    private static String arg(String path, String key) throws IOException {
        int i = path.indexOf("?" + key + "=");
        if (i < 0) i = path.indexOf("&" + key + "=");
        return i < 0 ? "" : URLDecoder.decode(path.substring(i + key.length() + 2).split("&")[0], "UTF-8");
    }

    private static void reply(OutputStream out, int code, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        out.write(("HTTP/1.1 " + code + " X\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        out.write(b);
        out.flush();
    }

    void serve(String method, String path, int len, InputStream in, OutputStream out) throws IOException, InterruptedException {
        String id = arg(path, "id");
        if (id.isEmpty() || id.length() > 60 || id.indexOf('\t') >= 0 || id.indexOf('\n') >= 0) { reply(out, 400, "{}"); return; }
        if (method.equals("POST") && path.startsWith("/game/state") && len > 0 && len < 100000) {
            ByteArrayOutputStream b = new ByteArrayOutputStream(len);
            byte[] q = new byte[8192];
            for (int at = 0, k; at < len; at += k) { if ((k = in.read(q, 0, Math.min(q.length, len - at))) < 0) throw new IOException("обрыв"); b.write(q, 0, k); }
            Pc p = of(id);
            String s = new String(b.toByteArray(), StandardCharsets.UTF_8).replace('\n', ' ');
            boolean fresh = !s.equals(p.state) || System.currentTimeMillis() - p.seen > ALIVE;
            p.state = s;
            p.seen = System.currentTimeMillis();
            reply(out, 200, "{}");
            if (fresh) told.changed();
        } else if (method.equals("GET") && path.startsWith("/game/next")) {
            Pc p = of(id);
            if (!p.state.isEmpty()) p.seen = System.currentTimeMillis();
            long end = System.currentTimeMillis() + 25000;
            for (long left; (left = end - System.currentTimeMillis()) > 0; ) {
                Object[] c = p.queue.poll(left, TimeUnit.MILLISECONDS);
                if (c == null) break;
                if (System.currentTimeMillis() - (Long) c[0] < FRESH) { reply(out, 200, (String) c[1]); return; }
            }
            reply(out, 204, "");
        } else reply(out, 404, "{}");
    }
}
