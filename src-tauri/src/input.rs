//! Synthesized keyboard input. Keystrokes go to whatever window is in the
//! foreground (your game), which is why the deck itself must never activate.

use std::{thread, time::Duration};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, KEYEVENTF_UNICODE,
    MAPVK_VK_TO_VSC_EX, VIRTUAL_KEY,
};

/// Map a key name (case-insensitive) to a virtual-key code.
fn vk_for(name: &str) -> Option<u16> {
    let n = name.trim().to_ascii_lowercase();
    if n.len() == 1 {
        let c = n.as_bytes()[0];
        if c.is_ascii_lowercase() {
            return Some(c.to_ascii_uppercase() as u16);
        }
        if c.is_ascii_digit() {
            return Some(c as u16);
        }
    }
    if let Some(num) = n.strip_prefix('f').and_then(|d| d.parse::<u16>().ok()) {
        if (1..=24).contains(&num) {
            return Some(0x70 + num - 1);
        }
    }
    if let Some(num) = n.strip_prefix("numpad").and_then(|d| d.parse::<u16>().ok()) {
        if num <= 9 {
            return Some(0x60 + num);
        }
    }
    Some(match n.as_str() {
        "ctrl" | "control" | "lctrl" => 0xA2,
        "rctrl" => 0xA3,
        "shift" | "lshift" => 0xA0,
        "rshift" => 0xA1,
        "alt" | "lalt" => 0xA4,
        "ralt" | "altgr" => 0xA5,
        "win" | "meta" | "super" => 0x5B,
        "space" => 0x20,
        "enter" | "return" => 0x0D,
        "esc" | "escape" => 0x1B,
        "tab" => 0x09,
        "backspace" => 0x08,
        "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "up" => 0x26,
        "down" => 0x28,
        "left" => 0x25,
        "right" => 0x27,
        "capslock" => 0x14,
        "numlock" => 0x90,
        "scrolllock" => 0x91,
        "printscreen" | "prtsc" => 0x2C,
        "pause" => 0x13,
        "minus" | "-" => 0xBD,
        "equals" | "=" | "plus" => 0xBB,
        "comma" | "," => 0xBC,
        "period" | "." => 0xBE,
        "slash" | "/" => 0xBF,
        "semicolon" | ";" => 0xBA,
        "quote" | "'" => 0xDE,
        "backslash" | "\\" => 0xDC,
        "bracketleft" | "[" => 0xDB,
        "bracketright" | "]" => 0xDD,
        "grave" | "backtick" | "`" | "tilde" => 0xC0,
        "multiply" => 0x6A,
        "add" => 0x6B,
        "subtract" => 0x6D,
        "decimal" => 0x6E,
        "divide" => 0x6F,
        "volumeup" => 0xAF,
        "volumedown" => 0xAE,
        "volumemute" | "mute" => 0xAD,
        "playpause" => 0xB3,
        "nexttrack" => 0xB0,
        "prevtrack" => 0xB1,
        "mediastop" => 0xB2,
        _ => return None,
    })
}

/// Media / browser keys have no reliable scan code; send them by VK.
fn vk_only(vk: u16) -> bool {
    (0xA6..=0xB7).contains(&vk)
}

fn key_input(vk: u16, up: bool) -> INPUT {
    let mut flags = if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) };
    let (wvk, wscan) = if vk_only(vk) {
        (vk, 0)
    } else {
        let sc = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC_EX) };
        if sc == 0 {
            (vk, 0)
        } else {
            flags |= KEYEVENTF_SCANCODE;
            if sc & 0xFF00 == 0xE000 {
                flags |= KEYEVENTF_EXTENDEDKEY;
            }
            (0, (sc & 0xFF) as u16)
        }
    };
    if vk_only(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(wvk), wScan: wscan, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err(format!(
            "Windows blocked {} of {} key events (is the game running as administrator?)",
            inputs.len() - sent as usize,
            inputs.len()
        ));
    }
    Ok(())
}

/// Parse "ctrl+shift+f13" into VK codes.
pub fn parse_combo(combo: &str) -> Result<Vec<u16>, String> {
    combo
        .split('+')
        .map(|k| k.trim())
        .filter(|k| !k.is_empty())
        .map(|k| vk_for(k).ok_or_else(|| format!("unknown key '{k}' in '{combo}'")))
        .collect()
}

pub fn keys_down(vks: &[u16]) -> Result<(), String> {
    if vks.is_empty() {
        return Ok(());
    }
    send(&vks.iter().map(|&vk| key_input(vk, false)).collect::<Vec<_>>())
}

pub fn keys_up(vks: &[u16]) -> Result<(), String> {
    if vks.is_empty() {
        return Ok(());
    }
    send(&vks.iter().rev().map(|&vk| key_input(vk, true)).collect::<Vec<_>>())
}

/// Press a combo: keys down in order, hold, then up in reverse order.
pub fn press_combo(vks: &[u16], hold_ms: u64) -> Result<(), String> {
    keys_down(vks)?;
    thread::sleep(Duration::from_millis(hold_ms));
    keys_up(vks)
}

/// Run a sequence of combos with a delay between them.
pub fn run_sequence(combos: &[String], hold_ms: u64, delay_ms: u64) -> Result<(), String> {
    let parsed = combos.iter().map(|c| parse_combo(c)).collect::<Result<Vec<_>, _>>()?;
    for (i, vks) in parsed.iter().enumerate() {
        if i > 0 {
            thread::sleep(Duration::from_millis(delay_ms));
        }
        press_combo(vks, hold_ms)?;
    }
    Ok(())
}

/// Type literal text as Unicode key events (works in chat boxes; many games
/// ignore Unicode events for gameplay keys, so use `keys` for those).
pub fn type_text(text: &str) -> Result<(), String> {
    for unit in text.encode_utf16() {
        let mk = |up: bool| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: unit,
                    dwFlags: KEYEVENTF_UNICODE | if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        send(&[mk(false), mk(true)])?;
        thread::sleep(Duration::from_millis(8));
    }
    Ok(())
}

/// Type a line of text quickly: Unicode key events in small batches. For
/// apps (like Discord) that read text from WM_CHAR rather than raw keys.
pub fn type_text_fast(text: &str) -> Result<(), String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    for chunk in units.chunks(48) {
        let events: Vec<INPUT> = chunk
            .iter()
            .flat_map(|&unit| {
                [false, true].map(|up| INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0),
                            wScan: unit,
                            dwFlags: KEYEVENTF_UNICODE | if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                })
            })
            .collect();
        send(&events)?;
        thread::sleep(Duration::from_millis(6));
    }
    Ok(())
}
