mod apps;
mod browser;
mod compose;
mod discord;
mod fg;
mod input;
mod plugins;
mod t3;
mod update;
mod win;

use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    thread,
    time::{Duration, SystemTime},
};

use serde_json::Value;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const DEFAULT_CONFIG: &str = include_str!("../default-config.json");
const LEAGUE_URL: &str = "https://127.0.0.1:2999/liveclientdata/allgamedata";

struct State {
    config_path: PathBuf,
    icons_dir: PathBuf,
    held: Mutex<Vec<u16>>,
    pending_selection: Mutex<Option<(usize, usize)>>,
    http: reqwest::Client,
    discord: discord::Discord,
}

/// Append a timestamped line to deck.log next to config.json (kept small).
fn write_log(dir: &std::path::Path, msg: &str) {
    use std::io::Write;
    let path = dir.join("deck.log");
    if fs::metadata(&path).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
        let _ = fs::rename(&path, dir.join("deck.log.old"));
    }
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let line = format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}  {msg}\n",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
    );
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(line.as_bytes());
    }
}

// ---- Discord (see discord.rs)
#[tauri::command]
fn discord_configure(client_id: Option<String>, client_secret: Option<String>, state: tauri::State<State>) {
    let creds = match (client_id.map(|s| s.trim().to_owned()), client_secret.map(|s| s.trim().to_owned())) {
        (Some(i), Some(s)) if !i.is_empty() && !s.is_empty() => Some((i, s)),
        _ => None,
    };
    state.discord.send(discord::Msg::Configure(creds));
}

#[tauri::command]
fn discord_status(state: tauri::State<State>) -> Value {
    state.discord.status()
}

#[tauri::command]
fn discord_login(state: tauri::State<State>) {
    state.discord.send(discord::Msg::Login);
}

#[tauri::command]
async fn discord_rpc(cmd: String, args: Option<Value>, evt: Option<String>, state: tauri::State<'_, State>) -> Result<Value, String> {
    let (reply, rx) = std::sync::mpsc::channel();
    state.discord.send(discord::Msg::Rpc { cmd, args: args.unwrap_or(Value::Object(Default::default())), evt, reply });
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "Discord didn't answer".to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

fn deck_hwnd(app: &AppHandle) -> Result<HWND, String> {
    let w = app.get_webview_window("main").ok_or("no deck window")?;
    Ok(HWND(w.hwnd().map_err(|e| e.to_string())?.0))
}

/// The Discord message box: let the deck take keyboard focus while you type
/// (true), or hand focus back to the game (false). See compose.rs.
#[tauri::command]
fn deck_focus(on: bool, app: AppHandle) -> Result<bool, String> {
    let deck = deck_hwnd(&app)?;
    if on {
        Ok(compose::take_focus(deck))
    } else {
        compose::give_back(deck);
        Ok(true)
    }
}

/// Post a message as you: open the channel in Discord, then type it there.
#[tauri::command]
async fn discord_send(channel_id: String, text: String, app: AppHandle, state: tauri::State<'_, State>) -> Result<(), String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Ok(());
    }
    let deck = deck_hwnd(&app)?.0 as isize;
    let (reply, rx) = std::sync::mpsc::channel();
    state.discord.send(discord::Msg::Rpc {
        cmd: "SELECT_TEXT_CHANNEL".into(),
        args: serde_json::json!({ "channel_id": channel_id }),
        evt: None,
        reply,
    });
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "Discord didn't answer".to_string())?
            .map_err(|e| format!("Discord couldn't open that channel: {e}"))?;
        compose::type_into_discord(HWND(deck as *mut _), &text)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- updates (see update.rs)
/// Let go of any keys the deck is holding, before 2ndScreen exits.
fn release_held(app: &AppHandle) {
    let held = std::mem::take(&mut *app.state::<State>().held.lock().unwrap());
    let _ = input::keys_up(&held);
}

#[tauri::command]
fn app_info(app: AppHandle) -> Value {
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "updates": update::configured(&app),
        "installed": update::installed(),
        "pending": update::pending(&app),
    })
}

#[tauri::command]
async fn update_check(app: AppHandle) -> Result<Option<Value>, String> {
    let a = app.clone();
    update::check(&app, move || release_held(&a)).await
}

#[tauri::command]
async fn update_install(app: AppHandle) -> Result<(), String> {
    if let Some(dir) = app.state::<State>().config_path.parent() {
        write_log(dir, &format!("installing update {}", update::pending(&app).map(|p| p["version"].to_string()).unwrap_or_default()));
    }
    update::install(&app).await
}

#[tauri::command]
fn deck_log(msg: String, state: tauri::State<State>) {
    if let Some(dir) = state.config_path.parent() {
        write_log(dir, &msg.chars().take(500).collect::<String>());
    }
}

fn read_config(path: &PathBuf) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("config.json has an error: {e}"))
}

// ---------- config ----------

#[tauri::command]
fn get_config(state: tauri::State<State>) -> Result<Value, String> {
    read_config(&state.config_path)
}

#[tauri::command]
fn save_config(config: Value, state: tauri::State<State>) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    let tmp = state.config_path.with_extension("json.tmp");
    fs::write(&tmp, text + "\n").map_err(|e| e.to_string())?;
    fs::rename(&tmp, &state.config_path).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_config(state: tauri::State<State>) -> Result<(), String> {
    shell_open("notepad.exe", Some(&format!("\"{}\"", state.config_path.display())), None)
}

// ---------- actions ----------

#[tauri::command]
async fn send_keys(keys: Vec<String>, hold: Option<u64>, delay: Option<u64>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        input::run_sequence(&keys, hold.unwrap_or(40), delay.unwrap_or(60))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn type_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || input::type_text(&text))
        .await
        .map_err(|e| e.to_string())?
}

/// Press (and keep holding) a combo, for push-to-talk style buttons.
#[tauri::command]
fn key_down(keys: String, state: tauri::State<State>) -> Result<(), String> {
    let vks = input::parse_combo(&keys)?;
    let mut held = state.held.lock().unwrap();
    input::keys_down(&vks)?;
    held.extend(vks);
    Ok(())
}

/// Release keys pressed with key_down (all of them if `keys` is empty).
#[tauri::command]
fn key_up(keys: Option<String>, state: tauri::State<State>) -> Result<(), String> {
    let mut held = state.held.lock().unwrap();
    let vks = match keys.filter(|k| !k.is_empty()) {
        Some(k) => input::parse_combo(&k)?,
        None => held.clone(),
    };
    held.retain(|v| !vks.contains(v));
    input::keys_up(&vks)
}

fn shell_open(target: &str, args: Option<&str>, cwd: Option<&str>) -> Result<(), String> {
    let target = HSTRING::from(target);
    let args = args.map(HSTRING::from);
    let cwd = cwd.map(HSTRING::from);
    let r = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &target,
            args.as_ref().map_or(PCWSTR::null(), |a| PCWSTR(a.as_ptr())),
            cwd.as_ref().map_or(PCWSTR::null(), |c| PCWSTR(c.as_ptr())),
            SW_SHOWNORMAL,
        )
    };
    if (r.0 as isize) <= 32 {
        return Err(format!("Windows couldn't open '{target}' (code {})", r.0 as isize));
    }
    Ok(())
}

/// Open an app/file/URL. With `focus`, an app that's already running is
/// brought to the front instead of being started again.
#[tauri::command]
fn launch(target: String, args: Option<String>, cwd: Option<String>, focus: Option<bool>) -> Result<String, String> {
    let target = expand_env(target.trim()).trim_matches('"').to_string();
    if focus.unwrap_or(false) {
        if let Some(hwnd) = apps::target_exe(&target, args.as_deref()).and_then(|exe| apps::find_window(&exe)) {
            if apps::activate(hwnd) {
                return Ok("focused".into());
            }
        }
    }
    shell_open(&target, args.as_deref(), cwd.as_deref().map(expand_env).as_deref())?;
    Ok("launched".into())
}

/// OBS WebSocket connection details: the deck config's "obs" block wins,
/// otherwise we read OBS's own websocket settings so no password needs
/// copying around.
#[tauri::command]
fn obs_settings(state: tauri::State<State>) -> Value {
    let cfg = read_config(&state.config_path).unwrap_or(Value::Null);
    let deck = cfg.get("obs").cloned().unwrap_or(Value::Null);
    let obs_file = std::env::var("APPDATA")
        .map(|a| PathBuf::from(a).join("obs-studio/plugin_config/obs-websocket/config.json"))
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .unwrap_or(Value::Null);
    let port = deck.get("port").and_then(Value::as_u64)
        .or_else(|| obs_file.get("server_port").and_then(Value::as_u64))
        .unwrap_or(4455);
    let password = deck.get("password").and_then(Value::as_str).filter(|p| !p.is_empty()).map(str::to_owned).or_else(|| {
        if obs_file.get("auth_required").and_then(Value::as_bool).unwrap_or(false) {
            obs_file.get("server_password").and_then(Value::as_str).map(str::to_owned)
        } else {
            None
        }
    });
    serde_json::json!({
        "enabled": deck.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        "port": port,
        "password": password,
        "serverEnabledInObs": obs_file.get("server_enabled").and_then(Value::as_bool),
    })
}

// ---------- foreground app / widgets ----------

#[tauri::command]
fn current_foreground() -> Option<fg::AppWindow> {
    let me = std::process::id();
    fg::foreground().filter(|w| w.pid != me)
}

#[tauri::command]
fn pid_alive(pid: u32) -> bool {
    fg::pid_alive(pid)
}

#[tauri::command]
fn list_windows() -> Vec<fg::AppWindow> {
    let me = std::process::id();
    fg::list_windows().into_iter().filter(|w| w.pid != me).collect()
}

/// League of Legends Live Client Data (only answers while you're in a match).
/// Set SECONDSCREEN_LEAGUE_MOCK to a JSON file to test without a match.
#[tauri::command]
async fn league_data(state: tauri::State<'_, State>) -> Result<Value, String> {
    if let Ok(mock) = std::env::var("SECONDSCREEN_LEAGUE_MOCK") {
        let text = fs::read_to_string(&mock).map_err(|e| e.to_string())?;
        return serde_json::from_str(&text).map_err(|e| e.to_string());
    }
    let resp = state.http.get(LEAGUE_URL).send().await.map_err(|_| "not-in-game".to_string())?;
    if !resp.status().is_success() {
        return Err("not-in-game".into()); // 404 while the match is still loading
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

// ---- Browser widget (see browser.rs). Rects are the page area in the deck's CSS px.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn browser_show(url: Option<String>, x: f64, y: f64, w: f64, h: f64, r: Option<f64>, zoom: Option<f64>, app: AppHandle) -> Result<(), String> {
    let url = url.as_deref().map(browser::parse).transpose()?;
    let existed = app.get_webview_window("browser").is_some();
    let page = browser::ensure(&app, url.clone().unwrap_or_else(|| "about:blank".parse().unwrap()))?;
    if existed {
        if let Some(u) = url {
            page.navigate(u).map_err(|e| e.to_string())?;
        }
    }
    browser::zoom(&app, zoom.unwrap_or(100.0));
    browser::place(&app, x, y, w, h, r.unwrap_or(0.0))
}

#[tauri::command]
async fn browser_place(x: f64, y: f64, w: f64, h: f64, r: Option<f64>, app: AppHandle) -> Result<(), String> {
    browser::place(&app, x, y, w, h, r.unwrap_or(0.0))
}

#[tauri::command]
async fn browser_hide(app: AppHandle) {
    browser::hide(&app);
}

#[tauri::command]
async fn browser_go(url: String, app: AppHandle) -> Result<(), String> {
    let u = browser::parse(&url)?;
    let page = app.get_webview_window("browser").ok_or("the browser isn't open")?;
    page.navigate(u).map_err(|e| e.to_string())
}

#[tauri::command]
async fn browser_act(action: String, app: AppHandle) -> Result<(), String> {
    browser::act(&app, &action)
}

#[tauri::command]
async fn browser_keyboard(on: bool, app: AppHandle) -> bool {
    browser::keyboard(&app, on)
}

#[tauri::command]
async fn browser_zoom(percent: f64, app: AppHandle) {
    browser::zoom(&app, percent);
}

#[tauri::command]
async fn browser_signin(url: String, app: AppHandle) -> Result<(), String> {
    browser::sign_in(&app, browser::parse(&url)?)
}

#[tauri::command]
async fn browser_clear(app: AppHandle) -> Result<(), String> {
    browser::clear(&app)
}

/// The page that's open (if any), for a widget that's just been shown.
#[tauri::command]
async fn browser_state(app: AppHandle) -> Value {
    match app.get_webview_window("browser") {
        Some(p) => serde_json::json!({ "url": p.url().ok().map(|u| u.to_string()), "title": browser::TITLE.lock().unwrap().clone() }),
        None => Value::Null,
    }
}

// ---- Panel plugins (see plugins.rs and PLUGINS.md): another app's window as a widget page.
fn config_dir(state: &State) -> PathBuf {
    state.config_path.parent().map(PathBuf::from).unwrap_or_default()
}

/// The installed plugins (good manifests), plus the reasons any were refused.
#[tauri::command]
fn plugins_list(state: tauri::State<State>) -> Value {
    let (ok, bad) = plugins::scan(&config_dir(&state));
    serde_json::json!({
        "api": plugins::API,
        "plugins": ok.iter().map(plugins::Manifest::to_json).collect::<Vec<_>>(),
        "problems": bad.iter().map(|(id, e)| serde_json::json!({ "id": id, "error": e })).collect::<Vec<_>>(),
    })
}

/// Put the plugin's panel over the page area (the deck's CSS px). Returns
/// "shown", "not-running" (start the app) or "not-installed".
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn plugin_place(id: String, x: f64, y: f64, w: f64, h: f64, r: Option<f64>, app: AppHandle, state: tauri::State<'_, State>) -> Result<String, String> {
    let m = match plugins::find(&config_dir(&state), &id) {
        Ok(m) => m,
        Err(e) if e == "not-installed" => return Ok(e),
        Err(e) => return Err(e),
    };
    let deck = app.get_webview_window("main").ok_or("no deck window")?;
    let origin = deck.inner_position().map_err(|e| e.to_string())?;
    let scale = deck.scale_factor().map_err(|e| e.to_string())?;
    let rect = (
        origin.x + (x * scale).round() as i32,
        origin.y + (y * scale).round() as i32,
        (w * scale).round().max(1.0) as i32,
        (h * scale).round().max(1.0) as i32,
        (r.unwrap_or(0.0) * scale).round().max(0.0) as i32,
    );
    plugins::place(&m, deck_hwnd(&app)?, rect).map(str::to_owned)
}

#[tauri::command]
fn plugin_hide(id: String) {
    plugins::hide(&id);
}

#[tauri::command]
fn plugin_launch(id: String, state: tauri::State<State>) -> Result<(), String> {
    plugins::launch(&plugins::find(&config_dir(&state), &id)?)
}

/// T3 Code: what each thread is doing, what needs you, and plan limits (see t3.rs).
#[tauri::command]
async fn t3_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(t3::status).await.map_err(|e| e.to_string())?
}

fn watch_foreground(app: AppHandle) {
    thread::spawn(move || {
        let me = std::process::id();
        let mut last: Option<(String, u32)> = None;
        loop {
            thread::sleep(Duration::from_millis(400));
            let Some(w) = fg::foreground() else { continue };
            if w.pid == me {
                continue; // settings window: keep the current profile
            }
            let key = (w.exe.clone(), w.pid);
            if last.as_ref() != Some(&key) {
                last = Some(key);
                let _ = app.emit("foreground", w);
            }
        }
    });
}

// ---------- windows ----------

#[tauri::command]
fn list_displays(app: AppHandle) -> Result<Vec<Value>, String> {
    let w = app.get_webview_window("main").ok_or("no main window")?;
    let primary = w.primary_monitor().map_err(|e| e.to_string())?.map(|m| *m.position());
    Ok(w.available_monitors()
        .map_err(|e| e.to_string())?
        .iter()
        .map(|m| serde_json::json!({
            "name": m.name(),
            "width": m.size().width,
            "height": m.size().height,
            "primary": Some(*m.position()) == primary,
        }))
        .collect())
}

/// Open Settings, optionally jumping to a button (page index, slot index).
#[tauri::command]
async fn open_settings(app: AppHandle, page: Option<usize>, slot: Option<usize>) -> Result<(), String> {
    open_settings_window(&app, page.zip(slot)).map_err(|e| e.to_string())
}

/// The button a freshly opened Settings window should select first.
#[tauri::command]
fn take_settings_selection(state: tauri::State<State>) -> Option<(usize, usize)> {
    state.pending_selection.lock().unwrap().take()
}

fn open_settings_window(app: &AppHandle, select: Option<(usize, usize)>) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        w.show()?;
        let _ = w.set_focus();
        if let Some((page, slot)) = select {
            let _ = app.emit_to("settings", "settings-select", serde_json::json!({ "page": page, "slot": slot }));
        }
        return Ok(());
    }
    *app.state::<State>().pending_selection.lock().unwrap() = select;
    let w = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("2ndScreen Settings")
        .inner_size(1440.0, 920.0)
        .min_inner_size(1100.0, 720.0)
        .visible(false)
        .build()?;
    if let Some(m) = w.primary_monitor()? {
        let size = w.outer_size()?;
        let (mp, ms) = (m.position(), m.size());
        w.set_position(PhysicalPosition::new(
            mp.x + (ms.width as i32 - size.width as i32).max(0) / 2,
            mp.y + (ms.height as i32 - size.height as i32).max(0) / 2,
        ))?;
    }
    w.show()?;
    let _ = w.set_focus();
    Ok(())
}

// ---------- custom icons ----------

const ICON_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"];

fn icon_mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

/// Only names we generated: [A-Za-z0-9_-] plus one dot and a known extension.
fn icon_name_ok(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    !stem.is_empty()
        && stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && ICON_EXTS.contains(&ext)
}

/// Copy an image into 2ndScreen's icons folder; returns the stored name.
#[tauri::command]
fn import_icon(path: String, state: tauri::State<State>) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !ICON_EXTS.contains(&ext.as_str()) {
        return Err(format!("{} isn't a supported image (use PNG, JPG, GIF, WebP, SVG, BMP or ICO).",
            src.file_name().and_then(|n| n.to_str()).unwrap_or(&path)));
    }
    let bytes = fs::read(&src).map_err(|e| format!("Couldn't read the image: {e}"))?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("That image is over 8 MB. Use a smaller one.".into());
    }
    // FNV-1a, so re-importing the same picture reuses one file.
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3));
    let stem: String = src.file_stem().and_then(|s| s.to_str()).unwrap_or("icon")
        .chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(40).collect();
    let stem = if stem.trim_matches('-').is_empty() { "icon".to_string() } else { stem };
    let ext = if ext == "jpeg" { "jpg".to_string() } else { ext };
    let name = format!("{stem}-{:08x}.{ext}", hash as u32);
    let dest = state.icons_dir.join(&name);
    if !dest.exists() {
        fs::write(&dest, &bytes).map_err(|e| format!("Couldn't save the image: {e}"))?;
    }
    Ok(name)
}

#[tauri::command]
fn place_window(app: AppHandle) -> Result<String, String> {
    place(&app).map_err(|e| e.to_string())
}

// ---------- helpers ----------

fn expand_env(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                match std::env::var(name) {
                    Ok(v) if !name.is_empty() => out.push_str(&v),
                    _ => { out.push('%'); out.push_str(name); out.push('%'); }
                }
                rest = &after[end + 1..];
            }
            None => { out.push('%'); rest = after; }
        }
    }
    out.push_str(rest);
    out
}

/// Put the deck on the configured display (default: first non-primary one).
fn place(app: &AppHandle) -> tauri::Result<String> {
    let window: WebviewWindow = app.get_webview_window("main").expect("main window");
    let state = app.state::<State>();
    let wanted = read_config(&state.config_path)
        .ok()
        .and_then(|c| c.get("display").and_then(Value::as_str).map(str::to_owned))
        .filter(|d| !d.is_empty() && d != "auto");

    let primary = window.primary_monitor()?.map(|m| *m.position());
    let monitors = window.available_monitors()?;
    let by_name = wanted.as_ref().and_then(|w| {
        monitors.iter().find(|m| m.name().map(|n| n.eq_ignore_ascii_case(w)).unwrap_or(false))
    });
    let target = by_name
        .or_else(|| monitors.iter().find(|m| Some(*m.position()) != primary))
        .or(monitors.first())
        .expect("at least one monitor");
    let (p, s) = (target.position(), target.size());
    let hwnd = HWND(window.hwnd()?.0);
    win::place_and_show(
        hwnd,
        RECT { left: p.x, top: p.y, right: p.x + s.width as i32, bottom: p.y + s.height as i32 },
    )
    .map_err(|e| tauri::Error::Anyhow(e.into()))?;
    Ok(format!("{} {}x{}", target.name().cloned().unwrap_or_default(), s.width, s.height))
}

/// The app used to be called TouchDeck, with its data in
/// %APPDATA%\com.local.touchdeck. On the first start as 2ndScreen, copy the
/// config, custom icons and Discord sign-in across (the old folder is left
/// alone).
fn move_old_data(dir: &std::path::Path) -> Option<String> {
    let old = dir.parent()?.join("com.local.touchdeck");
    if dir.join("config.json").exists() || !old.join("config.json").exists() {
        return None;
    }
    let copy = |from: &std::path::Path, to: &std::path::Path| fs::copy(from, to).map(|_| ());
    let mut failed = Vec::new();
    for name in ["config.json", "discord-token.json"] {
        if old.join(name).exists() && copy(&old.join(name), &dir.join(name)).is_err() {
            failed.push(name.to_string());
        }
    }
    if let Ok(icons) = fs::read_dir(old.join("icons")) {
        let _ = fs::create_dir_all(dir.join("icons"));
        for e in icons.flatten() {
            if copy(&e.path(), &dir.join("icons").join(e.file_name())).is_err() {
                failed.push(e.file_name().to_string_lossy().into_owned());
            }
        }
    }
    Some(if failed.is_empty() {
        format!("copied settings from {}", old.display())
    } else {
        format!("copied settings from {} (couldn't copy: {})", old.display(), failed.join(", "))
    })
}

fn watch_config(app: AppHandle, path: PathBuf) {
    thread::spawn(move || {
        let mtime = |p: &PathBuf| fs::metadata(p).and_then(|m| m.modified()).ok();
        let mut last: Option<SystemTime> = mtime(&path);
        let mut last_display = read_config(&path).ok().and_then(|c| c.get("display").cloned());
        let dir = path.parent().map(PathBuf::from).unwrap_or_default();
        let mut last_plugins = plugins::signature(&dir);
        loop {
            thread::sleep(Duration::from_millis(500));
            // An app installed, updated or removed its plugin: reload like a config edit.
            let sig = plugins::signature(&dir);
            if sig != last_plugins {
                last_plugins = sig;
                let _ = app.emit("config-changed", ());
            }
            let now = mtime(&path);
            if now != last {
                last = now;
                let cfg = read_config(&path).ok();
                if let Some(c) = &cfg {
                    let _ = update::apply_autostart(c);
                }
                let display = cfg.as_ref().and_then(|c| c.get("display").cloned());
                if display != last_display {
                    last_display = display;
                    let h = app.clone();
                    let _ = app.run_on_main_thread(move || { let _ = place(&h); });
                }
                let _ = app.emit("config-changed", ());
            }
        }
    });
}

/// Re-place the deck when the monitor layout changes (a display rotated to
/// portrait, a resolution change, the portable monitor plugged back in...).
fn watch_displays(app: AppHandle) {
    thread::spawn(move || {
        let mut last = win::monitor_signature();
        loop {
            thread::sleep(Duration::from_millis(1000));
            let now = win::monitor_signature();
            if now == last {
                continue;
            }
            // Windows reports a rotation in a few steps; let it settle first.
            thread::sleep(Duration::from_millis(1500));
            last = win::monitor_signature();
            let h = app.clone();
            let _ = app.run_on_main_thread(move || {
                let placed = place(&h);
                if let Some(dir) = h.state::<State>().config_path.parent() {
                    write_log(dir, &format!("displays changed; deck re-placed: {}", placed.unwrap_or_else(|e| e.to_string())));
                }
            });
        }
    });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let edit = MenuItem::with_id(app, "edit", "Edit config.json", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "Reload && re-place", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit 2ndScreen", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&settings, &edit, &reload, &sep, &quit])?;
    TrayIconBuilder::with_id("tray")
        .icon(app.default_window_icon().cloned().expect("icon"))
        .tooltip("2ndScreen")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "settings" => {
                let _ = open_settings_window(app, None);
            }
            "edit" => {
                let _ = open_config(app.state::<State>());
            }
            "reload" => {
                let _ = place(app);
                let _ = app.emit("config-changed", ());
            }
            "quit" => {
                let st = app.state::<State>();
                let held = st.held.lock().unwrap().clone();
                let _ = input::keys_up(&held);
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = place(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
        .invoke_handler(tauri::generate_handler![
            get_config, save_config, open_config, send_keys, type_text, key_down, key_up, launch,
            obs_settings, current_foreground, pid_alive, list_windows, league_data, list_displays,
            open_settings, take_settings_selection, place_window, import_icon, deck_log,
            discord_configure, discord_status, discord_login, discord_rpc, discord_send, deck_focus, app_info, update_check, update_install, t3_status,
            browser_show, browser_place, browser_hide, browser_go, browser_act, browser_keyboard, browser_state,
            browser_zoom, browser_signin, browser_clear, plugins_list, plugin_place, plugin_hide, plugin_launch
        ])
        // Custom button images, served to both windows as http://tdicon.localhost/<name>
        .register_uri_scheme_protocol("tdicon", |ctx, request| {
            let name = request.uri().path().trim_start_matches('/').to_string();
            let found = icon_name_ok(&name)
                .then(|| ctx.app_handle().state::<State>().icons_dir.join(&name))
                .and_then(|p| fs::read(p).ok());
            match found {
                Some(bytes) => tauri::http::Response::builder()
                    .header("Content-Type", icon_mime(&name))
                    .header("Cache-Control", "max-age=31536000, immutable")
                    .body(bytes)
                    .unwrap(),
                None => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap(),
            }
        })
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            fs::create_dir_all(&dir)?;
            let moved = move_old_data(&dir);
            let config_path = dir.join("config.json");
            if !config_path.exists() {
                fs::write(&config_path, DEFAULT_CONFIG)?;
            }
            let http = reqwest::Client::builder()
                // The League client serves its local API with a self-signed cert.
                .danger_accept_invalid_certs(true)
                .timeout(Duration::from_millis(1500))
                .build()?;
            if let Err(e) = plugins::init(&dir) {
                write_log(&dir, &format!("plugins folder: {e}"));
            }
            let icons_dir = dir.join("icons");
            fs::create_dir_all(&icons_dir)?;
            app.manage(State {
                config_path: config_path.clone(),
                icons_dir,
                held: Mutex::new(Vec::new()),
                pending_selection: Mutex::new(None),
                http,
                discord: discord::Discord::start(app.handle().clone(), dir.clone()),
            });

            let window = app.get_webview_window("main").expect("main window");
            win::make_non_activating(HWND(window.hwnd()?.0))
                .map_err(|e| tauri::Error::Anyhow(e.into()))?;
            let placed = place(app.handle())?;
            println!("[deck] on {placed}; config at {}", config_path.display());
            let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
            let theme = read_config(&config_path)
                .map(|c| c.get("theme").and_then(Value::as_str).unwrap_or("(none)").to_owned())
                .unwrap_or_else(|e| format!("(unreadable: {e})"));
            write_log(&dir, &format!(
                "start {} v{} from {exe}; display {placed}; config theme {theme}",
                env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION")
            ));

            if let Err(e) = read_config(&config_path).and_then(|c| update::apply_autostart(&c)) {
                write_log(&dir, &format!("start with Windows: {e}"));
            }
            if let Some(m) = moved {
                write_log(&dir, &m);
            }
            build_tray(app.handle())?;
            let (h, log_dir) = (app.handle().clone(), dir.clone());
            update::watch(app.handle().clone(), move || release_held(&h), move |m| write_log(&log_dir, m));
            watch_config(app.handle().clone(), config_path);
            watch_foreground(app.handle().clone());
            watch_displays(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_, e| {
            // Don't leave a plugin's panel floating where the deck was.
            if let tauri::RunEvent::Exit = e {
                plugins::hide_all();
            }
        });
}
