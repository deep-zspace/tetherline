package dev.tetherline;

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
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.RecognizerIntent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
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
 * Tetherline for Android: a thin native shell around the bridge's phone UI.
 * Adds what a browser page can't do well: native voice input, notifications while
 * the app is in the background, QR deep-link pairing and a back button that
 * navigates inside the app.
 */
public class MainActivity extends Activity {
    static final String CHANNEL = "tetherline";
    static final int REQ_VOICE = 41;
    static final int REQ_FILE = 42;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;

    /** Remove the empty MediaStore entry when no photo was taken. */
    void dropCameraUri() {
        if (cameraUri == null) return;
        try { getContentResolver().delete(cameraUri, null, null); } catch (Exception ignored) { }
        cameraUri = null;
    }
    static final int NOTIF_ID = 7;

    private WebView web;
    private boolean keepAliveStarted = false;   // only then is there a service to stop
    private volatile boolean pageReady = false;
    private volatile boolean darkBars = true;
    private FrameLayout root;
    private SharedPreferences prefs;
    static volatile boolean foreground = false;
    // Android's Wi-Fi power saving parks the radio between packets, adding ~250 ms to the first message
    // after any pause. While Tetherline is on screen we ask for low-latency Wi-Fi; it's released on pause.
    WifiManager.WifiLock wifiLock;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("tetherline", MODE_PRIVATE);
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
        s.setUserAgentString(s.getUserAgentString() + " TetherlineAndroid/0.4");
        web.addJavascriptInterface(new Bridge(), "TetherlineNative");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                // Camera: the photo is written to a MediaStore entry we create (no FileProvider needed).
                Intent cam = null;
                cameraUri = null;
                try {
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, "tetherline-" + System.currentTimeMillis() + ".jpg");
                    v.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                    if (Build.VERSION.SDK_INT >= 29) v.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Tetherline");
                    cameraUri = getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                    if (cameraUri != null) {
                        cam = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                        cam.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, cameraUri);
                        cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    }
                } catch (Exception e) { cam = null; }
                Intent launch;
                if (params.isCaptureEnabled() && cam != null) {
                    launch = cam;
                } else {
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("image/*");
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    launch = Intent.createChooser(pick, "Attach photo");
                    if (cam != null) launch.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                }
                try { startActivityForResult(launch, REQ_FILE); }
                catch (ActivityNotFoundException e) { fileCallback = null; dropCameraUri(); return false; }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) { pageReady = false; }
            @Override public void onPageFinished(WebView view, String url) { pageReady = true; }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("tetherline".equals(u.getScheme())) { handleDeepLink(u); return true; }
                if (u.toString().startsWith("file:///android_asset/")) return false;
                // Frames (file previews use a sandboxed srcdoc frame) load their own content and never navigate away.
                if (!req.isForMainFrame()) return !"about".equals(u.getScheme());
                // Links in Claude's messages open in the real browser.
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }

        });

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }

        if (!handleIntent(getIntent())) loadHome();
    }

    /** The app UI ships inside the APK and talks to every paired computer directly. */
    void loadHome() { web.loadUrl("file:///android_asset/app/index.html"); }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    boolean handleIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return false;
        Uri u = intent.getData();
        // Every deep-link path loads the app page itself when it isn't showing yet.
        if ("tetherline".equals(u.getScheme())) { handleDeepLink(u); return true; }
        return false;
    }

    boolean isAppPage() {
        String url = web.getUrl();
        return url != null && url.startsWith("file:///android_asset/app/index.html");
    }

    /** tetherline://pair (QR pairing on the same network) or tetherline://auth (back from GitHub sign-in). */
    void handleDeepLink(Uri u) {
        String host = u.getHost();
        if ("pair".equals(host)) handlePairUri(u);
        else if ("auth".equals(host)) handleAuthUri(u);
        else if (!isAppPage()) loadHome();
    }

    void handlePairUri(Uri u) {
        String base = u.getQueryParameter("u");
        String code = normalizeCode(u.getQueryParameter("c"));
        if (base == null || code == null) { Toast.makeText(this, "That pairing link is incomplete. Get a new one in VS Code.", Toast.LENGTH_LONG).show(); if (!isAppPage()) loadHome(); return; }
        pair(base, code);
    }

    /**
     * Pairing codes: 8 Crockford base32 characters. Same rules as normalizeCode in e2e.js
     * (uppercase, O->0, I/L->1, separators dropped); returns null unless exactly 8 valid characters.
     */
    static String normalizeCode(String in) {
        if (in == null) return null;
        String c = in.toUpperCase(java.util.Locale.ROOT).replace('O', '0').replace('I', '1').replace('L', '1').replaceAll("[^0-9A-Z]", "");
        return c.matches("[0-9A-HJKMNP-TV-Z]{8}") ? c : null;
    }

    /**
     * The relay sends the browser back to tetherline://auth#relay_login=...&relay=...; the web app
     * checks the fragment, makes this phone's key pair and finishes sign-in. The fragment is
     * restricted to URL-safe characters before it goes anywhere near JavaScript.
     */
    void handleAuthUri(Uri u) {
        String frag = u.getEncodedFragment();
        if (frag == null || frag.length() > 2000 || !frag.matches("[A-Za-z0-9_.~%=&+-]+") || !frag.contains("relay_login=")) {
            Toast.makeText(this, "That sign-in link is broken. Try signing in again.", Toast.LENGTH_LONG).show();
            if (!isAppPage()) loadHome();
            return;
        }
        if (isAppPage() && pageReady) {
            js("window.onNativeAuth && window.onNativeAuth(" + JSONObject.quote(frag) + ")");
        } else {
            web.loadUrl("file:///android_asset/app/index.html#" + frag);
        }
    }

    /** Adds a computer: the app exchanges the one-time code for this phone's own key on that computer. */
    void pair(String base, String code) {
        base = normalizeBase(base);
        if (base == null) { Toast.makeText(this, "That address doesn't look right", Toast.LENGTH_LONG).show(); if (!isAppPage()) loadHome(); return; }
        if (isAppPage() && pageReady) {
            js("window.onNativePair && window.onNativePair(" + JSONObject.quote(base) + "," + JSONObject.quote(code) + ")");
        } else {
            web.loadUrl("file:///android_asset/app/index.html#add=" + Uri.encode(base) + "&code=" + code);
        }
    }

    static String normalizeBase(String in) {
        if (in == null) return null;
        String b = in.trim();
        if (b.isEmpty()) return null;
        if (!b.matches("(?i)^https?://.*")) b = "http://" + b;
        Uri u = Uri.parse(b);
        if (u.getHost() == null || u.getHost().isEmpty()) return null;
        int port = u.getPort();
        String scheme = u.getScheme().toLowerCase();
        String host = u.getHost().contains(":") ? "[" + u.getHost() + "]" : u.getHost();
        if (port == -1 && scheme.equals("http")) port = 8765;
        return scheme + "://" + host + (port == -1 ? "" : ":" + port);
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        web.onResume();
        acquireWifiLock();
        if (keepAliveStarted || KeepAliveService.running) { KeepAliveService.stop(this); keepAliveStarted = false; }
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(NOTIF_ID);
    }

    @Override
    protected void onPause() {
        super.onPause();
        foreground = false;
        releaseWifiLock();
        // Deliberately not pausing the WebView: it keeps the live connection so
        // approvals can notify you. The foreground service stops Android from
        // freezing the app while you're away.
        if (prefs.getBoolean("hasHosts", false) && prefs.getBoolean("background", true)) {
            Intent svc = new Intent(this, KeepAliveService.class);
            try {
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
                keepAliveStarted = true;
            } catch (Exception ignored) { /* not allowed right now; notifications still work while the process lives */ }
        }
    }

    void acquireWifiLock() {
        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                if (wm == null) return;
                int mode = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(mode, "tetherline:realtime");
                wifiLock.setReferenceCounted(false);
            }
            if (!wifiLock.isHeld()) wifiLock.acquire();
        } catch (Exception ignored) { /* best effort: without it the app still works, just with Wi-Fi naps */ }
    }

    void releaseWifiLock() {
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) { }
    }

    @Override
    protected void onDestroy() {
        releaseWifiLock();
        if (keepAliveStarted || KeepAliveService.running) { KeepAliveService.stop(this); keepAliveStarted = false; }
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
        boolean dark = darkBars;
        int bg = dark ? Color.parseColor("#141519") : Color.parseColor("#f5f6f9");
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
        if (req == REQ_FILE) {
            if (fileCallback == null) return;
            Uri[] uris = null;
            if (result == RESULT_OK && data != null && data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                uris = new Uri[n];
                for (int i = 0; i < n; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (result == RESULT_OK && data != null && data.getData() != null) {
                uris = new Uri[]{data.getData()};
            } else if (result == RESULT_OK && cameraUri != null) {
                uris = new Uri[]{cameraUri};   // the camera wrote the photo where we asked
            }
            if (uris == null || cameraUri == null || !java.util.Arrays.asList(uris).contains(cameraUri)) dropCameraUri();
            else cameraUri = null;
            fileCallback.onReceiveValue(uris);
            fileCallback = null;
            return;
        }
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
        bg.setDescription("Keeps Tetherline connected while it's in the background");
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
                .setColor(Color.parseColor("#f9bb1f"));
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
        @JavascriptInterface public void pairWith(String address, String code) {
            runOnUiThread(() -> {
                String c = normalizeCode(code);
                if (c == null) { Toast.makeText(MainActivity.this, "Enter the 8-character code from VS Code", Toast.LENGTH_LONG).show(); return; }
                MainActivity.this.pair(address, c);
            });
        }
        @JavascriptInterface public String deviceName() {
            String m = Build.MODEL == null ? "" : Build.MODEL;
            String b = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
            String n = m.toLowerCase().startsWith(b.toLowerCase()) ? m : (b.isEmpty() ? m : Character.toUpperCase(b.charAt(0)) + b.substring(1) + " " + m);
            return n.isEmpty() ? "Android phone" : n;
        }
        @JavascriptInterface public boolean isForeground() { return foreground; }
        /**
         * Opens a page in the user's real browser (GitHub sign-in must not run inside this WebView).
         * https only, so the page can't use this to launch other apps or local files.
         */
        @JavascriptInterface public void openExternal(String url) {
            if (url == null || url.length() > 2000) return;
            Uri u = Uri.parse(url);
            if (!"https".equals(u.getScheme()) || u.getHost() == null || u.getHost().isEmpty() || u.getUserInfo() != null) return;
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try { startActivity(i); }
                catch (ActivityNotFoundException e) { Toast.makeText(MainActivity.this, "No web browser found", Toast.LENGTH_LONG).show(); }
            });
        }
        @JavascriptInterface public void setDarkBars(boolean dark) { darkBars = dark; runOnUiThread(MainActivity.this::styleSystemBars); }
        @JavascriptInterface public void setHasHosts(boolean has) { prefs.edit().putBoolean("hasHosts", has).apply(); }
        @JavascriptInterface public void unpair() { runOnUiThread(() -> { prefs.edit().remove("base").apply(); web.clearCache(false); web.loadUrl("file:///android_asset/setup.html"); }); }
        @JavascriptInterface public String lastAddress() { return prefs.getString("lastAddress", ""); }
        @JavascriptInterface public void rememberAddress(String a) { prefs.edit().putString("lastAddress", a == null ? "" : a.trim()).apply(); }
        @JavascriptInterface public void retry() { runOnUiThread(MainActivity.this::loadHome); }
        @JavascriptInterface public String server() { return prefs.getString("base", ""); }
        @JavascriptInterface public void setBackground(boolean on) { prefs.edit().putBoolean("background", on).apply(); }
    }
}
