package com.veena.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Shared Veena server connection and preference helpers for the app and widgets. */
public final class VeenaApi {
    public static final String PREFS = "veena_prefs";
    public static final String KEY_SERVER_URL = "server_url";
    public static final String KEY_SELECTED_PLAYLIST = "selected_playlist_id";
    public static final String KEY_SELECTED_PLAYLIST_NAME = "selected_playlist_name";
    public static final String KEY_SELECTED_TRACK_PLAYLIST = "selected_track_playlist_id";
    public static final String KEY_SELECTED_TRACK_ITEM = "selected_track_item_id";
    public static final String KEY_SELECTED_TRACK_TITLE = "selected_track_title";

    private VeenaApi() {}

    public static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String normalizeUrl(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return "";
        if (!value.startsWith("http://") && !value.startsWith("https://")) {
            value = "http://" + value;
        }
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        return value;
    }

    public static String serverUrl(Context context) {
        return normalizeUrl(prefs(context).getString(KEY_SERVER_URL, ""));
    }

    public static void setServerUrl(Context context, String raw) {
        prefs(context).edit().putString(KEY_SERVER_URL, normalizeUrl(raw)).apply();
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
