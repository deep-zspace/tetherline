package dev.clauderemote;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.RecognizerIntent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.ArrayList;

/**
 * Claude Remote for Android: a thin native shell around the bridge's phone UI.
 * Adds what a browser page can't do well: native voice input, notifications while
 * the app is in the background, QR deep-link pairing and a back button that
 * navigates inside the app.
 */
public class MainActivity extends Activity {
    static final String CHANNEL = "claude-remote";
    static final int REQ_VOICE = 41;
    static final int NOTIF_ID = 7;

    private WebView web;
    private FrameLayout root;
    private SharedPreferences prefs;
    static volatile boolean foreground = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("claude-remote", MODE_PRIVATE);
        createChannel();

        web = new WebView(this);
        root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        styleSystemBars();

        // Edge-to-edge (Android 15+): pad the container by the system bars and the keyboard
        // (a WebView ignores its own padding).
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            }
            return insets;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setUserAgentString(s.getUserAgentString() + " ClaudeRemoteAndroid/0.1");
        web.addJavascriptInterface(new Bridge(), "ClaudeRemoteNative");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String base = prefs.getString("base", null);
                if ("clauderemote".equals(u.getScheme())) { handlePairUri(u); return true; }
                if (base != null && u.toString().startsWith(base)) return false;
                if ("file".equals(u.getScheme())) return false;
                // Links in Claude's messages open in the real browser.
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, int code, String desc, String url) {
                if (url != null && url.startsWith("file:")) return;
                view.loadUrl("file:///android_asset/offline.html");
            }
        });

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }

        if (!handleIntent(getIntent())) loadHome();
    }

    void loadHome() {
        String base = prefs.getString("base", null);
        if (base == null) web.loadUrl("file:///android_asset/setup.html");
        else web.loadUrl(base + "/");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    boolean handleIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return false;
        Uri u = intent.getData();
        if ("clauderemote".equals(u.getScheme())) { handlePairUri(u); return true; }
        return false;
    }

    void handlePairUri(Uri u) {
        String base = u.getQueryParameter("u");
        String token = u.getQueryParameter("t");
        if (base == null || token == null) { Toast.makeText(this, "That pairing link is incomplete", Toast.LENGTH_LONG).show(); return; }
        pair(base, token);
    }

    void pair(String base, String token) {
        while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        prefs.edit().putString("base", base).apply();
        web.loadUrl(base + "/#token=" + Uri.encode(token));
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        web.onResume();
        stopService(new Intent(this, KeepAliveService.class));
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(NOTIF_ID);
    }

    @Override
    protected void onPause() {
        super.onPause();
        foreground = false;
        // Deliberately not pausing the WebView: it keeps the live connection so
        // approvals can notify you. The foreground service stops Android from
        // freezing the app while you're away.
        if (prefs.getString("base", null) != null && prefs.getBoolean("background", true)) {
            Intent svc = new Intent(this, KeepAliveService.class);
            try {
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
            } catch (Exception ignored) { /* not allowed right now; notifications still work while the process lives */ }
        }
    }

    @Override
    protected void onDestroy() {
        stopService(new Intent(this, KeepAliveService.class));
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.onNativeBack && window.onNativeBack()) ? 'yes' : 'no'", r -> {
            if (r == null || !r.contains("yes")) moveTaskToBack(true);
        });
    }

    @Override
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        styleSystemBars();
    }

    void styleSystemBars() {
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int bg = dark ? Color.parseColor("#262624") : Color.parseColor("#faf9f5");
        getWindow().getDecorView().setBackgroundColor(bg);
        if (web != null) web.setBackgroundColor(bg);
        if (root != null) root.setBackgroundColor(bg);
        getWindow().setStatusBarColor(bg);
        getWindow().setNavigationBarColor(bg);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        }
    }

    // ------------------------------------------------------------------ voice
    void startVoice() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Tell Claude…");
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        try {
            startActivityForResult(i, REQ_VOICE);
            js("window.onNativeVoiceState && window.onNativeVoiceState(true)");
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No speech recognizer found. Install or enable the Google app.", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req != REQ_VOICE) return;
        js("window.onNativeVoiceState && window.onNativeVoiceState(false)");
        if (result != RESULT_OK || data == null) return;
        ArrayList<String> r = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        if (r == null || r.isEmpty()) return;
        js("window.onNativeVoice && window.onNativeVoice(" + JSONObject.quote(r.get(0)) + ")");
    }

    void js(String code) { runOnUiThread(() -> web.evaluateJavascript(code, null)); }

    // ------------------------------------------------------------------ notifications
    void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Claude needs you", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Approvals, questions, plans and replies from Claude");
        ch.enableVibration(true);
        nm.createNotificationChannel(ch);
        NotificationChannel bg = new NotificationChannel(KeepAliveService.CHANNEL, "Background connection", NotificationManager.IMPORTANCE_MIN);
        bg.setDescription("Keeps Claude Remote connected while it's in the background");
        nm.createNotificationChannel(bg);
    }

    void notifyUser(String title, String body) {
        vibrate();
        if (foreground) return;   // the in-app card is enough
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setColor(Color.parseColor("#d97757"));
        try { ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTIF_ID, b.build()); } catch (SecurityException ignored) { }
    }

    void vibrate() {
        Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        if (v == null) return;
        if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(new long[]{0, 60, 60, 60}, -1));
    }

    // ------------------------------------------------------------------ JS bridge
    class Bridge {
        @JavascriptInterface public boolean isNative() { return true; }
        @JavascriptInterface public void startVoice() { runOnUiThread(MainActivity.this::startVoice); }
        @JavascriptInterface public void notify(String title, String body) { runOnUiThread(() -> notifyUser(title, body)); }
        @JavascriptInterface public void clearNotification() { ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(NOTIF_ID); }
        @JavascriptInterface public void pair(String link) {
            runOnUiThread(() -> {
                try {
                    Uri u = Uri.parse(link.trim());
                    if ("clauderemote".equals(u.getScheme())) { handlePairUri(u); return; }
                    String frag = u.getFragment();
                    String token = frag != null && frag.startsWith("token=") ? Uri.decode(frag.substring(6)) : null;
                    if (token == null || u.getScheme() == null) { Toast.makeText(MainActivity.this, "Paste the full link from the pairing screen", Toast.LENGTH_LONG).show(); return; }
                    String base = u.getScheme() + "://" + u.getEncodedAuthority();
                    MainActivity.this.pair(base, token);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Invalid link", Toast.LENGTH_LONG).show();
                }
            });
        }
        @JavascriptInterface public void unpair() { runOnUiThread(() -> { prefs.edit().remove("base").apply(); web.clearCache(false); web.loadUrl("file:///android_asset/setup.html"); }); }
        @JavascriptInterface public void retry() { runOnUiThread(MainActivity.this::loadHome); }
        @JavascriptInterface public String server() { return prefs.getString("base", ""); }
        @JavascriptInterface public void setBackground(boolean on) { prefs.edit().putBoolean("background", on).apply(); }
    }
}
