package com.veena.app.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import com.veena.app.VeenaApi;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Lets the user choose which track the "My track" widget plays. */
public class SelectedTrackWidgetConfigActivity extends Activity {
    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private ExecutorService executor;
    private LinearLayout content;
    private final List<String> playlistIds = new ArrayList<>();
    private final List<String> itemIds = new ArrayList<>();
    private final List<String> titles = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        executor = Executors.newSingleThreadExecutor();
        setResult(RESULT_CANCELED);
        widgetId = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);

        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setBackgroundColor(Color.parseColor("#0B0814"));
        content.setPadding(dp(20), dp(18), dp(20), dp(18));
        content.setFitsSystemWindows(true);

        TextView title = new TextView(this);
        title.setText("Choose a track");
        title.setTextSize(22);
        title.setTextColor(Color.parseColor("#F5F3FF"));
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        content.addView(title);

        TextView note = new TextView(this);
        note.setText("The widget will show this track and play it with one tap.");
        note.setTextSize(13);
        note.setTextColor(Color.parseColor("#A9A2C9"));
        note.setPadding(0, dp(6), 0, dp(12));
        content.addView(note);

        setContentView(content);
        loadTracks();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void loadTracks() {
        final TextView loading = new TextView(this);
        loading.setText("Loading tracks...");
        loading.setTextColor(Color.parseColor("#B9B2D6"));
        loading.setPadding(0, dp(16), 0, dp(16));
        content.addView(loading);
        executor.execute(() -> {
            JSONObject root = WidgetUpdater.trySnapshot(this);
            List<String> pIds = new ArrayList<>();
            List<String> iIds = new ArrayList<>();
            List<String> labels = new ArrayList<>();
            if (root != null) {
                JSONObject state = root.optJSONObject("state");
                JSONArray playlists = state == null ? null : state.optJSONArray("playlists");
                if (playlists != null) {
                    for (int i = 0; i < playlists.length(); i++) {
                        JSONObject pl = playlists.optJSONObject(i);
                        if (pl == null) continue;
                        String plId = pl.optString("id");
                        String plName = pl.optString("name", "Playlist");
                        JSONArray items = pl.optJSONArray("items");
                        if (items == null) continue;
                        for (int j = 0; j < items.length(); j++) {
                            JSONObject item = items.optJSONObject(j);
                            if (item == null) continue;
                            pIds.add(plId);
                            iIds.add(item.optString("id"));
                            String artist = item.optString("artist", "").trim();
                            String label = item.optString("title", "Untitled");
                            if (!artist.isEmpty()) label += "  ·  " + artist;
                            labels.add(label + "\n" + plName);
                        }
                    }
                }
            }
            final boolean ok = root != null;
            runOnUiThread(() -> {
                if (isFinishing()) return;
                content.removeView(loading);
                if (!ok) {
                    TextView error = new TextView(this);
                    error.setText("Veena is not reachable. Open the app, check the server URL, then add the widget again.");
                    error.setTextColor(Color.parseColor("#FFB38A"));
                    error.setPadding(0, dp(12), 0, dp(12));
                    content.addView(error);
                    return;
                }
                if (iIds.isEmpty()) {
                    TextView empty = new TextView(this);
                    empty.setText("No tracks found. Add tracks in Veena first.");
                    empty.setTextColor(Color.parseColor("#B9B2D6"));
                    empty.setPadding(0, dp(12), 0, dp(12));
                    content.addView(empty);
                    return;
                }
                playlistIds.clear();
                itemIds.clear();
                titles.clear();
                playlistIds.addAll(pIds);
                itemIds.addAll(iIds);
                titles.addAll(labels);
                ListView list = new ListView(this);
                list.setBackgroundColor(Color.TRANSPARENT);
                ArrayAdapter<String> adapter = new ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, titles) {
                    @Override
                    public View getView(int position, View convertView, ViewGroup parent) {
                        TextView view = (TextView) super.getView(position, convertView, parent);
                        view.setTextColor(Color.parseColor("#F5F3FF"));
                        view.setTextSize(15);
                        view.setPadding(dp(8), dp(12), dp(8), dp(12));
                        return view;
                    }
                };
                list.setAdapter(adapter);
                list.setOnItemClickListener((parent, view, position, id) -> {
                    String label = titles.get(position);
                    String trackTitle = label.contains("\n") ? label.substring(0, label.indexOf("\n")) : label;
                    VeenaApi.prefs(this).edit()
                        .putString(VeenaApi.KEY_SELECTED_TRACK_PLAYLIST, playlistIds.get(position))
                        .putString(VeenaApi.KEY_SELECTED_TRACK_ITEM, itemIds.get(position))
                        .putString(VeenaApi.KEY_SELECTED_TRACK_TITLE, trackTitle)
                        .apply();
                    finished();
                });
                content.addView(list, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            });
        });
    }

    private void finished() {
        Intent result = new Intent();
        if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
            result.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        }
        setResult(RESULT_OK, result);
        WidgetUpdater.requestUpdate(this);
        finish();
    }

    @Override
    protected void onDestroy() {
        if (executor != null) executor.shutdownNow();
        super.onDestroy();
    }
}
