package com.signaly.svet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.AudioManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.RouteInfo;
import android.os.BatteryManager;
import android.os.SystemClock;
import java.net.Inet4Address;

/**
 * Когда постоянное слушание уступает микрофон (hold): call — звонок; а в фоне ещё wifi — телефон не в домашней сети, battery — мало заряда.
 * Занял микрофон другое приложение — это слышит сам Voice (app). Домашняя сеть — та, в которой слушание в фоне включили; имя Wi-Fi Android
 * без доступа к местоположению не говорит, поэтому сеть узнаётся по роутеру и адресам.
 */
class Ear {

    static final int LOW = 20, ENOUGH = 25;
    private final Context c;
    private final AudioManager am;
    private final SharedPreferences mem;
    private final Runnable changed;
    /** Слушать в фоне включено; приложение на экране. */
    volatile boolean on = false, front = false;
    private volatile String net = "";
    private volatile long callAt = -9999, batAt = -99999;
    private volatile boolean low = false;
    private final BroadcastReceiver power = new BroadcastReceiver() {
        @Override
        public void onReceive(Context x, Intent i) {
            batAt = -99999;
            changed.run();
        }
    };

    Ear(Context c, Runnable changed) {
        this.c = c.getApplicationContext();
        this.changed = changed;
        am = (AudioManager) this.c.getSystemService(Context.AUDIO_SERVICE);
        mem = this.c.getSharedPreferences("svet", Context.MODE_PRIVATE);
        IntentFilter f = new IntentFilter(Intent.ACTION_POWER_CONNECTED);
        f.addAction(Intent.ACTION_POWER_DISCONNECTED);
        f.addAction(Intent.ACTION_BATTERY_LOW);
        f.addAction(Intent.ACTION_BATTERY_OKAY);
        this.c.registerReceiver(power, f); // это сообщения самой системы: открывать приёмник другим приложениям не нужно
    }

    void close() {
        try { c.unregisterReceiver(power); } catch (Exception e) { /* уже снят */ }
    }

    /** Сеть Wi-Fi поменялась; null — отключилась. */
    void wifi(LinkProperties p) {
        String gate = "", mine = "";
        if (p != null) {
            for (RouteInfo r : p.getRoutes()) if (r.isDefaultRoute() && r.getGateway() instanceof Inet4Address) gate = r.getGateway().getHostAddress();
            for (LinkAddress a : p.getLinkAddresses()) if (a.getAddress() instanceof Inet4Address) {
                String h = a.getAddress().getHostAddress();
                mine = h.substring(0, h.lastIndexOf('.')) + "/" + a.getPrefixLength();
            }
        }
        String n = mine.isEmpty() ? "" : gate + " " + mine + (p.getDomains() == null ? "" : " " + p.getDomains());
        if (n.equals(net)) return;
        net = n;
        learn();
        changed.run();
    }

    /** Первая сеть, в которой включили, — домашняя. */
    void learn() {
        if (on && front && !net.isEmpty() && home().isEmpty()) here();
    }

    void here() {
        if (!net.isEmpty()) mem.edit().putString("home", net).apply();
        changed.run();
    }

    private String home() {
        return mem.getString("home", "");
    }

    /** home — дома, other — другая сеть, none — без Wi-Fi. */
    String where() {
        return net.isEmpty() ? "none" : net.equals(home()) ? "home" : "other";
    }

    private void battery() {
        long now = SystemClock.elapsedRealtime();
        if (now - batAt < 20000) return;
        batAt = now;
        Intent i = c.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (i == null) return;
        int v = i.getIntExtra(BatteryManager.EXTRA_LEVEL, 100) * 100 / Math.max(1, i.getIntExtra(BatteryManager.EXTRA_SCALE, 100));
        low = i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) == 0 && v < (low ? ENOUGH : LOW); // не прыгать туда-сюда у самой границы
    }

    /** Почему сейчас не слушать; пусто — слушать. */
    String hold() {
        long now = SystemClock.elapsedRealtime();
        if (am.getMode() != AudioManager.MODE_NORMAL) callAt = now; // звонит, разговор по телефону или в мессенджере
        if (now - callAt < 1500) return "call";
        if (front) return "";
        if (!"home".equals(where())) return "wifi";
        battery();
        return low ? "battery" : "";
    }
}
