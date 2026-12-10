// Config shape helpers shared by the deck and Settings.
//
// The widget area is a pinned top widget plus swipeable pages below it:
//   "widgets": {
//     "location": { "place", "latitude", "longitude", "fahrenheit" },  // shared by weather widgets
//     "top":   { "type": "now", ... },
//     "pages": [ { "type": "forecast" }, { "type": "league", ... } ]
//   }
// Profiles keep `match` (apps) and `page` (button page), and `show` names the
// swipe page (by widget type) to jump to while that app is in front.
//
// Older configs listed widgets per profile; migrateWidgets() converts them.

const LOC_KEYS = ["place", "latitude", "longitude", "fahrenheit"];
const TIME_KEYS = ["seconds", "hour12"];
const TOP_TYPES = new Set(["clock", "weather", "now"]);

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] != null).map((k) => [k, o[k]]));

export function migrateWidgets(cfg) {
  if (cfg.widgets?.top) return cfg;
  const all = (cfg.profiles ?? []).flatMap((p) => p.widgets ?? []);
  const wx = all.find((w) => w.type === "weather") ?? {};
  const clock = all.find((w) => w.type === "clock") ?? {};
  const pages = [{ type: "forecast" }];
  const seen = new Set([...TOP_TYPES, "forecast"]);
  for (const w of all) {
    if (seen.has(w.type)) continue;
    seen.add(w.type);
    const { grow, ...rest } = w; // eslint-disable-line no-unused-vars
    pages.push(rest);
  }
  cfg.widgets = { location: pick(wx, LOC_KEYS), top: { type: "now", ...pick(clock, TIME_KEYS) }, pages };
  for (const p of cfg.profiles ?? []) {
    if (p.show == null) {
      const t = (p.widgets ?? []).find((w) => !TOP_TYPES.has(w.type))?.type;
      if (t) p.show = t;
    }
  }
  return cfg;
}

/** Options for one widget: its type's defaults, the shared location, then its own settings. */
export function widgetOptions(type, w, location) {
  const usesLocation = type?.fields?.some((f) => f.key === "latitude") || type?.usesLocation;
  return { ...(type?.defaults ?? {}), ...(usesLocation ? location ?? {} : {}), ...w };
}
