//! Panel plugins: another app's window shown as a widget page.
//!
//! An app installs itself by writing a manifest to
//! `%APPDATA%\com.local.2ndscreen\plugins\<id>.json` (see PLUGINS.md). Each
//! manifest becomes a widget type `plugin:<id>` that can be added as a swipe
//! page. While that page is on screen the deck finds the app's panel window
//! (by its exact title, and only in a process running the manifest's exe),
//! places it over the page area and keeps it above the deck, exactly like the
//! browser widget's page window. When the page goes away it hides it again.
//!
//! There's no other channel between the two apps: no port, no messages, no
//! shared secrets. The app draws whatever it likes inside its own window; the
//! deck only decides where that window is and whether it shows. The deck also
//! makes the window non-activating, so touching it never takes focus from the
//! game (the app should do this itself too, see PLUGINS.md).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindow, GetWindowLongPtrW, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsWindow, IsWindowVisible, SetWindowLongPtrW, SetWindowPos,
    ShowWindow, GWL_EXSTYLE, GW_HWNDPREV, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SW_HIDE, SW_SHOWNOACTIVATE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TOPMOST,
};

/// The manifest format this build understands. Bump only for a change that
/// older apps' manifests can't satisfy.
pub const API: u64 = 1;

#[derive(Clone, Debug, PartialEq)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub description: String,
    pub window: String,
    pub exe: String,
    pub args: Vec<String>,
    pub accent: Option<String>,
}

impl Manifest {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "description": self.description,
            "accent": self.accent, "exe": self.exe,
        })
    }
}

fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn color_ok(c: &str) -> bool {
    let b = c.as_bytes();
    b.len() == 7 && b[0] == b'#' && b[1..].iter().all(u8::is_ascii_hexdigit)
}

/// Check a manifest. `stem` is its file name without `.json`, which must be the id.
pub fn parse(stem: &str, v: &Value) -> Result<Manifest, String> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).unwrap_or("");
    let api = v.get("api").and_then(Value::as_u64).ok_or("missing \"api\"")?;
    if api > API {
        return Err(format!("needs plugin API {api}; this 2ndScreen has {API} (update 2ndScreen)"));
    }
    let id = s("id");
    if !id_ok(id) || id != stem {
        return Err("\"id\" must be lowercase letters, digits and dashes, and match the file name".into());
    }
    let (name, window, exe) = (s("name"), s("window"), s("exe"));
    if name.is_empty() || name.chars().count() > 40 {
        return Err("\"name\" is required (at most 40 characters)".into());
    }
    if window.is_empty() {
        return Err("\"window\" (the panel window's title) is required".into());
    }
    if !Path::new(exe).is_absolute() || !exe.to_ascii_lowercase().ends_with(".exe") {
        return Err("\"exe\" must be the full path of the app's .exe".into());
    }
    let args = match v.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| x.as_str().map(str::to_owned).ok_or("\"args\" must be a list of strings"))
            .collect::<Result<_, _>>()?,
        _ => return Err("\"args\" must be a list of strings".into()),
    };
    let accent = Some(s("accent")).filter(|c| color_ok(c)).map(str::to_owned);
    Ok(Manifest {
        id: id.into(),
        name: name.into(),
        description: s("description").chars().take(400).collect(),
        window: window.into(),
        exe: exe.into(),
        args,
        accent,
    })
}

pub fn dir(config_dir: &Path) -> PathBuf {
    config_dir.join("plugins")
}

/// Create the plugins folder and say which API this build speaks, so an app
/// can tell whether this 2ndScreen supports plugins before installing.
pub fn init(config_dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir(config_dir))?;
    let marker = config_dir.join("plugin-api.json");
    let body = serde_json::to_string_pretty(&json!({ "api": API, "version": env!("CARGO_PKG_VERSION") })).unwrap();
    if fs::read_to_string(&marker).ok().as_deref() != Some(body.as_str()) {
        fs::write(marker, body)?;
    }
    Ok(())
}

/// Every manifest in the folder: good ones, and the reason for bad ones.
pub fn scan(config_dir: &Path) -> (Vec<Manifest>, Vec<(String, String)>) {
    let (mut ok, mut bad) = (Vec::new(), Vec::new());
    let Ok(rd) = fs::read_dir(dir(config_dir)) else { return (ok, bad) };
    let mut paths: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    paths.sort();
    for p in paths {
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_owned();
        let res = fs::read_to_string(&p)
            .map_err(|e| e.to_string())
            .and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| format!("not valid JSON: {e}")))
            .and_then(|v| parse(&stem, &v));
        match res {
            Ok(m) => ok.push(m),
            Err(e) => bad.push((stem, e)),
        }
    }
    (ok, bad)
}

pub fn find(config_dir: &Path, id: &str) -> Result<Manifest, String> {
    if !id_ok(id) {
        return Err("bad plugin id".into());
    }
    let p = dir(config_dir).join(format!("{id}.json"));
    let t = fs::read_to_string(&p).map_err(|_| "not-installed".to_string())?;
    let v: Value = serde_json::from_str(&t).map_err(|e| format!("not valid JSON: {e}"))?;
    parse(id, &v)
}

/// A signature of the folder (names and modified times), to notice installs.
pub fn signature(config_dir: &Path) -> String {
    let Ok(rd) = fs::read_dir(dir(config_dir)) else { return String::new() };
    let mut v: Vec<String> = rd
        .flatten()
        .map(|e| {
            let t = e.metadata().and_then(|m| m.modified()).ok();
            format!("{}:{:?}", e.file_name().to_string_lossy(), t)
        })
        .collect();
    v.sort();
    v.join("|")
}

// ------------------------------------------------------------------ windows

fn title_of(h: HWND) -> String {
    unsafe {
        let mut buf = vec![0u16; GetWindowTextLengthW(h) as usize + 1];
        let n = GetWindowTextW(h, &mut buf);
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }
}

fn pid_of(h: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

fn same_path(a: &str, b: &str) -> bool {
    a.replace('/', "\\").eq_ignore_ascii_case(&b.replace('/', "\\"))
}

/// The plugin's panel: a top-level window with exactly the manifest's title,
/// owned by a process running the manifest's exe.
fn find_window(m: &Manifest) -> Option<HWND> {
    struct Search<'a> {
        title: &'a str,
        found: Vec<HWND>,
    }
    unsafe extern "system" fn cb(h: HWND, data: LPARAM) -> BOOL {
        let s = unsafe { &mut *(data.0 as *mut Search) };
        if title_of(h) == s.title {
            s.found.push(h);
        }
        BOOL(1)
    }
    let mut s = Search { title: &m.window, found: Vec::new() };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut s as *mut _ as isize));
    }
    s.found.into_iter().find(|&h| crate::fg::exe_path(pid_of(h)).is_some_and(|p| same_path(&p, &m.exe)))
}

#[derive(Default)]
struct Shown {
    hwnd: isize,
    rect: Option<(i32, i32, i32, i32, i32)>,
}

/// The windows we've placed, by plugin id (HWND stored as an integer).
static SHOWN: Mutex<Option<HashMap<String, Shown>>> = Mutex::new(None);

/// Is `h` above `deck` in the z-order (closer to the top)?
fn above(h: HWND, deck: HWND) -> bool {
    let mut w = deck;
    for _ in 0..512 {
        match unsafe { GetWindow(w, GW_HWNDPREV) } {
            Ok(prev) if !prev.0.is_null() => {
                if prev == h {
                    return true;
                }
                w = prev;
            }
            _ => return false,
        }
    }
    false
}

/// Show the plugin's panel at `rect` (physical px: x, y, w, h, corner radius),
/// above the deck. Cheap to call often: it only moves the window on a change,
/// and only re-raises it if something (the deck) got above it.
/// Returns "shown", or "not-running" when the app's panel window isn't there.
pub fn place(m: &Manifest, deck: HWND, rect: (i32, i32, i32, i32, i32)) -> Result<&'static str, String> {
    let mut guard = SHOWN.lock().unwrap();
    let shown = guard.get_or_insert_with(HashMap::new);
    let cached = shown.get(&m.id).map(|s| HWND(s.hwnd as *mut _)).filter(|&h| unsafe { IsWindow(Some(h)) }.as_bool());
    let h = match cached.filter(|&h| title_of(h) == m.window) {
        Some(h) => h,
        None => match find_window(m) {
            Some(h) => {
                shown.insert(m.id.clone(), Shown { hwnd: h.0 as isize, rect: None });
                h
            }
            None => {
                shown.remove(&m.id);
                return Ok("not-running");
            }
        },
    };
    let entry = shown.get_mut(&m.id).unwrap();
    let visible = unsafe { IsWindowVisible(h) }.as_bool();
    unsafe {
        // Never activate on touch, and stay out of the taskbar and Alt+Tab.
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        let want = (ex | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0 | WS_EX_TOPMOST.0) & !WS_EX_APPWINDOW.0;
        if want != ex {
            SetWindowLongPtrW(h, GWL_EXSTYLE, want as isize);
        }
        if entry.rect != Some(rect) || !visible {
            SetWindowPos(h, Some(HWND_TOPMOST), rect.0, rect.1, rect.2, rect.3, SWP_NOACTIVATE).map_err(|e| e.to_string())?;
            let d = rect.4 * 2;
            let rgn = CreateRoundRectRgn(0, 0, rect.2 + 1, rect.3 + 1, d, d);
            SetWindowRgn(h, Some(rgn), true);
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
            entry.rect = Some(rect);
        } else if !above(h, deck) {
            let _ = SetWindowPos(h, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
    Ok("shown")
}

pub fn hide(id: &str) {
    let mut guard = SHOWN.lock().unwrap();
    let Some(shown) = guard.as_mut() else { return };
    if let Some(s) = shown.get_mut(id) {
        let h = HWND(s.hwnd as *mut _);
        if unsafe { IsWindow(Some(h)) }.as_bool() {
            unsafe {
                let _ = ShowWindow(h, SW_HIDE);
            }
        }
        s.rect = None;
    }
}

/// Hide every panel we showed (the deck is quitting).
pub fn hide_all() {
    let ids: Vec<String> = SHOWN.lock().unwrap().as_ref().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    for id in ids {
        hide(&id);
    }
}

/// Start the app (its exe and args from the manifest, nothing else).
pub fn launch(m: &Manifest) -> Result<(), String> {
    let exe = Path::new(&m.exe);
    if !exe.is_file() {
        return Err(format!("{} isn't installed at {}", m.name, m.exe));
    }
    let mut cmd = std::process::Command::new(exe);
    cmd.args(&m.args);
    if let Some(d) = exe.parent() {
        cmd.current_dir(d);
    }
    cmd.spawn().map(|_| ()).map_err(|e| format!("couldn't start {}: {e}", m.name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Value {
        json!({ "api": 1, "id": "demo", "name": "Demo", "window": "Demo panel", "exe": "C:\\Apps\\Demo\\demo.exe", "args": ["--panel"], "accent": "#e5484d" })
    }

    #[test]
    fn accepts_a_good_manifest() {
        let m = parse("demo", &good()).unwrap();
        assert_eq!(m.args, vec!["--panel"]);
        assert_eq!(m.accent.as_deref(), Some("#e5484d"));
    }

    #[test]
    fn rejects_bad_manifests() {
        let with = |k: &str, v: Value| { let mut g = good(); g[k] = v; g };
        assert!(parse("other", &good()).is_err(), "id must match the file name");
        assert!(parse("demo", &with("api", json!(API + 1))).is_err());
        assert!(parse("demo", &with("exe", json!("demo.exe"))).is_err(), "relative exe");
        assert!(parse("demo", &with("exe", json!("C:\\x\\demo.bat"))).is_err());
        assert!(parse("demo", &with("window", json!(""))).is_err());
        assert!(parse("demo", &with("args", json!("--panel"))).is_err());
        assert!(parse("Demo", &with("id", json!("Demo"))).is_err(), "uppercase id");
    }

    #[test]
    fn ignores_a_bad_accent() {
        let mut g = good();
        g["accent"] = json!("red; background:url(x)");
        assert_eq!(parse("demo", &g).unwrap().accent, None);
    }

    #[test]
    fn compares_paths_loosely() {
        assert!(same_path("C:/Apps/Demo/DEMO.exe", "c:\\apps\\demo\\demo.exe"));
        assert!(!same_path("C:\\Apps\\Demo2\\demo.exe", "C:\\Apps\\Demo\\demo.exe"));
    }
}
