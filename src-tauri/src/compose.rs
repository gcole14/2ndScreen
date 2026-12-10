//! The Discord widget's message box.
//!
//! The deck normally never takes focus, so the physical keyboard keeps
//! typing into your game. Tapping the message box lifts that for a moment:
//! the deck becomes a normal window and takes focus, and we remember which
//! window was in front so it gets focus back afterwards.
//!
//! Discord's local RPC can read chat but can't post. So to send, the deck
//! asks Discord (over RPC) to open the channel, brings Discord to the front,
//! types the message and presses Enter as you, then puts the game back in
//! front and returns Discord to how it was (minimized, in the tray...).
//! Before every keystroke batch we check that Discord is still the window in
//! front, so a message can never be typed into the game.

use std::{
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, IsWindow, ShowWindow, SW_HIDE, SW_SHOW, SW_SHOWMINNOACTIVE,
};

use crate::{apps, input, win};

/// The window that was in front before the deck took focus. (An HWND isn't
/// Send, so it's kept as its address.)
static PREV: Mutex<Option<isize>> = Mutex::new(None);
/// One message at a time.
static SENDING: Mutex<()> = Mutex::new(());

const VK_RETURN: u16 = 0x0D;
const VK_LSHIFT: u16 = 0xA0;

fn prev_window() -> Option<HWND> {
    PREV.lock().unwrap().map(|p| HWND(p as *mut _)).filter(|h| unsafe { IsWindow(Some(*h)) }.as_bool())
}

/// Let the deck take keyboard focus. Returns whether it's now in front.
pub fn take_focus(deck: HWND) -> bool {
    let front = unsafe { GetForegroundWindow() };
    if front != deck && !front.0.is_null() {
        *PREV.lock().unwrap() = Some(front.0 as isize);
    }
    win::set_activatable(deck, true);
    apps::activate(deck)
}

/// Back to never taking focus. If one of our windows (the deck, or the
/// browser widget's page) is still in front, the window that was in front
/// before (your game) gets focus back.
pub fn give_back(deck: HWND) {
    win::set_activatable(deck, false);
    let prev = prev_window();
    *PREV.lock().unwrap() = None;
    if apps::window_pid(unsafe { GetForegroundWindow() }) == std::process::id() {
        if let Some(p) = prev {
            apps::activate(p);
        }
    }
}

/// Wait (briefly) until Enter and the modifier keys are up, so the key you
/// pressed to send doesn't land in Discord or the game, and a held Ctrl
/// can't turn the typed text into shortcuts.
fn wait_for_keys_released() {
    const KEYS: [i32; 6] = [0x0D, 0x10, 0x11, 0x12, 0x5B, 0x5C];
    let until = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < until && KEYS.iter().any(|&k| unsafe { GetAsyncKeyState(k) } as u16 & 0x8000 != 0) {
        thread::sleep(Duration::from_millis(15));
    }
}

/// Type `text` into Discord's message box and press Enter. Discord must
/// already be showing the channel (the caller sends SELECT_TEXT_CHANNEL).
pub fn type_into_discord(deck: HWND, text: &str) -> Result<(), String> {
    let _one = SENDING.lock().unwrap_or_else(|e| e.into_inner());
    wait_for_keys_released();
    let (dc, was) = apps::find_discord().ok_or("Couldn't find Discord's window. Is Discord open?")?;
    let dc_pid = apps::window_pid(dc);
    if was == apps::WasShown::Hidden {
        unsafe {
            let _ = ShowWindow(dc, SW_SHOW);
        }
    }

    let result = (|| {
        if !apps::activate(dc) {
            return Err("Windows wouldn't bring Discord to the front, so nothing was sent.".to_string());
        }
        // Let Discord finish switching channel and focus its message box.
        thread::sleep(Duration::from_millis(250));
        let in_front = || apps::window_pid(unsafe { GetForegroundWindow() }) == dc_pid;
        let lost = "Discord lost focus partway through. Check Discord for a half-typed message.";
        for (i, line) in text.split('\n').enumerate() {
            if !in_front() {
                return Err(if i == 0 { "Discord didn't stay in front, so nothing was sent." } else { lost }.to_string());
            }
            if i > 0 {
                input::press_combo(&[VK_LSHIFT, VK_RETURN], 20)?;
            }
            input::type_text_fast(line.trim_end_matches('\r'))?;
        }
        thread::sleep(Duration::from_millis(80));
        if !in_front() {
            return Err(lost.to_string());
        }
        input::press_combo(&[VK_RETURN], 25)?;
        thread::sleep(Duration::from_millis(120));
        Ok(())
    })();

    // Game back in front, then Discord back to how it was.
    win::set_activatable(deck, false);
    if let Some(p) = prev_window() {
        apps::activate(p);
    }
    *PREV.lock().unwrap() = None;
    unsafe {
        match was {
            apps::WasShown::Hidden => {
                let _ = ShowWindow(dc, SW_HIDE);
            }
            apps::WasShown::Minimized => {
                let _ = ShowWindow(dc, SW_SHOWMINNOACTIVE);
            }
            apps::WasShown::Normal => {}
        }
    }
    result
}
