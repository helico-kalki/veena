package com.veena.app.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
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

/** Lets the user choose which playlist the "My playlist" widget plays. */
public class SelectedPlaylistWidgetConfigActivity extends Activity {
    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private ExecutorService executor;
    private LinearLayout content;
    private List<String> ids = new ArrayList<>();
    private List<String> names = new ArrayList<>();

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
        title.setText("Choose a playlist");
        title.setTextSize(22);
        title.setTextColor(Color.parseColor("#F5F3FF"));
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        content.addView(title);

        TextView note = new TextView(this);
        note.setText("The widget will show this playlist and play it with one tap.");
        note.setTextSize(13);
        note.setTextColor(Color.parseColor("#A9A2C9"));
        note.setPadding(0, dp(6), 0, dp(12));
        content.addView(note);

        setContentView(content);
        loadPlaylists();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void loadPlaylists() {
        final TextView loading = new TextView(this);
        loading.setText("Loading playlists...");
        loading.setTextColor(Color.parseColor("#B9B2D6"));
        loading.setPadding(0, dp(16), 0, dp(16));
        content.addView(loading);
        executor.execute(() -> {
            JSONObject root = WidgetUpdater.trySnapshot(this);
            List<String> itemIds = new ArrayList<>();
            List<String> itemNames = new ArrayList<>();
            if (root != null) {
                JSONObject state = root.optJSONObject("state");
                JSONArray playlists = state == null ? null : state.optJSONArray("playlists");
                if (playlists != null) {
                    for (int i = 0; i < playlists.length(); i++) {
                        JSONObject pl = playlists.optJSONObject(i);
                        if (pl == null) continue;
                        itemIds.add(pl.optString("id"));
                        JSONArray items = pl.optJSONArray("items");
                        int count = items == null ? 0 : items.length();
                        itemNames.add(pl.optString("name", "Playlist") + "  ·  " + count + " tracks");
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
                if (itemIds.isEmpty()) {
                    TextView empty = new TextView(this);
                    empty.setText("No playlists found. Create a playlist in Veena first.");
                    empty.setTextColor(Color.parseColor("#B9B2D6"));
                    empty.setPadding(0, dp(12), 0, dp(12));
                    content.addView(empty);
                    return;
                }
                ids = itemIds;
                names = itemNames;
                ListView list = new ListView(this);
                list.setBackgroundColor(Color.TRANSPARENT);
                ArrayAdapter<String> adapter = new ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, names) {
                    @Override
                    public View getView(int position, View convertView, ViewGroup parent) {
                        TextView view = (TextView) super.getView(position, convertView, parent);
                        view.setTextColor(Color.parseColor("#F5F3FF"));
                        view.setTextSize(16);
                        view.setPadding(dp(8), dp(14), dp(8), dp(14));
                        return view;
                    }
                };
                list.setAdapter(adapter);
                list.setOnItemClickListener((parent, view, position, id) -> {
                    VeenaApi.prefs(this).edit()
                        .putString(VeenaApi.KEY_SELECTED_PLAYLIST, ids.get(position))
                        .putString(VeenaApi.KEY_SELECTED_PLAYLIST_NAME, names.get(position))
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
