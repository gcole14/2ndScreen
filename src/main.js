// 2ndScreen deck window: widget area + pages of buttons from config.json.
// Keystrokes are sent by the Rust side to the foreground window (your
// game); this window never takes focus.

import { createObs, obsLiveState } from "./obs.js";
import { WIDGETS, loadPlugins } from "./widgets.js";
import { enableDrag } from "./drag.js";
import { iconUrl, renderIcon } from "./icons.js";
import { THEMES } from "./themes.js";
import { migrateWidgets, widgetOptions } from "./model.js";
import { createDiscord } from "./discord.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const $ = (id) => document.getElementById(id);
const discord = createDiscord(invoke, listen);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let config = null;
let pageIndex = 0;
let currentPageName = null;

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

// ---------------------------------------------------------------- toast
let toastTimer;
function toast(msg, kind = "error") {
  const t = $("toast");
  t.textContent = msg;
  t.className = `show ${kind === "info" ? "info" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), kind === "info" ? 2200 : 4500);
}

// ---------------------------------------------------------------- OBS
const obs = createObs(
  invoke,
  () => { renderStatus(); renderStates(); },
  () => (config?.pages ?? []).flatMap((p) => (p.buttons ?? [])
    .map((b) => b?.action)
    .filter((a) => a?.type === "obs" && /InputMute/.test(a.request) && a.data?.inputName)
    .map((a) => a.data.inputName)),
);

// ---------------------------------------------------------------- actions
function findPage(ref) {
  return typeof ref === "number"
    ? ref
    : config.pages.findIndex((p) => p.name?.toLowerCase() === String(ref).toLowerCase());
}

async function runAction(action) {
  if (!action) return;
  switch (action.type) {
    case "keys": {
      const keys = Array.isArray(action.keys) ? action.keys : [action.keys];
      return invoke("send_keys", { keys, hold: action.hold, delay: action.delay });
    }
    case "text":
      return invoke("type_text", { text: action.text ?? "" });
    case "launch":
      return invoke("launch", { target: action.target, args: action.args || null, cwd: action.cwd || null, focus: !!action.focus });
    case "obs":
      return obs.call(action.request, action.data);
    case "page": {
      const i = findPage(action.page);
      if (i < 0 || i >= config.pages.length) throw new Error(`No page called "${action.page}"`);
      return showPage(i);
    }
    case "multi":
      for (const [i, step] of (action.steps ?? []).entries()) {
        if (i > 0) await sleep(action.delay ?? 100);
        await runAction(step);
      }
      return;
    case "wait":
      return sleep(action.ms ?? 0);
    case "hold":
      throw new Error("Hold actions only work as a whole button");
    default:
      throw new Error(`Unknown action type "${action.type}"`);
  }
}

// ---------------------------------------------------------------- buttons
function renderTabs() {
  $("tabs").replaceChildren(...config.pages.map((p, i) => {
    const b = document.createElement("button");
    b.className = "tab" + (i === pageIndex ? " on" : "");
    b.textContent = p.name ?? `Page ${i + 1}`;
    b.dataset.drop = "page";
    b.dataset.page = i;
    b.addEventListener("pointerdown", (e) => { e.preventDefault(); manualPage = true; showPage(i); });
    return b;
  }));
}

function makeKey(btn, index) {
  const el = document.createElement("button");
  const fill = btn.image && btn.imageMode === "fill";
  el.className = "key" + (fill ? " fill" : "") + (btn.hideLabel ? " nolabel" : "");
  el.style.setProperty("--c", btn.color || "#37474f");
  if (fill) el.style.setProperty("--img", `url("${iconUrl(btn.image)}")`);
  el.dataset.drag = "";
  el.dataset.drop = "slot";
  el.dataset.index = index;
  const icon = document.createElement("span");
  icon.className = "icon";
  if (!fill) renderIcon(icon, btn);
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = btn.hideLabel ? "" : (btn.label ?? "");
  const badge = document.createElement("span");
  badge.className = "badge";
  el.append(badge, icon, label);
  el._action = btn.action;

  const fail = (err) => {
    el.classList.remove("err");
    void el.offsetWidth;
    el.classList.add("err");
    setTimeout(() => el.classList.remove("err"), 900);
    toast(`${btn.label ?? "Button"}: ${err?.message ?? err}`);
  };

  const isHold = btn.action?.type === "hold";
  let holding = false;
  const release = () => {
    el.classList.remove("pressed");
    if (isHold && holding) {
      holding = false;
      el.classList.remove("active");
      invoke("key_up", { keys: btn.action.keys }).catch(fail);
    }
  };

  el.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (arranging) return; // Arrange mode: drag.js handles it
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    el.classList.add("pressed");
    if (isHold) {
      holding = true;
      el.classList.add("active");
      invoke("key_down", { keys: btn.action.keys }).catch((err) => { holding = false; el.classList.remove("active"); fail(err); });
    } else {
      if (btn.action?.type === "page") manualPage = true;
      runAction(btn.action).catch(fail);
    }
  });
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);
  el.addEventListener("lostpointercapture", release);
  return el;
}

function showPage(i) {
  pageIndex = Math.max(0, Math.min(i, config.pages.length - 1));
  currentPageName = config.pages[pageIndex]?.name ?? null;
  store.set("page", currentPageName ?? "");
  const page = config.pages[pageIndex];
  const cols = Math.max(1, page.columns ?? config.grid?.columns ?? 4);
  const buttons = page.buttons ?? [];
  const rows = Math.max(1, page.rows ?? config.grid?.rows ?? 4);
  const grid = $("grid");
  grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  const cells = [];
  for (let k = 0; k < cols * rows; k++) {
    const btn = buttons[k];
    if (btn) cells.push(makeKey(btn, k));
    else {
      const s = document.createElement("div");
      s.className = "slot";
      s.dataset.drop = "slot";
      s.dataset.index = k;
      cells.push(s);
    }
  }
  grid.replaceChildren(...cells);
  renderTabs();
  renderStates();
}

function renderStates() {
  for (const el of document.querySelectorAll(".key")) {
    const a = el._action;
    if (a?.type === "hold") continue;
    el.classList.toggle("dim", a?.type === "obs" && !obs.connected);
    const st = obsLiveState(obs, a);
    const badge = el.querySelector(".badge");
    if (st) {
      el.classList.toggle("active", !!st.on && obs.connected);
      badge.textContent = st.badge ?? "";
      badge.classList.toggle("live", !!st.live);
    }
  }
}

function renderStatus() {
  const usesObs = config?.pages?.some((p) => p.buttons?.some((b) => b?.action?.type === "obs"));
  const pill = $("obs");
  pill.hidden = !usesObs || obs.settings?.enabled === false;
  pill.classList.toggle("ok", obs.connected);
}

// ---------------------------------------------------------------- arrange mode
// Tap ✥ to rearrange buttons with your finger: drag onto another slot to
// move or swap, or onto a page tab to send it to that page. Tapping a button
// in this mode opens it in Settings. Leaves itself after 45 s idle.
let arranging = false;
let arrangeTimer = null;
let selfSave = false;

function setArrange(on) {
  arranging = on;
  document.body.classList.toggle("arranging", on);
  $("arrange").textContent = on ? "Done" : "✥";
  $("arrange").classList.toggle("on", on);
  $("arrange").title = on ? "Finish arranging" : "Arrange buttons";
  clearTimeout(arrangeTimer);
  if (on) arrangeTimer = setTimeout(() => setArrange(false), 45000);
}

function pageDims(p) {
  return {
    cols: Math.max(1, p.columns ?? config.grid?.columns ?? 4),
    rows: Math.max(1, p.rows ?? config.grid?.rows ?? 4),
  };
}

async function saveFromDeck() {
  for (const p of config.pages) {
    while (p.buttons?.length && p.buttons[p.buttons.length - 1] == null) p.buttons.pop();
  }
  selfSave = true;
  try {
    await invoke("save_config", { config });
  } catch (e) {
    selfSave = false;
    toast(`Couldn't save: ${e}`);
  }
}

enableDrag($("app"), {
  item: ".key",
  enabled: () => arranging,
  onTap: (el) => {
    invoke("open_settings", { page: pageIndex, slot: +el.dataset.index }).catch((e) => toast(String(e)));
  },
  onDrop: (src, target) => {
    const page = config.pages[pageIndex];
    page.buttons ??= [];
    const from = +src.dataset.index;
    if (target.dataset.drop === "slot") {
      const to = +target.dataset.index;
      while (page.buttons.length <= Math.max(from, to)) page.buttons.push(null);
      [page.buttons[from], page.buttons[to]] = [page.buttons[to], page.buttons[from]];
    } else if (target.dataset.drop === "page") {
      const dest = config.pages[+target.dataset.page];
      if (!dest || dest === page) return;
      dest.buttons ??= [];
      const { cols, rows } = pageDims(dest);
      let free = -1;
      for (let k = 0; k < cols * rows; k++) if (!dest.buttons[k]) { free = k; break; }
      if (free < 0) return toast(`"${dest.name}" is full`);
      while (dest.buttons.length <= free) dest.buttons.push(null);
      dest.buttons[free] = page.buttons[from];
      page.buttons[from] = null;
      toast(`Moved to ${dest.name}`, "info");
    }
    showPage(pageIndex);
    saveFromDeck();
  },
});

$("arrange").addEventListener("pointerdown", (e) => { e.preventDefault(); setArrange(!arranging); });
document.addEventListener("pointerdown", () => {
  if (!arranging) return;
  clearTimeout(arrangeTimer);
  arrangeTimer = setTimeout(() => setArrange(false), 45000);
}, true);

// ---------------------------------------------------------------- widgets & profiles
// Profiles follow the app in front: the last app you were in that has a
// profile, falling back to the default profile when that app closes. A
// profile can flip the button page and jump the widget pages ("show").
let profile = null;        // active profile object
let profilePid = null;     // pid of the app that activated it
let pageBeforeAuto = null; // page to return to when the app closes
let manualPage = false;    // user picked a page since the auto switch
let mounted = [];

const profiles = () => config?.profiles ?? [];
const defaultProfile = () => profiles().find((p) => !(p.match?.length)) ?? profiles()[0] ?? null;
const matchProfile = (exe) =>
  profiles().find((p) => (p.match ?? []).some((m) => m.trim().toLowerCase() === exe.toLowerCase()));

// The widget area is a pinned top widget (#wtop) plus swipeable pages
// (#wpages). Widgets are only re-created when their config actually changes,
// so saving unrelated settings doesn't reset the weather or the swipe position.
let mountedKey = null;
let swipeIdx = Math.max(0, +(store.get("swipe") ?? 0) || 0);
let jumpBack = null;          // swipe page to return to when the app's profile ends
let swipedSinceJump = false;  // the user swiped after an automatic jump
const pagesCfg = () => config?.widgets?.pages ?? [];

function mountOne(host, w) {
  host.dataset.type = w?.type ?? "";
  host.replaceChildren();
  const type = WIDGETS[w?.type];
  if (!type) { host.textContent = `Unknown widget "${w?.type}"`; return; }
  try {
    mounted.push(type.create(host, widgetOptions(type, w, config.widgets.location), { invoke, discord, browser: config.browser }));
  } catch (e) {
    host.textContent = `${type.title}: ${e?.message ?? e}`;
  }
}

function mountWidgets() {
  const key = JSON.stringify([config.widgets, config.browser, Object.keys(WIDGETS).filter((k) => k.startsWith("plugin:")).map((k) => WIDGETS[k].plugin)]);
  if (key === mountedKey) return;
  mountedKey = key;
  for (const m of mounted) try { m.destroy?.(); } catch { /* ignore */ }
  mounted = [];
  const top = $("wtop");
  top.className = "widget";
  mountOne(top, config.widgets.top);
  const track = $("wtrack"), dots = $("wdots");
  track.replaceChildren();
  dots.replaceChildren();
  pagesCfg().forEach((w, i) => {
    const host = document.createElement("div");
    host.className = "widget wpage";
    track.append(host);
    mountOne(host, w);
    const dot = document.createElement("button");
    dot.title = WIDGETS[w.type]?.title ?? w.type;
    const accent = WIDGETS[w.type]?.plugin?.accent;
    if (accent) dot.style.setProperty("--dot-on", accent);
    dot.addEventListener("pointerdown", (e) => { e.preventDefault(); swipedSinceJump = true; setSwipe(i); });
    dots.append(dot);
  });
  $("wpages").hidden = pagesCfg().length === 0;
  dots.hidden = pagesCfg().length < 2;
  setSwipe(swipeIdx, false);
}

// remember=false for automatic jumps, so a restart opens the page you picked.
function setSwipe(i, animate = true, remember = true) {
  const n = pagesCfg().length;
  swipeIdx = Math.max(0, Math.min(n - 1, i));
  const track = $("wtrack");
  track.style.transition = animate ? "" : "none";
  track.style.transform = `translateX(calc(${-swipeIdx} * (100% + var(--page-gap))))`;
  [...$("wdots").children].forEach((d, k) => d.classList.toggle("on", k === swipeIdx));
  if (remember) store.set("swipe", String(swipeIdx));
}

// Swipe left/right through the pages (touch or mouse).
(() => {
  const el = $("wpages"), track = $("wtrack");
  let s = null;
  el.addEventListener("pointerdown", (e) => {
    if (arranging || pagesCfg().length < 2) return;
    s = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, drag: false };
  });
  el.addEventListener("pointermove", (e) => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (!s.drag) {
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy)) return;
      s.drag = true;
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      track.style.transition = "none";
    }
    const last = pagesCfg().length - 1;
    const off = (swipeIdx === 0 && dx > 0) || (swipeIdx === last && dx < 0) ? dx / 3 : dx; // rubber-band at the ends
    track.style.transform = `translateX(calc(${-swipeIdx} * (100% + var(--page-gap)) + ${off}px))`;
  });
  const end = (e) => {
    if (!s || e.pointerId !== s.id) return;
    const { drag, x, t } = s;
    s = null;
    if (!drag) return;
    const dx = e.clientX - x, fast = Math.abs(dx) / (performance.now() - t) > 0.5;
    const far = el.clientWidth * 0.18;
    let i = swipeIdx;
    if (dx < -far || (fast && dx < -30)) i++;
    else if (dx > far || (fast && dx > 30)) i--;
    if (i !== swipeIdx) swipedSinceJump = true;
    setSwipe(i);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
})();

function setProfile(p, { auto = false } = {}) {
  const changed = p?.name !== profile?.name;
  profile = p;
  if (!changed) return;
  $("profileIcon").textContent = profile?.icon ?? "";
  $("profileName").textContent = profile?.name ?? "";
  if (!auto || !config) return;
  // Jump the swipe pages to this app's widget (and back again afterwards).
  if (p?.show && p !== defaultProfile()) {
    const i = pagesCfg().findIndex((w) => w.type === p.show);
    if (i >= 0 && i !== swipeIdx) {
      jumpBack ??= swipeIdx;
      swipedSinceJump = false;
      setSwipe(i, true, false);
    }
  } else if (jumpBack != null) {
    if (!swipedSinceJump) setSwipe(jumpBack, true, false);
    jumpBack = null;
  }
  if (p?.page != null && p !== defaultProfile()) {
    const i = findPage(p.page);
    if (i >= 0 && i !== pageIndex) {
      pageBeforeAuto = pageIndex;
      manualPage = false;
      showPage(i);
    }
  } else if (pageBeforeAuto != null && !manualPage) {
    showPage(pageBeforeAuto);
    pageBeforeAuto = null;
  }
}

function onForeground(w) {
  if (!w || !config) return;
  const p = matchProfile(w.exe);
  if (p) {
    profilePid = w.pid;
    setProfile(p, { auto: true });
  }
}

setInterval(async () => {
  if (profilePid == null || profile === defaultProfile()) return;
  if (!(await invoke("pid_alive", { pid: profilePid }))) {
    profilePid = null;
    setProfile(defaultProfile(), { auto: true });
  }
}, 3000);

// ---------------------------------------------------------------- layout & config
function applyLayout() {
  const L = config.layout ?? {};
  const theme = THEMES.some((t) => t.id === config.theme) ? config.theme : "default";
  document.documentElement.dataset.theme = theme;
  store.set("theme", theme);
  const on = L.widgets !== false;
  const portrait = portraitQuery.matches;
  // Landscape: widgets beside the buttons (width %). Portrait: above/below them (height %).
  const size = portrait
    ? Math.min(65, Math.max(20, L.widgetHeight ?? 40))
    : Math.min(75, Math.max(25, L.widgetWidth ?? 50));
  // Share of the widget area the pinned top widget takes (the swipe pages get the rest).
  $("widgets").style.setProperty("--top-share", Math.min(70, Math.max(20, config.widgets.topHeight ?? 38)));
  document.body.classList.toggle("clock-widget", on && ["now", "clock"].includes(config.widgets.top?.type));
  // layout.buttons === false: the widgets fill the screen and the buttons
  // only appear when "peeked" from the widget bar.
  const widgetsOnly = on && L.buttons === false && !peeking;
  document.body.classList.toggle("widgets-only", widgetsOnly);
  document.body.classList.toggle("peeking", on && L.buttons === false && peeking);
  $("deck").hidden = widgetsOnly;
  const split = widgetsOnly || !on ? "1fr" : L.widgetSide === "right" ? `1fr ${size}%` : `${size}% 1fr`;
  const app = $("app");
  $("widgets").hidden = !on;
  app.classList.toggle("right", L.widgetSide === "right");
  document.body.classList.toggle("portrait", portrait);
  app.style.gridTemplateColumns = portrait ? "1fr" : split;
  app.style.gridTemplateRows = portrait ? split : "";
}

// ---- buttons on demand (widgets-only layout) ----
// ▦ in the widget bar shows the buttons; ✕ or a minute without touching them
// goes back to widgets.
let peeking = false;
let peekTimer = null;
function setPeek(on) {
  peeking = on;
  clearTimeout(peekTimer);
  if (on) peekTimer = setTimeout(() => setPeek(false), 60000);
  else if (arranging) setArrange(false);
  if (config) applyLayout();
}
$("showButtons").addEventListener("pointerdown", (e) => { e.preventDefault(); setPeek(true); });
$("hideButtons").addEventListener("pointerdown", (e) => { e.preventDefault(); setPeek(false); });
$("deck").addEventListener("pointerdown", () => {
  if (!peeking) return;
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => setPeek(false), 60000);
}, true);

// Re-flow when the touchscreen is rotated (the window is re-placed and resized).
const portraitQuery = matchMedia("(orientation: portrait)");
portraitQuery.addEventListener("change", () => { if (config) applyLayout(); });

function showFatal(msg) {
  $("tabs").replaceChildren();
  const box = document.createElement("div");
  box.className = "fatal";
  box.textContent = `${msg}\n\nOpen Settings (⚙️) or fix config.json and save. The deck reloads automatically.`;
  $("grid").style.gridTemplateColumns = "1fr";
  $("grid").style.gridTemplateRows = "1fr";
  $("grid").replaceChildren(box);
}

const log = (msg) => invoke("deck_log", { msg }).catch(() => {});
let retryTimer = null;

async function loadConfig() {
  clearTimeout(retryTimer);
  try {
    config = await invoke("get_config");
    await loadPlugins(invoke);
    if (!Array.isArray(config.pages) || config.pages.length === 0) throw new Error("config.json needs a \"pages\" list with at least one page.");
    migrateWidgets(config);
  } catch (e) {
    config = null;
    const msg = String(e?.message ?? e);
    log(`config load failed: ${msg}`);
    // Right after Windows starts, the read can fail transiently; keep trying.
    retryTimer = setTimeout(loadConfig, 3000);
    return showFatal(msg);
  }
  applyLayout();
  mountWidgets();
  discord.configure(config, [config.widgets.top, ...pagesCfg()].some((w) => w?.type === "discord"));
  const saved = currentPageName ?? store.get("page");
  const i = config.pages.findIndex((p) => p.name === saved);
  showPage(i >= 0 ? i : Math.min(pageIndex, config.pages.length - 1));
  renderStatus();
  if (obs.connected) obs.refresh();

  // Re-resolve the active profile against the new config.
  const prevShow = profile?.show;
  const same = profiles().find((p) => p.name === profile?.name);
  profile = null;
  setProfile(same ?? defaultProfile());
  // The app in front got a different widget page in this edit (e.g. an app
  // plugin was just installed for it): swipe there now, not on its next start.
  if (same?.show && same.show !== prevShow && same !== defaultProfile()) {
    const i = pagesCfg().findIndex((w) => w.type === same.show);
    if (i >= 0 && i !== swipeIdx) {
      jumpBack ??= swipeIdx;
      swipedSinceJump = false;
      setSwipe(i, true, false);
    }
  }
}

// ---------------------------------------------------------------- updates
// A banner when a newer 2ndScreen is out (see src-tauri/src/update.rs).
// Nothing installs until it's tapped; then 2ndScreen closes, the installer
// runs, and the new version opens by itself.
const updateBar = document.createElement("div");
updateBar.id = "update";
updateBar.hidden = true;
document.body.append(updateBar);
let update = null;      // { version, current, notes }
let updateLater = null; // { version, until }: "Later" was tapped
let installing = false;

function renderUpdate(msg = null, error = false) {
  const later = updateLater && updateLater.version === update?.version && Date.now() < updateLater.until;
  updateBar.hidden = !update || (later && !installing && !error);
  if (updateBar.hidden) return;
  updateBar.classList.toggle("err", error);
  const text = msg ?? `2ndScreen ${update.version} is ready`;
  updateBar.innerHTML = `<span class="up-icon">⬆</span><span class="up-text"></span>
    ${installing ? "" : `<button class="up-go">${error ? "Try again" : "Update &amp; restart"}</button><button class="up-later">Later</button>`}`;
  updateBar.querySelector(".up-text").textContent = text;
}
updateBar.addEventListener("pointerdown", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  e.preventDefault();
  if (b.classList.contains("up-later")) {
    updateLater = { version: update.version, until: Date.now() + 4 * 3600_000 };
    return renderUpdate();
  }
  installing = true;
  renderUpdate("Downloading the update…");
  log(`update: installing ${update.version}`);
  try {
    await invoke("update_install");
  } catch (err) {
    installing = false;
    renderUpdate(String(err?.message ?? err), true);
  }
});
listen("update-available", (e) => { update = e.payload; if (!installing) renderUpdate(); });
listen("update-progress", (e) => {
  const { downloaded, total } = e.payload ?? {};
  renderUpdate(total ? `Downloading the update… ${Math.min(100, Math.round((downloaded / total) * 100))}%` : "Downloading the update…");
  if (total && downloaded >= total) renderUpdate("Installing… 2ndScreen will reopen in a moment");
});
invoke("app_info").then((i) => { if (i?.pending) { update = i.pending; renderUpdate(); } }).catch(() => {});

// ---------------------------------------------------------------- boot
function tickClock() {
  $("clock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

for (const ev of ["contextmenu", "selectstart", "dragstart", "gesturestart"]) {
  document.addEventListener(ev, (e) => e.preventDefault());
}
document.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

for (const id of ["gear", "gear2"]) {
  $(id).addEventListener("pointerdown", (e) => {
    e.preventDefault();
    invoke("open_settings").catch((err) => toast(String(err)));
  });
}

listen("config-changed", async () => {
  await loadConfig();
  if (config && !selfSave) toast("Settings applied", "info");
  selfSave = false;
});
listen("foreground", (e) => onForeground(e.payload));

tickClock();
setInterval(tickClock, 5000);
await loadConfig();
log(`deck ready: theme=${document.documentElement.dataset.theme} (config says ${config?.theme ?? "nothing"}), page=${config?.pages?.[pageIndex]?.name ?? "-"}`);
onForeground(await invoke("current_foreground").catch(() => null));
obs.start();
