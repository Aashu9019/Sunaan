#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod songs;

use serde::Serialize;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};

struct Base(String);
struct Tray(Mutex<Option<MenuItem<tauri::Wry>>>);

/// The only places the page may ask for through us (browsers block it from asking these directly).
const HOSTS: [&str; 3] = [
    "https://music.youtube.com/youtubei/v1/",
    "https://lrclib.net/api/",
    "https://groove-0flt.onrender.com/api/",
];

#[derive(Serialize)]
struct Answer {
    status: u16,
    body: String,
}

#[tauri::command]
fn songs_url(base: State<Base>) -> String {
    base.0.clone()
}

#[tauri::command]
fn prepare(ids: Vec<String>) {
    songs::prepare(ids)
}

#[tauri::command]
async fn call(method: String, url: String, body: Option<String>) -> Result<Answer, String> {
    if !HOSTS.iter().any(|h| url.starts_with(h)) {
        return Err("Not allowed".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let request = ureq::http::Request::builder()
            .method(method.as_str())
            .uri(&url)
            .header("content-type", "application/json")
            .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Sunaan")
            .header("origin", "https://music.youtube.com")
            .body(body.unwrap_or_default())
            .map_err(|e| e.to_string())?;
        let mut r = songs::agent().run(request).map_err(|e| e.to_string())?;
        Ok(Answer { status: r.status().as_u16(), body: r.body_mut().read_to_string().map_err(|e| e.to_string())? })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Names the song on the tray icon, so hovering it says what is playing.
#[tauri::command]
fn now_playing(app: AppHandle, title: String, playing: bool, tray: State<Tray>) {
    if let Some(icon) = app.tray_by_id("main") {
        let _ = icon.set_tooltip(Some(if title.is_empty() { "Sunaan" } else { &title }));
    }
    if let Some(item) = &*tray.0.lock().unwrap() {
        let _ = item.set_text(if playing { "Pause" } else { "Play" });
    }
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit("visible", true);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::SIZE | tauri_plugin_window_state::StateFlags::POSITION | tauri_plugin_window_state::StateFlags::MAXIMIZED)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![songs_url, prepare, call, now_playing])
        .setup(|app| {
            app.manage(Base(songs::start()?));
            let play = MenuItem::with_id(app, "toggle", "Play", true, None::<&str>)?;
            let next = MenuItem::with_id(app, "next", "Next", true, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open Sunaan", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            app.manage(Tray(Mutex::new(Some(play.clone()))));
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip("Sunaan")
                .menu(&Menu::with_items(app, &[&play, &next, &open, &quit])?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show(app),
                    "quit" => app.exit(0),
                    other => drop(app.emit("tray", other)),
                })
                .on_tray_icon_event(|icon, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show(icon.app_handle());
                    }
                })
                .build(app)?;
            show(app.handle());
            Ok(())
        })
        // The X keeps the music going from the tray, like other players. Quit is in the tray menu.
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
                let _ = w.emit("visible", false); // the page stops drawing while nobody can see it
            }
        })
        .run(tauri::generate_context!())
        .expect("Sunaan could not start");
}
