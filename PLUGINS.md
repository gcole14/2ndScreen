# Panel plugins

A panel plugin lets another app on the same PC show **its own window** as one
of 2ndScreen's swipe pages. 2ndScreen doesn't load any of the app's code. It
only decides where the app's window sits and whether it's showing, the same
way the Web browser widget places its page window.

```
┌───────────── deck (2ndScreen) ─────────────┐
│  top widget (clock, weather…)              │
│ ┌──── page "plugin:<id>" ────────────────┐ │
│ │ ┌─ the app's own window, placed here ─┐ │ │
│ │ │                                     │ │ │
│ │ └─────────────────────────────────────┘ │ │
│ └────────────────────────────────────────┘ │
│  buttons                                   │
└────────────────────────────────────────────┘
```

## Installing

Write one file, `%APPDATA%\com.local.2ndscreen\plugins\<id>.json`:

```json
{
  "api": 1,
  "id": "myapp",
  "name": "My App",
  "description": "One or two sentences for Settings.",
  "window": "My App · 2ndScreen panel",
  "exe": "C:\\Users\\me\\AppData\\Local\\My App\\myapp.exe",
  "args": ["--panel"],
  "accent": "#e5484d"
}
```

| Key | |
|---|---|
| `api` | The plugin API the manifest is written for. This build speaks `1`. A manifest asking for more is refused, with a note in Settings. |
| `id` | Lowercase letters, digits and dashes, at most 40. Must match the file name. The widget type is `plugin:<id>`. |
| `name` | Shown in Settings, on the page's dot and in the "Open …" button. At most 40 characters. |
| `description` | Optional. Shown in Settings. |
| `window` | The **exact title** of the app's panel window. |
| `exe` | Full path of the app's `.exe`. 2ndScreen only uses a window with that title if it belongs to a process running this exe. It's also what the deck's **Open** button starts. |
| `args` | Optional. Arguments for the **Open** button's start, e.g. to start in the tray with the panel ready. |
| `accent` | Optional `#rrggbb`. Colors the page's dot, the bar and the Open button. |

2ndScreen notices new, changed and removed manifests within a second and
reloads, just like a `config.json` edit. Installing the manifest **doesn't add
a page by itself**. The user adds it in Settings → Widgets ("＋ Add a page…"),
or your installer adds it to `config.json` (see below).

**Is this 2ndScreen new enough?** Builds with plugin support write
`%APPDATA%\com.local.2ndscreen\plugin-api.json` (`{ "api": 1, "version": "…" }`)
at every start. If it's missing, 2ndScreen is older (or has never run).

### Adding the page for the user (optional)

An installer may edit `%APPDATA%\com.local.2ndscreen\config.json`. Keep every
key you don't know about, and write the file in one go (write a temp file,
then rename it over the old one):

- add `{ "type": "plugin:<id>" }` to `widgets.pages`, unless one is there;
- optionally set a profile's `"show": "plugin:<id>"` so the deck swipes to
  your page while an app is in front (profiles are matched by `.exe` name).

Undo the same edits when uninstalling, and delete your manifest.

## The panel window

Create one top-level window with the title from `window`:

- **Hidden** until 2ndScreen shows it. 2ndScreen moves, resizes, rounds the
  corners of, shows and hides it. Don't move or show it yourself.
- **Borderless**, no shadow, not resizable. Fill the whole window, at any
  size (portrait decks give a wide, short area; widgets-only decks a big one).
- **Never activating.** A touch on the deck must not take focus from the game.
  2ndScreen sets `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` on the
  window for you. For a WebView-based window, also answer `WM_MOUSEACTIVATE`
  with `MA_NOACTIVATE` and `WM_POINTERACTIVATE` (0x024B) with `PA_NOACTIVATE`
  in a subclass of the top-level window, as `src-tauri/src/win.rs` does for
  the deck. Without it, a click into the WebView can still activate.
- **Keep the title fixed.** It's how 2ndScreen finds the window.

2ndScreen re-checks about every two seconds while the page is on screen, so
if your app restarts, its new window is picked up by itself. While your app
isn't running, the page shows "<name> isn't running" and an **Open** button.

**When 2ndScreen isn't running.** On a normal quit 2ndScreen hides the panel.
If it crashes, the panel would stay where it was. So when your panel is shown,
open the `2ndScreen.exe` process (`OpenProcess` with `SYNCHRONIZE`) and wait on
its handle in a background thread; when it ends, hide the panel. That costs
nothing while waiting, unlike checking on a timer. (A development build of
2ndScreen runs as `second-screen.exe`.)

Nothing else passes between the apps. If your panel needs to know whether it's
showing, check its own window's visibility (`IsWindowVisible`).
