package com.signaly.svet;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/** Служба показа: пока играет сценарий или «Звук → свет», Android не усыпляет приложение, процессор и Wi-Fi. */
public class PlayService extends Service {

    private static boolean on = false;
    private PowerManager.WakeLock cpu = null;
    private WifiManager.WifiLock wifi = null;

    static void set(Context c, boolean v) {
        if (v == on) return;
        try {
            if (v) ContextCompat.startForegroundService(c, new Intent(c, PlayService.class));
            else c.startService(new Intent(c, PlayService.class).setAction("stop")); // не stopService: до startForeground это падение
            on = v;
        } catch (Exception e) { /* не разрешено из фона — показ продолжится, пока приложение на экране */ }
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel("play", "Показ", NotificationManager.IMPORTANCE_LOW);
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(ch);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, "play").setSmallIcon(R.drawable.ic_stat).setContentTitle("Свет: идёт показ").setContentIntent(open).setOngoing(true).setSilent(true).build();
        ServiceCompat.startForeground(this, 1, n, Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0);
        if (i == null || "stop".equals(i.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (cpu == null) {
            cpu = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "svet:play");
            cpu.acquire(12 * 3600 * 1000L);
            wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(Build.VERSION.SDK_INT >= 34 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF, "svet:play");
            wifi.acquire();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        on = false;
        if (cpu != null && cpu.isHeld()) cpu.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent i) {
        stopSelf();
    }
}
