use serde::{Deserialize, Serialize};

pub const STATE_VERSION: u32 = 1;

fn default_volume() -> f64 {
    0.8
}

fn default_priority_factor() -> f64 {
    1.0
}

fn default_gradient_color_1() -> String {
    "#ff9a3d".to_string()
}

fn default_gradient_color_mid() -> String {
    "#ff3d8b".to_string()
}

fn default_gradient_color_2() -> String {
    "#7b5cff".to_string()
}

fn default_ui_size() -> f64 {
    100.0
}

fn default_font() -> String {
    "geist".to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub volume: f64,
    pub last_item_id: Option<String>,
    pub last_playlist_id: Option<String>,
    pub last_target_playlist_id: Option<String>,
    /// Show the floating "Add to Veena" button on YouTube, SoundCloud and Spotify pages.
    pub show_page_button: bool,
    /// Width of the playlist sidebar in the player page, in pixels.
    pub sidebar_width: f64,
    /// Width of the playback/queue panel in the player page, in pixels.
    pub queue_width: f64,
    /// True when the search/radio/playlists sidebar is hidden in the player page.
    pub sidebar_hidden: bool,
    /// True when the playback/queue sidebar is hidden in the player page.
    pub queue_hidden: bool,
    /// Automatically append recommendations after a playlist ends.
    pub recommend_autoplay: bool,
    /// Mixed top-level sidebar order. Tokens are "playlist:<id>" or "group:<id>".
    pub sidebar_order: Vec<String>,
    /// First color of the app gradient, as #rrggbb.
    pub gradient_color_1: String,
    /// Middle color of the app gradient, as #rrggbb.
    pub gradient_color_mid: String,
    /// Last color of the app gradient, as #rrggbb.
    pub gradient_color_2: String,
    /// Interface scale in percent (85-125).
    pub ui_size: f64,
    /// Interface font: geist, martian-mono, roboto or host-grotesk.
    pub font: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            volume: default_volume(),
            last_item_id: None,
            last_playlist_id: None,
            last_target_playlist_id: None,
            show_page_button: true,
            sidebar_width: 236.0,
            queue_width: 304.0,
            sidebar_hidden: false,
            queue_hidden: false,
            recommend_autoplay: true,
            sidebar_order: Vec::new(),
            gradient_color_1: default_gradient_color_1(),
            gradient_color_mid: default_gradient_color_mid(),
            gradient_color_2: default_gradient_color_2(),
            ui_size: default_ui_size(),
            font: default_font(),
        }
    }
}

/// A playlist or track the user asked to play right after the current track.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct QueuePending {
    pub playlist_id: String,
    /// Track to start from; `None` means the first track of the playlist.
    pub start_item_id: Option<String>,
}

/// One track appended with "Add to queue". It can come from any playlist.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct QueueEntry {
    pub playlist_id: String,
    pub item_id: String,
    /// Full track data for independent search playback (not tied to any playlist).
    pub item: Option<Item>,
    /// True when this entry was appended by playlist or radio recommendations.
    pub recommended: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct QueueState {
    pub playlist_id: Option<String>,
    pub item_ids: Vec<String>,
    pub current: Option<usize>,
    pub is_playing: bool,
    pub repeat: String,
    pub shuffle: bool,
    /// Queued with "Play next": consumed when the current track advances.
    pub next_up: Option<QueuePending>,
    /// Tracks appended with "Add to queue" from any playlist.
    pub extra: Vec<QueueEntry>,
    /// Index into `extra` when the current track is an added-to-queue track.
    pub current_extra: Option<usize>,
    /// True while "My radio" plays an endless recommendation mix.
    pub radio: bool,
}

impl Default for QueueState {
    fn default() -> Self {
        Self {
            playlist_id: None,
            item_ids: Vec::new(),
            current: None,
            is_playing: false,
            repeat: "off".to_string(),
            shuffle: false,
            next_up: None,
            extra: Vec::new(),
            current_extra: None,
            radio: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub description: String,
    pub thumbnail: Option<String>,
    pub source: Option<String>,
    pub source_url: Option<String>,
    /// Optional group this playlist is filed under.
    pub group_id: Option<String>,
    /// Weight used when shuffling a playlist group (1.0 = normal).
    #[serde(default = "default_priority_factor")]
    pub priority_factor: f64,
    /// Leave this playlist out of "My radio".
    pub exclude_from_radio: bool,
    pub created_at: u64,
    pub updated_at: u64,
    pub items: Vec<Item>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PlaylistGroup {
    pub id: String,
    pub name: String,
    /// Optional parent group id. Groups can be nested inside other groups.
    pub parent_id: Option<String>,
    /// Leave the playlists in this group out of "My radio".
    pub exclude_from_radio: bool,
    pub created_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    /// "youtube" | "soundcloud" | "spotify" | "direct"
    pub source: String,
    pub source_id: String,
    /// Canonical page URL (video watch page, SoundCloud permalink, Spotify page, or direct URL).
    pub url: String,
    /// Directly playable media URL for the "direct" source.
    pub play_url: Option<String>,
    /// "track" | "video" | "audio"
    pub kind: String,
    pub added_at: u64,
    /// True when a legal offline copy is cached in the browser for a direct link.
    pub offline: bool,
    /// Weight used when shuffling (1.0 = normal, higher = more likely).
    #[serde(default = "default_priority_factor")]
    pub priority_factor: f64,
    /// Leave this track out of "My radio".
    pub exclude_from_radio: bool,
}

/// One tracked play session, used for Veena Recap statistics.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PlayRecord {
    pub id: String,
    pub item_id: String,
    pub playlist_id: Option<String>,
    pub playlist_name: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub thumbnail: Option<String>,
    /// "youtube" | "soundcloud" | "spotify" | "direct"
    pub source: String,
    pub source_id: String,
    pub url: String,
    /// "track" | "video" | "audio"
    pub kind: String,
    pub duration: Option<f64>,
    /// Start time in milliseconds since the Unix epoch.
    pub played_at: u64,
    /// Seconds actually listened (highest playback position reached, capped by duration).
    pub listened_seconds: f64,
    pub completed: bool,
    /// Local hour of day (0-23) when playback started.
    pub hour: u8,
    /// Local day of week (0 = Sunday) when playback started.
    pub weekday: u8,
    /// Local date (YYYY-MM-DD) when playback started.
    pub local_date: String,
}

/// Tolerant input shape used when adding items from JS or from importers.
#[derive(Serialize, Deserialize, Default, Debug, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct ItemInput {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    pub source: Option<String>,
    pub source_id: Option<String>,
    pub url: Option<String>,
    pub play_url: Option<String>,
    pub kind: Option<String>,
    pub priority_factor: Option<f64>,
    pub exclude_from_radio: Option<bool>,
}

impl ItemInput {
    pub fn from_track(t: &crate::parse::ParsedTrack) -> Self {
        Self {
            title: Some(t.title.clone()),
            artist: Some(t.artist.clone()),
            album: t.album.clone(),
            duration: t.duration,
            thumbnail: t.thumbnail.clone(),
            source: Some(t.source.clone()),
            source_id: Some(t.source_id.clone()),
            url: Some(t.url.clone()),
            play_url: t.play_url.clone(),
            kind: Some(t.kind.clone()),
            priority_factor: None,
            exclude_from_radio: None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    pub version: u32,
    pub playlists: Vec<Playlist>,
    pub playlist_groups: Vec<PlaylistGroup>,
    pub active_playlist_id: Option<String>,
    pub settings: Settings,
    pub queue: QueueState,
    pub next_id: u64,
    /// Listening history for Veena Recap (oldest first, capped in size).
    pub history: Vec<PlayRecord>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            playlists: Vec::new(),
            playlist_groups: Vec::new(),
            active_playlist_id: None,
            settings: Settings::default(),
            queue: QueueState::default(),
            next_id: 0,
            history: Vec::new(),
        }
    }
}

impl State {
    pub fn playlist(&self, id: &str) -> Option<&Playlist> {
        self.playlists.iter().find(|p| p.id == id)
    }

    pub fn playlist_mut(&mut self, id: &str) -> Option<&mut Playlist> {
        self.playlists.iter_mut().find(|p| p.id == id)
    }
}
