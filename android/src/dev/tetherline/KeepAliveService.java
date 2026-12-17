package dev.tetherline;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps the app process (and its live WebView connection) alive while backgrounded. */
public class KeepAliveService extends Service {
    static final String CHANNEL = "tetherline-bg";
    static final String ACTION_STOP = "dev.tetherline.STOP_KEEPALIVE";
    static volatile boolean running = false;   // so a recreated activity still knows to stop it

    /**
     * Stop the service by asking it, never with stopService(): a service started with
     * startForegroundService() that is stopped before it reaches startForeground() makes Android kill
     * the app (ForegroundServiceDidNotStartInTimeException). That happens when the screen goes off and
     * on again quickly. Commands are handled in order, so the service always goes foreground first.
     */
    static void stop(android.content.Context ctx) {
        try { ctx.startService(new Intent(ctx, KeepAliveService.class).setAction(ACTION_STOP)); }
        catch (Exception e) { /* the app is in the background: the service stops with the process */ }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean stop = intent != null && ACTION_STOP.equals(intent.getAction());
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE);
        Notification n = (Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this))
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Tetherline is connected")
                .setContentText("You'll be notified when Claude needs you")
                .setContentIntent(pi)
                .setOngoing(true)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(3, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            else startForeground(3, n);
        } catch (Exception e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (stop) {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
            stopSelf();
        } else running = true;
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() { running = false; super.onDestroy(); }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
