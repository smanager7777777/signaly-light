package com.signaly.svet;

import android.app.Activity;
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
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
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

/** Мост страниц к телефону (host.js): поиск в сети, запросы мимо WebView, экран и служба показа, пакеты .svetpack. */
@CapacitorPlugin(name = "Svet")
public class SvetPlugin extends Plugin {

    static final int PORT = 47811;
    static final String SERVICE = "_svet._tcp";
    private final ExecutorService pool = Executors.newFixedThreadPool(48);
    private final Handler main = new Handler(Looper.getMainLooper());
    private PackServer server = null;
    private NsdManager.RegistrationListener advert = null;
    private ConnectivityManager.NetworkCallback wifiWatch = null;
    private File saving = null;

    @Override
    public void load() {
        bindWifi();
        for (String d : new String[] { "out", "in" }) { // остатки прошлых запусков
            File[] l = dir(d).listFiles();
            if (l != null) for (File f : l) f.delete();
        }
        take(getActivity().getIntent());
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
        PlayService.set(getContext(), false);
        pool.shutdownNow();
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
                }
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
            KeepWebView.playing = play;
            PlayService.set(getContext(), play);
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
}
