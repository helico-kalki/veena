//! Playlist and playback-queue engine. All mutations happen here (in Rust).

use crate::model::*;
use crate::parse::{self, clean_text, ParsedPlaylist, ParsedTrack};
use crate::rng::{weighted_shuffle, Rng};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub struct Engine {
    pub state: State,
    pub rng: Rng,
}

fn clean_opt(v: Option<&str>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn now_u64(v: Option<&Value>) -> u64 {
    v.and_then(Value::as_u64).unwrap_or(0)
}

fn timestamp(data: &Value) -> u64 {
    now_u64(data.get("now"))
}

fn id_suffix(id: &str) -> u64 {
    id.rsplit('_')
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0)
}

fn str_field<'a>(data: &'a Value, key: &str) -> Option<&'a str> {
    data.get(key).and_then(Value::as_str)
}

fn json_state(state: &State) -> Value {
    json!({ "state": state })
}

fn normalize_hex_color(value: &str) -> Option<String> {
    let t = value.trim();
    if t.len() == 7 && t.starts_with('#') && t[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        Some(t.to_ascii_lowercase())
    } else {
        None
    }
}

/// Priority factors are stored between 0.1 and 10.0 (1.0 = normal).
fn normalized_priority(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        1.0
    } else {
        ((value.clamp(0.1, 10.0)) * 100.0).round() / 100.0
    }
}

/// Playlist and track pictures must be http(s) links or small embedded images.
fn valid_image_url(value: &str) -> bool {
    let t = value.trim();
    if t.starts_with("http://") || t.starts_with("https://") {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("data:image/") {
        if t.len() > 3_000_000 {
            return false;
        }
        return rest.starts_with("png;base64,")
            || rest.starts_with("jpeg;base64,")
            || rest.starts_with("jpg;base64,")
            || rest.starts_with("webp;base64,")
            || rest.starts_with("gif;base64,");
    }
    false
}

fn norm_key(source: &str, source_id: &str, url: &str, title: &str, artist: &str) -> String {
    let source_l = source.trim().to_lowercase();
    let sid = source_id.trim().to_lowercase();
    if !sid.is_empty() {
        return format!("{}|{}", source_l, sid);
    }
    let u = url.trim().to_lowercase();
    if !u.is_empty() {
        return format!("url|{}", u);
    }
    format!(
        "ta|{}|{}",
        title.trim().to_lowercase(),
        artist.trim().to_lowercase()
    )
}

fn item_key(item: &Item) -> String {
    norm_key(&item.source, &item.source_id, &item.url, &item.title, &item.artist)
}

fn record_key(rec: &PlayRecord) -> String {
    norm_key(&rec.source, &rec.source_id, &rec.url, &rec.title, &rec.artist)
}

fn title_tokens(title: &str, album: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "the", "and", "feat", "from", "with", "remaster", "remastered", "version", "official", "video", "audio",
        "lyric", "lyrics", "live", "mix", "original", "edit", "extended", "radio", "song", "songs", "music",
        "track", "album", "single",
    ];
    let mut out: Vec<String> = Vec::new();
    for part in format!("{} {}", title, album).split(|c: char| !c.is_alphanumeric()) {
        let token = part.trim().to_lowercase();
        if token.len() < 3 || STOP.contains(&token.as_str()) {
            continue;
        }
        if !out.contains(&token) {
            out.push(token);
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn score_candidate(
    title: &str,
    artist: &str,
    album: &str,
    source: &str,
    key: &str,
    priority: f64,
    play_counts: &HashMap<String, u64>,
    seed_artists: &HashMap<String, f64>,
    seed_tokens: &HashSet<String>,
    seed_sources: &HashSet<String>,
    radio: bool,
) -> f64 {
    let mut score = if radio { 1.0 } else { 0.35 };
    let artist_l = artist.trim().to_lowercase();
    if !artist_l.is_empty() {
        if let Some(w) = seed_artists.get(&artist_l) {
            score += 2.5 * w.min(4.0);
        }
    }
    let shared = title_tokens(title, album)
        .iter()
        .filter(|t| seed_tokens.contains(t.as_str()))
        .count();
    score += shared as f64 * 0.9;
    if seed_sources.contains(&source.trim().to_lowercase()) {
        score += 0.4;
    }
    let plays = play_counts.get(key).copied().unwrap_or(0);
    if plays > 0 {
        score += (1.0 + plays as f64).ln() * if radio { 2.5 } else { 1.2 };
    }
    score += (priority - 1.0) * 0.3;
    score
}

impl Engine {
    pub fn new(state: State, seed: u64) -> Self {
        let mut engine = Self {
            state,
            rng: Rng::new(seed),
        };
        engine.normalize();
        engine
    }

    fn normalize(&mut self) {
        self.state.version = STATE_VERSION;
        // Drop invalid groups, repair names and keep group names unique.
        let mut seen_groups: HashSet<String> = HashSet::new();
        let mut valid_names: Vec<String> = Vec::new();
        let mut cleaned_groups: Vec<PlaylistGroup> = Vec::new();
        for mut group in std::mem::take(&mut self.state.playlist_groups) {
            let id = group.id.trim().to_string();
            if id.is_empty() || !seen_groups.insert(id.clone()) {
                continue;
            }
            let base = clean_text(&group.name);
            let base = if base.is_empty() { "New Group".to_string() } else { base };
            let mut name = base.clone();
            let mut n = 2u32;
            while valid_names.iter().any(|x| x.eq_ignore_ascii_case(&name)) {
                name = format!("{} ({})", base, n);
                n += 1;
            }
            valid_names.push(name.clone());
            group.id = id;
            group.name = name;
            cleaned_groups.push(group);
        }
        self.state.playlist_groups = cleaned_groups;
        let valid_groups: HashSet<String> = self.state.playlist_groups.iter().map(|g| g.id.clone()).collect();
        for group in &mut self.state.playlist_groups {
            if let Some(parent) = &group.parent_id {
                if parent == &group.id || !valid_groups.contains(parent) {
                    group.parent_id = None;
                }
            }
        }
        // Break any parent cycles left by edited or imported data.
        loop {
            let mut changed = false;
            let group_ids_snapshot: Vec<String> = self
                .state
                .playlist_groups
                .iter()
                .map(|g| g.id.clone())
                .collect();
            for gid in group_ids_snapshot {
                let mut seen: HashSet<String> = HashSet::new();
                let mut cur = gid;
                while let Some(next) = self
                    .state
                    .playlist_groups
                    .iter()
                    .find(|g| g.id == cur)
                    .and_then(|g| g.parent_id.clone())
                {
                    if !seen.insert(cur.clone()) {
                        if let Some(g) = self.state.playlist_groups.iter_mut().find(|g| g.id == cur) {
                            g.parent_id = None;
                            changed = true;
                        }
                        break;
                    }
                    cur = next;
                }
            }
            if !changed {
                break;
            }
        }
        for pl in &mut self.state.playlists {
            if pl.group_id.as_deref().map(|g| !valid_groups.contains(g)).unwrap_or(false) {
                pl.group_id = None;
            }
            pl.priority_factor = normalized_priority(pl.priority_factor);
        }
        for pl in &mut self.state.playlists {
            if let Some(t) = &pl.thumbnail {
                if !valid_image_url(t) {
                    pl.thumbnail = None;
                }
            }
            for it in &mut pl.items {
                if let Some(t) = &it.thumbnail {
                    if !valid_image_url(t) {
                        it.thumbnail = None;
                    }
                }
                it.priority_factor = normalized_priority(it.priority_factor);
            }
        }
        if !self.state.settings.volume.is_finite() {
            self.state.settings.volume = 0.8;
        }
        if normalize_hex_color(&self.state.settings.gradient_color_1).is_none() {
            self.state.settings.gradient_color_1 = "#ff9a3d".to_string();
        }
        if normalize_hex_color(&self.state.settings.gradient_color_mid).is_none() {
            self.state.settings.gradient_color_mid = "#ff3d8b".to_string();
        }
        if normalize_hex_color(&self.state.settings.gradient_color_2).is_none() {
            self.state.settings.gradient_color_2 = "#7b5cff".to_string();
        }
        if !self.state.settings.ui_size.is_finite() {
            self.state.settings.ui_size = 100.0;
        }
        self.state.settings.ui_size = (self.state.settings.ui_size.clamp(85.0, 125.0) / 5.0).round() * 5.0;
        if !matches!(
            self.state.settings.font.as_str(),
            "geist" | "martian-mono" | "roboto" | "host-grotesk"
        ) {
            self.state.settings.font = "geist".to_string();
        }
        self.state.settings.volume = self.state.settings.volume.clamp(0.0, 1.0);
        if !matches!(self.state.queue.repeat.as_str(), "off" | "all" | "one") {
            self.state.queue.repeat = "off".to_string();
        }
        if !self.state.settings.sidebar_width.is_finite() {
            self.state.settings.sidebar_width = 236.0;
        }
        self.state.settings.sidebar_width = self.state.settings.sidebar_width.clamp(180.0, 460.0).round();
        if !self.state.settings.queue_width.is_finite() {
            self.state.settings.queue_width = 304.0;
        }
        self.state.settings.queue_width = self.state.settings.queue_width.clamp(200.0, 520.0).round();

        // Ensure generated ids never collide with loaded ids.
        let mut max_seen = 0u64;
        for pl in &self.state.playlists {
            max_seen = max_seen.max(id_suffix(&pl.id));
            for it in &pl.items {
                max_seen = max_seen.max(id_suffix(&it.id));
            }
        }
        for rec in &self.state.history {
            max_seen = max_seen.max(id_suffix(&rec.id));
        }
        for group in &self.state.playlist_groups {
            max_seen = max_seen.max(id_suffix(&group.id));
        }
        if self.state.next_id <= max_seen {
            self.state.next_id = max_seen;
        }

        // Keep history sane even if storage was edited or came from an older build.
        for rec in &mut self.state.history {
            if !rec.listened_seconds.is_finite() || rec.listened_seconds < 0.0 {
                rec.listened_seconds = 0.0;
            }
            rec.hour %= 24;
            rec.weekday %= 7;
            if rec.id.trim().is_empty() {
                self.state.next_id += 1;
                rec.id = format!("hr_{}", self.state.next_id);
            }
        }
        let max_history = 5000usize;
        if self.state.history.len() > max_history {
            let excess = self.state.history.len() - max_history;
            self.state.history.drain(0..excess);
        }

        let valid_ids: HashSet<String> = self.state.playlists.iter().map(|p| p.id.clone()).collect();
        if let Some(active) = &self.state.active_playlist_id {
            if !valid_ids.contains(active) {
                self.state.active_playlist_id = None;
            }
        }
        if let Some(last) = &self.state.settings.last_playlist_id {
            if !valid_ids.contains(last) {
                self.state.settings.last_playlist_id = None;
            }
        }
        if let Some(last) = &self.state.settings.last_target_playlist_id {
            if !valid_ids.contains(last) {
                self.state.settings.last_target_playlist_id = None;
            }
        }
        if self.state.active_playlist_id.is_none() {
            self.state.active_playlist_id = self
                .state
                .settings
                .last_playlist_id
                .clone()
                .or_else(|| self.state.playlists.first().map(|p| p.id.clone()));
        }
        self.normalize_sidebar_order();
        self.sync_queue();
    }

    /// Keep the mixed top-level sidebar order valid. New groups and ungrouped
    /// playlists are added at the end in their existing order.
    fn normalize_sidebar_order(&mut self) {
        let group_ids: HashSet<String> = self
            .state
            .playlist_groups
            .iter()
            .map(|g| g.id.clone())
            .collect();
        let grouped: HashSet<String> = self
            .state
            .playlists
            .iter()
            .filter(|p| p.group_id.as_ref().map(|g| group_ids.contains(g)).unwrap_or(false))
            .map(|p| p.id.clone())
            .collect();
        // Only top-level groups appear in the shared sidebar order. Nested
        // groups are rendered inside their parent group instead.
        let top_level_groups: HashSet<String> = self
            .state
            .playlist_groups
            .iter()
            .filter(|g| {
                g.parent_id
                    .as_ref()
                    .map(|p| p == &g.id || !group_ids.contains(p))
                    .unwrap_or(true)
            })
            .map(|g| g.id.clone())
            .collect();
        let mut default_order: Vec<String> = Vec::new();
        let mut seen_default: HashSet<String> = HashSet::new();
        for pl in &self.state.playlists {
            if !grouped.contains(&pl.id) {
                let token = format!("playlist:{}", pl.id);
                if seen_default.insert(token.clone()) {
                    default_order.push(token);
                }
            }
        }
        for group in &self.state.playlist_groups {
            if top_level_groups.contains(&group.id) {
                let token = format!("group:{}", group.id);
                if seen_default.insert(token.clone()) {
                    default_order.push(token);
                }
            }
        }
        let valid_tokens: HashSet<String> = top_level_groups
            .iter()
            .map(|g| format!("group:{}", g))
            .chain(
                self.state
                    .playlists
                    .iter()
                    .filter(|p| !grouped.contains(&p.id))
                    .map(|p| format!("playlist:{}", p.id)),
            )
            .collect();
        let mut order: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for raw in &self.state.settings.sidebar_order {
            let token = raw.trim().to_string();
            if valid_tokens.contains(&token) && seen.insert(token.clone()) {
                order.push(token);
            }
        }
        for token in default_order {
            if seen.insert(token.clone()) {
                order.push(token);
            }
        }
        self.state.settings.sidebar_order = order;
    }

    /// All group ids inside a group, including the group itself.
    fn group_subtree_ids(&self, root: &str) -> HashSet<String> {
        let mut out: HashSet<String> = HashSet::new();
        if !self.group_exists(root) {
            return out;
        }
        out.insert(root.to_string());
        loop {
            let mut added = false;
            for group in &self.state.playlist_groups {
                if out.contains(&group.id) {
                    continue;
                }
                if let Some(parent) = &group.parent_id {
                    if out.contains(parent) {
                        out.insert(group.id.clone());
                        added = true;
                    }
                }
            }
            if !added {
                break;
            }
        }
        out
    }

    /// Group ids excluded from "My radio", including subgroups of excluded groups.
    fn radio_excluded_group_ids(&self) -> HashSet<String> {
        let mut out: HashSet<String> = self
            .state
            .playlist_groups
            .iter()
            .filter(|g| g.exclude_from_radio)
            .map(|g| g.id.clone())
            .collect();
        loop {
            let mut added = false;
            for group in &self.state.playlist_groups {
                if out.contains(&group.id) {
                    continue;
                }
                if let Some(parent) = &group.parent_id {
                    if out.contains(parent) {
                        out.insert(group.id.clone());
                        added = true;
                    }
                }
            }
            if !added {
                break;
            }
        }
        out
    }

    /// Keys excluded from "My radio" by track, playlist or group flags.
    fn radio_excluded_keys(&self) -> HashSet<String> {
        let excluded_groups = self.radio_excluded_group_ids();
        let mut out = HashSet::new();
        for pl in &self.state.playlists {
            let group_excluded = pl
                .group_id
                .as_ref()
                .map(|g| excluded_groups.contains(g))
                .unwrap_or(false);
            let whole_playlist = pl.exclude_from_radio || group_excluded;
            for it in &pl.items {
                if whole_playlist || it.exclude_from_radio {
                    out.insert(item_key(it));
                }
            }
        }
        out
    }

    fn new_id(&mut self, prefix: &str) -> String {
        self.state.next_id += 1;
        format!("{}_{}", prefix, self.state.next_id)
    }

    pub fn snapshot(&self) -> Value {
        json_state(&self.state)
    }

    /// Keep added-to-queue tracks valid. Standalone search tracks stay valid without a playlist.
    fn sync_queue_extra(&mut self) {
        let valid_extra: HashSet<(String, String)> = self
            .state
            .playlists
            .iter()
            .flat_map(|p| {
                p.items
                    .iter()
                    .map(move |i| (p.id.clone(), i.id.clone()))
            })
            .collect();
        let current_extra_entry = self
            .state
            .queue
            .current_extra
            .and_then(|i| self.state.queue.extra.get(i).cloned());
        let old_extra_index = self.state.queue.current_extra;
        self.state.queue.extra.retain(|e| {
            e.item.is_some()
                || valid_extra.contains(&(e.playlist_id.clone(), e.item_id.clone()))
        });
        if let Some(entry) = current_extra_entry {
            if let Some(pos) = self.state.queue.extra.iter().position(|e| e == &entry) {
                self.state.queue.current_extra = Some(pos);
            } else if self.state.queue.extra.is_empty() {
                self.state.queue.current_extra = None;
            } else {
                let old = old_extra_index.unwrap_or(0);
                self.state.queue.current_extra = Some(old.min(self.state.queue.extra.len() - 1));
            }
        }
    }

    /// Keep the queue consistent with the playlist it was built from.
    pub fn sync_queue(&mut self) {
        let Some(playlist_id) = self.state.queue.playlist_id.clone() else {
            self.state.queue.item_ids.clear();
            self.state.queue.current = None;
            self.sync_queue_extra();
            if self.state.queue.extra.is_empty() {
                self.state.queue.current_extra = None;
                self.state.queue.is_playing = false;
                self.state.queue.next_up = None;
                self.state.queue.radio = false;
            } else if self.state.queue.current_extra.is_none() {
                self.state.queue.current_extra = Some(0);
            }
            return;
        };
        let Some(pl) = self.state.playlist(&playlist_id) else {
            let repeat = self.state.queue.repeat.clone();
            let shuffle_pref = self.state.queue.shuffle;
            self.state.queue = QueueState {
                repeat,
                shuffle: shuffle_pref,
                ..QueueState::default()
            };
            return;
        };

        let prev_current_id: Option<String> = self
            .state
            .queue
            .current
            .and_then(|i| self.state.queue.item_ids.get(i).cloned());
        let playlist_ids: Vec<String> = pl.items.iter().map(|i| i.id.clone()).collect();

        if !self.state.queue.shuffle {
            let cur_idx = prev_current_id
                .as_ref()
                .and_then(|cid| playlist_ids.iter().position(|id| id == cid));
            let old_current = self.state.queue.current;
            self.state.queue.item_ids = playlist_ids;
            let len = self.state.queue.item_ids.len();
            self.state.queue.current = match cur_idx {
                Some(i) => Some(i),
                None => {
                    if len == 0 {
                        None
                    } else {
                        old_current.map(|c| c.min(len - 1)).or(Some(0))
                    }
                }
            };
        } else {
            let playlist_set: HashSet<&str> = playlist_ids.iter().map(|s| s.as_str()).collect();
            let was_empty = self.state.queue.item_ids.is_empty();
            let mut new_ids: Vec<String> = self
                .state
                .queue
                .item_ids
                .iter()
                .filter(|id| playlist_set.contains(id.as_str()))
                .cloned()
                .collect();
            let in_queue: HashSet<String> = new_ids.iter().cloned().collect();
            for id in &playlist_ids {
                if !in_queue.contains(id) {
                    new_ids.push(id.clone());
                }
            }
            if was_empty {
                new_ids = playlist_ids;
            }
            let cur_idx = prev_current_id
                .as_ref()
                .and_then(|cid| new_ids.iter().position(|id| id == cid));
            let old_current = self.state.queue.current;
            let len = new_ids.len();
            self.state.queue.current = match cur_idx {
                Some(i) => Some(i),
                None => {
                    if len == 0 {
                        None
                    } else {
                        old_current.map(|c| c.min(len - 1)).or(Some(0))
                    }
                }
            };
            self.state.queue.item_ids = new_ids;
        }

        // Drop a queued "Play next" target if its playlist or track was removed.
        let pending_ok = match &self.state.queue.next_up {
            Some(p) => self.state.playlists.iter().any(|pl| {
                pl.id == p.playlist_id
                    && match &p.start_item_id {
                        Some(iid) => pl.items.iter().any(|i| &i.id == iid),
                        None => !pl.items.is_empty(),
                    }
            }),
            None => true,
        };
        if !pending_ok {
            self.state.queue.next_up = None;
        }

        self.sync_queue_extra();

        let base_empty = self.state.queue.item_ids.is_empty();
        let extra_empty = self.state.queue.extra.is_empty();
        if base_empty && extra_empty {
            self.state.queue.item_ids.clear();
            self.state.queue.current = None;
            self.state.queue.current_extra = None;
            self.state.queue.is_playing = false;
        } else if base_empty {
            self.state.queue.current = None;
            if self.state.queue.current_extra.is_none() {
                self.state.queue.current_extra = Some(0);
            }
        } else if self.state.queue.current.is_none() && self.state.queue.current_extra.is_none() {
            self.state.queue.current = Some(0);
        }
    }

    fn remember_current(&mut self) {
        if let Some(k) = self.state.queue.current_extra {
            if let Some(entry) = self.state.queue.extra.get(k).cloned() {
                self.state.settings.last_item_id = Some(entry.item_id);
                if !entry.playlist_id.is_empty() {
                    self.state.settings.last_playlist_id = Some(entry.playlist_id);
                }
                return;
            }
        }
        if let Some(pl_id) = self.state.queue.playlist_id.clone() {
            if let Some(cur) = self.state.queue.current {
                if let Some(item_id) = self.state.queue.item_ids.get(cur).cloned() {
                    self.state.settings.last_item_id = Some(item_id);
                    self.state.settings.last_playlist_id = Some(pl_id);
                }
            }
        }
    }

    fn unique_playlist_name(&self, desired: &str, ignore_id: Option<&str>) -> String {
        let base_raw = desired.trim();
        let base = if base_raw.is_empty() { "New Playlist" } else { base_raw };
        let exists = |name: &str| {
            self.state
                .playlists
                .iter()
                .any(|p| Some(p.id.as_str()) != ignore_id && p.name.eq_ignore_ascii_case(name))
        };
        if !exists(base) {
            return base.to_string();
        }
        let mut i = 2u32;
        loop {
            let candidate = format!("{} ({})", base, i);
            if !exists(&candidate) {
                return candidate;
            }
            i += 1;
            if i > 10_000 {
                return format!("{} {}", base, i);
            }
        }
    }

    fn unique_group_name(&self, desired: &str, ignore_id: Option<&str>) -> String {
        let base_raw = desired.trim();
        let base = if base_raw.is_empty() { "New Group" } else { base_raw };
        let exists = |name: &str| {
            self.state
                .playlist_groups
                .iter()
                .any(|g| Some(g.id.as_str()) != ignore_id && g.name.eq_ignore_ascii_case(name))
        };
        if !exists(base) {
            return base.to_string();
        }
        let mut i = 2u32;
        loop {
            let candidate = format!("{} ({})", base, i);
            if !exists(&candidate) {
                return candidate;
            }
            i += 1;
            if i > 10_000 {
                return format!("{} {}", base, i);
            }
        }
    }

    fn group_exists(&self, id: &str) -> bool {
        self.state.playlist_groups.iter().any(|g| g.id == id)
    }

    // -----------------------------------------------------------------------
    // Playlists
    // -----------------------------------------------------------------------

    pub fn create_playlist(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let desired = clean_text(str_field(data, "name").unwrap_or(""));
        let name = self.unique_playlist_name(&desired, None);
        let id = self.new_id("pl");
        let group_id = clean_opt(str_field(data, "groupId")).filter(|g| self.group_exists(g));
        let pl = Playlist {
            id: id.clone(),
            name,
            description: clean_text(str_field(data, "description").unwrap_or("")),
            thumbnail: clean_opt(str_field(data, "thumbnail")),
            source: clean_opt(str_field(data, "source")),
            source_url: clean_opt(str_field(data, "sourceUrl")),
            group_id,
            priority_factor: 1.0,
            exclude_from_radio: false,
            created_at: now,
            updated_at: now,
            items: Vec::new(),
        };
        if pl.group_id.is_none() {
            self.state.settings.sidebar_order.push(format!("playlist:{}", id));
        }
        self.state.playlists.push(pl);
        let activate = data.get("activate").and_then(Value::as_bool).unwrap_or(true);
        if activate {
            self.state.active_playlist_id = Some(id.clone());
            self.state.settings.last_playlist_id = Some(id.clone());
        }
        let mut out = json_state(&self.state);
        out["playlistId"] = json!(id);
        Ok(out)
    }

    // -----------------------------------------------------------------------
    // Playlist groups
    // -----------------------------------------------------------------------

    pub fn create_group(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let desired = clean_text(str_field(data, "name").unwrap_or(""));
        if desired.is_empty() {
            return Err("Group name is required".into());
        }
        let name = self.unique_group_name(&desired, None);
        let id = self.new_id("grp");
        let parent_id = clean_opt(str_field(data, "parentId"));
        if let Some(pid) = &parent_id {
            if !self.group_exists(pid) {
                return Err("Parent group not found".into());
            }
        }
        self.state.playlist_groups.push(PlaylistGroup {
            id: id.clone(),
            name: name.clone(),
            parent_id: parent_id.clone(),
            exclude_from_radio: false,
            created_at: now,
        });
        if parent_id.is_none() {
            self.state.settings.sidebar_order.push(format!("group:{}", id));
        }
        self.normalize_sidebar_order();
        let mut out = json_state(&self.state);
        out["groupId"] = json!(id);
        out["name"] = json!(name);
        Ok(out)
    }

    pub fn rename_group(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let desired = clean_text(str_field(data, "name").unwrap_or(""));
        if desired.is_empty() {
            return Err("Group name is required".into());
        }
        let name = self.unique_group_name(&desired, Some(&id));
        let Some(group) = self.state.playlist_groups.iter_mut().find(|g| g.id == id) else {
            return Err("Group not found".into());
        };
        group.name = name;
        Ok(json_state(&self.state))
    }

    pub fn delete_group(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let parent_of_deleted = self
            .state
            .playlist_groups
            .iter()
            .find(|g| g.id == id)
            .and_then(|g| g.parent_id.clone())
            .filter(|p| self.state.playlist_groups.iter().any(|g| &g.id == p && g.id != id));
        let before = self.state.playlist_groups.len();
        self.state.playlist_groups.retain(|g| g.id != id);
        if self.state.playlist_groups.len() == before {
            return Err("Group not found".into());
        }
        // Subgroups stay in the library and move up to the deleted group's parent.
        for group in &mut self.state.playlist_groups {
            if group.parent_id.as_deref() == Some(id.as_str()) {
                group.parent_id = parent_of_deleted.clone();
            }
        }
        for pl in &mut self.state.playlists {
            if pl.group_id.as_deref() == Some(id.as_str()) {
                pl.group_id = None;
            }
        }
        self.normalize_sidebar_order();
        Ok(json_state(&self.state))
    }

    /// Nest a group inside another group, or move it back to the top level.
    pub fn set_group_parent(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let parent_id = clean_opt(str_field(data, "parentId"));
        if !self.group_exists(&id) {
            return Err("Group not found".into());
        }
        if let Some(pid) = &parent_id {
            if !self.group_exists(pid) {
                return Err("Parent group not found".into());
            }
            if pid == &id {
                return Err("A group cannot be inside itself".into());
            }
            if self.group_subtree_ids(&id).contains(pid) {
                return Err("A group cannot be inside one of its own subgroups".into());
            }
        }
        if let Some(group) = self.state.playlist_groups.iter_mut().find(|g| g.id == id) {
            group.parent_id = parent_id;
        }
        self.normalize_sidebar_order();
        Ok(json_state(&self.state))
    }

    pub fn set_playlist_group(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let now = timestamp(data);
        let group_id = clean_opt(str_field(data, "groupId"));
        if let Some(gid) = &group_id {
            if !self.group_exists(gid) {
                return Err("Group not found".into());
            }
        }
        let Some(pl) = self.state.playlist_mut(&id) else {
            return Err("Playlist not found".into());
        };
        pl.group_id = group_id;
        pl.updated_at = now;
        self.normalize_sidebar_order();
        Ok(json_state(&self.state))
    }

    /// Replace the mixed top-level sidebar order. Tokens are "playlist:<id>"
    /// and "group:<id>". Invalid or duplicate tokens are ignored.
    pub fn set_sidebar_order(&mut self, data: &Value) -> Result<Value, String> {
        let Some(arr) = data.get("order").and_then(Value::as_array) else {
            return Err("Sidebar order is required".into());
        };
        self.state.settings.sidebar_order = arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.to_string()))
            .collect();
        self.normalize_sidebar_order();
        Ok(json_state(&self.state))
    }

    pub fn set_playlist_exclude_from_radio(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let excluded = data.get("excluded").and_then(Value::as_bool).unwrap_or(false);
        let now = timestamp(data);
        let Some(pl) = self.state.playlist_mut(&id) else {
            return Err("Playlist not found".into());
        };
        pl.exclude_from_radio = excluded;
        pl.updated_at = now;
        Ok(json_state(&self.state))
    }

    pub fn set_item_exclude_from_radio(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId").unwrap_or("");
        let item_id = str_field(data, "itemId").unwrap_or("");
        let excluded = data.get("excluded").and_then(Value::as_bool).unwrap_or(false);
        let now = timestamp(data);
        let Some(pl) = self.state.playlist_mut(playlist_id) else {
            return Err("Playlist not found".into());
        };
        let Some(item) = pl.items.iter_mut().find(|it| it.id == item_id) else {
            return Err("Track not found".into());
        };
        item.exclude_from_radio = excluded;
        pl.updated_at = now;
        Ok(json_state(&self.state))
    }

    pub fn set_group_exclude_from_radio(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let excluded = data.get("excluded").and_then(Value::as_bool).unwrap_or(false);
        let Some(group) = self.state.playlist_groups.iter_mut().find(|g| g.id == id) else {
            return Err("Group not found".into());
        };
        group.exclude_from_radio = excluded;
        Ok(json_state(&self.state))
    }

    pub fn set_playlist_priority(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let now = timestamp(data);
        let raw = data
            .get("priorityFactor")
            .and_then(Value::as_f64)
            .ok_or_else(|| "Priority factor is required".to_string())?;
        if !raw.is_finite() {
            return Err("Priority factor must be a number".into());
        }
        let Some(pl) = self.state.playlist_mut(&id) else {
            return Err("Playlist not found".into());
        };
        pl.priority_factor = normalized_priority(raw);
        pl.updated_at = now;
        Ok(json_state(&self.state))
    }

    pub fn move_group(&mut self, data: &Value) -> Result<Value, String> {
        let from = data.get("from").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let to = data.get("to").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let len = self.state.playlist_groups.len();
        if from >= len || to >= len {
            return Err("Move index out of range".into());
        }
        let group = self.state.playlist_groups.remove(from);
        self.state.playlist_groups.insert(to, group);
        Ok(json_state(&self.state))
    }

    /// Play every track in a playlist group, in group order or shuffled.
    /// Playlist and track priority factors change shuffle weights.
    pub fn play_group(&mut self, data: &Value) -> Result<Value, String> {
        let group_id = str_field(data, "groupId")
            .map(str::to_string)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Group is required".to_string())?;
        if !self.group_exists(&group_id) {
            return Err("Group not found".into());
        }
        let subtree = self.group_subtree_ids(&group_id);
        let mut entries: Vec<QueueEntry> = Vec::new();
        let mut weights: HashMap<(String, String), f64> = HashMap::new();
        for pl in &self.state.playlists {
            if !pl.group_id.as_deref().map(|g| subtree.contains(g)).unwrap_or(false) {
                continue;
            }
            let pl_weight = normalized_priority(pl.priority_factor);
            for item in &pl.items {
                entries.push(QueueEntry {
                    playlist_id: pl.id.clone(),
                    item_id: item.id.clone(),
                    item: None,
                    recommended: false,
                });
                weights.insert(
                    (pl.id.clone(), item.id.clone()),
                    pl_weight * normalized_priority(item.priority_factor),
                );
            }
        }
        if entries.is_empty() {
            return Err("This group has no tracks".into());
        }
        let count = entries.len();
        let shuffle_group = data.get("shuffle").and_then(Value::as_bool) == Some(true);
        let should_shuffle = shuffle_group || self.state.queue.shuffle;
        if should_shuffle {
            weighted_shuffle(&mut self.rng, &mut entries, |e| {
                weights
                    .get(&(e.playlist_id.clone(), e.item_id.clone()))
                    .copied()
                    .unwrap_or(1.0)
            });
        }
        self.state.queue.playlist_id = None;
        self.state.queue.item_ids.clear();
        self.state.queue.current = None;
        self.state.queue.extra = entries;
        self.state.queue.current_extra = Some(0);
        self.state.queue.next_up = None;
        self.state.queue.is_playing = true;
        self.state.queue.radio = false;
        if shuffle_group {
            self.state.queue.shuffle = true;
        }
        self.remember_current();
        let mut out = json_state(&self.state);
        out["count"] = json!(count);
        Ok(out)
    }

    /// Create an independent copy of a playlist with fresh item ids.
    pub fn duplicate_playlist(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("");
        let now = timestamp(data);
        let Some(source) = self.state.playlist(id).cloned() else {
            return Err("Playlist not found".into());
        };
        let desired = clean_text(str_field(data, "name").unwrap_or(""));
        let base = if desired.is_empty() {
            format!("{} (copy)", source.name)
        } else {
            desired
        };
        let name = self.unique_playlist_name(&base, None);
        let new_id = self.new_id("pl");
        let mut items = Vec::with_capacity(source.items.len());
        for item in &source.items {
            let mut copy = item.clone();
            copy.id = self.new_id("it");
            copy.offline = false;
            items.push(copy);
        }
        let copy = Playlist {
            id: new_id.clone(),
            name,
            description: source.description.clone(),
            thumbnail: source.thumbnail.clone(),
            source: source.source.clone(),
            source_url: source.source_url.clone(),
            group_id: source.group_id.clone(),
            priority_factor: source.priority_factor,
            exclude_from_radio: source.exclude_from_radio,
            created_at: now,
            updated_at: now,
            items,
        };
        self.state.playlists.push(copy);
        if self.state.active_playlist_id.is_none() {
            self.state.active_playlist_id = Some(new_id.clone());
        }
        self.normalize_sidebar_order();
        let mut out = json_state(&self.state);
        out["playlistId"] = json!(new_id);
        Ok(out)
    }

    pub fn move_playlist(&mut self, data: &Value) -> Result<Value, String> {
        let from = data.get("from").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let to = data.get("to").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let len = self.state.playlists.len();
        if from >= len || to >= len {
            return Err("Move index out of range".into());
        }
        let pl = self.state.playlists.remove(from);
        self.state.playlists.insert(to, pl);
        Ok(json_state(&self.state))
    }

    pub fn rename_playlist(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("");
        let now = timestamp(data);
        let desired = clean_text(str_field(data, "name").unwrap_or(""));
        let desired = if desired.is_empty() {
            "Untitled Playlist".to_string()
        } else {
            desired
        };
        let name = self.unique_playlist_name(&desired, Some(id));
        let Some(pl) = self.state.playlist_mut(id) else {
            return Err("Playlist not found".into());
        };
        pl.name = name;
        pl.updated_at = now;
        Ok(json_state(&self.state))
    }

    pub fn set_playlist_thumbnail(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let now = timestamp(data);
        let thumbnail: Option<String> = match data.get("thumbnail") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                let t = s.trim().to_string();
                if t.is_empty() {
                    None
                } else {
                    if !valid_image_url(&t) {
                        return Err("Picture must be an http(s) link or an image file".into());
                    }
                    Some(t)
                }
            }
            _ => return Err("Invalid picture value".into()),
        };
        let Some(pl) = self.state.playlist_mut(&id) else {
            return Err("Playlist not found".into());
        };
        pl.thumbnail = thumbnail;
        pl.updated_at = now;
        Ok(json_state(&self.state))
    }

    /// Set the shuffle priority factor of one track in a playlist.
    pub fn set_item_priority(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId").unwrap_or("").to_string();
        let item_id = str_field(data, "itemId").unwrap_or("").to_string();
        let raw = data
            .get("priorityFactor")
            .and_then(Value::as_f64)
            .ok_or_else(|| "Priority factor is required".to_string())?;
        if !raw.is_finite() {
            return Err("Priority factor must be a number".into());
        }
        let Some(pl) = self.state.playlist_mut(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let Some(item) = pl.items.iter_mut().find(|i| i.id == item_id) else {
            return Err("Item not found".into());
        };
        item.priority_factor = normalized_priority(raw);
        Ok(json_state(&self.state))
    }

    /// Mark or unmark a direct-file track for offline playback.
    pub fn set_item_offline(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId").unwrap_or("").to_string();
        let item_id = str_field(data, "itemId").unwrap_or("").to_string();
        let offline = data.get("offline").and_then(Value::as_bool).unwrap_or(false);
        let Some(pl) = self.state.playlist_mut(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let Some(item) = pl.items.iter_mut().find(|i| i.id == item_id) else {
            return Err("Item not found".into());
        };
        if offline {
            let url = item
                .play_url
                .as_deref()
                .filter(|u| !u.is_empty())
                .unwrap_or(item.url.as_str());
            let direct_ok = item.source == "direct"
                && (url.starts_with("http://")
                    || url.starts_with("https://")
                    || url.starts_with("/api/media/"));
            if !direct_ok {
                return Err("Offline copies are only available for direct audio and video links".into());
            }
        }
        item.offline = offline;
        Ok(json_state(&self.state))
    }

    /// Import a Veena data export: merge into the library or replace it.
    pub fn import_data(&mut self, data: &Value) -> Result<Value, String> {
        let raw = data
            .get("state")
            .cloned()
            .or_else(|| data.get("data").cloned())
            .unwrap_or(Value::Null);
        if !raw.is_object() {
            return Err("This file is not a Veena data export".into());
        }
        let mode = str_field(data, "mode").unwrap_or("replace").to_lowercase();
        if mode == "merge" {
            return self.merge_import(&raw, timestamp(data));
        }
        let imported: State =
            serde_json::from_value(raw).map_err(|_| "This file is not a Veena data export".to_string())?;
        self.state = imported;
        self.normalize();
        // Offline files live only in this browser profile; imported items are not cached.
        for pl in &mut self.state.playlists {
            for item in &mut pl.items {
                item.offline = false;
            }
        }
        for entry in &mut self.state.queue.extra {
            if let Some(item) = &mut entry.item {
                item.offline = false;
            }
        }
        // Imported playback never starts by itself.
        self.state.queue.is_playing = false;
        self.state.queue.next_up = None;
        let playlists = self.state.playlists.len();
        let tracks: usize = self.state.playlists.iter().map(|p| p.items.len()).sum();
        let history = self.state.history.len();
        let mut out = json_state(&self.state);
        out["mode"] = json!("replace");
        out["playlists"] = json!(playlists);
        out["tracks"] = json!(tracks);
        out["history"] = json!(history);
        Ok(out)
    }

    /// Merge imported playlists and songs into the current library without
    /// removing or overwriting current data. Playlists with the same name get
    /// the missing songs appended; other playlists are added as new playlists.
    pub fn merge_import(&mut self, raw: &Value, now: u64) -> Result<Value, String> {
        let imported: State =
            serde_json::from_value(raw.clone()).map_err(|_| "This file is not a Veena data export".to_string())?;
        let mut added_playlists = 0usize;
        let mut merged_playlists = 0usize;
        let mut added_tracks = 0usize;
        let mut skipped_tracks = 0usize;

        // Bring across playlist groups by name so imported playlists keep their folders.
        let mut group_map: HashMap<String, String> = HashMap::new();
        for imp_group in &imported.playlist_groups {
            let gname = clean_text(&imp_group.name);
            if gname.is_empty() || imp_group.id.trim().is_empty() {
                continue;
            }
            let existing = self
                .state
                .playlist_groups
                .iter()
                .find(|g| g.name.eq_ignore_ascii_case(&gname))
                .map(|g| g.id.clone());
            let gid = match existing {
                Some(id) => id,
                None => {
                    let id = self.new_id("grp");
                    let unique = self.unique_group_name(&gname, None);
                    self.state.playlist_groups.push(PlaylistGroup {
                        id: id.clone(),
                        name: unique,
                        parent_id: None,
                        exclude_from_radio: imp_group.exclude_from_radio,
                        created_at: if imp_group.created_at > 0 { imp_group.created_at } else { now },
                    });
                    id
                }
            };
            group_map.insert(imp_group.id.clone(), gid);
        }
        // Link imported subgroup parents after every group exists.
        for imp_group in &imported.playlist_groups {
            let Some(parent_key) = imp_group.parent_id.as_ref() else {
                continue;
            };
            let Some(gid) = group_map.get(&imp_group.id) else {
                continue;
            };
            let Some(parent_gid) = group_map.get(parent_key) else {
                continue;
            };
            if gid == parent_gid {
                continue;
            }
            if let Some(group) = self.state.playlist_groups.iter_mut().find(|g| &g.id == gid) {
                group.parent_id = Some(parent_gid.clone());
            }
        }

        for imp_pl in imported.playlists {
            let desired = clean_text(&imp_pl.name);
            let desired = if desired.is_empty() { "Imported Playlist".to_string() } else { desired };
            let imported_group = imp_pl
                .group_id
                .as_ref()
                .and_then(|gid| group_map.get(gid).cloned());
            let existing_idx = self
                .state
                .playlists
                .iter()
                .position(|p| p.name.eq_ignore_ascii_case(&desired));
            let mut seen: HashSet<(String, String)> = existing_idx
                .and_then(|idx| self.state.playlists.get(idx))
                .map(|p| {
                    p.items
                        .iter()
                        .map(|i| (i.source.clone(), i.source_id.to_lowercase()))
                        .collect()
                })
                .unwrap_or_default();
            let mut pending: Vec<Item> = Vec::new();
            for raw_item in &imp_pl.items {
                let input = ItemInput {
                    title: Some(raw_item.title.clone()),
                    artist: Some(raw_item.artist.clone()),
                    album: raw_item.album.clone(),
                    duration: raw_item.duration,
                    thumbnail: raw_item.thumbnail.clone(),
                    source: Some(raw_item.source.clone()),
                    source_id: Some(raw_item.source_id.clone()),
                    url: Some(raw_item.url.clone()),
                    play_url: raw_item.play_url.clone(),
                    kind: Some(raw_item.kind.clone()),
                    priority_factor: Some(raw_item.priority_factor),
                    exclude_from_radio: Some(raw_item.exclude_from_radio),
                };
                let id = self.new_id("it");
                let Ok(item) = parse::normalize_item_input(&input, id, now) else {
                    skipped_tracks += 1;
                    continue;
                };
                let key = (item.source.clone(), item.source_id.to_lowercase());
                if !seen.insert(key) {
                    skipped_tracks += 1;
                    continue;
                }
                pending.push(item);
            }
            if let Some(idx) = existing_idx {
                if self.state.playlists[idx].group_id.is_none() && imported_group.is_some() {
                    self.state.playlists[idx].group_id = imported_group.clone();
                }
                if (self.state.playlists[idx].priority_factor - 1.0).abs() < 1e-9 {
                    self.state.playlists[idx].priority_factor = normalized_priority(imp_pl.priority_factor);
                }
                if !pending.is_empty() {
                    let added_here = pending.len();
                    let pl = &mut self.state.playlists[idx];
                    pl.items.extend(pending);
                    pl.updated_at = now;
                    added_tracks += added_here;
                }
                merged_playlists += 1;
            } else {
                let id = self.new_id("pl");
                let name = self.unique_playlist_name(&desired, None);
                let description = clean_text(&imp_pl.description);
                let thumbnail = imp_pl.thumbnail.filter(|t| valid_image_url(t));
                let source_url = imp_pl
                    .source_url
                    .filter(|u| u.starts_with("http://") || u.starts_with("https://"));
                let added_here = pending.len();
                added_tracks += added_here;
                added_playlists += 1;
                self.state.playlists.push(Playlist {
                    id,
                    name,
                    description,
                    thumbnail,
                    source: imp_pl.source,
                    source_url,
                    group_id: imported_group,
                    priority_factor: normalized_priority(imp_pl.priority_factor),
                    exclude_from_radio: imp_pl.exclude_from_radio,
                    created_at: if imp_pl.created_at > 0 { imp_pl.created_at } else { now },
                    updated_at: now,
                    items: pending,
                });
            }
        }

        self.normalize();
        let mut out = json_state(&self.state);
        out["mode"] = json!("merge");
        out["addedPlaylists"] = json!(added_playlists);
        out["mergedPlaylists"] = json!(merged_playlists);
        out["addedTracks"] = json!(added_tracks);
        out["skippedTracks"] = json!(skipped_tracks);
        Ok(out)
    }

    pub fn delete_playlist(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let before = self.state.playlists.len();
        self.state.playlists.retain(|p| p.id != id);
        if self.state.playlists.len() == before {
            return Err("Playlist not found".into());
        }
        if self.state.active_playlist_id.as_deref() == Some(id.as_str()) {
            self.state.active_playlist_id = self
                .state
                .settings
                .last_playlist_id
                .clone()
                .filter(|p| p != &id)
                .or_else(|| self.state.playlists.first().map(|p| p.id.clone()));
            if let Some(active) = &self.state.active_playlist_id {
                if self.state.playlist(active).is_none() {
                    self.state.active_playlist_id = self.state.playlists.first().map(|p| p.id.clone());
                }
            }
        }
        if self.state.settings.last_playlist_id.as_deref() == Some(id.as_str()) {
            self.state.settings.last_playlist_id = None;
        }
        if self.state.settings.last_target_playlist_id.as_deref() == Some(id.as_str()) {
            self.state.settings.last_target_playlist_id = None;
        }
        if self.state.queue.playlist_id.as_deref() == Some(id.as_str()) {
            self.state.queue.playlist_id = None;
            self.state.queue.item_ids.clear();
            self.state.queue.current = None;
            self.state.queue.is_playing = false;
        }
        self.normalize_sidebar_order();
        self.sync_queue();
        Ok(json_state(&self.state))
    }

    pub fn set_active(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("");
        if self.state.playlist(id).is_none() {
            return Err("Playlist not found".into());
        }
        self.state.active_playlist_id = Some(id.to_string());
        self.state.settings.last_playlist_id = Some(id.to_string());
        Ok(json_state(&self.state))
    }

    pub fn sort_playlist(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "id").unwrap_or("").to_string();
        let by = str_field(data, "by").unwrap_or("title").to_lowercase();
        let now = timestamp(data);
        let Some(pl) = self.state.playlist_mut(&id) else {
            return Err("Playlist not found".into());
        };
        match by.as_str() {
            "title" => pl.items.sort_by(|a, b| {
                a.title
                    .to_lowercase()
                    .cmp(&b.title.to_lowercase())
                    .then_with(|| a.artist.to_lowercase().cmp(&b.artist.to_lowercase()))
            }),
            "artist" => pl.items.sort_by(|a, b| {
                a.artist
                    .to_lowercase()
                    .cmp(&b.artist.to_lowercase())
                    .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
            }),
            "duration" => pl.items.sort_by(|a, b| {
                let da = a.duration.unwrap_or(f64::INFINITY);
                let db = b.duration.unwrap_or(f64::INFINITY);
                da.partial_cmp(&db)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
            }),
            "added" => pl.items.sort_by(|a, b| {
                b.added_at
                    .cmp(&a.added_at)
                    .then_with(|| b.id.cmp(&a.id))
            }),
            other => return Err(format!("Unknown sort order: {}", other)),
        }
        pl.updated_at = now;
        self.sync_queue();
        Ok(json_state(&self.state))
    }

    /// Restore a previous track order (used by "Undo sort").
    pub fn restore_order(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let id = str_field(data, "id").unwrap_or("").to_string();
        let order: Vec<String> = data
            .get("itemIds")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let Some(pl) = self.state.playlist_mut(&id) else {
            return Err("Playlist not found".into());
        };
        if order.is_empty() && !pl.items.is_empty() {
            return Err("No item order to restore".into());
        }
        let mut remaining = std::mem::take(&mut pl.items);
        let mut rebuilt = Vec::with_capacity(remaining.len());
        for wanted in &order {
            if let Some(pos) = remaining.iter().position(|i| &i.id == wanted) {
                rebuilt.push(remaining.remove(pos));
            }
        }
        // Keep items added after the snapshot (new tracks stay at the end).
        rebuilt.extend(remaining);
        pl.items = rebuilt;
        pl.updated_at = now;
        self.sync_queue();
        Ok(json_state(&self.state))
    }

    // -----------------------------------------------------------------------
    // Items
    // -----------------------------------------------------------------------

    fn add_inputs_to_playlist(
        &mut self,
        playlist_id: &str,
        inputs: Vec<ItemInput>,
        dedupe: bool,
        now: u64,
    ) -> Result<(usize, usize, Vec<String>), String> {
        let Some(idx) = self.state.playlists.iter().position(|p| p.id == playlist_id) else {
            return Err("Playlist not found".into());
        };
        let mut seen: HashSet<(String, String)> = self.state.playlists[idx]
            .items
            .iter()
            .map(|i| (i.source.clone(), i.source_id.to_lowercase()))
            .collect();
        let mut added = 0usize;
        let mut skipped = 0usize;
        let mut item_ids: Vec<String> = Vec::new();
        for input in inputs {
            let id = self.new_id("it");
            let item = match parse::normalize_item_input(&input, id.clone(), now) {
                Ok(item) => item,
                Err(e) => return Err(e),
            };
            let key = (item.source.clone(), item.source_id.to_lowercase());
            if dedupe && !seen.insert(key) {
                skipped += 1;
                continue;
            }
            self.state.playlists[idx].items.push(item);
            item_ids.push(id);
            added += 1;
        }
        if added > 0 {
            self.state.playlists[idx].updated_at = now;
        }
        Ok((added, skipped, item_ids))
    }

    pub fn add_items(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let playlist_id = str_field(data, "playlistId")
            .map(str::to_string)
            .or_else(|| self.state.active_playlist_id.clone())
            .ok_or_else(|| "No playlist selected".to_string())?;
        if self.state.playlist(&playlist_id).is_none() {
            return Err("Playlist not found".into());
        }
        let items_val = data.get("items").cloned().unwrap_or(Value::Null);
        let inputs: Vec<ItemInput> = if items_val.is_array() {
            serde_json::from_value(items_val).map_err(|e| format!("Invalid items: {}", e))?
        } else if items_val.is_object() {
            vec![serde_json::from_value(items_val).map_err(|e| format!("Invalid item: {}", e))?]
        } else {
            Vec::new()
        };
        let dedupe = data.get("dedupe").and_then(Value::as_bool).unwrap_or(true);
        let (added, skipped, item_ids) = self.add_inputs_to_playlist(&playlist_id, inputs, dedupe, now)?;
        if added > 0 {
            // Adding items must not change the playlist that is open in the player.
            self.state.settings.last_target_playlist_id = Some(playlist_id.clone());
            self.sync_queue();
        }
        let mut out = json_state(&self.state);
        out["added"] = json!(added);
        out["skipped"] = json!(skipped);
        out["itemIds"] = json!(item_ids);
        Ok(out)
    }

    pub fn remove_item(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let playlist_id = str_field(data, "playlistId").unwrap_or("").to_string();
        let item_id = str_field(data, "itemId").unwrap_or("").to_string();
        let Some(pl) = self.state.playlist_mut(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let before = pl.items.len();
        pl.items.retain(|i| i.id != item_id);
        if pl.items.len() == before {
            return Err("Item not found".into());
        }
        pl.updated_at = now;
        self.sync_queue();
        Ok(json_state(&self.state))
    }

    pub fn move_item(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let playlist_id = str_field(data, "playlistId").unwrap_or("").to_string();
        let from = data.get("from").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let to = data.get("to").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let Some(pl) = self.state.playlist_mut(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let len = pl.items.len();
        if from >= len || to >= len {
            return Err("Move index out of range".into());
        }
        let item = pl.items.remove(from);
        pl.items.insert(to, item);
        pl.updated_at = now;
        self.sync_queue();
        Ok(json_state(&self.state))
    }

    pub fn clear_items(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let playlist_id = str_field(data, "playlistId").unwrap_or("").to_string();
        let Some(pl) = self.state.playlist_mut(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        pl.items.clear();
        pl.updated_at = now;
        self.sync_queue();
        Ok(json_state(&self.state))
    }

    // -----------------------------------------------------------------------
    // Imports (YouTube / YouTube Music / SoundCloud) handled by Rust parsers
    // -----------------------------------------------------------------------

    pub fn import_youtube(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let raw = data.get("raw").cloned().unwrap_or(Value::Null);
        let expected = str_field(data, "expectedListId").map(str::to_string);
        let url_hint = str_field(data, "url").map(str::to_string);
        let dom_tracks = data.get("domTracks");
        let fallback_title = str_field(data, "title");
        let parsed = parse::parse_youtube_playlist(
            &raw,
            expected.as_deref(),
            url_hint.as_deref(),
            dom_tracks,
            fallback_title,
        )?;
        let target = str_field(data, "targetPlaylistId").map(str::to_string);
        let name_override = str_field(data, "name").map(str::to_string);
        self.import_parsed(parsed, target, name_override, url_hint, now)
    }

    pub fn import_spotify(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let url_hint = str_field(data, "url").map(str::to_string);
        let fallback_title = str_field(data, "title").map(str::to_string);
        let tracks_json = data
            .get("tracks")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut tracks: Vec<ParsedTrack> = Vec::new();
        for t in tracks_json {
            let raw_uri = t.get("uri").and_then(Value::as_str).unwrap_or("");
            let mut id = t
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| t.get("sourceId").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            if id.is_empty() {
                if let Some(stripped) = raw_uri.strip_prefix("spotify:track:") {
                    id = stripped.to_string();
                }
            }
            if id.is_empty() {
                continue;
            }
            let title = clean_text(
                t.get("title")
                    .and_then(Value::as_str)
                    .or_else(|| t.get("name").and_then(Value::as_str))
                    .unwrap_or(""),
            );
            let artist = clean_text(
                t.get("artist")
                    .and_then(Value::as_str)
                    .or_else(|| t.get("subtitle").and_then(Value::as_str))
                    .unwrap_or(""),
            );
            let duration = t
                .get("duration")
                .and_then(Value::as_f64)
                .filter(|d| d.is_finite() && *d > 0.0)
                .or_else(|| {
                    t.get("durationMs")
                        .and_then(Value::as_f64)
                        .map(|ms| ms / 1000.0)
                        .filter(|d| d.is_finite() && *d > 0.0)
                });
            let thumbnail = t
                .get("thumbnail")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"));
            tracks.push(ParsedTrack {
                title: if title.is_empty() { "Spotify track".to_string() } else { title },
                artist,
                album: None,
                duration,
                thumbnail,
                source: "spotify".to_string(),
                source_id: id.clone(),
                url: format!("https://open.spotify.com/track/{}", id),
                play_url: None,
                kind: "track".to_string(),
            });
        }
        if tracks.is_empty() {
            return Err("No tracks found in this Spotify playlist".into());
        }
        let parsed = ParsedPlaylist {
            title: fallback_title
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Spotify playlist".to_string()),
            description: String::new(),
            thumbnail: tracks.first().and_then(|t| t.thumbnail.clone()),
            source: "spotify".to_string(),
            source_id: None,
            playlist_id: None,
            source_url: url_hint,
            tracks,
            is_playlist: true,
        };
        let target = str_field(data, "targetPlaylistId").map(str::to_string);
        let name_override = str_field(data, "name").map(str::to_string);
        self.import_parsed(parsed, target, name_override, None, now)
    }

    pub fn import_soundcloud(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let raw = data.get("raw").cloned().unwrap_or(Value::Null);
        let mut parsed = parse::parse_soundcloud(&raw)?;
        if !parsed.is_playlist {
            return Err("No SoundCloud playlist found on this page".into());
        }
        if parsed.source_url.is_none() {
            parsed.source_url = str_field(data, "url").map(str::to_string);
        }
        let target = str_field(data, "targetPlaylistId").map(str::to_string);
        let name_override = str_field(data, "name").map(str::to_string);
        self.import_parsed(parsed, target, name_override, None, now)
    }

    fn import_parsed(
        &mut self,
        parsed: ParsedPlaylist,
        target: Option<String>,
        name_override: Option<String>,
        _url_hint: Option<String>,
        now: u64,
    ) -> Result<Value, String> {
        let inputs = parsed.item_inputs();
        if inputs.is_empty() {
            return Err("No tracks found to import".into());
        }
        let mut created = false;
        let playlist_id: String;
        match target {
            Some(tid) => {
                if self.state.playlist(&tid).is_none() {
                    return Err("Target playlist not found".into());
                }
                playlist_id = tid;
            }
            None => {
                // Re-use a playlist previously imported from the same source URL.
                let existing = if let Some(src_url) = parsed.source_url.as_deref().filter(|u| !u.is_empty()) {
                    self.state
                        .playlists
                        .iter()
                        .find(|p| {
                            p.source.as_deref() == Some(parsed.source.as_str())
                                && p.source_url.as_deref() == Some(src_url)
                        })
                        .map(|p| p.id.clone())
                } else {
                    None
                };
                if let Some(eid) = existing {
                    playlist_id = eid;
                } else {
                    let desired = name_override
                        .as_deref()
                        .map(clean_text)
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            let t = clean_text(&parsed.title);
                            if t.is_empty() {
                                None
                            } else {
                                Some(t)
                            }
                        })
                        .unwrap_or_else(|| "Imported Playlist".to_string());
                    let name = self.unique_playlist_name(&desired, None);
                    let id = self.new_id("pl");
                    let pl = Playlist {
                        id: id.clone(),
                        name,
                        description: clean_text(&parsed.description),
                        thumbnail: parsed
                            .thumbnail
                            .clone()
                            .or_else(|| parsed.tracks.first().and_then(|t| t.thumbnail.clone())),
                        source: Some(parsed.source.clone()),
                        source_url: parsed.source_url.clone(),
                        group_id: None,
                        priority_factor: 1.0,
                        exclude_from_radio: false,
                        created_at: now,
                        updated_at: now,
                        items: Vec::new(),
                    };
                    self.state.playlists.push(pl);
                    playlist_id = id;
                    created = true;
                }
            }
        }

        let idx = self
            .state
            .playlists
            .iter()
            .position(|p| p.id == playlist_id)
            .ok_or_else(|| "Playlist not found".to_string())?;
        let mut seen: HashSet<(String, String)> = self.state.playlists[idx]
            .items
            .iter()
            .map(|i| (i.source.clone(), i.source_id.to_lowercase()))
            .collect();
        let mut added = 0usize;
        let mut skipped = 0usize;
        let total = inputs.len();
        for input in inputs {
            let id = self.new_id("it");
            match parse::normalize_item_input(&input, id, now) {
                Ok(item) => {
                    let key = (item.source.clone(), item.source_id.to_lowercase());
                    if !seen.insert(key) {
                        skipped += 1;
                        continue;
                    }
                    self.state.playlists[idx].items.push(item);
                    added += 1;
                }
                Err(_) => skipped += 1,
            }
        }
        if created && added == 0 {
            self.state.playlists.retain(|p| p.id != playlist_id);
            return Err("No playable tracks could be imported".into());
        }
        {
            let pl = &mut self.state.playlists[idx];
            if added > 0 {
                pl.updated_at = now;
            }
            if pl.thumbnail.is_none() {
                pl.thumbnail = parsed
                    .thumbnail
                    .clone()
                    .or_else(|| pl.items.first().and_then(|i| i.thumbnail.clone()));
            }
            if pl.description.is_empty() {
                pl.description = clean_text(&parsed.description);
            }
            if pl.source.is_none() {
                pl.source = Some(parsed.source.clone());
            }
            if pl.source_url.is_none() {
                pl.source_url = parsed.source_url.clone();
            }
        }
        // Importing a playlist must not change the playlist that is open in the player.
        self.state.settings.last_target_playlist_id = Some(playlist_id.clone());
        self.sync_queue();
        let title = self
            .state
            .playlist(&playlist_id)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        let mut out = json_state(&self.state);
        out["playlistId"] = json!(playlist_id);
        out["created"] = json!(created);
        out["added"] = json!(added);
        out["skipped"] = json!(skipped);
        out["total"] = json!(total);
        out["title"] = json!(title);
        Ok(out)
    }

    // -----------------------------------------------------------------------
    // Queue / player state
    // -----------------------------------------------------------------------

    pub fn queue_set(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId")
            .map(str::to_string)
            .or_else(|| self.state.active_playlist_id.clone())
            .ok_or_else(|| "No playlist selected".to_string())?;
        let start_id = str_field(data, "startItemId")
            .or_else(|| str_field(data, "itemId"))
            .map(str::to_string);
        let since = timestamp(data);
        let Some(pl) = self.state.playlist(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let all_ids: Vec<String> = pl.items.iter().map(|i| i.id.clone()).collect();
        let weights: HashMap<String, f64> = pl
            .items
            .iter()
            .map(|i| (i.id.clone(), normalized_priority(i.priority_factor)))
            .collect();
        self.state.queue.next_up = None;
        self.state.queue.extra.clear();
        self.state.queue.current_extra = None;
        self.state.queue.radio = false;
        let shuffle_on = self.state.queue.shuffle;

        self.state.active_playlist_id = Some(playlist_id.clone());
        self.state.settings.last_playlist_id = Some(playlist_id.clone());

        if all_ids.is_empty() {
            self.state.queue.playlist_id = Some(playlist_id);
            self.state.queue.item_ids.clear();
            self.state.queue.current = None;
            self.state.queue.is_playing = false;
            let mut out = json_state(&self.state);
            out["ended"] = json!(true);
            return Ok(out);
        }

        let start = start_id.filter(|s| all_ids.iter().any(|x| x == s));
        let ids: Vec<String>;
        let current: Option<usize>;
        if shuffle_on {
            let first = start.unwrap_or_else(|| all_ids[0].clone());
            let mut rest: Vec<String> = all_ids.into_iter().filter(|x| x != &first).collect();
            weighted_shuffle(&mut self.rng, &mut rest, |id| {
                weights.get(id).copied().unwrap_or(1.0)
            });
            let mut order = Vec::with_capacity(rest.len() + 1);
            order.push(first);
            order.extend(rest);
            ids = order;
            current = Some(0);
        } else {
            let cur = start
                .as_ref()
                .and_then(|s| all_ids.iter().position(|x| x == s))
                .unwrap_or(0);
            ids = all_ids;
            current = Some(cur);
        }

        self.state.queue.playlist_id = Some(playlist_id);
        self.state.queue.item_ids = ids;
        self.state.queue.current = current;
        self.state.queue.is_playing = true;
        self.remember_current();
        let _ = since;
        Ok(json_state(&self.state))
    }

    pub fn shuffle_play(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId")
            .map(str::to_string)
            .or_else(|| self.state.active_playlist_id.clone())
            .ok_or_else(|| "No playlist selected".to_string())?;
        let Some(pl) = self.state.playlist(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let mut ids: Vec<String> = pl.items.iter().map(|i| i.id.clone()).collect();
        if ids.is_empty() {
            return Err("Playlist is empty".into());
        }
        let weights: HashMap<String, f64> = pl
            .items
            .iter()
            .map(|i| (i.id.clone(), normalized_priority(i.priority_factor)))
            .collect();
        weighted_shuffle(&mut self.rng, &mut ids, |id| {
            weights.get(id).copied().unwrap_or(1.0)
        });
        self.state.queue.next_up = None;
        self.state.queue.extra.clear();
        self.state.queue.current_extra = None;
        self.state.queue.radio = false;
        self.state.queue.shuffle = true;
        self.state.queue.playlist_id = Some(playlist_id.clone());
        self.state.queue.item_ids = ids;
        self.state.queue.current = Some(0);
        self.state.queue.is_playing = true;
        self.state.active_playlist_id = Some(playlist_id.clone());
        self.state.settings.last_playlist_id = Some(playlist_id);
        self.remember_current();
        Ok(json_state(&self.state))
    }

    fn queue_entry_weight(&self, entry: &QueueEntry) -> f64 {
        if let Some(item) = &entry.item {
            return normalized_priority(item.priority_factor);
        }
        if let Some(pl) = self.state.playlists.iter().find(|p| p.id == entry.playlist_id) {
            if let Some(item) = pl.items.iter().find(|i| i.id == entry.item_id) {
                return normalized_priority(pl.priority_factor) * normalized_priority(item.priority_factor);
            }
        }
        1.0
    }

    pub fn toggle_shuffle(&mut self) -> Value {
        let new_shuffle = !self.state.queue.shuffle;
        self.state.queue.shuffle = new_shuffle;
        let Some(pid) = self.state.queue.playlist_id.clone() else {
            // Independent queue: shuffle only the standalone entries.
            if new_shuffle && self.state.queue.extra.len() > 1 {
                let cur_idx = self.state.queue.current_extra.unwrap_or(0);
                let first = self
                    .state
                    .queue
                    .extra
                    .get(cur_idx)
                    .cloned()
                    .unwrap_or_else(|| self.state.queue.extra[0].clone());
                let mut rest: Vec<QueueEntry> = self
                    .state
                    .queue
                    .extra
                    .iter()
                    .filter(|e| *e != &first)
                    .cloned()
                    .collect();
                let weights: HashMap<(String, String), f64> = self
                    .state
                    .queue
                    .extra
                    .iter()
                    .map(|e| ((e.playlist_id.clone(), e.item_id.clone()), self.queue_entry_weight(e)))
                    .collect();
                weighted_shuffle(&mut self.rng, &mut rest, |e| {
                    weights
                        .get(&(e.playlist_id.clone(), e.item_id.clone()))
                        .copied()
                        .unwrap_or(1.0)
                });
                let mut entries = Vec::with_capacity(rest.len() + 1);
                entries.push(first);
                entries.extend(rest);
                self.state.queue.extra = entries;
                self.state.queue.current_extra = Some(0);
                self.state.queue.is_playing = true;
                self.remember_current();
            }
            return json_state(&self.state);
        };
        let playing_extra = self.state.queue.current_extra.is_some();
        let cur_id: Option<String> = self
            .state
            .queue
            .current
            .and_then(|c| self.state.queue.item_ids.get(c).cloned());
        let Some(pl) = self.state.playlist(&pid) else {
            return json_state(&self.state);
        };
        let pl_ids: Vec<String> = pl.items.iter().map(|i| i.id.clone()).collect();
        let weights: HashMap<String, f64> = pl
            .items
            .iter()
            .map(|i| (i.id.clone(), normalized_priority(i.priority_factor)))
            .collect();
        if pl_ids.is_empty() {
            self.state.queue.item_ids.clear();
            self.state.queue.current = None;
            if !playing_extra {
                self.state.queue.is_playing = false;
            }
            return json_state(&self.state);
        }
        if new_shuffle {
            let first = cur_id
                .clone()
                .filter(|c| pl_ids.contains(c))
                .unwrap_or_else(|| pl_ids[0].clone());
            let mut rest: Vec<String> = pl_ids.into_iter().filter(|x| x != &first).collect();
            weighted_shuffle(&mut self.rng, &mut rest, |id| {
                weights.get(id).copied().unwrap_or(1.0)
            });
            let mut ids = Vec::with_capacity(rest.len() + 1);
            ids.push(first);
            ids.extend(rest);
            self.state.queue.item_ids = ids;
            self.state.queue.current = Some(0);
            if !playing_extra {
                self.state.queue.current_extra = None;
            }
            self.state.queue.is_playing = cur_id.is_some() || playing_extra;
        } else {
            let cur = cur_id
                .as_ref()
                .and_then(|c| pl_ids.iter().position(|x| x == c))
                .unwrap_or(0);
            self.state.queue.item_ids = pl_ids;
            self.state.queue.current = Some(cur);
            if !playing_extra {
                self.state.queue.current_extra = None;
            }
            self.state.queue.is_playing = cur_id.is_some() || playing_extra;
        }
        self.remember_current();
        json_state(&self.state)
    }

    pub fn cycle_repeat(&mut self) -> Value {
        self.state.queue.repeat = match self.state.queue.repeat.as_str() {
            "off" => "all".to_string(),
            "all" => "one".to_string(),
            _ => "off".to_string(),
        };
        json_state(&self.state)
    }

    pub fn set_repeat(&mut self, data: &Value) -> Result<Value, String> {
        let mode = str_field(data, "mode").unwrap_or("off").to_lowercase();
        if !matches!(mode.as_str(), "off" | "all" | "one") {
            return Err("Repeat mode must be off, all or one".into());
        }
        self.state.queue.repeat = mode;
        Ok(json_state(&self.state))
    }

    /// Queue a track or a whole playlist to play right after the current track.
    pub fn queue_play_next(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId")
            .map(str::to_string)
            .or_else(|| self.state.active_playlist_id.clone())
            .ok_or_else(|| "No playlist selected".to_string())?;
        let Some(pl) = self.state.playlist(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let item_id = str_field(data, "itemId")
            .map(str::to_string)
            .filter(|s| !s.is_empty());
        if let Some(iid) = &item_id {
            if !pl.items.iter().any(|i| &i.id == iid) {
                return Err("Item not found".into());
            }
        } else if pl.items.is_empty() {
            return Err("Playlist is empty".into());
        }
        let queue_active = self.state.queue.current_extra.is_some()
            || (self.state.queue.current.is_some()
                && self.state.queue.playlist_id.is_some()
                && !self.state.queue.item_ids.is_empty());
        if queue_active {
            self.state.queue.next_up = Some(QueuePending {
                playlist_id,
                start_item_id: item_id,
            });
            let mut out = json_state(&self.state);
            out["queuedNext"] = json!(true);
            return Ok(out);
        }
        // Nothing is playing yet, so start the target now.
        let mut d = json!({ "playlistId": playlist_id });
        if let Some(iid) = item_id {
            d["startItemId"] = json!(iid);
        }
        let mut out = self.queue_set(&d)?;
        out["queuedNext"] = json!(true);
        Ok(out)
    }

    pub fn queue_next(&mut self, manual: bool) -> Value {
        // A queued "Play next" target takes priority over normal order and repeat-one.
        if let Some(pending) = self.state.queue.next_up.take() {
            if self.state.playlist(&pending.playlist_id).is_some() {
                let same_playlist = self.state.queue.playlist_id.as_deref() == Some(pending.playlist_id.as_str())
                    && !self.state.queue.item_ids.is_empty();
                if same_playlist {
                    let target_pos = match pending.start_item_id.as_deref() {
                        Some(iid) => self.state.queue.item_ids.iter().position(|id| id == iid),
                        None => Some(0),
                    };
                    if let Some(pos) = target_pos {
                        self.state.queue.current = Some(pos);
                        self.state.queue.current_extra = None;
                        self.state.queue.is_playing = true;
                        self.remember_current();
                        return json!({ "state": self.state, "ended": false });
                    }
                }
                let mut d = json!({ "playlistId": pending.playlist_id });
                if let Some(iid) = pending.start_item_id {
                    d["startItemId"] = json!(iid);
                }
                if let Ok(out) = self.queue_set(&d) {
                    return out;
                }
            }
        }
        let mut ended = false;
        let base_len = self.state.queue.item_ids.len();
        let extra_len = self.state.queue.extra.len();
        if base_len == 0 && extra_len == 0 {
            self.state.queue.current = None;
            self.state.queue.current_extra = None;
            self.state.queue.is_playing = false;
            return json!({ "state": self.state, "ended": true });
        }
        if let Some(k) = self.state.queue.current_extra {
            if !manual && self.state.queue.repeat == "one" {
                self.state.queue.is_playing = true;
            } else if k + 1 < extra_len {
                self.state.queue.current_extra = Some(k + 1);
                self.state.queue.is_playing = true;
            } else if self.state.queue.repeat == "all" {
                if base_len > 0 {
                    self.state.queue.current = Some(0);
                    self.state.queue.current_extra = None;
                } else {
                    self.state.queue.current_extra = Some(0);
                }
                self.state.queue.is_playing = true;
            } else {
                self.state.queue.is_playing = false;
                ended = true;
            }
        } else {
            match self.state.queue.current {
                None => {
                    if base_len > 0 {
                        self.state.queue.current = Some(0);
                    } else {
                        self.state.queue.current_extra = Some(0);
                    }
                    self.state.queue.is_playing = true;
                }
                Some(i) => {
                    if !manual && self.state.queue.repeat == "one" {
                        self.state.queue.is_playing = true;
                    } else if i + 1 < base_len {
                        self.state.queue.current = Some(i + 1);
                        self.state.queue.is_playing = true;
                    } else if extra_len > 0 {
                        self.state.queue.current_extra = Some(0);
                        self.state.queue.is_playing = true;
                    } else if self.state.queue.repeat == "all" {
                        self.state.queue.current = Some(0);
                        self.state.queue.is_playing = true;
                    } else {
                        self.state.queue.is_playing = false;
                        ended = true;
                    }
                }
            }
        }
        self.remember_current();
        json!({ "state": self.state, "ended": ended })
    }

    pub fn queue_prev(&mut self) -> Value {
        let base_len = self.state.queue.item_ids.len();
        let extra_len = self.state.queue.extra.len();
        if base_len == 0 && extra_len == 0 {
            self.state.queue.current = None;
            self.state.queue.current_extra = None;
            self.state.queue.is_playing = false;
            return json_state(&self.state);
        }
        let repeat_all = self.state.queue.repeat == "all";
        if let Some(k) = self.state.queue.current_extra {
            if k > 0 {
                self.state.queue.current_extra = Some(k - 1);
            } else if base_len > 0 {
                self.state.queue.current_extra = None;
                self.state.queue.current = Some(base_len - 1);
            } else if repeat_all {
                self.state.queue.current_extra = Some(extra_len - 1);
            } else {
                self.state.queue.current_extra = Some(0);
            }
            self.state.queue.is_playing = true;
            self.remember_current();
            return json_state(&self.state);
        }
        if let Some(i) = self.state.queue.current {
            if i > 0 {
                self.state.queue.current = Some(i - 1);
            } else if repeat_all {
                if extra_len > 0 {
                    self.state.queue.current_extra = Some(extra_len - 1);
                } else {
                    self.state.queue.current = Some((base_len - 1).max(i));
                }
            }
            self.state.queue.is_playing = true;
        } else if base_len > 0 {
            self.state.queue.current = Some(0);
            self.state.queue.is_playing = true;
        } else {
            self.state.queue.current_extra = Some(extra_len - 1);
            self.state.queue.is_playing = true;
        }
        self.remember_current();
        json_state(&self.state)
    }

    pub fn queue_jump(&mut self, data: &Value) -> Result<Value, String> {
        let base_len = self.state.queue.item_ids.len();
        let extra_len = self.state.queue.extra.len();
        let total = base_len + extra_len;
        if total == 0 {
            return Err("Queue is empty".into());
        }
        let index = if let Some(i) = data.get("index").and_then(Value::as_u64) {
            i as usize
        } else if let Some(item_id) = str_field(data, "itemId") {
            if let Some(pos) = self.state.queue.item_ids.iter().position(|id| id == item_id) {
                pos
            } else if let Some(pos) = self.state.queue.extra.iter().position(|e| e.item_id == item_id) {
                base_len + pos
            } else {
                return Err("Item is not in the queue".into());
            }
        } else {
            return Err("Missing queue index".into());
        };
        if index >= total {
            return Err("Queue index out of range".into());
        }
        if index < base_len {
            self.state.queue.current = Some(index);
            self.state.queue.current_extra = None;
        } else {
            self.state.queue.current_extra = Some(index - base_len);
            if base_len > 0 && self.state.queue.current.is_none() {
                self.state.queue.current = Some(0);
            }
        }
        self.state.queue.is_playing = true;
        self.remember_current();
        Ok(json_state(&self.state))
    }

    pub fn queue_move(&mut self, data: &Value) -> Result<Value, String> {
        let len = self.state.queue.item_ids.len();
        let from = data.get("from").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        let to = data.get("to").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
        if from >= len || to >= len {
            return Err("Move index out of range".into());
        }
        let cur_id = self
            .state
            .queue
            .current
            .and_then(|i| self.state.queue.item_ids.get(i).cloned());
        let item = self.state.queue.item_ids.remove(from);
        self.state.queue.item_ids.insert(to, item);
        self.state.queue.current = cur_id
            .and_then(|c| self.state.queue.item_ids.iter().position(|x| x == &c));
        Ok(json_state(&self.state))
    }

    /// Append a track or a whole playlist to the end of the current queue.
    pub fn queue_add(&mut self, data: &Value) -> Result<Value, String> {
        let playlist_id = str_field(data, "playlistId")
            .map(str::to_string)
            .or_else(|| self.state.active_playlist_id.clone())
            .ok_or_else(|| "No playlist selected".to_string())?;
        let Some(pl) = self.state.playlist(&playlist_id) else {
            return Err("Playlist not found".into());
        };
        let item_id = str_field(data, "itemId")
            .map(str::to_string)
            .filter(|s| !s.is_empty());
        let entries: Vec<QueueEntry> = if let Some(iid) = &item_id {
            if !pl.items.iter().any(|i| &i.id == iid) {
                return Err("Item not found".into());
            }
            vec![QueueEntry {
                playlist_id: playlist_id.clone(),
                item_id: iid.clone(),
                item: None,
                recommended: false,
            }]
        } else {
            if pl.items.is_empty() {
                return Err("Playlist is empty".into());
            }
            pl.items
                .iter()
                .map(|i| QueueEntry {
                    playlist_id: playlist_id.clone(),
                    item_id: i.id.clone(),
                    item: None,
                    recommended: false,
                })
                .collect()
        };
        let has_current = self.state.queue.current.is_some() || self.state.queue.current_extra.is_some();
        let has_items = !self.state.queue.item_ids.is_empty() || !self.state.queue.extra.is_empty();
        if !has_current && !has_items {
            // Nothing is queued yet: start playing the requested track or playlist.
            let mut d = json!({ "playlistId": playlist_id });
            if let Some(iid) = &item_id {
                d["startItemId"] = json!(iid);
            }
            let mut out = self.queue_set(&d)?;
            out["started"] = json!(true);
            out["queued"] = json!(entries.len());
            return Ok(out);
        }
        let count = entries.len();
        self.state.queue.extra.extend(entries);
        let mut out = json_state(&self.state);
        out["started"] = json!(false);
        out["queued"] = json!(count);
        Ok(out)
    }

    /// Play search results in an independent queue. No playlist is required or changed.
    pub fn queue_play_independent(&mut self, data: &Value) -> Result<Value, String> {
        let raw_items = data
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if raw_items.is_empty() {
            return Err("No tracks to play".into());
        }
        let now = timestamp(data);
        let mut entries: Vec<QueueEntry> = Vec::new();
        for (i, raw) in raw_items.iter().enumerate() {
            let Ok(input) = serde_json::from_value::<ItemInput>(raw.clone()) else {
                continue;
            };
            let id = self.new_id("it");
            let Ok(item) = parse::normalize_item_input(&input, id.clone(), now + i as u64) else {
                continue;
            };
            entries.push(QueueEntry {
                playlist_id: String::new(),
                item_id: id,
                item: Some(item),
                recommended: false,
            });
        }
        if entries.is_empty() {
            return Err("No playable tracks in the search results".into());
        }
        let requested = data
            .get("startIndex")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize;
        let start = requested.min(entries.len() - 1);
        self.state.queue.playlist_id = None;
        self.state.queue.item_ids.clear();
        self.state.queue.current = None;
        self.state.queue.extra = entries;
        self.state.queue.current_extra = Some(start);
        self.state.queue.next_up = None;
        self.state.queue.is_playing = true;
        self.state.queue.radio = false;
        self.remember_current();
        Ok(json_state(&self.state))
    }

    pub fn queue_clear(&mut self) -> Value {
        self.state.queue.playlist_id = None;
        self.state.queue.item_ids.clear();
        self.state.queue.current = None;
        self.state.queue.extra.clear();
        self.state.queue.current_extra = None;
        self.state.queue.is_playing = false;
        self.state.queue.next_up = None;
        self.state.queue.radio = false;
        json_state(&self.state)
    }

    /// Remove recommended entries that are not the current track.
    pub fn queue_remove_recommended(&mut self) -> Value {
        if self.state.queue.extra.iter().any(|e| e.recommended) {
            let current_old = self.state.queue.current_extra;
            let mut old_to_new: HashMap<usize, usize> = HashMap::new();
            let mut kept: Vec<QueueEntry> = Vec::new();
            for (old_idx, entry) in std::mem::take(&mut self.state.queue.extra).into_iter().enumerate() {
                if entry.recommended && Some(old_idx) != current_old {
                    continue;
                }
                old_to_new.insert(old_idx, kept.len());
                kept.push(entry);
            }
            self.state.queue.extra = kept;
            self.state.queue.current_extra = current_old.and_then(|old| old_to_new.get(&old).copied());
        }
        json_state(&self.state)
    }

    pub fn queue_set_playing(&mut self, data: &Value) -> Value {
        let playing = data.get("playing").and_then(Value::as_bool).unwrap_or(false);
        if playing {
            if self.state.queue.current.is_none() && self.state.queue.current_extra.is_none() {
                if !self.state.queue.item_ids.is_empty() {
                    self.state.queue.current = Some(0);
                } else if !self.state.queue.extra.is_empty() {
                    self.state.queue.current_extra = Some(0);
                } else if let Some(pid) = self.state.active_playlist_id.clone() {
                    if self.queue_set(&json!({ "playlistId": pid })).is_ok() {
                        return json_state(&self.state);
                    }
                    self.state.queue.is_playing = false;
                    return json_state(&self.state);
                } else {
                    self.state.queue.is_playing = false;
                    return json_state(&self.state);
                }
            }
            self.state.queue.is_playing = true;
            self.remember_current();
        } else {
            self.state.queue.is_playing = false;
        }
        json_state(&self.state)
    }

    pub fn set_volume(&mut self, data: &Value) -> Value {
        let v = data.get("volume").and_then(Value::as_f64).unwrap_or(0.8);
        let v = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.8 };
        self.state.settings.volume = (v * 1000.0).round() / 1000.0;
        json_state(&self.state)
    }

    pub fn set_target(&mut self, data: &Value) -> Result<Value, String> {
        let id = str_field(data, "playlistId").unwrap_or("");
        if !id.is_empty() && self.state.playlist(id).is_none() {
            return Err("Playlist not found".into());
        }
        self.state.settings.last_target_playlist_id = if id.is_empty() { None } else { Some(id.to_string()) };
        Ok(json_state(&self.state))
    }

    pub fn set_show_page_button(&mut self, data: &Value) -> Value {
        let visible = data.get("visible").and_then(Value::as_bool).unwrap_or(true);
        self.state.settings.show_page_button = visible;
        json_state(&self.state)
    }

    pub fn set_layout(&mut self, data: &Value) -> Value {
        if let Some(v) = data.get("sidebarWidth").and_then(Value::as_f64).filter(|v| v.is_finite()) {
            self.state.settings.sidebar_width = v.clamp(180.0, 460.0).round();
        }
        if let Some(v) = data.get("queueWidth").and_then(Value::as_f64).filter(|v| v.is_finite()) {
            self.state.settings.queue_width = v.clamp(200.0, 520.0).round();
        }
        if let Some(v) = data.get("sidebarHidden").and_then(Value::as_bool) {
            self.state.settings.sidebar_hidden = v;
        }
        if let Some(v) = data.get("queueHidden").and_then(Value::as_bool) {
            self.state.settings.queue_hidden = v;
        }
        json_state(&self.state)
    }

    pub fn set_recommend_autoplay(&mut self, data: &Value) -> Value {
        let enabled = data.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        self.state.settings.recommend_autoplay = enabled;
        json_state(&self.state)
    }

    pub fn set_appearance(&mut self, data: &Value) -> Value {
        if let Some(v) = data.get("gradientColor1").and_then(Value::as_str) {
            if let Some(color) = normalize_hex_color(v) {
                self.state.settings.gradient_color_1 = color;
            }
        }
        if let Some(v) = data.get("gradientColorMid").and_then(Value::as_str) {
            if let Some(color) = normalize_hex_color(v) {
                self.state.settings.gradient_color_mid = color;
            }
        }
        if let Some(v) = data.get("gradientColor2").and_then(Value::as_str) {
            if let Some(color) = normalize_hex_color(v) {
                self.state.settings.gradient_color_2 = color;
            }
        }
        if let Some(v) = data.get("uiSize").and_then(Value::as_f64).filter(|v| v.is_finite()) {
            self.state.settings.ui_size = (v.clamp(85.0, 125.0) / 5.0).round() * 5.0;
        }
        if let Some(v) = data.get("font").and_then(Value::as_str) {
            if matches!(v, "geist" | "martian-mono" | "roboto" | "host-grotesk") {
                self.state.settings.font = v.to_string();
            }
        }
        json_state(&self.state)
    }

    // -----------------------------------------------------------------------
    // Listening history (Veena Recap)
    // -----------------------------------------------------------------------

    /// Start a play session. Called when audio actually begins for a queue item.
    pub fn history_start(&mut self, data: &Value) -> Result<Value, String> {
        let item_id = str_field(data, "itemId")
            .map(str::to_string)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Missing itemId".to_string())?;
        let requested_pl = str_field(data, "playlistId")
            .map(str::to_string)
            .or_else(|| self.state.queue.playlist_id.clone())
            .or_else(|| self.state.active_playlist_id.clone());

        let mut found: Option<(Option<String>, Item)> = None;
        if let Some(entry) = self
            .state
            .queue
            .extra
            .iter()
            .find(|e| e.item_id == item_id && e.item.is_some())
        {
            let pid = if entry.playlist_id.is_empty() {
                None
            } else {
                Some(entry.playlist_id.clone())
            };
            found = entry.item.clone().map(|it| (pid, it));
        }
        if found.is_none() {
            if let Some(pid) = requested_pl.as_deref() {
                if let Some(pl) = self.state.playlist(pid) {
                    if let Some(it) = pl.items.iter().find(|i| i.id == item_id) {
                        found = Some((Some(pid.to_string()), it.clone()));
                    }
                }
            }
        }
        if found.is_none() {
            for pl in &self.state.playlists {
                if let Some(it) = pl.items.iter().find(|i| i.id == item_id) {
                    found = Some((Some(pl.id.clone()), it.clone()));
                    break;
                }
            }
        }
        let Some((playlist_id, item)) = found else {
            return Err("Item not found".into());
        };
        let playlist_name = playlist_id
            .as_ref()
            .and_then(|pid| self.state.playlist(pid))
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "Independent player".to_string());

        let now = timestamp(data);
        let hour = data
            .get("hour")
            .and_then(Value::as_u64)
            .map(|h| (h % 24) as u8)
            .unwrap_or_else(|| if now > 0 { ((now / 3_600_000) % 24) as u8 } else { 0 });
        let weekday = data
            .get("weekday")
            .and_then(Value::as_u64)
            .map(|d| (d % 7) as u8)
            .unwrap_or_else(|| {
                if now > 0 {
                    (((now / 86_400_000) as i64 + 4).rem_euclid(7)) as u8
                } else {
                    0
                }
            });
        let local_date = str_field(data, "localDate")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| if now > 0 { crate::stats::date_from_ms(now) } else { String::new() });

        let id = self.new_id("hr");
        self.state.history.push(PlayRecord {
            id: id.clone(),
            item_id,
            playlist_id,
            playlist_name,
            title: item.title,
            artist: item.artist,
            album: item.album,
            thumbnail: item.thumbnail,
            source: item.source,
            source_id: item.source_id,
            url: item.url,
            kind: item.kind,
            duration: item.duration,
            played_at: now,
            listened_seconds: 0.0,
            completed: false,
            hour,
            weekday,
            local_date,
        });
        let max_history = 5000usize;
        if self.state.history.len() > max_history {
            let excess = self.state.history.len() - max_history;
            self.state.history.drain(0..excess);
        }
        Ok(json!({ "playId": id }))
    }

    fn update_history_progress(&mut self, data: &Value, allow_complete: bool) -> Result<Value, String> {
        let play_id = str_field(data, "playId")
            .map(str::to_string)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Missing playId".to_string())?;
        let listened = data
            .get("listenedSeconds")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
            .clamp(0.0, 86_400.0);
        let completed = allow_complete && data.get("completed").and_then(Value::as_bool).unwrap_or(false);
        let rec = self
            .state
            .history
            .iter_mut()
            .rev()
            .find(|r| r.id == play_id)
            .ok_or_else(|| "Play session not found".to_string())?;
        if listened > rec.listened_seconds {
            rec.listened_seconds = listened;
        }
        if completed {
            rec.completed = true;
            if let Some(d) = rec.duration {
                if d > 0.0 && rec.listened_seconds < d {
                    rec.listened_seconds = d;
                }
            }
        }
        if let Some(d) = rec.duration {
            if d > 0.0 && rec.listened_seconds > d {
                rec.listened_seconds = d;
            }
        }
        Ok(json!({ "ok": true, "playId": play_id }))
    }

    /// Update listened time for an open session (pause, tab hide, periodic flush).
    pub fn history_progress(&mut self, data: &Value) -> Result<Value, String> {
        self.update_history_progress(data, false)
    }

    /// Close a session when a track ends or is left.
    pub fn history_finish(&mut self, data: &Value) -> Result<Value, String> {
        self.update_history_progress(data, true)
    }

    pub fn history_clear(&mut self) -> Value {
        let cleared = self.state.history.len();
        self.state.history.clear();
        json!({ "ok": true, "cleared": cleared })
    }

    // -----------------------------------------------------------------------
    // Search
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Recommendations & My radio
    // -----------------------------------------------------------------------

    /// Append recommendation tracks to the queue. Entries with a playlistId and
    /// itemId reference an existing library track; all other entries become
    /// standalone queue tracks (for example external search results).
    pub fn queue_append_items(&mut self, data: &Value) -> Result<Value, String> {
        let raw_items = data
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if raw_items.is_empty() {
            return Err("No tracks to append".into());
        }
        let now = timestamp(data);
        let recommended = data.get("recommended").and_then(Value::as_bool).unwrap_or(false);
        let mut added = 0usize;
        let mut entries: Vec<QueueEntry> = Vec::new();
        for (i, raw) in raw_items.iter().enumerate() {
            let pid = raw.get("playlistId").and_then(Value::as_str).unwrap_or("");
            let iid = raw.get("itemId").and_then(Value::as_str).unwrap_or("");
            if !pid.is_empty() && !iid.is_empty() {
                if let Some(pl) = self.state.playlist(pid) {
                    if pl.items.iter().any(|it| it.id == iid) {
                        entries.push(QueueEntry {
                            playlist_id: pid.to_string(),
                            item_id: iid.to_string(),
                            item: None,
                            recommended,
                        });
                        added += 1;
                        continue;
                    }
                }
            }
            let Ok(input) = serde_json::from_value::<ItemInput>(raw.clone()) else {
                continue;
            };
            let id = self.new_id("it");
            let Ok(item) = parse::normalize_item_input(&input, id.clone(), now + i as u64) else {
                continue;
            };
            entries.push(QueueEntry {
                playlist_id: String::new(),
                item_id: id,
                item: Some(item),
                recommended,
            });
            added += 1;
        }
        if entries.is_empty() {
            return Err("No playable tracks to append".into());
        }
        let empty_before = self.state.queue.current.is_none()
            && self.state.queue.current_extra.is_none()
            && self.state.queue.extra.is_empty()
            && self.state.queue.item_ids.is_empty();
        self.state.queue.extra.extend(entries);
        if empty_before {
            self.state.queue.current_extra = Some(0);
            self.state.queue.is_playing = true;
            self.remember_current();
        }
        let mut out = json_state(&self.state);
        out["added"] = json!(added);
        Ok(out)
    }

    /// Start "My radio": a weighted mix of library songs, songs played often
    /// and room for endless recommendations. The queue keeps playing because
    /// the player appends new recommendations before the end is reached.
    pub fn radio_start(&mut self, data: &Value) -> Result<Value, String> {
        let now = timestamp(data);
        let limit = data
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(15)
            .clamp(1, 100) as usize;
        let excluded_radio = self.radio_excluded_keys();
        let mut play_counts: HashMap<String, u64> = HashMap::new();
        let mut history_items: HashMap<String, PlayRecord> = HashMap::new();
        for rec in &self.state.history {
            let key = record_key(rec);
            if excluded_radio.contains(&key) {
                continue;
            }
            *play_counts.entry(key.clone()).or_insert(0) += 1;
            history_items.insert(key, rec.clone());
        }
        #[derive(Clone)]
        struct Candidate {
            entry: QueueEntry,
            weight: f64,
        }
        let mut candidates: Vec<Candidate> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let excluded_groups = self.radio_excluded_group_ids();
        for pl in &self.state.playlists {
            let group_excluded = pl
                .group_id
                .as_ref()
                .map(|gid| excluded_groups.contains(gid))
                .unwrap_or(false);
            if pl.exclude_from_radio || group_excluded {
                continue;
            }
            for item in &pl.items {
                let key = item_key(item);
                if item.exclude_from_radio || excluded_radio.contains(&key) || !seen.insert(key.clone()) {
                    continue;
                }
                let plays = play_counts.get(&key).copied().unwrap_or(0);
                let weight = (1.0 + plays as f64 * 1.8) * normalized_priority(item.priority_factor);
                candidates.push(Candidate {
                    entry: QueueEntry {
                        playlist_id: pl.id.clone(),
                        item_id: item.id.clone(),
                        item: None,
                        recommended: false,
                    },
                    weight,
                });
            }
        }
        // Tracks that were heard often but are no longer in a playlist still
        // belong in the radio.
        let mut history_list: Vec<(String, PlayRecord, u64)> = history_items
            .iter()
            .map(|(key, rec)| (key.clone(), rec.clone(), play_counts.get(key).copied().unwrap_or(0)))
            .collect();
        history_list.sort_by(|a, b| b.2.cmp(&a.2));
        for (key, rec, plays) in history_list {
            if excluded_radio.contains(&key) || !seen.insert(key) {
                continue;
            }
            let input = ItemInput {
                title: Some(rec.title.clone()),
                artist: Some(rec.artist.clone()),
                album: rec.album.clone(),
                duration: rec.duration,
                thumbnail: rec.thumbnail.clone(),
                source: Some(rec.source.clone()),
                source_id: Some(rec.source_id.clone()),
                url: Some(rec.url.clone()),
                play_url: None,
                kind: Some(rec.kind.clone()),
                priority_factor: Some(1.0),
                exclude_from_radio: None,
            };
            let id = self.new_id("it");
            let Ok(item) = parse::normalize_item_input(&input, id.clone(), now) else {
                continue;
            };
            candidates.push(Candidate {
                entry: QueueEntry {
                    playlist_id: String::new(),
                    item_id: id,
                    item: Some(item),
                    recommended: false,
                },
                weight: 1.0 + plays as f64 * 1.8,
            });
        }
        if candidates.is_empty() {
            return Err("Add songs to your playlists or play some music first.".into());
        }
        weighted_shuffle(&mut self.rng, &mut candidates, |c| c.weight);
        candidates.truncate(limit);
        let count = candidates.len();
        let entries: Vec<QueueEntry> = candidates.into_iter().map(|c| c.entry).collect();
        self.state.queue.playlist_id = None;
        self.state.queue.item_ids.clear();
        self.state.queue.current = None;
        self.state.queue.extra = entries;
        self.state.queue.current_extra = Some(0);
        self.state.queue.next_up = None;
        self.state.queue.is_playing = true;
        self.state.queue.radio = true;
        self.remember_current();
        let mut out = json_state(&self.state);
        out["count"] = json!(count);
        Ok(out)
    }

    /// Recommend tracks from the library and listening history based on a
    /// playlist or on the radio seed. External recommendations are added by the
    /// player; this keeps offline recommendations useful too.
    pub fn recommend(&mut self, data: &Value) -> Value {
        let limit = data
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(10)
            .clamp(1, 60) as usize;
        let radio = data.get("radio").and_then(Value::as_bool).unwrap_or(false);
        let playlist_id = str_field(data, "playlistId").map(str::to_string);
        let mut exclude: HashSet<String> = HashSet::new();
        if let Some(arr) = data.get("exclude").and_then(Value::as_array) {
            for raw in arr {
                if let Some(key) = raw.as_str() {
                    exclude.insert(key.to_string());
                } else if raw.is_object() {
                    exclude.insert(norm_key(
                        raw.get("source").and_then(Value::as_str).unwrap_or(""),
                        raw.get("sourceId").and_then(Value::as_str).unwrap_or(""),
                        raw.get("url").and_then(Value::as_str).unwrap_or(""),
                        raw.get("title").and_then(Value::as_str).unwrap_or(""),
                        raw.get("artist").and_then(Value::as_str).unwrap_or(""),
                    ));
                }
            }
        }
        let excluded_radio = if radio {
            self.radio_excluded_keys()
        } else {
            HashSet::new()
        };
        let mut play_counts: HashMap<String, u64> = HashMap::new();
        let mut history_items: HashMap<String, PlayRecord> = HashMap::new();
        for rec in &self.state.history {
            let key = record_key(rec);
            if radio && excluded_radio.contains(&key) {
                continue;
            }
            *play_counts.entry(key.clone()).or_insert(0) += 1;
            history_items.insert(key, rec.clone());
        }

        let mut seed_artists: HashMap<String, f64> = HashMap::new();
        let mut seed_tokens: HashSet<String> = HashSet::new();
        let mut seed_sources: HashSet<String> = HashSet::new();
        let mut seed_keys: HashSet<String> = HashSet::new();
        let mut add_seed = |title: &str, artist: &str, album: &str, source: &str, weight: f64| {
            let artist_l = artist.trim().to_lowercase();
            if !artist_l.is_empty() {
                *seed_artists.entry(artist_l).or_insert(0.0) += weight;
            }
            for token in title_tokens(title, album) {
                seed_tokens.insert(token);
            }
            let source_l = source.trim().to_lowercase();
            if !source_l.is_empty() {
                seed_sources.insert(source_l);
            }
        };
        let playlist_scope = !radio && playlist_id.is_some();
        if let Some(pl) = playlist_id.as_deref().and_then(|id| self.state.playlist(id)) {
            for item in &pl.items {
                if radio && (item.exclude_from_radio || excluded_radio.contains(&item_key(item))) {
                    continue;
                }
                seed_keys.insert(item_key(item));
                add_seed(&item.title, &item.artist, item.album.as_deref().unwrap_or(""), &item.source, 1.0);
            }
        } else {
            let mut hist: Vec<(&String, &PlayRecord, u64)> = history_items
                .iter()
                .map(|(key, rec)| (key, rec, play_counts.get(key).copied().unwrap_or(0)))
                .collect();
            hist.sort_by(|a, b| b.2.cmp(&a.2));
            hist.truncate(20);
            for (_, rec, plays) in &hist {
                add_seed(&rec.title, &rec.artist, rec.album.as_deref().unwrap_or(""), &rec.source, 0.5 + (*plays as f64).sqrt());
            }
            if hist.is_empty() {
                let excluded_groups = self.radio_excluded_group_ids();
                for pl in &self.state.playlists {
                    let group_excluded = pl
                        .group_id
                        .as_ref()
                        .map(|g| excluded_groups.contains(g))
                        .unwrap_or(false);
                    if radio && (pl.exclude_from_radio || group_excluded) {
                        continue;
                    }
                    for item in &pl.items {
                        if radio && item.exclude_from_radio {
                            continue;
                        }
                        if seed_keys.insert(item_key(item)) {
                            add_seed(&item.title, &item.artist, item.album.as_deref().unwrap_or(""), &item.source, 0.5);
                        }
                    }
                }
            }
        }

        struct Candidate {
            value: Value,
            score: f64,
        }
        let mut candidates: Vec<Candidate> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let excluded_groups = self.radio_excluded_group_ids();
        for pl in &self.state.playlists {
            let group_excluded = pl
                .group_id
                .as_ref()
                .map(|g| excluded_groups.contains(g))
                .unwrap_or(false);
            if radio && (pl.exclude_from_radio || group_excluded) {
                continue;
            }
            for item in &pl.items {
                let key = item_key(item);
                if radio && (item.exclude_from_radio || excluded_radio.contains(&key)) {
                    continue;
                }
                if !seen.insert(key.clone()) {
                    continue;
                }
                if exclude.contains(&key) || (!radio && seed_keys.contains(&key)) {
                    continue;
                }
                let artist_l = item.artist.trim().to_lowercase();
                let artist_match = !artist_l.is_empty() && seed_artists.contains_key(&artist_l);
                let shared_tokens = title_tokens(&item.title, item.album.as_deref().unwrap_or(""))
                    .iter()
                    .filter(|t| seed_tokens.contains(t.as_str()))
                    .count();
                if playlist_scope && !artist_match && shared_tokens == 0 {
                    continue;
                }
                let mut score = score_candidate(
                    &item.title,
                    &item.artist,
                    item.album.as_deref().unwrap_or(""),
                    &item.source,
                    &key,
                    normalized_priority(item.priority_factor),
                    &play_counts,
                    &seed_artists,
                    &seed_tokens,
                    &seed_sources,
                    radio,
                );
                let jitter = if radio { 0.4 } else { 0.2 };
                score += ((self.rng.next_u64() % 1000) as f64 / 1000.0) * jitter;
                candidates.push(Candidate {
                    value: json!({
                        "playlistId": pl.id,
                        "itemId": item.id,
                        "title": item.title,
                        "artist": item.artist,
                        "album": item.album,
                        "duration": item.duration,
                        "thumbnail": item.thumbnail,
                        "source": item.source,
                        "sourceId": item.source_id,
                        "url": item.url,
                        "playUrl": item.play_url,
                        "kind": item.kind,
                        "priorityFactor": item.priority_factor,
                    }),
                    score,
                });
            }
        }
        // History-only tracks that are not in any playlist can still be
        // recommended, especially for "My radio".
        for (key, rec) in &history_items {
            if seen.contains(key) || exclude.contains(key) || (!radio && seed_keys.contains(key)) {
                continue;
            }
            if radio && excluded_radio.contains(key) {
                continue;
            }
            let artist_l = rec.artist.trim().to_lowercase();
            let artist_match = !artist_l.is_empty() && seed_artists.contains_key(&artist_l);
            let shared_tokens = title_tokens(&rec.title, rec.album.as_deref().unwrap_or(""))
                .iter()
                .filter(|t| seed_tokens.contains(t.as_str()))
                .count();
            if playlist_scope && !artist_match && shared_tokens == 0 {
                continue;
            }
            seen.insert(key.clone());
            let mut score = score_candidate(
                &rec.title,
                &rec.artist,
                rec.album.as_deref().unwrap_or(""),
                &rec.source,
                key,
                1.0,
                &play_counts,
                &seed_artists,
                &seed_tokens,
                &seed_sources,
                radio,
            );
            score += 0.15;
            let input = ItemInput {
                title: Some(rec.title.clone()),
                artist: Some(rec.artist.clone()),
                album: rec.album.clone(),
                duration: rec.duration,
                thumbnail: rec.thumbnail.clone(),
                source: Some(rec.source.clone()),
                source_id: Some(rec.source_id.clone()),
                url: Some(rec.url.clone()),
                play_url: None,
                kind: Some(rec.kind.clone()),
                priority_factor: Some(1.0),
                exclude_from_radio: None,
            };
            let mut value = serde_json::to_value(&input).unwrap_or(Value::Null);
            if let Some(obj) = value.as_object_mut() {
                obj.insert("playlistId".into(), json!(""));
                obj.insert("itemId".into(), json!(""));
            }
            candidates.push(Candidate { value, score });
        }
        candidates.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        let items: Vec<Value> = candidates.into_iter().take(limit).map(|c| c.value).collect();
        json!({ "items": items })
    }

    pub fn search(&self, data: &Value) -> Value {
        let query = str_field(data, "query").unwrap_or("").trim().to_lowercase();
        let playlist_filter = str_field(data, "playlistId");
        let tokens: Vec<&str> = query.split_whitespace().collect();

        let mut matched_items: Vec<(i64, Value)> = Vec::new();
        let mut matched_playlists: Vec<Value> = Vec::new();

        for pl in &self.state.playlists {
            let pl_name_lower = pl.name.to_lowercase();
            if playlist_filter.is_none()
                && !tokens.is_empty()
                && tokens.iter().all(|t| pl_name_lower.contains(t))
            {
                matched_playlists.push(json!({
                    "id": pl.id,
                    "name": pl.name,
                    "thumbnail": pl.thumbnail,
                    "count": pl.items.len(),
                }));
            }
            if let Some(filter) = playlist_filter {
                if pl.id != filter {
                    continue;
                }
            }
            for item in &pl.items {
                let mut score: i64 = 0;
                if !tokens.is_empty() {
                    let title_l = item.title.to_lowercase();
                    let artist_l = item.artist.to_lowercase();
                    let album_l = item.album.as_deref().unwrap_or("").to_lowercase();
                    let hay = format!("{} {} {} {}", title_l, artist_l, album_l, pl_name_lower);
                    if !tokens.iter().all(|t| hay.contains(t)) {
                        continue;
                    }
                    for t in &tokens {
                        if title_l.starts_with(t) {
                            score += 4;
                        } else if title_l.contains(t) {
                            score += 3;
                        }
                        if artist_l.contains(t) {
                            score += 2;
                        }
                        if album_l.contains(t) {
                            score += 1;
                        }
                    }
                }
                matched_items.push((
                    score,
                    json!({
                        "playlistId": pl.id,
                        "playlistName": pl.name,
                        "item": item,
                        "score": score,
                    }),
                ));
            }
        }
        if !tokens.is_empty() {
            matched_items.sort_by(|a, b| b.0.cmp(&a.0));
        }
        let items: Vec<Value> = matched_items.into_iter().map(|(_, v)| v).collect();
        json!({
            "items": items,
            "playlists": matched_playlists,
            "query": query,
        })
    }
}
