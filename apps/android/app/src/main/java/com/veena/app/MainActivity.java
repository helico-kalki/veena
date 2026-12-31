package com.veena.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.util.Base64;
import android.view.DragEvent;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.veena.app.widget.WidgetUpdater;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Main Veena app: a WebView around the self-hosted Veena website. */
public class MainActivity extends Activity {
    private static final String DEFAULT_URL = "http://10.0.2.2:8899";
    private static final int REQ_FILE = 4107;

    private WebView webView;
    private ScrollView setupView;
    private EditText urlInput;
    private TextView setupError;
    private Button connectButton;
    private Button cancelButton;
    private TextView recentTitle;
    private LinearLayout recentList;
    private boolean webVisible = false;
    private boolean webLoaded = false;
    private boolean connecting = false;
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
        if (VeenaApi.serverUrl(this).isEmpty()) showSetup(false);
        else showWeb();
    }

    private static boolean isEmulator() {
        String fingerprint = Build.FINGERPRINT == null ? "" : Build.FINGERPRINT.toLowerCase(Locale.ROOT);
        String model = Build.MODEL == null ? "" : Build.MODEL.toLowerCase(Locale.ROOT);
        String hardware = Build.HARDWARE == null ? "" : Build.HARDWARE.toLowerCase(Locale.ROOT);
        String product = Build.PRODUCT == null ? "" : Build.PRODUCT.toLowerCase(Locale.ROOT);
        return fingerprint.contains("generic") || fingerprint.contains("emulator")
            || model.contains("emulator") || model.contains("android sdk built for")
            || hardware.contains("goldfish") || hardware.contains("ranchu")
            || product.contains("sdk");
    }

    private ScrollView buildSetupView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#0B0814"));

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
        urlInput.setHint("https://veena.example.ts.net");
        urlInput.setHintTextColor(Color.parseColor("#7A7398"));
        urlInput.setTextColor(Color.parseColor("#F5F3FF"));
        urlInput.setTextSize(16);
        urlInput.setSingleLine(true);
        urlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        urlInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO) {
                connectTo(urlInput.getText().toString());
                return true;
            }
            return false;
        });
        urlInput.setBackgroundResource(R.drawable.bg_setup_input);
        urlInput.setPadding(dp(16), dp(14), dp(16), dp(14));
        layout.addView(urlInput, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        setupError = new TextView(this);
        setupError.setTextColor(Color.parseColor("#FFB38A"));
        setupError.setTextSize(13);
        setupError.setLineSpacing(0, 1.15f);
        setupError.setVisibility(View.GONE);
        LinearLayout.LayoutParams errorLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        errorLp.topMargin = dp(10);
        layout.addView(setupError, errorLp);

        connectButton = new Button(this);
        connectButton.setText("Connect");
        connectButton.setAllCaps(false);
        connectButton.setTextColor(Color.WHITE);
        connectButton.setTextSize(16);
        connectButton.setTypeface(null, android.graphics.Typeface.BOLD);
        connectButton.setBackgroundResource(R.drawable.bg_setup_button);
        connectButton.setOnClickListener(v -> connectTo(urlInput.getText().toString()));
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        btnLp.topMargin = dp(16);
        layout.addView(connectButton, btnLp);

        cancelButton = new Button(this);
        cancelButton.setText("Back to Veena");
        cancelButton.setAllCaps(false);
        cancelButton.setTextColor(Color.parseColor("#B9B2D6"));
        cancelButton.setTextSize(14);
        cancelButton.setBackgroundColor(Color.TRANSPARENT);
        cancelButton.setVisibility(View.GONE);
        cancelButton.setOnClickListener(v -> {
            if (!VeenaApi.serverUrl(this).isEmpty()) showWeb();
        });
        LinearLayout.LayoutParams cancelLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(42));
        cancelLp.topMargin = dp(4);
        layout.addView(cancelButton, cancelLp);

        recentTitle = new TextView(this);
        recentTitle.setText("SAVED SERVERS");
        recentTitle.setTextColor(Color.parseColor("#A9A2C9"));
        recentTitle.setTextSize(11);
        recentTitle.setLetterSpacing(0.12f);
        recentTitle.setTypeface(null, android.graphics.Typeface.BOLD);
        recentTitle.setVisibility(View.GONE);
        LinearLayout.LayoutParams recentTitleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        recentTitleLp.topMargin = dp(22);
        recentTitleLp.bottomMargin = dp(8);
        layout.addView(recentTitle, recentTitleLp);

        recentList = new LinearLayout(this);
        recentList.setOrientation(LinearLayout.VERTICAL);
        layout.addView(recentList, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView hint = new TextView(this);
        hint.setText("Use the address of your self-hosted Veena website, for example http://192.168.1.50:8899 on your local network or https://your-pi.your-tailnet.ts.net with Tailscale. On an emulator, http://10.0.2.2:8899 points to this computer. The app checks the server before it saves the address.\n\nIf the server asks for a sign-in, enter your user name and password on the next screen. The admin account starts without a password and sets one under More → Server settings. You can also switch user there.\n\nYou do not need a server to use Veena locally: the browser extension runs fully on this device, and the desktop app starts its own local server on the computer.");
        hint.setTextSize(13);
        hint.setTextColor(Color.parseColor("#A9A2C9"));
        hint.setLineSpacing(0, 1.15f);
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hintLp.topMargin = dp(18);
        layout.addView(hint, hintLp);

        scroll.addView(layout, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return scroll;
    }

    private void setSetupError(String message) {
        if (setupError == null) return;
        if (message == null || message.isEmpty()) {
            setupError.setText("");
            setupError.setVisibility(View.GONE);
        } else {
            setupError.setText(message);
            setupError.setVisibility(View.VISIBLE);
        }
    }

    private void renderRecentServers() {
        if (recentList == null) return;
        recentList.removeAllViews();
        List<String> servers = VeenaApi.recentServers(this);
        String current = VeenaApi.serverUrl(this);
        if (servers.isEmpty()) {
            recentTitle.setVisibility(View.GONE);
            recentList.setVisibility(View.GONE);
            return;
        }
        recentTitle.setVisibility(View.VISIBLE);
        recentList.setVisibility(View.VISIBLE);
        for (String server : servers) {
            TextView row = new TextView(this);
            boolean active = server.equals(current);
            row.setText((active ? "✓  " : "") + server);
            row.setTextColor(Color.parseColor(active ? "#FFB38A" : "#F5F3FF"));
            row.setTextSize(14);
            row.setSingleLine(true);
            row.setEllipsize(android.text.TextUtils.TruncateAt.END);
            row.setBackgroundResource(R.drawable.bg_setup_input);
            row.setPadding(dp(14), dp(12), dp(14), dp(12));
            row.setClickable(true);
            row.setFocusable(true);
            row.setOnClickListener(v -> {
                urlInput.setText(server);
                connectTo(server);
            });
            LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rowLp.bottomMargin = dp(8);
            recentList.addView(row, rowLp);
        }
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
        webView.setOnDragListener((view, event) -> {
            if (!webVisible) return false;
            switch (event.getAction()) {
                case DragEvent.ACTION_DRAG_STARTED:
                    return dragHasUris(event);
                case DragEvent.ACTION_DRAG_ENTERED:
                    evalJs("window.__veenaNativeDrag && window.__veenaNativeDrag(true)");
                    return true;
                case DragEvent.ACTION_DRAG_EXITED:
                case DragEvent.ACTION_DRAG_ENDED:
                    evalJs("window.__veenaNativeDrag && window.__veenaNativeDrag(false)");
                    return true;
                case DragEvent.ACTION_DROP:
                    handleNativeDrop(event);
                    return true;
                default:
                    return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                String base = VeenaApi.serverUrl(MainActivity.this);
                if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:")) return false;
                if (isAppUrl(url, base)) return false;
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
                if (!webVisible) return;
                if (isAppUrl(url, VeenaApi.serverUrl(MainActivity.this))) {
                    webLoaded = true;
                    hookWidgetUpdates(view);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request == null || !request.isForMainFrame()) return;
                String base = VeenaApi.serverUrl(MainActivity.this);
                showSetup(false);
                setSetupError(connectionErrorText(error, base));
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (request == null || !request.isForMainFrame()) return;
                if (errorResponse == null || errorResponse.getStatusCode() < 400) return;
                String base = VeenaApi.serverUrl(MainActivity.this);
                showSetup(false);
                setSetupError("The server at " + base + " answered with HTTP " + errorResponse.getStatusCode() + ". Check the address.");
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

    private boolean dragHasUris(DragEvent event) {
        ClipData clip = event.getClipData();
        if (clip == null) return false;
        for (int i = 0; i < clip.getItemCount(); i += 1) {
            if (clip.getItemAt(i).getUri() != null) return true;
        }
        return false;
    }

    private void evalJs(String script) {
        if (webView != null) webView.evaluateJavascript(script, null);
    }

    private String droppedFileName(Uri uri) {
        String name = null;
        try (Cursor cursor = getContentResolver().query(
                uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) name = cursor.getString(index);
            }
        } catch (Exception ignored) {
            // Fall back to the URI path.
        }
        if (name == null || name.isEmpty()) {
            String last = uri.getLastPathSegment();
            name = last == null || last.isEmpty() ? "dropped-file" : last;
        }
        return name;
    }

    private void handleNativeDrop(DragEvent event) {
        ClipData clip = event.getClipData();
        if (clip == null) {
            evalJs("window.__veenaNativeDrag && window.__veenaNativeDrag(false)");
            return;
        }
        List<Uri> uris = new ArrayList<>();
        for (int i = 0; i < clip.getItemCount(); i += 1) {
            Uri uri = clip.getItemAt(i).getUri();
            if (uri != null) uris.add(uri);
        }
        new Thread(() -> {
            JSONArray files = new JSONArray();
            for (Uri uri : uris) {
                try (InputStream input = getContentResolver().openInputStream(uri)) {
                    if (input == null) continue;
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    byte[] chunk = new byte[32768];
                    int read;
                    while ((read = input.read(chunk)) != -1) {
                        buffer.write(chunk, 0, read);
                    }
                    String name = droppedFileName(uri);
                    String type = getContentResolver().getType(uri);
                    if (type == null) type = java.net.URLConnection.guessContentTypeFromName(name);
                    JSONObject file = new JSONObject();
                    file.put("name", name);
                    file.put("type", type == null ? "" : type);
                    file.put("data", Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP));
                    files.put(file);
                } catch (Exception ignored) {
                    // Skip files that cannot be read.
                }
            }
            final String js = files.length() > 0
                ? "window.__veenaNativeDropFiles && window.__veenaNativeDropFiles(" + files + ")"
                : "window.__veenaNativeDrag && window.__veenaNativeDrag(false)";
            runOnUiThread(() -> evalJs(js));
        }, "veena-drop").start();
    }

    private void hookWidgetUpdates(WebView view) {
        String js = "(function(){"
            + "if(window.__veenaWidgetHook)return;window.__veenaWidgetHook=true;"
            + "var last='',timer=null;"
            + "function ping(){if(timer)return;timer=setTimeout(function(){timer=null;try{window.VeenaNative&&window.VeenaNative.widgetsChanged();}catch(e){}},400);}"
            + "window.addEventListener('veena:progress',function(ev){var id=(ev.detail&&ev.detail.itemId)||'';if(id&&id!==last){last=id;ping();}});"
            + "document.addEventListener('visibilitychange',function(){if(!document.hidden)ping();});"
            + "setInterval(function(){if(!document.hidden)ping();},20000);"
            + "function addAndroidMore(){"
            + "var list=document.querySelector('#more-dialog .more-list');"
            + "if(!list||document.getElementById('more-android-refresh'))return;"
            + "function make(id,title,sub,iconBody,action){"
            + "var b=document.createElement('button');b.className='more-item';b.id=id;b.type='button';"
            + "var ic=document.createElement('span');ic.className='more-item-ico';"
            + "ic.innerHTML='<svg class=\"ico\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\">'+iconBody+'</svg>';"
            + "var tx=document.createElement('span');tx.className='more-item-text';"
            + "var ti=document.createElement('span');ti.className='more-item-title';ti.textContent=title;"
            + "var sb=document.createElement('span');sb.className='more-item-sub';sb.textContent=sub;"
            + "tx.appendChild(ti);tx.appendChild(sb);b.appendChild(ic);b.appendChild(tx);"
            + "b.addEventListener('click',function(){try{if(window.VeenaNative)window.VeenaNative[action]();}catch(e){}try{var d=document.getElementById('more-dialog');if(d&&d.close)d.close();}catch(e){}});"
            + "list.appendChild(b);"
            + "}"
            + "make('more-android-refresh','Refresh widgets','Update home-screen widgets now','<polyline points=\"23 4 23 10 17 10\"/><polyline points=\"1 20 1 14 7 14\"/><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"/>','refreshWidgets');"
            + "}"
            + "addAndroidMore();setTimeout(addAndroidMore,800);"
            + "ping();"
            + "})();";
        view.evaluateJavascript(js, null);
    }

    private final class NativeBridge {
        @JavascriptInterface
        public void widgetsChanged() {
            WidgetUpdater.requestUpdate(MainActivity.this);
        }

        @JavascriptInterface
        public void openServerSettings() {
            runOnUiThread(() -> {
                if (webVisible) showSetup(true);
            });
        }

        @JavascriptInterface
        public String getServerInfo() {
            JSONObject info = new JSONObject();
            try {
                info.put("platform", "android");
                info.put("canChange", true);
                info.put("localAvailable", false);
                info.put("enabled", true);
                info.put("url", VeenaApi.serverUrl(MainActivity.this));
                info.put("servers", new JSONArray(VeenaApi.recentServers(MainActivity.this)));
            } catch (Exception ignored) {
            }
            return info.toString();
        }

        @JavascriptInterface
        public String testServer(String raw) {
            JSONObject out = new JSONObject();
            try {
                String resolved = VeenaApi.resolveServer(raw == null ? "" : raw);
                out.put("ok", true);
                out.put("url", resolved);
            } catch (Exception err) {
                String message = err.getMessage();
                try {
                    out.put("ok", false);
                    out.put("error", message == null || message.isEmpty() ? "Could not connect to the server." : message);
                } catch (Exception ignored) {
                }
            }
            return out.toString();
        }

        @JavascriptInterface
        public String saveServerConfig(String configJson) {
            JSONObject out = new JSONObject();
            String raw = "";
            try {
                JSONObject cfg = new JSONObject(configJson == null || configJson.isEmpty() ? "{}" : configJson);
                raw = cfg.optString("url", "");
            } catch (Exception ignored) {
            }
            final String target = VeenaApi.normalizeUrl(raw);
            if (target.isEmpty()) {
                try {
                    out.put("ok", false);
                    out.put("error", "Enter a valid server address. Example: https://veena.example.ts.net or http://192.168.1.50:8899");
                } catch (Exception ignored) {
                }
                return out.toString();
            }
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                VeenaApi.setServerUrl(MainActivity.this, target);
                VeenaApi.rememberServer(MainActivity.this, target);
                if (urlInput != null) urlInput.setText(target);
                showWeb();
                WidgetUpdater.requestUpdate(MainActivity.this);
            });
            try {
                List<String> servers = VeenaApi.recentServers(MainActivity.this);
                JSONArray arr = new JSONArray();
                arr.put(target);
                for (String server : servers) {
                    if (!server.equals(target)) arr.put(server);
                }
                out.put("ok", true);
                out.put("url", target);
                out.put("servers", arr);
            } catch (Exception ignored) {
            }
            return out.toString();
        }

        @JavascriptInterface
        public void setAuthToken(String token) {
            VeenaApi.setAuthToken(MainActivity.this, token);
        }

        @JavascriptInterface
        public void refreshWidgets() {
            WidgetUpdater.requestUpdate(MainActivity.this);
            runOnUiThread(() -> {
                if (!isFinishing()) Toast.makeText(MainActivity.this, "Widgets updated.", Toast.LENGTH_SHORT).show();
            });
        }
    }

    private static boolean isAppUrl(String url, String base) {
        if (url == null) return false;
        if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("chrome-error:")) return true;
        if (base == null || base.isEmpty()) return false;
        String lowerUrl = url.toLowerCase(Locale.ROOT);
        String lowerBase = base.toLowerCase(Locale.ROOT);
        return lowerUrl.equals(lowerBase)
            || lowerUrl.startsWith(lowerBase + "/")
            || lowerUrl.startsWith(lowerBase + "?")
            || lowerUrl.startsWith(lowerBase + "#");
    }

    private static String connectionErrorText(WebResourceError error, String base) {
        String address = base == null || base.isEmpty() ? "the server" : base;
        if (error == null) return "Could not load " + address + ". Check the address.";
        int code = error.getErrorCode();
        String description = error.getDescription() == null ? "" : error.getDescription().toString();
        if (code == WebViewClient.ERROR_HOST_LOOKUP) {
            return "Can't find the server at " + address + ". Check the address.";
        }
        if (code == WebViewClient.ERROR_CONNECT || code == WebViewClient.ERROR_TIMEOUT) {
            return "Can't connect to Veena at " + address + ". Check that the server is running and the address is correct.";
        }
        if (code == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE) {
            return "Secure connection failed for " + address + ". Check the HTTPS address.";
        }
        return "Can't load Veena at " + address + (description.isEmpty() ? "." : " (" + description + ").");
    }

    private void showSetup(boolean canCancel) {
        webVisible = false;
        webView.setVisibility(View.GONE);
        setupView.setVisibility(View.VISIBLE);
        String current = VeenaApi.serverUrl(this);
        urlInput.setText(current.isEmpty() ? (isEmulator() ? DEFAULT_URL : "") : current);
        setSetupError(null);
        cancelButton.setVisibility(canCancel && !current.isEmpty() && webLoaded ? View.VISIBLE : View.GONE);
        renderRecentServers();
    }

    private void showWeb() {
        String base = VeenaApi.serverUrl(this);
        if (base.isEmpty()) {
            showSetup(false);
            return;
        }
        setupView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        webVisible = true;
        webLoaded = false;
        webView.clearHistory();
        webView.loadUrl(base + "/");
    }

    private void connectTo(String raw) {
        if (connecting) return;
        final String input = raw == null ? "" : raw.trim();
        if (input.isEmpty()) {
            setSetupError("Enter your Veena server URL.");
            return;
        }
        connecting = true;
        setSetupError(null);
        connectButton.setEnabled(false);
        connectButton.setText("Checking server…");
        new Thread(() -> {
            String resolved = null;
            String error = null;
            try {
                resolved = VeenaApi.resolveServer(input);
            } catch (IOException err) {
                error = err.getMessage() == null ? "Could not connect to the server." : err.getMessage();
            }
            final String finalResolved = resolved;
            final String finalError = error;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                connecting = false;
                connectButton.setEnabled(true);
                connectButton.setText("Connect");
                if (finalError != null || finalResolved == null) {
                    setSetupError(finalError != null ? finalError : "Could not connect to the server.");
                    return;
                }
                VeenaApi.setServerUrl(this, finalResolved);
                VeenaApi.rememberServer(this, finalResolved);
                urlInput.setText(finalResolved);
                showWeb();
                WidgetUpdater.requestUpdate(this);
            });
        }, "veena-connect").start();
    }

    @Override
    public void onResume() {
        super.onResume();
        WidgetUpdater.requestUpdate(this);
    }

    @Override
    public void onPause() {
        // Do not call webView.onPause(): it freezes JS timers and media events,
        // which stops background playback from advancing to the next track.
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
        if (!webVisible && setupView != null && setupView.getVisibility() == View.VISIBLE
            && !VeenaApi.serverUrl(this).isEmpty() && webLoaded) {
            showWeb();
            return;
        }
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
