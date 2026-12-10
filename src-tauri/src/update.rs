//! Updates from GitHub Releases, and "start with Windows".
//!
//! A release (built by .github/workflows/release.yml) carries the signed NSIS
//! installer plus latest.json, which names the newest version. 2ndScreen
//! reads latest.json shortly after starting and every few hours. When there's
//! a newer version it tells the deck and Settings ("update-available"), which
//! show a banner. Nothing installs until you tap Update & restart: then the
//! installer is downloaded, its signature checked against the public key in
//! tauri.conf.json, and run; 2ndScreen exits, and the installer reopens it.

use std::{sync::Mutex, thread, time::Duration};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const FIRST_CHECK: Duration = Duration::from_secs(30);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    installing: Mutex<bool>,
}

fn describe(u: &Update) -> Value {
    json!({ "version": u.version, "current": u.current_version, "notes": u.body })
}

/// Whether this build knows where to look and how to verify (a release build
/// with the signing key's public half in tauri.conf.json).
pub fn configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(Value::as_str)
        .is_some_and(|k| !k.trim().is_empty())
}

/// The update we already know about, if any.
pub fn pending(app: &AppHandle) -> Option<Value> {
    app.state::<Updates>().found.lock().unwrap().as_ref().map(describe)
}

/// Ask GitHub for the newest version. `before_exit` runs just before the
/// installer takes over (e.g. to let go of held keys).
pub async fn check(app: &AppHandle, before_exit: impl Fn() + Send + Sync + 'static) -> Result<Option<Value>, String> {
    if !configured(app) {
        return Err("Updates aren't set up in this build (no signing key in tauri.conf.json).".into());
    }
    let updater = app.updater_builder().on_before_exit(before_exit).build().map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| format!("Couldn't check for updates: {e}"))?;
    let info = found.as_ref().map(describe);
    *app.state::<Updates>().found.lock().unwrap() = found;
    if let Some(i) = &info {
        let _ = app.emit("update-available", i);
    }
    Ok(info)
}

/// Check now and then in the background (release builds only).
pub fn watch(app: AppHandle, before_exit: impl Fn() + Clone + Send + Sync + 'static, log: impl Fn(&str) + Send + 'static) {
    if cfg!(debug_assertions) || !configured(&app) {
        return;
    }
    thread::spawn(move || {
        thread::sleep(FIRST_CHECK);
        loop {
            match tauri::async_runtime::block_on(check(&app, before_exit.clone())) {
                Ok(Some(i)) => log(&format!("update available: {}", i["version"])),
                Ok(None) => {}
                Err(e) => log(&e),
            }
            thread::sleep(EVERY);
        }
    });
}

/// Download, verify and run the installer. On Windows this doesn't return on
/// success: 2ndScreen exits and the installer starts the new version.
pub async fn install(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Updates>();
    let update = state.found.lock().unwrap().clone().ok_or("There's no update to install.")?;
    {
        let mut busy = state.installing.lock().unwrap();
        if *busy {
            return Err("The update is already being installed.".into());
        }
        *busy = true;
    }
    let a = app.clone();
    let (mut got, mut shown) = (0u64, u64::MAX);
    let result = update
        .download_and_install(
            move |chunk, total| {
                got += chunk as u64;
                // Tell the windows at most once per percent.
                let pct = total.map(|t| got * 100 / t.max(1)).unwrap_or(got / 1_000_000);
                if pct != shown {
                    shown = pct;
                    let _ = a.emit("update-progress", json!({ "downloaded": got, "total": total }));
                }
            },
            || {},
        )
        .await;
    *state.installing.lock().unwrap() = false;
    result.map_err(|e| format!("The update failed: {e}"))?;
    app.restart()
}

// ------------------------------------------------------------------ start with Windows
mod autostart {
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};

    const RUN: windows::core::PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    const NAME: windows::core::PCWSTR = w!("2ndScreen");

    pub fn set(exe: Option<&str>) -> Result<(), String> {
        unsafe {
            match exe {
                Some(path) => {
                    let value = HSTRING::from(format!("\"{path}\""));
                    let bytes = std::slice::from_raw_parts(value.as_ptr() as *const u8, (value.len() + 1) * 2);
                    RegSetKeyValueW(HKEY_CURRENT_USER, RUN, NAME, REG_SZ.0, Some(bytes.as_ptr() as _), bytes.len() as u32)
                        .ok()
                        .map_err(|e| e.to_string())
                }
                None => {
                    let r = RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, NAME);
                    // Already gone is fine.
                    if r.is_ok() || r.0 == 2 { Ok(()) } else { Err(r.to_hresult().message().to_string()) }
                }
            }
        }
    }
}

/// Is this the installed copy? (The installer puts uninstall.exe next to it.)
pub fn installed() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("uninstall.exe").exists()))
        .unwrap_or(false)
}

/// Apply config.json's `startWithWindows` (default: on for the installed copy).
/// Development builds never touch it.
pub fn apply_autostart(config: &Value) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    match config.get("startWithWindows").and_then(Value::as_bool) {
        Some(true) => autostart::set(Some(&exe.display().to_string())),
        Some(false) => autostart::set(None),
        // Not chosen yet: the installed copy starts with Windows; a loose
        // exe leaves the setting alone.
        None if installed() => autostart::set(Some(&exe.display().to_string())),
        None => Ok(()),
    }
}
