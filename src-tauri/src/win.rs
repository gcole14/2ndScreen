//! Win32 window tweaks that keep the deck from ever taking focus.
//!
//! Touching or clicking a normal window makes it the foreground window, which
//! knocks a game out of focus. We make the deck a "no-activate" tool window:
//! it receives touches/clicks, but Windows never activates it, so the game
//! stays in the foreground and keeps receiving the keystrokes we send.

use std::sync::atomic::{AtomicBool, Ordering};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SW_SHOWNOACTIVATE, WM_MOUSEACTIVATE, WS_EX_APPWINDOW,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

const WM_POINTERACTIVATE: u32 = 0x024B;
const MA_NOACTIVATE: isize = 3;
const PA_NOACTIVATE: isize = 3;
const SUBCLASS_ID: usize = 0x7D3C;

/// While the Discord compose box is in use the deck is allowed to take focus,
/// so the physical keyboard types into it.
static ALLOW_ACTIVATE: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn no_activate_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if ALLOW_ACTIVATE.load(Ordering::Relaxed) {
        return unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    }
    match msg {
        // Mouse click (or touch promoted to mouse) on us or any child (WebView2).
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE),
        // Touch / pen contact.
        WM_POINTERACTIVATE => LRESULT(PA_NOACTIVATE),
        _ => unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) },
    }
}

/// Make `hwnd` a non-activating, topmost tool window and subclass it so
/// clicks and touches never activate it. Must run on the window's thread.
pub fn make_non_activating(hwnd: HWND) -> windows::core::Result<()> {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let ex = (ex | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0 | WS_EX_TOPMOST.0) & !WS_EX_APPWINDOW.0;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
        SetWindowSubclass(hwnd, Some(no_activate_proc), SUBCLASS_ID, 0).ok()?;
    }
    Ok(())
}

/// Let the deck take keyboard focus (true) or go back to never activating.
pub fn set_activatable(hwnd: HWND, on: bool) {
    ALLOW_ACTIVATE.store(on, Ordering::Relaxed);
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let ex = if on { ex & !WS_EX_NOACTIVATE.0 } else { ex | WS_EX_NOACTIVATE.0 };
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
    }
}

/// A string describing every monitor's rectangle (physical pixels). It changes
/// when a display is rotated, resized, added or removed.
pub fn monitor_signature() -> String {
    use windows::core::BOOL;
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};

    unsafe extern "system" fn cb(m: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
        let out = unsafe { &mut *(data.0 as *mut Vec<(i32, i32, i32, i32)>) };
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(m, &mut mi) }.as_bool() {
            let r = mi.rcMonitor;
            out.push((r.left, r.top, r.right, r.bottom));
        }
        BOOL(1)
    }
    let mut rects: Vec<(i32, i32, i32, i32)> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(cb), LPARAM(&mut rects as *mut _ as isize));
    }
    rects.sort();
    format!("{rects:?}")
}

/// Cover `rect` (physical pixels) and show the window without activating it.
///
/// Moving onto a monitor with a different scale factor makes Windows send
/// WM_DPICHANGED, which rescales the window. So we set the rect twice: the
/// first move lands on the target monitor (and gets rescaled), the second
/// one sets the final size at that monitor's DPI.
pub fn place_and_show(hwnd: HWND, rect: RECT) -> windows::core::Result<()> {
    unsafe {
        for _ in 0..2 {
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )?;
        }
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
    Ok(())
}
