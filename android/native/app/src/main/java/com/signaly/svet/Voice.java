package com.signaly.svet;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.AssetManager;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioRecordingConfiguration;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.OfflineTransducerModelConfig;
import com.k2fsa.sherpa.onnx.SileroVadModelConfig;
import com.k2fsa.sherpa.onnx.SpeechSegment;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;
import java.io.File;
import java.util.Arrays;

/**
 * Распознавание речи на телефоне: sherpa-onnx, без интернета — то же, что windows/voice-proc.js. Микрофон открыт, только пока слушаем.
 * Модель: GigaAM v4 из файла «Модели голоса», нет его — малая из приложения (assets/voice). Конец фразы слышит Silero VAD.
 * События: level {v}, speech {on}, text {text, ms, sec}, silence, error {why}; у постоянного слушания — busy {why}: почему микрофон отпущен
 * (Ear.hold; app — его занял другой), пусто — снова слушает. Отпустив микрофон, ждёт и открывает его сам.
 */
class Voice {

    interface Out {
        void ev(JSObject o);
    }

    /** Микрофон не открылся или замолчал: постоянное слушание попробует ещё раз. */
    private static class Mic extends RuntimeException {
        Mic(String m) { super(m); }
    }

    private static final int SR = 16000, WIN = 512, KEEP = SR * 20;
    private final AssetManager assets;
    private final ModelPack packs;
    private final Ear rule;
    private final AudioManager am;
    private final Out out;
    private OfflineRecognizer rec = null;
    private Vad vad = null;
    private String loaded = "";
    private volatile int gen = 0;
    private volatile boolean finish = false;
    private volatile int run = 0;
    private volatile boolean runAlways = false;
    private volatile String held = "";
    private final Object nap = new Object();
    private boolean poked = false;
    private volatile AudioRecord open = null;
    private volatile short[] feed = null;
    private int fed0 = 0;
    /** Говорит сам помощник: вместо микрофона — тишина, иначе он услышит себя. */
    volatile boolean mute = false;

    Voice(Context c, ModelPack packs, Ear rule, Out out) {
        this.assets = c.getAssets();
        this.rule = rule;
        this.am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        this.packs = packs;
        this.out = out;
    }

    /** Какая модель будет работать: big — из файла, small — своя. */
    String kind() {
        return packs.dir("golos-telefon") != null ? "big" : "small";
    }

    synchronized void load() {
        File d = packs.dir("golos-telefon");
        String want = d == null ? "voice" : d.getPath();
        if (rec == null || !want.equals(loaded)) {
            if (rec != null) rec.release();
            rec = null;
            String p = want + "/";
            OfflineTransducerModelConfig t = new OfflineTransducerModelConfig();
            t.setEncoder(p + "encoder.int8.onnx");
            t.setDecoder(p + (d == null ? "decoder.int8.onnx" : "decoder.onnx"));
            t.setJoiner(p + (d == null ? "joiner.int8.onnx" : "joiner.onnx"));
            OfflineModelConfig m = new OfflineModelConfig();
            m.setTransducer(t);
            m.setTokens(p + "tokens.txt");
            m.setNumThreads(Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2)));
            m.setProvider("cpu");
            m.setDebug(false);
            if (d != null) m.setModelType("nemo_transducer");
            FeatureConfig f = new FeatureConfig();
            f.setSampleRate(SR);
            f.setFeatureDim(d == null ? 80 : 64);
            OfflineRecognizerConfig c = new OfflineRecognizerConfig();
            c.setFeatConfig(f);
            c.setModelConfig(m);
            rec = new OfflineRecognizer(d == null ? assets : null, c);
            loaded = want;
        }
        if (vad == null) {
            SileroVadModelConfig s = new SileroVadModelConfig();
            s.setModel("voice/silero_vad.onnx");
            s.setThreshold(0.5f);
            s.setMinSpeechDuration(0.2f);
            s.setMinSilenceDuration(0.65f);
            s.setMaxSpeechDuration(12f);
            s.setWindowSize(WIN);
            VadModelConfig c = new VadModelConfig();
            c.setSileroVadModelConfig(s);
            c.setSampleRate(SR);
            c.setNumThreads(1);
            c.setProvider("cpu");
            c.setDebug(false);
            vad = new Vad(assets, c);
        }
    }

    /** Подготовить заранее. Уже слушает — модель на месте, а замок занят, пока слушание не кончится: ждать его нельзя, при постоянном это навсегда. */
    void warm() {
        if (!on()) load();
    }

    /** Память и файлы модели — отпустить (модели меняются или приложение закрывается). Слушание сначала остановить: замок держит оно. */
    void drop() {
        stop();
        free();
    }

    private synchronized void free() {
        if (rec != null) rec.release();
        if (vad != null) vad.release();
        rec = null;
        vad = null;
        loaded = "";
    }

    void begin(final boolean always) {
        final int my = ++gen;
        finish = false;
        runAlways = always;
        run = my;
        poke();
        new Thread(() -> listen(my, always), "svet-voice").start();
    }

    /** Слушает (или ждёт, пока освободится микрофон). */
    boolean on() {
        return run != 0 && run == gen;
    }

    /** Слушает одну фразу по кнопке. */
    boolean once() {
        return on() && !runAlways;
    }

    /** Почему постоянное слушание сейчас ждёт; пусто — слушает. */
    String held() {
        String h = held;
        return on() && runAlways && !"?".equals(h) ? h : "";
    }

    /** Что-то поменялось (сеть, зарядка, экран): не досыпать, а проверить сразу. */
    void poke() {
        synchronized (nap) {
            poked = true;
            nap.notifyAll();
        }
    }

    /** Проверка на эмуляторе: вместо микрофона, которого у него нет, — запись. Дальше всё настоящее. */
    void feed(short[] x) {
        fed0 = 0;
        feed = x;
    }

    void end() {
        finish = true;
    }

    void stop() {
        gen++;
        AudioRecord r = open;
        if (r != null) try { r.stop(); } catch (Exception e) { /* уже закрыт */ } // сразу, даже если модель ещё загружается
        poke();
    }

    /** Готовая запись 16 кГц (проверка на эмуляторе). */
    synchronized JSObject file(float[] x) {
        load();
        return decode(x);
    }

    private JSObject decode(float[] x) {
        long t = System.currentTimeMillis();
        OfflineStream s = rec.createStream();
        try {
            s.acceptWaveform(x, SR);
            rec.decode(s);
            String r = rec.getResult(s).getText();
            return new JSObject().put("text", r == null ? "" : r.trim()).put("ms", System.currentTimeMillis() - t).put("sec", x.length / (double) SR);
        } finally { s.release(); }
    }

    private void say(int my, JSObject o) {
        if (my == gen) out.ev(o);
    }

    private void hold(int my, String why) {
        if (my != gen || why.equals(held)) return;
        held = why;
        say(my, new JSObject().put("ev", "busy").put("why", why));
    }

    private void listen(int my, boolean always) {
        try {
            held = "?"; // о первом «слушаю» страница и уведомление узнают тоже
            for (int miss = 0; my == gen; ) {
                synchronized (nap) {
                    poked = false;
                }
                String why = always ? rule.hold() : "";
                if (why.isEmpty()) {
                    long t = SystemClock.elapsedRealtime();
                    try {
                        why = once(my, always);
                    } catch (Mic e) {
                        if (!always) throw e;
                        why = "app";
                    }
                    if (!always || my != gen) return;
                    miss = SystemClock.elapsedRealtime() - t > 10000 ? 0 : Math.min(3, miss + 1);
                }
                hold(my, why);
                rest(my, why, miss);
            }
        } catch (Throwable e) {
            say(my, new JSObject().put("ev", "error").put("why", e.getMessage() == null ? e.toString() : e.getMessage()));
        } finally {
            if (run == my) run = 0;
        }
    }

    /** Подождать, не держа микрофон: занял другой — пока не закончит, но не дольше 15 с; не дома или мало заряда — пока что-нибудь не поменяется. */
    private void rest(int my, String why, int miss) throws InterruptedException {
        long end = SystemClock.elapsedRealtime() + ("app".equals(why) ? Math.min(15000, 2000L << miss) : "call".equals(why) ? 700 : 60000);
        boolean seen = false;
        for (long left; my == gen && (left = end - SystemClock.elapsedRealtime()) > 0; ) {
            synchronized (nap) {
                if (!poked) nap.wait(Math.min("app".equals(why) ? 1000 : 60000, left));
                if (poked && !"app".equals(why)) return;
                poked = false;
            }
            if (!"app".equals(why)) continue;
            if (others()) seen = true;
            else if (seen) return;
        }
    }

    /** Пишет ли звук кто-то ещё (мы свой микрофон уже закрыли). Дежурный «Окей, Google» не в счёт. */
    private boolean others() {
        for (AudioRecordingConfiguration c : am.getActiveRecordingConfigurations()) if (c.getClientAudioSource() != 1999) return true; // 1999 — HOTWORD
        return false;
    }

    /** Android отдал микрофон другому приложению, а нам — тишину (с Android 10). */
    private static boolean silenced(AudioRecord r) {
        if (Build.VERSION.SDK_INT < 29) return false;
        AudioRecordingConfiguration c = r.getActiveRecordingConfiguration();
        return c != null && c.isClientSilenced();
    }

    /** Открыть микрофон и слушать; → почему отпустила (постоянное слушание) или пусто. */
    @SuppressLint("MissingPermission") // разрешение спрашивает SvetPlugin до вызова
    private String once(int my, boolean always) {
        AudioRecord r = null;
        AcousticEchoCanceler echo = null;
        NoiseSuppressor noise = null;
        try {
            int min = AudioRecord.getMinBufferSize(SR, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            r = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SR, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, SR * 2 * 6)); // шесть секунд запаса: модель ещё загружается, а слова уже идут
            if (r.getState() != AudioRecord.STATE_INITIALIZED) throw new Mic("микрофон занят другим приложением");
            if (AcousticEchoCanceler.isAvailable() && (echo = AcousticEchoCanceler.create(r.getAudioSessionId())) != null) echo.setEnabled(true);
            if (NoiseSuppressor.isAvailable() && (noise = NoiseSuppressor.create(r.getAudioSessionId())) != null) noise.setEnabled(true);
            try {
                r.startRecording();
            } catch (IllegalStateException e) { throw new Mic("микрофон не включился"); }
            open = r;
            if (r.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new Mic("микрофон занят другим приложением");
            synchronized (this) { // второй разговор ждёт, пока закроется первый
                if (my != gen) return "";
                load();
                vad.reset();
                return loop(my, always, r);
            }
        } finally {
            if (echo != null) echo.release();
            if (noise != null) noise.release();
            if (open == r) open = null;
            if (r != null) try { r.stop(); } catch (Exception e) { /* не начинал */ } finally { r.release(); }
        }
    }

    private String loop(int my, boolean always, AudioRecord r) {
        short[] b = new short[WIN];
        float[] w = new float[WIN], keep = new float[KEEP];
        long fed = 0, quiet = 0, told = 0;
        boolean talk = false, heard = false;
        double sum = 0;
        int cnt = 0, mum = 0;
        while (my == gen) {
            if (always && fed % (WIN * 16) == 0) { // дважды в секунду: не звонят ли, не отдал ли Android микрофон другому
                String why = rule.hold();
                if (!why.isEmpty()) return why;
                mum = silenced(r) ? mum + 1 : 0;
                if (mum > 1) return "app";
                if (mum == 0 && fed > 0) hold(my, "");
            }
            for (int at = 0, n; at < WIN && !finish; at += n) if ((n = r.read(b, at, WIN - at)) <= 0) throw new Mic("микрофон отключился (" + n + ")");
            short[] f = feed;
            if (f != null) {
                for (int i = 0; i < WIN; i++) b[i] = fed0 + i < f.length ? f[fed0 + i] : 0;
                if ((fed0 += WIN) >= f.length) feed = null;
            }
            if (mute && !finish) Arrays.fill(b, (short) 0);
            if (finish) vad.flush();
            else {
                for (int i = 0; i < WIN; i++) {
                    w[i] = b[i] / 32768f;
                    keep[(int) ((fed + i) % KEEP)] = w[i];
                    sum += w[i] * w[i];
                }
                fed += WIN;
                cnt += WIN;
                vad.acceptWaveform(w);
                if (rule.front && System.currentTimeMillis() - told > 90) { // приложение свёрнуто — шкалу никто не видит
                    told = System.currentTimeMillis();
                    say(my, new JSObject().put("ev", "level").put("v", Math.min(1, Math.sqrt(sum / cnt) * 8)));
                    sum = 0;
                    cnt = 0;
                }
                boolean d = vad.isSpeechDetected();
                if (d != talk) say(my, new JSObject().put("ev", "speech").put("on", talk = d));
                if (d) quiet = fed;
            }
            while (!vad.empty()) {
                SpeechSegment g = vad.front();
                vad.pop();
                int len = g.getSamples().length;
                if (len < SR / 5) continue;
                // треть секунды до речи и немного после: первый звук слова не теряется
                long from = Math.max(Math.max(0, fed - KEEP), g.getStart() - (long) (SR * 0.35)), to = Math.min(fed, g.getStart() + len + SR / 10);
                float[] x = g.getSamples();
                if (to - from >= len) {
                    x = new float[(int) (to - from)];
                    for (int i = 0; i < x.length; i++) x[i] = keep[(int) ((from + i) % KEEP)];
                }
                JSObject t = decode(x);
                heard = true;
                if (!always) say(my, new JSObject().put("ev", "speech").put("on", false));
                if (!always || !t.getString("text", "").isEmpty()) say(my, t.put("ev", "text"));
                if (!always) return "";
            }
            if (finish || (!always && !heard && !talk && fed - quiet > SR * 7L)) {
                say(my, new JSObject().put("ev", "silence"));
                return "";
            }
        }
        return "";
    }
}
