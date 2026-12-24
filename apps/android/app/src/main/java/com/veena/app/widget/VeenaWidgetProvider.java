package com.veena.app.widget;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/** Base provider shared by the six Veena home-screen widgets. */
public abstract class VeenaWidgetProvider extends AppWidgetProvider {
    public static final String ACTION_WIDGET_PLAY = "com.veena.app.action.WIDGET_PLAY";
    public static final String EXTRA_KIND = "kind";

    protected abstract String kind();

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        final PendingResult pending = goAsync();
        WidgetUpdater.updateWidgetsAsync(context, manager, appWidgetIds, kind(), pending::finish);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int appWidgetId, Bundle newOptions) {
        final PendingResult pending = goAsync();
        WidgetUpdater.updateWidgetsAsync(context, manager, new int[] { appWidgetId }, kind(), pending::finish);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent != null && ACTION_WIDGET_PLAY.equals(intent.getAction())) {
            final PendingResult pending = goAsync();
            int widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
            WidgetUpdater.playAndUpdateAsync(context, kind(), widgetId, pending::finish);
            return;
        }
        super.onReceive(context, intent);
    }
}
