# 2ndScreen

A full-screen macro pad for a touchscreen second monitor. Tapping it **never
takes focus from your game**: the window is a Win32 "no-activate" tool window,
so the game stays in the foreground and receives the keystrokes the deck sends.

Install it with `2ndScreen_<version>_x64-setup.exe` from the
[Releases page](https://github.com/gcole14/2ndScreen/releases) (per-user,
no admin prompt). It covers the first non-primary display, stays on top, and
has a tray icon (Edit buttons / Reload & re-place / Quit). The installed copy
starts with Windows; turn that off in Settings → Advanced.

**Updates.** 2ndScreen checks for a new release shortly after it starts and
every few hours after that. When one is out, a banner on the deck says
"2ndScreen x.y.z is ready". Tap **Update & restart**: it downloads the
installer, checks its signature, closes, installs, and reopens by itself
(a small progress window shows on your main screen). **Later** hides the
banner for four hours. Nothing installs unless you tap it. Settings →
Advanced shows your version, and has **Check for updates**.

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
  copied into `%APPDATA%\com.local.2ndscreen\icons`, so the original file can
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
- **App plugins:** another app on the PC can add itself as a widget page,
  showing its own window there (for example a game companion). It installs a
  small file into `%APPDATA%\com.local.2ndscreen\plugins`, and you add the page
  in Settings like any other widget. While the app isn't running the page
  shows an **Open** button. 2ndScreen only places and shows the app's window;
  touching it never takes focus from your game. How to write one: [PLUGINS.md](PLUGINS.md).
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

Everything lives in `%APPDATA%\com.local.2ndscreen\config.json`. Hand edits
work too, and the deck reloads when the file changes.

2ndScreen used to be called TouchDeck. On its first start it copies your
config, custom icons and Discord sign-in from the old
`%APPDATA%\com.local.touchdeck` folder, and leaves that folder alone.

## Widgets

| type | what it shows |
|---|---|
| `now` | The usual top widget: big clock and date with the current weather under it. Options: `seconds`, `hour12`, `details`. |
| `forecast` | The next hours and the next 7 days with a temperature-range bar per day. Options: `hours`, `days`. |
| `clock` | Big clock and date. |
| `weather` | Current conditions, today's high/low, wind, humidity, rain chance, sunrise/sunset and the next few hours, from Open-Meteo (free, no account). Option: `hours`. Refreshes every 10 minutes. The weather widgets share one fetch and `widgets.location` (`place`, `latitude`, `longitude`, `fahrenheit`; defaults to American Fork, UT). |
| `discord` | Your current Discord voice channel: everyone in it (a ring lights up while they talk, a glow when they've just joined, mute/deafen badges) and chat, live, with join/leave lines. Option `channels`: text channels to show as well, e.g. `#general` in several servers (`[{ "id": "…", "name": "general", "guild": "My Server" }]`; Settings has a server/channel picker). Tabs above the chat flip between them, with unread counts. `chat: false` hides the chat; `compose: false` hides the message box. Needs the Discord setup below. |
| `league` | League of Legends live match: game clock, team kills, your champion/KDA/CS/gold/kill participation/vision, dragon and baron respawn timers with each team's drakes, grubs, heralds and barons, inhibitor timers (Summoner's Rift only), both teams with levels, KDA, CS, items, item-gold lead and respawn countdowns. Data comes from the game's local Live Client Data API (`https://127.0.0.1:2999`), which only answers once a match has loaded. Champion and item art comes from Riot's Data Dragon CDN. Respawn durations are options, in case a patch changes them. |
| `t3` | T3 Code: your threads and what each is doing right now (the command it's running, the file it's editing, "Thinking"), with a running clock and checklist progress. A thread waiting on you (a question, a permission request, a secret) gets a pulsing card at the top; a finished one gets a ✓ (glowing until you tap it) with how long it took and its last line. Below: how much of your plan's limits is left for Claude, Codex and Antigravity (their session and weekly windows, with reset times). Tap a card to bring T3 Code to the front. Read-only, from T3 Code's own files in `%USERPROFILE%\.t3` (limits are as fresh as T3 Code last fetched them). Options: `recentHours` (12), `maxThreads` (4), `usage` (true), `providers` ("Claude, Codex, Antigravity"; comma-separated, shown in that order, `*` for every provider T3 Code tracks). |
| `browser` | A small web browser: back/forward/reload, a bar for an address or a search (typed with your keyboard, like the Discord box), quick links, and the page below it, scrolled and clicked by touch. Tap ⌨ to type into the page itself (a search box, a login); tap it again or touch anything else and your game gets the keyboard back. Ads and trackers are blocked by the bundled [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home) (GPL-3.0, unmodified; its license is in the bundled folder). Settings → Widgets & profiles → **Web browser** sets the home page, search engine (Google by default; DuckDuckGo, Bing, Brave, Startpage, Kagi, Ecosia, Perplexity or a custom one), quick links, page zoom, and has a full-size sign-in window for your accounts and "Sign out of everything" (stored as `config.browser`). The page is a separate borderless WebView2 window laid exactly over the widget (`src-tauri/src/browser.rs`) with its own profile in `%LOCALAPPDATA%\com.local.2ndscreen\browser`, hidden whenever the widget isn't fully on screen; swipe on the bar to change widget pages. Pages can't call 2ndScreen's commands, and the app's own `*.localhost` addresses are refused (`tools/ipc-probe.html` checks this). New-tab links open in place. |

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
automatically. 2ndScreen only connects while a Discord widget is in use
(scopes `rpc` and `messages.read`).

**Sending messages.** Tap the message box under the chat and type on your
keyboard. While the box is active the deck takes keyboard focus (it normally
never does), so your game stops getting keys until you press **Enter** to
send, **Esc**, or touch anything else on the deck.

Discord's local API can read chat but can't post, so on Enter 2ndScreen asks
Discord to open that channel, brings Discord to the front for about half a
second, types the message and presses Enter **as you**, then puts your game
back in front and returns Discord to how it was (minimized, or closed to the
tray). It checks that Discord is in front before every keystroke batch, so a
message is never typed into the game; if Discord doesn't come forward, the
message stays in the box and the deck says why. Keep games in borderless
mode for this (exclusive fullscreen may minimize when Discord appears). If
the message ends in a half-finished `:emoji` or `@mention`, Discord's
autocomplete may take the Enter instead of sending. Preview without Discord:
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
  2ndScreen runs as administrator too. The deck shows an error when that
  happens.
- Apps you launch from the deck may open behind your game, because Windows
  won't let a background app steal focus.

## Building

Needs Rust (MSVC), Node, and the VS Build Tools.

```powershell
npm install
npm run adblock   # the browser widget's ad blocker (pinned version, hash-checked)
npm run tauri build -- --no-bundle
```

That builds `src-tauri/target/release/2ndScreen.exe`, for trying changes
locally. It doesn't check for updates (only signed release builds do).

If the MSVC linker fails with a path-length error, point Cargo at a short
output folder in `src-tauri/.cargo/config.toml`:
`[build]` / `target-dir = "C:/tdbuild"`.

### Releasing updates

Releases are built and signed by GitHub Actions
(`.github/workflows/release.yml`) and published on the repo's Releases page
with `latest.json`, which is what running copies read
(`plugins.updater.endpoints` in `tauri.conf.json`). The repo has to stay
public for that URL to work without a login.

**One-time setup: a signing key.** Updates are only installed if they're
signed with your key, so a tampered download is refused.

```powershell
npx tauri signer generate -w "$env:USERPROFILE\.tauri\2ndscreen.key"
```

Pick a password when asked. Then:

1. Put the contents of `2ndscreen.key.pub` in `tauri.conf.json` →
   `plugins.updater.pubkey`, and commit it. (The public half is safe to
   publish.)
2. Add the private key and password as repository secrets:
   ```powershell
   Get-Content "$env:USERPROFILE\.tauri\2ndscreen.key" -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   ```
3. Back up `2ndscreen.key` and its password somewhere safe, and never commit
   them. If they're lost, installed copies can't accept updates any more;
   everyone would have to reinstall by hand from a release signed with a new
   key.

**Each release:**

```powershell
npm run release -- 0.2.0      # sets the version everywhere, commits, tags v0.2.0
git push origin HEAD v0.2.0   # GitHub builds, signs and publishes it
```

Versions must go up: copies only offer an update when the release's version
is higher than their own. The workflow refuses a tag that doesn't match the
version in `tauri.conf.json`. About 10–15 minutes after the push, the release
appears and running copies show the banner at their next check (within six
hours, or right away from Settings → Advanced → Check for updates).

Test tools:

- `tools/focus-test.ps1` injects real touch events onto the deck and checks
  that the foreground window doesn't change.
- `tools/key-sink.ps1` is a stand-in "game" window that logs the keys it
  receives. It takes focus, so don't run it while you're playing.
- `tools/league-mock.json` is sample match data. Set
  `SECONDSCREEN_LEAGUE_MOCK=<path>` before starting 2ndScreen to use it instead
  of the live game.
- `tools/deck-harness.html?update=1` shows the update banner (`?update=fail`
  shows a failed install).
- `tools/settings-harness.html` loads the settings UI in a normal browser with
  the Tauri backend stubbed out. Serve the project folder over HTTP to use it.
