//! "Open app" buttons that switch to the app when it's already running
//! instead of starting another copy.

use windows::core::{Interface, BOOL, HSTRING};
use windows::Win32::Foundation::{HWND, LPARAM, MAX_PATH};
use windows::Win32::Storage::FileSystem::WIN32_FIND_DATAW;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_MENU,
};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumWindows, GetClassNameW, GetForegroundWindow, GetWindow, GetWindowLongPtrW,
    GetWindowTextLengthW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow,
    GWL_EXSTYLE, GW_OWNER, SW_RESTORE, WS_EX_TOOLWINDOW,
};

use crate::fg;

fn file_name(path: &str) -> String {
    path.trim_matches('"').rsplit(['\\', '/']).next().unwrap_or(path).to_string()
}

/// The program a shortcut (.lnk) points at.
fn resolve_lnk(path: &str) -> Option<String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        file.Load(&HSTRING::from(path), STGM_READ).ok()?;
        let mut buf = [0u16; MAX_PATH as usize * 2];
        let mut fd = WIN32_FIND_DATAW::default();
        link.GetPath(&mut buf, &mut fd, 0).ok()?;
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..n]);
        (!s.is_empty()).then_some(s)
    }
}

/// Which .exe a launch target runs, e.g. "brave.exe" for Brave.lnk, or
/// "Discord.exe" for `Update.exe --processStart Discord.exe`.
pub fn target_exe(target: &str, args: Option<&str>) -> Option<String> {
    if let Some(a) = args {
        let mut it = a.split_whitespace();
        while let Some(w) = it.next() {
            if w.eq_ignore_ascii_case("--processStart") {
                return it.next().map(|s| s.trim_matches('"').to_string());
            }
        }
    }
    let lower = target.to_ascii_lowercase();
    if lower.ends_with(".lnk") {
        return resolve_lnk(target).map(|p| file_name(&p)).filter(|e| e.to_ascii_lowercase().ends_with(".exe"));
    }
    lower.ends_with(".exe").then(|| file_name(target))
}

struct Search {
    exe: String,
    found: Option<HWND>,
}

unsafe extern "system" fn find(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let s = unsafe { &mut *(lparam.0 as *mut Search) };
    unsafe {
        let tool = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0;
        let owned = GetWindow(hwnd, GW_OWNER).map(|o| !o.0.is_null()).unwrap_or(false);
        if IsWindowVisible(hwnd).as_bool() && !tool && !owned && GetWindowTextLengthW(hwnd) > 0 {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if fg::exe_name(pid).is_some_and(|e| e.eq_ignore_ascii_case(&s.exe)) {
                s.found = Some(hwnd);
                return BOOL(0); // windows come front-to-back, so this is its most recent one
            }
        }
    }
    BOOL(1)
}

/// The app's most recently used window, if it has one open.
pub fn find_window(exe: &str) -> Option<HWND> {
    let mut s = Search { exe: exe.to_string(), found: None };
    unsafe {
        let _ = EnumWindows(Some(find), LPARAM(&mut s as *mut _ as isize));
    }
    s.found
}

const DISCORD_EXES: [&str; 4] = ["Discord.exe", "DiscordPTB.exe", "DiscordCanary.exe", "DiscordDevelopment.exe"];

/// How Discord's main window was before we brought it forward.
#[derive(Clone, Copy, PartialEq)]
pub enum WasShown {
    Normal,
    Minimized,
    /// Closed to the tray: the window exists but is hidden.
    Hidden,
}

unsafe extern "system" fn find_discord_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let out = unsafe { &mut *(lparam.0 as *mut Vec<(HWND, bool)>) };
    unsafe {
        let owned = GetWindow(hwnd, GW_OWNER).map(|o| !o.0.is_null()).unwrap_or(false);
        if owned || GetWindowTextLengthW(hwnd) == 0 {
            return BOOL(1);
        }
        let mut class = [0u16; 64];
        let n = GetClassNameW(hwnd, &mut class) as usize;
        if String::from_utf16_lossy(&class[..n]) != "Chrome_WidgetWin_1" {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if fg::exe_name(pid).is_some_and(|e| DISCORD_EXES.iter().any(|d| e.eq_ignore_ascii_case(d))) {
            out.push((hwnd, IsWindowVisible(hwnd).as_bool()));
        }
    }
    BOOL(1)
}

/// The Discord client's main window (even when it's closed to the tray).
pub fn find_discord() -> Option<(HWND, WasShown)> {
    let mut found: Vec<(HWND, bool)> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(find_discord_cb), LPARAM(&mut found as *mut _ as isize));
    }
    let (hwnd, visible) = found.iter().find(|(_, v)| *v).or(found.first()).copied()?;
    let was = if !visible {
        WasShown::Hidden
    } else if unsafe { IsIconic(hwnd) }.as_bool() {
        WasShown::Minimized
    } else {
        WasShown::Normal
    };
    Some((hwnd, was))
}

/// The process that owns a window (0 if none).
pub fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn tap_alt() {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VK_MENU, dwFlags: flags, ..Default::default() } },
    };
    unsafe {
        SendInput(&[key(Default::default()), key(KEYEVENTF_KEYUP)], size_of::<INPUT>() as i32);
    }
}

/// Bring a window to the front (restoring it if minimized). Windows only lets
/// the app you're using change the foreground window, so this borrows the
/// current foreground thread's input state, and falls back to the Alt-key
/// trick that lifts the lock.
pub fn activate(hwnd: HWND) -> bool {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let front = GetForegroundWindow();
        if front == hwnd {
            return true;
        }
        let me = GetCurrentThreadId();
        let theirs = GetWindowThreadProcessId(front, None);
        let attached = theirs != 0 && theirs != me && AttachThreadInput(me, theirs, true).as_bool();
        let _ = BringWindowToTop(hwnd);
        let mut ok = SetForegroundWindow(hwnd).as_bool();
        if attached {
            let _ = AttachThreadInput(me, theirs, false);
        }
        if !ok || GetForegroundWindow() != hwnd {
            tap_alt();
            ok = SetForegroundWindow(hwnd).as_bool();
        }
        ok && GetForegroundWindow() == hwnd
    }
}
