package com.veena.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Shared Veena server connection and preference helpers for the app and widgets. */
public final class VeenaApi {
    public static final String PREFS = "veena_prefs";
    public static final String KEY_SERVER_URL = "server_url";
    public static final String KEY_AUTH_TOKEN = "auth_token";
    private static final String KEY_RECENT_SERVERS = "recent_servers";
    private static final int MAX_RECENT_SERVERS = 5;
    public static final String KEY_SELECTED_PLAYLIST = "selected_playlist_id";
    public static final String KEY_SELECTED_PLAYLIST_NAME = "selected_playlist_name";
    public static final String KEY_SELECTED_TRACK_PLAYLIST = "selected_track_playlist_id";
    public static final String KEY_SELECTED_TRACK_ITEM = "selected_track_item_id";
    public static final String KEY_SELECTED_TRACK_TITLE = "selected_track_title";

    private VeenaApi() {}

    public static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Cleans a server address. Adds a scheme when it is missing. Returns ""
     * when the address is empty, malformed, or uses a scheme other than HTTP(S).
     */
    public static String normalizeUrl(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty() || value.matches(".*\\s+.*")) return "";

        int sep = value.indexOf("://");
        String scheme;
        String rest;
        if (sep >= 0) {
            scheme = value.substring(0, sep).toLowerCase(Locale.ROOT);
            if (!"http".equals(scheme) && !"https".equals(scheme)) return "";
            rest = value.substring(sep + 3);
        } else {
            rest = value;
            String lower = rest.toLowerCase(Locale.ROOT);
            int slash = lower.indexOf('/');
            String hostPort = slash >= 0 ? lower.substring(0, slash) : lower;
            boolean preferHttps = hostPort.endsWith(".ts.net") || hostPort.contains(".ts.net:") || hostPort.endsWith(":443");
            scheme = preferHttps ? "https" : "http";
        }

        int query = rest.indexOf('?');
        if (query >= 0) rest = rest.substring(0, query);
        int fragment = rest.indexOf('#');
        if (fragment >= 0) rest = rest.substring(0, fragment);
        while (rest.endsWith("/")) rest = rest.substring(0, rest.length() - 1);
        if (rest.isEmpty()) return "";

        String candidate = scheme + "://" + rest;
        try {
            android.net.Uri uri = android.net.Uri.parse(candidate);
            String host = uri.getHost();
            if (host == null || host.trim().isEmpty()) return "";
            int port = uri.getPort();
            if (port < -1 || port > 65535) return "";
        } catch (Exception ignored) {
            return "";
        }
        return candidate;
    }

    /** Addresses to try for one user entry, with HTTPS first for Tailscale names. */
    public static List<String> candidateUrls(String raw) {
        List<String> out = new ArrayList<>();
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return out;
        boolean explicitScheme = value.indexOf("://") > 0;
        String primary = normalizeUrl(value);
        if (primary.isEmpty()) return out;
        out.add(primary);
        if (!explicitScheme) {
            String alternate = primary.startsWith("https://")
                ? "http://" + primary.substring("https://".length())
                : "https://" + primary.substring("http://".length());
            String normalizedAlternate = normalizeUrl(alternate);
            if (!normalizedAlternate.isEmpty() && !out.contains(normalizedAlternate)) {
                out.add(normalizedAlternate);
            }
        }
        return out;
    }

    /** Checks that the address is reachable and is a Veena server. Returns the clean URL. */
    public static String resolveServer(String raw) throws IOException {
        List<String> candidates = candidateUrls(raw);
        if (candidates.isEmpty()) {
            throw new IOException("Enter a valid server address. Example: https://veena.example.ts.net or http://192.168.1.50:8899");
        }
        IOException firstError = null;
        IOException lastError = null;
        for (String base : candidates) {
            try {
                verifyVeenaHealth(base);
                return base;
            } catch (IOException err) {
                if (firstError == null) firstError = err;
                lastError = err;
            }
        }
        // If a server answered but is not Veena, report that instead of a fallback connect error.
        for (IOException err : new IOException[] { firstError, lastError }) {
            if (err != null && err.getMessage() != null && err.getMessage().startsWith("The server at ")) {
                throw new IOException(err.getMessage());
            }
        }
        if (candidates.size() > 1) {
            throw new IOException("Could not connect to " + raw.trim() + ". Check the address and that the server is running.");
        }
        if (lastError != null && lastError.getMessage() != null) {
            throw new IOException(lastError.getMessage());
        }
        throw new IOException("Could not reach the Veena server.");
    }

    private static void verifyVeenaHealth(String base) throws IOException {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(base + "/api/health").openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(5000);
            conn.setUseCaches(false);
            int status = conn.getResponseCode();
            InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
            String text = stream == null ? "" : readAll(stream);
            if (status < 200 || status >= 300) {
                throw new IOException("The server at " + base + " answered with HTTP " + status + ". Check the address.");
            }
            JSONObject json;
            try {
                json = new JSONObject(text);
            } catch (Exception err) {
                throw new IOException("The server at " + base + " is not a Veena server.");
            }
            if (!json.optBoolean("ok", false) || !"veena".equals(json.optString("app"))) {
                throw new IOException("The server at " + base + " is not a Veena server.");
            }
        } catch (IOException err) {
            String message = err.getMessage();
            if (message != null && message.startsWith("The server at ")) throw err;
            throw new IOException("Could not connect to " + base + ". Check the address and that the server is running.", err);
        } catch (Exception err) {
            throw new IOException("Could not connect to " + base + ". Check the address and that the server is running.", err);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static String serverUrl(Context context) {
        return normalizeUrl(prefs(context).getString(KEY_SERVER_URL, ""));
    }

    public static void setServerUrl(Context context, String raw) {
        String next = normalizeUrl(raw);
        String current = serverUrl(context);
        SharedPreferences.Editor edit = prefs(context).edit().putString(KEY_SERVER_URL, next);
        if (!next.equals(current)) edit.putString(KEY_AUTH_TOKEN, "");
        edit.apply();
    }

    /** Session token saved after sign-in on the server page, used by widgets. */
    public static String authToken(Context context) {
        String token = prefs(context).getString(KEY_AUTH_TOKEN, "");
        return token == null ? "" : token;
    }

    public static void setAuthToken(Context context, String raw) {
        prefs(context).edit().putString(KEY_AUTH_TOKEN, raw == null ? "" : raw.trim()).apply();
    }

    /** Recent servers, newest first. Includes the current server for older installs. */
    public static List<String> recentServers(Context context) {
        List<String> out = new ArrayList<>();
        String raw = prefs(context).getString(KEY_RECENT_SERVERS, "");
        if (raw != null && !raw.isEmpty()) {
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    String url = normalizeUrl(arr.optString(i, ""));
                    if (!url.isEmpty() && !out.contains(url) && out.size() < MAX_RECENT_SERVERS) out.add(url);
                }
            } catch (Exception ignored) {
                // Ignore a damaged list and rebuild it on the next successful connect.
            }
        }
        String current = serverUrl(context);
        if (!current.isEmpty()) {
            out.remove(current);
            out.add(0, current);
        }
        while (out.size() > MAX_RECENT_SERVERS) out.remove(out.size() - 1);
        return out;
    }

    public static void rememberServer(Context context, String raw) {
        String url = normalizeUrl(raw);
        if (url.isEmpty()) return;
        List<String> list = new ArrayList<>(recentServers(context));
        list.remove(url);
        list.add(0, url);
        while (list.size() > MAX_RECENT_SERVERS) list.remove(list.size() - 1);
        JSONArray arr = new JSONArray();
        for (String item : list) arr.put(item);
        prefs(context).edit().putString(KEY_RECENT_SERVERS, arr.toString()).apply();
    }

    public static JSONObject snapshot(Context context) throws Exception {
        return op(context, "snapshot", new JSONObject());
    }

    public static JSONObject op(Context context, String op, JSONObject data) throws Exception {
        String base = serverUrl(context);
        if (base.isEmpty()) throw new IOException("No Veena server is set.");
        HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/core").openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(5000);
        conn.setReadTimeout(15000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        String token = authToken(context);
        if (!token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
        JSONObject body = new JSONObject();
        body.put("op", op);
        body.put("data", data == null ? new JSONObject() : data);
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        try (OutputStream out = conn.getOutputStream()) {
            out.write(bytes);
        }
        int status = conn.getResponseCode();
        InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
        String text = stream == null ? "" : readAll(stream);
        conn.disconnect();
        JSONObject json = text.isEmpty() ? new JSONObject() : new JSONObject(text);
        if (status < 200 || status >= 300) {
            throw new IOException(json.optString("error", "The Veena server returned " + status + "."));
        }
        if (json.has("error") && !json.has("state")) {
            throw new IOException(json.optString("error"));
        }
        return json;
    }

    private static String readAll(InputStream stream) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int n;
        while ((n = stream.read(buffer)) != -1) out.write(buffer, 0, n);
        return out.toString(StandardCharsets.UTF_8.name());
    }

    /** Loads a small artwork bitmap for a widget. Returns null for non-HTTP links or errors. */
    public static Bitmap fetchBitmap(String rawUrl) {
        if (rawUrl == null) return null;
        String urlText = rawUrl.trim();
        if (!urlText.startsWith("http://") && !urlText.startsWith("https://")) return null;
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(urlText).openConnection();
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(5000);
            conn.setRequestProperty("User-Agent", "Veena-Android/0.1");
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                conn.disconnect();
                return null;
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    out.write(buffer, 0, n);
                    if (out.size() > 3 * 1024 * 1024) break;
                }
            }
            conn.disconnect();
            byte[] bytes = out.toByteArray();
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            int largest = Math.max(bounds.outWidth, bounds.outHeight);
            int sample = 1;
            while (largest / (sample * 2) >= 256) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        } catch (Exception ignored) {
            return null;
        }
    }
}
