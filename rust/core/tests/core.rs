use veena_core::parse::{self, UrlKind};
use serde_json::{json, Value};
use std::sync::Mutex;

static TEST_LOCK: Mutex<()> = Mutex::new(());

fn call(op: &str, data: Value) -> Value {
    let out = veena_core::handle(op, &data.to_string());
    let v: Value = serde_json::from_str(&out).unwrap();
    assert!(v.get("error").is_none(), "op {} failed: {}", op, out);
    v
}

fn call_err(op: &str, data: Value) -> String {
    let out = veena_core::handle(op, &data.to_string());
    let v: Value = serde_json::from_str(&out).unwrap();
    v.get("error")
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("expected error for {}, got {}", op, out))
        .to_string()
}

fn reset() {
    call("init", json!({"seed": 12345}));
}

fn create_pl(name: &str) -> String {
    let res = call("playlist:create", json!({"name": name, "now": 1000}));
    res["playlistId"].as_str().unwrap().to_string()
}

fn add_sample_items(playlist_id: &str, count: usize) -> Vec<String> {
    let items: Vec<Value> = (0..count)
        .map(|i| {
            json!({
                "title": format!("Song {:02}", i),
                "artist": format!("Artist {}", i % 3),
                "duration": 100.0 + i as f64,
                "thumbnail": format!("https://i.ytimg.com/vi/vid{:02}/hqdefault.jpg", i),
                "source": "youtube",
                "sourceId": format!("vid{:02}", i),
                "url": format!("https://www.youtube.com/watch?v=vid{:02}", i)
            })
        })
        .collect();
    let res = call("items:add", json!({"playlistId": playlist_id, "items": items, "now": 2000}));
    res["itemIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect()
}

// ---------------------------------------------------------------------------
// URL classification
// ---------------------------------------------------------------------------

#[test]
fn classifies_urls() {
    assert_eq!(
        parse::classify_url("https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM"),
        UrlKind::YouTubeVideo("dQw4w9WgXcQ".into())
    );
    assert_eq!(
        parse::classify_url("https://www.youtube.com/watch?v=abc123&t=42s"),
        UrlKind::YouTubeVideo("abc123".into())
    );
    assert_eq!(
        parse::classify_url("https://youtu.be/xyz789"),
        UrlKind::YouTubeVideo("xyz789".into())
    );
    assert_eq!(
        parse::classify_url("https://music.youtube.com/playlist?list=PL123"),
        UrlKind::YouTubePlaylist("PL123".into())
    );
    assert_eq!(
        parse::classify_url("https://www.youtube.com/playlist?list=PLabc"),
        UrlKind::YouTubePlaylist("PLabc".into())
    );
    assert_eq!(
        parse::classify_url("https://soundcloud.com/forss/flickermood"),
        UrlKind::SoundCloudTrack("forss/flickermood".into())
    );
    assert_eq!(
        parse::classify_url("https://soundcloud.com/lofi_chill/sets/lofi-chill?si=abc"),
        UrlKind::SoundCloudSet("lofi_chill/sets/lofi-chill".into())
    );
    assert_eq!(
        parse::classify_url("https://soundcloud.com/discover"),
        UrlKind::Unknown
    );
    assert_eq!(
        parse::classify_url("https://soundcloud.com/forss"),
        UrlKind::Unknown
    );
    assert!(matches!(
        parse::classify_url("https://cdn.example.com/music/song.mp3?token=1"),
        UrlKind::DirectAudio(_)
    ));
    assert!(matches!(
        parse::classify_url("https://cdn.example.com/video/clip.mp4"),
        UrlKind::DirectVideo(_)
    ));
    assert_eq!(parse::classify_url("chrome://extensions"), UrlKind::Unknown);
    assert_eq!(parse::classify_url(""), UrlKind::Unknown);
}

#[test]
fn parses_clocks_and_labels() {
    assert_eq!(parse::parse_clock("4:03"), Some(243.0));
    assert_eq!(parse::parse_clock("1:02:03"), Some(3723.0));
    assert_eq!(parse::parse_clock("nope"), None);
    assert_eq!(parse::parse_duration_label("4 minutes, 3 seconds"), Some(243.0));
    assert_eq!(parse::parse_duration_label("1 hour, 2 minutes, 3 seconds"), Some(3723.0));
}

// ---------------------------------------------------------------------------
// Parsers with real fixtures
// ---------------------------------------------------------------------------

#[test]
fn parses_ytmusic_playlist_fixture() {
    let raw: Value = serde_json::from_str(include_str!("fixtures/ytmusic_playlist_initial.json")).unwrap();
    let parsed = parse::parse_youtube_playlist(
        &raw,
        Some("PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI"),
        Some("https://music.youtube.com/playlist?list=PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI"),
        None,
        None,
    )
    .unwrap();
    assert_eq!(parsed.title, "Top 100 Songs United States");
    assert_eq!(parsed.tracks.len(), 100, "should parse all 100 tracks");
    let first = &parsed.tracks[0];
    assert_eq!(first.title, "All I Want for Christmas Is You (Make My Wish Come True Edition)");
    assert_eq!(first.artist, "Mariah Carey");
    assert_eq!(first.source_id, "aAkMkVFwAoo");
    assert_eq!(first.duration, Some(243.0));
    assert_eq!(first.source, "youtube");
    assert_eq!(first.kind, "track");
    assert_eq!(first.url, "https://music.youtube.com/watch?v=aAkMkVFwAoo");
    assert!(first.thumbnail.as_ref().unwrap().starts_with("https://i.ytimg.com/vi/aAkMkVFwAoo/"));
    let second = &parsed.tracks[1];
    assert_eq!(second.title, "Last Christmas");
    assert_eq!(second.artist, "Wham!");
    assert_eq!(second.duration, Some(279.0));
}

#[test]
fn ytmusic_stale_data_is_rejected_unless_dom_fallback() {
    let raw: Value = serde_json::from_str(include_str!("fixtures/ytmusic_playlist_initial.json")).unwrap();
    let err = parse::parse_youtube_playlist(
        &raw,
        Some("PLsomeOtherPlaylist"),
        Some("https://music.youtube.com/playlist?list=PLsomeOtherPlaylist"),
        None,
        None,
    )
    .unwrap_err();
    assert!(err.contains("does not match"), "{}", err);

    // With DOM fallback tracks, import still succeeds.
    let dom = json!([
        {"title": "DOM Track 1", "artist": "DOM Artist", "sourceId": "domVid1"},
        {"title": "DOM Track 2", "artist": "DOM Artist 2", "sourceId": "domVid2", "duration": 200}
    ]);
    let parsed = parse::parse_youtube_playlist(
        &raw,
        Some("PLsomeOtherPlaylist"),
        Some("https://music.youtube.com/playlist?list=PLsomeOtherPlaylist"),
        Some(&dom),
        Some("Fallback Title"),
    )
    .unwrap();
    assert_eq!(parsed.title, "Fallback Title");
    assert_eq!(parsed.tracks.len(), 2);
    assert_eq!(parsed.tracks[0].source_id, "domVid1");
    assert_eq!(parsed.tracks[0].url, "https://music.youtube.com/watch?v=domVid1");
}

#[test]
fn parses_youtube_regular_playlist_shape() {
    let raw = json!({
        "metadata": {"playlistMetadataRenderer": {"title": "My YouTube List"}},
        "contents": {
            "twoColumnBrowseResultsRenderer": {
                "tabs": [{
                    "tabRenderer": {
                        "content": {
                            "sectionListRenderer": {
                                "contents": [{
                                    "playlistVideoListRenderer": {
                                        "contents": [
                                            {"playlistVideoRenderer": {
                                                "videoId": "abc123",
                                                "title": {"runs": [{"text": "First Video"}]},
                                                "shortBylineText": {"runs": [{"text": "Channel One"}]},
                                                "lengthText": {"simpleText": "3:21"},
                                                "thumbnail": {"thumbnails": [{"url": "https://i.ytimg.com/vi/abc123/hqdefault.jpg", "width": 480, "height": 360}]}
                                            }},
                                            {"playlistVideoRenderer": {
                                                "videoId": "def456",
                                                "title": {"simpleText": "Second Video"},
                                                "shortBylineText": {"runs": [{"text": "Artist - Topic"}]},
                                                "lengthText": {"simpleText": "1:02:03"}
                                            }},
                                            {"playlistVideoRenderer": {
                                                "videoId": "gone",
                                                "title": {"simpleText": "[Deleted video]"}
                                            }}
                                        ]
                                    }
                                }]
                            }
                        }
                    }
                }]
            }
        }
    });
    let parsed = parse::parse_youtube_playlist(
        &raw,
        Some("PLregular"),
        Some("https://www.youtube.com/playlist?list=PLregular"),
        None,
        None,
    )
    .unwrap();
    assert_eq!(parsed.title, "My YouTube List");
    assert_eq!(parsed.tracks.len(), 2);
    assert_eq!(parsed.tracks[0].artist, "Channel One");
    assert_eq!(parsed.tracks[0].duration, Some(201.0));
    assert_eq!(parsed.tracks[0].kind, "video");
    assert_eq!(parsed.tracks[1].artist, "Artist");
    assert_eq!(parsed.tracks[1].duration, Some(3723.0));
}

#[test]
fn parses_soundcloud_track_fixture() {
    let track: Value = serde_json::from_str(include_str!("fixtures/soundcloud_track.json")).unwrap();
    let parsed = parse::parse_soundcloud(&track).unwrap();
    assert!(!parsed.is_playlist);
    assert_eq!(parsed.tracks.len(), 1);
    let t = &parsed.tracks[0];
    assert_eq!(t.source, "soundcloud");
    assert_eq!(t.source_id, "293");
    assert_eq!(t.title, "Flickermood");
    assert_eq!(t.artist, "Forss");
    assert_eq!(t.url, "https://soundcloud.com/forss/flickermood");
    assert!((t.duration.unwrap() - 213.886).abs() < 0.01);
    assert!(t.thumbnail.as_ref().unwrap().contains("-t500x500."));
}

#[test]
fn parses_soundcloud_set_fixture() {
    // SoundCloud's page hydration lists every track id but only ships full metadata
    // for a few tracks; the rest are stubs that the content script hydrates via the API.
    let set: Value = serde_json::from_str(include_str!("fixtures/soundcloud_set_api.json")).unwrap();
    let parsed = parse::parse_soundcloud(&set).unwrap();
    assert!(parsed.is_playlist);
    assert_eq!(parsed.title, "𝘾𝙃𝙄𝙇𝙇");
    assert_eq!(parsed.tracks.len(), 5, "stub tracks without metadata are skipped");
    let t = &parsed.tracks[0];
    assert_eq!(t.source_id, "1004445667");
    assert_eq!(t.artist, "David Sanya");
    assert_eq!(t.url, "https://soundcloud.com/david_sanya/my-love");
    assert!((t.duration.unwrap() - 125.852).abs() < 0.01);
    assert!(t.thumbnail.as_ref().unwrap().starts_with("https://i1.sndcdn.com/artworks-"));
    assert_eq!(parsed.source_url.as_deref(), Some("https://soundcloud.com/lofi_chill/sets/lofi-chill"));

    // Hydration wrapper works too.
    let hydration = json!([
        {"hydratable": "anonymousId", "data": "abc"},
        {"hydratable": "playlist", "data": set}
    ]);
    let parsed2 = parse::parse_soundcloud(&hydration).unwrap();
    assert_eq!(parsed2.tracks.len(), 5);

    // A playlist of complete track objects parses all of them, in order.
    let full = json!({
        "kind": "playlist",
        "id": 42,
        "title": "Complete Set",
        "permalink_url": "https://soundcloud.com/tester/sets/complete-set",
        "user": {"username": "Tester"},
        "tracks": [
            {"id": 1, "kind": "track", "title": "One", "duration": 60000, "permalink_url": "https://soundcloud.com/tester/one", "user": {"username": "Tester"}},
            {"id": 2, "kind": "track", "title": "Two", "duration": 61000, "permalink_url": "https://soundcloud.com/tester/two", "user": {"username": "Tester"}},
            {"id": 3, "kind": "track", "title": "Three", "duration": 62000, "permalink_url": "https://soundcloud.com/tester/three", "user": {"username": "Tester"}},
            {"id": 4, "kind": "track"}
        ]
    });
    let parsed3 = parse::parse_soundcloud(&full).unwrap();
    assert_eq!(parsed3.tracks.len(), 3);
    let titles: Vec<&str> = parsed3.tracks.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(titles, vec!["One", "Two", "Three"]);
}

// ---------------------------------------------------------------------------
// Engine flows
// ---------------------------------------------------------------------------

#[test]
fn import_ytmusic_into_new_and_existing_playlists() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let raw: Value = serde_json::from_str(include_str!("fixtures/ytmusic_playlist_initial.json")).unwrap();
    let url = "https://music.youtube.com/playlist?list=PL4fGSI1pDJn6O1LS0XSd3RyO0Rq_LDeI";
    let _ = url;
    let url = "https://music.youtube.com/playlist?list=PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI";

    // Create a normal playlist first (the default "Favorites").
    let favorites = create_pl("Favorites");

    let res = call("import:youtube", json!({
        "raw": raw,
        "expectedListId": "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI",
        "url": url,
        "now": 5000
    }));
    assert_eq!(res["created"], true);
    assert_eq!(res["added"], 100);
    let pl_id = res["playlistId"].as_str().unwrap().to_string();
    assert_ne!(pl_id, favorites);
    assert_eq!(res["title"], "Top 100 Songs United States");
    let state = &res["state"];
    let pl = state["playlists"].as_array().unwrap().iter().find(|p| p["id"] == pl_id.as_str()).unwrap();
    assert_eq!(pl["items"].as_array().unwrap().len(), 100);
    assert_eq!(pl["source"], "youtube");
    assert_eq!(pl["sourceUrl"], url);
    // Importing must not jump the open playlist to the new import.
    assert_eq!(state["activePlaylistId"], favorites);
    assert_eq!(state["settings"]["lastTargetPlaylistId"], pl_id);

    // Importing the same URL again syncs into the same playlist without duplicates.
    let raw2: Value = serde_json::from_str(include_str!("fixtures/ytmusic_playlist_initial.json")).unwrap();
    let res = call("import:youtube", json!({
        "raw": raw2,
        "expectedListId": "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI",
        "url": url,
        "now": 6000
    }));
    assert_eq!(res["created"], false);
    assert_eq!(res["playlistId"], pl_id);
    assert_eq!(res["added"], 0);
    assert_eq!(res["skipped"], 100);

    // Adding the whole playlist into another specific playlist (target).
    let raw3: Value = serde_json::from_str(include_str!("fixtures/ytmusic_playlist_initial.json")).unwrap();
    let res = call("import:youtube", json!({
        "raw": raw3,
        "expectedListId": "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI",
        "url": url,
        "targetPlaylistId": favorites,
        "now": 7000
    }));
    assert_eq!(res["created"], false);
    assert_eq!(res["playlistId"], favorites);
    assert_eq!(res["added"], 100);
    let pl = res["state"]["playlists"].as_array().unwrap().iter().find(|p| p["id"] == favorites.as_str()).unwrap();
    assert_eq!(pl["items"].as_array().unwrap().len(), 100);
}

#[test]
fn import_soundcloud_set_flow() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let set: Value = serde_json::from_str(include_str!("fixtures/soundcloud_set_api.json")).unwrap();
    let hydration = json!([{"hydratable": "user", "data": {}}, {"hydratable": "playlist", "data": set}]);
    let res = call("import:soundcloud", json!({"raw": hydration, "now": 5000}));
    assert_eq!(res["created"], true);
    assert_eq!(res["added"], 5);
    assert_eq!(res["title"], "𝘾𝙃𝙄𝙇𝙇");
    let res2 = call("import:soundcloud", json!({"raw": hydration, "now": 6000}));
    assert_eq!(res2["created"], false);
    assert_eq!(res2["added"], 0);
    assert_eq!(res2["skipped"], 5);

    // Importing a single SoundCloud track payload is rejected (tracks are added individually).
    let track: Value = serde_json::from_str(include_str!("fixtures/soundcloud_track.json")).unwrap();
    let err = call_err("import:soundcloud", json!({"raw": track, "now": 7000}));
    assert!(err.contains("No SoundCloud playlist"), "{}", err);
}

#[test]
fn add_items_normalizes_and_dedupes() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let pl = create_pl("Favorites");
    // Add with only a URL: Rust classifies it as YouTube.
    let res = call("items:add", json!({
        "playlistId": pl,
        "items": [{"title": "Video A", "url": "https://www.youtube.com/watch?v=abc123"}],
        "now": 100
    }));
    assert_eq!(res["added"], 1);
    let item = &res["state"]["playlists"][0]["items"][0];
    assert_eq!(item["source"], "youtube");
    assert_eq!(item["sourceId"], "abc123");
    assert_eq!(item["url"], "https://www.youtube.com/watch?v=abc123");
    assert_eq!(item["thumbnail"], "https://i.ytimg.com/vi/abc123/hqdefault.jpg");
    assert_eq!(res["state"]["settings"]["lastTargetPlaylistId"], pl);

    // Duplicate is skipped.
    let res = call("items:add", json!({
        "playlistId": pl,
        "items": [{"title": "Video A again", "source": "youtube", "sourceId": "abc123"}],
        "now": 200
    }));
    assert_eq!(res["added"], 0);
    assert_eq!(res["skipped"], 1);

    // Direct media.
    let res = call("items:add", json!({
        "playlistId": pl,
        "items": [{"title": "Tone", "url": "https://example.com/tone.mp3", "duration": 2.5}],
        "now": 300
    }));
    assert_eq!(res["added"], 1);
    let item = &res["state"]["playlists"][0]["items"][1];
    assert_eq!(item["source"], "direct");
    assert_eq!(item["playUrl"], "https://example.com/tone.mp3");

    // Unknown source errors.
    let err = call_err("items:add", json!({
        "playlistId": pl,
        "items": [{"title": "Nope", "url": "https://example.com/page"}],
        "now": 400
    }));
    assert!(err.contains("Unsupported media source"), "{}", err);
}

#[test]
fn queue_shuffle_repeat_and_sync() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let pl = create_pl("Road Trip");
    let ids = add_sample_items(&pl, 5);
    assert_eq!(ids.len(), 5);

    // Start at the third item.
    let res = call("queue:set", json!({"playlistId": pl, "startItemId": ids[2], "now": 100}));
    assert_eq!(res["state"]["queue"]["current"], 2);
    assert_eq!(res["state"]["queue"]["isPlaying"], true);
    assert_eq!(res["state"]["queue"]["playlistId"], pl);

    // Next / prev.
    let res = call("queue:next", json!({"manual": true}));
    assert_eq!(res["state"]["queue"]["current"], 3);
    assert_eq!(res["ended"], false);
    let res = call("queue:prev", json!({}));
    assert_eq!(res["state"]["queue"]["current"], 2);

    // Natural next at the end without repeat ends playback.
    call("queue:jump", json!({"index": 4}));
    let res = call("queue:next", json!({"manual": false}));
    assert_eq!(res["ended"], true);
    assert_eq!(res["state"]["queue"]["isPlaying"], false);

    // Repeat cycle: off -> all -> one -> off.
    let res = call("queue:cycleRepeat", json!({}));
    assert_eq!(res["state"]["queue"]["repeat"], "all");
    call("queue:setPlaying", json!({"playing": true}));
    let res = call("queue:next", json!({"manual": false}));
    assert_eq!(res["ended"], false);
    assert_eq!(res["state"]["queue"]["current"], 0);
    assert_eq!(res["state"]["queue"]["isPlaying"], true);

    let res = call("queue:cycleRepeat", json!({}));
    assert_eq!(res["state"]["queue"]["repeat"], "one");
    let res = call("queue:next", json!({"manual": false}));
    assert_eq!(res["ended"], false);
    assert_eq!(res["state"]["queue"]["current"], 0, "repeat one stays on the same item");
    // Manual next still advances with repeat one.
    let res = call("queue:next", json!({"manual": true}));
    assert_eq!(res["state"]["queue"]["current"], 1);
    let res = call("queue:cycleRepeat", json!({}));
    assert_eq!(res["state"]["queue"]["repeat"], "off");

    // Shuffle toggle keeps the current track and keeps every item exactly once.
    let cur_before = {
        let c = res["state"]["queue"]["current"].as_u64().unwrap() as usize;
        res["state"]["queue"]["itemIds"][c].as_str().unwrap().to_string()
    };
    let res = call("queue:toggleShuffle", json!({}));
    let state = &res["state"];
    assert_eq!(state["queue"]["shuffle"], true);
    let qids: Vec<&str> = state["queue"]["itemIds"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(qids.len(), 5);
    assert_eq!(qids[0], cur_before, "current track moves to the front when shuffle turns on");
    assert_eq!(state["queue"]["current"], 0);
    let mut sorted = qids.clone();
    sorted.sort();
    let mut expected: Vec<&str> = ids.iter().map(|s| s.as_str()).collect();
    expected.sort();
    assert_eq!(sorted, expected);

    // Order is deterministic for the given seed: toggle back and forth twice.
    let res_off = call("queue:toggleShuffle", json!({}));
    let pl_order: Vec<&str> = res_off["state"]["playlists"][0]["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
    let qids_off: Vec<&str> = res_off["state"]["queue"]["itemIds"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(qids_off, pl_order, "unshuffle restores playlist order");

    // Removing the current item keeps the queue valid and advances to the item now at that slot.
    call("queue:toggleShuffle", json!({}));
    let res = call("queue:jump", json!({"index": 1}));
    let cur_id = res["state"]["queue"]["itemIds"][1].as_str().unwrap().to_string();
    let res = call("items:remove", json!({"playlistId": pl, "itemId": cur_id, "now": 300}));
    let q = &res["state"]["queue"];
    assert_eq!(q["itemIds"].as_array().unwrap().len(), 4);
    assert!(!q["itemIds"].as_array().unwrap().iter().any(|v| v.as_str() == Some(cur_id.as_str())));
    assert!(q["current"].as_u64().unwrap() < 4);

    // Deleting the playlist clears the queue.
    let res = call("playlist:delete", json!({"id": pl, "now": 400}));
    assert_eq!(res["state"]["queue"]["itemIds"].as_array().unwrap().len(), 0);
    assert!(res["state"]["queue"]["current"].is_null());
}

#[test]
fn shuffle_play_and_queue_move() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let pl = create_pl("Mix");
    let ids = add_sample_items(&pl, 6);
    let res = call("queue:shufflePlay", json!({"playlistId": pl}));
    let q = &res["state"]["queue"];
    assert_eq!(q["shuffle"], true);
    assert_eq!(q["isPlaying"], true);
    assert_eq!(q["current"], 0);
    let mut qids: Vec<String> = q["itemIds"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(qids.len(), 6);
    // Move queue item 0 to the end; current follows the item.
    let cur_id = qids[0].clone();
    let res = call("queue:move", json!({"from": 0, "to": 5}));
    let q = &res["state"]["queue"];
    assert_eq!(q["current"], 5);
    assert_eq!(q["itemIds"][5], cur_id);
    qids.sort();
    let mut expected = ids.clone();
    expected.sort();
    assert_eq!(qids, expected);

    // Adding a new track to the playlist while shuffled appends it to the queue.
    let res = call("items:add", json!({
        "playlistId": pl,
        "items": [{"title": "New One", "source": "youtube", "sourceId": "newvid"}],
        "now": 900
    }));
    let q = &res["state"]["queue"];
    assert_eq!(q["itemIds"].as_array().unwrap().len(), 7);
    assert_eq!(q["itemIds"][6], res["itemIds"][0]);
    assert_eq!(q["current"], 5, "current index is preserved");
    call("queue:clear", json!({}));
    let res = call("snapshot", json!({}));
    assert_eq!(res["state"]["queue"]["itemIds"].as_array().unwrap().len(), 0);
    assert_eq!(res["state"]["queue"]["shuffle"], true, "shuffle preference survives clearing");
}

#[test]
fn sort_search_rename_delete() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let pl = create_pl("Sorted");
    let items = vec![
        json!({"title": "Beta", "artist": "Zed", "duration": 300, "source": "youtube", "sourceId": "b"}),
        json!({"title": "Alpha", "artist": "Amy", "duration": 120, "source": "youtube", "sourceId": "a"}),
        json!({"title": "Gamma", "artist": "Amy", "duration": 200, "source": "youtube", "sourceId": "g"}),
        json!({"title": "Delta", "artist": "Bob", "duration": null, "source": "youtube", "sourceId": "d"}),
    ];
    call("items:add", json!({"playlistId": pl, "items": items, "now": 100}));
    let res = call("playlist:sort", json!({"id": pl, "by": "title", "now": 200}));
    let titles: Vec<&str> = res["state"]["playlists"][0]["items"].as_array().unwrap().iter().map(|i| i["title"].as_str().unwrap()).collect();
    assert_eq!(titles, vec!["Alpha", "Beta", "Delta", "Gamma"]);

    let res = call("playlist:sort", json!({"id": pl, "by": "artist", "now": 300}));
    let titles: Vec<&str> = res["state"]["playlists"][0]["items"].as_array().unwrap().iter().map(|i| i["title"].as_str().unwrap()).collect();
    assert_eq!(titles, vec!["Alpha", "Gamma", "Delta", "Beta"]);

    let res = call("playlist:sort", json!({"id": pl, "by": "duration", "now": 400}));
    let titles: Vec<&str> = res["state"]["playlists"][0]["items"].as_array().unwrap().iter().map(|i| i["title"].as_str().unwrap()).collect();
    assert_eq!(titles, vec!["Alpha", "Gamma", "Beta", "Delta"], "unknown duration sorts last");

    // Search within the playlist.
    let res = call("search", json!({"query": "amy", "playlistId": pl}));
    let found: Vec<&str> = res["items"].as_array().unwrap().iter().map(|x| x["item"]["title"].as_str().unwrap()).collect();
    assert_eq!(found.len(), 2);
    assert!(found.contains(&"Alpha") && found.contains(&"Gamma"));

    let res = call("search", json!({"query": "gamma amy"}));
    assert_eq!(res["items"].as_array().unwrap().len(), 1);

    let res = call("search", json!({"query": "sorted"}));
    assert_eq!(res["playlists"].as_array().unwrap().len(), 1);

    // Rename and unique names.
    let res = call("playlist:rename", json!({"id": pl, "name": "Favorites", "now": 500}));
    assert_eq!(res["state"]["playlists"][0]["name"], "Favorites");
    let pl2 = create_pl("Favorites");
    let res = call("snapshot", json!({}));
    let name2 = res["state"]["playlists"].as_array().unwrap().iter().find(|p| p["id"] == pl2.as_str()).unwrap()["name"].as_str().unwrap().to_string();
    assert_eq!(name2, "Favorites (2)");

    // setActive works and validates.
    call("playlist:setActive", json!({"id": pl}));
    let res = call("snapshot", json!({}));
    assert_eq!(res["state"]["activePlaylistId"], pl);
    call_err("playlist:setActive", json!({"id": "pl_missing"}));

    // Delete removes the playlist and picks another active one.
    let res = call("playlist:delete", json!({"id": pl, "now": 600}));
    assert_eq!(res["state"]["activePlaylistId"], pl2);
}

#[test]
fn volume_and_errors() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let res = call("settings:setVolume", json!({"volume": 2.5}));
    assert_eq!(res["state"]["settings"]["volume"], 1.0);
    let res = call("settings:setVolume", json!({"volume": -1}));
    assert_eq!(res["state"]["settings"]["volume"], 0.0);
    let res = call("settings:setVolume", json!({"volume": 0.4567}));
    assert_eq!(res["state"]["settings"]["volume"], 0.457);

    assert!(call_err("playlist:delete", json!({"id": "nope"})).contains("not found"));
    assert!(call_err("queue:set", json!({"playlistId": "nope"})).contains("not found"));
    assert!(call_err("bogus:op", json!({})).contains("Unknown core op"));
}

// ---------------------------------------------------------------------------
// Listening history & Veena Recap
// ---------------------------------------------------------------------------

fn utc_ms(year: i64, month: u32, day: u32, hour: u64) -> u64 {
    (veena_core::stats::days_from_civil(year, month, day) as u64) * 86_400_000 + hour * 3_600_000
}

fn play_session(
    playlist_id: &str,
    item_id: &str,
    now: u64,
    hour: u64,
    weekday: u64,
    date: &str,
    listened: f64,
    completed: bool,
) -> String {
    let start = call(
        "history:start",
        json!({
            "itemId": item_id,
            "playlistId": playlist_id,
            "now": now,
            "hour": hour,
            "weekday": weekday,
            "localDate": date,
        }),
    );
    let play_id = start["playId"].as_str().unwrap().to_string();
    call(
        "history:finish",
        json!({"playId": play_id, "listenedSeconds": listened, "completed": completed, "now": now + 60_000}),
    );
    play_id
}

#[test]
fn history_tracking_and_recap_stats() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let pl = create_pl("Mix");
    let items: Vec<Value> = vec![
        json!({"title": "Song A", "artist": "Artist One", "duration": 200.0, "thumbnail": "https://img.example/a.jpg", "source": "youtube", "sourceId": "ytA", "url": "https://music.youtube.com/watch?v=ytA", "kind": "track"}),
        json!({"title": "Song B", "artist": "Artist Two", "duration": 100.0, "thumbnail": "https://img.example/b.jpg", "source": "soundcloud", "sourceId": "scB", "url": "https://soundcloud.com/two/b", "kind": "track"}),
        json!({"title": "Song C", "artist": "Artist One", "duration": 50.0, "source": "direct", "sourceId": "https://cdn.example/c.wav", "url": "https://cdn.example/c.wav", "playUrl": "https://cdn.example/c.wav", "kind": "audio"}),
    ];
    let added = call("items:add", json!({"playlistId": pl, "items": items, "now": 1000}));
    let ids: Vec<String> = added["itemIds"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(ids.len(), 3);
    let (a, b, c) = (ids[0].as_str(), ids[1].as_str(), ids[2].as_str());

    // Three plays of Song A in 2026 (two in December, one in November).
    let a1 = play_session(&pl, a, utc_ms(2026, 12, 19, 21), 21, 6, "2026-12-19", 200.0, true);
    let _a2 = play_session(&pl, a, utc_ms(2026, 12, 12, 21), 21, 6, "2026-12-12", 120.0, false);
    let _a3 = play_session(&pl, a, utc_ms(2026, 11, 5, 20), 20, 4, "2026-11-05", 60.0, false);
    // Two plays of Song B in 2026 and one in 2025.
    let _b1 = play_session(&pl, b, utc_ms(2026, 12, 18, 14), 14, 5, "2026-12-18", 100.0, true);
    let _b2 = play_session(&pl, b, utc_ms(2026, 12, 17, 15), 15, 4, "2026-12-17", 40.0, false);
    let _b3 = play_session(&pl, b, utc_ms(2025, 12, 31, 23), 23, 3, "2025-12-31", 100.0, true);
    // One play of Song C in 2026.
    let _c1 = play_session(&pl, c, utc_ms(2026, 12, 19, 22), 22, 6, "2026-12-19", 50.0, true);

    let now = utc_ms(2026, 12, 20, 12);

    // ---- Year (2026) -----------------------------------------------------------
    let w = call("stats:recap", json!({"period": "year", "now": now}));
    assert_eq!(w["period"], "year");
    assert_eq!(w["periodLabel"], "2026");
    assert_eq!(w["hasPlays"], true);
    assert_eq!(w["totals"]["plays"], 6);
    assert_eq!(w["totals"]["seconds"], 570.0);
    assert_eq!(w["totals"]["minutes"], 9);
    assert_eq!(w["totals"]["hours"], 0);
    assert_eq!(w["totals"]["minutesPart"], 9);
    assert_eq!(w["totals"]["uniqueTracks"], 3);
    assert_eq!(w["totals"]["uniqueArtists"], 2);
    assert_eq!(w["totals"]["uniquePlaylists"], 1);
    assert_eq!(w["totals"]["uniqueDays"], 5);
    assert_eq!(w["totals"]["songEquivalent"], 3);

    let tracks = w["topTracks"].as_array().unwrap();
    assert_eq!(tracks.len(), 3);
    assert_eq!(tracks[0]["title"], "Song A");
    assert_eq!(tracks[0]["plays"], 3);
    assert_eq!(tracks[0]["seconds"], 380.0);
    assert_eq!(tracks[0]["sourceLabel"], "YouTube Music");
    assert_eq!(tracks[0]["thumbnail"], "https://img.example/a.jpg");
    assert_eq!(tracks[1]["title"], "Song B");
    assert_eq!(tracks[1]["plays"], 2);
    assert_eq!(tracks[1]["sourceLabel"], "SoundCloud");
    assert_eq!(tracks[2]["title"], "Song C");
    assert_eq!(tracks[2]["sourceLabel"], "Audio");

    let artists = w["topArtists"].as_array().unwrap();
    assert_eq!(artists.len(), 2);
    assert_eq!(artists[0]["name"], "Artist One");
    assert_eq!(artists[0]["plays"], 4);
    assert_eq!(artists[0]["seconds"], 430.0);
    assert_eq!(artists[0]["tracks"], 2);
    assert_eq!(artists[0]["topTrack"], "Song A");
    assert_eq!(artists[0]["thumbnail"], "https://img.example/a.jpg");
    assert_eq!(artists[1]["name"], "Artist Two");
    assert_eq!(artists[1]["plays"], 2);

    let sources = w["sources"].as_array().unwrap();
    assert_eq!(sources.len(), 3);
    assert_eq!(sources[0]["key"], "ytmusic");
    assert_eq!(sources[0]["plays"], 3);
    assert!((sources[0]["share"].as_f64().unwrap() - 380.0 / 570.0).abs() < 0.002);
    assert_eq!(sources[1]["key"], "soundcloud");
    assert_eq!(sources[2]["key"], "audio");

    assert_eq!(w["topPlaylists"][0]["name"], "Mix");
    assert_eq!(w["topPlaylists"][0]["plays"], 6);
    assert_eq!(w["topPlaylists"][0]["tracks"], 3);
    assert_eq!(w["topPlaylists"][0]["thumbs"].as_array().unwrap().len(), 2);

    let hourly = w["hourly"].as_array().unwrap();
    assert_eq!(hourly.len(), 24);
    assert_eq!(hourly[21], 320.0);
    assert_eq!(w["hourlyUnit"], "seconds");
    assert_eq!(w["peakHour"], 21);
    assert_eq!(w["peakHourLabel"], "9 PM");
    assert_eq!(w["persona"]["key"], "evening");
    assert_eq!(w["persona"]["title"], "Evening Listener");
    let dayparts = w["dayparts"].as_array().unwrap();
    let evening = dayparts.iter().find(|d| d["key"] == "evening").unwrap();
    assert_eq!(evening["seconds"], 380.0);
    assert_eq!(w["topWeekday"], "Sat");
    assert_eq!(w["topDay"]["date"], "2026-12-19");
    assert_eq!(w["topDay"]["seconds"], 250.0);

    // Library summary exists even before any plays.
    let lib = &w["library"];
    assert_eq!(lib["playlists"], 1);
    assert_eq!(lib["tracks"], 3);
    assert_eq!(lib["seconds"], 350.0);
    assert_eq!(lib["artists"][0]["name"], "Artist One");
    assert_eq!(lib["artists"][0]["tracks"], 2);

    // ---- Last 30 days drops the November and 2025 plays --------------------------
    let m = call("stats:recap", json!({"period": "month", "now": now}));
    assert_eq!(m["period"], "month");
    assert_eq!(m["periodLabel"], "Last 30 days");
    assert_eq!(m["totals"]["plays"], 5);
    assert_eq!(m["totals"]["seconds"], 510.0);
    assert_eq!(m["totals"]["uniqueDays"], 4);
    assert_eq!(m["topTracks"][0]["title"], "Song A");
    assert_eq!(m["topTracks"][0]["plays"], 2);
    assert_eq!(m["topArtists"][0]["name"], "Artist One");
    assert_eq!(m["topArtists"][0]["plays"], 3);

    // ---- All time includes the 2025 play ----------------------------------------
    let all = call("stats:recap", json!({"period": "all", "now": now}));
    assert_eq!(all["periodLabel"], "All time");
    assert_eq!(all["totals"]["plays"], 7);
    assert_eq!(all["totals"]["seconds"], 670.0);
    assert_eq!(all["topTracks"][0]["title"], "Song A");
    assert_eq!(all["topTracks"][0]["plays"], 3);
    assert_eq!(all["topTracks"][1]["title"], "Song B");
    assert_eq!(all["topTracks"][1]["plays"], 3);
    assert_eq!(all["topArtists"][1]["name"], "Artist Two");
    assert_eq!(all["topArtists"][1]["plays"], 3);

    // ---- Progress updates keep the highest value and completion fills duration ---
    let started = call("history:start", json!({"itemId": a, "playlistId": pl, "now": now, "hour": 8, "weekday": 0, "localDate": "2026-12-20"}));
    let pid = started["playId"].as_str().unwrap();
    call("history:finish", json!({"playId": pid, "listenedSeconds": 10.0}));
    call("history:progress", json!({"playId": pid, "listenedSeconds": 25.0}));
    call("history:finish", json!({"playId": pid, "listenedSeconds": 15.0}));
    let snap = call("snapshot", json!({}));
    let rec = snap["state"]["history"].as_array().unwrap().iter().find(|r| r["id"] == pid).unwrap();
    assert_eq!(rec["listenedSeconds"], 25.0);
    assert_eq!(rec["completed"], false);
    call("history:finish", json!({"playId": pid, "listenedSeconds": 25.0, "completed": true}));
    let snap = call("snapshot", json!({}));
    let rec = snap["state"]["history"].as_array().unwrap().iter().find(|r| r["id"] == pid).unwrap();
    assert_eq!(rec["listenedSeconds"], 200.0);
    assert_eq!(rec["completed"], true);

    // ---- History survives a reload (init with saved state) -----------------------
    let saved = snap["state"].clone();
    let history_count = saved["history"].as_array().unwrap().len();
    assert_eq!(history_count, 8);
    call("init", json!({"state": saved, "seed": 99, "now": now}));
    let all2 = call("stats:recap", json!({"period": "all", "now": now}));
    assert_eq!(all2["totals"]["plays"], 8);
    assert_eq!(all2["totals"]["seconds"], 870.0);

    // ---- Clear history ----------------------------------------------------------
    let cleared = call("history:clear", json!({}));
    assert_eq!(cleared["cleared"], 8);
    let empty = call("stats:recap", json!({"period": "year", "now": now}));
    assert_eq!(empty["hasPlays"], false);
    assert_eq!(empty["totals"]["plays"], 0);
    assert_eq!(empty["topTracks"].as_array().unwrap().len(), 0);
    assert_eq!(empty["library"]["tracks"], 3);

    // ---- Error cases ------------------------------------------------------------
    assert!(call_err("history:start", json!({"now": now})).contains("itemId"));
    assert!(call_err("history:start", json!({"itemId": "it_missing", "now": now})).contains("Item not found"));
    assert!(call_err("history:finish", json!({"playId": a1, "listenedSeconds": 1.0})).contains("not found"));
}
#[test]
fn spotify_play_next_layout_and_playlist_move() {
    let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    reset();

    // ---- Spotify URL classification ---------------------------------------------
    assert_eq!(
        parse::classify_url("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc"),
        UrlKind::SpotifyTrack("4cOdK2wGLETKBW3PvgPWqT".into())
    );
    assert_eq!(
        parse::classify_url("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"),
        UrlKind::SpotifyPlaylist("37i9dQZF1DXcBWIGoYBM5M".into())
    );
    assert_eq!(
        parse::classify_url("https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT"),
        UrlKind::SpotifyTrack("4cOdK2wGLETKBW3PvgPWqT".into())
    );
    assert_eq!(parse::classify_url("https://open.spotify.com/search/hello"), UrlKind::Unknown);
    let sp_kind = parse::classify_url("https://open.spotify.com/playlist/abc");
    assert_eq!(sp_kind.source(), "spotify");
    assert_eq!(sp_kind.source_id(), Some("abc"));
    assert_eq!(sp_kind.default_kind(), "playlist");
    let classified = call("url:classify", json!({"url": "https://open.spotify.com/track/xyz"}));
    assert_eq!(classified["kind"], "spotifyTrack");
    assert_eq!(classified["source"], "spotify");

    // ---- Add a Spotify track through items:add -----------------------------------
    let mix = create_pl("Mix");
    let added = call(
        "items:add",
        json!({
            "playlistId": mix,
            "now": 2000,
            "items": [{
                "title": "Never Gonna Give You Up",
                "artist": "Rick Astley",
                "duration": 213.56,
                "thumbnail": "https://i.scdn.co/image/cover",
                "source": "spotify",
                "sourceId": "4cOdK2wGLETKBW3PvgPWqT",
                "url": "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"
            }]
        }),
    );
    assert_eq!(added["added"], 1);
    let sp_item = &added["state"]["playlists"][0]["items"][0];
    assert_eq!(sp_item["source"], "spotify");
    assert_eq!(sp_item["kind"], "track");
    assert_eq!(sp_item["url"], "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT");
    assert!(sp_item["playUrl"].is_null());

    // ---- Import a Spotify playlist ------------------------------------------------
    let imported = call(
        "import:spotify",
        json!({
            "url": "https://open.spotify.com/playlist/PLSP1",
            "title": "Spotify Mix",
            "now": 3000,
            "tracks": [
                {"uri": "spotify:track:sp1", "title": "Stop The Wedding!", "artist": "Ashe", "duration": 198.84},
                {"uri": "spotify:track:sp2", "title": "Housewife", "artist": "Tate McRae", "duration": 208.81, "thumbnail": "https://i.scdn.co/image/y"}
            ]
        }),
    );
    assert_eq!(imported["created"], true);
    assert_eq!(imported["added"], 2);
    let spl = imported["playlistId"].as_str().unwrap().to_string();
    let snap = call("snapshot", json!({}));
    let sp_pl = snap["state"]["playlists"].as_array().unwrap().iter().find(|p| p["id"] == spl.as_str()).unwrap().clone();
    assert_eq!(sp_pl["source"], "spotify");
    assert_eq!(sp_pl["items"].as_array().unwrap().len(), 2);
    assert_eq!(sp_pl["items"][0]["source"], "spotify");
    assert_eq!(sp_pl["items"][0]["sourceId"], "sp1");
    assert_eq!(sp_pl["items"][0]["url"], "https://open.spotify.com/track/sp1");
    assert_eq!(sp_pl["items"][1]["thumbnail"], "https://i.scdn.co/image/y");
    let again = call(
        "import:spotify",
        json!({
            "url": "https://open.spotify.com/playlist/PLSP1",
            "title": "Spotify Mix",
            "now": 3100,
            "tracks": [{"uri": "spotify:track:sp1", "title": "Stop The Wedding!", "artist": "Ashe"}]
        }),
    );
    assert_eq!(again["created"], false);
    assert_eq!(again["added"], 0);
    assert!(call_err("import:spotify", json!({"title": "Empty", "tracks": []})).contains("No tracks"));

    // ---- Sidebar playlist move ----------------------------------------------------
    let moved = call("playlist:move", json!({"from": 1, "to": 0}));
    assert_eq!(moved["state"]["playlists"][0]["name"], "Spotify Mix");
    assert_eq!(moved["state"]["playlists"][1]["name"], "Mix");
    assert!(call_err("playlist:move", json!({"from": 0, "to": 9})).contains("range"));

    // ---- Play next (same playlist) ------------------------------------------------
    let qpl = create_pl("Queue");
    let ids = add_sample_items(&qpl, 4);
    call("queue:set", json!({"playlistId": qpl, "now": 4000}));
    let res = call("queue:playNext", json!({"playlistId": qpl, "itemId": ids[2], "now": 4100}));
    assert_eq!(res["queuedNext"], true);
    assert_eq!(res["state"]["queue"]["nextUp"]["startItemId"], ids[2].as_str());
    let next = call("queue:next", json!({"manual": false, "now": 4200}));
    assert_eq!(next["ended"], false);
    assert_eq!(next["state"]["queue"]["current"], 2);
    assert!(next["state"]["queue"]["nextUp"].is_null());
    assert_eq!(next["state"]["queue"]["isPlaying"], true);
    let next2 = call("queue:next", json!({"manual": false, "now": 4300}));
    assert_eq!(next2["state"]["queue"]["current"], 3);

    // ---- Play next across playlists (track) -----------------------------------------
    let sp_ids: Vec<String> = sp_pl["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap().to_string()).collect();
    call("queue:playNext", json!({"playlistId": spl, "itemId": sp_ids[0], "now": 4400}));
    let jumped = call("queue:next", json!({"manual": false, "now": 4500}));
    assert_eq!(jumped["state"]["queue"]["playlistId"], spl.as_str());
    assert_eq!(jumped["state"]["queue"]["current"], 0);
    assert_eq!(jumped["state"]["queue"]["itemIds"][0], sp_ids[0].as_str());
    assert_eq!(jumped["state"]["queue"]["isPlaying"], true);
    assert!(jumped["state"]["queue"]["nextUp"].is_null());

    // ---- Play next (whole playlist from another playlist) ----------------------------
    call("queue:playNext", json!({"playlistId": qpl, "now": 4600}));
    let snap = call("snapshot", json!({}));
    assert_eq!(snap["state"]["queue"]["nextUp"]["playlistId"], qpl.as_str());
    assert!(snap["state"]["queue"]["nextUp"]["startItemId"].is_null());
    call("queue:playNext", json!({"playlistId": spl, "itemId": sp_ids[1], "now": 4650}));
    let jumped2 = call("queue:next", json!({"manual": true, "now": 4700}));
    assert_eq!(jumped2["state"]["queue"]["playlistId"], spl.as_str());
    assert_eq!(jumped2["state"]["queue"]["current"], 1);

    // ---- Play next starts playback when the queue is empty ---------------------------
    call("queue:clear", json!({"now": 5000}));
    let started = call("queue:playNext", json!({"playlistId": qpl, "itemId": ids[1], "now": 5100}));
    assert_eq!(started["state"]["queue"]["playlistId"], qpl.as_str());
    assert_eq!(started["state"]["queue"]["current"], 1);
    assert_eq!(started["state"]["queue"]["isPlaying"], true);
    assert!(started["state"]["queue"]["nextUp"].is_null());
    assert!(call_err("queue:playNext", json!({"playlistId": qpl, "itemId": "it_nope"})).contains("Item not found"));
    assert!(call_err("queue:playNext", json!({"playlistId": "pl_nope"})).contains("Playlist not found"));

    // ---- Settings: page button visibility and layout sizes ----------------------------
    let snap = call("snapshot", json!({}));
    assert_eq!(snap["state"]["settings"]["showPageButton"], true);
    let off = call("settings:setShowPageButton", json!({"visible": false}));
    assert_eq!(off["state"]["settings"]["showPageButton"], false);
    let on = call("settings:setShowPageButton", json!({"visible": true}));
    assert_eq!(on["state"]["settings"]["showPageButton"], true);
    let layout = call("settings:setLayout", json!({"sidebarWidth": 999, "queueWidth": 10}));
    assert_eq!(layout["state"]["settings"]["sidebarWidth"], 460.0);
    assert_eq!(layout["state"]["settings"]["queueWidth"], 200.0);
    let layout2 = call("settings:setLayout", json!({"sidebarWidth": 300, "queueWidth": 360}));
    assert_eq!(layout2["state"]["settings"]["sidebarWidth"], 300.0);
    assert_eq!(layout2["state"]["settings"]["queueWidth"], 360.0);

    // ---- Deleting the playlist that holds a queued-next target clears it ------------
    call("queue:playNext", json!({"playlistId": spl, "itemId": sp_ids[0], "now": 6000}));
    let snap = call("snapshot", json!({}));
    assert!(snap["state"]["queue"]["nextUp"].is_object());
    call("playlist:delete", json!({"id": spl, "now": 6100}));
    let snap = call("snapshot", json!({}));
    assert!(snap["state"]["queue"]["nextUp"].is_null());
}

#[test]
fn restore_sort_order_and_search_parsers() {
    let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    reset();
    let pl = create_pl("Undo Sort");
    let items = vec![
        json!({"title": "Tone B", "source": "youtube", "sourceId": "b"}),
        json!({"title": "Tone C", "source": "youtube", "sourceId": "c"}),
        json!({"title": "Tone A", "source": "youtube", "sourceId": "a"}),
    ];
    let added = call("items:add", json!({"playlistId": pl, "items": items, "now": 100}));
    let original_ids: Vec<String> = added["itemIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    let sorted = call("playlist:sort", json!({"id": pl, "by": "title", "now": 200}));
    let sorted_ids: Vec<String> = sorted["state"]["playlists"][0]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_string())
        .collect();
    assert_ne!(original_ids, sorted_ids);
    let restored = call(
        "playlist:restoreOrder",
        json!({"id": pl, "itemIds": original_ids, "now": 300}),
    );
    let restored_ids: Vec<String> = restored["state"]["playlists"][0]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(restored_ids, original_ids);
    assert!(call_err("playlist:restoreOrder", json!({"id": pl, "itemIds": []})).contains("order"));

    // YouTube Music search entry (localized row with artist in the play label).
    let ytm_raw = json!([{
        "path": "/search",
        "data": {
            "contents": {
                "musicResponsiveListItemRenderer": {
                    "thumbnail": {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [{"url": "https://yt3.example/thumb.jpg", "width": 60, "height": 60}]}}},
                    "overlay": {"musicItemThumbnailOverlayRenderer": {"content": {"musicPlayButtonRenderer": {"accessibilityPlayData": {"accessibilityData": {"label": "Play Never Gonna Give You Up - Rick Astley"}}}}}},
                    "flexColumns": [
                        {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Never Gonna Give You Up", "navigationEndpoint": {"watchEndpoint": {"videoId": "lYBUbBu4W08"}}}]}}},
                        {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Song"}, {"text": " • "}, {"text": "3:34"}]}}}
                    ]
                }
            }
        }
    }]);
    let ytm = call("search:ytm", json!({"raw": ytm_raw}));
    assert_eq!(ytm["items"].as_array().unwrap().len(), 1);
    assert_eq!(ytm["items"][0]["title"], "Never Gonna Give You Up");
    assert_eq!(ytm["items"][0]["artist"], "Rick Astley");
    assert_eq!(ytm["items"][0]["sourceId"], "lYBUbBu4W08");
    assert_eq!(ytm["items"][0]["url"], "https://music.youtube.com/watch?v=lYBUbBu4W08");
    assert_eq!(ytm["items"][0]["duration"], 214.0);

    // SoundCloud search response.
    let sc = call(
        "search:soundcloud",
        json!({"data": {"collection": [
            {"id": 253508261, "title": "Never Gonna Give You Up", "permalink_url": "https://soundcloud.com/rick-astley-official/never-gonna-give-you-up", "duration": 213619, "artwork_url": "https://i1.sndcdn.com/art-large.jpg", "user": {"username": "Rick Astley"}},
            {"id": 253508262, "title": "", "permalink_url": "https://soundcloud.com/x/y"}
        ]}}),
    );
    assert_eq!(sc["items"].as_array().unwrap().len(), 1);
    assert_eq!(sc["items"][0]["source"], "soundcloud");
    assert_eq!(sc["items"][0]["artist"], "Rick Astley");
    assert_eq!(sc["items"][0]["thumbnail"], "https://i1.sndcdn.com/art-t500x500.jpg");

    // Spotify web player search response.
    let sp = call(
        "search:spotify",
            json!({
            "data": {
                "searchV2": {
                    "tracksV2": {
                        "items": [{
                            "item": {
                                "data": {
                                    "uri": "spotify:track:4PTG3Z6ehGkBFwjybzWkR8",
                                    "id": "4PTG3Z6ehGkBFwjybzWkR8",
                                    "name": "Never Gonna Give You Up",
                                    "artists": {"items": [{"profile": {"name": "Rick Astley"}}]},
                                    "duration": {"totalMilliseconds": 213573},
                                    "albumOfTrack": {
                                        "name": "Whenever You Need Somebody",
                                        "coverArt": {"sources": [
                                            {"width": 64, "url": "https://i.scdn.co/image/small"},
                                            {"width": 640, "url": "https://i.scdn.co/image/big"}
                                        ]}
                                    }
                                }
                            }
                        }]
                    }
                }
            }
        }),
    );
    assert_eq!(sp["items"].as_array().unwrap().len(), 1);
    assert_eq!(sp["items"][0]["source"], "spotify");
    assert_eq!(sp["items"][0]["title"], "Never Gonna Give You Up");
    assert_eq!(sp["items"][0]["artist"], "Rick Astley");
    assert_eq!(sp["items"][0]["thumbnail"], "https://i.scdn.co/image/big");
    assert_eq!(sp["items"][0]["duration"], 213.573);
    assert_eq!(sp["items"][0]["url"], "https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8");
}

#[test]
fn queue_add_playlist_picture_and_data_import() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let a = create_pl("Queue A");
    let b = create_pl("Queue B");
    let ids_a = add_sample_items(&a, 2);
    let ids_b = add_sample_items(&b, 2);

    // Start playing playlist A, then add a track from playlist B to the queue.
    let res = call("queue:set", json!({"playlistId": a, "now": 100}));
    assert_eq!(res["state"]["queue"]["current"], 0);
    assert_eq!(res["state"]["queue"]["extra"].as_array().unwrap().len(), 0);
    let res = call("queue:add", json!({"playlistId": b, "itemId": ids_b[1], "now": 200}));
    assert_eq!(res["started"], false);
    assert_eq!(res["queued"], 1);
    assert_eq!(res["state"]["queue"]["extra"].as_array().unwrap().len(), 1);
    assert_eq!(res["state"]["queue"]["extra"][0]["playlistId"], b);
    assert_eq!(res["state"]["queue"]["extra"][0]["itemId"], ids_b[1]);

    // Base order plays first, then the added-to-queue track.
    let res = call("queue:next", json!({"manual": true}));
    assert_eq!(res["state"]["queue"]["current"], 1);
    assert!(res["state"]["queue"]["currentExtra"].is_null());
    let res = call("queue:next", json!({"manual": true}));
    assert_eq!(res["state"]["queue"]["currentExtra"], 0);
    assert_eq!(res["state"]["queue"]["current"], 1);
    let res = call("queue:next", json!({"manual": true}));
    assert_eq!(res["ended"], true);
    assert_eq!(res["state"]["queue"]["isPlaying"], false);

    // Previous from the first added track goes to the last base track.
    let res = call("queue:prev", json!({}));
    assert_eq!(res["state"]["queue"]["current"], 1);
    assert!(res["state"]["queue"]["currentExtra"].is_null());

    // Combined index jump reaches the extra track and back.
    let res = call("queue:jump", json!({"index": 2}));
    assert_eq!(res["state"]["queue"]["currentExtra"], 0);
    assert_eq!(res["state"]["queue"]["isPlaying"], true);
    let res = call("queue:jump", json!({"index": 0}));
    assert_eq!(res["state"]["queue"]["current"], 0);
    assert!(res["state"]["queue"]["currentExtra"].is_null());

    // Add a whole playlist, then delete the source of one extra track.
    let res = call("queue:add", json!({"playlistId": a}));
    assert_eq!(res["queued"], 2);
    assert_eq!(res["state"]["queue"]["extra"].as_array().unwrap().len(), 3);
    let res = call("playlist:delete", json!({"id": b, "now": 300}));
    assert_eq!(res["state"]["queue"]["extra"].as_array().unwrap().len(), 2);
    let res = call("queue:clear", json!({}));
    assert_eq!(res["state"]["queue"]["extra"].as_array().unwrap().len(), 0);
    assert!(res["state"]["queue"]["currentExtra"].is_null());

    // Queue add starts playback when nothing is queued.
    let res = call("queue:add", json!({"playlistId": a, "itemId": ids_a[1], "now": 400}));
    assert_eq!(res["started"], true);
    assert_eq!(res["state"]["queue"]["playlistId"], a);
    assert_eq!(res["state"]["queue"]["current"], 1);
    assert_eq!(res["state"]["queue"]["isPlaying"], true);

    // Playlist picture: https link, embedded image, remove, reject bad values.
    let res = call(
        "playlist:setThumbnail",
        json!({"id": a, "thumbnail": "https://img.example/cover.jpg", "now": 500}),
    );
    assert_eq!(res["state"]["playlists"][0]["thumbnail"], "https://img.example/cover.jpg");
    let data_url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let res = call("playlist:setThumbnail", json!({"id": a, "thumbnail": data_url}));
    assert_eq!(res["state"]["playlists"][0]["thumbnail"], data_url);
    let err = call_err("playlist:setThumbnail", json!({"id": a, "thumbnail": "javascript:alert(1)"}));
    assert!(err.contains("http"));
    let res = call("playlist:setThumbnail", json!({"id": a, "thumbnail": null}));
    assert!(res["state"]["playlists"][0]["thumbnail"].is_null());

    // Data import replaces the library, clears bad pictures and stops playback.
    let exported = call("snapshot", json!({}));
    let mut imported = exported["state"].clone();
    imported["playlists"][0]["name"] = json!("Imported Name");
    imported["playlists"][0]["thumbnail"] = json!("javascript:bad");
    imported["queue"]["isPlaying"] = json!(true);
    let res = call("data:import", json!({"state": imported}));
    assert_eq!(res["playlists"], 1);
    assert_eq!(res["tracks"], 2);
    assert_eq!(res["state"]["playlists"][0]["name"], "Imported Name");
    assert!(res["state"]["playlists"][0]["thumbnail"].is_null());
    assert_eq!(res["state"]["queue"]["isPlaying"], false);
    let err = call_err("data:import", json!({"state": {"playlists": "nope"}}));
    assert!(err.contains("Veena"));
    let err = call_err("data:import", json!({"state": 5}));
    assert!(err.contains("Veena"));
}

#[test]
fn independent_queue_offline_and_new_provider_parsers() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();

    // Search parsers: Deezer and MediathekViewWeb (ARD/ZDF).
    let dz = call(
        "search:deezer",
        json!({
            "data": {
                "total": 2,
                "data": [{
                    "id": 3135556,
                    "title": "Harder Better Faster",
                    "duration": 224,
                    "preview": "https://cdns-preview.example/stream.mp3",
                    "link": "https://www.deezer.com/track/3135556",
                    "artist": {"name": "Daft Punk"},
                    "album": {"title": "Discovery", "cover_big": "https://e-cdns-images.example/cover.jpg"}
                }]
            }
        }),
    );
    assert_eq!(dz["items"].as_array().unwrap().len(), 1);
    assert_eq!(dz["items"][0]["source"], "deezer");
    assert_eq!(dz["items"][0]["playUrl"], "https://cdns-preview.example/stream.mp3");
    assert_eq!(dz["items"][0]["artist"], "Daft Punk");

    let mv = call(
        "search:mediathek",
        json!({
            "source": "ard",
            "data": {"result": {"results": [{
                "id": "ard-1",
                "channel": "ARD",
                "topic": "Wissen",
                "title": "Die Sendung",
                "duration": 1800,
                "url_website": "https://www.ardmediathek.de/video/1",
                "url_video": "https://media.example/video.mp4"
            }]}}
        }),
    );
    assert_eq!(mv["items"][0]["source"], "ard");
    assert_eq!(mv["items"][0]["album"], "Wissen");
    assert_eq!(mv["items"][0]["playUrl"], "https://media.example/video.mp4");
    assert_eq!(mv["items"][0]["kind"], "video");

    // Independent playback: no playlist is needed and playlist data is unchanged.
    let pl = create_pl("Keep Me");
    let direct_id = call(
        "items:add",
        json!({"playlistId": pl, "items": [
            {"title": "Local Song", "artist": "Tester", "source": "direct", "url": "https://media.example/song.mp3", "kind": "audio"},
            {"title": "YouTube Song", "source": "youtube", "sourceId": "dQw4w9WgXcQ", "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "kind": "track"}
        ]}),
    )["itemIds"][0].clone();
    let direct_id = direct_id.as_str().unwrap().to_string();
    let before = call("snapshot", json!({}));
    let res = call(
        "queue:playIndependent",
        json!({
            "now": 1000,
            "startIndex": 1,
            "items": [
                {"title": "Preview One", "artist": "Deezer Artist", "source": "deezer", "sourceId": "11", "url": "https://www.deezer.com/track/11", "playUrl": "https://cdn.example/one.mp3", "kind": "track"},
                {"title": "Preview Two", "artist": "Deezer Artist", "source": "deezer", "sourceId": "12", "url": "https://www.deezer.com/track/12", "playUrl": "https://cdn.example/two.mp3", "kind": "track"}
            ]
        }),
    );
    let q = &res["state"]["queue"];
    assert!(q["playlistId"].is_null());
    assert_eq!(q["itemIds"].as_array().unwrap().len(), 0);
    assert_eq!(q["extra"].as_array().unwrap().len(), 2);
    assert_eq!(q["extra"][0]["item"]["title"], "Preview One");
    assert_eq!(q["extra"][0]["item"]["playUrl"], "https://cdn.example/one.mp3");
    assert_eq!(q["currentExtra"], 1);
    assert_eq!(q["isPlaying"], true);
    assert_eq!(res["state"]["playlists"], before["state"]["playlists"]);

    // History records the standalone track without a playlist.
    let standalone_id = q["extra"][1]["itemId"].as_str().unwrap().to_string();
    let hist = call("history:start", json!({"itemId": standalone_id, "now": 2000}));
    assert!(hist["playId"].is_string());
    let plot = call("snapshot", json!({}));
    let rec = plot["state"]["history"].as_array().unwrap().last().unwrap();
    assert!(rec["playlistId"].is_null());
    assert_eq!(rec["playlistName"], "Independent player");
    assert_eq!(rec["title"], "Preview Two");

    // Queue navigation works inside the independent queue.
    let res = call("queue:next", json!({"manual": true}));
    assert_eq!(res["ended"], true);
    let res = call("queue:prev", json!({}));
    assert_eq!(res["state"]["queue"]["currentExtra"], 0);
    assert_eq!(res["state"]["queue"]["isPlaying"], true);

    // Offline copies are allowed for direct files only.
    let res = call("items:setOffline", json!({"playlistId": pl, "itemId": direct_id, "offline": true}));
    assert_eq!(res["state"]["playlists"][0]["items"][0]["offline"], true);
    let yt_item_id = res["state"]["playlists"][0]["items"][1]["id"].clone();
    let err = call_err("items:setOffline", json!({"playlistId": pl, "itemId": yt_item_id, "offline": true}));
    assert!(err.contains("Offline"), "unexpected error: {}", err);
    let mut exported = call("snapshot", json!({})).clone();
    exported["state"]["queue"]["isPlaying"] = json!(true);
    let imported = call("data:import", json!({"state": exported["state"]}));
    assert_eq!(imported["state"]["playlists"][0]["items"][0]["offline"], false);
}

#[test]
fn merge_import_keeps_existing_data_and_skips_duplicates() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let shared = create_pl("Shared");
    let shared_item = call(
        "items:add",
        json!({"playlistId": shared, "now": 2000, "items": [{
            "title": "Existing Song",
            "source": "youtube",
            "sourceId": "vid00",
            "url": "https://www.youtube.com/watch?v=vid00",
            "kind": "track"
        }]}),
    )["itemIds"][0]
        .as_str()
        .unwrap()
        .to_string();
    call(
        "playlist:setThumbnail",
        json!({"id": shared, "thumbnail": "https://img.example/keep.jpg", "now": 2100}),
    );
    call("settings:setVolume", json!({"volume": 0.35}));

    let imported = json!({
        "settings": {"volume": 0.11},
        "playlists": [
            {
                "name": "Shared",
                "description": "Imported description",
                "thumbnail": "https://img.example/replace.jpg",
                "items": [
                    {
                        "title": "Duplicate Song",
                        "source": "youtube",
                        "sourceId": "vid00",
                        "url": "https://www.youtube.com/watch?v=vid00",
                        "kind": "track"
                    },
                    {
                        "title": "New Song",
                        "source": "youtube",
                        "sourceId": "vid99",
                        "url": "https://www.youtube.com/watch?v=vid99",
                        "kind": "track"
                    }
                ]
            },
            {
                "name": "New Mix",
                "thumbnail": "https://img.example/new.jpg",
                "items": [{
                    "title": "Direct Track",
                    "source": "direct",
                    "sourceId": "https://media.example/tone.mp3",
                    "url": "https://media.example/tone.mp3",
                    "playUrl": "https://media.example/tone.mp3",
                    "kind": "audio",
                    "offline": true
                }]
            }
        ]
    });
    let res = call(
        "data:import",
        json!({"state": imported, "mode": "merge", "now": 5000}),
    );
    assert_eq!(res["mode"], "merge");
    assert_eq!(res["addedPlaylists"], 1);
    assert_eq!(res["mergedPlaylists"], 1);
    assert_eq!(res["addedTracks"], 2);
    assert_eq!(res["skippedTracks"], 1);

    let state = &res["state"];
    let shared_pl = state["playlists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "Shared")
        .unwrap();
    assert_eq!(shared_pl["id"], shared);
    assert_eq!(shared_pl["thumbnail"], "https://img.example/keep.jpg");
    assert_eq!(shared_pl["description"], "");
    let shared_titles: Vec<&str> = shared_pl["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["title"].as_str().unwrap())
        .collect();
    assert_eq!(shared_titles, vec!["Existing Song", "New Song"]);
    assert_eq!(shared_pl["items"][0]["id"], shared_item);

    let new_pl = state["playlists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "New Mix")
        .unwrap();
    assert_eq!(new_pl["thumbnail"], "https://img.example/new.jpg");
    assert_eq!(new_pl["items"][0]["title"], "Direct Track");
    assert_eq!(new_pl["items"][0]["offline"], false);

    // Merge leaves settings and the active playlist untouched.
    assert_eq!(state["settings"]["volume"], 0.35);
    assert_eq!(state["activePlaylistId"], shared);

    let err = call_err(
        "data:import",
        json!({"state": {"playlists": "nope"}, "mode": "merge"}),
    );
    assert!(err.contains("Veena"));
}

#[test]
fn playlist_groups_and_no_jump_on_add() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let first = create_pl("Favorites");
    let second = call("playlist:create", json!({"name": "Road Trip", "activate": false, "now": 1001}));
    let second_id = second["playlistId"].as_str().unwrap().to_string();
    assert_eq!(second["state"]["activePlaylistId"], first);

    let created = call("group:create", json!({"name": "Workout", "now": 1100}));
    let group_id = created["groupId"].as_str().unwrap().to_string();
    assert_eq!(created["state"]["playlistGroups"][0]["name"], "Workout");

    let assigned = call("playlist:setGroup", json!({"id": second_id, "groupId": group_id, "now": 1200}));
    let pl = assigned["state"]["playlists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == second_id.as_str())
        .unwrap();
    assert_eq!(pl["groupId"], group_id);

    // Adding to the grouped playlist keeps the active playlist where it was.
    add_sample_items(&second_id, 2);
    let snap = call("snapshot", json!({}));
    assert_eq!(snap["state"]["activePlaylistId"], first);
    assert_eq!(snap["state"]["settings"]["lastTargetPlaylistId"], second_id);

    let renamed = call("group:rename", json!({"id": group_id, "name": "Gym", "now": 1300}));
    assert_eq!(renamed["state"]["playlistGroups"][0]["name"], "Gym");

    // A duplicate group name gets a suffix.
    let dup = call("group:create", json!({"name": "Gym", "now": 1350}));
    assert_eq!(dup["state"]["playlistGroups"][1]["name"], "Gym (2)");

    let deleted = call("group:delete", json!({"id": group_id}));
    let pl = deleted["state"]["playlists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == second_id.as_str())
        .unwrap();
    assert!(pl["groupId"].is_null());
    assert_eq!(deleted["state"]["playlistGroups"].as_array().unwrap().len(), 1);

    let err = call_err("playlist:setGroup", json!({"id": second_id, "groupId": "grp_missing"}));
    assert!(err.contains("Group"));
    call_err("group:create", json!({"name": "   "}));
}

#[test]
fn playlist_can_hold_more_than_200_tracks() {
    let _guard = TEST_LOCK.lock().unwrap();
    reset();
    let pl = create_pl("Large Playlist");
    let ids = add_sample_items(&pl, 250);
    assert_eq!(ids.len(), 250);
    let snap = call("snapshot", json!({}));
    let items = snap["state"]["playlists"][0]["items"].as_array().unwrap();
    assert_eq!(items.len(), 250);
}
