//! The browser widget's page view.
//!
//! The page is its own borderless window ("browser"), owned by the deck so it
//! always sits on top of it, and placed exactly over the widget's page area
//! (the deck's JS reports where that is). Like the deck, it never takes focus
//! from your game: touches scroll and click links, and typing into a page is
//! a toggle (`keyboard`) that hands it the keyboard until you're done.
//!
//! It's a separate window rather than a second view inside the deck window
//! because Tauri treats a window holding several views differently (the deck
//! would stop being found as a "webview window").
//!
//! Pages get no access to 2ndScreen's commands: Tauri only lets the app's own
//! pages call them, and this view refuses to load the app's own addresses.

use std::sync::Mutex;

use serde_json::json;
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};
use windows::Win32::UI::WindowsAndMessaging::{
    SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SW_HIDE, SW_SHOWNOACTIVATE,
};

use crate::{compose, win};

const LABEL: &str = "browser";
const SIGNIN: &str = "browser-signin";

/// The browser's own profile (cookies, logins, cache), apart from the deck's
/// so clearing it never touches the deck's saved state.
fn profile_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("browser"))
}

/// Bundled extensions (uBlock Origin Lite, the ad blocker), one unpacked
/// extension per folder. Both browser windows share a profile, so both must
/// be created with the same extension options.
fn with_extensions<'a>(app: &AppHandle, b: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let dir = app.path().resource_dir().ok().map(|d| d.join("extensions")).filter(|d| d.is_dir());
    match dir {
        Some(d) => b.browser_extensions_enabled(true).extensions_path(d),
        None => b.browser_extensions_enabled(true),
    }
}

/// Where the page window is now (physical px), and whether it's showing.
/// The open page's document title (the window's own title is fixed).
pub static TITLE: Mutex<String> = Mutex::new(String::new());

static PLACED: Mutex<Option<(i32, i32, i32, i32, i32)>> = Mutex::new(None);

/// http(s) pages only, and never the app's own pages (tauri.localhost and
/// the other *.localhost addresses it serves). Plain localhost is fine.
fn allowed(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => !url.host_str().is_some_and(|h| h.ends_with(".localhost")),
        "about" => true,
        _ => false,
    }
}

pub fn parse(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| format!("not a web address: {e}"))?;
    if allowed(&u) { Ok(u) } else { Err("only http and https pages can be opened".into()) }
}

fn hwnd(w: &WebviewWindow) -> Option<HWND> {
    w.hwnd().ok().map(|h| HWND(h.0))
}

fn get(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// The page window, created (hidden) on first use.
pub fn ensure(app: &AppHandle, url: Url) -> Result<WebviewWindow, String> {
    if let Some(w) = get(app) {
        return Ok(w);
    }
    let deck = app.get_webview_window("main").ok_or("no deck window")?;
    let (a1, a2, a3) = (app.clone(), app.clone(), app.clone());
    let w = with_extensions(app, WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url)))
        .title("2ndScreen browser")
        .data_directory(profile_dir(app)?)
        .parent(&deck)
        .map_err(|e| e.to_string())?
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .background_color(tauri::window::Color(24, 24, 28, 255))
        .on_navigation(allowed)
        // Links that open a new tab open here instead.
        .on_new_window(move |url, _| {
            if allowed(&url) {
                let app = a1.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(w) = get(&app) {
                        let _ = w.navigate(url);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        // (These run on the UI thread: no calls back into the webview here.)
        .on_page_load(move |_, p| {
            let loading = matches!(p.event(), PageLoadEvent::Started);
            if loading {
                TITLE.lock().unwrap().clear();
            }
            let _ = a2.emit_to("main", "browser-page", json!({ "url": p.url().as_str(), "loading": loading }));
        })
        .on_document_title_changed(move |_, title| {
            *TITLE.lock().unwrap() = title.clone();
            let _ = a3.emit_to("main", "browser-page", json!({ "title": title }));
        })
        .build()
        .map_err(|e| e.to_string())?;

    // Never take focus on touch, like the deck. (Must run on the UI thread.)
    if let Some(h) = hwnd(&w) {
        let raw = h.0 as isize;
        let _ = app.run_on_main_thread(move || {
            let _ = win::make_non_activating(HWND(raw as *mut _));
        });
    }
    // Clicking back into the game ends keyboard mode.
    let app2 = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Focused(false) = e {
            keyboard(&app2, false);
        }
    });
    *PLACED.lock().unwrap() = None;
    Ok(w)
}

/// Put the page over the widget's page area: x, y, w, h and corner radius r
/// in the deck's CSS pixels. Cheap to call repeatedly; it only moves the
/// window on a change.
pub fn place(app: &AppHandle, x: f64, y: f64, w: f64, h: f64, r: f64) -> Result<(), String> {
    let Some(page) = get(app) else { return Ok(()) };
    let deck = app.get_webview_window("main").ok_or("no deck window")?;
    let origin = deck.inner_position().map_err(|e| e.to_string())?;
    let scale = deck.scale_factor().map_err(|e| e.to_string())?;
    let rect = (
        origin.x + (x * scale).round() as i32,
        origin.y + (y * scale).round() as i32,
        (w * scale).round().max(1.0) as i32,
        (h * scale).round().max(1.0) as i32,
        (r * scale).round().max(0.0) as i32,
    );
    let mut placed = PLACED.lock().unwrap();
    if *placed == Some(rect) {
        return Ok(());
    }
    let hwnd = hwnd(&page).ok_or("no browser window")?;
    unsafe {
        SetWindowPos(hwnd, Some(HWND_TOPMOST), rect.0, rect.1, rect.2, rect.3, SWP_NOACTIVATE).map_err(|e| e.to_string())?;
        // Rounded corners to match the widget (the window owns the region).
        let d = rect.4 * 2;
        let rgn = CreateRoundRectRgn(0, 0, rect.2 + 1, rect.3 + 1, d, d);
        SetWindowRgn(hwnd, Some(rgn), true);
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
    *placed = Some(rect);
    Ok(())
}

pub fn hide(app: &AppHandle) {
    let Some(page) = get(app) else { return };
    keyboard(app, false);
    if let Some(h) = hwnd(&page) {
        unsafe {
            let _ = ShowWindow(h, SW_HIDE);
        }
    }
    *PLACED.lock().unwrap() = None;
}

static TYPING: Mutex<bool> = Mutex::new(false);

/// Hand the physical keyboard to the page (true), or back to the game.
pub fn keyboard(app: &AppHandle, on: bool) -> bool {
    let Some(page) = get(app) else { return false };
    let Some(h) = hwnd(&page) else { return false };
    let mut typing = TYPING.lock().unwrap();
    if on == *typing {
        return on;
    }
    *typing = on;
    let ok = if on {
        let ok = compose::take_focus(h);
        let _ = page.set_focus();
        ok
    } else {
        compose::give_back(h);
        true
    };
    let _ = app.emit_to("main", "browser-keyboard", json!({ "on": on && ok }));
    ok
}

pub fn act(app: &AppHandle, action: &str) -> Result<(), String> {
    let page = get(app).ok_or("the browser isn't open")?;
    match action {
        "back" => page.eval("history.back()"),
        "forward" => page.eval("history.forward()"),
        "reload" => page.reload(),
        "stop" => page.eval("window.stop()"),
        _ => return Err(format!("unknown browser action {action}")),
    }
    .map_err(|e| e.to_string())
}

/// Page zoom, in percent.
pub fn zoom(app: &AppHandle, percent: f64) {
    if let Some(page) = get(app) {
        let _ = page.set_zoom((percent / 100.0).clamp(0.25, 5.0));
    }
}

/// A normal, full-size window on your main screen with the same profile, for
/// signing in to sites comfortably (keyboard, pop-ups and all). Whatever you
/// sign in to here is signed in on the deck too. Closing it reloads the
/// deck's page.
pub fn sign_in(app: &AppHandle, url: Url) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(SIGNIN) {
        w.navigate(url).map_err(|e| e.to_string())?;
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }
    let w = with_extensions(app, WebviewWindowBuilder::new(app, SIGNIN, WebviewUrl::External(url)))
        .title("Sign in · 2ndScreen browser")
        .data_directory(profile_dir(app)?)
        .inner_size(1000.0, 820.0)
        .min_inner_size(480.0, 480.0)
        .center()
        .focused(true)
        .on_navigation(allowed)
        .build()
        .map_err(|e| e.to_string())?;
    let app2 = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            if let Some(page) = get(&app2) {
                let _ = page.reload();
            }
        }
    });
    Ok(())
}

/// Sign out of everything: cookies, logins, cache and site storage.
pub fn clear(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(SIGNIN) {
        let _ = w.close();
    }
    let page = match get(app) {
        Some(p) => p,
        None => ensure(app, "about:blank".parse().unwrap())?,
    };
    page.clear_all_browsing_data().map_err(|e| e.to_string())?;
    page.navigate("about:blank".parse().unwrap()).map_err(|e| e.to_string())?;
    *TITLE.lock().unwrap() = String::new();
    let _ = app.emit_to("main", "browser-page", json!({ "url": "about:blank", "loading": false, "title": "", "cleared": true }));
    Ok(())
}
