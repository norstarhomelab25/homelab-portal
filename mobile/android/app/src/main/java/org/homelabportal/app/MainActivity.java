package org.homelabportal.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.text.Html;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * The portal in a web view, with a bar at the bottom whose button always goes back to the launcher.
 * Pages on the portal's domain and its subdomains (your apps) stay in here; other links open in the
 * phone's browser.
 */
public class MainActivity extends Activity {
    private static final int PICK_FILES = 1;
    /** Lets the portal know it's inside the app, so it opens apps here instead of in a new tab. */
    private static final String APP_TOKEN = " HomelabPortalApp/1.0";

    private WebView web;
    private View bar;
    private View barLine;
    private ProgressBar progress;
    private SharedPreferences prefs;

    private String base;       // https://example.com
    private String home;       // https://example.com/launch
    private String appDomain;  // pages on this domain or its subdomains stay in the app

    private ValueCallback<Uri[]> fileCallback;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_main);
        web = findViewById(R.id.web);
        bar = findViewById(R.id.bar);
        barLine = findViewById(R.id.bar_line);
        progress = findViewById(R.id.progress);
        prefs = getSharedPreferences("portal", MODE_PRIVATE);

        fitAroundSystemBars();
        setUpWebView();

        View homeButton = findViewById(R.id.home);
        homeButton.setOnClickListener(v -> goHome());
        homeButton.setOnLongClickListener(v -> {
            showMenu();
            return true;
        });

        if (!useAddress(prefs.getString("url", getString(R.string.default_portal_url)))) {
            askForAddress(true);
            return;
        }
        if (state == null || web.restoreState(state) == null) web.loadUrl(home);
    }

    // ---------- address ----------

    /** Accepts "example.com", "https://example.com/launch" and so on. Returns false if it isn't an address. */
    private boolean useAddress(String raw) {
        String text = raw == null ? "" : raw.trim();
        if (text.isEmpty()) return false;
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        String host = uri.getHost();
        if (host == null || !host.contains(".") || host.startsWith(".") || host.endsWith(".")) return false;
        host = host.toLowerCase(Locale.ROOT);
        // The portal only signs people in over HTTPS, so always use it.
        base = "https://" + host + (uri.getPort() > 0 ? ":" + uri.getPort() : "");
        home = base + "/launch";
        // portal.example.com keeps *.example.com in the app; example.com keeps *.example.com.
        String[] labels = host.split("\\.");
        appDomain = labels.length >= 3 ? host.substring(host.indexOf('.') + 1) : host;
        return true;
    }

    private void askForAddress(boolean firstTime) {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine(true);
        input.setHint("example.com");
        if (base != null) input.setText(base.replaceFirst("^https://", ""));
        FrameLayout box = new FrameLayout(this);
        int pad = Math.round(20 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad / 2, pad, 0);
        box.addView(input);

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(R.string.address_title)
                .setMessage(R.string.address_message)
                .setView(box)
                .setCancelable(!firstTime)
                .setPositiveButton(R.string.save, null);
        if (!firstTime) builder.setNegativeButton(R.string.cancel, null);
        AlertDialog dialog = builder.create();
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            if (!useAddress(input.getText().toString())) {   // leaves the old address in place
                input.setError(getString(R.string.address_invalid));
                return;
            }
            prefs.edit().putString("url", base).apply();
            dialog.dismiss();
            web.loadUrl(home);
        }));
        dialog.show();
    }

    private void showMenu() {
        CharSequence[] items = { getString(R.string.reload), getString(R.string.change_address) };
        new AlertDialog.Builder(this)
                .setItems(items, (d, which) -> {
                    if (which == 0) web.reload();
                    else askForAddress(false);
                })
                .show();
    }

    private void goHome() {
        if (home == null) askForAddress(true);
        else web.loadUrl(home);
    }

    private static boolean isWeb(Uri uri) {
        String s = uri.getScheme();
        return "https".equalsIgnoreCase(s) || "http".equalsIgnoreCase(s);
    }

    private boolean inApp(Uri uri) {
        String host = uri.getHost();
        if (!isWeb(uri) || host == null || appDomain == null) return false;
        host = host.toLowerCase(Locale.ROOT);
        return host.equals(appDomain) || host.endsWith("." + appDomain);
    }

    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show();
        }
    }

    // ---------- web view ----------

    private void setUpWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUserAgentString(s.getUserAgentString() + APP_TOKEN);
        // Links that would open a new window load here instead.
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        CookieManager.getInstance().setAcceptCookie(true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
                if (scheme.equals("about") || scheme.equals("data") || scheme.equals("blob")) return false;
                if (inApp(uri)) return false;
                if (!request.isForMainFrame() && isWeb(uri)) return false;   // embedded content
                openOutside(uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();   // keep the sign-in if Android closes the app
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline(view, request.getUrl().toString());
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int percent) {
                progress.setVisibility(percent < 100 ? View.VISIBLE : View.GONE);
                progress.setProgress(percent);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*");
                String[] types = mimeTypes(params.getAcceptTypes());
                if (types.length > 0) pick.putExtra(Intent.EXTRA_MIME_TYPES, types);
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(Intent.createChooser(pick, null), PICK_FILES);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {   // full-screen video
                if (fullscreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreenView = view;
                fullscreenCallback = callback;
                view.setBackgroundColor(Color.BLACK);
                ((ViewGroup) getWindow().getDecorView()).addView(view,
                        new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                setSystemBarsHidden(true);
            }

            @Override
            public void onHideCustomView() {
                exitFullscreen();
            }
        });

        web.setDownloadListener(this::download);
    }

    private void showOffline(WebView view, String failedUrl) {
        String html = "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                + "<body style='margin:0;background:#0d1216;color:#a3b3bc;font:16px/1.5 sans-serif;"
                + "display:flex;align-items:center;justify-content:center;height:100vh;text-align:center'>"
                + "<div style='padding:24px'><p style='color:#e4ecf0;font-size:19px;margin:0 0 8px'>"
                + Html.escapeHtml(getString(R.string.offline_title)) + "</p><p style='margin:0'>"
                + Html.escapeHtml(getString(R.string.offline_text)) + "</p></div></body>";
        view.loadDataWithBaseURL(null, html, "text/html", "utf-8", failedUrl);
    }

    /** Turns an accept="..." list into MIME types. Returns none (any file) if some can't be turned. */
    private static String[] mimeTypes(String[] accept) {
        List<String> out = new ArrayList<>();
        if (accept == null) return new String[0];
        for (String group : accept) {
            if (group == null) continue;
            for (String raw : group.split(",")) {
                String t = raw.trim().toLowerCase(Locale.ROOT);
                if (t.isEmpty()) continue;
                if (t.contains("/")) {
                    out.add(t);
                    continue;
                }
                String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(t.startsWith(".") ? t.substring(1) : t);
                if (mime == null) return new String[0];
                out.add(mime);
            }
        }
        return out.toArray(new String[0]);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK_FILES || fileCallback == null) {
            super.onActivityResult(request, result, data);
            return;
        }
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                picked = new Uri[clip.getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                picked = new Uri[] { data.getData() };
            }
        }
        fileCallback.onReceiveValue(picked);
        fileCallback = null;
    }

    private void download(String url, String userAgent, String disposition, String mimeType, long length) {
        Uri uri = Uri.parse(url);
        if (!isWeb(uri)) {
            Toast.makeText(this, R.string.cant_download, Toast.LENGTH_LONG).show();
            return;
        }
        String name = URLUtil.guessFileName(url, disposition, mimeType);
        DownloadManager.Request req = new DownloadManager.Request(uri)
                .setMimeType(mimeType)
                .addRequestHeader("User-Agent", userAgent)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
        String cookies = CookieManager.getInstance().getCookie(url);   // so the download is signed in too
        if (cookies != null) req.addRequestHeader("Cookie", cookies);
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        if (dm == null) return;
        dm.enqueue(req);
        Toast.makeText(this, getString(R.string.downloading, name), Toast.LENGTH_SHORT).show();
    }

    // ---------- screen edges, full screen and back ----------

    /** Keeps the page clear of the status bar, and the bar clear of the gesture area and keyboard. */
    private void fitAroundSystemBars() {
        if (Build.VERSION.SDK_INT < 30) return;   // Android 10 lays the window out around the bars itself
        getWindow().setDecorFitsSystemWindows(false);
        View root = findViewById(R.id.root);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets sys = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            boolean typing = insets.isVisible(WindowInsets.Type.ime());
            int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
            v.setPadding(sys.left, sys.top, sys.right, typing ? keyboard : 0);
            bar.setVisibility(typing ? View.GONE : View.VISIBLE);   // more room for the page while typing
            barLine.setVisibility(typing ? View.GONE : View.VISIBLE);
            bar.setPadding(0, 0, 0, sys.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    @SuppressWarnings("deprecation")
    private void setSystemBarsHidden(boolean hidden) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            if (hidden) {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsets.Type.systemBars());
            } else {
                c.show(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(hidden
                    ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    : 0);
        }
    }

    private void exitFullscreen() {
        if (fullscreenView == null) return;
        ((ViewGroup) getWindow().getDecorView()).removeView(fullscreenView);
        fullscreenView = null;
        setSystemBarsHidden(false);
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        if (callback != null) callback.onCustomViewHidden();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (fullscreenView != null) {
            exitFullscreen();
        } else if (web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    // ---------- lifecycle ----------

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
