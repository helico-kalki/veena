package com.veena.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import com.veena.app.widget.WidgetUpdater;

/** Main Veena app: a WebView around the self-hosted Veena website. */
public class MainActivity extends Activity {
    private static final String DEFAULT_URL = "http://10.0.2.2:8899";
    private static final int REQ_FILE = 4107;

    private WebView webView;
    private LinearLayout setupView;
    private EditText urlInput;
    private boolean webVisible = false;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0B0814"));
        root.setFitsSystemWindows(true);

        webView = new WebView(this);
        webView.setVisibility(View.GONE);
        webView.setBackgroundColor(Color.parseColor("#0B0814"));
        setupView = buildSetupView();
        setupView.setVisibility(View.GONE);

        root.addView(webView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(setupView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        configureWebView();
        if (VeenaApi.serverUrl(this).isEmpty()) showSetup();
        else showWeb();
    }

    private LinearLayout buildSetupView() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        layout.setPadding(dp(28), dp(32), dp(28), dp(32));

        TextView brand = new TextView(this);
        brand.setText("Veena");
        brand.setTextSize(34);
        brand.setTextColor(Color.parseColor("#F5F3FF"));
        brand.setTypeface(null, android.graphics.Typeface.BOLD);
        layout.addView(brand);

        TextView subtitle = new TextView(this);
        subtitle.setText("Connect to your Veena server");
        subtitle.setTextSize(16);
        subtitle.setTextColor(Color.parseColor("#FFB38A"));
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(6);
        subLp.bottomMargin = dp(24);
        layout.addView(subtitle, subLp);

        urlInput = new EditText(this);
        urlInput.setHint("http://10.0.2.2:8899");
        urlInput.setHintTextColor(Color.parseColor("#7A7398"));
        urlInput.setTextColor(Color.parseColor("#F5F3FF"));
        urlInput.setTextSize(16);
        urlInput.setSingleLine(true);
        urlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setBackgroundResource(R.drawable.bg_setup_input);
        urlInput.setPadding(dp(16), dp(14), dp(16), dp(14));
        layout.addView(urlInput, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button connect = new Button(this);
        connect.setText("Connect");
        connect.setAllCaps(false);
        connect.setTextColor(Color.WHITE);
        connect.setTextSize(16);
        connect.setTypeface(null, android.graphics.Typeface.BOLD);
        connect.setBackgroundResource(R.drawable.bg_setup_button);
        connect.setOnClickListener(v -> connectTo(urlInput.getText().toString()));
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        btnLp.topMargin = dp(16);
        layout.addView(connect, btnLp);

        TextView hint = new TextView(this);
        hint.setText("Use the address of your self-hosted Veena website. On an emulator, 10.0.2.2 points to this computer. With Tailscale, use your HTTPS Tailscale URL.");
        hint.setTextSize(13);
        hint.setTextColor(Color.parseColor("#A9A2C9"));
        hint.setLineSpacing(0, 1.15f);
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hintLp.topMargin = dp(18);
        layout.addView(hint, hintLp);
        return layout;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setLoadsImagesAutomatically(true);
        settings.setAllowFileAccess(true);

        webView.addJavascriptInterface(new NativeBridge(), "VeenaNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                String base = VeenaApi.serverUrl(MainActivity.this);
                if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:")) return false;
                if (!base.isEmpty() && url.startsWith(base)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (ActivityNotFoundException ignored) {
                    // No browser available.
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                hookWidgetUpdates(view);
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, REQ_FILE);
                } catch (ActivityNotFoundException err) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });
    }

    private void hookWidgetUpdates(WebView view) {
        String js = "(function(){"
            + "if(window.__veenaWidgetHook)return;window.__veenaWidgetHook=true;"
            + "var last='',timer=null;"
            + "function ping(){if(timer)return;timer=setTimeout(function(){timer=null;try{window.VeenaNative&&window.VeenaNative.widgetsChanged();}catch(e){}},400);}"
            + "window.addEventListener('veena:progress',function(ev){var id=(ev.detail&&ev.detail.itemId)||'';if(id&&id!==last){last=id;ping();}});"
            + "document.addEventListener('visibilitychange',function(){if(!document.hidden)ping();});"
            + "setInterval(function(){if(!document.hidden)ping();},20000);"
            + "ping();"
            + "})();";
        view.evaluateJavascript(js, null);
    }

    private final class NativeBridge {
        @JavascriptInterface
        public void widgetsChanged() {
            WidgetUpdater.requestUpdate(MainActivity.this);
        }
    }

    private void showSetup() {
        webVisible = false;
        webView.setVisibility(View.GONE);
        setupView.setVisibility(View.VISIBLE);
        String current = VeenaApi.serverUrl(this);
        urlInput.setText(current.isEmpty() ? DEFAULT_URL : current);
        invalidateOptionsMenu();
    }

    private void showWeb() {
        String base = VeenaApi.serverUrl(this);
        if (base.isEmpty()) {
            showSetup();
            return;
        }
        setupView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        webVisible = true;
        webView.loadUrl(base + "/");
        invalidateOptionsMenu();
    }

    private void connectTo(String raw) {
        String url = VeenaApi.normalizeUrl(raw);
        if (url.isEmpty()) {
            Toast.makeText(this, "Enter your Veena server URL.", Toast.LENGTH_SHORT).show();
            return;
        }
        VeenaApi.setServerUrl(this, url);
        showWeb();
        WidgetUpdater.requestUpdate(this);
    }

    private void showServerDialog() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setText(VeenaApi.serverUrl(this));
        input.setHint("https://veena-pi.example.ts.net");
        input.setTextColor(Color.parseColor("#F5F3FF"));
        input.setHintTextColor(Color.parseColor("#7A7398"));
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        LinearLayout wrap = new LinearLayout(this);
        wrap.setPadding(dp(22), dp(8), dp(22), 0);
        wrap.addView(input, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        new AlertDialog.Builder(this)
            .setTitle("Veena server URL")
            .setView(wrap)
            .setPositiveButton("Save", (dialog, which) -> connectTo(input.getText().toString()))
            .setNegativeButton("Cancel", null)
            .show();
    }

    @Override
    public boolean onCreateOptionsMenu(Menu menu) {
        getMenuInflater().inflate(R.menu.main_menu, menu);
        return true;
    }

    @Override
    public boolean onPrepareOptionsMenu(Menu menu) {
        MenuItem server = menu.findItem(R.id.action_server);
        MenuItem refresh = menu.findItem(R.id.action_refresh_widgets);
        if (server != null) server.setVisible(webVisible);
        if (refresh != null) refresh.setVisible(webVisible);
        return super.onPrepareOptionsMenu(menu);
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem item) {
        int id = item.getItemId();
        if (id == R.id.action_server) {
            showServerDialog();
            return true;
        }
        if (id == R.id.action_refresh_widgets) {
            WidgetUpdater.requestUpdate(this);
            Toast.makeText(this, "Widgets updated.", Toast.LENGTH_SHORT).show();
            return true;
        }
        return super.onOptionsItemSelected(item);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        WidgetUpdater.requestUpdate(this);
    }

    @Override
    public void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("VeenaNative");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webVisible && webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (fileCallback != null) {
                Uri uri = data != null ? data.getData() : null;
                fileCallback.onReceiveValue(uri == null ? null : new Uri[]{uri});
                fileCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }
}
