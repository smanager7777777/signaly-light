package com.signaly.svet;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** Мост страниц к телефону (host.js): поиск в сети, запросы мимо WebView, экран и служба показа, пакеты .svetpack. */
@CapacitorPlugin(name = "Svet", permissions = { @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }), @Permission(alias = "note", strings = { "android.permission.POST_NOTIFICATIONS" }) })
public class SvetPlugin extends Plugin {

    static final int PORT = 47811;
    static final String SERVICE = "_svet._tcp";
    private final ExecutorService pool = Executors.newFixedThreadPool(48);
    /** Команды, у которых важен порядок («стоп», следом «играй» или «слушай»): в общем пуле «стоп» изредка выполнялся вторым и глушил ответ. */
    private final ExecutorService order = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private PackServer server = null;
    private NsdManager.RegistrationListener advert = null;
    private ConnectivityManager.NetworkCallback wifiWatch = null;
    private File saving = null;

    @Override
    public void load() {
        rule = new Ear(getContext(), () -> { Voice v = voice; if (v != null) v.poke(); });
        PlayService.off = () -> earOff("note");
        bindWifi();
        for (String d : new String[] { "out", "in" }) { // остатки прошлых запусков
            File[] l = dir(d).listFiles();
            if (l != null) for (File f : l) f.delete();
        }
        take(getActivity().getIntent());
        main.postDelayed(() -> { try { pool.execute(this::startVoice); } catch (Exception e) { /* уже закрыли */ } }, 3000); // ноутбук успевает подключиться до первой фразы
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        take(intent);
    }

    @Override
    protected void handleOnDestroy() {
        stopReceive();
        ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (wifiWatch != null) try { cm.unregisterNetworkCallback(wifiWatch); } catch (Exception e) { /* уже снят */ }
        PlayService.off = null;
        play = rule.on = false;
        PlayService.set(getContext(), false, false, false, false, "");
        rule.close();
        stopVoice();
        pool.shutdownNow();
        order.shutdownNow();
        udpPool.shutdownNow();
    }

    private File dir(String n) {
        File d = new File(getContext().getCacheDir(), n);
        d.mkdirs();
        return d;
    }

    private static String msg(Throwable e) {
        return e.getMessage() == null ? e.toString() : e.getMessage();
    }

    // ---------- сеть ----------
    /** Роутер на игре может быть без интернета: Android тогда пускает запросы через сотовую сеть. Держимся Wi-Fi. */
    private void bindWifi() {
        final ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        wifiWatch = new ConnectivityManager.NetworkCallback() {
            private Network cur = null;

            @Override
            public void onAvailable(Network n) {
                cur = n;
                cm.bindProcessToNetwork(n);
            }

            @Override
            public void onLost(Network n) {
                if (n.equals(cur)) {
                    cur = null;
                    cm.bindProcessToNetwork(null);
                    rule.wifi(null);
                }
            }

            @Override
            public void onLinkPropertiesChanged(Network n, android.net.LinkProperties p) {
                if (n.equals(cur)) rule.wifi(p);
            }
        };
        try {
            cm.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), wifiWatch);
        } catch (Exception e) {
            wifiWatch = null;
        }
    }

    private List<String> addresses() {
        List<String> wifi = new ArrayList<>(), rest = new ArrayList<>();
        try {
            for (NetworkInterface i : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                String n = i.getName();
                if (!i.isUp() || i.isLoopback() || n.matches("(rmnet|ccmni|pdp|tun|ppp|dummy|clat|v4-|r_rmnet|ipsec).*")) continue; // не сотовая сеть и не VPN
                for (InetAddress a : Collections.list(i.getInetAddresses())) {
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) (n.startsWith("wlan") ? wifi : rest).add(a.getHostAddress());
                }
            }
        } catch (Exception e) { /* нет сети */ }
        wifi.addAll(rest);
        return wifi;
    }

    @PluginMethod
    public void subnets(PluginCall call) {
        Set<String> s = new LinkedHashSet<>();
        for (String ip : addresses()) s.add(ip.substring(0, ip.lastIndexOf('.')));
        JSArray l = new JSArray();
        for (String x : s) l.put(x);
        call.resolve(new JSObject().put("list", l));
    }

    @PluginMethod
    public void info(PluginCall call) {
        String v = "";
        try { v = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName; } catch (Exception e) { /* останется пусто */ }
        call.resolve(new JSObject().put("version", v).put("name", phoneName()));
    }

    private String phoneName() {
        String n = Settings.Global.getString(getContext().getContentResolver(), Settings.Global.DEVICE_NAME);
        return n == null || n.isEmpty() ? android.os.Build.MODEL : n;
    }

    /** Поиск службы: адреса узнаются по одному — старые Android не умеют иначе. */
    @PluginMethod
    public void mdns(final PluginCall call) {
        final String service = call.getString("service", "");
        final int ms = Math.max(300, Math.min(10000, call.getInt("ms", 3000)));
        if (!service.matches("_[a-z0-9-]+\\._(tcp|udp)")) { call.reject("служба?"); return; }
        final NsdManager nsd = (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
        final WifiManager.MulticastLock lock = ((WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE)).createMulticastLock("svet");
        final Map<String, JSObject> found = new LinkedHashMap<>();
        final ArrayDeque<NsdServiceInfo> queue = new ArrayDeque<>();
        final boolean[] st = { false, false }; // [0] — узнаём адрес, [1] — закончили
        final Runnable[] next = new Runnable[1];
        next[0] = () -> {
            if (st[0] || st[1] || queue.isEmpty()) return;
            st[0] = true;
            try {
                nsd.resolveService(queue.poll(), new NsdManager.ResolveListener() {
                    @Override
                    public void onResolveFailed(NsdServiceInfo s, int code) { main.post(() -> { st[0] = false; next[0].run(); }); }

                    @Override
                    public void onServiceResolved(NsdServiceInfo s) {
                        main.post(() -> {
                            InetAddress a = s.getHost();
                            if (a instanceof Inet4Address) found.put(a.getHostAddress(), new JSObject().put("name", s.getServiceName()).put("ip", a.getHostAddress()).put("port", s.getPort()));
                            st[0] = false;
                            next[0].run();
                        });
                    }
                });
            } catch (Exception e) { st[0] = false; }
        };
        final NsdManager.DiscoveryListener dl = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String t, int code) {}
            @Override public void onStopDiscoveryFailed(String t, int code) {}
            @Override public void onDiscoveryStarted(String t) {}
            @Override public void onDiscoveryStopped(String t) {}
            @Override public void onServiceLost(NsdServiceInfo s) {}
            @Override public void onServiceFound(NsdServiceInfo s) { main.post(() -> { queue.add(s); next[0].run(); }); }
        };
        main.post(() -> {
            try {
                lock.acquire();
                nsd.discoverServices(service, NsdManager.PROTOCOL_DNS_SD, dl);
            } catch (Exception e) { /* вернём пусто — дальше перебор подсети */ }
            main.postDelayed(() -> {
                st[1] = true;
                try { nsd.stopServiceDiscovery(dl); } catch (Exception e) { /* не запускался */ }
                if (lock.isHeld()) lock.release();
                JSArray l = new JSArray();
                for (JSObject o : found.values()) l.put(o);
                call.resolve(new JSObject().put("list", l));
            }, ms);
        });
    }

    private static byte[] readAll(InputStream in, int max) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        for (int n; (n = in.read(b)) > 0; ) {
            o.write(b, 0, n);
            if (o.size() > max) throw new IOException("ответ слишком большой");
        }
        return o.toByteArray();
    }

    /** HTTP в локальной сети мимо WebView: розетки без CORS и запасной путь к контроллеру. */
    @PluginMethod
    public void http(final PluginCall call) {
        final String url = call.getString("url", ""), method = call.getString("method", "GET"), body = call.getString("body", "");
        final boolean bin = Boolean.TRUE.equals(call.getBoolean("bin", false));
        final int timeout = call.getInt("timeout", 8000);
        final JSObject headers = call.getObject("headers", new JSObject());
        if (!url.startsWith("http://")) { call.reject("адрес?"); return; }
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(Math.min(timeout, 3000));
                c.setReadTimeout(timeout);
                c.setUseCaches(false);
                c.setInstanceFollowRedirects(false);
                c.setRequestMethod(method);
                for (Iterator<String> it = headers.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, headers.getString(k)); }
                if (!body.isEmpty()) {
                    byte[] b = bin ? Base64.decode(body, Base64.DEFAULT) : body.getBytes(StandardCharsets.UTF_8);
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(b.length);
                    try (OutputStream o = c.getOutputStream()) { o.write(b); }
                }
                int code = c.getResponseCode();
                InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                String t = in == null ? "" : new String(readAll(in, 8 * 1024 * 1024), StandardCharsets.UTF_8);
                call.resolve(new JSObject().put("status", code).put("body", t));
            } catch (Exception e) {
                call.reject(msg(e));
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    /** Куда идёт звук: у Bluetooth-колонки, наушников и динамика разная задержка. */
    @PluginMethod
    public void audioOut(PluginCall call) {
        String bt = null, wire = null;
        try {
            android.media.AudioManager am = (android.media.AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            for (android.media.AudioDeviceInfo d : am.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();
                if (t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || t == 26 || t == 27) bt = "Bluetooth: " + d.getProductName(); // 26, 27 — BLE
                else if (t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET || t == android.media.AudioDeviceInfo.TYPE_USB_DEVICE || t == 22) wire = "провод"; // 22 — USB-наушники
            }
        } catch (Exception e) { /* останется динамик */ }
        call.resolve(new JSObject().put("name", bt != null ? bt : wire != null ? wire : "динамик телефона"));
    }

    // ---------- живой поток на ленту ----------
    private final ExecutorService udpPool = Executors.newSingleThreadExecutor();
    private final java.util.concurrent.atomic.AtomicInteger udpWait = new java.util.concurrent.atomic.AtomicInteger();
    private java.net.DatagramSocket udpSock = null;

    /** Пакет UDP контроллеру (stream.js). Без ответа; сеть не успевает — лишние кадры пропускаются. */
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void udp(PluginCall call) {
        final String ip = call.getString("ip", ""), data = call.getString("data", "");
        final int port = call.getInt("port", 0);
        if (!ip.matches("\\d{1,3}(\\.\\d{1,3}){3}") || port < 1024 || port > 65535) return;
        final byte[] b = Base64.decode(data, Base64.DEFAULT);
        if (b.length > 1472 || (udpWait.get() > 6 && b.length > 2)) return; // «выйти из потока» (2 байта) не терять
        udpWait.incrementAndGet();
        udpPool.execute(() -> {
            try {
                InetAddress a = InetAddress.getByName(ip); // только адрес, без поиска имени
                if (!a.isSiteLocalAddress() && !a.isLoopbackAddress() && !a.isLinkLocalAddress() && !"4.3.2.1".equals(ip)) return;
                if (udpSock == null || udpSock.isClosed()) udpSock = new java.net.DatagramSocket();
                udpSock.send(new java.net.DatagramPacket(b, b.length, a, port));
            } catch (Exception e) {
                if (udpSock != null) udpSock.close();
                udpSock = null; // сменилась сеть — в следующий раз новый сокет
            } finally {
                udpWait.decrementAndGet();
            }
        });
    }

    // ---------- экран и показ ----------
    @PluginMethod
    public void awake(final PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false)), play = Boolean.TRUE.equals(call.getBoolean("play", false));
        main.post(() -> {
            if (getActivity() != null) {
                if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            this.play = play;
            keep();
            call.resolve();
        });
    }

    // ---------- пакеты: сохранить, отправить ----------
    @PluginMethod
    public void packPart(PluginCall call) {
        File f = new File(dir("out"), PackServer.cleanName(call.getString("name")));
        try (FileOutputStream o = new FileOutputStream(f, !Boolean.TRUE.equals(call.getBoolean("first", false)))) {
            o.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) { call.reject(msg(e)); }
    }

    @PluginMethod
    public void packDone(PluginCall call) {
        File f = new File(dir("out"), PackServer.cleanName(call.getString("name")));
        try {
            if ("share".equals(call.getString("how"))) {
                Uri u = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_SEND).setType("application/zip").putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                i.setClipData(android.content.ClipData.newRawUri("", u));
                getActivity().startActivity(Intent.createChooser(i, "Отправить пакет"));
                call.resolve(new JSObject().put("saved", true).put("where", ""));
                return;
            }
            saving = f;
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, f.getName());
            startActivityForResult(call, i, "saved");
        } catch (Exception e) { call.reject(msg(e)); }
    }

    @ActivityCallback
    private void saved(final PluginCall call, ActivityResult r) {
        if (call == null) return;
        final Uri u = r.getResultCode() == Activity.RESULT_OK && r.getData() != null ? r.getData().getData() : null;
        final File f = saving;
        if (u == null || f == null) { call.resolve(new JSObject().put("saved", false)); return; }
        pool.execute(() -> {
            try (InputStream in = new FileInputStream(f); OutputStream o = getContext().getContentResolver().openOutputStream(u, "wt")) {
                byte[] b = new byte[65536];
                for (int n; (n = in.read(b)) > 0; ) o.write(b, 0, n);
                call.resolve(new JSObject().put("saved", true).put("where", nameOf(u)));
            } catch (Exception e) { call.reject(msg(e)); }
        });
    }

    // ---------- пакеты: открыть и получить ----------
    private String nameOf(Uri u) {
        try (Cursor c = getContext().getContentResolver().query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception e) { /* имя не обязательно */ }
        String p = u.getLastPathSegment();
        return p == null ? "" : p.substring(p.lastIndexOf('/') + 1);
    }

    private void give(File f, String name, String from) {
        notifyListeners("pack", new JSObject().put("path", f.getAbsolutePath()).put("name", name).put("from", from), true); // ждёт, пока страница загрузится
    }

    /** «Открыть в…» и «Поделиться» из проводника, мессенджера, облака. */
    @SuppressWarnings("deprecation")
    private void take(Intent i) {
        if (i == null || i.getBooleanExtra("svetTaken", false)) return;
        final Uri u = Intent.ACTION_VIEW.equals(i.getAction()) ? i.getData() : Intent.ACTION_SEND.equals(i.getAction()) ? (Uri) i.getParcelableExtra(Intent.EXTRA_STREAM) : null;
        if (u == null || (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        i.putExtra("svetTaken", true);
        pool.execute(() -> {
            String name = nameOf(u);
            if (name.toLowerCase().endsWith(".svetmodel")) { // файл моделей открыли прямо из «Загрузок»
                try {
                    notifyListeners("modelsDone", modelsInstall(Collections.singletonList(u)), true);
                } catch (Exception e) {
                    notifyListeners("modelsDone", new JSObject().put("error", msg(e)), true);
                }
                return;
            }
            try {
                File f = File.createTempFile("open", ".svetpack", dir("in"));
                try (InputStream in = getContext().getContentResolver().openInputStream(u); FileOutputStream o = new FileOutputStream(f)) {
                    byte[] b = new byte[65536];
                    for (int n; (n = in.read(b)) > 0; ) o.write(b, 0, n);
                }
                give(f, name, "");
            } catch (Exception e) {
                notifyListeners("pack", new JSObject().put("name", name).put("error", msg(e)), true);
            }
        });
    }

    @PluginMethod
    public void packUsed(PluginCall call) {
        File f = new File(call.getString("path", ""));
        if (dir("in").equals(f.getParentFile())) f.delete();
        call.resolve();
    }

    @PluginMethod
    public void receiveStart(PluginCall call) {
        stopReceive();
        try {
            server = new PackServer(dir("in"), phoneName(), this::give);
            int port = server.start(PORT);
            NsdServiceInfo s = new NsdServiceInfo();
            s.setServiceName("Svet " + phoneName());
            s.setServiceType(SERVICE);
            s.setPort(port);
            advert = new NsdManager.RegistrationListener() {
                @Override public void onRegistrationFailed(NsdServiceInfo x, int code) {}
                @Override public void onUnregistrationFailed(NsdServiceInfo x, int code) {}
                @Override public void onServiceRegistered(NsdServiceInfo x) {}
                @Override public void onServiceUnregistered(NsdServiceInfo x) {}
            };
            try { ((NsdManager) getContext().getSystemService(Context.NSD_SERVICE)).registerService(s, NsdManager.PROTOCOL_DNS_SD, advert); } catch (Exception e) { advert = null; }
            List<String> a = addresses();
            if (a.isEmpty()) { stopReceive(); call.reject("нет Wi-Fi"); return; }
            call.resolve(new JSObject().put("ip", a.get(0)).put("port", port));
        } catch (Exception e) {
            stopReceive();
            call.reject(msg(e));
        }
    }

    @PluginMethod
    public void receiveStop(PluginCall call) {
        stopReceive();
        call.resolve();
    }

    private void stopReceive() {
        if (server != null) server.stop();
        server = null;
        if (advert != null) try { ((NsdManager) getContext().getSystemService(Context.NSD_SERVICE)).unregisterService(advert); } catch (Exception e) { /* уже снята */ }
        advert = null;
    }

    // ---------- голос: распознавание здесь (Voice), умная модель — ноутбук (VoiceLink), нет его — своя (Llm), нет её — словарь на странице ----------
    static final String VOICE_PACK = "golos-telefon";
    private Ear rule = null;
    private volatile boolean play = false, want = false; // идёт показ; страница просила слушать постоянно
    private volatile String wake = "Искра";
    private ModelPack packs = null;
    private Voice voice = null;
    private Llm llm = null;
    private VoiceLink link = null;
    private GameLink game = null;
    private int linkPort = 0;
    private MusicLink music = null;
    private WifiManager.MulticastLock ear = null; // без него Wi-Fi телефона не слышит, что ноутбук его ищет

    private synchronized void listen(boolean v) {
        try {
            if (ear == null) {
                ear = ((WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE)).createMulticastLock("svet-link");
                ear.setReferenceCounted(false);
            }
            if (v) ear.acquire(); else ear.release();
        } catch (Exception e) { /* найдёт перебором */ }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        listen(true);
        rule.front = true;
        rule.learn();
        Voice v = voice;
        if (v != null) {
            if (want && !v.on()) v.begin(true); else v.poke();
        }
        keep();
        PlayService.tell(getContext(), "", "");
        notifyListeners("voice", new JSObject().put("ev", "front")); // могли вернуться из настроек телефона
    }

    // ---------- слушание в фоне ----------
    private static String heldText(String why) {
        switch (why) {
            case "call": return "Идёт звонок. Продолжу, когда он закончится";
            case "app": return "Микрофон занят другим приложением. Продолжу, когда освободится";
            case "wifi": return "Телефон не в домашнем Wi-Fi";
            case "battery": return "Заряд ниже " + Ear.LOW + " %. Продолжу на зарядке";
            default: return "";
        }
    }

    /** Служба, уведомление и «страница не спит» — по тому, что сейчас идёт. */
    private void keep() {
        KeepWebView.playing = play || rule.on;
        String h = voice == null ? "" : voice.held();
        // запустить службу с микрофоном можно только с экрана; уже запущенная живёт и в фоне
        PlayService.set(getContext(), play, rule.on && (rule.front || PlayService.earUp), !h.isEmpty(), "wifi".equals(h) || "battery".equals(h), h.isEmpty() ? "Начните с обращения: «" + wake + ", …»" : heldText(h));
    }

    private void heard(JSObject o) {
        if ("busy".equals(o.getString("ev"))) {
            keep();
            if ("battery".equals(o.getString("why"))) PlayService.tell(getContext(), "«Свет» перестал слушать", "Заряд телефона ниже " + Ear.LOW + " %. Поставьте на зарядку — продолжу сама.");
            else if ("".equals(o.getString("why"))) PlayService.tell(getContext(), "", "");
        }
        notifyListeners("voice", o);
    }

    /** «Выключить» в уведомлении: микрофон закрывается здесь же, страница узнаёт следом. */
    private void earOff(String by) {
        want = rule.on = false;
        if (voice != null) voice.stop();
        keep();
        notifyListeners("voice", new JSObject().put("ev", "off").put("by", by));
    }

    private boolean noteOk() {
        return androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    private JSObject earInfo() {
        android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return new JSObject().put("on", rule.on).put("up", PlayService.earUp).put("held", voice == null ? "" : voice.held()).put("where", rule.where()).put("free", pm.isIgnoringBatteryOptimizations(getContext().getPackageName())).put("note", noteOk()).put("brand", android.os.Build.MANUFACTURER.toLowerCase(java.util.Locale.ROOT));
    }

    private void earSet(PluginCall call) {
        rule.on = Boolean.TRUE.equals(call.getBoolean("on", false));
        wake = call.getString("wake", wake);
        rule.learn();
        main.post(() -> { keep(); call.resolve(earInfo()); });
    }

    @PermissionCallback
    private void noteAsked(PluginCall call) {
        if (noteOk()) earSet(call);
        else call.reject("без уведомления «Слушаю» в фоне не слушаю: не было бы видно, что микрофон открыт. Разрешите: Настройки → Приложения → Свет → Уведомления");
    }

    /** Открыть нужное место настроек телефона. */
    private void fix(String what) {
        Uri me = Uri.parse("package:" + getContext().getPackageName());
        if ("home".equals(what)) {
            rule.here();
            return;
        }
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me);
        try {
            getActivity().startActivity("battery".equals(what) ? new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, me) : i);
        } catch (Exception e) { getActivity().startActivity(i); }
    }
    private NsdManager.RegistrationListener linkAdvert = null;

    private synchronized ModelPack packs() {
        if (packs == null) packs = new ModelPack(new File(getContext().getNoBackupFilesDir(), "models")); // не в резервную копию: гигабайты
        return packs;
    }

    private synchronized void startVoice() {
        if (voice != null) return;
        voice = new Voice(getContext(), packs(), rule, o -> main.post(() -> heard(o)));
        File libs = new File(getContext().getApplicationInfo().nativeLibraryDir);
        llm = new Llm(new File(libs, "libllama-server.so"), libs, new File(getContext().getNoBackupFilesDir(), "llm"));
        link = new VoiceLink();
        link.music = music = new MusicLink(dir("link"), what -> main.post(() -> notifyListeners("music", new JSObject().put("ev", what))));
        link.game = game = new GameLink(() -> main.post(() -> notifyListeners("game", new JSObject())));
        try {
            NsdServiceInfo s = new NsdServiceInfo();
            s.setServiceName("Svet voice " + phoneName());
            s.setServiceType("_svetvoice._tcp");
            s.setPort(linkPort = link.start());
            NsdManager.RegistrationListener a = new NsdManager.RegistrationListener() {
                @Override public void onRegistrationFailed(NsdServiceInfo x, int code) {}
                @Override public void onUnregistrationFailed(NsdServiceInfo x, int code) {}
                @Override public void onServiceRegistered(NsdServiceInfo x) {}
                @Override public void onServiceUnregistered(NsdServiceInfo x) {}
            };
            ((NsdManager) getContext().getSystemService(Context.NSD_SERVICE)).registerService(s, NsdManager.PROTOCOL_DNS_SD, a);
            linkAdvert = a;
        } catch (Exception e) { /* без ноутбука: своя модель или словарь */ }
    }

    private synchronized void stopVoice() {
        if (voice == null) return;
        voice.stop();
        llm.stop();
        link.stop();
        if (linkAdvert != null) try { ((NsdManager) getContext().getSystemService(Context.NSD_SERVICE)).unregisterService(linkAdvert); } catch (Exception e) { /* уже снята */ }
        voice = null;
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        listen(false);
        rule.front = false;
        Voice v = voice;
        if (v == null) return;
        boolean one = v.once();
        if (one || !rule.on || !PlayService.earUp) v.stop(); // без службы слушания Android в фоне микрофон не даёт
        else v.poke();
        if (one) notifyListeners("voice", new JSObject().put("ev", "silence")); // фразу по кнопке прервали; постоянное слушание страница включит снова сама
    }

    /** Почему умная модель здесь не запустится; пусто — запустится. */
    private String llmBad() {
        if (!llm.can() || android.os.Build.VERSION.SDK_INT < 28) return "этот телефон её не запустит (нужен Android 9 и новее, 64 бита)";
        android.app.ActivityManager.MemoryInfo m = new android.app.ActivityManager.MemoryInfo();
        ((android.app.ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(m);
        return m.totalMem < 5_000_000_000L ? "телефону не хватает памяти (нужно от 6 ГБ)" : "";
    }

    private File gguf() {
        File d = packs().dir(VOICE_PACK);
        File[] l = d == null || !llmBad().isEmpty() ? null : d.listFiles((x, n) -> n.endsWith(".gguf"));
        return l == null || l.length == 0 ? null : l[0];
    }

    @PluginMethod
    public void voice(final PluginCall call) {
        if ("begin".equals(call.getString("cmd")) && getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAlias("mic", call, "micAsked");
            return;
        }
        if ("bg".equals(call.getString("cmd"))) {
            if (Boolean.TRUE.equals(call.getBoolean("on", false)) && !noteOk()) {
                if (android.os.Build.VERSION.SDK_INT >= 33 && getPermissionState("note") != PermissionState.GRANTED) requestPermissionForAlias("note", call, "noteAsked");
                else noteAsked(call);
            } else earSet(call);
            return;
        }
        (java.util.Arrays.asList("begin", "end", "stop", "mute").contains(call.getString("cmd")) ? order : pool).execute(() -> {
            try {
                startVoice();
                call.resolve(voiceDo(call.getString("cmd", ""), call));
            } catch (Throwable e) { call.reject(msg(e)); }
        });
    }

    @PermissionCallback
    private void micAsked(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) voice(call);
        else call.reject("телефон не дал доступ к микрофону: Настройки → Приложения → Свет → Разрешения → Микрофон");
    }

    private JSObject voiceDo(String cmd, PluginCall call) throws Exception {
        JSObject r = new JSObject();
        File g = gguf();
        switch (cmd) {
            case "info":
                r.put("asr", voice.kind()).put("link", new JSObject().put("on", link.on()).put("name", link.name()).put("can", link.can()).put("port", linkPort)).put("ear", earInfo());
                if (g == null && packs().dir(VOICE_PACK) != null) r.put("why", llmBad());
                if (g != null) r.put("llm", new JSObject().put("by", "cpu").put("state", llm.step).put("load", llm.load).put("why", llm.why));
                break;
            case "begin": {
                boolean a = Boolean.TRUE.equals(call.getBoolean("always", false));
                if (a) want = true;
                if (rule.front || (a && rule.on && PlayService.earUp)) voice.begin(a); // свёрнуто и в фоне не слушаем — начнёт, когда вернутся на экран
                break;
            }
            case "end": voice.end(); break;
            case "stop": want = false; voice.stop(); break;
            case "fix": fix(call.getString("what", "")); break;
            case "feed": { // проверка на эмуляторе: запись вместо микрофона, через ms
                if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) throw new IOException("?");
                byte[] b = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
                short[] x = new short[b.length / 2];
                for (int i = 0; i < x.length; i++) x[i] = (short) ((b[2 * i] & 255) | (b[2 * i + 1] << 8));
                main.postDelayed(() -> { if (voice != null) voice.feed(x); }, call.getInt("ms", 0));
                break;
            }
            case "mute": voice.mute = Boolean.TRUE.equals(call.getBoolean("on", false)); break;
            case "warm":
                if (link.on()) try { link.ask("{\"warm\":true}", 3000); } catch (IOException e) { /* ноутбук отошёл */ } // пусть и ноутбук готовит модель
                voice.warm();
                if (g != null && !link.on()) llm.ready(g, call.getString("body", ""));
                break;
            case "llm":
                if (g == null) throw new IOException("нет модели");
                r.put("a", llm.ask(g, call.getString("warm", ""), call.getString("body", ""), 25000));
                break;
            case "link": r.put("a", link.ask(call.getString("q", "{}"), call.getInt("ms", 14000))); break;
            case "file": { // проверка на эмуляторе: 16 кГц, 16 бит
                byte[] b = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
                float[] x = new float[b.length / 2];
                for (int i = 0; i < x.length; i++) x[i] = (short) ((b[2 * i] & 255) | (b[2 * i + 1] << 8)) / 32768f;
                return voice.file(x);
            }
            default: throw new IOException("?");
        }
        return r;
    }

    // ---------- голос помощника: звук считает ноутбук, играет телефон — с динамика или с Bluetooth (say-host.js → Speaker) ----------
    private Speaker speaker = null;

    @PluginMethod
    public void say(final PluginCall call) {
        order.execute(() -> {
            try {
                synchronized (this) { if (speaker == null) speaker = new Speaker(getContext(), o -> main.post(() -> notifyListeners("say", o))); }
                switch (call.getString("cmd", "")) {
                    case "play": call.resolve(speaker.play(Base64.decode(call.getString("pcm", ""), Base64.DEFAULT), call.getInt("sr", 40000), "bt".equals(call.getString("out", "phone")), call.getInt("id", 0), Boolean.TRUE.equals(call.getBoolean("more", false)))); break;
                    case "feed": speaker.feed(call.getInt("id", 0), Base64.decode(call.getString("pcm", ""), Base64.DEFAULT), Boolean.TRUE.equals(call.getBoolean("last", false))); call.resolve(); break;
                    case "stop": speaker.stop(); call.resolve(); break;
                    case "outs": call.resolve(new JSObject().put("bt", speaker.bluetooth())); break;
                    default: throw new IOException("?");
                }
            } catch (Throwable e) { call.reject(msg(e)); }
        });
    }

    // ---------- музыку разбирает ноутбук (music-pc.js → MusicLink → windows/jobs.js) ----------
    /** Игровой режим: ноутбуки на связи ('list') и команда одному или всем ('send'; GameLink). */
    @PluginMethod
    public void game(final PluginCall call) {
        pool.execute(() -> {
            try {
                startVoice();
                JSObject r = new JSObject();
                if ("send".equals(call.getString("cmd", ""))) r.put("ok", game.send(call.getString("id", ""), call.getString("q", "{}")));
                com.getcapacitor.JSArray l = new com.getcapacitor.JSArray();
                for (String s : game.list()) l.put(s);
                call.resolve(r.put("list", l));
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void music(final PluginCall call) {
        pool.execute(() -> {
            try {
                startVoice();
                JSObject r = new JSObject();
                String key = call.getString("key", "");
                switch (call.getString("cmd", "")) {
                    case "info": break;
                    case "want": music.want(call.getString("want", "{}")); break;
                    case "part": music.part(key, Base64.decode(call.getString("data", ""), Base64.DEFAULT), Boolean.TRUE.equals(call.getBoolean("first", false)), Boolean.TRUE.equals(call.getBoolean("last", false))); break;
                    case "drop": music.drop(key); break;
                    case "take": r.put("text", music.take(key)); break;
                    case "used": music.used(key); break;
                    default: throw new IOException("?");
                }
                call.resolve(r.put("on", music.on()).put("bye", music.bye()).put("state", music.state()).put("done", new JSONArray(music.done())).put("port", linkPort));
            } catch (Throwable e) { call.reject(msg(e)); }
        });
    }

    // ---------- файлы моделей ----------
    /** Файлы моделей поменялись — постоянное слушание продолжается, уже с новыми. */
    private void again() {
        if (voice != null && want && !voice.on() && (rule.front || (rule.on && PlayService.earUp))) voice.begin(true);
    }

    private JSObject modelsInstall(List<Uri> l) throws Exception {
        if (voice != null) voice.drop();
        if (llm != null) llm.stop();
        JSObject out = new JSObject().put("done", new JSONArray()).put("need", new JSONArray());
        final long[] told = { 0 };
        for (int k = 0; k < l.size(); k++) {
            final int n = k;
            try (InputStream in = new java.io.BufferedInputStream(getContext().getContentResolver().openInputStream(l.get(k)), 1 << 16)) {
                JSONObject r = packs().install(in, v -> {
                    if (System.currentTimeMillis() - told[0] < 200) return;
                    told[0] = System.currentTimeMillis();
                    main.post(() -> notifyListeners("models", new JSObject().put("v", (n + v) / l.size())));
                });
                for (String q : new String[] { "done", "need" }) for (int i = 0; i < r.getJSONArray(q).length(); i++) out.getJSONArray(q).put(r.getJSONArray(q).get(i));
            } catch (Exception e) { again(); throw new IOException(nameOf(l.get(k)) + ": " + msg(e)); }
        }
        again();
        return out;
    }

    @PluginMethod
    public void models(final PluginCall call) {
        final String cmd = call.getString("cmd", "");
        if ("pick".equals(cmd)) {
            startActivityForResult(call, new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), "modelsPicked");
            return;
        }
        pool.execute(() -> {
            try {
                JSObject r = new JSObject();
                if ("list".equals(cmd)) r.put("list", packs().list());
                else if ("remove".equals(cmd)) {
                    if (voice != null) voice.drop();
                    if (llm != null) llm.stop();
                    packs().remove(call.getString("id", ""));
                    again();
                } else if ("page".equals(cmd) && (call.getString("url", "").startsWith("https://github.com/smanager7777777/signaly-light/releases/") || call.getString("url", "").startsWith("https://ru.wikipedia.org/?curid=") || "https://open-meteo.com/".equals(call.getString("url", "")))) getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(call.getString("url"))));
                else if ("file".equals(cmd)) r = modelsInstall(Collections.singletonList(Uri.fromFile(new File(getContext().getFilesDir(), PackServer.cleanName(call.getString("name")))))); // проверка на эмуляторе
                else throw new IOException("?");
                call.resolve(r);
            } catch (Exception e) { call.reject(msg(e)); }
        });
    }

    @ActivityCallback
    private void modelsPicked(final PluginCall call, ActivityResult r) {
        if (call == null) return;
        final List<Uri> l = new ArrayList<>();
        Intent i = r.getResultCode() == Activity.RESULT_OK ? r.getData() : null;
        ClipData c = i == null ? null : i.getClipData();
        if (c != null) for (int k = 0; k < c.getItemCount(); k++) l.add(c.getItemAt(k).getUri());
        else if (i != null && i.getData() != null) l.add(i.getData());
        if (l.isEmpty()) { call.resolve(new JSObject().put("none", true)); return; }
        pool.execute(() -> { try { call.resolve(modelsInstall(l)); } catch (Exception e) { call.reject(msg(e)); } });
    }
}
