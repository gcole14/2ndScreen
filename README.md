# TouchDeck

A full-screen macro pad for a touchscreen second monitor. Tapping it **never
takes focus from your game**: the window is a Win32 "no-activate" tool window,
so the game stays in the foreground and receives the keystrokes the deck sends.

Run `TouchDeck.exe`. It covers the first non-primary display, stays on top, and
has a tray icon (Edit buttons / Reload & re-place / Quit).

## Settings

Tap ⚙️ on the deck (or tray → *Settings…*). This opens a normal window on your
main monitor. The deck itself can't take keyboard focus, so editing happens
there. Press **Save** (Ctrl+S) and the deck updates immediately.

- **Buttons & pages:** add, rename, reorder and delete pages, and give a page
  its own grid size. Click a slot to edit it (label, icon, color, action).
  Drag a button onto another slot to move or swap it, or onto a page tab to
  move it to the first free slot on that page. The action editor covers key
  presses (with **Record**), hold keys, text, open app/file/URL, OBS, page
  switches and multi-step macros.
- **Custom icons:** pick an emoji, or click **Upload image…** (PNG, JPG, GIF,
  WebP, SVG, BMP or ICO, up to 8 MB). You can also drop an image file onto the
  Settings window: onto a slot to use it there, or anywhere else for the
  selected button. Dropping onto an empty slot creates a button. **Show as**
  picks *Icon* (centered above the label) or *Fill button* (covers the whole
  button). Untick **Show the label** for an icon-only button. Images are
  copied into `%APPDATA%\com.local.touchdeck\icons`, so the original file can
  be moved or deleted.
- **Themes (Layout tab):** *Default* is the original look. *Pond* is a calm
  dusk theme: book-serif type, charcoal launcher tiles (icon top-left, label
  bottom-left, tinted by each button's colour), a frosted widget panel,
  lavender for the selected page and lime for buttons that are "on". It uses
  Newsreader/Manrope if they're installed, otherwise Windows' Sitka and Segoe
  UI Variable. Saved as `"theme"` in config.json. A theme is one CSS file in
  `src/themes/` that overrides the variables at the top of `src/styles.css`,
  plus an entry in `src/themes.js`. Preview with `tools/deck-harness.html?theme=pond`.
- **Layout:** turn the widget area on or off, put it on the left or right, set
  its width, set the default grid, and choose which display the deck uses.
- **Widgets only:** set Layout → Buttons → Hide (`"layout": { "buttons": false }`)
  and the widgets fill the screen. ▦ in the widget bar brings the buttons up
  (with just the top widget above them); ✕ or a minute without touching them
  puts them away.
- **Portrait:** rotate the touchscreen and the deck follows within a couple of
  seconds — it re-places itself whenever the monitor layout changes, and when
  the window is taller than wide the widgets sit above (or below) the buttons.
  Their height is `layout.widgetHeight` (default 40%; Settings shows a
  "Widget height" slider while the deck's display is portrait). Preview:
  `tools/deck-harness.html` at 720×1280 or 1080×1920, with
  `?fg=League%20of%20Legends.exe` to show the League profile.
- **Widgets:** one widget is pinned at the top (by default "Time, date &
  weather"). Below it are pages of widgets: swipe left or right, or tap the
  dots. The weather location is shared by every weather widget.
- **Profiles** are tied to apps by `.exe` name. When one of those apps is in
  front, the deck can swipe to that app's widget page (`show`) and flip the
  buttons to a page (`page`). It stays until that app closes, even if you
  alt-tab, then swipes back (unless you swiped yourself meanwhile).
- **Advanced:** OBS connection overrides, and opening `config.json`.

### Arrange mode (on the deck)

Tap **✥** in the deck's top bar. The buttons wiggle. Drag one onto another slot
to move or swap it, or onto a page tab to move it to that page. Tap a button to
open it in Settings. Tap **Done** when you're finished. Arrange mode also turns
itself off after 45 seconds without a touch. Changes save immediately.

Everything lives in `%APPDATA%\com.local.touchdeck\config.json`. Hand edits
work too, and the deck reloads when the file changes.

## Widgets

| type | what it shows |
|---|---|
| `now` | The usual top widget: big clock and date with the current weather under it. Options: `seconds`, `hour12`, `details`. |
| `forecast` | The next hours and the next 7 days with a temperature-range bar per day. Options: `hours`, `days`. |
| `clock` | Big clock and date. |
| `weather` | Current conditions, today's high/low, wind, humidity, rain chance, sunrise/sunset and the next few hours, from Open-Meteo (free, no account). Option: `hours`. Refreshes every 10 minutes. The weather widgets share one fetch and `widgets.location` (`place`, `latitude`, `longitude`, `fahrenheit`; defaults to American Fork, UT). |
| `discord` | Your current Discord voice channel: everyone in it (a ring lights up while they talk, a glow when they've just joined, mute/deafen badges) and the channel's text chat, live, with join/leave lines. Option `channel`: a text channel ID to show instead of the voice channel's own chat; `chat: false` hides the chat. Needs the Discord setup below. |
| `league` | League of Legends live match: game clock, team kills, your champion/KDA/CS/gold/kill participation/vision, dragon and baron respawn timers with each team's drakes, grubs, heralds and barons, inhibitor timers (Summoner's Rift only), both teams with levels, KDA, CS, items, item-gold lead and respawn countdowns. Data comes from the game's local Live Client Data API (`https://127.0.0.1:2999`), which only answers once a match has loaded. Champion and item art comes from Riot's Data Dragon CDN. Respawn durations are options, in case a patch changes them. |

```jsonc
"widgets": {
  "location": { "place": "American Fork, UT", "latitude": 40.3769, "longitude": -111.7958 },
  "top": { "type": "now" },
  "topHeight": 38,                   // % of the widget area; the pages get the rest
  "pages": [{ "type": "forecast" }, { "type": "league" }]
},
"profiles": [{ "name": "League of Legends", "match": ["League of Legends.exe"], "show": "league", "page": "League" }]
```

Older configs that listed widgets per profile are converted on load (`src/model.js`).

### Discord setup (once)

The Discord widget uses the Discord app's local RPC (`\\.\pipe\discord-ipc-0`),
which Discord only opens to an app you register yourself:

1. At https://discord.com/developers/applications click **New Application**.
2. Under **OAuth2**, add the redirect `http://localhost` and save.
3. Put the **Client ID** and **Client Secret** in Settings → Widgets & profiles → Discord
   (stored as `"discord": { "clientId", "clientSecret" }` in config.json) and save.
4. Tap **Connect** on the deck's Discord page and click **Authorize** in Discord.

The token is kept in `discord-token.json` next to config.json and refreshed
automatically. TouchDeck only connects while a Discord widget is in use, and
only reads (scopes `rpc` and `messages.read`). Preview without Discord:
`tools/deck-harness.html?discord=1` (mock data from `tools/discord-mock.json`).

New widget types go in `src/widgets.js`. Each one declares `title`,
`description`, `defaults`, `fields` (for the settings editor) and
`create(host, options, { invoke })`.

```jsonc
{
  "display": "auto",                 // or e.g. "\\\\.\\DISPLAY2"
  "grid": { "columns": 5, "rows": 3 },
  "obs": { "enabled": true },        // optional "port" / "password" overrides
  "pages": [
    { "name": "General", "columns": 5, "rows": 3,   // per-page grid is optional
      "buttons": [ { "label": "Mic", "icon": "🎙️", "color": "#5865F2", "action": { ... } }, null ] }
  ]
}
```

`null` leaves a slot empty. Buttons fill the grid left to right, top to bottom.
Optional button fields: `"image": "name.png"` (a file in the icons folder,
which replaces `icon`), `"imageMode": "fill"` (default is icon-sized) and
`"hideLabel": true`.

### Action types

| type | fields | what it does |
|---|---|---|
| `keys` | `keys`: `"ctrl+shift+m"` or a list `["q","w","e"]`; optional `hold` (ms, default 40), `delay` (ms between combos, default 60) | Presses keys in the foreground window (your game). |
| `hold` | `keys` | Holds the keys down for as long as your finger is on the button (push-to-talk). |
| `text` | `text` | Types text (for chat boxes). |
| `launch` | `target` (exe, file, folder or URL; `%ENV%` vars ok), optional `args`, `cwd`, `focus` | Opens it. With `"focus": true`, an app that's already running is brought to the front instead (works with .exe targets, .lnk shortcuts and `--processStart X.exe`). |
| `obs` | `request`, optional `data` | Any [OBS WebSocket v5 request](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md#requests). |
| `page` | `page` (name or index) | Switches page. |
| `multi` | `steps` (list of actions), optional `delay` | Runs steps in order. |
| `wait` | `ms` | A pause, inside a macro. |

Key names: `a`–`z`, `0`–`9`, `f1`–`f24`, `numpad0`–`numpad9`, `ctrl`, `shift`,
`alt`, `win`, `rctrl`, `rshift`, `ralt`, `space`, `enter`, `esc`, `tab`,
`backspace`, `delete`, `insert`, `home`, `end`, `pageup`, `pagedown`, `up`,
`down`, `left`, `right`, `capslock`, `printscreen`, `pause`, `minus`, `equals`,
`comma`, `period`, `slash`, `semicolon`, `quote`, `backslash`, `bracketleft`,
`bracketright`, `grave`, `multiply`, `add`, `subtract`, `decimal`, `divide`,
`volumeup`, `volumedown`, `volumemute`, `playpause`, `nexttrack`, `prevtrack`,
`mediastop`.

Keys are sent as hardware scan codes, which games using raw input or
DirectInput read correctly.

## Discord

Discord has no local API for mute or deafen, so the deck uses keys no game uses
(F13–F15). In Discord: **Settings → Keybinds → Add a Keybind → Toggle Mute →
Record keybind**, then tap the deck's **Mic** button. The deck doesn't steal
focus, so Discord records the F13 it sends. Do the same for **Toggle Deafen**
with **Deafen** (F14). For push-to-talk, set **Voice & Video → Input Mode →
Push to Talk** and record the shortcut by holding **Push to talk** (F15).

## OBS

In OBS: **Tools → WebSocket Server Settings → Enable WebSocket server**. The
deck reads the port and password from OBS's own settings, so there is nothing
to copy. The OBS pill in the header turns green when it's connected. Record and
stream buttons glow with REC or LIVE while active, scene buttons glow for the
current scene, and mute buttons glow while muted.

The scene names (`Game`, `BRB`) and the input name (`Mic/Aux`) in the default
config are placeholders. Change them to match your OBS.

## Notes

- Keep games in **Borderless / Windowed Fullscreen**. Exclusive fullscreen can
  minimize when another monitor redraws.
- Windows blocks keystrokes into apps running **as administrator** unless
  TouchDeck runs as administrator too. The deck shows an error when that
  happens.
- Apps you launch from the deck may open behind your game, because Windows
  won't let a background app steal focus.

## Building

Needs Rust (MSVC), Node, and the VS Build Tools.

```powershell
npm install
npm run tauri build -- --no-bundle
```

`src-tauri/.cargo/config.toml` sends build output to a short path, because this
project's folder path is long enough to break the MSVC linker. If you move the
project, you can delete that file.

The installed copy that auto-starts is
`%LOCALAPPDATA%\Programs\TouchDeck\TouchDeck.exe`. After rebuilding, quit
TouchDeck from the tray and copy the new exe over it.

Test tools:

- `tools/focus-test.ps1` injects real touch events onto the deck and checks
  that the foreground window doesn't change.
- `tools/key-sink.ps1` is a stand-in "game" window that logs the keys it
  receives. It takes focus, so don't run it while you're playing.
- `tools/league-mock.json` is sample match data. Set
  `TOUCHDECK_LEAGUE_MOCK=<path>` before starting TouchDeck to use it instead
  of the live game.
- `tools/settings-harness.html` loads the settings UI in a normal browser with
  the Tauri backend stubbed out. Serve the project folder over HTTP to use it.
