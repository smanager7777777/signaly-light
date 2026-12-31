package com.signaly.svet;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTimestamp;
import android.media.AudioTrack;
import com.getcapacitor.JSObject;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Голос помощника на телефоне: готовый звук (16 бит, моно) — с динамика телефона или с Bluetooth, как выбрано; музыка при этом играет, где играла.
 * Bluetooth отключился — звук идёт с динамика, в ответе lost. Громкость — кнопками телефона, как у музыки. Событие end {dev, lost} — договорил.
 * Ответ приходит кусками (more, потом feed): первый звучит, пока ноутбук считает остальные; кусок опоздал — вместо щелчка короткая тишина, и место в фразе её не считает.
 * Событие at {id, ms, wall} — какое место фразы звучит и когда это было (часы звука Android): по нему свет идёт в такт голосу.
 */
class Speaker {

    interface Out {
        void ev(JSObject o);
    }

    private final AudioManager am;
    private final Out out;
    private volatile int gen = 0;

    /** Кусок звука; last — больше не будет. */
    private static class Bit {
        final byte[] pcm;
        final boolean last;
        Bit(byte[] pcm, boolean last) { this.pcm = pcm; this.last = last; }
    }

    private volatile int feedId = 0;
    private volatile LinkedBlockingQueue<Bit> line = new LinkedBlockingQueue<>();

    /** Продолжение ответа id; чужое или уже прерванное не звучит. */
    void feed(int id, byte[] pcm, boolean last) {
        if (id == feedId) line.add(new Bit(pcm, last));
    }

    Speaker(Context c, Out out) {
        this.am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        this.out = out;
    }

    private static boolean isBt(int t) {
        return t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || t == 26 || t == 27 || t == 23; // BLE-гарнитура, BLE-колонка, слуховой аппарат — константы новее нашей нижней версии
    }

    private AudioDeviceInfo find(boolean bt) {
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) if (bt ? isBt(d.getType()) : d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return d;
        return null;
    }

    /** Имя подключённой колонки или наушников; нет — пустая строка. */
    String bluetooth() {
        AudioDeviceInfo d = find(true);
        return d == null ? "" : String.valueOf(d.getProductName());
    }

    void stop() {
        gen++;
    }

    /** Сказать странице, какое место слышно; не чаще раза в 0,4 с. AudioTrack узнаёт это не сразу — тогда ещё раз на следующем куске. */
    private long tell(AudioTrack t, int sr, int id, long told, long gap) {
        long now = System.currentTimeMillis();
        if (now - told < 400) return told;
        AudioTimestamp s = new AudioTimestamp();
        if (!t.getTimestamp(s) || s.framePosition <= 0) return told;
        double ms = Math.max(0, s.framePosition - gap) * 1000.0 / sr + (System.nanoTime() - s.nanoTime) / 1e6;
        out.ev(new JSObject().put("ev", "at").put("id", id).put("ms", ms).put("wall", now));
        return now;
    }

    JSObject play(final byte[] pcm, final int sr, final boolean bt, final int id, final boolean more) {
        final int my = ++gen;
        final LinkedBlockingQueue<Bit> q = new LinkedBlockingQueue<>();
        line = q;
        feedId = id;
        final AudioDeviceInfo want = bt ? find(true) : null, dev = want != null ? want : find(false);
        final AudioTrack t = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(sr).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(Math.max(sr / 4 * 2, AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)))
            .setTransferMode(AudioTrack.MODE_STREAM).build();
        if (dev != null) t.setPreferredDevice(dev);
        t.play();
        Thread w = new Thread(() -> {
            boolean now = bt && want != null;
            long told = 0, put = 0, gap = 0; // put — записано, gap — из них тишины вместо опоздавших кусков
            try {
                byte[] hush = new byte[sr / 10 * 2]; // короткий хвост тишины: последний слог не обрывается
                byte[] wait = new byte[sr / 50 * 2];
                long until = System.currentTimeMillis() + 30000;
                for (Bit b = new Bit(pcm, !more); my == gen; ) {
                    for (int at = 0, n; my == gen && at < b.pcm.length; at += n) {
                        if ((n = t.write(b.pcm, at, Math.min(4096, b.pcm.length - at))) <= 0) break;
                        put += n / 2;
                        told = tell(t, sr, id, told, gap);
                    }
                    if (b.last) break;
                    long left = (put - t.getPlaybackHeadPosition()) * 1000 / sr - 60; // сколько ещё звучит, мс: ждём кусок, пока есть запас; понемногу — «стоп» обрывает сразу
                    Bit next = q.poll(Math.min(40, Math.max(0, left)), TimeUnit.MILLISECONDS);
                    if (next != null) until = System.currentTimeMillis() + 30000;
                    else if (System.currentTimeMillis() > until) break; // ноутбук пропал
                    else if (left <= 0) {
                        int n = t.write(wait, 0, wait.length);
                        if (n <= 0) break;
                        put += n / 2;
                        gap += n / 2;
                    }
                    b = next != null ? next : new Bit(new byte[0], false);
                }
                final long frames = put;
                for (int k = 0; my == gen && k < 4; k++) t.write(hush, 0, hush.length);
                for (long end = System.currentTimeMillis() + 3000; my == gen && t.getPlaybackHeadPosition() < frames && System.currentTimeMillis() < end; ) {
                    told = tell(t, sr, id, told, gap);
                    Thread.sleep(20);
                }
                AudioDeviceInfo d = t.getRoutedDevice();
                if (now && d != null) now = isBt(d.getType());
            } catch (Exception e) { /* звук прервали */ } finally {
                try { t.pause(); t.flush(); } catch (Exception e) { /* уже остановлен */ }
                t.release();
            }
            if (my == gen) out.ev(new JSObject().put("ev", "end").put("dev", now ? "bt" : "phone").put("lost", bt && !now));
        }, "svet-say");
        w.setPriority(Thread.MAX_PRIORITY);
        w.start();
        return new JSObject().put("dev", bt && want != null ? "bt" : "phone").put("lost", bt && want == null).put("sec", pcm.length / 2 / (double) sr);
    }
}
