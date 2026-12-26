//! Veena core: playlist engine, playback queue, importers and URL parsing.
//! Compiled to WebAssembly and driven from the extension's service worker.

pub mod engine;
pub mod model;
pub mod parse;
pub mod rng;
pub mod stats;

use engine::Engine;
use model::{ItemInput, State};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);
static LAST_LEN: AtomicUsize = AtomicUsize::new(0);

fn dispatch(op: &str, input: &str) -> Result<Value, String> {
    let data: Value = if input.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(input).map_err(|e| format!("Invalid input JSON: {}", e))?
    };
    let mut guard = ENGINE
        .lock()
        .map_err(|_| "Core lock is poisoned".to_string())?;

    if op == "init" {
        let state: State = match data.get("state") {
            Some(v) if !v.is_null() => serde_json::from_value(v.clone()).unwrap_or_default(),
            _ => State::default(),
        };
        let seed = data.get("seed").and_then(Value::as_u64).unwrap_or(0);
        let engine = Engine::new(state, seed);
        let out = engine.snapshot();
        *guard = Some(engine);
        return Ok(out);
    }

    let engine = guard
        .as_mut()
        .ok_or_else(|| "Core is not initialized".to_string())?;

    match op {
        "snapshot" => Ok(engine.snapshot()),
        "search" => Ok(engine.search(&data)),
        "recommend" => Ok(engine.recommend(&data)),
        "radio:start" => engine.radio_start(&data),
        "queue:appendItems" => engine.queue_append_items(&data),
        "search:ytm" => {
            let raw = data.get("raw").cloned().unwrap_or(Value::Null);
            Ok(json!({ "items": tracks_to_inputs(parse::parse_ytm_search(&raw)) }))
        }
        "search:soundcloud" => {
            let raw = data.get("data").cloned().unwrap_or(Value::Null);
            Ok(json!({ "items": tracks_to_inputs(parse::parse_sc_search(&raw)) }))
        }
        "search:spotify" => {
            let raw = data.get("data").cloned().unwrap_or(Value::Null);
            Ok(json!({ "items": tracks_to_inputs(parse::parse_spotify_search(&raw)) }))
        }
        "search:deezer" => {
            let raw = data.get("data").cloned().unwrap_or(Value::Null);
            Ok(json!({ "items": tracks_to_inputs(parse::parse_deezer_search(&raw)) }))
        }
        "search:mediathek" => {
            let raw = data.get("data").cloned().unwrap_or(Value::Null);
            let source = data.get("source").and_then(Value::as_str).unwrap_or("ard");
            Ok(json!({ "items": tracks_to_inputs(parse::parse_mediathek_search(&raw, source)) }))
        }
        "url:classify" => {
            let url = data.get("url").and_then(Value::as_str).unwrap_or("");
            let kind = parse::classify_url(url);
            let (tag, is_playlist) = match &kind {
                parse::UrlKind::YouTubeVideo(_) => ("youtubeVideo", false),
                parse::UrlKind::YouTubePlaylist(_) => ("youtubePlaylist", true),
                parse::UrlKind::SoundCloudTrack(_) => ("soundcloudTrack", false),
                parse::UrlKind::SoundCloudSet(_) => ("soundcloudSet", true),
                parse::UrlKind::SpotifyTrack(_) => ("spotifyTrack", false),
                parse::UrlKind::SpotifyPlaylist(_) => ("spotifyPlaylist", true),
                parse::UrlKind::DirectAudio(_) => ("directAudio", false),
                parse::UrlKind::DirectVideo(_) => ("directVideo", false),
                parse::UrlKind::Unknown => ("unknown", false),
            };
            Ok(json!({
                "kind": tag,
                "source": kind.source(),
                "sourceId": kind.source_id(),
                "isPlaylist": is_playlist,
            }))
        }

        // Playlists
        "playlist:create" => engine.create_playlist(&data),
        "playlist:rename" => engine.rename_playlist(&data),
        "playlist:delete" => engine.delete_playlist(&data),
        "playlist:setActive" => engine.set_active(&data),
        "playlist:sort" => engine.sort_playlist(&data),
        "playlist:restoreOrder" => engine.restore_order(&data),
        "playlist:setThumbnail" => engine.set_playlist_thumbnail(&data),
        "playlist:move" => engine.move_playlist(&data),
        "playlist:setGroup" => engine.set_playlist_group(&data),
        "playlist:setPriority" => engine.set_playlist_priority(&data),
        "playlist:duplicate" => engine.duplicate_playlist(&data),
        "group:create" => engine.create_group(&data),
        "group:rename" => engine.rename_group(&data),
        "group:delete" => engine.delete_group(&data),
        "group:setParent" => engine.set_group_parent(&data),
        "group:move" => engine.move_group(&data),
        "group:play" => engine.play_group(&data),
        "data:import" => engine.import_data(&data),

        // Items
        "items:add" => engine.add_items(&data),
        "items:remove" => engine.remove_item(&data),
        "items:move" => engine.move_item(&data),
        "items:clear" => engine.clear_items(&data),
        "items:setOffline" => engine.set_item_offline(&data),
        "items:setPriority" => engine.set_item_priority(&data),

        // Importers
        "import:youtube" => engine.import_youtube(&data),
        "import:soundcloud" => engine.import_soundcloud(&data),
        "import:spotify" => engine.import_spotify(&data),

        // Queue / playback state
        "queue:set" | "queue:playItem" => engine.queue_set(&data),
        "queue:playNext" => engine.queue_play_next(&data),
        "queue:add" => engine.queue_add(&data),
        "queue:playIndependent" => engine.queue_play_independent(&data),
        "queue:shufflePlay" => engine.shuffle_play(&data),
        "queue:toggleShuffle" => Ok(engine.toggle_shuffle()),
        "queue:cycleRepeat" => Ok(engine.cycle_repeat()),
        "queue:setRepeat" => engine.set_repeat(&data),
        "queue:next" => {
            let manual = data.get("manual").and_then(Value::as_bool).unwrap_or(false);
            Ok(engine.queue_next(manual))
        }
        "queue:prev" => Ok(engine.queue_prev()),
        "queue:jump" => engine.queue_jump(&data),
        "queue:move" => engine.queue_move(&data),
        "queue:clear" => Ok(engine.queue_clear()),
        "queue:removeRecommended" => Ok(engine.queue_remove_recommended()),
        "queue:setPlaying" => Ok(engine.queue_set_playing(&data)),

        // Settings
        "settings:setVolume" => Ok(engine.set_volume(&data)),
        "settings:setTarget" => engine.set_target(&data),
        "settings:setShowPageButton" => Ok(engine.set_show_page_button(&data)),
        "settings:setLayout" => Ok(engine.set_layout(&data)),
        "settings:setRecommendAutoplay" => Ok(engine.set_recommend_autoplay(&data)),
        "settings:setAppearance" => Ok(engine.set_appearance(&data)),
        "sidebar:setOrder" => engine.set_sidebar_order(&data),
        "playlist:setExcludeFromRadio" => engine.set_playlist_exclude_from_radio(&data),
        "items:setExcludeFromRadio" => engine.set_item_exclude_from_radio(&data),
        "group:setExcludeFromRadio" => engine.set_group_exclude_from_radio(&data),

        // Listening history & Veena Recap
        "history:start" => engine.history_start(&data),
        "history:progress" => engine.history_progress(&data),
        "history:finish" => engine.history_finish(&data),
        "history:clear" => Ok(engine.history_clear()),
        "stats:recap" => stats::recap(&engine.state, &data),

        other => Err(format!("Unknown core op: {}", other)),
    }
}

fn tracks_to_inputs(tracks: Vec<parse::ParsedTrack>) -> Vec<ItemInput> {
    tracks.iter().map(ItemInput::from_track).collect()
}

/// Entry point used by tests and the wasm `call` export. Always returns JSON.
pub fn handle(op: &str, input: &str) -> String {
    match dispatch(op, input) {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "error": e }).to_string(),
    }
}

// ---------------------------------------------------------------------------
// WebAssembly ABI (no wasm-bindgen needed)
// ---------------------------------------------------------------------------

/// Allocate `len` bytes in wasm memory; the host writes the request JSON there.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let mut buf: Vec<u8> = Vec::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// Free a buffer previously returned by `alloc` or `call`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    drop(Vec::from_raw_parts(ptr, 0, len));
}

/// Length in bytes of the buffer returned by the last `call`.
#[no_mangle]
pub extern "C" fn last_len() -> usize {
    LAST_LEN.load(Ordering::Relaxed)
}

/// Call the core with an op name and JSON payload. Returns a pointer to a UTF-8
/// JSON result buffer inside wasm memory (its length is available via `last_len`).
/// Free the buffer with `dealloc(ptr, last_len())`.
#[no_mangle]
pub unsafe extern "C" fn call(
    op_ptr: *const u8,
    op_len: usize,
    json_ptr: *const u8,
    json_len: usize,
) -> *mut u8 {
    let op = if op_len == 0 || op_ptr.is_null() {
        ""
    } else {
        std::str::from_utf8(std::slice::from_raw_parts(op_ptr, op_len)).unwrap_or("")
    };
    let input = if json_len == 0 || json_ptr.is_null() {
        ""
    } else {
        std::str::from_utf8(std::slice::from_raw_parts(json_ptr, json_len)).unwrap_or("")
    };
    let out = handle(op, input);
    let boxed: Box<[u8]> = out.into_bytes().into_boxed_slice();
    let len = boxed.len();
    LAST_LEN.store(len, Ordering::Relaxed);
    Box::into_raw(boxed) as *mut u8
}

#[cfg(test)]
mod abi_tests {
    use super::*;

    #[test]
    fn abi_roundtrip() {
        let init = handle("init", r#"{"seed": 42}"#);
        assert!(init.contains("\"playlists\""));
        let res = handle("playlist:create", r#"{"name":"Favorites","now":100}"#);
        assert!(res.contains("\"playlistId\":\"pl_1\""), "{}", res);

        // Direct call through the wasm ABI functions.
        let op = "snapshot";
        let json = "{}";
        let op_ptr = alloc(op.len());
        let json_ptr = alloc(json.len());
        eprintln!("step4 alloc {:?} {:?}", op_ptr, json_ptr);
        unsafe {
            std::ptr::copy_nonoverlapping(op.as_ptr(), op_ptr, op.len());
            std::ptr::copy_nonoverlapping(json.as_ptr(), json_ptr, json.len());
            let ptr = call(op_ptr, op.len(), json_ptr, json.len());
            let len = last_len();
            let out = std::str::from_utf8(std::slice::from_raw_parts(ptr, len))
                .unwrap()
                .to_string();
            dealloc(op_ptr, op.len());
            dealloc(json_ptr, json.len());
            dealloc(ptr, len);
            assert!(out.contains("Favorites"), "{}", out);
        }
    }
}
