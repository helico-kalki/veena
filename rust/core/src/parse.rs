//! URL classification and parsers for YouTube / YouTube Music / SoundCloud data.

use crate::model::{Item, ItemInput};
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/// Trim, collapse whitespace, and decode a few common HTML entities.
pub fn clean_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut last_space = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !last_space && !out.is_empty() {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(ch);
            last_space = false;
        }
    }
    let trimmed = out.trim().to_string();
    html_unescape(&trimmed)
}

fn html_unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let rest = &s[i..];
            let mut replaced = false;
            for (ent, val) in [
                ("&amp;", "&"),
                ("&lt;", "<"),
                ("&gt;", ">"),
                ("&quot;", "\""),
                ("&#39;", "'"),
                ("&#x27;", "'"),
                ("&apos;", "'"),
                ("&nbsp;", " "),
            ] {
                if rest.starts_with(ent) {
                    out.push_str(val);
                    i += ent.len();
                    replaced = true;
                    break;
                }
            }
            if replaced {
                continue;
            }
        }
        // copy one UTF-8 char
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Text of a YouTube text object: `{simpleText}`, `{runs:[{text}]}`, `{content}` or a plain string.
pub fn text_of(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Object(map) => {
            if let Some(s) = map.get("simpleText").and_then(Value::as_str) {
                return s.to_string();
            }
            if let Some(runs) = map.get("runs").and_then(Value::as_array) {
                let mut out = String::new();
                for r in runs {
                    if let Some(t) = r.get("text").and_then(Value::as_str) {
                        out.push_str(t);
                    }
                }
                return out;
            }
            if let Some(c) = map.get("content").and_then(Value::as_str) {
                return c.to_string();
            }
            if let Some(t) = map.get("text") {
                if !t.is_null() {
                    return text_of(t);
                }
            }
            String::new()
        }
        _ => String::new(),
    }
}

/// Parse "4:03", "1:02:03" into seconds.
pub fn parse_clock(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() || !s.contains(':') {
        return None;
    }
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() > 3 {
        return None;
    }
    let mut secs = 0.0;
    for (i, p) in parts.iter().enumerate() {
        let p = p.trim();
        if p.is_empty() || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let n: f64 = p.parse().ok()?;
        if i + 1 == parts.len() {
            secs += n;
        } else {
            let remaining = parts.len() - 1 - i;
            secs += n * 60f64.powi(remaining as i32);
        }
    }
    if secs > 0.0 {
        Some(secs)
    } else {
        None
    }
}

/// Parse labels like "4 minutes, 3 seconds" or "1 hour, 2 minutes, 3 seconds".
pub fn parse_duration_label(s: &str) -> Option<f64> {
    if let Some(c) = parse_clock(s) {
        return Some(c);
    }
    let lower = s.to_lowercase();
    let mut total = 0.0;
    let mut pending: Option<f64> = None;
    let mut found = false;
    for raw in lower.split(|c: char| c.is_whitespace() || c == ',' || c == ';') {
        let w = raw.trim();
        if w.is_empty() {
            continue;
        }
        if let Ok(n) = w.parse::<f64>() {
            pending = Some(n);
            continue;
        }
        if let Some(n) = pending.take() {
            if w.starts_with("hour") || w == "hr" || w == "hrs" || w == "h" {
                total += n * 3600.0;
                found = true;
            } else if w.starts_with("minute") || w == "min" || w == "mins" || w == "m" {
                total += n * 60.0;
                found = true;
            } else if w.starts_with("second") || w == "sec" || w == "secs" || w == "s" {
                total += n;
                found = true;
            }
        }
    }
    if found && total > 0.0 {
        Some(total)
    } else {
        None
    }
}

fn is_unavailable_title(t: &str) -> bool {
    let l = t.trim().to_lowercase();
    l.is_empty()
        || l.contains("[unavailable]")
        || l == "[deleted video]"
        || l == "[private video]"
        || l == "deleted video"
        || l == "private video"
}

// ---------------------------------------------------------------------------
// JSON tree helpers
// ---------------------------------------------------------------------------

pub fn find_first<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(map) => {
            if let Some(found) = map.get(key) {
                return Some(found);
            }
            for child in map.values() {
                if let Some(found) = find_first(child, key) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for child in arr {
                if let Some(found) = find_first(child, key) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

pub fn find_all<'a>(v: &'a Value, key: &str, out: &mut Vec<&'a Value>) {
    match v {
        Value::Object(map) => {
            if let Some(found) = map.get(key) {
                out.push(found);
            }
            for child in map.values() {
                find_all(child, key, out);
            }
        }
        Value::Array(arr) => {
            for child in arr {
                find_all(child, key, out);
            }
        }
        _ => {}
    }
}

fn best_thumb_from_array(thumbs: &Value) -> Option<String> {
    let arr = thumbs.as_array()?;
    let mut best: Option<(f64, String)> = None;
    for t in arr {
        if let Some(u) = t.get("url").and_then(Value::as_str) {
            if !u.starts_with("http") {
                continue;
            }
            let w = t.get("width").and_then(Value::as_f64).unwrap_or(0.0);
            let h = t.get("height").and_then(Value::as_f64).unwrap_or(0.0);
            let score = w * h;
            let replace = match &best {
                None => true,
                Some((s, _)) => score >= *s,
            };
            if replace {
                best = Some((score, u.to_string()));
            }
        }
    }
    best.map(|(_, u)| u)
}

fn yt_thumbnail(obj: &Value) -> Option<String> {
    obj.get("thumbnails").and_then(best_thumb_from_array)
}

fn value_to_id(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn yt_fallback_thumbnail(video_id: &str) -> String {
    format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video_id)
}

// ---------------------------------------------------------------------------
// URL classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum UrlKind {
    YouTubeVideo(String),
    YouTubePlaylist(String),
    SoundCloudTrack(String),
    SoundCloudSet(String),
    SpotifyTrack(String),
    SpotifyPlaylist(String),
    DirectAudio(String),
    DirectVideo(String),
    Unknown,
}

impl UrlKind {
    pub fn source(&self) -> &'static str {
        match self {
            UrlKind::YouTubeVideo(_) | UrlKind::YouTubePlaylist(_) => "youtube",
            UrlKind::SoundCloudTrack(_) | UrlKind::SoundCloudSet(_) => "soundcloud",
            UrlKind::SpotifyTrack(_) | UrlKind::SpotifyPlaylist(_) => "spotify",
            UrlKind::DirectAudio(_) | UrlKind::DirectVideo(_) => "direct",
            UrlKind::Unknown => "",
        }
    }

    pub fn source_id(&self) -> Option<&str> {
        match self {
            UrlKind::YouTubeVideo(id)
            | UrlKind::YouTubePlaylist(id)
            | UrlKind::SoundCloudTrack(id)
            | UrlKind::SoundCloudSet(id)
            | UrlKind::SpotifyTrack(id)
            | UrlKind::SpotifyPlaylist(id) => Some(id),
            UrlKind::DirectAudio(url) | UrlKind::DirectVideo(url) => Some(url),
            UrlKind::Unknown => None,
        }
    }

    pub fn default_kind(&self) -> &'static str {
        match self {
            UrlKind::YouTubePlaylist(_) => "playlist",
            UrlKind::SoundCloudSet(_) | UrlKind::SpotifyPlaylist(_) => "playlist",
            UrlKind::YouTubeVideo(_) | UrlKind::SoundCloudTrack(_) | UrlKind::SpotifyTrack(_) => "track",
            UrlKind::DirectAudio(_) => "audio",
            UrlKind::DirectVideo(_) => "video",
            UrlKind::Unknown => "",
        }
    }
}

fn is_sc_reserved_first(s: &str) -> bool {
    matches!(
        s,
        "discover"
            | "search"
            | "stream"
            | "you"
            | "upload"
            | "charts"
            | "tags"
            | "people"
            | "settings"
            | "messages"
            | "notifications"
            | "mobile"
            | "terms-of-use"
            | "pages"
            | "imprint"
            | "jobs"
            | "artists"
            | "stations"
            | "imprints"
            | "community"
            | "signin"
            | "signup"
            | "logout"
            | "oauth"
            | "connect"
            | "tracks"
            | "sets"
            | "popular"
            | "new"
            | "playlists"
            | "feed"
            | "library"
            | "history"
            | "likes"
            | "following"
            | "followers"
            | "downloads"
            | "purchases"
            | "terms"
            | "privacy"
            | "about"
            | "blog"
            | "developers"
            | "help"
            | "soundcloud"
    )
}

fn is_sc_reserved_second(s: &str) -> bool {
    matches!(
        s,
        "sets"
            | "likes"
            | "tracks"
            | "followers"
            | "following"
            | "comments"
            | "reposts"
            | "popular-tracks"
            | "albums"
            | "spotlight"
            | "playlists"
            | "tabs"
            | "stats"
            | "recommended"
            | "related"
            | "sounds"
    )
}

fn classify_extension(path: &str) -> Option<&'static str> {
    let lower = path.to_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    match ext {
        "mp3" | "m4a" | "aac" | "ogg" | "oga" | "opus" | "wav" | "flac" => Some("audio"),
        "mp4" | "m4v" | "mov" | "webm" | "ogv" => Some("video"),
        _ => None,
    }
}

/// Classify a media page URL into a source and source id.
pub fn classify_url(input: &str) -> UrlKind {
    let input = input.trim();
    if input.is_empty() {
        return UrlKind::Unknown;
    }
    let parsed = match Url::parse(input) {
        Ok(u) => u,
        Err(_) => return UrlKind::Unknown,
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return UrlKind::Unknown;
    }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    let host = host.trim_start_matches("www.").trim_start_matches("m.");
    let path = parsed.path().to_string();
    let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();

    if host == "music.youtube.com" {
        // YouTube Music
        if path == "/watch" {
            if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
                let v = v.trim().to_string();
                if !v.is_empty() {
                    return UrlKind::YouTubeVideo(v);
                }
            }
        }
        if path == "/playlist" {
            if let Some((_, l)) = parsed.query_pairs().find(|(k, _)| k == "list") {
                let l = l.trim().to_string();
                if !l.is_empty() {
                    return UrlKind::YouTubePlaylist(l);
                }
            }
        }
        if path.starts_with("/browse/VL") {
            if let Some(first) = segs.first() {
                let rest = first.trim_start_matches("browse/").trim_start_matches("VL");
                if !rest.is_empty() {
                    return UrlKind::YouTubePlaylist(rest.to_string());
                }
            }
        }
        return UrlKind::Unknown;
    }

    if host == "youtube.com" || host == "youtu.be" || host == "music.youtube.com" {
        if host == "youtu.be" {
            if let Some(first) = segs.first() {
                let id = first.split('?').next().unwrap_or("").trim();
                if !id.is_empty() {
                    return UrlKind::YouTubeVideo(id.to_string());
                }
            }
        }
        if path == "/watch" {
            if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
                let v = v.trim().to_string();
                if !v.is_empty() {
                    return UrlKind::YouTubeVideo(v);
                }
            }
        }
        if path == "/playlist" {
            if let Some((_, l)) = parsed.query_pairs().find(|(k, _)| k == "list") {
                let l = l.trim().to_string();
                if !l.is_empty() {
                    return UrlKind::YouTubePlaylist(l);
                }
            }
        }
        if segs.len() >= 2 && (segs[0] == "shorts" || segs[0] == "embed" || segs[0] == "live") {
            return UrlKind::YouTubeVideo(segs[1].to_string());
        }
        return UrlKind::Unknown;
    }

    if host == "soundcloud.com" {
        // Sets look like /<user>/sets/<slug>.
        if segs.len() >= 3 && segs[1] == "sets" {
            let sid = format!("{}/sets/{}", segs[0], segs[2]);
            return UrlKind::SoundCloudSet(sid);
        }
        if segs.len() >= 2
            && !is_sc_reserved_first(segs[0])
            && !is_sc_reserved_second(segs[1])
        {
            let sid = format!("{}/{}", segs[0], segs[1]);
            return UrlKind::SoundCloudTrack(sid);
        }
        return UrlKind::Unknown;
    }

    if host == "open.spotify.com" {
        let mut base = 0usize;
        if segs.first().copied() == Some("embed") {
            base = 1;
        }
        if segs.len() > base + 1 {
            match segs[base] {
                "track" => return UrlKind::SpotifyTrack(segs[base + 1].to_string()),
                "playlist" => return UrlKind::SpotifyPlaylist(segs[base + 1].to_string()),
                _ => {}
            }
        }
        return UrlKind::Unknown;
    }

    // Direct audio / video files.
    if let Some(kind) = classify_extension(&path) {
        // Strip fragments, keep query.
        let mut clean = parsed.clone();
        clean.set_fragment(None);
        let url = clean.to_string();
        if kind == "audio" {
            return UrlKind::DirectAudio(url);
        } else {
            return UrlKind::DirectVideo(url);
        }
    }

    UrlKind::Unknown
}

// ---------------------------------------------------------------------------
// Item normalization
// ---------------------------------------------------------------------------

pub fn normalize_item_input(input: &ItemInput, id: String, now: u64) -> Result<Item, String> {
    let raw_url = input.url.clone().unwrap_or_default().trim().to_string();
    let mut source = input.source.clone().unwrap_or_default().trim().to_lowercase();
    let mut source_id = input.source_id.clone().unwrap_or_default().trim().to_string();
    let mut play_url = input
        .play_url
        .clone()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut kind = input.kind.clone().unwrap_or_default().trim().to_lowercase();
    let mut url = raw_url;

    if source == "yt" || source == "youtube-music" || source == "ytmusic" || source == "ytm" {
        source = "youtube".to_string();
    }
    if source == "sc" {
        source = "soundcloud".to_string();
    }
    if source == "sp" {
        source = "spotify".to_string();
    }
    if source == "audio" || source == "media" || source == "url" || source == "file" {
        source = "direct".to_string();
    }

    let probe = if !url.is_empty() {
        url.clone()
    } else {
        play_url.clone().unwrap_or_default()
    };
    if source.is_empty() || source_id.is_empty() {
        let c = classify_url(&probe);
        if source.is_empty() {
            source = c.source().to_string();
        }
        if source_id.is_empty() {
            if let Some(sid) = c.source_id() {
                source_id = sid.to_string();
            }
        }
    }
    // Source id may itself be a URL (e.g. YouTube watch URL passed as id).
    if source_id.starts_with("http") {
        let c = classify_url(&source_id);
        if c.source() == source {
            if let Some(sid) = c.source_id() {
                source_id = sid.to_string();
            }
        }
    }

    match source.as_str() {
        "youtube" => {
            if source_id.is_empty() {
                return Err("YouTube item is missing a video id".into());
            }
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                let is_music = url.contains("music.youtube.com");
                if is_music {
                    url = format!("https://music.youtube.com/watch?v={}", source_id);
                } else {
                    url = format!("https://www.youtube.com/watch?v={}", source_id);
                }
            }
            if kind.is_empty() {
                kind = "track".to_string();
            }
            if play_url.is_some() {
                play_url = None; // YouTube plays through the embed player.
            }
        }
        "soundcloud" => {
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return Err("SoundCloud item is missing its page URL".into());
            }
            if source_id.is_empty() {
                let c = classify_url(&url);
                source_id = c.source_id().map(str::to_string).unwrap_or_else(|| url.clone());
            }
            if kind.is_empty() {
                kind = "track".to_string();
            }
            play_url = None; // SoundCloud plays through the widget.
        }
        "spotify" => {
            if source_id.is_empty() {
                let c = classify_url(&url);
                if let Some(sid) = c.source_id() {
                    source_id = sid.to_string();
                }
            }
            if source_id.is_empty() {
                return Err("Spotify item is missing a track id".into());
            }
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                url = format!("https://open.spotify.com/track/{}", source_id);
            }
            if kind.is_empty() || kind == "playlist" {
                kind = "track".to_string();
            }
            play_url = None; // Spotify plays through the embed player.
        }
        "direct" => {
            let is_media_url = |u: &str| {
                u.starts_with("http://") || u.starts_with("https://") || u.starts_with("/api/media/")
            };
            let candidate = play_url
                .clone()
                .filter(|u| is_media_url(u))
                .or_else(|| if is_media_url(&url) { Some(url.clone()) } else { None });
            let Some(pu) = candidate else {
                return Err("Direct media item is missing a media URL".into());
            };
            if url.is_empty() {
                url = pu.clone();
            }
            if source_id.is_empty() {
                source_id = pu.clone();
            }
            play_url = Some(pu);
            if kind.is_empty() {
                kind = "audio".to_string();
            }
        }
        "deezer" => {
            if source_id.is_empty() {
                let c = classify_url(&url);
                if let Some(sid) = c.source_id() {
                    source_id = sid.to_string();
                }
            }
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                if source_id.is_empty() {
                    return Err("Deezer item is missing a track id".into());
                }
                url = format!("https://www.deezer.com/track/{}", source_id);
            }
            if source_id.is_empty() {
                source_id = url.clone();
            }
            play_url = play_url
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"));
            if kind.is_empty() {
                kind = "track".to_string();
            }
        }
        "ard" | "zdf" => {
            let Some(pu) = play_url.clone().filter(|u| u.starts_with("http://") || u.starts_with("https://")) else {
                return Err("Mediathek item is missing its media URL".into());
            };
            if url.is_empty() {
                url = pu.clone();
            }
            if source_id.is_empty() {
                source_id = url.clone();
            }
            play_url = Some(pu);
            if kind.is_empty() {
                kind = "video".to_string();
            }
        }
        _ => return Err(format!("Unsupported media source: {}", source)),
    }

    let title_raw = clean_text(input.title.as_deref().unwrap_or(""));
    let title = if title_raw.is_empty() {
        match source.as_str() {
            "youtube" => "YouTube video".to_string(),
            "soundcloud" => "SoundCloud track".to_string(),
            "spotify" => "Spotify track".to_string(),
            _ => "Audio".to_string(),
        }
    } else {
        title_raw
    };
    let artist = clean_text(input.artist.as_deref().unwrap_or(""));
    let album = input
        .album
        .as_deref()
        .map(clean_text)
        .filter(|s| !s.is_empty());
    let thumbnail = input
        .thumbnail
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
    let thumbnail = thumbnail.or_else(|| {
        if source == "youtube" && !source_id.is_empty() {
            Some(yt_fallback_thumbnail(&source_id))
        } else {
            None
        }
    });
    let duration = input.duration.filter(|d| d.is_finite() && *d > 0.0);
    let priority_factor = input
        .priority_factor
        .map(|v| {
            if v.is_finite() && v > 0.0 {
                ((v.clamp(0.1, 10.0)) * 100.0).round() / 100.0
            } else {
                1.0
            }
        })
        .unwrap_or(1.0);

    Ok(Item {
        id,
        title,
        artist,
        album,
        duration,
        thumbnail,
        source,
        source_id,
        url,
        play_url,
        kind: if kind.is_empty() {
            "track".to_string()
        } else {
            kind
        },
        added_at: now,
        offline: false,
        priority_factor,
        exclude_from_radio: input.exclude_from_radio.unwrap_or(false),
    })
}

// ---------------------------------------------------------------------------
// Parsed playlist models
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ParsedTrack {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    pub source: String,
    pub source_id: String,
    pub url: String,
    pub play_url: Option<String>,
    pub kind: String,
}

impl ParsedTrack {
    fn to_input(&self) -> ItemInput {
        ItemInput::from_track(self)
    }
}

#[derive(Debug, Clone, Default)]
pub struct ParsedPlaylist {
    pub title: String,
    pub description: String,
    pub thumbnail: Option<String>,
    pub source: String,
    pub source_id: Option<String>,
    pub playlist_id: Option<String>,
    pub source_url: Option<String>,
    pub tracks: Vec<ParsedTrack>,
    pub is_playlist: bool,
}

impl ParsedPlaylist {
    pub fn item_inputs(&self) -> Vec<ItemInput> {
        self.tracks.iter().map(|t| t.to_input()).collect()
    }
}

// ---------------------------------------------------------------------------
// YouTube / YouTube Music parsing
// ---------------------------------------------------------------------------

fn ytm_flex_text(r: &Value, i: usize) -> String {
    r.get("flexColumns")
        .and_then(Value::as_array)
        .and_then(|c| c.get(i))
        .and_then(|c| c.get("musicResponsiveListItemFlexColumnRenderer"))
        .and_then(|c| c.get("text"))
        .map(text_of)
        .unwrap_or_default()
}

fn ytm_video_id(r: &Value) -> Option<String> {
    // 1. Title column link.
    if let Some(cols) = r.get("flexColumns").and_then(Value::as_array) {
        if let Some(first) = cols.first() {
            if let Some(runs) = first
                .get("musicResponsiveListItemFlexColumnRenderer")
                .and_then(|c| c.get("text"))
                .and_then(|t| t.get("runs"))
                .and_then(Value::as_array)
            {
                for run in runs {
                    if let Some(v) = run
                        .get("navigationEndpoint")
                        .and_then(|n| n.get("watchEndpoint"))
                        .and_then(|w| w.get("videoId"))
                        .and_then(Value::as_str)
                    {
                        if !v.is_empty() {
                            return Some(v.to_string());
                        }
                    }
                }
            }
        }
    }
    // 2. Thumbnail play button.
    if let Some(v) = r
        .get("overlay")
        .and_then(|o| o.get("musicItemThumbnailOverlayRenderer"))
        .and_then(|o| o.get("content"))
        .and_then(|c| c.get("musicPlayButtonRenderer"))
        .and_then(|p| p.get("playNavigationEndpoint"))
        .and_then(|p| p.get("watchEndpoint"))
        .and_then(|w| w.get("videoId"))
        .and_then(Value::as_str)
    {
        if !v.is_empty() {
            return Some(v.to_string());
        }
    }
    // 3. playlistItemData.
    if let Some(v) = r
        .get("playlistItemData")
        .and_then(|d| d.get("videoId"))
        .and_then(Value::as_str)
    {
        if !v.is_empty() {
            return Some(v.to_string());
        }
    }
    // 4. Anywhere in the renderer.
    if let Some(we) = find_first(r, "watchEndpoint") {
        if let Some(v) = we.get("videoId").and_then(Value::as_str) {
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn ytm_accessible_duration(r: &Value) -> Option<f64> {
    let label = find_first(r, "accessibilityPlayData")
        .and_then(|a| a.get("accessibilityData"))
        .and_then(|a| a.get("label"))
        .and_then(Value::as_str)?;
    parse_duration_label(label)
}

fn parse_ytm_item(renderer: &Value, watch_base: &str, kind: &str) -> Option<ParsedTrack> {
    let video_id = ytm_video_id(renderer)?;
    let title = clean_text(&ytm_flex_text(renderer, 0));
    if is_unavailable_title(&title) {
        return None;
    }

    let second = clean_text(&ytm_flex_text(renderer, 1));
    let third = clean_text(&ytm_flex_text(renderer, 2));

    let mut artist = String::new();
    let mut album: Option<String> = None;
    if !second.is_empty() {
        let parts: Vec<&str> = second.split(" • ").map(str::trim).filter(|s| !s.is_empty()).collect();
        if let Some((first, rest)) = parts.split_first() {
            artist = first.to_string();
            if !rest.is_empty() {
                album = Some(rest.join(" • "));
            }
        }
    }

    let mut duration: Option<f64> = None;
    if let Some(fixed) = renderer.get("fixedColumns").and_then(Value::as_array) {
        for col in fixed {
            let txt = col
                .get("musicResponsiveListItemFixedColumnRenderer")
                .and_then(|c| c.get("text"))
                .map(text_of)
                .unwrap_or_default();
            if let Some(d) = parse_clock(&txt) {
                duration = Some(d);
                break;
            }
        }
    }
    if duration.is_none() && !third.is_empty() {
        if let Some(d) = parse_clock(&third) {
            duration = Some(d);
        } else if album.is_none() {
            album = Some(third.clone());
        }
    }
    if duration.is_none() {
        duration = ytm_accessible_duration(renderer);
    }
    if album.is_none() && !second.contains(" • ") && !third.is_empty() {
        // Some layouts use the third column for the album.
        if parse_clock(&third).is_none() {
            album = Some(third.clone());
        }
    }

    let thumbnail = renderer
        .get("thumbnail")
        .and_then(|t| t.get("musicThumbnailRenderer"))
        .and_then(|t| t.get("thumbnail"))
        .and_then(yt_thumbnail)
        .or_else(|| Some(yt_fallback_thumbnail(&video_id)));

    Some(ParsedTrack {
        title,
        artist,
        album,
        duration,
        thumbnail,
        source: "youtube".to_string(),
        source_id: video_id.clone(),
        url: format!("{}{}", watch_base, video_id),
        play_url: None,
        kind: kind.to_string(),
    })
}

fn parse_ytm_shelf(
    shelf: &Value,
    expected_list_id: Option<&str>,
    url_hint: Option<&str>,
) -> Option<ParsedPlaylist> {
    let contents = shelf.get("contents").and_then(Value::as_array)?;
    if contents.is_empty() {
        return None;
    }
    let shelf_id = shelf.get("playlistId").and_then(Value::as_str).map(str::to_string);
    if let (Some(pid), Some(exp)) = (&shelf_id, expected_list_id) {
        let clean_exp = exp.trim_start_matches("VL");
        let clean_pid = pid.trim_start_matches("VL");
        if clean_pid != clean_exp {
            return None;
        }
    }
    let watch_base = match url_hint {
        Some(u) if u.contains("music.youtube.com") => "https://music.youtube.com/watch?v=",
        _ => "https://www.youtube.com/watch?v=",
    };
    let mut tracks: Vec<ParsedTrack> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for c in contents {
        if let Some(r) = c.get("musicResponsiveListItemRenderer") {
            if let Some(t) = parse_ytm_item(r, watch_base, "track") {
                if seen.insert(t.source_id.clone()) {
                    tracks.push(t);
                }
            }
        }
    }
    if tracks.is_empty() {
        return None;
    }
    Some(ParsedPlaylist {
        title: String::new(),
        description: String::new(),
        thumbnail: None,
        source: "youtube".to_string(),
        source_id: shelf_id.clone(),
        playlist_id: shelf_id,
        source_url: None,
        tracks,
        is_playlist: true,
    })
}

fn parse_ytm_header(raw: &Value) -> (String, String, Option<String>) {
    let Some(header) = find_first(raw, "musicResponsiveHeaderRenderer") else {
        return (String::new(), String::new(), None);
    };
    let title = clean_text(&header.get("title").map(text_of).unwrap_or_default());
    let mut description = String::new();
    if let Some(desc) = header.get("description") {
        description = clean_text(&text_of(desc.get("musicDescriptionShelfRenderer").and_then(|d| d.get("description")).unwrap_or(desc)));
    }
    if description.is_empty() {
        description = clean_text(&header.get("subtitle").map(text_of).unwrap_or_default());
    }
    let thumbnail = header
        .get("thumbnail")
        .and_then(|t| t.get("musicThumbnailRenderer"))
        .and_then(|t| t.get("thumbnail"))
        .and_then(yt_thumbnail);
    (title, description, thumbnail)
}

fn parse_yt_regular_item(renderer: &Value) -> Option<ParsedTrack> {
    let video_id = renderer
        .get("videoId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let title = clean_text(&renderer.get("title").map(text_of).unwrap_or_default());
    if is_unavailable_title(&title) {
        return None;
    }
    let mut artist = clean_text(
        &renderer
            .get("shortBylineText")
            .or_else(|| renderer.get("longBylineText"))
            .or_else(|| renderer.get("ownerText"))
            .map(text_of)
            .unwrap_or_default(),
    );
    if let Some(stripped) = artist.strip_suffix(" - Topic") {
        artist = stripped.trim().to_string();
    }
    let duration = renderer
        .get("lengthText")
        .map(text_of)
        .and_then(|t| parse_clock(&t))
        .or_else(|| {
            renderer
                .get("thumbnailOverlays")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    for o in arr {
                        if let Some(txt) = o
                            .get("thumbnailOverlayTimeStatusRenderer")
                            .and_then(|t| t.get("text"))
                            .map(text_of)
                            .and_then(|t| parse_clock(&t))
                        {
                            return Some(txt);
                        }
                    }
                    None
                })
        });
    let thumbnail = renderer
        .get("thumbnail")
        .and_then(yt_thumbnail)
        .or_else(|| Some(yt_fallback_thumbnail(&video_id)));
    Some(ParsedTrack {
        title,
        artist,
        album: None,
        duration,
        thumbnail,
        source: "youtube".to_string(),
        source_id: video_id.clone(),
        url: format!("https://www.youtube.com/watch?v={}", video_id),
        play_url: None,
        kind: "video".to_string(),
    })
}

fn parse_yt_regular(raw: &Value, expected_list_id: Option<&str>) -> Option<ParsedPlaylist> {
    let mut items: Vec<&Value> = Vec::new();
    find_all(raw, "playlistVideoRenderer", &mut items);
    let mut tracks: Vec<ParsedTrack> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for item in items {
        if let Some(t) = parse_yt_regular_item(item) {
            if seen.insert(t.source_id.clone()) {
                tracks.push(t);
            }
        }
    }
    if tracks.is_empty() {
        // Fall back to playlist panel items (watch pages with a list).
        let mut panels: Vec<&Value> = Vec::new();
        find_all(raw, "playlistPanelVideoRenderer", &mut panels);
        for p in panels {
            let video_id = match p.get("videoId").and_then(Value::as_str) {
                Some(v) if !v.is_empty() => v.to_string(),
                _ => continue,
            };
            let title = clean_text(&p.get("title").map(text_of).unwrap_or_default());
            if is_unavailable_title(&title) {
                continue;
            }
            let artist = clean_text(
                &p.get("longBylineText")
                    .or_else(|| p.get("shortBylineText"))
                    .map(text_of)
                    .unwrap_or_default(),
            );
            let duration = p.get("lengthText").map(text_of).and_then(|t| parse_clock(&t));
            let thumbnail = p.get("thumbnail").and_then(yt_thumbnail).or_else(|| Some(yt_fallback_thumbnail(&video_id)));
            if seen.insert(video_id.clone()) {
                tracks.push(ParsedTrack {
                    title,
                    artist,
                    album: None,
                    duration,
                    thumbnail,
                    source: "youtube".to_string(),
                    source_id: video_id.clone(),
                    url: format!("https://www.youtube.com/watch?v={}", video_id),
                    play_url: None,
                    kind: "video".to_string(),
                });
            }
        }
    }
    if tracks.is_empty() {
        return None;
    }

    let mut title = String::new();
    let mut description = String::new();
    let mut thumbnail: Option<String> = None;
    if let Some(meta) = find_first(raw, "playlistMetadataRenderer") {
        title = clean_text(&meta.get("title").map(text_of).unwrap_or_default());
        if description.is_empty() {
            description = clean_text(&meta.get("description").map(text_of).unwrap_or_default());
        }
    }
    if let Some(mf) = find_first(raw, "microformatDataRenderer") {
        if title.is_empty() {
            title = clean_text(&mf.get("title").map(text_of).unwrap_or_default());
        }
        if description.is_empty() {
            description = clean_text(&mf.get("description").and_then(Value::as_str).unwrap_or(""));
        }
        thumbnail = thumbnail.or_else(|| mf.get("thumbnail").and_then(yt_thumbnail));
    }
    if title.is_empty() {
        if let Some(h) = find_first(raw, "playlistHeaderRenderer") {
            title = clean_text(&h.get("title").map(text_of).unwrap_or_default());
            if description.is_empty() {
                description = clean_text(&h.get("descriptionText").map(text_of).unwrap_or_default());
            }
        }
    }
    Some(ParsedPlaylist {
        title,
        description,
        thumbnail,
        source: "youtube".to_string(),
        source_id: expected_list_id.map(str::to_string),
        playlist_id: expected_list_id.map(str::to_string),
        source_url: None,
        tracks,
        is_playlist: true,
    })
}

fn parse_yt_entry(
    entry: &Value,
    expected_list_id: Option<&str>,
    url_hint: Option<&str>,
) -> Option<ParsedPlaylist> {
    // Prefer a matching YTM shelf.
    let mut shelves: Vec<&Value> = Vec::new();
    find_all(entry, "musicPlaylistShelfRenderer", &mut shelves);
    for shelf in &shelves {
        if let Some(parsed) = parse_ytm_shelf(shelf, expected_list_id, url_hint) {
            let (title, description, thumbnail) = parse_ytm_header(entry);
            return Some(ParsedPlaylist {
                title,
                description,
                thumbnail,
                ..parsed
            });
        }
    }
    // If there are shelves but they do not match the expected list, this entry is stale.
    if !shelves.is_empty() && expected_list_id.is_some() {
        let matching = shelves.iter().any(|s| {
            s.get("playlistId")
                .and_then(Value::as_str)
                .map(|pid| pid.trim_start_matches("VL") == expected_list_id.unwrap_or("").trim_start_matches("VL"))
                .unwrap_or(false)
        });
        if !matching {
            // Single non-matching shelf: stale data.
            let has_any = shelves.iter().any(|s| {
                s.get("contents").and_then(Value::as_array).map(|c| !c.is_empty()).unwrap_or(false)
            });
            if has_any {
                return None;
            }
        }
    }
    // YouTube regular playlist page / watch page data.
    parse_yt_regular(entry, expected_list_id)
}

fn parsed_tracks_from_dom(dom: &Value, is_music: bool) -> Vec<ParsedTrack> {
    let Some(arr) = dom.as_array() else {
        return Vec::new();
    };
    let mut tracks = Vec::new();
    let mut seen = HashSet::new();
    for e in arr {
        let mut source_id = e
            .get("sourceId")
            .or_else(|| e.get("videoId"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let url = e.get("url").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if source_id.is_empty() && !url.is_empty() {
            let c = classify_url(&url);
            if let Some(sid) = c.source_id() {
                source_id = sid.to_string();
            }
        }
        if source_id.is_empty() {
            continue;
        }
        let title = clean_text(e.get("title").and_then(Value::as_str).unwrap_or(""));
        if is_unavailable_title(&title) {
            continue;
        }
        let artist = clean_text(e.get("artist").and_then(Value::as_str).unwrap_or(""));
        let duration = e.get("duration").and_then(Value::as_f64).filter(|d| *d > 0.0);
        let thumbnail = e
            .get("thumbnail")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| s.starts_with("http"))
            .or_else(|| Some(yt_fallback_thumbnail(&source_id)));
        if seen.insert(source_id.clone()) {
            let base = if is_music { "https://music.youtube.com/watch?v=" } else { "https://www.youtube.com/watch?v=" };
            tracks.push(ParsedTrack {
                title,
                artist,
                album: None,
                duration,
                thumbnail,
                source: "youtube".to_string(),
                source_id: source_id.clone(),
                url: format!("{}{}", base, source_id),
                play_url: None,
                kind: if is_music { "track" } else { "video" }.to_string(),
            });
        }
    }
    tracks
}

/// Parse YouTube Music `YTMUSIC_INITIAL_DATA` entries or a YouTube `ytInitialData` object.
pub fn parse_youtube_playlist(
    raw: &Value,
    expected_list_id: Option<&str>,
    url_hint: Option<&str>,
    dom_tracks: Option<&Value>,
    fallback_title: Option<&str>,
) -> Result<ParsedPlaylist, String> {
    let is_music_hint = url_hint.map(|u| u.contains("music.youtube.com")).unwrap_or(false)
        || matches!(raw, Value::Array(_));

    let mut entries: Vec<&Value> = Vec::new();
    match raw {
        Value::Array(arr) => {
            for e in arr {
                if let Some(data) = e.get("data") {
                    if data.is_object() || data.is_array() {
                        entries.push(data);
                    }
                } else if e.get("hydratable").is_none() {
                    entries.push(e);
                }
            }
        }
        Value::Null => {}
        other => {
            if let Some(data) = other.get("data") {
                if data.is_object() || data.is_array() {
                    entries.push(data);
                }
            } else {
                entries.push(other);
            }
        }
    }

    let mut stale_found = false;
    for entry in &entries {
        if let Some(parsed) = parse_yt_entry(entry, expected_list_id, url_hint) {
            if !parsed.tracks.is_empty() {
                let mut parsed = parsed;
                if parsed.title.is_empty() {
                    if let Some(t) = fallback_title {
                        parsed.title = clean_text(t);
                    }
                }
                if parsed.source_url.is_none() {
                    parsed.source_url = url_hint.map(str::to_string);
                }
                return Ok(parsed);
            }
        }
        // detect stale YTM shelf data
        if expected_list_id.is_some() {
            let mut shelves: Vec<&Value> = Vec::new();
            find_all(entry, "musicPlaylistShelfRenderer", &mut shelves);
            for shelf in shelves {
                if let (Some(pid), Some(exp)) = (
                    shelf.get("playlistId").and_then(Value::as_str),
                    expected_list_id,
                ) {
                    if pid.trim_start_matches("VL") != exp.trim_start_matches("VL") {
                        stale_found = true;
                    }
                }
            }
        }
    }

    if let Some(dom) = dom_tracks {
        let tracks = parsed_tracks_from_dom(dom, is_music_hint);
        if !tracks.is_empty() {
            let title = fallback_title.map(clean_text).unwrap_or_default();
            return Ok(ParsedPlaylist {
                title: if title.is_empty() { "YouTube Playlist".to_string() } else { title },
                description: String::new(),
                thumbnail: tracks.first().and_then(|t| t.thumbnail.clone()),
                source: "youtube".to_string(),
                source_id: expected_list_id.map(str::to_string),
                playlist_id: expected_list_id.map(str::to_string),
                source_url: url_hint.map(str::to_string),
                tracks,
                is_playlist: true,
            });
        }
    }

    if stale_found {
        Err("The playlist data does not match this page. Reload the page and try again.".into())
    } else {
        Err("No tracks found in this playlist".into())
    }
}

// ---------------------------------------------------------------------------
// SoundCloud parsing
// ---------------------------------------------------------------------------

fn sc_artwork(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?.trim();
    if !s.starts_with("http") {
        return None;
    }
    Some(s.replace("-large.", "-t500x500."))
}

pub fn parse_sc_track(t: &Value) -> Option<ParsedTrack> {
    let id = value_to_id(t.get("id")?)?;
    let title = clean_text(t.get("title").and_then(Value::as_str).unwrap_or(""));
    if title.is_empty() {
        return None;
    }
    let permalink = t
        .get("permalink_url")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("http"))
        .or_else(|| {
            t.get("uri")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| s.starts_with("http"))
        })?;
    let artist = t
        .get("publisher_metadata")
        .and_then(|p| p.get("artist"))
        .and_then(Value::as_str)
        .map(clean_text)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            t.get("user")
                .and_then(|u| u.get("username"))
                .and_then(Value::as_str)
                .map(clean_text)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "SoundCloud".to_string());
    let duration = t
        .get("duration")
        .and_then(Value::as_f64)
        .or_else(|| t.get("full_duration").and_then(Value::as_f64))
        .map(|ms| ms / 1000.0)
        .filter(|s| s.is_finite() && *s > 0.0);
    let thumbnail = sc_artwork(t.get("artwork_url")).or_else(|| {
        t.get("user")
            .and_then(|u| u.get("avatar_url"))
            .and_then(|v| sc_artwork(Some(v)))
    });
    Some(ParsedTrack {
        title,
        artist,
        album: None,
        duration,
        thumbnail,
        source: "soundcloud".to_string(),
        source_id: id,
        url: permalink,
        play_url: None,
        kind: "track".to_string(),
    })
}

fn extract_soundcloud(raw: &Value) -> (Option<&Value>, Option<&Value>) {
    let mut playlist: Option<&Value> = None;
    let mut sound: Option<&Value> = None;
    match raw {
        Value::Array(arr) => {
            for entry in arr {
                if let Some(h) = entry.get("hydratable").and_then(Value::as_str) {
                    match h {
                        "playlist" => {
                            if playlist.is_none() {
                                playlist = entry.get("data");
                            }
                        }
                        "sound" => {
                            if sound.is_none() {
                                sound = entry.get("data");
                            }
                        }
                        _ => {}
                    }
                } else if entry.is_object() {
                    let kind = entry.get("kind").and_then(Value::as_str).unwrap_or("");
                    if kind == "playlist" || entry.get("tracks").is_some() {
                        if playlist.is_none() {
                            playlist = Some(entry);
                        }
                    } else if kind == "track" && sound.is_none() {
                        sound = Some(entry);
                    }
                }
            }
        }
        Value::Object(map) => {
            if let Some(h) = map.get("hydratable").and_then(Value::as_str) {
                if h == "playlist" {
                    playlist = map.get("data");
                } else if h == "sound" {
                    sound = map.get("data");
                }
            } else if map.get("kind").and_then(Value::as_str) == Some("playlist")
                || map.get("tracks").is_some()
            {
                playlist = Some(raw);
            } else if map.get("kind").and_then(Value::as_str) == Some("track") {
                sound = Some(raw);
            }
        }
        _ => {}
    }
    (playlist, sound)
}

/// Parse SoundCloud hydration data, a set ("playlist") object, or a track object.
pub fn parse_soundcloud(raw: &Value) -> Result<ParsedPlaylist, String> {
    let (playlist, sound) = extract_soundcloud(raw);
    if let Some(pl) = playlist {
        let mut tracks: Vec<ParsedTrack> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        if let Some(arr) = pl.get("tracks").and_then(Value::as_array) {
            for t in arr {
                if let Some(track) = parse_sc_track(t) {
                    if seen.insert(track.source_id.clone()) {
                        tracks.push(track);
                    }
                }
            }
        }
        if tracks.is_empty() {
            return Err("This SoundCloud playlist has no playable tracks".into());
        }
        let title = clean_text(pl.get("title").and_then(Value::as_str).unwrap_or("SoundCloud Playlist"));
        let description = clean_text(pl.get("description").and_then(Value::as_str).unwrap_or(""));
        let description: String = description.chars().take(600).collect();
        let artist = pl
            .get("user")
            .and_then(|u| u.get("username"))
            .and_then(Value::as_str)
            .map(clean_text)
            .unwrap_or_default();
        let thumbnail = sc_artwork(pl.get("artwork_url"))
            .or_else(|| tracks.first().and_then(|t| t.thumbnail.clone()));
        let source_url = pl
            .get("permalink_url")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| s.starts_with("http"));
        let id = pl.get("id").and_then(value_to_id);
        let display_title = if title.is_empty() {
            if artist.is_empty() {
                "SoundCloud Playlist".to_string()
            } else {
                format!("{} — SoundCloud", artist)
            }
        } else {
            title
        };
        return Ok(ParsedPlaylist {
            title: display_title,
            description,
            thumbnail,
            source: "soundcloud".to_string(),
            source_id: id.clone(),
            playlist_id: id,
            source_url,
            tracks,
            is_playlist: true,
        });
    }
    if let Some(s) = sound {
        if let Some(track) = parse_sc_track(s) {
            return Ok(ParsedPlaylist {
                title: track.title.clone(),
                description: String::new(),
                thumbnail: track.thumbnail.clone(),
                source: "soundcloud".to_string(),
                source_id: Some(track.source_id.clone()),
                playlist_id: None,
                source_url: Some(track.url.clone()),
                tracks: vec![track],
                is_playlist: false,
            });
        }
    }
    Err("No SoundCloud track or playlist data found".into())
}

// ---------------------------------------------------------------------------
// Search result parsing (YouTube Music, SoundCloud, Spotify)
// ---------------------------------------------------------------------------

fn is_ytm_result_type(label: &str) -> bool {
    matches!(
        label.trim().to_lowercase().as_str(),
        "song"
            | "video"
            | "single"
            | "album"
            | "ep"
            | "playlist"
            | "artist"
            | "podcast"
            | "episode"
            | "mix"
            | "compilation"
            | "titel"
            | "lied"
            | "musikvideo"
            | "alben"
            | "playlists"
            | "künstler"
            | "folge"
    )
}

fn ytm_search_artist(row: &Value, title: &str) -> String {
    let label = find_first(row, "accessibilityPlayData")
        .and_then(|a| a.get("accessibilityData"))
        .and_then(|a| a.get("label"))
        .and_then(Value::as_str)
        .map(clean_text)
        .unwrap_or_default();
    if label.is_empty() {
        return String::new();
    }
    let mut s = label.as_str();
    for pre in [
        "Play ",
        "Pause ",
        "Abspielen: ",
        "Pausieren: ",
        "Riproduci ",
        "Lire ",
        "Reproducir ",
        "Odtwórz ",
        "Воспроизвести ",
    ] {
        if let Some(rest) = s.strip_prefix(pre) {
            s = rest;
            break;
        }
    }
    for suf in [" abspielen", " pausieren", " play", " pause", " reproduzieren"] {
        if let Some(rest) = s.strip_suffix(suf) {
            s = rest;
            break;
        }
    }
    let s = s.trim();
    if !title.is_empty() {
        if let Some(rest) = s.strip_prefix(title) {
            if let Some(artist) = rest.trim_start().strip_prefix('-') {
                let artist = clean_text(artist);
                if !artist.is_empty() {
                    return artist;
                }
            }
        }
    }
    if let Some((_, artist)) = s.rsplit_once(" - ") {
        let artist = clean_text(artist);
        if !artist.is_empty() {
            return artist;
        }
    }
    String::new()
}

fn parse_ytm_search_row(row: &Value, watch_base: &str) -> Option<ParsedTrack> {
    let video_id = ytm_video_id(row)?;
    let title = clean_text(&ytm_flex_text(row, 0));
    if title.is_empty() || is_unavailable_title(&title) {
        return None;
    }
    let second = clean_text(&ytm_flex_text(row, 1));
    let third = clean_text(&ytm_flex_text(row, 2));

    let parts: Vec<&str> = second
        .split(" • ")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let mut duration: Option<f64> = None;
    for p in &parts {
        if let Some(d) = parse_clock(p) {
            duration = Some(d);
            break;
        }
    }
    if duration.is_none() {
        if let Some(fixed) = row.get("fixedColumns").and_then(Value::as_array) {
            for col in fixed {
                let txt = col
                    .get("musicResponsiveListItemFixedColumnRenderer")
                    .and_then(|c| c.get("text"))
                    .map(text_of)
                    .unwrap_or_default();
                if let Some(d) = parse_clock(&txt) {
                    duration = Some(d);
                    break;
                }
            }
        }
    }
    if duration.is_none() {
        if let Some(d) = parse_clock(&third) {
            duration = Some(d);
        }
    }

    let mut text_parts: Vec<&str> = parts.iter().copied().filter(|p| parse_clock(p).is_none()).collect();
    if !text_parts.is_empty() && is_ytm_result_type(text_parts[0]) {
        text_parts.remove(0);
    }
    let mut artist = String::new();
    let mut album: Option<String> = None;
    if !text_parts.is_empty() {
        artist = clean_text(text_parts[0]);
        if text_parts.len() > 1 {
            album = Some(clean_text(&text_parts[1..].join(" • ")));
        }
    }
    if artist.is_empty() {
        artist = ytm_search_artist(row, &title);
    }

    let thumbnail = row
        .get("thumbnail")
        .and_then(|t| t.get("musicThumbnailRenderer"))
        .and_then(|t| t.get("thumbnail"))
        .and_then(yt_thumbnail)
        .or_else(|| Some(yt_fallback_thumbnail(&video_id)));

    Some(ParsedTrack {
        title,
        artist,
        album,
        duration,
        thumbnail,
        source: "youtube".to_string(),
        source_id: video_id.clone(),
        url: format!("{}{}", watch_base, video_id),
        play_url: None,
        kind: "track".to_string(),
    })
}

/// Parse YouTube Music search initial data entries into tracks.
pub fn parse_ytm_search(raw: &Value) -> Vec<ParsedTrack> {
    let mut entries: Vec<&Value> = Vec::new();
    match raw {
        Value::Array(arr) => {
            for e in arr {
                if let Some(data) = e.get("data") {
                    if data.is_object() || data.is_array() {
                        entries.push(data);
                    }
                } else if e.get("hydratable").is_none() {
                    entries.push(e);
                }
            }
        }
        Value::Object(_) => entries.push(raw),
        _ => {}
    }
    let mut out: Vec<ParsedTrack> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for entry in entries {
        let mut rows: Vec<&Value> = Vec::new();
        find_all(entry, "musicResponsiveListItemRenderer", &mut rows);
        for row in rows {
            if let Some(track) = parse_ytm_search_row(row, "https://music.youtube.com/watch?v=") {
                if seen.insert(track.source_id.clone()) {
                    out.push(track);
                }
            }
        }
    }
    out
}

/// Parse SoundCloud search API response (`collection` of tracks).
pub fn parse_sc_search(data: &Value) -> Vec<ParsedTrack> {
    let collection = data
        .get("collection")
        .and_then(Value::as_array)
        .or_else(|| data.as_array());
    let Some(items) = collection else {
        return Vec::new();
    };
    let mut out: Vec<ParsedTrack> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for t in items {
        if let Some(track) = parse_sc_track(t) {
            if seen.insert(track.source_id.clone()) {
                out.push(track);
            }
        }
    }
    out
}

/// Parse the Spotify web player search response (`searchV2.tracksV2.items`).
pub fn parse_spotify_search(data: &Value) -> Vec<ParsedTrack> {
    let search = data
        .get("data")
        .and_then(|d| d.get("searchV2"))
        .or_else(|| data.get("searchV2"));
    let Some(items) = search
        .and_then(|s| s.get("tracksV2"))
        .and_then(|t| t.get("items"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut out: Vec<ParsedTrack> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for wrapper in items {
        let d = wrapper
            .get("item")
            .and_then(|i| i.get("data"))
            .unwrap_or(wrapper);
        let uri = d.get("uri").and_then(Value::as_str).unwrap_or("");
        let mut id = d.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        if id.is_empty() {
            if let Some(stripped) = uri.strip_prefix("spotify:track:") {
                id = stripped.to_string();
            }
        }
        if id.is_empty() {
            continue;
        }
        let title = clean_text(d.get("name").and_then(Value::as_str).unwrap_or(""));
        if title.is_empty() {
            continue;
        }
        let artist = d
            .get("artists")
            .and_then(|a| a.get("items"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| {
                        a.get("profile")
                            .and_then(|p| p.get("name"))
                            .and_then(Value::as_str)
                    })
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<&str>>()
                    .join(", ")
            })
            .unwrap_or_default();
        let duration = d
            .get("duration")
            .and_then(|dur| dur.get("totalMilliseconds"))
            .and_then(Value::as_f64)
            .map(|ms| ms / 1000.0)
            .filter(|s| s.is_finite() && *s > 0.0);
        let thumbnail = d
            .get("albumOfTrack")
            .and_then(|a| a.get("coverArt"))
            .and_then(|c| c.get("sources"))
            .and_then(Value::as_array)
            .and_then(|sources| {
                let mut best: Option<(f64, String)> = None;
                for src in sources {
                    let url = src.get("url").and_then(Value::as_str).unwrap_or("");
                    if !(url.starts_with("http://") || url.starts_with("https://")) {
                        continue;
                    }
                    let w = src
                        .get("width")
                        .and_then(Value::as_f64)
                        .or_else(|| src.get("height").and_then(Value::as_f64))
                        .unwrap_or(0.0);
                    let replace = match &best {
                        None => true,
                        Some((bw, _)) => w > *bw,
                    };
                    if replace {
                        best = Some((w, url.to_string()));
                    }
                }
                best.map(|(_, url)| url)
            });
        if !seen.insert(id.clone()) {
            continue;
        }
        let album = d
            .get("albumOfTrack")
            .and_then(|a| a.get("name"))
            .and_then(Value::as_str)
            .map(clean_text)
            .filter(|s| !s.is_empty());
        out.push(ParsedTrack {
            title,
            artist,
            album,
            duration,
            thumbnail,
            source: "spotify".to_string(),
            source_id: id.clone(),
            url: format!("https://open.spotify.com/track/{}", id),
            play_url: None,
            kind: "track".to_string(),
        });
    }
    out
}

/// Parse the public Deezer search API (tracks with 30-second preview URLs).
pub fn parse_deezer_search(data: &Value) -> Vec<ParsedTrack> {
    let items = data
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| data.as_array());
    let Some(items) = items else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for t in items {
        let id = match t.get("id") {
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::String(s)) => s.clone(),
            _ => String::new(),
        };
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let title = clean_text(t.get("title").and_then(Value::as_str).unwrap_or(""));
        if title.is_empty() {
            continue;
        }
        let artist = clean_text(
            t.get("artist")
                .and_then(|a| a.get("name"))
                .and_then(Value::as_str)
                .unwrap_or(""),
        );
        let album = t
            .get("album")
            .and_then(|a| a.get("title"))
            .and_then(Value::as_str)
            .map(clean_text)
            .filter(|s| !s.is_empty());
        let duration = t
            .get("duration")
            .and_then(Value::as_f64)
            .filter(|d| d.is_finite() && *d > 0.0);
        let play_url = t
            .get("preview")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(str::to_string);
        let url = t
            .get("link")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(str::to_string)
            .unwrap_or_else(|| format!("https://www.deezer.com/track/{}", id));
        let thumbnail = ["cover_xl", "cover_big", "cover_medium", "cover"]
            .iter()
            .find_map(|k| {
                t.get("album")
                    .and_then(|a| a.get(*k))
                    .and_then(Value::as_str)
                    .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                    .map(str::to_string)
            });
        out.push(ParsedTrack {
            title,
            artist,
            album,
            duration,
            thumbnail,
            source: "deezer".to_string(),
            source_id: id,
            url,
            play_url,
            kind: "track".to_string(),
        });
    }
    out
}

/// Parse MediathekViewWeb results for ARD Mediathek or ZDF Mediathek.
pub fn parse_mediathek_search(data: &Value, source: &str) -> Vec<ParsedTrack> {
    let source = if source == "zdf" { "zdf" } else { "ard" };
    let items = data
        .get("result")
        .and_then(|r| r.get("results"))
        .and_then(Value::as_array)
        .or_else(|| data.get("results").and_then(Value::as_array));
    let Some(items) = items else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for t in items {
        let title = clean_text(t.get("title").and_then(Value::as_str).unwrap_or(""));
        let topic = clean_text(t.get("topic").and_then(Value::as_str).unwrap_or(""));
        let channel = clean_text(t.get("channel").and_then(Value::as_str).unwrap_or(""));
        let title = if title.is_empty() { topic.clone() } else { title };
        if title.is_empty() {
            continue;
        }
        let video = ["url_video", "url_video_hd", "url_video_low"]
            .iter()
            .find_map(|k| {
                t.get(*k)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                    .map(str::to_string)
            });
        let audio = t
            .get("url_audio")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(str::to_string);
        let (play_url, kind) = match (video, audio) {
            (Some(v), _) => (Some(v), "video"),
            (None, Some(a)) => (Some(a), "audio"),
            _ => continue,
        };
        let id = t
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{}:{}", source, title));
        if !seen.insert(id.clone()) {
            continue;
        }
        let duration = match t.get("duration") {
            Some(Value::Number(n)) => n.as_f64(),
            Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
            _ => None,
        }
        .filter(|d| d.is_finite() && *d > 0.0);
        let url = t
            .get("url_website")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(str::to_string)
            .unwrap_or_else(|| {
                if source == "zdf" {
                    "https://www.zdf.de/".to_string()
                } else {
                    "https://www.ardmediathek.de/".to_string()
                }
            });
        out.push(ParsedTrack {
            title,
            artist: if channel.is_empty() {
                if source == "zdf" {
                    "ZDF".to_string()
                } else {
                    "ARD".to_string()
                }
            } else {
                channel
            },
            album: if topic.is_empty() { None } else { Some(topic) },
            duration,
            thumbnail: None,
            source: source.to_string(),
            source_id: id,
            url,
            play_url,
            kind: kind.to_string(),
        });
    }
    out
}
