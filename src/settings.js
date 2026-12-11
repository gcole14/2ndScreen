// 2ndScreen settings window: edits config.json. Saving writes the file and
// the deck reloads it immediately.

import { WIDGETS, loadPlugins, pluginProblems, LOCATION_FIELDS, WEATHER_DEFAULTS, SEARCH_ENGINES, BROWSER_DEFAULTS, parseLinks } from "./widgets.js";
import { migrateWidgets, widgetOptions } from "./model.js";
import { createObs } from "./obs.js";
import { enableDrag } from "./drag.js";
import { iconUrl, renderIcon } from "./icons.js";
import { THEMES } from "./themes.js";
import { chatChannels } from "./discord.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const dialog = window.__TAURI__.dialog;
const appWindow = window.__TAURI__.window.getCurrentWindow();

const $ = (id) => document.getElementById(id);
const clone = (x) => JSON.parse(JSON.stringify(x));

let cfg = null;        // working copy
let savedJson = "";    // last loaded/saved, to detect changes
let section = "buttons";
let sel = { page: 0, slot: 0 };
let selProfile = 0;
let openWindows = [];
let displays = [];
let obsLists = { scenes: [], inputs: [] };

const obs = createObs(invoke, async () => {
  if (obs.connected) obsLists = await obs.lists();
  refreshObsStatus();
});

// ------------------------------------------------------------------ DOM helper
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") {
      for (const [p, val] of Object.entries(v)) {
        if (p.startsWith("--")) el.style.setProperty(p, val);
        else el.style[p] = val;
      }
    }
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (["value", "checked", "disabled", "selected", "type", "min", "max", "step", "placeholder", "draggable", "title", "hidden"].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}
const field = (label, control, hint) =>
  h("label", { class: "field" }, h("span", { class: "flabel" }, label), control, hint && h("small", { class: "hint" }, hint));

function setOpt(obj, key, val) {
  if (val === "" || val == null || Number.isNaN(val)) delete obj[key];
  else obj[key] = val;
}

function text(get, set, opts = {}) {
  return h("input", {
    type: "text", value: get() ?? "", placeholder: opts.placeholder ?? "", list: opts.list,
    oninput: (e) => { set(e.target.value); touch(opts.rerender); },
  });
}
function num(get, set, opts = {}) {
  return h("input", {
    type: "number", value: get() ?? "", placeholder: opts.placeholder ?? "", min: opts.min, max: opts.max, step: "any",
    oninput: (e) => { set(e.target.value === "" ? undefined : Number(e.target.value)); touch(opts.rerender); },
  });
}
function check(get, set, label) {
  return h("label", { class: "check" },
    h("input", { type: "checkbox", checked: !!get(), onchange: (e) => { set(e.target.checked); touch(true); } }),
    label);
}
function choose(options, get, set, opts = {}) {
  const s = h("select", { onchange: (e) => { set(e.target.value); touch(opts.rerender ?? true); } },
    options.map(([v, l]) => h("option", { value: v, selected: String(get() ?? "") === String(v) }, l)));
  return s;
}

// ------------------------------------------------------------------ state
const isDirty = () => cfg && JSON.stringify(cfg) !== savedJson;

function touch(rerender = false) {
  const d = isDirty();
  $("dirty").hidden = !d;
  $("save").disabled = !d;
  $("revert").disabled = !d;
  if (rerender) render();
  else if (section === "buttons") renderPreview();
  else if (section === "layout") renderMini();
}

let toastTimer;
function toast(msg, err = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = `show${err ? " err" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), err ? 5000 : 2200);
}

// Live Discord connection state for the Widgets page (updated in place, so typing isn't interrupted).
let onDiscordStatus = null;
listen("discord-status", (e) => { if (dcStatusEl?.isConnected) onDiscordStatus?.(e.payload); });
let dcStatusEl = null;

async function load() {
  const c = await invoke("get_config");
  await loadPlugins(invoke);
  c.pages ??= [];
  c.profiles ??= [];
  c.layout ??= { widgets: true, widgetSide: "left", widgetWidth: 50 };
  c.grid ??= { columns: 4, rows: 4 };
  // Widgets used to be listed per profile; now there's one top widget plus swipe pages.
  migrateWidgets(c);
  for (const p of c.profiles) delete p.widgets;
  cfg = c;
  savedJson = JSON.stringify(cfg);
  sel.page = Math.min(sel.page, Math.max(0, cfg.pages.length - 1));
  selProfile = Math.min(selProfile, Math.max(0, cfg.profiles.length - 1));
  $("banner").hidden = true;
  touch(true);
}

async function save() {
  if (!isDirty()) return;
  // Drop trailing empty slots so the file stays tidy.
  for (const p of cfg.pages) {
    while (p.buttons?.length && p.buttons[p.buttons.length - 1] == null) p.buttons.pop();
  }
  try {
    await invoke("save_config", { config: cfg });
    savedJson = JSON.stringify(cfg);
    touch(true);
    toast("Saved. The deck has been updated.");
  } catch (e) {
    toast(`Couldn't save: ${e}`, true);
  }
}

// ------------------------------------------------------------------ render
/** Settings wears the deck's theme; picking a theme card previews it here too. */
function applyTheme() {
  const t = THEMES.some((x) => x.id === cfg?.theme) && cfg.theme !== "default" ? cfg.theme : null;
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  try { localStorage.setItem("theme", t ?? ""); } catch { /* ignore */ }
}

function render() {
  applyTheme();
  for (const b of document.querySelectorAll(".side button")) b.classList.toggle("on", b.dataset.section === section);
  const main = $("main");
  const scroll = main.scrollTop;
  const insp = document.querySelector(".inspector")?.scrollTop ?? 0;
  main.replaceChildren(
    section === "buttons" ? renderButtons()
      : section === "layout" ? renderLayout()
        : section === "widgets" ? renderWidgets()
          : renderAdvanced(),
  );
  main.scrollTop = scroll;
  const ni = document.querySelector(".inspector");
  if (ni) ni.scrollTop = insp;
}

// ================================================================== BUTTONS
const EMOJIS = "🎮 🕹️ ⚔️ 🛡️ 🏹 🔫 💣 🧨 🎯 🏆 🏅 🎖️ 💀 👑 🔥 ⚡ ❄️ 💧 🌪️ ⭐ 💎 💰 🪙 🛒 🎒 🗺️ 🧭 🏠 🚪 🔑 🎙️ 🎧 🔇 🔊 📢 💬 📞 📸 🎥 ⏺️ ⏯️ ⏪ ⏩ 📡 🖥️ 💻 ⌨️ 🖱️ 🗂️ 📁 📋 ✅ ❌ ⚙️ 🛠️ 🔁 ⬅️ ➡️ ⬆️ ⬇️ 😂 💃 🤝 🤐 🏳️ ☕ 🍕 🎵 ▶️ 🌙 ☀️".split(" ");
const SWATCHES = ["#5865F2", "#4752C4", "#1E5AA8", "#00695C", "#2E7D32", "#C89B3C", "#E65100", "#BF360C", "#B3261E", "#7B1F1F", "#8E24AA", "#6A1B9A", "#37474F", "#455A64", "#302E31"];

const ACTION_TYPES = [
  ["keys", "Press keys"],
  ["hold", "Hold keys (push-to-talk)"],
  ["text", "Type text"],
  ["launch", "Open app / file / website"],
  ["obs", "OBS"],
  ["page", "Switch button page"],
  ["multi", "Macro (several steps)"],
];
const STEP_TYPES = ACTION_TYPES.filter(([t]) => !["hold", "multi"].includes(t)).concat([["wait", "Wait"]]);

function newAction(type) {
  switch (type) {
    case "keys": return { type, keys: "" };
    case "hold": return { type, keys: "" };
    case "text": return { type, text: "" };
    case "launch": return { type, target: "" };
    case "obs": return { type, request: "ToggleRecord" };
    case "page": return { type, page: cfg.pages[0]?.name ?? 0 };
    case "multi": return { type, delay: 120, steps: [] };
    case "wait": return { type, ms: 500 };
  }
}

const page = () => cfg.pages[sel.page];
const dims = (p) => ({
  cols: Math.max(1, p?.columns ?? cfg.grid?.columns ?? 4),
  rows: Math.max(1, p?.rows ?? cfg.grid?.rows ?? 4),
});

function renderButtons() {
  if (!cfg.pages.length) {
    return h("div", {},
      h("h2", {}, "Buttons & pages"),
      h("p", { class: "lead" }, "You have no pages yet."),
      h("button", { class: "btn primary", onclick: () => { cfg.pages.push({ name: "General", buttons: [] }); touch(true); } }, "Add a page"));
  }
  const p = page();
  const tabs = h("div", { class: "ptabs" },
    cfg.pages.map((pg, i) => h("button", {
      class: `ptab${i === sel.page ? " on" : ""}`, "data-drop": "page", "data-page": i,
      title: i === sel.page ? "" : "Drop a button here to move it to this page",
      onclick: () => { sel = { page: i, slot: 0 }; render(); },
    }, pg.name || `Page ${i + 1}`)),
    h("button", {
      class: "ptab add", onclick: () => {
        cfg.pages.push({ name: `Page ${cfg.pages.length + 1}`, buttons: [] });
        sel = { page: cfg.pages.length - 1, slot: 0 };
        touch(true);
      },
    }, "＋ Add page"));

  const move = (d) => {
    const j = sel.page + d;
    if (j < 0 || j >= cfg.pages.length) return;
    [cfg.pages[sel.page], cfg.pages[j]] = [cfg.pages[j], cfg.pages[sel.page]];
    sel.page = j;
    touch(true);
  };
  const pagebar = h("div", { class: "pagebar" },
    field("Page name", text(() => p.name, (v) => {
      // keep "switch page" buttons and profiles pointing at the renamed page
      const old = p.name;
      p.name = v;
      renameRefs(old, v);
    })),
    field("Columns", num(() => p.columns, (v) => setOpt(p, "columns", v), { placeholder: String(cfg.grid?.columns ?? 4), min: 1, max: 8 })),
    field("Rows", num(() => p.rows, (v) => setOpt(p, "rows", v), { placeholder: String(cfg.grid?.rows ?? 4), min: 1, max: 8 })),
    h("div", { class: "row" },
      h("button", { class: "btn icon", title: "Move page left", onclick: () => move(-1) }, "◀"),
      h("button", { class: "btn icon", title: "Move page right", onclick: () => move(1) }, "▶"),
      h("button", {
        class: "btn", onclick: () => {
          const copy = clone(p);
          copy.name = `${p.name} copy`;
          cfg.pages.splice(sel.page + 1, 0, copy);
          sel.page++;
          touch(true);
        },
      }, "Duplicate"),
      h("button", {
        class: "btn danger", onclick: () => {
          if (!confirm(`Delete the page "${p.name}" and its ${(p.buttons ?? []).filter(Boolean).length} buttons?`)) return;
          cfg.pages.splice(sel.page, 1);
          sel = { page: Math.max(0, sel.page - 1), slot: 0 };
          touch(true);
        },
      }, "Delete page")));

  return h("div", {},
    h("h2", {}, "Buttons & pages"),
    h("p", { class: "lead" }, "Click a slot to edit it. Drag a button onto another slot to move or swap it, or onto a page tab to move it to that page. Drop an image file on this window to use it as the selected button's icon."),
    tabs, pagebar,
    h("div", { class: "editor" },
      h("div", {}, h("div", { id: "preview", class: "preview" }), h("div", { id: "pvwarn" })),
      h("div", { class: "inspector" }, renderInspector())));
}

function renameRefs(oldName, newName) {
  const walk = (a) => {
    if (!a) return;
    if (a.type === "page" && a.page === oldName) a.page = newName;
    if (a.type === "multi") a.steps?.forEach(walk);
  };
  for (const pg of cfg.pages) for (const b of pg.buttons ?? []) walk(b?.action);
  for (const pr of cfg.profiles ?? []) if (pr.page === oldName) pr.page = newName;
}

/** The display the deck is on (same rule as the app: by name, else first non-primary). */
function deckDisplay() {
  const want = cfg.display && cfg.display !== "auto" ? cfg.display : null;
  return displays.find((d) => want && d.name?.toLowerCase() === want.toLowerCase())
    ?? displays.find((d) => !d.primary) ?? displays[0] ?? { width: 1920, height: 1080 };
}
const isPortrait = () => deckDisplay().height > deckDisplay().width;
const widgetHeight = (L) => Math.min(65, Math.max(20, L.widgetHeight ?? 40));

function deckRatio() {
  const L = cfg.layout ?? {};
  const on = L.widgets !== false;
  const d = deckDisplay();
  const W = d.width - 32, H = d.height - 30; // minus the app's padding
  if (isPortrait()) {
    const h = on ? (H - 16) * (1 - widgetHeight(L) / 100) : H;
    return W / (h - 78); // minus the tab bar
  }
  const w = on ? (W - 16) * (1 - (L.widgetWidth ?? 50) / 100) : W;
  return w / (H - 78);
}

const typeLabel = (a) => ({ keys: "keys", hold: "hold", text: "text", launch: "open", obs: "obs", page: "page", multi: "macro" })[a?.type] ?? "";

function renderPreview() {
  const el = $("preview");
  if (!el) return;
  const p = page();
  const { cols, rows } = dims(p);
  p.buttons ??= [];
  el.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  el.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  // Same shape as the deck's button area, but never taller than the window.
  const r = deckRatio();
  el.style.aspectRatio = `${r}`;
  el.style.maxWidth = `calc((100vh - 250px) * ${r.toFixed(3)})`;
  const cells = [];
  for (let k = 0; k < cols * rows; k++) {
    const b = p.buttons[k];
    let cell;
    if (b) {
      const fill = b.image && b.imageMode === "fill";
      const icon = h("span", { class: "i" });
      if (!fill) renderIcon(icon, b);
      cell = h("button", { class: `pv${k === sel.slot ? " sel" : ""}${fill ? " fill" : ""}${b.hideLabel ? " nolabel" : ""}` },
        h("span", { class: "t" }, typeLabel(b.action)),
        icon, h("span", { class: "l" }, b.hideLabel ? "" : (b.label ?? "")));
      if (fill) cell.style.setProperty("--img", `url("${iconUrl(b.image)}")`);
      cell.dataset.drag = "";
    } else {
      cell = h("button", { class: `pv empty${k === sel.slot ? " sel" : ""}` }, "+");
    }
    cell.style.setProperty("--c", b?.color || "#37474f");
    cell.dataset.drop = "slot";
    cell.dataset.index = k;
    if (!b) cell.addEventListener("click", () => { sel.slot = k; render(); });
    cells.push(cell);
  }
  el.replaceChildren(...cells);
  const hidden = p.buttons.slice(cols * rows).filter(Boolean).length;
  $("pvwarn").replaceChildren(hidden ? h("div", { class: "warn" }, `⚠ ${hidden} button(s) on this page don't fit the ${cols}×${rows} grid and are hidden. Add rows or columns.`) : "");
}

function renderInspector() {
  queueMicrotask(renderPreview);
  const p = page();
  p.buttons ??= [];
  const b = p.buttons[sel.slot];
  if (!b) {
    const add = (action, label, icon) => () => {
      while (p.buttons.length <= sel.slot) p.buttons.push(null);
      p.buttons[sel.slot] = { label, icon, color: "#37474F", action };
      touch(true);
    };
    return h("div", { class: "card empty-slot" },
      h("div", { style: { fontSize: "34px" } }, "＋"),
      h("div", {}, `Empty slot ${sel.slot + 1}`),
      h("div", { class: "quick" },
        h("button", { class: "btn", onclick: add(newAction("keys"), "Key", "⌨️") }, "⌨️ Key press"),
        h("button", { class: "btn", onclick: add(newAction("hold"), "Hold", "📢") }, "📢 Hold key"),
        h("button", { class: "btn", onclick: add(newAction("launch"), "Open", "🚀") }, "🚀 Open app"),
        h("button", { class: "btn", onclick: add(newAction("obs"), "Record", "⏺️") }, "⏺️ OBS"),
        h("button", { class: "btn", onclick: add(newAction("multi"), "Macro", "⚡") }, "⚡ Macro"),
        h("button", { class: "btn", onclick: add(newAction("page"), "Page", "🗂️") }, "🗂️ Page switch")));
  }

  const iconInput = text(() => b.icon, (v) => { b.icon = v; renderIcon(iconBox, b); });
  const iconBox = h("div", { class: "icon-preview", style: { "--c": b.color || "#37474F" } });
  renderIcon(iconBox, b);
  const seg = (opts, get, set) => h("div", { class: "seg" }, opts.map(([v, l]) =>
    h("button", { class: get() === v ? "on" : "", onclick: () => { set(v); touch(true); } }, l)));
  const colorInput = h("input", { type: "color", value: b.color || "#37474F", oninput: (e) => { b.color = e.target.value; touch(); syncSwatches(); } });
  const swatchEls = SWATCHES.map((c) => h("button", {
    style: { background: c }, title: c,
    onclick: () => { b.color = c; colorInput.value = c; touch(); syncSwatches(); },
  }));
  const syncSwatches = () => {
    swatchEls.forEach((s, i) => s.classList.toggle("on", SWATCHES[i].toLowerCase() === (b.color || "").toLowerCase()));
    iconBox.style.setProperty("--c", b.color || "#37474F");
  };
  syncSwatches();

  return h("div", {},
    h("div", { class: "card" },
      h("div", { class: "row", style: { marginBottom: "10px" } },
        h("b", { class: "grow" }, `Button ${sel.slot + 1}`),
        h("button", {
          class: "btn small", onclick: () => {
            const free = (() => { const { cols, rows } = dims(p); for (let k = 0; k < cols * rows; k++) if (!p.buttons[k]) return k; return -1; })();
            if (free < 0) return toast("No empty slot on this page", true);
            while (p.buttons.length <= free) p.buttons.push(null);
            p.buttons[free] = clone(b);
            sel.slot = free;
            touch(true);
          },
        }, "Duplicate"),
        h("button", { class: "btn small danger", onclick: () => { p.buttons[sel.slot] = null; touch(true); } }, "Delete")),
      field("Label", text(() => b.label, (v) => (b.label = v))),
      check(() => !b.hideLabel, (v) => setOpt(b, "hideLabel", v ? undefined : true), "Show the label on the deck"),
      h("div", { class: "field" }, h("span", { class: "flabel" }, "Icon"),
        h("div", { class: "icon-row" },
          iconBox,
          h("div", { class: "icon-actions" },
            h("div", { class: "row" },
              h("button", { class: "btn small", onclick: () => pickImage(b) }, b.image ? "Change image…" : "Upload image…"),
              b.image && h("button", { class: "btn small danger", onclick: () => { delete b.image; delete b.imageMode; touch(true); } }, "Remove image")),
            b.image
              ? h("div", { class: "row" }, h("span", { class: "subtle" }, "Show as"),
                seg([["icon", "Icon"], ["fill", "Fill button"]], () => b.imageMode ?? "icon", (v) => setOpt(b, "imageMode", v === "icon" ? undefined : v)))
              : h("div", { class: "row" }, iconInput, h("span", { class: "subtle" }, "or type an emoji")))),
        b.image
          ? h("small", { class: "hint" }, `Using ${b.image}. "Fill button" covers the whole button; "Icon" centers it above the label.`)
          : h("div", {},
            h("small", { class: "hint" }, "PNG, JPG, GIF, WebP, SVG, BMP or ICO. You can also drop an image file anywhere on this window."),
            h("div", { class: "emojis" }, EMOJIS.map((e) => h("button", { onclick: () => { b.icon = e; iconInput.value = e; renderIcon(iconBox, b); touch(); } }, e))))),
      h("div", { class: "field" }, h("span", { class: "flabel" }, "Color"), h("div", { class: "swatches" }, colorInput, swatchEls))),
    h("div", { class: "card" },
      h("div", { class: "flabel", style: { marginBottom: "8px" } }, "When pressed"),
      actionEditor(() => b.action, (a) => (b.action = a), { allowHold: true, allowMulti: true })));
}

// ---------------------------------------------------------------- custom images
const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"];

async function useImage(b, path) {
  try {
    b.image = await invoke("import_icon", { path });
    touch(true);
    toast("Image added. Save to update the deck.");
  } catch (e) {
    toast(String(e?.message ?? e), true);
  }
}

async function pickImage(b) {
  const r = await dialog.open({ multiple: false, filters: [{ name: "Images", extensions: IMAGE_EXTS }] });
  if (typeof r === "string") await useImage(b, r);
}

/** Drop image files onto the window: onto a preview slot, or onto the selected button. */
function setupFileDrop() {
  const wv = window.__TAURI__.webview?.getCurrentWebview?.();
  if (!wv?.onDragDropEvent) return;
  const overlay = h("div", { class: "drop-overlay", hidden: true }, h("div", {}, "Drop the image to use it as this button's icon"));
  document.body.append(overlay);
  const cellAt = (pos) => {
    if (!pos) return null;
    const dpr = window.devicePixelRatio || 1;
    return document.elementFromPoint(pos.x / dpr, pos.y / dpr)?.closest(".pv") ?? null;
  };
  let lastCell = null;
  wv.onDragDropEvent(async ({ payload }) => {
    const t = payload.type;
    if (t === "enter" || t === "over") {
      overlay.hidden = section !== "buttons";
      const cell = cellAt(payload.position);
      if (cell !== lastCell) { lastCell?.classList.remove("drop-over"); cell?.classList.add("drop-over"); lastCell = cell; }
    } else {
      overlay.hidden = true;
      lastCell?.classList.remove("drop-over");
      lastCell = null;
      if (t !== "drop" || section !== "buttons") return;
      const path = (payload.paths ?? []).find((p) => IMAGE_EXTS.includes(p.split(".").pop().toLowerCase()));
      if (!path) return toast("That isn't an image file.", true);
      const cell = cellAt(payload.position);
      if (cell) sel.slot = +cell.dataset.index;
      const p = page();
      p.buttons ??= [];
      if (!p.buttons[sel.slot]) {
        while (p.buttons.length <= sel.slot) p.buttons.push(null);
        const name = path.split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
        p.buttons[sel.slot] = { label: name, color: "#37474F", action: newAction("keys") };
      }
      await useImage(p.buttons[sel.slot], path);
    }
  });
}

// ---------------------------------------------------------------- action editor
function actionEditor(get, set, { allowHold = false, allowMulti = false, stepTypes = null } = {}) {
  let a = get();
  if (!a) { a = newAction("keys"); set(a); }
  const types = stepTypes ?? ACTION_TYPES.filter(([t]) => (allowHold || t !== "hold") && (allowMulti || t !== "multi"));
  const wrap = h("div", { class: "action" });
  if (!stepTypes) {
    wrap.append(field("Action", choose(types, () => a.type, (t) => set(newAction(t)))));
  }
  wrap.append(actionBody(a));
  return wrap;
}

function actionBody(a) {
  switch (a.type) {
    case "keys": return keysEditor(a);
    case "hold":
      return h("div", {},
        field("Keys to hold", keyInput(() => a.keys, (v) => (a.keys = v)),
          "Held down for as long as your finger is on the button. Good for push-to-talk or a scoreboard."));
    case "text":
      return field("Text to type", h("textarea", { value: a.text ?? "", oninput: (e) => { a.text = e.target.value; touch(); } }),
        "Typed into whatever is focused, such as a chat box. For game controls, use Press keys.");
    case "launch": return launchEditor(a);
    case "obs": return obsEditor(a);
    case "page":
      return field("Go to page", choose(cfg.pages.map((p) => [p.name, p.name]), () => a.page, (v) => (a.page = v), { rerender: false }));
    case "multi": return macroEditor(a);
    case "wait":
      return field("Wait (ms)", num(() => a.ms, (v) => (a.ms = v ?? 0), { min: 0 }));
    default:
      return h("div", { class: "warn" }, `Unknown action type "${a.type}"`);
  }
}

function keysEditor(a) {
  const list = () => (Array.isArray(a.keys) ? a.keys : [a.keys ?? ""]);
  const put = (arr) => { a.keys = arr.length === 1 ? arr[0] : arr; };
  const rows = list().map((combo, i) => h("div", { class: "seqrow" },
    keyInput(() => list()[i], (v) => { const arr = list(); arr[i] = v; put(arr); }),
    list().length > 1 && h("button", { class: "btn icon", title: "Remove", onclick: () => { const arr = list(); arr.splice(i, 1); put(arr); touch(true); } }, "✕")));
  return h("div", {},
    h("div", { class: "field" }, h("span", { class: "flabel" }, list().length > 1 ? "Key presses (in order)" : "Keys"), rows,
      h("div", {}, h("button", { class: "btn small", onclick: () => { put([...list(), ""]); touch(true); } }, "＋ Add another key press"))),
    h("div", { class: "two" },
      field("Hold each (ms)", num(() => a.hold, (v) => setOpt(a, "hold", v), { placeholder: "40", min: 0 })),
      list().length > 1 ? field("Gap between (ms)", num(() => a.delay, (v) => setOpt(a, "delay", v), { placeholder: "60", min: 0 })) : h("span")),
    h("small", { class: "hint" }, "Click Record and press a combo, or type one, like ctrl+shift+m. Use F13–F24 for Discord and OBS shortcuts that no game uses."));
}

const CODE_NAMES = {
  Space: "space", Enter: "enter", NumpadEnter: "enter", Escape: "esc", Tab: "tab", Backspace: "backspace", Delete: "delete",
  Insert: "insert", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown", ArrowUp: "up", ArrowDown: "down",
  ArrowLeft: "left", ArrowRight: "right", CapsLock: "capslock", PrintScreen: "printscreen", Pause: "pause", ScrollLock: "scrolllock",
  NumLock: "numlock", Minus: "minus", Equal: "equals", Comma: "comma", Period: "period", Slash: "slash", Semicolon: "semicolon",
  Quote: "quote", Backslash: "backslash", BracketLeft: "bracketleft", BracketRight: "bracketright", Backquote: "grave",
  NumpadAdd: "add", NumpadSubtract: "subtract", NumpadMultiply: "multiply", NumpadDivide: "divide", NumpadDecimal: "decimal",
  MediaPlayPause: "playpause", MediaTrackNext: "nexttrack", MediaTrackPrevious: "prevtrack", MediaStop: "mediastop",
  AudioVolumeUp: "volumeup", AudioVolumeDown: "volumedown", AudioVolumeMute: "volumemute",
};
const MOD_CODES = { ControlLeft: "ctrl", ControlRight: "rctrl", ShiftLeft: "shift", ShiftRight: "rshift", AltLeft: "alt", AltRight: "ralt", MetaLeft: "win", MetaRight: "win" };
function codeName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code.toLowerCase();
  if (/^Numpad\d$/.test(code)) return code.toLowerCase();
  return CODE_NAMES[code] ?? null;
}

let stopRecording = null;
function keyInput(get, set) {
  const input = h("input", { type: "text", value: get() ?? "", placeholder: "e.g. ctrl+shift+m", oninput: (e) => { set(e.target.value.trim().toLowerCase()); touch(); } });
  const rec = h("button", { class: "btn rec" }, "⏺ Record");
  const spare = h("select", {
    title: "Insert a spare key no game uses",
    onchange: (e) => { if (!e.target.value) return; input.value = e.target.value; set(e.target.value); e.target.value = ""; touch(); },
  }, h("option", { value: "" }, "Spare…"), Array.from({ length: 12 }, (_, i) => h("option", { value: `f${13 + i}` }, `F${13 + i}`)));

  rec.addEventListener("click", () => {
    if (stopRecording) { const s = stopRecording; s(); if (s.owner === rec) return; }
    const mods = new Set();
    const order = ["ctrl", "rctrl", "shift", "rshift", "alt", "ralt", "win"];
    let sawKey = false;
    const finish = (combo) => {
      input.value = combo;
      set(combo);
      touch();
      stop();
    };
    const onDown = (e) => {
      e.preventDefault(); e.stopPropagation();
      const m = MOD_CODES[e.code];
      if (m) { mods.add(m); rec.textContent = [...order.filter((o) => mods.has(o))].join("+") + "+…"; return; }
      const k = codeName(e.code);
      if (!k) return;
      sawKey = true;
      finish([...order.filter((o) => mods.has(o)), k].join("+"));
    };
    const onUp = (e) => {
      e.preventDefault();
      const m = MOD_CODES[e.code];
      if (m && !sawKey && mods.size) finish([...order.filter((o) => mods.has(o))].join("+"));
    };
    const stop = () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      rec.classList.remove("on");
      rec.textContent = "⏺ Record";
      stopRecording = null;
    };
    stop.owner = rec;
    stopRecording = stop;
    rec.classList.add("on");
    rec.textContent = "Press keys…";
    rec.blur();
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
  });
  return h("div", { class: "keyinput" }, input, rec, spare);
}

function launchEditor(a) {
  const target = text(() => a.target, (v) => (a.target = v), { placeholder: "C:\\Path\\App.exe, a folder, or https://…" });
  const pick = async (directory) => {
    const r = await dialog.open({ multiple: false, directory });
    if (typeof r === "string") { a.target = r; target.value = r; touch(); }
  };
  return h("div", {},
    field("Open", target),
    h("div", { class: "row", style: { marginTop: "-6px", marginBottom: "12px" } },
      h("button", { class: "btn small", onclick: () => pick(false) }, "Browse for a file…"),
      h("button", { class: "btn small", onclick: () => pick(true) }, "Pick a folder…")),
    h("div", { class: "two" },
      field("Arguments", text(() => a.args, (v) => setOpt(a, "args", v), { placeholder: "optional" })),
      field("Start in", text(() => a.cwd, (v) => setOpt(a, "cwd", v), { placeholder: "optional folder" }))),
    check(() => !!a.focus, (v) => setOpt(a, "focus", v || undefined), "If the app is already running, switch to it instead of opening another window"),
    h("small", { class: "hint" }, "Works for .exe files and shortcuts (.lnk). %USERPROFILE%-style variables work. Apps you open may appear behind your game."));
}

const OBS_REQUESTS = [
  ["ToggleRecord", "Start / stop recording"],
  ["ToggleRecordPause", "Pause / resume recording"],
  ["ToggleStream", "Start / stop streaming"],
  ["SaveReplayBuffer", "Save replay"],
  ["ToggleReplayBuffer", "Start / stop replay buffer"],
  ["SetCurrentProgramScene", "Switch scene"],
  ["ToggleInputMute", "Mute / unmute an audio source"],
  ["ToggleVirtualCam", "Start / stop virtual camera"],
  ["__custom", "Other request (advanced)"],
];
function obsEditor(a) {
  const known = OBS_REQUESTS.some(([r]) => r === a.request);
  const mode = known ? a.request : "__custom";
  a.data ??= undefined;
  const body = [];
  if (mode === "SetCurrentProgramScene") {
    body.push(field("Scene", text(() => a.data?.sceneName, (v) => (a.data = { sceneName: v }), { list: "obs-scenes" })));
  } else if (mode === "ToggleInputMute") {
    body.push(field("Audio source", text(() => a.data?.inputName, (v) => (a.data = { inputName: v }), { list: "obs-inputs" })));
  } else if (mode === "__custom") {
    body.push(field("Request type", text(() => a.request, (v) => (a.request = v), { placeholder: "e.g. SetSceneItemEnabled" })));
    const ta = h("textarea", {
      value: a.data ? JSON.stringify(a.data, null, 2) : "",
      placeholder: '{ "sceneName": "Game" }',
      oninput: (e) => {
        try { a.data = e.target.value.trim() ? JSON.parse(e.target.value) : undefined; ta.style.outlineColor = ""; touch(); }
        catch { ta.style.outlineColor = "var(--bad)"; }
      },
    });
    body.push(field("Request data (JSON)", ta, "See the OBS WebSocket protocol docs for request names and fields."));
  }
  if (!a.data) delete a.data;
  return h("div", {},
    h("div", { id: "obsstat", class: "obsstat" }),
    field("OBS action", choose(OBS_REQUESTS, () => mode, (v) => {
      a.request = v === "__custom" ? "" : v;
      delete a.data;
    })),
    body,
    h("datalist", { id: "obs-scenes" }, obsLists.scenes.map((s) => h("option", { value: s }))),
    h("datalist", { id: "obs-inputs" }, obsLists.inputs.map((s) => h("option", { value: s }))));
}

function macroEditor(a) {
  a.steps ??= [];
  const steps = a.steps.map((s, i) => {
    const swap = (j) => { if (j < 0 || j >= a.steps.length) return; [a.steps[i], a.steps[j]] = [a.steps[j], a.steps[i]]; touch(true); };
    return h("div", { class: "step" },
      h("div", { class: "step-head" },
        h("b", {}, `Step ${i + 1}`),
        choose(STEP_TYPES, () => s.type, (t) => { a.steps[i] = newAction(t); }),
        h("button", { class: "btn icon", title: "Move up", onclick: () => swap(i - 1) }, "↑"),
        h("button", { class: "btn icon", title: "Move down", onclick: () => swap(i + 1) }, "↓"),
        h("button", { class: "btn icon", title: "Remove step", onclick: () => { a.steps.splice(i, 1); touch(true); } }, "✕")),
      actionBody(s));
  });
  return h("div", {},
    h("p", { class: "subtle", style: { margin: "0 0 8px" } }, "Runs each step in order. Example: press Enter, type a message, press Enter."),
    h("div", { class: "steps" }, steps),
    h("div", { class: "row" },
      h("button", { class: "btn small", onclick: () => { a.steps.push(newAction("keys")); touch(true); } }, "＋ Key press"),
      h("button", { class: "btn small", onclick: () => { a.steps.push(newAction("text")); touch(true); } }, "＋ Type text"),
      h("button", { class: "btn small", onclick: () => { a.steps.push(newAction("wait")); touch(true); } }, "＋ Wait"),
      h("button", { class: "btn small", onclick: () => { a.steps.push(newAction("launch")); touch(true); } }, "＋ Open"),
      h("button", { class: "btn small", onclick: () => { a.steps.push(newAction("obs")); touch(true); } }, "＋ OBS")),
    h("div", { style: { marginTop: "12px" } },
      field("Pause between steps (ms)", num(() => a.delay, (v) => setOpt(a, "delay", v), { placeholder: "100", min: 0 }))));
}

function refreshObsStatus() {
  for (const el of document.querySelectorAll("#obsstat")) {
    el.className = `obsstat ${obs.connected ? "ok" : "bad"}`;
    el.textContent = obs.connected
      ? `● Connected to OBS. ${obsLists.scenes.length} scenes and ${obsLists.inputs.length} sources are available as suggestions.`
      : "○ OBS isn't connected, so type scene and source names exactly as they appear in OBS.";
  }
  for (const [id, list] of [["obs-scenes", obsLists.scenes], ["obs-inputs", obsLists.inputs]]) {
    const dl = document.getElementById(id);
    if (dl) dl.replaceChildren(...list.map((s) => h("option", { value: s })));
  }
  const adv = $("obs-adv-status");
  if (adv) adv.textContent = obs.connected ? "● Connected" : "○ Not connected";
}

// ================================================================== LAYOUT
function renderMini() {
  const el = $("mini");
  if (!el) return;
  const L = cfg.layout;
  const on = L.widgets !== false;
  const w = L.widgetWidth ?? 50;
  const { cols, rows } = { cols: cfg.grid?.columns ?? 4, rows: cfg.grid?.rows ?? 4 };
  const grid = h("div", { class: "mg", style: { gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` } },
    Array.from({ length: cols * rows }, () => h("i")));
  const wid = h("div", { class: "mw" }, "Widgets");
  const portrait = isPortrait();
  const size = portrait ? widgetHeight(L) : w;
  const widgetsOnly = on && L.buttons === false;
  const split = !on || widgetsOnly ? "1fr" : L.widgetSide === "right" ? `1fr ${size}%` : `${size}% 1fr`;
  el.classList.toggle("portrait", portrait);
  el.style.gridTemplateColumns = portrait ? "1fr" : split;
  el.style.gridTemplateRows = portrait ? split : "";
  el.replaceChildren(...(widgetsOnly ? [wid] : !on ? [grid] : L.widgetSide === "right" ? [grid, wid] : [wid, grid]));
  const lab = $("wlabel");
  if (lab) lab.textContent = `${size}%`;
}

function renderLayout() {
  const L = cfg.layout;
  queueMicrotask(renderMini);
  const seg = (opts, get, set) => h("div", { class: "seg" }, opts.map(([v, l]) =>
    h("button", { class: get() === v ? "on" : "", onclick: () => { set(v); touch(true); } }, l)));
  const current = THEMES.some((t) => t.id === cfg.theme) ? cfg.theme : "default";
  const themeCard = (t) => {
    const p = t.preview;
    const tile = (bg, label, on) => h("div", {
      class: "tp-key",
      style: { background: bg, borderRadius: `${p.radius}px`, fontFamily: p.font, fontWeight: p.weight, color: p.text, boxShadow: on ? "inset 0 0 0 2px #b6f04a" : "" },
    }, label);
    return h("button", {
      class: `theme-card${t.id === current ? " on" : ""}`,
      onclick: () => { if (t.id === "default") delete cfg.theme; else cfg.theme = t.id; touch(true); },
    },
      h("div", { class: "tp", style: { background: p.bg } },
        h("div", { class: "tp-panel", style: { background: p.panel, borderColor: p.line, borderRadius: `${p.radius + 4}px` } },
          h("span", { style: { fontFamily: p.font, fontWeight: p.weight, color: p.text } }, "8:26"),
          h("small", { style: { color: p.muted } }, "Monday")),
        h("div", { class: "tp-deck" },
          h("div", { class: "tp-tab", style: { background: p.tab, color: p.tabFg, fontFamily: p.font, fontWeight: p.weight } }, "General"),
          h("div", { class: "tp-keys" }, tile(p.key, "Mic"), tile(p.key2, "Live", t.id === "pond"), tile(p.key, "Clip"), tile(p.key2, "Rec")))),
      h("div", { class: "theme-meta" },
        h("b", {}, t.name, t.id === current ? h("span", { class: "tag" }, "In use") : null),
        h("small", {}, t.description)));
  };
  return h("div", {},
    h("h2", {}, "Layout"),
    h("p", { class: "lead" }, "How the touchscreen looks, and how it's split between widgets and buttons."),
    h("h3", {}, "Theme"),
    h("div", { class: "themes" }, THEMES.map(themeCard)),
    h("div", { class: "layout-grid" },
      h("div", { class: "card" },
        check(() => L.widgets !== false, (v) => (L.widgets = v), "Show the widget area"),
        h("div", { class: "field" }, h("span", { class: "flabel" }, "Buttons"),
          seg([[true, "Show"], [false, "Hide (widgets only)"]], () => L.buttons !== false, (v) => { if (v) delete L.buttons; else L.buttons = false; }),
          h("small", { class: "hint" }, "Hidden: the widgets fill the screen. Tap ▦ in the widget bar to bring the buttons up; they tuck away again after a minute.")),
        h("div", { class: "field" }, h("span", { class: "flabel" }, "Widget side"),
          seg(isPortrait() ? [["left", "Top"], ["right", "Bottom"]] : [["left", "Left"], ["right", "Right"]],
            () => L.widgetSide ?? "left", (v) => (L.widgetSide = v))),
        isPortrait()
          ? h("div", { class: "field" }, h("span", { class: "flabel" }, "Widget height"),
            h("div", { class: "row" },
              h("input", { type: "range", min: 20, max: 65, step: 5, value: widgetHeight(L), oninput: (e) => { L.widgetHeight = Number(e.target.value); touch(); } }),
              h("b", { id: "wlabel" })),
            h("small", { class: "hint" }, "The deck's display is portrait, so widgets sit above or below the buttons. The landscape width setting is kept for when you rotate it back."))
          : h("div", { class: "field" }, h("span", { class: "flabel" }, "Widget width"),
            h("div", { class: "row" },
              h("input", { type: "range", min: 25, max: 75, step: 5, value: L.widgetWidth ?? 50, oninput: (e) => { L.widgetWidth = Number(e.target.value); touch(); } }),
              h("b", { id: "wlabel" }))),
        h("h3", {}, "Default button grid"),
        h("div", { class: "two" },
          field("Columns", num(() => cfg.grid.columns, (v) => setOpt(cfg.grid, "columns", v), { min: 1, max: 8 })),
          field("Rows", num(() => cfg.grid.rows, (v) => setOpt(cfg.grid, "rows", v), { min: 1, max: 8 }))),
        h("small", { class: "hint" }, "Pages can override this on the Buttons tab."),
        h("h3", {}, "Display"),
        field("Show the deck on",
          choose([["auto", "Automatic (first non-primary display)"],
            ...displays.map((d) => [d.name, `${d.name.replace("\\\\.\\", "")}: ${d.width}×${d.height}${d.primary ? " (primary)" : ""}`])],
          () => cfg.display ?? "auto", (v) => (cfg.display = v)))),
      h("div", {}, h("div", { id: "mini", class: "mini" }), h("p", { class: "subtle" }, "Preview of the touchscreen."))));
}

// ================================================================== WIDGETS / PROFILES
// The Discord widget's chat channels: pick a server and one of its text
// channels (#general is preselected), or paste a channel ID. Names are saved
// alongside the ID so the deck and this list can label them before Discord
// answers.
let dcGuilds = null;            // [{ id, name }] once Discord has listed them
const dcGuildChannels = new Map(); // guild id -> [{ id, name }]
const dcRpc = (cmd, args = {}) => invoke("discord_rpc", { cmd, args, evt: null });

function discordChannelsEditor(w) {
  const list = () => chatChannels(w).map((c) => ({ ...c }));
  const commit = (next) => {
    delete w.channel; // the older single-channel option
    if (next.length) w.channels = next; else delete w.channels;
    touch(true);
  };
  const add = (c) => {
    const next = list();
    if (next.some((x) => x.id === c.id)) return toast("That channel is already in the list.");
    next.push(c);
    commit(next);
  };
  const move = (i, d) => { const n = list(), j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; commit(n); };
  const rows = list().map((c, i) => h("div", { class: "dch-row" },
    h("b", {}, `# ${c.name ?? c.id}`),
    h("small", { class: "subtle grow" }, c.guild ?? (c.name ? "" : "channel ID")),
    h("button", { class: "btn icon", title: "Move up", onclick: () => move(i, -1) }, "↑"),
    h("button", { class: "btn icon", title: "Move down", onclick: () => move(i, 1) }, "↓"),
    h("button", { class: "btn icon danger", title: "Remove", onclick: () => { const n = list(); n.splice(i, 1); commit(n); } }, "✕")));

  const pickGeneral = (chans) => chans.find((c) => c.name === "general") ?? chans.find((c) => /general/i.test(c.name)) ?? chans[0];
  const chanSel = h("select", { disabled: true }, h("option", { value: "" }, "Channel"));
  const addBtn = h("button", { class: "btn small", disabled: true, onclick: () => {
    const g = dcGuilds?.find((x) => x.id === guildSel.value);
    const c = g && dcGuildChannels.get(g.id)?.find((x) => x.id === chanSel.value);
    if (c) add({ id: c.id, name: c.name, guild: g.name });
  } }, "Add");
  const guildSel = h("select", { disabled: true, onchange: async () => {
    const gid = guildSel.value;
    chanSel.replaceChildren(h("option", { value: "" }, gid ? "Loading…" : "Channel"));
    chanSel.disabled = addBtn.disabled = true;
    if (!gid) return;
    let chans = dcGuildChannels.get(gid);
    if (!chans) {
      try {
        // 0 = text channel, 5 = announcement channel
        chans = ((await dcRpc("GET_CHANNELS", { guild_id: gid }))?.channels ?? [])
          .filter((c) => c.type === 0 || c.type === 5)
          .sort((a, b) => a.name.localeCompare(b.name));
        dcGuildChannels.set(gid, chans);
      } catch (e) {
        chanSel.replaceChildren(h("option", { value: "" }, "Couldn't list channels"));
        return toast(`Discord couldn't list that server's channels: ${e}`, true);
      }
    }
    if (guildSel.value !== gid) return;
    const def = pickGeneral(chans);
    chanSel.replaceChildren(...chans.map((c) => h("option", { value: c.id, selected: c === def }, `# ${c.name}`)));
    chanSel.disabled = addBtn.disabled = !chans.length;
  } }, h("option", { value: "" }, "Loading your servers…"));
  const fillGuilds = () => {
    guildSel.replaceChildren(h("option", { value: "" }, "Pick a server…"), ...dcGuilds.map((g) => h("option", { value: g.id }, g.name)));
    guildSel.disabled = false;
  };
  if (dcGuilds) fillGuilds();
  else dcRpc("GET_GUILDS").then((r) => {
    dcGuilds = (r?.guilds ?? []).map((g) => ({ id: g.id, name: g.name })).sort((a, b) => a.name.localeCompare(b.name));
    if (guildSel.isConnected) fillGuilds();
  }).catch(() => {
    guildSel.replaceChildren(h("option", { value: "" }, "Connect Discord to pick from your servers"));
  });

  const idBox = h("input", { type: "text", placeholder: "…or paste a channel ID" });
  const idAdd = h("button", { class: "btn small", onclick: () => {
    const id = idBox.value.trim();
    if (!/^\d{5,25}$/.test(id)) return toast("A channel ID is a long number. Turn on Developer Mode in Discord (Settings → Advanced), then right-click a channel → Copy Channel ID.", true);
    add({ id });
  } }, "Add ID");

  return h("div", { class: "field dch" },
    h("span", { class: "flabel" }, "Chat channels"),
    rows.length ? h("div", { class: "dch-list" }, rows) : h("small", { class: "hint" }, "None yet. The chat shows your voice channel's own chat."),
    h("div", { class: "row dch-add" }, guildSel, chanSel, addBtn),
    h("div", { class: "row dch-add" }, idBox, idAdd),
    h("small", { class: "hint" }, "On the deck, tabs above the chat flip between these; tabs you're not looking at count new messages. While you're in a voice channel, its own chat is the first tab."));
}


// The browser widget's settings (config.browser), shared by every browser widget.
const SIGNIN_SITES = [
  ["Google", "https://accounts.google.com/"],
  ["Microsoft", "https://login.live.com/"],
  ["GitHub", "https://github.com/login"],
  ["Reddit", "https://www.reddit.com/login/"],
];
function browserCard() {
  const B = cfg.browser ?? {};
  const setB = (k, v) => {
    cfg.browser = B;
    if (v === "" || v == null || (Array.isArray(v) && !v.length) || v === BROWSER_DEFAULTS[k]) delete B[k]; else B[k] = v;
    if (!Object.keys(B).length) delete cfg.browser;
  };
  const opened = () => invoke("browser_state").then((st) => (st?.url && /^https?:/.test(st.url) ? st : null)).catch(() => null);
  const normalize = (u) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(u.trim()) ? u.trim() : `https://${u.trim()}`);

  // Home page
  const homeBox = text(() => B.home, (v) => setB("home", v.trim()), { placeholder: BROWSER_DEFAULTS.home });
  const useOpen = h("button", { class: "btn small", onclick: async () => {
    const st = await opened();
    if (!st) return toast("Nothing's open in the browser widget right now.", true);
    homeBox.value = st.url; setB("home", st.url); touch();
  } }, "Use the page that's open now");

  // Search engine
  const engine = B.search ?? BROWSER_DEFAULTS.search;
  const searchPick = choose([...SEARCH_ENGINES.map(([k, name]) => [k, name]), ["custom", "Custom…"]], () => engine, (v) => setB("search", v));
  const customBox = engine === "custom" && field("Search address", text(() => B.searchUrl, (v) => setB("searchUrl", v.trim()), { placeholder: "https://example.com/search?q=%s" }),
    "Put %s where the search words go.");

  // Zoom
  const zoomPick = choose([75, 90, 100, 110, 125, 150, 175].map((z) => [z, `${z}%`]), () => B.zoom ?? BROWSER_DEFAULTS.zoom, (v) => setB("zoom", Number(v)));

  // Quick links
  const links = () => parseLinks(B.links ?? []).map((l) => ({ ...l }));
  const commitLinks = (n) => { setB("links", n); touch(true); };
  const moveL = (i, d) => { const n = links(), j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; commitLinks(n); };
  const linkRows = links().map((l, i) => h("div", { class: "dch-row" },
    h("input", { type: "text", value: l.name, class: "bl-name", placeholder: "Name", oninput: (e) => { const n = links(); n[i].name = e.target.value; setB("links", n); touch(); } }),
    h("input", { type: "text", value: l.url, class: "grow", placeholder: "Address", oninput: (e) => { const n = links(); n[i].url = e.target.value; setB("links", n); touch(); } }),
    h("button", { class: "btn icon", title: "Move up", onclick: () => moveL(i, -1) }, "↑"),
    h("button", { class: "btn icon", title: "Move down", onclick: () => moveL(i, 1) }, "↓"),
    h("button", { class: "btn icon danger", title: "Remove", onclick: () => { const n = links(); n.splice(i, 1); commitLinks(n); } }, "✕")));
  const newName = h("input", { type: "text", placeholder: "Name (e.g. YouTube)" });
  const newUrl = h("input", { type: "text", placeholder: "Address (e.g. youtube.com)" });
  const addLink = h("button", { class: "btn small", onclick: () => {
    if (!newUrl.value.trim()) return toast("Type the link's address first.", true);
    commitLinks([...links(), { name: newName.value.trim() || newUrl.value.trim().replace(/^https?:\/\/(www\.)?/, "").split("/")[0], url: normalize(newUrl.value) }]);
  } }, "Add");
  const addOpen = h("button", { class: "btn small", onclick: async () => {
    const st = await opened();
    if (!st) return toast("Nothing's open in the browser widget right now.", true);
    // "Nautilus Build Guide : Echoes…" -> "Nautilus Build Guide"
    let name = (st.title || "").split(/\s[|:–—-]\s/)[0].trim() || new URL(st.url).hostname.replace(/^www\./, "");
    if (name.length > 24) name = name.slice(0, 24).replace(/\s+\S*$/, "") + "…";
    commitLinks([...links(), { name, url: st.url }]);
  } }, "Add the page that's open now");

  // Accounts
  const signIn = (url) => invoke("browser_signin", { url }).then(() => toast("A sign-in window opened. Close it when you're done; the deck's page reloads signed in."))
    .catch((e) => toast(`Couldn't open the sign-in window: ${e}`, true));
  const siteBox = h("input", { type: "text", placeholder: "Another site, e.g. twitch.tv" });
  const clearBtn = h("button", { class: "btn small danger", onclick: async () => {
    const ok = await dialog.ask("Sign out of every site in the browser widget and clear its history, cookies and cache?", { title: "2ndScreen", kind: "warning", okLabel: "Sign out of everything" });
    if (!ok) return;
    invoke("browser_clear").then(() => toast("Signed out of everything. The browser is fresh."))
      .catch((e) => toast(`Couldn't clear the browser: ${e}`, true));
  } }, "Sign out of everything…");

  return h("div", { class: "card" },
    h("h3", { class: "card-title" }, "Web browser"),
    h("p", { class: "subtle" }, "For the Web browser widget. Add one from Swipe pages below. Ads and trackers are blocked (uBlock Origin Lite, built in)."),
    h("div", { class: "two" },
      field("Home page", homeBox, "Where ⌂ goes, and the first page the widget opens."),
      field("Search with", searchPick, "What you type in the bar that isn't an address is searched here.")),
    h("div", { class: "row", style: { gap: "8px", marginBottom: "10px" } }, useOpen),
    customBox,
    h("div", { class: "two" }, field("Page zoom", zoomPick, "Bigger text on a small screen, or more of the page."), h("span")),
    h("div", { class: "field dch" },
      h("span", { class: "flabel" }, "Quick links"),
      linkRows.length ? h("div", { class: "dch-list" }, linkRows) : h("small", { class: "hint" }, "None yet. They show as buttons under the address bar."),
      h("div", { class: "row dch-add" }, newName, newUrl, addLink),
      h("div", { class: "row dch-add" }, addOpen)),
    h("div", { class: "field" },
      h("span", { class: "flabel" }, "Accounts"),
      h("small", { class: "hint" }, "Sign in here, in a full-size window on this screen with your keyboard. The widget uses the same sign-ins. The browser keeps its own profile, separate from Edge and Chrome."),
      h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap", marginTop: "6px" } },
        SIGNIN_SITES.map(([name, url]) => h("button", { class: "btn small", onclick: () => signIn(url) }, `Sign in to ${name}`))),
      h("div", { class: "row dch-add" }, siteBox, h("button", { class: "btn small", onclick: () => {
        if (!siteBox.value.trim()) return toast("Type the site's address first.", true);
        signIn(normalize(siteBox.value));
      } }, "Open to sign in")),
      h("small", { class: "hint" }, "Google sometimes refuses sign-in from apps' built-in browsers (\"This browser or app may not be secure\"). If that happens, most Google pages still work signed out."),
      h("div", { class: "row", style: { marginTop: "8px" } }, clearBtn)));
}

function renderWidgets() {
  const W = cfg.widgets;
  W.location ??= {};
  W.pages ??= [];
  const P = cfg.profiles;
  const title = (type) => WIDGETS[type]?.title ?? `Unknown widget "${type}"`;

  // A widget's own options (the location is shared and edited above).
  const widgetFields = (w) => {
    const T = WIDGETS[w.type];
    if (!T) return [];
    const opts = widgetOptions(T, w, W.location);
    const fs = T.fields ?? [];
    const nums = fs.filter((f) => f.type === "number"), texts = fs.filter((f) => f.type === "text");
    return [
      h("div", {}, fs.filter((f) => f.type === "bool").map((f) =>
        check(() => opts[f.key], (v) => { if (v === T.defaults[f.key]) delete w[f.key]; else w[f.key] = v; }, f.label))),
      nums.length + texts.length > 0 ? h("div", { class: "three" },
        texts.map((f) => field(f.label, text(() => w[f.key], (v) => setOpt(w, f.key, v), { placeholder: String(T.defaults[f.key] ?? "") }))),
        nums.map((f) => field(f.label, num(() => w[f.key], (v) => setOpt(w, f.key, v), { placeholder: String(T.defaults[f.key] ?? "") })))) : null,
      fs.some((f) => f.type === "discord-channels") && opts.chat !== false ? discordChannelsEditor(w) : null,
    ];
  };

  // --- shared weather location
  const L = W.location;
  const locCard = h("div", { class: "card" },
    h("h3", { class: "card-title" }, "Weather location"),
    h("div", { class: "three" },
      LOCATION_FIELDS.filter((f) => f.type !== "bool").map((f) => field(f.label,
        f.type === "number"
          ? num(() => L[f.key], (v) => setOpt(L, f.key, v), { placeholder: String(WEATHER_DEFAULTS[f.key]) })
          : text(() => L[f.key], (v) => setOpt(L, f.key, v), { placeholder: String(WEATHER_DEFAULTS[f.key]) })))),
    check(() => L.fahrenheit ?? WEATHER_DEFAULTS.fahrenheit,
      (v) => { if (v === WEATHER_DEFAULTS.fahrenheit) delete L.fahrenheit; else L.fahrenheit = v; }, "Fahrenheit and mph"),
    h("small", { class: "hint" }, "Used by every weather widget. Find latitude and longitude by right-clicking a spot in Google Maps."));

  // --- Discord connection (used by the Discord widget)
  const D = cfg.discord ?? {};
  const setD = (k, v) => { cfg.discord = D; setOpt(D, k, v); if (!Object.keys(D).length) delete cfg.discord; };
  const dcStatus = h("span", { class: "subtle" }, "…");
  const dcConnect = h("button", { class: "btn small", hidden: true, onclick: () => invoke("discord_login") }, "Connect");
  const showStatus = (s) => {
    const words = {
      off: "Not connected. Save, with a Discord widget in your pages, to connect.",
      "not-running": "Discord isn't running.", connecting: "Connecting…",
      "needs-login": "Needs your approval: tap Connect, then Authorize in Discord.",
      authorizing: "Waiting for you to approve it in the Discord window…",
      ready: `Connected as ${s.user?.global_name || s.user?.username || "you"}.`, error: "Discord refused the connection.",
    };
    dcStatus.textContent = (words[s?.state] ?? s?.state ?? "") + (s?.error && s.state !== "ready" ? ` (${s.error})` : "");
    dcConnect.hidden = s?.state !== "needs-login";
  };
  onDiscordStatus = showStatus;
  dcStatusEl = dcStatus;
  invoke("discord_status").then(showStatus).catch(() => {});
  const dcCard = h("div", { class: "card" },
    h("h3", { class: "card-title" }, "Discord"),
    h("p", { class: "subtle" }, "The Discord widget talks to the Discord app on this PC. Discord only allows that for an app you make yourself, once:"),
    h("ol", { class: "steps" },
      h("li", {}, "Open ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); invoke("launch", { target: "https://discord.com/developers/applications", args: null, cwd: null, focus: true }); } }, "discord.com/developers/applications"),
        " and click New Application (call it 2ndScreen)."),
      h("li", {}, "Under OAuth2, add the redirect ", h("code", {}, "http://localhost"), " and save."),
      h("li", {}, "Copy the Client ID and Client Secret (Reset Secret) into the boxes below, then Save."),
      h("li", {}, "Tap Connect on the deck's Discord page and click Authorize in Discord.")),
    h("div", { class: "two" },
      field("Client ID", text(() => D.clientId, (v) => setD("clientId", v.trim()), { placeholder: "e.g. 1234567890123456789" })),
      field("Client secret", h("input", { type: "password", value: D.clientSecret ?? "", autocomplete: "off",
        oninput: (e) => { setD("clientSecret", e.target.value.trim()); touch(); } }))),
    h("small", { class: "hint" }, "Stored in config.json on this PC. 2ndScreen reads your voice channel and the chats you pick. It only posts what you type into the widget's message box, by typing it into Discord for you."),
    h("div", { class: "row", style: { marginTop: "8px" } }, dcStatus, h("div", { class: "grow" }), dcConnect));

  // --- pinned top widget
  const top = W.top ??= { type: "now" };
  const topCard = h("div", { class: "card" },
    h("h3", { class: "card-title" }, "Top of the screen (always shown)"),
    h("div", { class: "two" },
      field("Widget", choose([["now", title("now")], ["clock", title("clock")], ["weather", title("weather")]],
        () => top.type, (v) => { W.top = { type: v }; })),
      field("Height", h("div", { class: "row" },
        h("input", { type: "range", min: 20, max: 70, step: 2, value: W.topHeight ?? 38,
          oninput: (e) => { W.topHeight = Number(e.target.value); e.target.nextSibling.textContent = `${W.topHeight}%`; touch(); } }),
        h("b", {}, `${W.topHeight ?? 38}%`)), "Share of the widget area. The swipe pages get the rest.")),
    WIDGETS[top.type]?.description && h("p", { class: "subtle" }, WIDGETS[top.type].description),
    widgetFields(top));

  // --- swipe pages
  const moveW = (i, d) => { const j = i + d; if (j < 0 || j >= W.pages.length) return; [W.pages[i], W.pages[j]] = [W.pages[j], W.pages[i]]; touch(true); };
  const pageCards = W.pages.map((w, i) => h("div", { class: "wcard" },
    h("div", { class: "wcard-head" },
      h("span", { class: "wnum" }, String(i + 1)),
      h("b", { class: "grow" }, title(w.type)),
      h("button", { class: "btn icon", title: "Move left", onclick: () => moveW(i, -1) }, "←"),
      h("button", { class: "btn icon", title: "Move right", onclick: () => moveW(i, 1) }, "→"),
      h("button", { class: "btn icon danger", title: "Remove", onclick: () => { W.pages.splice(i, 1); touch(true); } }, "✕")),
    WIDGETS[w.type]?.description && h("p", {}, WIDGETS[w.type].description),
    widgetFields(w)));
  const addPage = h("select", {
    onchange: (e) => { if (!e.target.value) return; W.pages.push({ type: e.target.value }); touch(true); },
  }, h("option", { value: "" }, "＋ Add a page…"), Object.entries(WIDGETS).map(([k, T]) => h("option", { value: k }, T.title)));

  return h("div", {},
    h("h2", {}, "Widgets & profiles"),
    h("p", { class: "lead" }, "One widget stays at the top of the touchscreen. Below it, swipe left and right through pages of widgets, or tap the dots."),
    h("div", { class: "layout-grid" }, topCard, h("div", {}, locCard, dcCard)),
    browserCard(),
    h("h3", {}, "Swipe pages"),
    pageCards.length ? pageCards : h("p", { class: "subtle" }, "No pages. The top widget fills the widget area."),
    addPage,
    pluginProblems.length ? h("div", { class: "card", style: { marginTop: "12px" } },
      h("b", {}, "Some app plugins couldn't be used"),
      h("ul", {}, pluginProblems.map((p) => h("li", {}, h("code", {}, `plugins\\${p.id}.json`), `: ${p.error}`)))) : null,
    renderProfiles(P));
}

function renderProfiles(P) {
  const head = [
    h("h3", { style: { marginTop: "28px" } }, "Profiles"),
    h("p", { class: "subtle" }, "When an app with a profile comes to the front, the deck can swipe to that app's widget page and flip the buttons to a page. It swipes back when the app closes, unless you've swiped yourself in the meantime. The profile with no apps listed is the default."),
  ];
  if (!P.length) {
    return h("div", {}, head,
      h("button", { class: "btn", onclick: () => { P.push({ name: "Desktop", icon: "🖥️", match: [] }); touch(true); } }, "Add a default profile"));
  }
  selProfile = Math.min(selProfile, P.length - 1);
  const pr = P[selProfile];
  pr.match ??= [];
  const isDefault = (p) => p === (P.find((x) => !x.match?.length) ?? P[0]);

  const list = h("div", { class: "plist" },
    P.map((p, i) => h("button", { class: `pitem${i === selProfile ? " on" : ""}`, onclick: () => { selProfile = i; render(); } },
      h("span", { class: "pi" }, p.icon || "🧩"),
      h("span", {}, h("span", { class: "pn" }, p.name || "Untitled"),
        h("small", {}, p.match?.length ? p.match.join(", ") : "when nothing else matches")),
      isDefault(p) && h("span", { class: "tag" }, "DEFAULT"))),
    h("button", {
      class: "btn", onclick: () => {
        P.push({ name: "New profile", icon: "🎮", match: [] });
        selProfile = P.length - 1;
        touch(true);
      },
    }, "＋ Add profile"));

  // app matching
  const addExe = (exe) => {
    exe = exe.trim();
    if (!exe) return;
    if (!/\.exe$/i.test(exe)) exe += ".exe";
    if (!pr.match.some((m) => m.toLowerCase() === exe.toLowerCase())) pr.match.push(exe);
    touch(true);
  };
  const exeInput = h("input", { type: "text", placeholder: "Game.exe", onkeydown: (e) => { if (e.key === "Enter") addExe(e.target.value); } });
  const appPicker = h("select", { onchange: (e) => { if (e.target.value) addExe(e.target.value); } },
    h("option", { value: "" }, openWindows.length ? "Pick an open app…" : "No open apps found"),
    openWindows.map((w) => h("option", { value: w.exe }, `${w.exe}: ${w.title.slice(0, 60)}`)));
  const moveP = (d) => { const j = selProfile + d; if (j < 0 || j >= P.length) return; [P[selProfile], P[j]] = [P[j], P[selProfile]]; selProfile = j; touch(true); };
  const pageTypes = [...new Set((cfg.widgets.pages ?? []).map((w) => w.type))];

  return h("div", {}, head,
    h("div", { class: "prof-grid" },
      list,
      h("div", { class: "card" },
        h("div", { class: "row", style: { marginBottom: "6px" } },
          h("div", { class: "grow" }), h("button", { class: "btn icon", title: "Move up", onclick: () => moveP(-1) }, "↑"),
          h("button", { class: "btn icon", title: "Move down", onclick: () => moveP(1) }, "↓"),
          h("button", {
            class: "btn small danger", onclick: () => {
              if (!confirm(`Delete the profile "${pr.name}"?`)) return;
              P.splice(selProfile, 1);
              selProfile = Math.max(0, selProfile - 1);
              touch(true);
            },
          }, "Delete profile")),
        h("div", { class: "two" },
          field("Name", text(() => pr.name, (v) => (pr.name = v))),
          field("Icon", text(() => pr.icon, (v) => (pr.icon = v), { placeholder: "emoji" }))),
        h("div", { class: "field" },
          h("span", { class: "flabel" }, "Use when these apps are in front"),
          h("div", { class: "chips" },
            pr.match.length ? pr.match.map((m, i) => h("span", { class: "chip" }, m,
              h("button", { title: "Remove", onclick: () => { pr.match.splice(i, 1); touch(true); } }, "✕")))
              : h("span", { class: "subtle" }, "No apps. This is the default profile.")),
          h("div", { class: "row" }, h("div", { class: "grow" }, exeInput),
            h("button", { class: "btn", onclick: () => addExe(exeInput.value) }, "Add"),
            h("div", { class: "grow" }, appPicker),
            h("button", { class: "btn icon", title: "Refresh open apps", onclick: async () => { openWindows = await invoke("list_windows"); render(); } }, "⟳")),
          h("small", { class: "hint" }, "Matched by program file name. The profile stays up until that app closes, even if you alt-tab.")),
        h("div", { class: "two" },
          field("Swipe to widget page",
            choose([["", "Don't swipe"], ...pageTypes.map((t) => [t, WIDGETS[t]?.title ?? t])], () => pr.show ?? "", (v) => setOpt(pr, "show", v))),
          field("Switch buttons to page",
            choose([["", "Don't switch"], ...cfg.pages.map((p) => [p.name, p.name])], () => pr.page ?? "", (v) => setOpt(pr, "page", v)))))));
}

// ================================================================== ADVANCED
// ---- version, updates and starting with Windows (src-tauri/src/update.rs)
let appInfo = null;      // { version, updates, installed, pending }
let updateMsg = "";      // last check / install result
let updateBusy = false;
let appInfoAsked = false;
const refreshAppInfo = () => {
  if (appInfoAsked) return;
  appInfoAsked = true;
  invoke("app_info").then((i) => { if (i) { appInfo = i; if (section === "advanced") render(); } }).catch(() => {});
};
listen("update-available", (e) => { if (appInfo) appInfo.pending = e.payload; if (section === "advanced") render(); });
listen("update-progress", (e) => {
  const { downloaded, total } = e.payload ?? {};
  updateMsg = total ? `Downloading… ${Math.min(100, Math.round((downloaded / total) * 100))}%` : "Downloading…";
  const el = $("update-msg");
  if (el) el.textContent = updateMsg;
});

function updatesCard() {
  if (!appInfo) return h("div", { class: "card", style: { maxWidth: "720px", marginBottom: "14px" } }, h("span", { class: "subtle" }, "…"));
  const p = appInfo.pending;
  const run = async (what) => {
    updateBusy = true;
    updateMsg = what === "check" ? "Checking…" : "Downloading…";
    render();
    try {
      if (what === "check") {
        const found = await invoke("update_check");
        appInfo.pending = found;
        updateMsg = found ? "" : `You're on the newest version (${appInfo.version}).`;
      } else {
        await invoke("update_install"); // 2ndScreen closes and the installer reopens it
      }
    } catch (e) {
      updateMsg = String(e?.message ?? e);
    }
    updateBusy = false;
    render();
  };
  return h("div", { class: "card", style: { maxWidth: "720px", marginBottom: "14px" } },
    h("div", { class: "row" }, h("b", { class: "grow" }, `2ndScreen ${appInfo.version}`),
      appInfo.updates ? h("button", { class: "btn small", disabled: updateBusy, onclick: () => run("check") }, "Check for updates") : null),
    p ? h("div", { class: "row update-row" },
      h("span", { class: "grow" }, h("b", {}, `Version ${p.version} is available.`), p.notes ? h("small", { class: "hint update-notes" }, p.notes) : null),
      h("button", { class: "btn primary", disabled: updateBusy, onclick: () => run("install") }, "Update & restart")) : null,
    h("small", { id: "update-msg", class: "hint" }, updateMsg || (appInfo.updates
      ? "2ndScreen checks for a new version when it starts and every few hours, and shows a banner on the deck. Nothing installs until you tap Update & restart."
      : "This build doesn't check for updates (it isn't a signed release build).")),
    h("div", { style: { marginTop: "10px" } },
      check(() => cfg.startWithWindows ?? appInfo.installed, (v) => (cfg.startWithWindows = v), "Start 2ndScreen with Windows")));
}

function renderAdvanced() {
  cfg.obs ??= { enabled: true };
  const O = cfg.obs;
  queueMicrotask(refreshObsStatus);
  if (!appInfo) refreshAppInfo();
  return h("div", {},
    h("h2", {}, "Advanced"),
    updatesCard(),
    h("div", { class: "card", style: { maxWidth: "720px" } },
      h("div", { class: "row" }, h("b", { class: "grow" }, "OBS connection"), h("span", { id: "obs-adv-status", class: "subtle" })),
      check(() => O.enabled !== false, (v) => (O.enabled = v), "Control OBS from the deck"),
      h("div", { class: "two" },
        field("Port", num(() => O.port, (v) => setOpt(O, "port", v), { placeholder: "from OBS (4455)" })),
        field("Password", h("input", {
          type: "password", value: O.password ?? "", placeholder: "read from OBS automatically",
          oninput: (e) => { setOpt(O, "password", e.target.value); touch(); },
        }))),
      h("small", { class: "hint" }, "Leave these blank and 2ndScreen reads them from OBS's own WebSocket settings. Turn the server on in OBS under Tools → WebSocket Server Settings.")),
    h("div", { class: "card", style: { maxWidth: "720px", marginTop: "14px" } },
      h("b", {}, "Config file"),
      h("p", { class: "subtle" }, "Everything here is stored in config.json. You can edit it by hand too, and the deck reloads when it changes."),
      h("button", { class: "btn", onclick: () => invoke("open_config") }, "Open config.json in Notepad")));
}

// ------------------------------------------------------------------ boot
for (const b of document.querySelectorAll(".side button")) {
  b.addEventListener("click", () => { section = b.dataset.section; stopRecording?.(); render(); });
}
$("save").addEventListener("click", save);
$("revert").addEventListener("click", () => { if (confirm("Discard your unsaved changes?")) load(); });
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && !stopRecording) { e.preventDefault(); save(); }
});

listen("config-changed", async () => {
  const disk = JSON.stringify(await invoke("get_config").catch(() => null));
  if (disk === savedJson) { // our own save, or an app installed a plugin
    await loadPlugins(invoke);
    return render();
  }
  if (!isDirty()) return load();
  const bn = $("banner");
  bn.hidden = false;
  bn.replaceChildren("config.json was changed outside Settings.",
    h("button", { class: "btn small", onclick: () => load() }, "Load it (discard my changes)"),
    h("button", { class: "btn small ghost", onclick: () => (bn.hidden = true) }, "Keep editing"));
});

appWindow.onCloseRequested((e) => {
  if (isDirty() && !confirm("You have unsaved changes. Close Settings anyway?")) e.preventDefault();
});

// Drag buttons in the preview: onto a slot to move/swap, onto a page tab to move pages.
enableDrag($("main"), {
  item: ".pv",
  onTap: (el) => { sel.slot = +el.dataset.index; render(); },
  onDrop: (src, target) => {
    const p = page();
    p.buttons ??= [];
    const from = +src.dataset.index;
    if (target.dataset.drop === "slot") {
      const to = +target.dataset.index;
      while (p.buttons.length <= Math.max(from, to)) p.buttons.push(null);
      [p.buttons[from], p.buttons[to]] = [p.buttons[to], p.buttons[from]];
      sel.slot = to;
    } else if (target.dataset.drop === "page") {
      const di = +target.dataset.page;
      const dest = cfg.pages[di];
      if (!dest || di === sel.page) return;
      dest.buttons ??= [];
      const { cols, rows } = dims(dest);
      let free = -1;
      for (let k = 0; k < cols * rows; k++) if (!dest.buttons[k]) { free = k; break; }
      if (free < 0) return toast(`"${dest.name}" has no empty slot`, true);
      while (dest.buttons.length <= free) dest.buttons.push(null);
      dest.buttons[free] = p.buttons[from];
      p.buttons[from] = null;
      toast(`Moved to ${dest.name}`);
    }
    touch(true);
  },
});

// Open on a specific button (from the deck's Arrange mode).
const selectButton = ({ page: pg, slot }) => {
  if (!cfg || pg == null || pg >= cfg.pages.length) return;
  section = "buttons";
  sel = { page: pg, slot };
  render();
};
listen("settings-select", (e) => selectButton(e.payload));

setupFileDrop();
[displays, openWindows] = await Promise.all([
  invoke("list_displays").catch(() => []),
  invoke("list_windows").catch(() => []),
]);
await load();
const first = await invoke("take_settings_selection").catch(() => null);
if (first) selectButton({ page: first[0], slot: first[1] });
obs.start();
