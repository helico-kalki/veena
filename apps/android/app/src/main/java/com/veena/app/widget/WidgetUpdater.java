package com.veena.app.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.os.Bundle;
import android.util.TypedValue;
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

    /** Appearance settings from the shared Veena player state. */
    private static final class Theme {
        int color1 = 0xFFFF9A3D;
        int colorMid = 0xFFFF3D8B;
        int color2 = 0xFF7B5CFF;
        float scale = 1f;
        String font = "geist";

        static Theme from(JSONObject root) {
            Theme t = new Theme();
            JSONObject state = root == null ? null : root.optJSONObject("state");
            JSONObject settings = state == null ? null : state.optJSONObject("settings");
            if (settings == null) return t;
            t.color1 = parseHex(settings.optString("gradientColor1"), t.color1);
            t.colorMid = parseHex(settings.optString("gradientColorMid"), t.colorMid);
            t.color2 = parseHex(settings.optString("gradientColor2"), t.color2);
            double size = settings.optDouble("uiSize", 100.0);
            if (Double.isFinite(size)) {
                t.scale = (float) (Math.max(85.0, Math.min(125.0, size)) / 100.0);
            }
            String font = settings.optString("font", "geist");
            if ("geist".equals(font) || "roboto".equals(font)
                    || "martian-mono".equals(font) || "host-grotesk".equals(font)) {
                t.font = font;
            }
            return t;
        }

        private static int parseHex(String raw, int fallback) {
            String value = raw == null ? "" : raw.trim();
            if (!value.matches("#[0-9a-fA-F]{6}")) return fallback;
            try {
                return Color.parseColor(value);
            } catch (Exception ignored) {
                return fallback;
            }
        }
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
            boolean tall = isTall(kind);
            Theme theme = Theme.from(root);
            int layout = layoutFor(compact, tall, theme.font);
            RemoteViews views = new RemoteViews(context.getPackageName(), layout);
            Card card = buildCard(context, kind, root);

            int[] widgetSize = widgetSizePx(context, manager, widgetId, kind, compact);
            int[] cardSize = fitBitmapSize(widgetSize[0], widgetSize[1], 256);
            float cardRadius = Math.min(cardSize[0], cardSize[1]) * (compact ? 0.25f : 0.15f);
            views.setImageViewBitmap(R.id.widget_card_bg, makeCardBitmap(cardSize[0], cardSize[1], cardRadius, theme));

            if (!compact) {
                views.setTextViewText(R.id.widget_badge, card.badge);
                views.setTextViewText(R.id.widget_title, card.title);
                views.setTextViewText(R.id.widget_subtitle, card.subtitle);
                views.setTextColor(R.id.widget_title, 0xFFF5F3FF);
                views.setTextColor(R.id.widget_subtitle, blend(0xFFB9B2D6, theme.color2, 0.18f));
                views.setTextColor(R.id.widget_badge, blend(theme.color1, 0xFFFFFFFF, 0.55f));
                if (tall) {
                    views.setTextColor(R.id.widget_wordmark, blend(0xFF8F87B3, theme.color2, 0.25f));
                }
                try {
                    int badgeBg = withAlpha(blend(theme.color1, theme.colorMid, 0.12f), 0x30);
                    views.setColorStateList(R.id.widget_badge, "setBackgroundTintList", ColorStateList.valueOf(badgeBg));
                } catch (Exception ignored) {
                    // Keep the default badge shape if the launcher rejects the tint.
                }
                float s = theme.scale;
                views.setTextViewTextSize(R.id.widget_badge, TypedValue.COMPLEX_UNIT_SP, (tall ? 9f : 8f) * s);
                views.setTextViewTextSize(R.id.widget_title, TypedValue.COMPLEX_UNIT_SP, (tall ? 15f : 13f) * s);
                views.setTextViewTextSize(R.id.widget_subtitle, TypedValue.COMPLEX_UNIT_SP, (tall ? 11f : 10f) * s);
                if (tall) {
                    views.setTextViewTextSize(R.id.widget_wordmark, TypedValue.COMPLEX_UNIT_SP, 9f * s);
                }
            }

            int iconRes = iconForKind(kind);
            Bitmap thumb = VeenaApi.fetchBitmap(card.thumbnail);
            int padX = compact ? dp(context, 8) : dp(context, tall ? 28 : 24);
            int padY = compact ? dp(context, 8) : dp(context, tall ? 140 : 86);
            int artW = Math.max(dp(context, 32), widgetSize[0] - padX);
            int artH = Math.max(dp(context, 32), widgetSize[1] - padY);
            int[] artSize = fitBitmapSize(artW, artH, 240);
            float artRadius = Math.min(artSize[0], artSize[1]) * (compact ? 0.2f : 0.13f);
            Bitmap art = makeArtBitmap(
                context,
                artSize[0],
                artSize[1],
                artRadius,
                theme,
                iconRes,
                thumb
            );
            views.setInt(R.id.widget_art, "setBackgroundColor", Color.TRANSPARENT);
            views.setViewPadding(R.id.widget_art, 0, 0, 0, 0);
            views.setImageViewBitmap(R.id.widget_art, art);
            views.setInt(R.id.widget_play, "setBackgroundColor", Color.TRANSPARENT);
            views.setViewPadding(R.id.widget_play, 0, 0, 0, 0);
            views.setImageViewBitmap(R.id.widget_play, makePlayBitmap(dp(context, compact ? 64 : 96), theme));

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

    private static int layoutFor(boolean compact, boolean tall, String font) {
        if (compact) return R.layout.widget_compact;
        if (tall) {
            switch (font) {
                case "roboto": return R.layout.widget_tall_roboto;
                case "martian-mono": return R.layout.widget_tall_mono;
                case "host-grotesk": return R.layout.widget_tall_grotesk;
                default: return R.layout.widget_tall;
            }
        }
        switch (font) {
            case "roboto": return R.layout.widget_square_roboto;
            case "martian-mono": return R.layout.widget_square_mono;
            case "host-grotesk": return R.layout.widget_square_grotesk;
            default: return R.layout.widget_square;
        }
    }

    private static int[] widgetSizePx(Context context, AppWidgetManager manager, int widgetId, String kind, boolean compact) {
        int widthDp = compact ? 80 : 160;
        int heightDp = compact ? 80 : (isTall(kind) ? 320 : 160);
        try {
            if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                Bundle options = manager.getAppWidgetOptions(widgetId);
                int minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
                int minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0);
                if (minW > 0) widthDp = minW;
                if (minH > 0) heightDp = minH;
            }
        } catch (Exception ignored) {
            // Use the default size.
        }
        int w = Math.max(dp(context, 48), Math.min(dp(context, 360), dp(context, widthDp)));
        int h = Math.max(dp(context, 48), Math.min(dp(context, 720), dp(context, heightDp)));
        return new int[] { w, h };
    }

    private static int[] fitBitmapSize(int width, int height, int maxSide) {
        int max = Math.max(width, height);
        if (max <= maxSide) return new int[] { Math.max(1, width), Math.max(1, height) };
        float scale = (float) maxSide / max;
        return new int[] { Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)) };
    }

    private static int withAlpha(int color, int alpha) {
        return (color & 0x00FFFFFF) | ((alpha & 0xFF) << 24);
    }

    private static int blend(int a, int b, float amount) {
        float t = Math.max(0f, Math.min(1f, amount));
        int alpha = Math.round(Color.alpha(a) + (Color.alpha(b) - Color.alpha(a)) * t);
        int red = Math.round(Color.red(a) + (Color.red(b) - Color.red(a)) * t);
        int green = Math.round(Color.green(a) + (Color.green(b) - Color.green(a)) * t);
        int blue = Math.round(Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t);
        return Color.argb(alpha, red, green, blue);
    }

    private static Bitmap makeCardBitmap(int width, int height, float radius, Theme t) {
        Bitmap bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        int top = blend(0xFF2A1D4A, t.color1, 0.16f);
        int mid = blend(0xFF17102E, t.colorMid, 0.12f);
        int bottom = blend(0xFF0D0A1A, t.color2, 0.12f);
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setShader(new LinearGradient(0, 0, width * 0.45f, height, new int[] { top, mid, bottom }, new float[] { 0f, 0.48f, 1f }, Shader.TileMode.CLAMP));
        float inset = Math.max(1f, Math.min(width, height) * 0.006f);
        RectF rect = new RectF(inset, inset, width - inset, height - inset);
        canvas.drawRoundRect(rect, radius, radius, fill);
        Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setStrokeWidth(Math.max(1f, inset));
        stroke.setColor(withAlpha(blend(0xFFFFFFFF, t.color1, 0.35f), 0x42));
        canvas.drawRoundRect(rect, radius, radius, stroke);
        return bmp;
    }

    private static Bitmap makeArtBitmap(
        Context context,
        int width,
        int height,
        float radius,
        Theme t,
        int iconRes,
        Bitmap thumbnail
    ) {
        Bitmap bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        Path clip = new Path();
        clip.addRoundRect(new RectF(0f, 0f, width, height), radius, radius, Path.Direction.CW);
        canvas.save();
        canvas.clipPath(clip);
        Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        bg.setShader(new LinearGradient(
            0,
            0,
            width,
            height,
            new int[] { t.color1, t.colorMid, t.color2 },
            new float[] { 0f, 0.48f, 1f },
            Shader.TileMode.CLAMP
        ));
        canvas.drawRect(0f, 0f, width, height, bg);
        if (thumbnail != null && thumbnail.getWidth() > 0 && thumbnail.getHeight() > 0) {
            float scale = Math.max((float) width / thumbnail.getWidth(), (float) height / thumbnail.getHeight());
            float dw = thumbnail.getWidth() * scale;
            float dh = thumbnail.getHeight() * scale;
            float dx = (width - dw) / 2f;
            float dy = (height - dh) / 2f;
            canvas.drawBitmap(
                thumbnail,
                null,
                new RectF(dx, dy, dx + dw, dy + dh),
                new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG)
            );
        } else {
            try {
                Drawable icon = context.getDrawable(iconRes);
                if (icon != null) {
                    int size = Math.round(Math.min(width, height) * 0.36f);
                    int left = (width - size) / 2;
                    int top = (height - size) / 2;
                    icon.setBounds(left, top, left + size, top + size);
                    icon.setAlpha(235);
                    icon.draw(canvas);
                }
            } catch (Exception ignored) {
                // The icon is optional.
            }
        }
        Paint gloss = new Paint(Paint.ANTI_ALIAS_FLAG);
        gloss.setShader(new LinearGradient(
            0,
            0,
            width,
            height,
            new int[] { 0x30FFFFFF, 0x00FFFFFF, 0x28000000 },
            new float[] { 0f, 0.46f, 1f },
            Shader.TileMode.CLAMP
        ));
        canvas.drawRect(0f, 0f, width, height, gloss);
        canvas.restore();
        return bmp;
    }

    private static Bitmap makePlayBitmap(int size, Theme t) {
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        float inset = size * 0.035f;
        RectF circle = new RectF(inset, inset, size - inset, size - inset);
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setShader(new LinearGradient(
            0,
            size,
            size,
            0,
            new int[] { blend(t.color1, 0xFFFFFFFF, 0.22f), t.colorMid, t.color2 },
            new float[] { 0f, 0.48f, 1f },
            Shader.TileMode.CLAMP
        ));
        canvas.drawOval(circle, fill);
        Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setStrokeWidth(Math.max(1f, size * 0.035f));
        stroke.setColor(0x66FFFFFF);
        canvas.drawOval(circle, stroke);
        Paint triangle = new Paint(Paint.ANTI_ALIAS_FLAG);
        triangle.setColor(0xFFFFFFFF);
        Path path = new Path();
        path.moveTo(size * 0.38f, size * 0.29f);
        path.lineTo(size * 0.38f, size * 0.71f);
        path.lineTo(size * 0.72f, size * 0.50f);
        path.close();
        canvas.drawPath(path, triangle);
        return bmp;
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
