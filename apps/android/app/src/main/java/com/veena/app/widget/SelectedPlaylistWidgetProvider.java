package com.veena.app.widget;

public class SelectedPlaylistWidgetProvider extends VeenaWidgetProvider {
    @Override
    protected String kind() {
        return WidgetUpdater.KIND_SELECTED_PLAYLIST;
    }
}
