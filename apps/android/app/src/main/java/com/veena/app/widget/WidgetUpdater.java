package com.veena.app.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.view.View;
import android.widget.RemoteViews;

import com.veena.app.MainActivity;
import com.veena.app.R;
import com.veena.app.VeenaApi;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Builds the six Veena home-screen widgets from the server snapshot. */
public final class WidgetUpdater {
    public static final String KIND_LAST_TRACK = "last_track";
    public static final String KIND_LAST_PLAYLIST = "last_playlist";
    public static final String KIND_LAST_GROUP = "last_group";
    public static final String KIND_SELECTED_PLAYLIST = "selected_playlist";
    public static final String KIND_SELECTED_TRACK = "selected_track";
    public static final String KIND_RADIO = "radio";

    private static final ScheduledExecutorService EXECUTOR = Executors.newScheduledThreadPool(1);
    private static final AtomicBoolean PENDING = new AtomicBoolean(false);

    private WidgetUpdater() {}

    private static final class Card {
        String title = "";
        String subtitle = "";
        String badge = "";
        String thumbnail = null;
        boolean playable = false;
        boolean needsConfig = false;
    }

    /** Called after a state change in the app; waits a little to combine many updates. */
    public static void requestUpdate(Context context) {
        final Context app = context.getApplicationContext();
        if (!PENDING.compareAndSet(false, true)) return;
        EXECUTOR.schedule(() -> {
            PENDING.set(false);
            updateAllAsync(app, null);
        }, 700, TimeUnit.MILLISECONDS);
    }

    public static void updateAllAsync(Context context, Runnable done) {
        final Context app = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                JSONObject root = trySnapshot(app);
                updateAllFromRoot(app, root);
            } finally {
                if (done != null) done.run();
            }
        });
    }

    static void updateWidgetsAsync(Context context, AppWidgetManager manager, int[] ids, String kind, Runnable done) {
        final Context app = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                JSONObject root = trySnapshot(app);
                for (int id : ids) updateOne(app, manager, id, kind, root);
            } finally {
                if (done != null) done.run();
            }
        });
    }

    static void playAndUpdateAsync(Context context, String kind, int widgetId, Runnable done) {
        final Context app = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                JSONObject root = trySnapshot(app);
                if (root != null) playFromSnapshot(app, kind, root);
                JSONObject after = trySnapshot(app);
                if (after != null) updateAllFromRoot(app, after);
                else if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    updateOne(app, AppWidgetManager.getInstance(app), widgetId, kind, null);
                }
            } finally {
                if (done != null) done.run();
            }
        });
    }

    public static JSONObject trySnapshot(Context context) {
        try {
            return VeenaApi.snapshot(context);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static final Class<?>[] PROVIDERS = {
        LastTrackWidgetProvider.class,
        LastPlaylistWidgetProvider.class,
        LastGroupWidgetProvider.class,
        SelectedPlaylistWidgetProvider.class,
        SelectedTrackWidgetProvider.class,
        RadioWidgetProvider.class,
    };

    private static final String[] KINDS = {
        KIND_LAST_TRACK,
        KIND_LAST_PLAYLIST,
        KIND_LAST_GROUP,
        KIND_SELECTED_PLAYLIST,
        KIND_SELECTED_TRACK,
        KIND_RADIO,
    };

    public static void updateAllFromRoot(Context context, JSONObject root) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int i = 0; i < PROVIDERS.length; i++) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, PROVIDERS[i]));
            for (int id : ids) updateOne(context, manager, id, KINDS[i], root);
        }
    }

    static Class<?> providerForKind(String kind) {
        switch (kind) {
            case KIND_LAST_TRACK: return LastTrackWidgetProvider.class;
            case KIND_LAST_PLAYLIST: return LastPlaylistWidgetProvider.class;
            case KIND_LAST_GROUP: return LastGroupWidgetProvider.class;
            case KIND_SELECTED_PLAYLIST: return SelectedPlaylistWidgetProvider.class;
            case KIND_SELECTED_TRACK: return SelectedTrackWidgetProvider.class;
            default: return RadioWidgetProvider.class;
        }
    }

    private static boolean isTall(String kind) {
        return KIND_LAST_TRACK.equals(kind) || KIND_LAST_PLAYLIST.equals(kind) || KIND_LAST_GROUP.equals(kind);
    }

    private static int iconForKind(String kind) {
        switch (kind) {
            case KIND_LAST_TRACK:
            case KIND_SELECTED_TRACK: return R.drawable.ic_music_note;
            case KIND_LAST_PLAYLIST:
            case KIND_SELECTED_PLAYLIST: return R.drawable.ic_playlist;
            case KIND_LAST_GROUP: return R.drawable.ic_folder;
            default: return R.drawable.ic_radio;
        }
    }

    private static Card buildCard(Context context, String kind, JSONObject root) {
        Card card = new Card();
        JSONObject state = root == null ? null : root.optJSONObject("state");
        boolean offline = state == null;

        if (offline) {
            card.badge = badgeFor(kind);
            card.title = KIND_RADIO.equals(kind) ? "Connect to Veena" : "Veena is offline";
            card.subtitle = "Open the app and set the server URL";
            return card;
        }

        switch (kind) {
            case KIND_LAST_TRACK: {
                card.badge = "LAST TRACK";
                JSONObject record = latestHistoryRecord(state, true);
                if (record == null) {
                    card.title = "No track played yet";
                    card.subtitle = "Open Veena and play a track";
                    return card;
                }
                card.title = firstNonEmpty(record.optString("title"), "Untitled");
                String artist = record.optString("artist");
                String playlistName = record.optString("playlistName");
                card.subtitle = joinNonEmpty(artist, playlistName);
                card.thumbnail = optUrl(record, "thumbnail");
                JSONObject pl = findPlaylist(state, record.optString("playlistId"));
                card.playable = pl != null || !record.optString("url").isEmpty();
                return card;
            }
            case KIND_LAST_PLAYLIST: {
                card.badge = "LAST PLAYLIST";
                PlaylistRef ref = latestPlaylistPlayed(state);
                if (ref == null) {
                    card.title = "No playlist played yet";
                    card.subtitle = "Open Veena and play a playlist";
                    return card;
                }
                card.title = firstNonEmpty(ref.playlist.optString("name"), "Playlist");
                card.subtitle = itemCount(ref.playlist) + " tracks";
                card.thumbnail = firstThumbnail(ref.playlist);
                card.playable = true;
                return card;
            }
            case KIND_LAST_GROUP: {
                card.badge = "LAST GROUP";
                PlaylistRef ref = latestGroupPlayed(state);
                if (ref == null) {
                    card.title = "No group played yet";
                    card.subtitle = "Open Veena and play a playlist group";
                    return card;
                }
                card.title = firstNonEmpty(ref.group.optString("name"), "Group");
                card.subtitle = "Playlist: " + firstNonEmpty(ref.playlist.optString("name"), "Playlist");
                card.thumbnail = firstThumbnail(ref.playlist);
                card.playable = true;
                return card;
            }
            case KIND_SELECTED_PLAYLIST: {
                card.badge = "MY PLAYLIST";
                String id = VeenaApi.prefs(context).getString(VeenaApi.KEY_SELECTED_PLAYLIST, "");
                JSONObject pl = findPlaylist(state, id);
                if (pl == null) {
                    card.title = "Choose a playlist";
                    card.subtitle = "Tap the play button to choose";
                    card.needsConfig = true;
                    return card;
                }
                card.title = firstNonEmpty(pl.optString("name"), "Playlist");
                card.subtitle = itemCount(pl) + " tracks";
                card.thumbnail = firstThumbnail(pl);
                card.playable = true;
                return card;
            }
            case KIND_SELECTED_TRACK: {
                card.badge = "MY TRACK";
                String playlistId = VeenaApi.prefs(context).getString(VeenaApi.KEY_SELECTED_TRACK_PLAYLIST, "");
                String itemId = VeenaApi.prefs(context).getString(VeenaApi.KEY_SELECTED_TRACK_ITEM, "");
                JSONObject pl = findPlaylist(state, playlistId);
                JSONObject item = findItem(pl, itemId);
                if (pl == null || item == null) {
                    card.title = "Choose a track";
                    card.subtitle = "Tap the play button to choose";
                    card.needsConfig = true;
                    return card;
                }
                card.title = firstNonEmpty(item.optString("title"), "Untitled");
                card.subtitle = joinNonEmpty(item.optString("artist"), pl.optString("name"));
                card.thumbnail = optUrl(item, "thumbnail");
                card.playable = true;
                return card;
            }
            default: {
                card.badge = "MY RADIO";
                card.title = "My radio";
                card.subtitle = "Songs, favorites and new picks";
                JSONObject pl = firstPlaylistWithThumbnail(state);
                card.thumbnail = pl == null ? null : firstThumbnail(pl);
                card.playable = true;
                return card;
            }
        }
    }

    private static String badgeFor(String kind) {
        switch (kind) {
            case KIND_LAST_TRACK: return "LAST TRACK";
            case KIND_LAST_PLAYLIST: return "LAST PLAYLIST";
            case KIND_LAST_GROUP: return "LAST GROUP";
            case KIND_SELECTED_PLAYLIST: return "MY PLAYLIST";
            case KIND_SELECTED_TRACK: return "MY TRACK";
            default: return "MY RADIO";
        }
    }

    private static boolean isCompact(AppWidgetManager manager, int widgetId) {
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) return false;
        try {
            android.os.Bundle options = manager.getAppWidgetOptions(widgetId);
            int width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
            int height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0);
            return width > 0 && height > 0 && (width < 100 || height < 100);
        } catch (Exception ignored) {
            return false;
        }
    }

    static void updateOne(Context context, AppWidgetManager manager, int widgetId, String kind, JSONObject root) {
        try {
            boolean compact = isCompact(manager, widgetId);
            int layout = compact ? R.layout.widget_compact : (isTall(kind) ? R.layout.widget_tall : R.layout.widget_square);
            RemoteViews views = new RemoteViews(context.getPackageName(), layout);
            Card card = buildCard(context, kind, root);

            if (!compact) {
                views.setTextViewText(R.id.widget_badge, card.badge);
                views.setTextViewText(R.id.widget_title, card.title);
                views.setTextViewText(R.id.widget_subtitle, card.subtitle);
            }

            int iconRes = iconForKind(kind);
            views.setImageViewResource(R.id.widget_art, iconRes);
            int pad = compact ? 12 : (isTall(kind) ? 30 : 16);
            views.setViewPadding(R.id.widget_art, dp(context, pad), dp(context, pad), dp(context, pad), dp(context, pad));
            Bitmap bitmap = VeenaApi.fetchBitmap(card.thumbnail);
            if (bitmap != null) {
                views.setImageViewBitmap(R.id.widget_art, bitmap);
                views.setViewPadding(R.id.widget_art, 0, 0, 0, 0);
            }

            Intent openIntent = new Intent(context, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent openPi = PendingIntent.getActivity(
                context,
                widgetId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            views.setOnClickPendingIntent(R.id.widget_root, openPi);

            PendingIntent playPi;
            if (card.playable) {
                Intent playIntent = new Intent(context, providerForKind(kind));
                playIntent.setAction(VeenaWidgetProvider.ACTION_WIDGET_PLAY);
                playIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
                playIntent.putExtra(VeenaWidgetProvider.EXTRA_KIND, kind);
                playPi = PendingIntent.getBroadcast(
                    context,
                    widgetId,
                    playIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );
                views.setFloat(R.id.widget_play, "setAlpha", 1f);
            } else if (card.needsConfig) {
                Intent configIntent = new Intent(
                    context,
                    KIND_SELECTED_TRACK.equals(kind)
                        ? SelectedTrackWidgetConfigActivity.class
                        : SelectedPlaylistWidgetConfigActivity.class
                );
                configIntent.setAction("android.appwidget.action.APPWIDGET_CONFIGURE");
                configIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
                playPi = PendingIntent.getActivity(
                    context,
                    widgetId + 10000,
                    configIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );
                views.setFloat(R.id.widget_play, "setAlpha", 0.6f);
            } else {
                playPi = openPi;
                views.setFloat(R.id.widget_play, "setAlpha", 0.45f);
            }
            views.setOnClickPendingIntent(R.id.widget_play, playPi);
            manager.updateAppWidget(widgetId, views);
        } catch (Exception ignored) {
            // Keep the launcher's old widget if a single update fails.
        }
    }

    private static int dp(Context context, int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    // -------------------------------------------------------------------------
    // Play actions
    // -------------------------------------------------------------------------

    static void playFromSnapshot(Context context, String kind, JSONObject root) {
        try {
            JSONObject state = root.optJSONObject("state");
            if (state == null) return;
            switch (kind) {
                case KIND_LAST_TRACK: {
                    JSONObject record = latestHistoryRecord(state, true);
                    if (record == null) return;
                    String itemId = record.optString("itemId");
                    PlaylistRef ref = findPlaylistContainingItem(state, itemId);
                    if (ref != null) {
                        JSONObject data = new JSONObject();
                        data.put("playlistId", ref.playlist.optString("id"));
                        data.put("itemId", itemId);
                        VeenaApi.op(context, "queue:playItem", data);
                    } else {
                        JSONObject item = new JSONObject();
                        item.put("title", record.optString("title"));
                        item.put("artist", record.optString("artist"));
                        item.put("album", record.optString("album"));
                        item.put("thumbnail", record.optString("thumbnail"));
                        item.put("source", firstNonEmpty(record.optString("source"), "direct"));
                        item.put("sourceId", record.optString("sourceId"));
                        item.put("url", record.optString("url"));
                        item.put("kind", firstNonEmpty(record.optString("kind"), "audio"));
                        if (record.has("duration") && !record.isNull("duration")) {
                            item.put("duration", record.optDouble("duration"));
                        }
                        JSONArray items = new JSONArray();
                        items.put(item);
                        JSONObject data = new JSONObject();
                        data.put("items", items);
                        VeenaApi.op(context, "queue:playIndependent", data);
                    }
                    return;
                }
                case KIND_LAST_PLAYLIST: {
                    PlaylistRef ref = latestPlaylistPlayed(state);
                    if (ref == null) return;
                    JSONObject data = new JSONObject();
                    data.put("playlistId", ref.playlist.optString("id"));
                    VeenaApi.op(context, "queue:set", data);
                    return;
                }
                case KIND_LAST_GROUP: {
                    PlaylistRef ref = latestGroupPlayed(state);
                    if (ref == null) return;
                    JSONObject data = new JSONObject();
                    data.put("groupId", ref.group.optString("id"));
                    data.put("shuffle", false);
                    VeenaApi.op(context, "group:play", data);
                    return;
                }
                case KIND_SELECTED_PLAYLIST: {
                    String id = VeenaApi.prefs(context).getString(VeenaApi.KEY_SELECTED_PLAYLIST, "");
                    JSONObject pl = findPlaylist(state, id);
                    if (pl == null) return;
                    JSONObject data = new JSONObject();
                    data.put("playlistId", pl.optString("id"));
                    VeenaApi.op(context, "queue:set", data);
                    return;
                }
                case KIND_SELECTED_TRACK: {
                    String playlistId = VeenaApi.prefs(context).getString(VeenaApi.KEY_SELECTED_TRACK_PLAYLIST, "");
                    String itemId = VeenaApi.prefs(context).getString(VeenaApi.KEY_SELECTED_TRACK_ITEM, "");
                    JSONObject pl = findPlaylist(state, playlistId);
                    if (pl == null || findItem(pl, itemId) == null) return;
                    JSONObject data = new JSONObject();
                    data.put("playlistId", playlistId);
                    data.put("itemId", itemId);
                    VeenaApi.op(context, "queue:playItem", data);
                    return;
                }
                default: {
                    JSONObject data = new JSONObject();
                    data.put("limit", 15);
                    VeenaApi.op(context, "radio:start", data);
                }
            }
        } catch (Exception ignored) {
            // The widget stays readable; the app shows errors in detail.
        }
    }

    // -------------------------------------------------------------------------
    // Snapshot helpers
    // -------------------------------------------------------------------------

    private static final class PlaylistRef {
        JSONObject playlist;
        JSONObject group;
    }

    private static String firstNonEmpty(String value, String fallback) {
        return value == null || value.trim().isEmpty() ? fallback : value.trim();
    }

    private static String joinNonEmpty(String a, String b) {
        String left = a == null ? "" : a.trim();
        String right = b == null ? "" : b.trim();
        if (left.isEmpty()) return right;
        if (right.isEmpty()) return left;
        return left + " · " + right;
    }

    private static String optUrl(JSONObject obj, String key) {
        if (obj == null || obj.isNull(key)) return null;
        String value = obj.optString(key, "").trim();
        return value.startsWith("http://") || value.startsWith("https://") ? value : null;
    }

    private static JSONObject findPlaylist(JSONObject state, String id) {
        if (state == null || id == null || id.isEmpty()) return null;
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) return null;
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject pl = playlists.optJSONObject(i);
            if (pl != null && id.equals(pl.optString("id"))) return pl;
        }
        return null;
    }

    private static JSONObject findGroup(JSONObject state, String id) {
        if (state == null || id == null || id.isEmpty()) return null;
        JSONArray groups = state.optJSONArray("playlistGroups");
        if (groups == null) return null;
        for (int i = 0; i < groups.length(); i++) {
            JSONObject group = groups.optJSONObject(i);
            if (group != null && id.equals(group.optString("id"))) return group;
        }
        return null;
    }

    private static JSONObject findItem(JSONObject playlist, String itemId) {
        if (playlist == null || itemId == null || itemId.isEmpty()) return null;
        JSONArray items = playlist.optJSONArray("items");
        if (items == null) return null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && itemId.equals(item.optString("id"))) return item;
        }
        return null;
    }

    private static int itemCount(JSONObject playlist) {
        JSONArray items = playlist == null ? null : playlist.optJSONArray("items");
        return items == null ? 0 : items.length();
    }

    private static String firstThumbnail(JSONObject playlist) {
        String thumb = optUrl(playlist, "thumbnail");
        if (thumb != null) return thumb;
        JSONArray items = playlist == null ? null : playlist.optJSONArray("items");
        if (items == null) return null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            String url = optUrl(item, "thumbnail");
            if (url != null) return url;
        }
        return null;
    }

    private static JSONObject firstPlaylistWithThumbnail(JSONObject state) {
        JSONArray playlists = state == null ? null : state.optJSONArray("playlists");
        if (playlists == null) return null;
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject pl = playlists.optJSONObject(i);
            if (pl != null && firstThumbnail(pl) != null) return pl;
        }
        return null;
    }

    private static JSONObject latestHistoryRecord(JSONObject state, boolean requireItem) {
        JSONArray history = state == null ? null : state.optJSONArray("history");
        if (history == null) return null;
        for (int i = history.length() - 1; i >= 0; i--) {
            JSONObject record = history.optJSONObject(i);
            if (record == null) continue;
            if (requireItem && record.optString("itemId").isEmpty()) continue;
            return record;
        }
        return null;
    }

    private static PlaylistRef latestPlaylistPlayed(JSONObject state) {
        JSONArray history = state == null ? null : state.optJSONArray("history");
        if (history != null) {
            for (int i = history.length() - 1; i >= 0; i--) {
                JSONObject record = history.optJSONObject(i);
                if (record == null || record.isNull("playlistId")) continue;
                JSONObject pl = findPlaylist(state, record.optString("playlistId"));
                if (pl != null) {
                    PlaylistRef ref = new PlaylistRef();
                    ref.playlist = pl;
                    return ref;
                }
            }
        }
        JSONObject queue = state == null ? null : state.optJSONObject("queue");
        JSONObject pl = queue == null ? null : findPlaylist(state, queue.optString("playlistId"));
        if (pl != null) {
            PlaylistRef ref = new PlaylistRef();
            ref.playlist = pl;
            return ref;
        }
        return null;
    }

    private static PlaylistRef latestGroupPlayed(JSONObject state) {
        JSONArray history = state == null ? null : state.optJSONArray("history");
        if (history == null) return null;
        for (int i = history.length() - 1; i >= 0; i--) {
            JSONObject record = history.optJSONObject(i);
            if (record == null || record.isNull("playlistId")) continue;
            JSONObject pl = findPlaylist(state, record.optString("playlistId"));
            if (pl == null) continue;
            String groupId = pl.optString("groupId");
            JSONObject group = findGroup(state, groupId);
            if (group != null) {
                PlaylistRef ref = new PlaylistRef();
                ref.playlist = pl;
                ref.group = group;
                return ref;
            }
        }
        JSONObject queue = state == null ? null : state.optJSONObject("queue");
        if (queue != null) {
            JSONObject pl = findPlaylist(state, queue.optString("playlistId"));
            if (pl != null) {
                JSONObject group = findGroup(state, pl.optString("groupId"));
                if (group != null) {
                    PlaylistRef ref = new PlaylistRef();
                    ref.playlist = pl;
                    ref.group = group;
                    return ref;
                }
            }
        }
        return null;
    }

    private static PlaylistRef findPlaylistContainingItem(JSONObject state, String itemId) {
        if (state == null || itemId == null || itemId.isEmpty()) return null;
        JSONArray playlists = state.optJSONArray("playlists");
        if (playlists == null) return null;
        for (int i = 0; i < playlists.length(); i++) {
            JSONObject pl = playlists.optJSONObject(i);
            if (pl != null && findItem(pl, itemId) != null) {
                PlaylistRef ref = new PlaylistRef();
                ref.playlist = pl;
                return ref;
            }
        }
        return null;
    }
}
