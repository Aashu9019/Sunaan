//! Songs straight from YouTube to this computer, with no account and no Sunaan server.
//! The page plays http://127.0.0.1:<port>/<secret>/<video id>; this file finds the song and passes it on.
//! The Android app does the same in app/modules/youtube.

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Condvar, Mutex, OnceLock},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const PIECE: u64 = 1024 * 1024; // YouTube slows down long reads, so ask for a bit at a time
const AGENT: &str = "com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; US)";

#[derive(Clone)]
struct Song {
    url: String,
    kind: String,
    itag: i64,
    fresh_until: u64,
}

/// One lookup that several readers can wait for.
#[derive(Default)]
struct Slot {
    done: Mutex<Option<Result<Song, String>>>,
    ready: Condvar,
}

#[derive(Default)]
struct State {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    visitor: Mutex<Option<String>>,
}

fn state() -> &'static State {
    static S: OnceLock<State> = OnceLock::new();
    S.get_or_init(State::default)
}

pub fn agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| {
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_recv_response(Some(Duration::from_secs(20)))
            .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
            .build()
            .into()
    })
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn random(n: usize) -> String {
    use std::hash::{BuildHasher, Hasher};
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    (0..n)
        .map(|_| ABC[(std::collections::hash_map::RandomState::new().build_hasher().finish() % 64) as usize] as char)
        .collect()
}

fn context(visitor: Option<&str>) -> Value {
    let mut client = json!({
        "clientName": "VISIONOS", "clientVersion": "1.04", "clientScreen": "WATCH", "platform": "MOBILE",
        "deviceMake": "Apple", "deviceModel": "RealityDevice17,1", "osName": "visionOS", "osVersion": "26.6.0.23O770",
        "hl": "en", "gl": "US", "utcOffsetMinutes": 0
    });
    if let Some(v) = visitor {
        client["visitorData"] = json!(v);
    }
    json!({ "client": client, "request": { "internalExperimentFlags": [], "useSsl": true }, "user": { "lockedSafetyMode": false } })
}

fn ask(url: &str, body: &Value) -> Result<Value, String> {
    let mut r = agent()
        .post(url)
        .header("content-type", "application/json")
        .header("user-agent", AGENT)
        .header("x-goog-api-format-version", "2")
        .send(body.to_string())
        .map_err(|_| "No answer from YouTube".to_string())?;
    let status = r.status().as_u16();
    if status != 200 {
        return Err(format!("YouTube answered {status}"));
    }
    let text = r.body_mut().read_to_string().map_err(|_| "No answer from YouTube".to_string())?;
    serde_json::from_str(&text).map_err(|_| "YouTube sent something unexpected".into())
}

fn visitor() -> Result<String, String> {
    let mut v = state().visitor.lock().unwrap();
    if v.is_none() {
        let r = ask("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false", &json!({ "context": context(None) }))?;
        *v = r["responseContext"]["visitorData"].as_str().map(String::from);
    }
    v.clone().ok_or_else(|| "YouTube sent something unexpected".into())
}

fn find(id: &str) -> Result<Song, String> {
    let visitor = visitor()?;
    let cpn = random(16);
    let r = ask(
        &format!("https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false&t={}&id={id}", random(12)),
        &json!({ "context": context(Some(&visitor)), "videoId": id, "cpn": cpn, "contentCheckOk": true, "racyCheckOk": true }),
    )?;
    let status = &r["playabilityStatus"];
    if status["status"] != "OK" {
        *state().visitor.lock().unwrap() = None; // it may be this visitor that YouTube dislikes
        return Err(status["reason"].as_str().unwrap_or("YouTube won't play this song").into());
    }
    let empty = vec![];
    let best = r["streamingData"]["adaptiveFormats"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .filter(|f| f["url"].is_string() && f["mimeType"].as_str().is_some_and(|m| m.starts_with("audio/")))
        // dubbed songs carry several languages: only the original one
        .filter(|f| f["audioTrack"].is_null() || f["audioTrack"]["audioIsDefault"] == true)
        .max_by_key(|f| {
            let mp4 = f["mimeType"].as_str().is_some_and(|m| m.starts_with("audio/mp4"));
            (mp4, f["bitrate"].as_u64().unwrap_or(0))
        })
        .ok_or("YouTube gave no audio for this song")?;
    let url = best["url"].as_str().unwrap_or_default();
    let expires = url
        .split(['?', '&'])
        .find_map(|p| p.strip_prefix("expire="))
        .and_then(|e| e.parse::<u64>().ok())
        .unwrap_or(now() + 3600);
    Ok(Song {
        url: format!("{url}&cpn={cpn}"),
        kind: best["mimeType"].as_str().unwrap_or("audio/mp4").split(';').next().unwrap_or("audio/mp4").into(),
        itag: best["itag"].as_i64().unwrap_or(0),
        fresh_until: expires.saturating_sub(300),
    })
}

fn forget(id: &str) {
    state().slots.lock().unwrap().remove(id);
}

/// Several readers may want the same song at once: only the first one asks YouTube.
fn song(id: &str) -> Result<Song, String> {
    let (slot, mine) = {
        let mut slots = state().slots.lock().unwrap();
        let stale = slots
            .get(id)
            .is_some_and(|s| matches!(&*s.done.lock().unwrap(), Some(Ok(song)) if song.fresh_until < now()));
        if stale {
            slots.remove(id);
        }
        match slots.get(id) {
            Some(s) => (s.clone(), false),
            None => {
                if slots.len() > 200 {
                    slots.clear();
                }
                let s = Arc::new(Slot::default());
                slots.insert(id.into(), s.clone());
                (s, true)
            }
        }
    };
    if mine {
        let r = find(id);
        if r.is_err() {
            forget(id);
        }
        *slot.done.lock().unwrap() = Some(r.clone());
        slot.ready.notify_all();
        return r;
    }
    let done = slot.ready.wait_while(slot.done.lock().unwrap(), |d| d.is_none()).unwrap();
    done.clone().unwrap()
}

type Body = ureq::http::Response<ureq::Body>;

/// One piece from YouTube. A refused link happens now and then, and after changing networks: get a new one.
fn piece(id: &str, itag: Option<i64>, from: u64, to: u64) -> Result<(Song, Body), String> {
    let mut last = String::new();
    for attempt in 0..3 {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(600 * attempt));
        }
        let s = match song(id) {
            Ok(s) => s,
            Err(e) if attempt == 2 || !(e.starts_with("No answer") || e.starts_with("YouTube answered")) => return Err(e),
            Err(e) => {
                last = e;
                continue;
            }
        };
        if itag.is_some_and(|i| i != s.itag) {
            return Err("The song changed format".into());
        }
        match agent().get(&s.url).header("user-agent", AGENT).header("range", format!("bytes={from}-{to}")).call() {
            Ok(r) if matches!(r.status().as_u16(), 206 | 416) => return Ok((s, r)),
            Ok(r) => {
                last = format!("YouTube answered {}", r.status().as_u16());
                forget(id);
                *state().visitor.lock().unwrap() = None;
            }
            Err(_) => last = "No answer from YouTube".into(),
        }
    }
    Err(last)
}

fn respond(out: &mut TcpStream, status: &str, headers: &str, body: &[u8]) -> std::io::Result<()> {
    // The page draws the sound, which browsers only allow when the audio says it may be read.
    // Nothing else on this computer knows the secret in the address.
    write!(
        out,
        "HTTP/1.1 {status}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: range\r\nAccess-Control-Expose-Headers: content-length, content-range\r\nCache-Control: no-store\r\n{headers}Connection: close\r\n\r\n"
    )?;
    out.write_all(body)
}

fn serve(mut out: TcpStream, secret: &str) -> std::io::Result<()> {
    out.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut input = BufReader::new(out.try_clone()?.take(16 * 1024));
    let mut line = String::new();
    input.read_line(&mut line)?;
    let mut parts = line.split(' ');
    let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
    let mut range = None;
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("range") {
                range = v.trim().strip_prefix("bytes=").map(String::from);
            }
        }
    }
    if method == "OPTIONS" {
        return respond(&mut out, "204 No Content", "", b"");
    }
    let id = path.split('?').next().unwrap_or("").strip_prefix(&format!("/{secret}/")).unwrap_or("").to_string();
    if id.len() != 11 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return respond(&mut out, "404 Not Found", "Content-Length: 0\r\n", b"");
    }
    let (from, end) = match range.as_deref().and_then(|r| r.split_once('-')) {
        Some((a, b)) => (a.parse().unwrap_or(0), b.parse::<u64>().ok()),
        None => (0, None),
    };

    // The first piece also tells how long the whole song is.
    let (song, mut r) = match piece(&id, None, from, end.unwrap_or(u64::MAX).min(from + PIECE - 1)) {
        Ok(x) => x,
        Err(why) => return respond(&mut out, "502 Bad Gateway", &format!("Content-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n", why.len()), why.as_bytes()),
    };
    let size = r.headers().get("content-range").and_then(|h| h.to_str().ok()).and_then(|h| h.rsplit('/').next()?.parse::<u64>().ok());
    let Some(size) = size.filter(|_| r.status() == 206) else {
        return respond(&mut out, "416 Range Not Satisfiable", &format!("Content-Range: bytes */{}\r\nContent-Length: 0\r\n", size.unwrap_or(0)), b"");
    };
    let last = end.unwrap_or(u64::MAX).min(size - 1);
    let common = format!("Content-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\n", song.kind, last - from + 1);
    match range {
        None => respond(&mut out, "200 OK", &common, b"")?,
        Some(_) => respond(&mut out, "206 Partial Content", &format!("{common}Content-Range: bytes {from}-{last}/{size}\r\n"), b"")?,
    }
    if method == "HEAD" {
        return Ok(());
    }

    let mut buf = vec![0u8; 32 * 1024];
    let mut at = from;
    let mut failures = 0;
    while at <= last {
        let before = at;
        let mut broken = false;
        let mut body = r.body_mut().as_reader();
        while at <= last {
            match body.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    out.write_all(&buf[..n])?; // fails when the player closed it, which ends this
                    at += n as u64;
                }
                Err(_) => {
                    broken = true; // the signal dropped: pick up from the same byte
                    break;
                }
            }
        }
        failures = if at > before { 0 } else { failures + 1 };
        if failures > 3 {
            break;
        }
        if at <= last {
            if broken {
                thread::sleep(Duration::from_millis(500));
            }
            r = match piece(&id, Some(song.itag), at, last.min(at + PIECE - 1)) {
                Ok((_, r)) => r,
                Err(_) => break,
            };
        }
    }
    Ok(())
}

/// Starts the player's address and returns it.
pub fn start() -> std::io::Result<String> {
    let server = TcpListener::bind(("127.0.0.1", 0))?;
    let secret = random(32);
    let base = format!("http://127.0.0.1:{}/{secret}/", server.local_addr()?.port());
    thread::spawn(move || {
        for s in server.incoming().flatten() {
            let secret = secret.clone();
            thread::spawn(move || {
                let _ = serve(s, &secret);
            });
        }
    });
    Ok(base)
}

pub fn prepare(ids: Vec<String>) {
    thread::spawn(move || {
        for id in ids.iter().take(3) {
            let _ = song(id);
        }
    });
}

