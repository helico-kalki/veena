//! Veena Recap: aggregates the listening history and library into recap data.

use crate::model::{Item, PlayRecord, State};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const PERIOD_YEAR: &str = "year";
pub const PERIOD_MONTH: &str = "month";
pub const PERIOD_ALL: &str = "all";

const DAY_MS: u64 = 86_400_000;

fn str_at<'a>(data: &'a Value, key: &str) -> Option<&'a str> {
    data.get(key).and_then(Value::as_str)
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// Days since 1970-01-01 -> (year, month, day). Hinnant's civil_from_days.
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// (year, month, day) -> days since 1970-01-01. Hinnant's days_from_civil.
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

fn year_of_ms(ms: u64) -> i64 {
    civil_from_days((ms / DAY_MS) as i64).0
}

pub fn date_from_ms(ms: u64) -> String {
    let (y, m, d) = civil_from_days((ms / DAY_MS) as i64);
    format!("{:04}-{:02}-{:02}", y, m, d)
}

fn hour_label(hour: u8) -> String {
    let h = hour % 24;
    let (h12, suffix) = match h {
        0 => (12, "AM"),
        1..=11 => (h, "AM"),
        12 => (12, "PM"),
        _ => (h - 12, "PM"),
    };
    format!("{} {}", h12, suffix)
}

fn source_key(source: &str, kind: &str, url: &str) -> (&'static str, &'static str, &'static str) {
    match source {
        "youtube" => {
            if kind == "track" || url.contains("music.youtube.com") {
                ("ytmusic", "YouTube Music", "youtube")
            } else {
                ("youtube", "YouTube", "youtube")
            }
        }
        "soundcloud" => ("soundcloud", "SoundCloud", "soundcloud"),
        "spotify" => ("spotify", "Spotify", "spotify"),
        "direct" => {
            if kind == "video" {
                ("video", "Video", "direct")
            } else {
                ("audio", "Audio", "direct")
            }
        }
        _ => ("other", "Other", "direct"),
    }
}

fn daypart_of(hour: u8) -> &'static str {
    match hour % 24 {
        5..=11 => "morning",
        12..=16 => "afternoon",
        17..=21 => "evening",
        _ => "night",
    }
}

fn daypart_label(key: &str) -> &'static str {
    match key {
        "morning" => "Morning",
        "afternoon" => "Afternoon",
        "evening" => "Evening",
        _ => "Night",
    }
}

fn persona_for(key: &str) -> (&'static str, &'static str) {
    match key {
        "morning" => ("Early Bird", "You like your first coffee with a soundtrack."),
        "afternoon" => ("Afternoon Groover", "You keep the energy high all day."),
        "evening" => ("Evening Listener", "Sunset is your favorite opening act."),
        _ => ("Night Owl", "The world goes quiet and you press play."),
    }
}

fn clean_artist(value: &str) -> String {
    let t = value.trim();
    if t.is_empty() {
        "Unknown artist".to_string()
    } else {
        t.to_string()
    }
}

fn item_artist(item: &Item) -> String {
    clean_artist(&item.artist)
}

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

#[derive(Default)]
struct TrackAgg {
    key: String,
    title: String,
    artist: String,
    thumbnail: Option<String>,
    source: String,
    source_id: String,
    url: String,
    kind: String,
    duration: f64,
    plays: u64,
    seconds: f64,
}

impl TrackAgg {
    fn observe(&mut self, rec: &PlayRecord) {
        self.plays += 1;
        self.seconds += rec.listened_seconds.max(0.0);
        if self.title.trim().is_empty() && !rec.title.trim().is_empty() {
            self.title = rec.title.trim().to_string();
        }
        if (self.artist.trim().is_empty() || self.artist == "Unknown artist") && !rec.artist.trim().is_empty() {
            self.artist = rec.artist.trim().to_string();
        }
        if self.thumbnail.is_none() {
            self.thumbnail = rec.thumbnail.clone().filter(|t| t.starts_with("http"));
        }
        if self.duration <= 0.0 {
            if let Some(d) = rec.duration {
                if d > 0.0 {
                    self.duration = d;
                }
            }
        }
        if self.url.is_empty() && !rec.url.trim().is_empty() {
            self.url = rec.url.clone();
            self.source = rec.source.clone();
            self.source_id = rec.source_id.clone();
            self.kind = rec.kind.clone();
        }
        if self.title.trim().is_empty() {
            self.title = "Unknown track".to_string();
        }
        if self.artist.trim().is_empty() {
            self.artist = "Unknown artist".to_string();
        }
    }

    fn to_json(&self) -> Value {
        let (_, label, _) = source_key(&self.source, &self.kind, &self.url);
        json!({
            "key": self.key,
            "title": self.title,
            "artist": self.artist,
            "thumbnail": self.thumbnail,
            "source": self.source,
            "sourceId": self.source_id,
            "sourceLabel": label,
            "url": self.url,
            "kind": self.kind,
            "duration": if self.duration > 0.0 { Some(round3(self.duration)) } else { None },
            "plays": self.plays,
            "seconds": round3(self.seconds),
        })
    }
}

fn track_key(rec: &PlayRecord) -> String {
    let sid = if !rec.source_id.trim().is_empty() {
        rec.source_id.trim()
    } else if !rec.url.trim().is_empty() {
        rec.url.trim()
    } else {
        rec.item_id.trim()
    };
    if sid.is_empty() {
        format!("{}|{}", rec.title.trim().to_lowercase(), rec.artist.trim().to_lowercase())
    } else {
        format!("{}|{}", rec.source.trim().to_lowercase(), sid.to_lowercase())
    }
}

fn playlist_key(rec: &PlayRecord) -> String {
    if let Some(id) = rec.playlist_id.as_deref() {
        if !id.trim().is_empty() {
            return id.trim().to_string();
        }
    }
    format!("name:{}", rec.playlist_name.trim().to_lowercase())
}

struct ArtistAgg {
    name: String,
    plays: u64,
    seconds: f64,
    tracks: HashSet<String>,
    thumbs: HashMap<String, u32>,
    titles: HashMap<String, u32>,
    title_order: Vec<String>,
}

impl ArtistAgg {
    fn new(name: String) -> Self {
        Self {
            name,
            plays: 0,
            seconds: 0.0,
            tracks: HashSet::new(),
            thumbs: HashMap::new(),
            titles: HashMap::new(),
            title_order: Vec::new(),
        }
    }

    fn observe(&mut self, rec: &PlayRecord, tk: &str, title: &str) {
        self.plays += 1;
        self.seconds += rec.listened_seconds.max(0.0);
        self.tracks.insert(tk.to_string());
        if let Some(t) = rec.thumbnail.as_deref() {
            if t.starts_with("http") {
                *self.thumbs.entry(t.to_string()).or_insert(0) += 1;
            }
        }
        if !self.titles.contains_key(title) {
            self.title_order.push(title.to_string());
        }
        *self.titles.entry(title.to_string()).or_insert(0) += 1;
    }

    fn thumbnail(&self) -> Option<String> {
        self.thumbs
            .iter()
            .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
            .map(|(url, _)| url.clone())
    }

    fn top_track(&self) -> String {
        self.title_order
            .iter()
            .max_by(|a, b| {
                let ac = self.titles.get(*a).copied().unwrap_or(0);
                let bc = self.titles.get(*b).copied().unwrap_or(0);
                ac.cmp(&bc).then_with(|| b.cmp(a))
            })
            .cloned()
            .unwrap_or_default()
    }
}

struct PlaylistAgg {
    id: String,
    name: String,
    plays: u64,
    seconds: f64,
    tracks: HashSet<String>,
    thumbs: Vec<String>,
}

impl PlaylistAgg {
    fn observe(&mut self, rec: &PlayRecord, tk: &str) {
        self.plays += 1;
        self.seconds += rec.listened_seconds.max(0.0);
        self.tracks.insert(tk.to_string());
        if let Some(t) = rec.thumbnail.as_deref() {
            if t.starts_with("http") && !self.thumbs.iter().any(|x| x == t) && self.thumbs.len() < 4 {
                self.thumbs.push(t.to_string());
            }
        }
        if !rec.playlist_name.trim().is_empty() && self.name.trim().is_empty() {
            self.name = rec.playlist_name.trim().to_string();
        }
    }
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

pub fn recap(state: &State, data: &Value) -> Result<Value, String> {
    let now = data.get("now").and_then(Value::as_u64).unwrap_or(0);
    let now_ms = if now == 0 { 0 } else { now };
    let year = if now_ms > 0 { year_of_ms(now_ms) } else { 1970 };

    let period_raw = str_at(data, "period").unwrap_or(PERIOD_YEAR).to_lowercase();
    let period = match period_raw.as_str() {
        PERIOD_MONTH | "30d" => PERIOD_MONTH,
        PERIOD_ALL => PERIOD_ALL,
        _ => PERIOD_YEAR,
    };
    let start_ms: u64 = match period {
        PERIOD_ALL => 0,
        PERIOD_MONTH => now_ms.saturating_sub(30 * DAY_MS),
        _ => {
            let start_days = days_from_civil(year, 1, 1);
            (start_days.max(0) as u64) * DAY_MS
        }
    };
    let period_label = match period {
        PERIOD_ALL => "All time".to_string(),
        PERIOD_MONTH => "Last 30 days".to_string(),
        _ => year.to_string(),
    };

    // ---- Select records in range -------------------------------------------------
    let records: Vec<&PlayRecord> = state
        .history
        .iter()
        .filter(|r| {
            let at = r.played_at;
            if period == PERIOD_ALL {
                return true;
            }
            at >= start_ms && (now_ms == 0 || at <= now_ms + DAY_MS)
        })
        .collect();

    let plays = records.len() as u64;
    let total_seconds: f64 = records.iter().map(|r| r.listened_seconds.max(0.0)).sum();
    let metric_seconds = total_seconds > 0.0;

    // ---- Tracks ------------------------------------------------------------------
    let mut tracks: HashMap<String, TrackAgg> = HashMap::new();
    for rec in &records {
        let key = track_key(rec);
        let entry = tracks.entry(key.clone()).or_insert_with(|| TrackAgg {
            key,
            ..Default::default()
        });
        entry.observe(rec);
    }
    let mut track_list: Vec<TrackAgg> = tracks.into_values().collect();
    track_list.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| b.seconds.partial_cmp(&a.seconds).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });
    let top_tracks: Vec<Value> = track_list.iter().take(5).map(|t| t.to_json()).collect();
    let unique_tracks = track_list.len() as u64;

    // ---- Artists -----------------------------------------------------------------
    let mut artists: HashMap<String, ArtistAgg> = HashMap::new();
    for rec in &records {
        let artist = clean_artist(&rec.artist);
        let key = artist.to_lowercase();
        let tk = track_key(rec);
        let title = if rec.title.trim().is_empty() { "Unknown track" } else { rec.title.trim() };
        let entry = artists
            .entry(key)
            .or_insert_with(|| ArtistAgg::new(artist.clone()));
        // Prefer the most recently seen display spelling.
        if !rec.artist.trim().is_empty() {
            entry.name = rec.artist.trim().to_string();
        }
        entry.observe(rec, &tk, title);
    }
    let mut artist_list: Vec<ArtistAgg> = artists.into_values().collect();
    artist_list.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| b.seconds.partial_cmp(&a.seconds).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let unique_artists = artist_list.len() as u64;
    let top_artists: Vec<Value> = artist_list
        .iter()
        .take(5)
        .map(|a| {
            json!({
                "name": a.name,
                "plays": a.plays,
                "seconds": round3(a.seconds),
                "tracks": a.tracks.len(),
                "thumbnail": a.thumbnail(),
                "topTrack": a.top_track(),
            })
        })
        .collect();

    // ---- Sources -----------------------------------------------------------------
    #[derive(Default, Clone)]
    struct SourceAgg {
        key: String,
        label: String,
        plays: u64,
        seconds: f64,
        tracks: HashSet<String>,
    }
    let mut source_map: HashMap<String, SourceAgg> = HashMap::new();
    for rec in &records {
        let (key, label, _) = source_key(&rec.source, &rec.kind, &rec.url);
        let entry = source_map.entry(key.to_string()).or_insert_with(|| SourceAgg {
            key: key.to_string(),
            label: label.to_string(),
            ..Default::default()
        });
        entry.plays += 1;
        entry.seconds += rec.listened_seconds.max(0.0);
        entry.tracks.insert(track_key(rec));
    }
    let mut source_list: Vec<SourceAgg> = source_map.into_values().collect();
    source_list.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| b.seconds.partial_cmp(&a.seconds).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.key.cmp(&b.key))
    });
    let source_metric = |s: &SourceAgg| if metric_seconds { s.seconds } else { s.plays as f64 };
    let source_total: f64 = source_list.iter().map(source_metric).sum();
    let sources: Vec<Value> = source_list
        .iter()
        .map(|s| {
            json!({
                "key": s.key,
                "label": s.label,
                "plays": s.plays,
                "seconds": round3(s.seconds),
                "share": if source_total > 0.0 { round3(source_metric(s) / source_total) } else { 0.0 },
            })
        })
        .collect();

    // ---- Playlists ---------------------------------------------------------------
    let mut playlist_map: HashMap<String, PlaylistAgg> = HashMap::new();
    for rec in &records {
        let key = playlist_key(rec);
        let entry = playlist_map.entry(key.clone()).or_insert_with(|| PlaylistAgg {
            id: rec.playlist_id.clone().unwrap_or_default(),
            name: rec.playlist_name.trim().to_string(),
            plays: 0,
            seconds: 0.0,
            tracks: HashSet::new(),
            thumbs: Vec::new(),
        });
        if !rec.playlist_name.trim().is_empty() {
            entry.name = rec.playlist_name.trim().to_string();
        }
        if entry.id.is_empty() {
            if let Some(id) = rec.playlist_id.as_deref() {
                if !id.trim().is_empty() {
                    entry.id = id.trim().to_string();
                }
            }
        }
        entry.observe(rec, &track_key(rec));
    }
    let mut playlist_list: Vec<PlaylistAgg> = playlist_map.into_values().collect();
    playlist_list.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| b.seconds.partial_cmp(&a.seconds).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let unique_playlists = playlist_list.len() as u64;
    let top_playlists: Vec<Value> = playlist_list
        .iter()
        .take(5)
        .map(|p| {
            json!({
                "id": p.id,
                "name": if p.name.trim().is_empty() { "Playlist" } else { p.name.trim() },
                "plays": p.plays,
                "seconds": round3(p.seconds),
                "tracks": p.tracks.len(),
                "thumbs": p.thumbs,
            })
        })
        .collect();

    // ---- Listening clock: hours, dayparts, weekdays, days -------------------------
    let mut hourly = [0f64; 24];
    let mut hourly_plays = [0u64; 24];
    let mut dayparts: HashMap<&'static str, (u64, f64)> = HashMap::new();
    let mut weekdays = [(0u64, 0f64); 7]; // (plays, seconds) indexed Sunday=0
    let mut days: HashMap<String, (u64, f64)> = HashMap::new();

    for rec in &records {
        let hour = (rec.hour % 24) as usize;
        hourly[hour] += if metric_seconds { rec.listened_seconds.max(0.0) } else { 1.0 };
        hourly_plays[hour] += 1;
        let dp = dayparts.entry(daypart_of(rec.hour)).or_insert((0, 0.0));
        dp.0 += 1;
        dp.1 += rec.listened_seconds.max(0.0);
        let wd = (rec.weekday % 7) as usize;
        weekdays[wd].0 += 1;
        weekdays[wd].1 += rec.listened_seconds.max(0.0);
        let date = if rec.local_date.trim().is_empty() {
            if rec.played_at > 0 { date_from_ms(rec.played_at) } else { String::new() }
        } else {
            rec.local_date.trim().to_string()
        };
        if !date.is_empty() {
            let d = days.entry(date).or_insert((0, 0.0));
            d.0 += 1;
            d.1 += rec.listened_seconds.max(0.0);
        }
    }
    let unique_days = days.len() as u64;

    // Peak hour: by chosen metric, breaking ties by plays, then earliest hour.
    let mut peak_hour: u8 = 0;
    let mut peak_val = -1.0f64;
    for h in 0..24 {
        let v = hourly[h];
        if v > peak_val + 1e-9 {
            peak_val = v;
            peak_hour = h as u8;
        }
    }
    let dp_metric = |(p, s): (u64, f64)| if metric_seconds { s } else { p as f64 };
    let dp_total: f64 = dayparts.values().map(|&v| dp_metric(v)).sum();
    let dp_list: Vec<(&'static str, u64, f64, f64)> = ["morning", "afternoon", "evening", "night"]
        .iter()
        .map(|&k| {
            let (p, s) = dayparts.get(k).copied().unwrap_or((0, 0.0));
            let m = dp_metric((p, s));
            (k, p, s, if dp_total > 0.0 { m / dp_total } else { 0.0 })
        })
        .collect();
    let peak_daypart = dp_list
        .iter()
        .max_by(|a, b| {
            let av = if metric_seconds { a.2 } else { a.1 as f64 };
            let bv = if metric_seconds { b.2 } else { b.1 as f64 };
            av.partial_cmp(&bv)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.1.cmp(&a.1))
        })
        .map(|x| x.0)
        .unwrap_or("night");
    let (persona_title, persona_blurb) = persona_for(peak_daypart);
    let dayparts_json: Vec<Value> = dp_list
        .iter()
        .map(|(k, p, s, share)| {
            json!({
                "key": k,
                "label": daypart_label(k),
                "plays": p,
                "seconds": round3(*s),
                "share": round3(*share),
            })
        })
        .collect();

    const WEEKDAY_LABELS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let wd_metric = |(p, s): (u64, f64)| if metric_seconds { s } else { p as f64 };
    let mut top_wd_idx = 0usize;
    for i in 1..7 {
        if wd_metric(weekdays[i]) > wd_metric(weekdays[top_wd_idx]) + 1e-9 {
            top_wd_idx = i;
        }
    }
    let weekdays_json: Vec<Value> = (0..7)
        .map(|i| {
            json!({
                "label": WEEKDAY_LABELS[i],
                "plays": weekdays[i].0,
                "seconds": round3(weekdays[i].1),
            })
        })
        .collect();

    let mut day_list: Vec<(&String, &(u64, f64))> = days.iter().collect();
    day_list.sort_by(|a, b| {
        let av = if metric_seconds { a.1 .1 } else { a.1 .0 as f64 };
        let bv = if metric_seconds { b.1 .1 } else { b.1 .0 as f64 };
        bv.partial_cmp(&av)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(b.0))
    });
    let top_day = day_list.first().map(|(date, (p, s))| {
        json!({
            "date": date,
            "plays": p,
            "seconds": round3(*s),
        })
    });
    let top_weekday = WEEKDAY_LABELS[top_wd_idx].to_string();

    // ---- Library snapshot (used for the empty state and summaries) ----------------
    let mut lib_tracks = 0u64;
    let mut lib_seconds = 0.0f64;
    let mut lib_artists: HashMap<String, (String, u64, f64, Option<String>)> = HashMap::new();
    let mut lib_sources: HashMap<String, (String, u64, f64)> = HashMap::new();
    for pl in &state.playlists {
        for item in &pl.items {
            lib_tracks += 1;
            let dur = item.duration.unwrap_or(0.0).max(0.0);
            lib_seconds += dur;
            let artist = item_artist(item);
            let entry = lib_artists
                .entry(artist.to_lowercase())
                .or_insert_with(|| (artist.clone(), 0, 0.0, None));
            entry.0 = artist;
            entry.1 += 1;
            entry.2 += dur;
            if entry.3.is_none() && item.thumbnail.as_deref().map(|t| t.starts_with("http")).unwrap_or(false) {
                entry.3 = item.thumbnail.clone();
            }
            let (skey, slabel, _) = source_key(&item.source, &item.kind, &item.url);
            let se = lib_sources
                .entry(skey.to_string())
                .or_insert_with(|| (slabel.to_string(), 0, 0.0));
            se.1 += 1;
            se.2 += dur;
        }
    }
    let mut lib_artist_list: Vec<(String, u64, f64, Option<String>)> = lib_artists.into_values().collect();
    lib_artist_list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal)).then_with(|| a.0.cmp(&b.0)));
    let mut lib_source_list: Vec<(String, String, u64, f64)> = lib_sources
        .into_iter()
        .map(|(k, (label, tracks, secs))| (k, label, tracks, secs))
        .collect();
    lib_source_list.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    let lib_source_total: u64 = lib_source_list.iter().map(|s| s.2).sum();
    let library = json!({
        "playlists": state.playlists.len() as u64,
        "tracks": lib_tracks,
        "seconds": round3(lib_seconds),
        "artists": lib_artist_list.iter().take(5).map(|(name, tracks, secs, thumb)| json!({
            "name": name,
            "tracks": tracks,
            "seconds": round3(*secs),
            "thumbnail": thumb,
        })).collect::<Vec<Value>>(),
        "sources": lib_source_list.iter().map(|(key, label, tracks, secs)| json!({
            "key": key,
            "label": label,
            "tracks": tracks,
            "seconds": round3(*secs),
            "share": if lib_source_total > 0 { round3(*tracks as f64 / lib_source_total as f64) } else { 0.0 },
        })).collect::<Vec<Value>>(),
    });

    // ---- Totals ------------------------------------------------------------------
    let total_seconds_rounded = round3(total_seconds);
    let total_minutes = (total_seconds / 60.0).floor() as u64;
    let hours = total_minutes / 60;
    let minutes_part = total_minutes % 60;
    let song_equivalent = (total_seconds / 180.0).round() as u64;

    Ok(json!({
        "period": period,
        "periodLabel": period_label,
        "year": year,
        "generatedAt": now_ms,
        "hasPlays": plays > 0,
        "totals": {
            "seconds": total_seconds_rounded,
            "minutes": total_minutes,
            "hours": hours,
            "minutesPart": minutes_part,
            "plays": plays,
            "uniqueTracks": unique_tracks,
            "uniqueArtists": unique_artists,
            "uniquePlaylists": unique_playlists,
            "uniqueDays": unique_days,
            "songEquivalent": song_equivalent,
        },
        "topTracks": top_tracks,
        "topArtists": top_artists,
        "sources": sources,
        "topPlaylists": top_playlists,
        "hourly": hourly.iter().map(|v| round3(*v)).collect::<Vec<f64>>(),
        "hourlyPlays": hourly_plays.iter().copied().collect::<Vec<u64>>(),
        "hourlyUnit": if metric_seconds { "seconds" } else { "plays" },
        "peakHour": peak_hour,
        "peakHourLabel": hour_label(peak_hour),
        "dayparts": dayparts_json,
        "persona": {
            "key": peak_daypart,
            "title": persona_title,
            "blurb": persona_blurb,
        },
        "weekdays": weekdays_json,
        "topWeekday": top_weekday,
        "topDay": top_day,
        "library": library,
    }))
}
