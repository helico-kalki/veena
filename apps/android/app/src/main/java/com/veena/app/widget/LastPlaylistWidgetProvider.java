package com.veena.app.widget;

public class LastPlaylistWidgetProvider extends VeenaWidgetProvider {
    @Override
    protected String kind() {
        return WidgetUpdater.KIND_LAST_PLAYLIST;
    }
}
