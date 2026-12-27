package com.signaly.svet;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Файлы моделей «*.svetmodel» — то же, что windows/modelpack.js: строка «SVETMODEL1 длина», описание (JSON), дальше куски файлов подряд.
 * Собирает из частей, сверяет отпечатки, хранит в models/<id>; обновление приложения их не трогает, интернет не нужен.
 */
public class ModelPack {

    public interface Tick {
        void at(double part);
    }

    private static final String MAGIC = "SVETMODEL1 ";
    private final File root;

    public ModelPack(File root) {
        this.root = root;
    }

    private static byte[] take(InputStream in, int n) throws IOException {
        byte[] b = new byte[n];
        for (int at = 0, k; at < n; at += k) if ((k = in.read(b, at, n - at)) < 0) throw new EOFException("файл скачан не до конца");
        return b;
    }

    /** Описание части; поток остаётся в начале данных. */
    static JSONObject head(InputStream in) throws Exception {
        ByteArrayOutputStream l = new ByteArrayOutputStream();
        for (int c; (c = in.read()) != '\n'; l.write(c)) if (c < 0 || l.size() > 40) throw new IOException("это не файл моделей «Свет»");
        String s = l.toString("ISO-8859-1");
        if (!s.matches("SVETMODEL1 [0-9]{1,7}")) throw new IOException("это не файл моделей «Свет»");
        JSONObject h = new JSONObject(new String(take(in, Integer.parseInt(s.substring(MAGIC.length()))), StandardCharsets.UTF_8));
        JSONArray f = h.getJSONArray("files");
        boolean ok = h.getString("id").matches("[a-z0-9-]{2,30}") && h.getInt("v") > 0 && h.getInt("part") >= 1 && h.getInt("part") <= h.getInt("parts") && f.length() > 0;
        for (int i = 0; ok && i < f.length(); i++) {
            JSONObject x = f.getJSONObject(i);
            ok = x.getString("n").matches("[A-Za-z0-9_][\\w.-]{0,79}") && x.getLong("size") > 0 && x.getLong("at") >= 0 && x.getLong("len") >= 0 && x.getLong("at") + x.getLong("len") <= x.getLong("size") && x.getString("sha").matches("[0-9a-f]{64}");
        }
        if (!ok) throw new IOException("описание повреждено");
        return h;
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    private static JSONObject read(File f) {
        try (FileInputStream in = new FileInputStream(f)) {
            return new JSONObject(new String(take(in, (int) f.length()), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    private static void write(File f, JSONObject o) throws IOException {
        try (FileOutputStream w = new FileOutputStream(f)) {
            w.write(o.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    static void wipe(File d) {
        File[] l = d.listFiles();
        if (l != null) for (File f : l) wipe(f);
        d.delete();
    }

    private static JSONObject good(File d) {
        JSONObject p = read(new File(d, "pack.json"));
        if (p == null) return null;
        JSONArray f = p.optJSONArray("files");
        for (int i = 0; f != null && i < f.length(); i++) if (new File(d, f.optJSONObject(i).optString("n")).length() != f.optJSONObject(i).optLong("size")) return null;
        return f == null ? null : p;
    }

    /** Папка подключённого набора или null. */
    public File dir(String id) {
        File d = new File(root, id);
        return good(d) == null ? null : d;
    }

    public JSONArray list() throws Exception {
        JSONArray out = new JSONArray();
        File[] l = root.listFiles();
        if (l != null) for (File d : l) {
            JSONObject p = d.getName().endsWith(".tmp") ? null : good(d);
            if (p == null) continue;
            long size = 0;
            for (int i = 0; i < p.getJSONArray("files").length(); i++) size += p.getJSONArray("files").getJSONObject(i).getLong("size");
            out.put(new JSONObject().put("id", p.getString("id")).put("name", p.getString("name")).put("v", p.getInt("v")).put("size", size));
        }
        return out;
    }

    /** Подключить одну часть: {done: [...], need: [...]} — как у программы для Windows. */
    public synchronized JSONObject install(InputStream in, Tick tick) throws Exception {
        JSONObject h = head(in);
        JSONArray files = h.getJSONArray("files");
        String id = h.getString("id"), name = h.getString("name");
        int v = h.getInt("v"), part = h.getInt("part"), parts = h.getInt("parts");
        long total = h.getLong("bytes"), whole = 0, did = 0;
        for (int i = 0; i < files.length(); i++) whole += files.getJSONObject(i).getLong("size");
        root.mkdirs();
        if (root.getUsableSpace() < total + 300_000_000L) throw new IOException("на телефоне мало места: нужно ещё " + (total + 300_000_000L + 999_999_999L) / 1_000_000_000L + " ГБ");
        File tmp = new File(root, id + ".tmp"), sf = new File(tmp, "state.json");
        JSONObject st = read(sf);
        if (st == null || st.optInt("v") != v) {
            wipe(tmp);
            tmp.mkdirs();
            st = new JSONObject().put("v", v).put("got", new JSONArray());
        }
        MessageDigest all = MessageDigest.getInstance("SHA-256");
        byte[] b = new byte[1 << 20];
        double full = total + (parts == 1 ? whole : 0);
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.getJSONObject(i);
            try (RandomAccessFile w = new RandomAccessFile(new File(tmp, f.getString("n")), "rw")) {
                w.seek(f.getLong("at"));
                for (long left = f.getLong("len"); left > 0; ) {
                    int n = in.read(b, 0, (int) Math.min(b.length, left));
                    if (n < 0) throw new IOException("файл скачан не до конца");
                    all.update(b, 0, n);
                    w.write(b, 0, n);
                    left -= n;
                    did += n;
                    tick.at(Math.min(0.99, did / full));
                }
            }
        }
        if (!hex(all.digest()).equals(h.getString("sha"))) throw new IOException("файл повреждён, скачайте ещё раз");
        JSONArray got = st.getJSONArray("got"), miss = new JSONArray();
        boolean was = false;
        for (int i = 0; i < got.length(); i++) was |= got.getInt(i) == part;
        if (!was) got.put(part);
        write(sf, st);
        for (int p = 1; p <= parts; p++) {
            boolean has = false;
            for (int i = 0; i < got.length(); i++) has |= got.getInt(i) == p;
            if (!has) miss.put(p);
        }
        JSONObject out = new JSONObject().put("done", new JSONArray()).put("need", new JSONArray());
        if (miss.length() > 0) {
            out.getJSONArray("need").put(new JSONObject().put("id", id).put("name", name).put("parts", miss).put("of", parts));
            return out;
        }
        JSONArray list = new JSONArray();
        for (int i = 0; i < files.length(); i++) { // в описании каждой части — все файлы набора
            JSONObject f = files.getJSONObject(i);
            MessageDigest one = MessageDigest.getInstance("SHA-256");
            try (FileInputStream r = new FileInputStream(new File(tmp, f.getString("n")))) {
                for (int n; (n = r.read(b)) > 0; ) {
                    one.update(b, 0, n);
                    did += n;
                    tick.at(Math.min(0.99, did / full));
                }
            }
            if (!hex(one.digest()).equals(f.getString("sha"))) {
                wipe(tmp);
                throw new IOException("модель не сошлась с отпечатком: " + f.getString("n") + ". Скачайте файл ещё раз");
            }
            list.put(new JSONObject().put("n", f.getString("n")).put("size", f.getLong("size")).put("sha", f.getString("sha")));
        }
        sf.delete();
        write(new File(tmp, "pack.json"), new JSONObject().put("id", id).put("name", name).put("v", v).put("files", list));
        File d = new File(root, id);
        wipe(d);
        if (!tmp.renameTo(d)) throw new IOException("не удалось сохранить модели");
        out.getJSONArray("done").put(new JSONObject().put("id", id).put("name", name).put("v", v));
        return out;
    }

    public void remove(String id) {
        if (!id.matches("[a-z0-9-]{2,30}")) return;
        wipe(new File(root, id));
        wipe(new File(root, id + ".tmp"));
    }
}
