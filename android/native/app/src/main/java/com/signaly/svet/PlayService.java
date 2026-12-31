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
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Служба: пока идёт показ или приложение слушает в фоне, Android не усыпляет его, процессор и Wi-Fi; в шторке — уведомление, у слушания — с кнопкой «Выключить».
 * Микрофон в фоне Android даёт только службе с типом microphone, запущенной, пока приложение на экране. Поэтому она включается вместе с настройкой
 * и живёт, пока та включена: из фона такую службу уже не запустить. Всё состояние — в главном потоке.
 */
public class PlayService extends Service {

    private static final int ID = 1, TOLD = 2;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static boolean play = false, ear = false, quiet = false, rest = false, asked = false;
    private static String text = "";
    private static PlayService me = null;
    /** Служба слушания запущена: с этой минуты микрофон доступен и в фоне. */
    static volatile boolean earUp = false;
    /** Нажали «Выключить» в уведомлении. */
    static volatile Runnable off = null;

    private PowerManager.WakeLock cpu = null;
    private WifiManager.WifiLock wifi = null;
    private int type = -1;

    /** p — идёт показ, e — слушание в фоне включено, q — сейчас микрофон отпущен, r — надолго (не дома, мало заряда): процессор не держать, t — строка уведомления. */
    static void set(final Context c, final boolean p, final boolean e, final boolean q, final boolean r, final String t) {
        main.post(() -> {
            play = p;
            ear = e;
            quiet = q;
            rest = r;
            text = t;
            if (me != null) me.apply();
            else if ((p || e) && !asked) try {
                ContextCompat.startForegroundService(c, new Intent(c, PlayService.class));
                asked = true;
            } catch (Exception x) { /* не разрешено из фона — показ продолжится, пока приложение на экране */ }
            // служба ещё запускается — состояние она прочитает сама; остановить её до startForeground нельзя: это падение
        });
    }

    /** Разовое сообщение: перестала слушать и почему. Пустое — убрать. */
    static void tell(Context c, String title, String t) {
        NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
        if (title.isEmpty()) {
            nm.cancel(TOLD);
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel("told", "Перестала слушать", NotificationManager.IMPORTANCE_DEFAULT));
        nm.notify(TOLD, new NotificationCompat.Builder(c, "told").setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(t).setStyle(new NotificationCompat.BigTextStyle().bigText(t)).setContentIntent(open(c)).setAutoCancel(true).build());
    }

    private static PendingIntent open(Context c) {
        return PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent self(int n, String action) {
        return PendingIntent.getService(this, n, new Intent(this, PlayService.class).setAction(action), PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    private Notification note() {
        String ch = ear ? "ear" : "play";
        if (Build.VERSION.SDK_INT >= 26) ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(new NotificationChannel(ch, ear ? "Слушаю в фоне" : "Показ", NotificationManager.IMPORTANCE_LOW));
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, ch).setSmallIcon(R.drawable.ic_stat).setContentTitle(!ear ? "Свет: идёт показ" : quiet ? "Пока не слушаю" : "Слушаю").setContentIntent(open(this)).setOngoing(true).setSilent(true);
        if (ear) {
            String t = text + (play ? " · идёт показ" : "");
            b.setContentText(t).setStyle(new NotificationCompat.BigTextStyle().bigText(t)).addAction(0, "Выключить", self(1, "off"));
            b.setDeleteIntent(self(2, "again")); // Android 14 даёт смахнуть и постоянное: пока микрофон открыт, вернуть на место
            b.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return b.build();
    }

    /** 0 — обычная служба показа; тип микрофона есть с Android 11, «особое использование» — с Android 14. */
    private int types(boolean mic) {
        int t = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0;
        return mic && Build.VERSION.SDK_INT >= 30 ? t | ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : t;
    }

    private void apply() {
        if (!play && !ear) {
            earUp = false;
            if (me == this) {
                me = null;
                asked = false;
            }
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            stopSelf();
            return;
        }
        int want = types(ear);
        if (want != type || ear != earUp) try {
            ServiceCompat.startForeground(this, ID, note(), want);
            type = want;
            earUp = ear;
        } catch (Exception e) { // включить микрофон из фона Android не даёт: приложение должно быть на экране
            earUp = false;
            if (type < 0) ServiceCompat.startForeground(this, ID, note(), type = types(false));
        } else ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(ID, note());
        locks();
    }

    private void locks() {
        boolean need = play || !rest;
        if (cpu == null) {
            cpu = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "svet:play");
            cpu.setReferenceCounted(false);
            wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(Build.VERSION.SDK_INT >= 34 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF, "svet:play");
            wifi.setReferenceCounted(false);
        }
        if (need && !cpu.isHeld()) cpu.acquire(); else if (!need && cpu.isHeld()) cpu.release();
        // Wi-Fi на полной скорости нужен только потоку на ленту: просто слушать он не помогает, а батарею расходует
        if (play && !wifi.isHeld()) wifi.acquire(); else if (!play && wifi.isHeld()) wifi.release();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        String a = i == null || i.getAction() == null ? "" : i.getAction();
        if (me == null && !a.isEmpty()) { // кнопка уже остановленной службы
            stopSelf();
            return START_NOT_STICKY;
        }
        if (a.equals("off")) {
            Runnable f = off;
            if (f != null) f.run();
            return START_NOT_STICKY;
        }
        me = this;
        if (type < 0 && !play && !ear) ServiceCompat.startForeground(this, ID, note(), type = types(false)); // обещанный startForeground — и сразу остановиться
        apply();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        if (me == this) {
            me = null;
            asked = false;
            earUp = false;
        }
        if (cpu != null && cpu.isHeld()) cpu.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent i) { // приложение смахнули из списка: страницы больше нет — слушать и светить некому
        play = ear = false;
        apply();
    }
}
