package dev.archlens.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/** Une seule page web, servie depuis l'app. Rien d'autre que les forges connues n'est joignable. */
public final class MainActivity extends Activity {
    /** Hôte réservé par Android aux pages embarquées : il n'existe pas sur le réseau. */
    private static final String HOST = "appassets.androidplatform.net", ORIGIN = "https://" + HOST + "/";
    private static final String CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";
    private static final int SAVE = 1, PICK = 2;

    private Vault vault;
    private Forges forges;
    private FrameLayout root;
    private WebView web;
    private View full;
    private WebChromeClient.CustomViewCallback fullDone;
    private String toSave;
    private ValueCallback<Uri[]> picked;
    private boolean shown;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        vault = new Vault(this);
        forges = new Forges(this, vault);
        root = new FrameLayout(this);
        setContentView(root);
        // La page reste entre les barres du système, et au-dessus du clavier.
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            // Sans cela, une bande noire reste en haut des écrans à encoche.
            WindowManager.LayoutParams p = getWindow().getAttributes();
            p.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            getWindow().setAttributes(p);
        }
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        paint(getPreferences(MODE_PRIVATE).getBoolean("dark", true));
        start(state);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void start(Bundle state) {
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web.addJavascriptInterface(new Bridge(), "ArchlensNative");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (state == null || web.restoreState(state) == null) web.loadUrl(ORIGIN + "index.html" + (state == null ? wanted(getIntent()) : ""));
    }

    /** Texte partagé depuis une autre app : la page y cherche une adresse GitHub ou GitLab. */
    private static String wanted(Intent i) {
        String t = i != null && Intent.ACTION_SEND.equals(i.getAction()) ? i.getStringExtra(Intent.EXTRA_TEXT) : null;
        return t == null ? "" : "#ouvrir/" + Uri.encode(t.length() > 2000 ? t.substring(0, 2000) : t);
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        String to = wanted(i);
        if (!to.isEmpty() && web != null) web.loadUrl(ORIGIN + "index.html" + to);
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); if (web != null) web.saveState(out); }

    @Override protected void onDestroy() { root.removeAllViews(); if (web != null) web.destroy(); super.onDestroy(); }

    /** Avant Android 13, et jusque-là seulement. */
    @SuppressLint("GestureBackNavigation") @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); }

    private void back() {
        if (web == null) { finish(); return; }
        if (full != null) { fullDone.onCustomViewHidden(); return; }
        web.evaluateJavascript("!!globalThis.archlensBack && archlensBack()", done -> {
            if ("true".equals(done)) return;
            if (web.canGoBack()) web.goBack(); else finish();
        });
    }

    private void paint(boolean dark) {
        root.setBackgroundColor(Color.parseColor(dark ? "#0f2f33" : "#d5e0db"));
        if (Build.VERSION.SDK_INT >= 30) {
            int bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController c = getWindow().getDecorView().getWindowInsetsController();
            if (c != null) c.setSystemBarsAppearance(dark ? 0 : bars, bars);
        } else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | (dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR));
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == PICK && picked != null) { picked.onReceiveValue(uri == null ? null : new Uri[] {uri}); picked = null; }
        if (request == SAVE && uri != null && toSave != null) {
            try (OutputStream o = getContentResolver().openOutputStream(uri, "wt")) { o.write(toSave.getBytes(StandardCharsets.UTF_8)); toast("Enregistré"); } catch (IOException | NullPointerException e) { toast("Enregistrement impossible"); }
        }
        if (request == SAVE) toSave = null;
    }

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }
    /** Pose une question et attend la réponse. À appeler hors du fil de l'interface, comme le sont les appels de la page. */
    private boolean agreed(String question) {
        CompletableFuture<Boolean> answer = new CompletableFuture<>();
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) { answer.complete(false); return; }
            new AlertDialog.Builder(this).setMessage(question)
                    .setPositiveButton("Lire", (d, w) -> answer.complete(true))
                    .setNegativeButton("Annuler", null)
                    .setOnDismissListener(d -> answer.complete(false)).show();
        });
        return answer.join();
    }
    private void launch(Intent i, int request) { try { startActivityForResult(i, request); } catch (ActivityNotFoundException e) { toast("Aucune app ne sait faire cela ici"); } }

    /** Ce que la page peut demander à l'app. Elle peut poser ou effacer le jeton, jamais le lire. */
    private final class Bridge {
        @JavascriptInterface public String forges() { return forges.json(); }
        @JavascriptInterface public void setToken(String forge, String t) { if (forges.known(forge)) vault.put(forge, t); }
        @JavascriptInterface public void clearToken(String forge) { vault.clear(forge); }
        /** Un hôte de plus que la page pourra joindre : c'est l'utilisateur qui l'accorde, pas la page. */
        @JavascriptInterface public boolean addForge(String kind, String url) {
            String id = Forges.idOf(kind, url);
            if (id == null) return false;
            if (forges.known(id)) return true;
            if (!agreed("Lire le GitLab de " + id + " ?")) return false;
            forges.add(id);
            return true;
        }
        @JavascriptInterface public void removeForge(String id) { forges.remove(id); }
        @JavascriptInterface public String version() { return BuildConfig.VERSION_NAME; }
        @JavascriptInterface public void theme(boolean dark) { runOnUiThread(() -> { getPreferences(MODE_PRIVATE).edit().putBoolean("dark", dark).apply(); paint(dark); }); }
        /** L'écran reste allumé pendant une analyse. */
        @JavascriptInterface public void busy(boolean on) { runOnUiThread(() -> { if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); }); }
        @JavascriptInterface public void share(String text) { runOnUiThread(() -> startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))); }
        @JavascriptInterface public void save(String name, String type, String text) {
            runOnUiThread(() -> { toSave = text; launch(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name), SAVE); });
        }
    }

    private final class Pages extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest q) {
            Uri u = q.getUrl();
            if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost()) || !"GET".equals(q.getMethod())) return Forges.reply(403, "text/plain", new HashMap<>(), Forges.empty());
            String path = u.toString().substring(ORIGIN.length()).split("#")[0];
            if (path.startsWith("forge/")) return forges.get(path.substring(6));
            path = path.split("\\?")[0];
            try {
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Security-Policy", CSP);
                headers.put("X-Content-Type-Options", "nosniff");
                String ext = path.substring(path.lastIndexOf('.') + 1);
                String type = switch (ext) { case "html" -> "text/html"; case "css" -> "text/css"; case "js" -> "text/javascript"; case "wasm" -> "application/wasm"; default -> "application/octet-stream"; };
                return Forges.reply(200, type, headers, getAssets().open(path));
            } catch (IOException e) {
                return Forges.reply(404, "text/plain", new HashMap<>(), Forges.empty());
            }
        }

        /** Un lien vers une forge connue s'ouvre dehors ; tout autre lien est ignoré. */
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest q) {
            Uri u = q.getUrl();
            if ("https".equals(u.getScheme()) && HOST.equals(u.getHost())) return false;
            if ("https".equals(u.getScheme()) && u.getHost() != null && forges.hosts(u.getHost())) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (ActivityNotFoundException e) { toast("Aucun navigateur sur cet appareil"); }
            }
            return true;
        }

        @Override public void onPageFinished(WebView v, String url) { shown = true; }

        /** Un dépôt trop lourd peut épuiser la mémoire de la page : on repart de l'accueil en le disant. */
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            root.removeView(v);
            v.destroy();
            // La page n'a même pas pu s'afficher : le moteur web est en panne, recharger tournerait sans fin.
            if (!shown) { web = null; toast("Mettez à jour Android System WebView, puis rouvrez archlens"); finish(); return true; }
            shown = false;
            setIntent(new Intent());
            start(null);
            web.loadUrl(ORIGIN + "index.html#memoire");
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override public void onShowCustomView(View v, CustomViewCallback done) {
            full = v;
            fullDone = done;
            web.setVisibility(View.GONE);
            root.addView(v, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        @Override public void onHideCustomView() { root.removeView(full); full = null; web.setVisibility(View.VISIBLE); }
        /** Import d'un fichier Mermaid. */
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (picked != null) picked.onReceiveValue(null);
            picked = cb;
            launch(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK);
            return true;
        }
        /** `target=_blank` : la fenêtre n'est jamais créée, le lien passe par shouldOverrideUrlLoading. */
        @Override public boolean onCreateWindow(WebView v, boolean dialog, boolean gesture, android.os.Message m) { return false; }
    }
}
