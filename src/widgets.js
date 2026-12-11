// Widgets for the deck's widget area. Each type has:
//   title, description, defaults (options), fields (for the settings editor)
//   create(host, options, ctx) -> { destroy() }
// ctx = { invoke, discord }

import { chatChannels } from "./discord.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mmss = (sec) => {
  sec = Math.max(0, Math.floor(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};
const kfmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

// ------------------------------------------------------------------ clock
const clock = {
  title: "Clock",
  description: "Big clock and date.",
  defaults: { seconds: false, hour12: true },
  fields: [
    { key: "seconds", label: "Show seconds", type: "bool" },
    { key: "hour12", label: "12-hour time", type: "bool" },
  ],
  create(host, o) {
    host.classList.add("w-clock");
    host.innerHTML = `<div class="c-time"></div><div class="c-date"></div>`;
    const [t, d] = host.children;
    const tick = () => {
      const now = new Date();
      t.textContent = now.toLocaleTimeString([], {
        hour: "numeric", minute: "2-digit", second: o.seconds ? "2-digit" : undefined, hour12: o.hour12,
      });
      d.textContent = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    };
    tick();
    const id = setInterval(tick, 1000);
    return { destroy: () => clearInterval(id) };
  },
};

// ------------------------------------------------------------------ weather
// Open-Meteo: free, no API key. Conditions use WMO weather codes.
const WMO = {
  0: ["Clear", "☀️", "🌙"], 1: ["Mostly clear", "🌤️", "🌙"], 2: ["Partly cloudy", "⛅", "☁️"], 3: ["Cloudy", "☁️", "☁️"],
  45: ["Fog", "🌫️"], 48: ["Freezing fog", "🌫️"],
  51: ["Light drizzle", "🌦️", "🌧️"], 53: ["Drizzle", "🌦️", "🌧️"], 55: ["Heavy drizzle", "🌧️"],
  56: ["Freezing drizzle", "🌧️"], 57: ["Freezing drizzle", "🌧️"],
  61: ["Light rain", "🌦️", "🌧️"], 63: ["Rain", "🌧️"], 65: ["Heavy rain", "🌧️"],
  66: ["Freezing rain", "🌧️"], 67: ["Freezing rain", "🌧️"],
  71: ["Light snow", "🌨️"], 73: ["Snow", "🌨️"], 75: ["Heavy snow", "❄️"], 77: ["Snow grains", "🌨️"],
  80: ["Showers", "🌦️", "🌧️"], 81: ["Showers", "🌧️"], 82: ["Heavy showers", "⛈️"],
  85: ["Snow showers", "🌨️"], 86: ["Heavy snow showers", "❄️"],
  95: ["Thunderstorm", "⛈️"], 96: ["Thunderstorm, hail", "⛈️"], 99: ["Thunderstorm, hail", "⛈️"],
};
const wmo = (code, day = 1) => {
  const [text, icon, night] = WMO[code] ?? ["—", "🌡️"];
  return { text, icon: day ? icon : (night ?? icon) };
};
const compass = (deg) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(deg / 45) % 8];
const hourLabel = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric" }).replace(/\s/g, "").toLowerCase();
const timeLabel = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();

// One fetch per location, shared by every weather widget on screen.
const wxFeeds = new Map();
const LOCATION_FIELDS = [
  { key: "fahrenheit", label: "Fahrenheit and mph", type: "bool" },
  { key: "place", label: "Place name", type: "text" },
  { key: "latitude", label: "Latitude", type: "number" },
  { key: "longitude", label: "Longitude", type: "number" },
];
export const WEATHER_DEFAULTS = { place: "American Fork, UT", latitude: 40.3769, longitude: -111.7958, fahrenheit: true };
export { LOCATION_FIELDS };

function weatherFeed(o, onData) {
  const key = [o.latitude, o.longitude, !!o.fahrenheit].join();
  let f = wxFeeds.get(key);
  if (!f) {
    const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
      latitude: o.latitude, longitude: o.longitude, timezone: "auto", forecast_days: 8,
      current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m,wind_gusts_10m,wind_direction_10m",
      hourly: "temperature_2m,weather_code,precipitation_probability,is_day",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
      temperature_unit: o.fahrenheit ? "fahrenheit" : "celsius",
      wind_speed_unit: o.fahrenheit ? "mph" : "kmh",
    });
    f = { subs: new Set(), data: null, failed: false, timer: null };
    f.load = async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        f.data = await res.json();
        f.failed = false;
        f.timer = setTimeout(f.load, 10 * 60_000);
      } catch {
        f.failed = true;
        f.timer = setTimeout(f.load, 60_000);
      }
      for (const cb of f.subs) cb(f.data, f.failed);
    };
    wxFeeds.set(key, f);
    f.load();
  }
  f.subs.add(onData);
  if (f.data || f.failed) onData(f.data, f.failed);
  return () => {
    f.subs.delete(onData);
    if (!f.subs.size) { clearTimeout(f.timer); wxFeeds.delete(key); }
  };
}

/** Index of the first hourly slot after the current hour. */
const nextHour = (d) => {
  const hourNow = d.current.time.slice(0, 13);
  return Math.max(0, d.hourly.time.findIndex((t) => t.slice(0, 13) > hourNow));
};
const sunLine = (d) => d.current.is_day
  ? `🌇 Sunset ${timeLabel(d.daily.sunset[0])}`
  : `🌅 Sunrise ${timeLabel(d.current.time < d.daily.sunrise[0] ? d.daily.sunrise[0] : d.daily.sunrise[1])}`;
const windLine = (c, o) =>
  `💨 ${Math.round(c.wind_speed_10m)} ${o.fahrenheit ? "mph" : "km/h"} ${compass(c.wind_direction_10m)}${c.wind_gusts_10m > c.wind_speed_10m + 5 ? `, gusts ${Math.round(c.wind_gusts_10m)}` : ""}`;

const weather = {
  title: "Weather",
  description: "Current conditions, today's high/low and the next few hours, from Open-Meteo (free, no account). Refreshes every 10 minutes.",
  usesLocation: true,
  defaults: { ...WEATHER_DEFAULTS, hours: 6 },
  fields: [{ key: "hours", label: "Hours ahead", type: "number" }],
  create(host, o) {
    host.classList.add("w-weather");
    host.innerHTML = `<div class="wx-wait">Loading weather…</div>`;
    const deg = "°";
    const r = Math.round;
    const draw = (d, failed) => {
      if (!d) { if (failed) host.innerHTML = `<div class="wx-wait">Weather unavailable. Retrying…</div>`; return; }
      const c = d.current, day = d.daily;
      const now = wmo(c.weather_code, c.is_day);
      const start = nextHour(d);
      const hours = [];
      for (let i = start; i < start + Math.max(0, Math.min(12, o.hours)) && i < d.hourly.time.length; i++) {
        const w = wmo(d.hourly.weather_code[i], d.hourly.is_day[i]);
        const p = d.hourly.precipitation_probability[i];
        hours.push(`<div class="wx-h"><span class="wx-ht">${hourLabel(d.hourly.time[i])}</span><span class="wx-hi">${w.icon}</span>` +
          `<span class="wx-htemp">${r(d.hourly.temperature_2m[i])}${deg}</span><span class="wx-hp">${p >= 10 ? `💧${p}%` : "&nbsp;"}</span></div>`);
      }
      host.innerHTML = `
        <div class="wx-now">
          <div class="wx-icon">${now.icon}</div>
          <div class="wx-temp">${r(c.temperature_2m)}${deg}</div>
          <div class="wx-meta">
            <div class="wx-cond">${esc(now.text)}</div>
            <div class="wx-place">${esc(o.place)}</div>
            <div class="wx-hl">H ${r(day.temperature_2m_max[0])}${deg} · L ${r(day.temperature_2m_min[0])}${deg} · Feels ${r(c.apparent_temperature)}${deg}</div>
          </div>
        </div>
        <div class="wx-stats">
          <span>${windLine(c, o)}</span>
          <span>💧 ${c.relative_humidity_2m}% humidity</span>
          <span>☔ ${day.precipitation_probability_max[0] ?? 0}% today</span>
          <span>${sunLine(d)}</span>
        </div>
        ${hours.length ? `<div class="wx-hours">${hours.join("")}</div>` : ""}`;
    };
    const stop = weatherFeed(o, draw);
    return { destroy: stop };
  },
};

// ------------------------------------------------------------------ time, date & weather
// The pinned top widget: a big clock and date with the current conditions under it.
const now = {
  title: "Time, date & weather",
  description: "Big clock and date with the current weather underneath. Uses the weather location above.",
  usesLocation: true,
  defaults: { ...WEATHER_DEFAULTS, seconds: false, hour12: true, details: true },
  fields: [
    { key: "seconds", label: "Show seconds", type: "bool" },
    { key: "hour12", label: "12-hour time", type: "bool" },
    { key: "details", label: "Wind, humidity, rain and sunrise/sunset", type: "bool" },
  ],
  create(host, o) {
    host.classList.add("w-now");
    host.innerHTML = `
      <div class="nw-clock"><div class="nw-time"></div><div class="nw-date"></div></div>
      <div class="nw-wx"><div class="wx-wait">Loading weather…</div></div>`;
    const [clockEl, wxEl] = host.children;
    const [t, dEl] = clockEl.children;
    const tick = () => {
      const n = new Date();
      t.textContent = n.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: o.seconds ? "2-digit" : undefined, hour12: o.hour12 });
      dEl.textContent = n.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    };
    tick();
    const id = setInterval(tick, 1000);
    const r = Math.round;
    const draw = (d, failed) => {
      if (!d) { if (failed) wxEl.innerHTML = `<div class="wx-wait">Weather unavailable. Retrying…</div>`; return; }
      const c = d.current, day = d.daily;
      const w = wmo(c.weather_code, c.is_day);
      wxEl.innerHTML = `
        <div class="nw-row">
          <div class="nw-icon">${w.icon}</div>
          <div class="nw-temp">${r(c.temperature_2m)}°</div>
          <div class="nw-meta">
            <div class="nw-cond">${esc(w.text)}</div>
            <div class="nw-sub">H ${r(day.temperature_2m_max[0])}° · L ${r(day.temperature_2m_min[0])}° · Feels ${r(c.apparent_temperature)}°</div>
            <div class="nw-sub">${esc(o.place)}</div>
          </div>
        </div>
        ${o.details ? `<div class="nw-stats">
          <span>${windLine(c, o)}</span><span>💧 ${c.relative_humidity_2m}%</span>
          <span>☔ ${day.precipitation_probability_max[0] ?? 0}% today</span><span>${sunLine(d)}</span></div>` : ""}`;
    };
    const stop = weatherFeed(o, draw);
    return { destroy() { clearInterval(id); stop(); } };
  },
};

// ------------------------------------------------------------------ forecast
const forecast = {
  title: "Forecast",
  description: "The next hours and the next 7 days. Uses the weather location above.",
  usesLocation: true,
  defaults: { ...WEATHER_DEFAULTS, hours: 8, days: 7 },
  fields: [
    { key: "hours", label: "Hours ahead", type: "number" },
    { key: "days", label: "Days", type: "number" },
  ],
  create(host, o) {
    host.classList.add("w-forecast");
    host.innerHTML = `<div class="wx-wait">Loading forecast…</div>`;
    const r = Math.round;
    const draw = (d, failed) => {
      if (!d) { if (failed) host.innerHTML = `<div class="wx-wait">Forecast unavailable. Retrying…</div>`; return; }
      const start = nextHour(d);
      const hours = [];
      for (let i = start; i < start + Math.max(0, Math.min(12, o.hours)) && i < d.hourly.time.length; i++) {
        const w = wmo(d.hourly.weather_code[i], d.hourly.is_day[i]);
        const p = d.hourly.precipitation_probability[i];
        hours.push(`<div class="fc-h"><span class="fc-ht">${hourLabel(d.hourly.time[i])}</span><span class="fc-hic">${w.icon}</span>` +
          `<span class="fc-htemp">${r(d.hourly.temperature_2m[i])}°</span><span class="fc-hp">${p >= 10 ? `${p}%` : "&nbsp;"}</span></div>`);
      }
      const day = d.daily;
      const n = Math.max(1, Math.min(day.time.length, o.days));
      const lo = Math.min(...day.temperature_2m_min.slice(0, n)), hi = Math.max(...day.temperature_2m_max.slice(0, n));
      const span = Math.max(1, hi - lo);
      const days = [];
      for (let i = 0; i < n; i++) {
        const w = wmo(day.weather_code[i], 1);
        const name = i === 0 ? "Today" : new Date(`${day.time[i]}T12:00`).toLocaleDateString([], { weekday: "short" });
        const p = day.precipitation_probability_max[i] ?? 0;
        const a = (day.temperature_2m_min[i] - lo) / span * 100, b = (day.temperature_2m_max[i] - lo) / span * 100;
        days.push(`<div class="fc-d">
          <span class="fc-dn">${name}</span><span class="fc-di">${w.icon}</span>
          <span class="fc-dp">${p >= 10 ? `${p}%` : ""}</span>
          <span class="fc-lo">${r(day.temperature_2m_min[i])}°</span>
          <span class="fc-bar"><i style="left:${a}%;right:${100 - b}%"></i></span>
          <span class="fc-hi">${r(day.temperature_2m_max[i])}°</span></div>`);
      }
      host.innerHTML = `
        <div class="fc-title"><span>Forecast</span><small>${esc(o.place)}</small></div>
        ${hours.length ? `<div class="fc-hours">${hours.join("")}</div>` : ""}
        <div class="fc-days">${days.join("")}</div>`;
    };
    const stop = weatherFeed(o, draw);
    return { destroy: stop };
  },
};

// ------------------------------------------------------------------ League
// Data Dragon (Riot's public static-data CDN) for champion/item art and prices.
let ddPromise = null;
function ddragon() {
  ddPromise ??= (async () => {
    const versions = await (await fetch("https://ddragon.leagueoflegends.com/api/versions.json")).json();
    const v = versions[0];
    const items = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/item.json`)).json();
    const champs = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/champion.json`)).json();
    const champByName = {};
    for (const c of Object.values(champs.data)) {
      champByName[c.name.toLowerCase()] = c.id;
      champByName[c.id.toLowerCase()] = c.id;
    }
    return { v, items: items.data, champByName };
  })().catch(() => null);
  return ddPromise;
}

const DRAGON_COLORS = {
  Fire: "#ff6b3d", Earth: "#c08a4a", Water: "#3ec7d8", Air: "#c9d6e3",
  Hextech: "#4fb6ff", Chemtech: "#9be15d", Elder: "#e9d38a",
};

const league = {
  title: "League of Legends: live match",
  description: "Game clock, your stats, objective timers and both teams' scoreboard. Uses League's local live-game data, available once a match has loaded.",
  defaults: {
    objectives: true, scoreboard: true, items: true,
    dragonRespawn: 300, elderRespawn: 360, baronRespawn: 360, inhibRespawn: 300,
  },
  fields: [
    { key: "objectives", label: "Objective timers", type: "bool" },
    { key: "scoreboard", label: "Scoreboard", type: "bool" },
    { key: "items", label: "Items on scoreboard", type: "bool" },
    { key: "dragonRespawn", label: "Dragon respawn (s)", type: "number" },
    { key: "elderRespawn", label: "Elder respawn (s)", type: "number" },
    { key: "baronRespawn", label: "Baron respawn (s)", type: "number" },
    { key: "inhibRespawn", label: "Inhibitor respawn (s)", type: "number" },
  ],

  create(host, o, { invoke }) {
    host.classList.add("w-league");
    let data = null, fetchedAt = 0, dd = null, pollTimer, alive = true;
    ddragon().then((d) => { dd = d; if (data) render(); });

    const gameNow = () => (data ? data.gameData.gameTime + (performance.now() - fetchedAt) / 1000 : 0);

    const champId = (p) => {
      const raw = (p.rawChampionName || "").replace("game_character_displayname_", "");
      return dd?.champByName[(p.championName || "").toLowerCase()] ?? dd?.champByName[raw.toLowerCase()] ?? raw;
    };
    const champImg = (p, cls = "") =>
      dd ? `<img class="${cls}" src="https://ddragon.leagueoflegends.com/cdn/${dd.v}/img/champion/${esc(champId(p))}.png" onerror="this.style.visibility='hidden'">`
         : `<span class="${cls} noimg">${esc((p.championName || "?")[0])}</span>`;
    const itemGold = (it) => (dd?.items[it.itemID]?.gold?.total ?? it.price ?? 0) * Math.max(1, it.count || 1);
    const playerGold = (p) => (p.items || []).reduce((s, it) => s + itemGold(it), 0);

    function waiting(msg) {
      host.innerHTML = `<div class="lg-wait"><div class="lg-wait-icon">⚔️</div>
        <div class="lg-wait-title">Waiting for a League match…</div>
        <div class="lg-wait-sub">${esc(msg)}</div></div>`;
    }

    function render() {
      const g = data.gameData;
      const players = data.allPlayers || [];
      const ap = data.activePlayer || {};
      const isMe = (p) => (ap.riotId && p.riotId === ap.riotId) || (ap.summonerName && p.summonerName === ap.summonerName);
      const me = players.find(isMe) || players[0];
      const myTeam = me?.team ?? "ORDER";
      const allies = players.filter((p) => p.team === myTeam);
      const enemies = players.filter((p) => p.team !== myTeam);

      // names -> team (event KillerName may be riot id, game name or summoner name)
      const teamByName = new Map();
      for (const p of players) for (const k of [p.riotId, p.riotIdGameName, p.summonerName]) if (k) teamByName.set(k, p.team);
      const teamOf = (n) => teamByName.get(n) ?? teamByName.get(String(n ?? "").split("#")[0]) ?? null;

      const dragons = { ORDER: [], CHAOS: [] };
      const grubs = { ORDER: 0, CHAOS: 0 }, heralds = { ORDER: 0, CHAOS: 0 }, barons = { ORDER: 0, CHAOS: 0 };
      let lastDragon = null, lastBaron = null;
      const inhibs = new Map();
      for (const e of data.events?.Events ?? []) {
        const t = teamOf(e.KillerName);
        switch (e.EventName) {
          case "DragonKill": if (t) dragons[t].push(e.DragonType); lastDragon = e; break;
          case "BaronKill": if (t) barons[t]++; lastBaron = e; break;
          case "HeraldKill": if (t) heralds[t]++; break;
          case "HordeKill": if (t) grubs[t]++; break;
          case "InhibKilled": inhibs.set(e.InhibKilled, e.EventTime); break;
          case "InhibRespawned": inhibs.delete(e.InhibRespawned); break;
        }
      }
      const teamKills = (ps) => ps.reduce((s, p) => s + (p.scores?.kills || 0), 0);
      const allyKills = teamKills(allies), enemyKills = teamKills(enemies);
      const allyGold = allies.reduce((s, p) => s + playerGold(p), 0);
      const enemyGold = enemies.reduce((s, p) => s + playerGold(p), 0);

      // --- header + you
      const sc = me?.scores || {};
      const minutes = Math.max(g.gameTime / 60, 1);
      const kp = allyKills ? Math.round(((sc.kills || 0) + (sc.assists || 0)) * 100 / allyKills) : 0;
      let html = `
        <div class="lg-top">
          <div class="lg-clock" data-clock>${mmss(g.gameTime)}</div>
          <div class="lg-score"><span class="ally">${allyKills}</span><span class="vs">vs</span><span class="enemy">${enemyKills}</span></div>
          <div class="lg-mode">${esc(({ 11: "Summoner's Rift", 12: "Howling Abyss" })[g.mapNumber] ?? g.gameMode)}${g.gameMode && g.gameMode !== "CLASSIC" && g.mapNumber === 11 ? ` · ${esc(g.gameMode)}` : ""}</div>
        </div>
        <div class="lg-me">
          ${me ? champImg(me, "lg-me-img") : ""}
          <div class="lg-me-main">
            <div class="lg-me-name">${esc(me?.championName)} <span class="lvl">Lv ${ap.level ?? me?.level ?? ""}</span></div>
            <div class="lg-me-kda">${sc.kills ?? 0} / <span class="d">${sc.deaths ?? 0}</span> / ${sc.assists ?? 0}</div>
          </div>
          <div class="lg-me-stats">
            <div><b>${sc.creepScore ?? 0}</b><span>CS · ${((sc.creepScore || 0) / minutes).toFixed(1)}/m</span></div>
            <div><b class="gold">${Math.floor(ap.currentGold ?? 0)}</b><span>gold</span></div>
            <div><b>${kp}%</b><span>kill part.</span></div>
            <div><b>${Math.round(sc.wardScore ?? 0)}</b><span>vision</span></div>
          </div>
        </div>`;

      // --- objectives (Summoner's Rift only: map 11)
      if (o.objectives && (g.mapNumber == null || g.mapNumber === 11)) {
        const soul = dragons.ORDER.length >= 4 || dragons.CHAOS.length >= 4;
        let dragonAt = null, dragonLabel = "Dragon";
        if (lastDragon) {
          const elderNext = soul || lastDragon.DragonType === "Elder";
          dragonLabel = elderNext ? "Elder" : "Dragon";
          dragonAt = lastDragon.EventTime + (elderNext ? o.elderRespawn : o.dragonRespawn);
        }
        const timer = (label, at, icon) => `
          <div class="lg-obj">
            <div class="lg-obj-icon">${icon}</div>
            <div><div class="lg-obj-label">${label}</div>
            <div class="lg-obj-time" ${at != null ? `data-until="${at}"` : ""}>${at != null ? "" : "not taken yet"}</div></div>
          </div>`;
        const drakeChips = (t) => dragons[t].map((d) => `<i style="background:${DRAGON_COLORS[d] ?? "#999"}" title="${esc(d)}"></i>`).join("");
        const downInhibs = [...inhibs.entries()].map(([name, at]) => {
          const lane = /_L1$/.test(name) ? "Top" : /_C1$/.test(name) ? "Mid" : /_R1$/.test(name) ? "Bot" : "";
          const ours = (/_T1_/.test(name) ? "ORDER" : "CHAOS") === myTeam;
          return `<span class="lg-inhib ${ours ? "ally" : "enemy"}">${ours ? "Our" : "Their"} ${lane} inhib <b data-until="${at + o.inhibRespawn}"></b></span>`;
        }).join("");
        html += `
          <div class="lg-objs">
            ${timer(dragonLabel, dragonAt, "🐉")}
            ${timer("Baron", lastBaron ? lastBaron.EventTime + o.baronRespawn : null, "🟣")}
            <div class="lg-teamobj">
              <div class="row ally"><span>Us</span><span class="chips">${drakeChips(myTeam)}</span>
                <span class="mini">🪲${grubs[myTeam]} · 👁${heralds[myTeam]} · 🟣${barons[myTeam]}</span></div>
              <div class="row enemy"><span>Them</span><span class="chips">${drakeChips(myTeam === "ORDER" ? "CHAOS" : "ORDER")}</span>
                <span class="mini">🪲${grubs[myTeam === "ORDER" ? "CHAOS" : "ORDER"]} · 👁${heralds[myTeam === "ORDER" ? "CHAOS" : "ORDER"]} · 🟣${barons[myTeam === "ORDER" ? "CHAOS" : "ORDER"]}</span></div>
            </div>
          </div>
          ${downInhibs ? `<div class="lg-inhibs">${downInhibs}</div>` : ""}`;
      }

      // --- scoreboard
      if (o.scoreboard) {
        const row = (p) => {
          const s = p.scores || {};
          const items = o.items
            ? `<div class="lg-items">${[...(p.items || [])].sort((a, b) => a.slot - b.slot).map((it) =>
                dd ? `<img src="https://ddragon.leagueoflegends.com/cdn/${dd.v}/img/item/${it.itemID}.png" title="${esc(it.displayName)}">`
                   : `<span title="${esc(it.displayName)}"></span>`).join("")}</div>`
            : "";
          const dead = p.isDead && p.respawnTimer > 0;
          return `<div class="lg-row ${isMe(p) ? "me" : ""} ${dead ? "dead" : ""}">
            <div class="lg-port">${champImg(p)}<span class="lv">${p.level}</span>
              ${dead ? `<span class="respawn" data-until="${g.gameTime + p.respawnTimer}" data-short></span>` : ""}</div>
            <div class="lg-who"><div>${esc(p.championName)}</div><small>${esc(p.riotIdGameName || p.summonerName || "")}</small></div>
            <div class="lg-kda">${s.kills ?? 0}/${s.deaths ?? 0}/${s.assists ?? 0}</div>
            <div class="lg-cs">${s.creepScore ?? 0}</div>
            ${items}
          </div>`;
        };
        const diff = allyGold - enemyGold;
        html += `
          <div class="lg-board">
            <div class="lg-team ally"><span>Your team</span><span class="ig">items ${kfmt(allyGold)}</span></div>
            ${allies.map(row).join("")}
            <div class="lg-team enemy"><span>Enemy team</span><span class="ig">items ${kfmt(enemyGold)}
              <b class="${diff >= 0 ? "up" : "down"}">${diff >= 0 ? "+" : "−"}${kfmt(Math.abs(diff))}</b></span></div>
            ${enemies.map(row).join("")}
          </div>`;
      }
      host.innerHTML = html;
      tick();
    }

    // Smoothly count the clock and timers between polls.
    function tick() {
      if (!data) return;
      const now = gameNow();
      for (const el of host.querySelectorAll("[data-clock]")) el.textContent = mmss(now);
      for (const el of host.querySelectorAll("[data-until]")) {
        const left = +el.dataset.until - now;
        el.textContent = left > 0 ? mmss(left) : el.hasAttribute("data-short") ? "" : "up";
        el.classList.toggle("ready", left <= 0);
      }
    }

    async function poll() {
      if (!alive) return;
      try {
        const d = await invoke("league_data");
        if (!d?.gameData) throw new Error("not-in-game");
        data = d;
        fetchedAt = performance.now();
        render();
        pollTimer = setTimeout(poll, 1000);
      } catch (e) {
        data = null;
        const msg = String(e?.message ?? e);
        waiting(msg === "not-in-game"
          ? "Live stats appear here once you've loaded into a game. Lobby and champ select don't count."
          : msg);
        pollTimer = setTimeout(poll, 3000);
      }
    }

    waiting("Checking…");
    poll();
    const tickId = setInterval(tick, 250);
    return { destroy() { alive = false; clearTimeout(pollTimer); clearInterval(tickId); } };
  },
};

// ------------------------------------------------------------------ Discord
// Your current voice channel: who's in it (lit up while talking, with a glow
// when they've just joined) and the channel's chat. Data: ./discord.js.
const cdn = "https://cdn.discordapp.com";
const avatarUrl = (u) => {
  if (!u) return `${cdn}/embed/avatars/0.png`;
  if (u.avatar) return `${cdn}/avatars/${u.id}/${u.avatar}.${u.avatar.startsWith("a_") ? "gif" : "png"}?size=96`;
  let n = 0;
  try { n = Number((BigInt(u.id) >> 22n) % 6n); } catch { /* ignore */ }
  return `${cdn}/embed/avatars/${n}.png`;
};
const clockTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Message text with mentions, custom emoji and links tidied up. */
function messageHtml(m) {
  const users = new Map((m.mentions ?? []).map((u) => [u.id, u.global_name || u.username]));
  return String(m.content ?? "").split(/(<a?:\w+:\d+>|<@!?\d+>|<@&\d+>|<#\d+>|https?:\/\/\S+)/).map((part, i) => {
    if (i % 2 === 0) return esc(part);
    let x;
    if ((x = part.match(/^<(a?):(\w+):(\d+)>$/))) return `<img class="dc-emoji" alt=":${esc(x[2])}:" onerror="this.replaceWith(this.alt)" src="${cdn}/emojis/${x[3]}.${x[1] ? "gif" : "png"}?size=48">`;
    if ((x = part.match(/^<@!?(\d+)>$/))) return `<span class="dc-mention">@${esc(users.get(x[1]) ?? "user")}</span>`;
    if (/^<@&/.test(part)) return `<span class="dc-mention">@role</span>`;
    if (/^<#/.test(part)) return `<span class="dc-mention">#channel</span>`;
    try { const u = new URL(part); return `<span class="dc-link">${esc(u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? "/…" : ""))}</span>`; }
    catch { return esc(part); }
  }).join("");
}

const DISCORD_WAIT = {
  off: ["Discord isn't set up yet", "Add your Discord app in Settings → Widgets & profiles → Discord."],
  "not-running": ["Discord isn't running", "Open Discord and this connects by itself."],
  connecting: ["Connecting to Discord…", ""],
  authorizing: ["Approve 2ndScreen in Discord", "Discord is showing an \"Authorize\" window on your main screen."],
  error: ["Discord refused the connection", ""],
};

const discord = {
  title: "Discord: voice channel & chat",
  description: "Who's in your current voice channel (lit up while they talk, glowing when they've just joined) and chat, live. Add text channels (like #general in a few servers) and flip between them with the tabs. Tap the message box to type on your keyboard; Enter posts it as you. Needs the one-time Discord setup above.",
  defaults: { chat: true, compose: true, channels: [] },
  fields: [
    { key: "chat", label: "Show the chat", type: "bool" },
    { key: "compose", label: "Message box (type with your keyboard)", type: "bool" },
    { key: "channels", label: "Chat channels", type: "discord-channels" },
  ],
  create(host, o, { discord: hub, invoke }) {
    host.classList.add("w-discord");
    if (!hub) { host.innerHTML = `<div class="dc-wait">Discord isn't available here.</div>`; return { destroy() {} }; }
    hub.configureChat({ voice: !!o.chat, channels: o.chat ? chatChannels(o) : [] });

    // Two parts: everything above the message box is re-rendered as data
    // changes; the message box is built once so typing is never interrupted.
    const main = document.createElement("div");
    main.className = "dc-main";
    const compose = document.createElement("form");
    compose.className = "dc-compose";
    compose.hidden = true;
    compose.innerHTML = `<input class="dc-input" type="text" maxlength="2000" autocomplete="off" spellcheck="true" enterkeyhint="send">
      <button class="dc-send" type="submit" aria-label="Send">➤</button><div class="dc-note"></div>`;
    host.append(main, compose);
    const input = compose.querySelector(".dc-input"), note = compose.querySelector(".dc-note");
    let lastMain = "";

    // ---- the message box
    // The deck never takes focus (so your game keeps the keyboard). Tapping
    // the box lets it take focus until you send, press Esc or tap elsewhere;
    // then the game gets focus back.
    let typing = false, sending = false, noteTimer;
    const say = (msg, kind = "") => {
      note.textContent = msg;
      note.className = `dc-note ${kind}`;
      clearTimeout(noteTimer);
      if (msg && kind !== "busy") noteTimer = setTimeout(() => (note.textContent = ""), kind === "err" ? 8000 : 2500);
    };
    const release = () => {
      if (!typing || sending) return;
      typing = false;
      compose.classList.remove("typing");
      if (document.activeElement === input) input.blur();
      invoke("deck_focus", { on: false }).catch(() => {});
    };
    const startTyping = async () => {
      if (sending) return;
      if (!typing) {
        typing = true;
        compose.classList.add("typing");
        const ok = await invoke("deck_focus", { on: true }).catch(() => false);
        if (!ok) say("Windows wouldn't give the deck focus. Tap the box again.", "err");
      }
      input.focus();
    };
    input.addEventListener("pointerdown", (e) => { e.stopPropagation(); startTyping(); });
    compose.querySelector(".dc-send").addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); });
    compose.querySelector(".dc-send").addEventListener("click", (e) => { e.preventDefault(); send(); });
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); release(); } });
    // Losing focus for good (alt-tab, clicking another window) ends typing.
    input.addEventListener("blur", () => setTimeout(() => {
      if (typing && !sending && !(document.hasFocus() && document.activeElement === input)) release();
    }, 200));
    // Touching anything else on the deck ends typing first, so a key button
    // sends its keys to the game rather than this box.
    const outside = (e) => { if (typing && !compose.contains(e.target)) release(); };
    document.addEventListener("pointerdown", outside, true);
    compose.addEventListener("submit", (e) => { e.preventDefault(); send(); });

    async function send() {
      const text = input.value.trim();
      if (!text || sending || !hub.chat) return;
      sending = true;
      compose.classList.add("sending");
      say(`Sending to ${hub.chat.voice ? "🔊" : "#"}${hub.chat.name}…`, "busy");
      try {
        await hub.send(text);
        input.value = "";
        say("Sent", "ok");
      } catch (e) {
        say(String(e?.message ?? e), "err");
      } finally {
        sending = false;
        compose.classList.remove("sending");
        release();
      }
    }

    // ---- everything else
    main.addEventListener("pointerdown", (e) => {
      const tab = e.target.closest(".dc-tab");
      if (!tab) return;
      e.preventDefault();
      hub.select(tab.dataset.id);
    });

    const waiting = (title, sub, button) => {
      const next = `<div class="dc-wait"><div class="dc-logo">🎧</div><b>${esc(title)}</b>
        ${sub ? `<span>${esc(sub)}</span>` : ""}${button ? `<button class="dc-connect">${esc(button)}</button>` : ""}</div>`;
      compose.hidden = true;
      if (next === lastMain) return;
      main.innerHTML = lastMain = next;
      main.querySelector(".dc-connect")?.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); hub.login(); });
    };

    const render = () => {
      const s = hub.status;
      if (s.state === "needs-login") return waiting("Connect 2ndScreen to Discord", s.error ? `Last try: ${s.error}` : "Tap Connect, then approve it in the Discord window.", "Connect");
      if (s.state !== "ready") {
        const [t, sub] = DISCORD_WAIT[s.state] ?? ["Discord", ""];
        return waiting(t, s.error && s.state !== "connecting" ? s.error : sub);
      }
      if (!hub.channel && !hub.chat) return waiting("Not in a voice channel", o.chat ? "Join one, or add text channels to this widget in Settings." : "Join one and it shows up here.");

      const now = Date.now();
      // A steady order (by name); whoever's talking just lights up.
      const members = [...hub.members.values()].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
      const people = members.map((vs) => {
        const v = vs.voice_state ?? {};
        const deaf = v.self_deaf || v.deaf, muted = v.self_mute || v.mute || vs.mute;
        const cls = [hub.speaking.has(vs.user.id) && "talking", vs.joinedAt && now - vs.joinedAt < 10_000 && "joined", (deaf || muted) && "quiet"].filter(Boolean).join(" ");
        return `<div class="dc-person ${cls}"><div class="dc-av"><img src="${avatarUrl(vs.user)}">${deaf ? `<i>🔕</i>` : muted ? `<i>🔇</i>` : ""}</div><span>${esc(nameOf(vs))}</span></div>`;
      }).join("");

      const head = hub.channel
        ? `<div class="dc-head"><span class="dc-ch">🔊 ${esc(hub.channel.name)}</span><span class="dc-guild">${esc(hub.guild?.name ?? "")}</span><span class="dc-count">${members.length}</span></div>`
        : "";
      const parts = [head, hub.channel ? `<div class="dc-people">${people || `<span class="dc-empty">Nobody else is here.</span>`}</div>` : ""];

      const chat = o.chat ? hub.chat : null;
      if (chat) {
        // Tabs to flip between chats (only when there's more than one).
        const label = (c) => `${c.voice ? "🔊" : "#"}${esc(c.name)}`;
        if (hub.chats.length > 1) {
          parts.push(`<div class="dc-tabs">${hub.chats.map((c) => `<button class="dc-tab${c.id === chat.id ? " on" : ""}" data-id="${esc(c.id)}">
            <span class="dc-tname">${label(c)}</span>${c.guild && !c.voice ? `<small>${esc(c.guild)}</small>` : ""}${c.unread ? `<i>${c.unread > 99 ? "99+" : c.unread}</i>` : ""}</button>`).join("")}</div>`);
        } else if (!chat.voice) {
          parts.push(`<div class="dc-chat-title">${label(chat)}${chat.guild ? ` <small>${esc(chat.guild)}</small>` : ""}</div>`);
        }
        // Newest last; the list is laid out bottom-up (column-reverse) so it stays pinned to the latest.
        const rows = [
          ...hub.messages.map((m) => ({ at: Date.parse(m.timestamp) || 0, m })),
          ...(chat.voice ? hub.activity : []).map((a) => ({ at: a.at, a })),
        ].sort((x, y) => x.at - y.at);
        let prev = null;
        const html = rows.map(({ m, a, at }) => {
          if (a) { prev = null; return `<div class="dc-act ${a.kind}">${a.kind === "join" ? "→" : "←"} ${esc(a.name)} ${a.kind === "join" ? "joined" : "left"}</div>`; }
          const who = m.nick || m.author?.global_name || m.author?.username || "?";
          const same = prev && prev.author?.id === m.author?.id && at - (Date.parse(prev.timestamp) || 0) < 5 * 60_000;
          prev = m;
          const files = (m.attachments ?? []).map((f) => (/^image\//.test(f.content_type ?? "") || /\.(png|jpe?g|gif|webp)$/i.test(f.filename ?? ""))
            ? `<img class="dc-img" src="${esc(f.proxy_url || f.url)}">` : `<span class="dc-file">📎 ${esc(f.filename)}</span>`).join("");
          const extra = m.sticker_items?.length ? `<span class="dc-file">[sticker]</span>` : (!m.content && m.embeds?.length ? `<span class="dc-file">🔗 ${esc(m.embeds[0].title ?? "link")}</span>` : "");
          return `<div class="dc-msg${same ? " cont" : ""}">
            ${same ? `<div class="dc-mav"></div>` : `<img class="dc-mav" src="${avatarUrl(m.author)}">`}
            <div class="dc-body">${same ? "" : `<div class="dc-meta"><b style="${m.author_color ? `color:${esc(m.author_color)}` : ""}">${esc(who)}</b><time>${clockTime(m.timestamp)}</time></div>`}
              <div class="dc-text">${messageHtml(m)}${m.edited_timestamp ? ` <small>(edited)</small>` : ""}</div>${files}${extra}</div></div>`;
        }).reverse().join("");
        const empty = chat.error ? `Couldn't open this channel: ${esc(chat.error)}` : "No messages yet.";
        parts.push(`<div class="dc-chat">${html || `<div class="dc-empty">${empty}</div>`}</div>`);
      }
      compose.hidden = !(chat && o.compose);
      if (chat) input.placeholder = `Message ${chat.voice ? "🔊" : "#"}${chat.name}${chat.guild && !chat.voice ? ` (${chat.guild})` : ""}`;
      const next = parts.join("");
      if (next !== lastMain) { main.innerHTML = next; lastMain = next; }
    };
    const nameOf = (vs) => vs?.nick || vs?.user?.global_name || vs?.user?.username || "Someone";

    render();
    const stop = hub.watch(render);
    return {
      destroy() {
        stop();
        document.removeEventListener("pointerdown", outside, true);
        if (typing) { sending = false; release(); }
      },
    };
  },
};

// ------------------------------------------------------------------ T3 Code
// Reads T3 Code's local data (t3.rs): what each thread is doing, anything
// waiting on you, finished runs, and the plan limits T3 Code last fetched.
const T3_EXE = "%LOCALAPPDATA%\\Programs\\t3code\\T3 Code (Beta).exe";
const span = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 3600) return mmss(s);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const ago = (ms) => {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
};
const resetTime = (iso) => {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const soon = d - Date.now() < 20 * 3600_000;
  return soon ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { weekday: "short" }) + " " + d.toLocaleTimeString([], { hour: "numeric" });
};
const T3_ASK = { question: ["❓", "Has a question"], permission: ["🔐", "Needs permission"], secret: ["🔑", "Needs a secret"] };

const t3 = {
  title: "T3 Code: agents & usage",
  description: "What your T3 Code threads are working on and for how long, a loud card when one needs you to answer or approve something, a check when it's done, and how much of your plan's limits you have left. Tap a card to bring up T3 Code.",
  defaults: { recentHours: 12, maxThreads: 4, usage: true, providers: "Claude, Codex, Antigravity" },
  fields: [
    { key: "recentHours", label: "Show finished threads from the last (hours)", type: "number" },
    { key: "maxThreads", label: "Most threads to show", type: "number" },
    { key: "usage", label: "Plan usage left", type: "bool" },
    { key: "providers", label: "Usage for (comma-separated, in order; * = all)", type: "text" },
  ],
  create(host, o, { invoke }) {
    host.classList.add("w-t3");
    let data = null, err = null, alive = true, pollTimer, last = "";
    // Finished runs you've tapped (so their "Done" stops glowing).
    const seenKey = "t3-seen";
    let seen;
    try { seen = new Set(JSON.parse(localStorage.getItem(seenKey) || "[]")); } catch { seen = new Set(); }
    const saveSeen = () => { try { localStorage.setItem(seenKey, JSON.stringify([...seen].slice(-50))); } catch {} };
    const firstLoad = Date.now();

    const poll = async () => {
      try { data = await invoke("t3_status"); err = null; }
      catch (e) { err = String(e?.message ?? e); }
      if (!alive) return;
      render();
      pollTimer = setTimeout(poll, document.hidden ? 10_000 : 2000);
    };

    host.addEventListener("pointerdown", (e) => {
      const card = e.target.closest(".t3-card");
      if (!card) return;
      e.preventDefault();
      if (card.dataset.done) { seen.add(card.dataset.done); saveSeen(); render(); }
      invoke("launch", { target: T3_EXE, focus: true }).catch(() => {});
    });

    function threadCard(t, now) {
      const started = Date.parse(t.startedAt), finished = Date.parse(t.finishedAt);
      const where = t.project ? `<span class="t3-proj">${esc(t.project)}</span>` : "";
      if (t.status === "running") {
        const ask = t.ask && T3_ASK[t.ask.kind] ? T3_ASK[t.ask.kind] : null;
        const todo = t.todo ? `<div class="t3-todo"><div class="t3-todo-bar"><i style="width:${Math.round(t.todo.done * 100 / t.todo.total)}%"></i></div>
          <span>${t.todo.done}/${t.todo.total}${t.todo.now ? ` · ${esc(t.todo.now)}` : ""}</span></div>` : "";
        if (ask) {
          return `<div class="t3-card ask"><div class="t3-row"><span class="t3-icon">${ask[0]}</span>
            <div class="t3-main"><div class="t3-title">${esc(t.title)}</div>${where}</div>
            <span class="t3-time" data-since="${started}"></span></div>
            <div class="t3-ask"><b>${ask[1]}</b> ${esc(t.ask.text)}</div></div>`;
        }
        const d = t.doing;
        return `<div class="t3-card run"><div class="t3-row"><span class="t3-icon"><i class="t3-spin"></i></span>
          <div class="t3-main"><div class="t3-title">${esc(t.title)}</div>${where}</div>
          <span class="t3-time" data-since="${started}"></span></div>
          <div class="t3-doing${d?.kind === "reasoning" ? " think" : ""}">${esc(d?.text || "Starting…")}</div>${todo}</div>`;
      }
      const failed = t.status !== "completed";
      const key = `${t.id}@${t.finishedAt}`;
      // Newly finished (since this deck started, or within 10 minutes) and not tapped yet.
      const fresh = !seen.has(key) && (finished > firstLoad - 600_000);
      const took = finished && started ? ` · took ${span(finished - started)}` : "";
      return `<div class="t3-card ${failed ? "fail" : "done"}${fresh ? " fresh" : ""}" data-done="${esc(key)}">
        <div class="t3-row"><span class="t3-icon">${failed ? "⚠️" : "✓"}</span>
        <div class="t3-main"><div class="t3-title">${esc(t.title)}</div>${where}</div>
        <span class="t3-when">${failed ? (t.status === "failed" ? "Failed" : esc(t.status)) : "Done"} ${ago(now - finished)}${took}</span></div>
        ${t.lastSaid ? `<div class="t3-said">${esc(t.lastSaid)}</div>` : ""}</div>`;
    }

    function usageHtml(now) {
      // Providers in the order listed ("*" or "all" = every one T3 Code has limits for, A-Z).
      const want = String(o.providers ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      const every = !want.length || want.some((w) => w === "*" || w === "all");
      const slot = (l) => want.findIndex((w) => String(l.provider).toLowerCase().includes(w));
      const list = (data?.limits ?? [])
        .filter((l) => every || slot(l) >= 0)
        .sort((a, b) => (every ? 0 : slot(a) - slot(b)));
      if (!list.length) return "";
      return `<div class="t3-usage">${list.map((l) => {
        const stale = now - Date.parse(l.checkedAt) > 30 * 60_000 ? ` <small>as of ${ago(now - Date.parse(l.checkedAt))}</small>` : "";
        const bars = l.windows.map((w) => {
          const used = Math.max(0, Math.min(100, Number(w.usedPercent) || 0));
          const left = Math.round(100 - used);
          const lvl = left <= 10 ? "low" : left <= 30 ? "mid" : "";
          return `<div class="t3-meter ${lvl}"><div class="t3-mhead"><span>${esc(w.label)}</span>
            <b>${left}% left</b></div><div class="t3-bar"><i style="width:${used}%"></i></div>
            ${w.resetsAt ? `<div class="t3-reset">resets ${esc(resetTime(w.resetsAt))}</div>` : ""}</div>`;
        }).join("");
        const extra = l.resets ? `<span class="t3-credits">${l.resets} full reset${l.resets === 1 ? "" : "s"} left</span>` : "";
        return `<div class="t3-plan"><div class="t3-phead"><b>${esc(l.provider)}</b><span>${esc(l.plan ?? "")}${stale}</span>${extra}</div><div class="t3-meters">${bars}</div></div>`;
      }).join("")}</div>`;
    }

    function render() {
      const now = Date.now();
      let body;
      if (err) body = `<div class="t3-empty">Couldn't read T3 Code: ${esc(err)}</div>`;
      else if (!data) body = `<div class="t3-empty">Loading…</div>`;
      else if (!data.installed) body = `<div class="t3-empty">T3 Code isn't installed on this PC.</div>`;
      else {
        const cutoff = now - (Number(o.recentHours) || 12) * 3600_000;
        const rank = (t) => (t.status === "running" ? (t.ask ? 0 : 1) : 2);
        const shown = data.threads
          .filter((t) => t.status === "running" || Date.parse(t.finishedAt || t.startedAt) >= cutoff)
          .sort((a, b) => rank(a) - rank(b))
          .slice(0, Math.max(1, Number(o.maxThreads) || 4));
        const waiting = shown.filter((t) => t.ask).length, running = shown.filter((t) => t.status === "running").length;
        const summary = waiting ? `<b class="t3-needs">${waiting} need${waiting === 1 ? "s" : ""} you</b>`
          : running ? `${running} running` : "All quiet";
        body = `<div class="t3-head"><span class="t3-logo">T3</span><span class="t3-name">T3 Code</span>
            <span class="t3-sum">${summary}</span><span class="t3-dot ${data.open ? "on" : ""}" title="${data.open ? "Open" : "Closed"}"></span></div>
          <div class="t3-list">${shown.map((t) => threadCard(t, now)).join("") ||
            `<div class="t3-empty">${data.open ? "Nothing running. Start a thread in T3 Code and it shows up here." : "T3 Code is closed."}</div>`}</div>`;
      }
      const html = body + (o.usage ? usageHtml(now) : "");
      host.classList.toggle("needs", !!data?.threads?.some((t) => t.status === "running" && t.ask));
      if (html !== last) { host.innerHTML = last = html; clocks(); }
    }

    // Running clocks tick every second, outside the HTML so re-renders stay rare.
    const clocks = () => {
      const now = Date.now();
      for (const el of host.querySelectorAll("[data-since]")) el.textContent = span(now - Number(el.dataset.since));
    };
    const tick = setInterval(clocks, 1000);

    render();
    poll();
    return { destroy() { alive = false; clearTimeout(pollTimer); clearInterval(tick); } };
  },
};

// ------------------------------------------------------------------ browser
// The page itself is a separate no-focus window (browser.rs) that the deck
// keeps placed over .br-view. It's hidden whenever .br-view isn't fully on
// screen and still (mid-swipe, another page, buttons view, a banner on top).
const looksLikeUrl = (t) => /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || (/^[^\s]+\.[a-z]{2,}(\/\S*)?$/i.test(t) && !/\s/.test(t)) || /^localhost(:\d+)?(\/|$)/i.test(t);
const toUrl = (t, search) => {
  t = t.trim();
  if (!t) return null;
  if (looksLikeUrl(t)) return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  return String(search || "https://www.google.com/search?q=%s").replace("%s", encodeURIComponent(t));
};
const shortUrl = (u) => {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, "") + (x.pathname.length > 1 ? x.pathname : ""); }
  catch { return u || ""; }
};
// Quick links: [{ name, url }] (or the older "Name=address, ..." text).
export const parseLinks = (s) => (Array.isArray(s) ? s.filter((l) => l?.url).map((l) => ({ name: l.name || shortUrl(toUrl(l.url)), url: l.url }))
  : String(s ?? "").split(/[\n,]+/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const i = p.indexOf("=");
    const [name, url] = i > 0 ? [p.slice(0, i).trim(), p.slice(i + 1).trim()] : [shortUrl(toUrl(p)), p];
    return { name, url };
  }));

// Settings → Widgets → Web browser (config.browser), shared by every browser widget.
export const SEARCH_ENGINES = [
  ["google", "Google", "https://www.google.com/search?q=%s"],
  ["duckduckgo", "DuckDuckGo", "https://duckduckgo.com/?q=%s"],
  ["bing", "Bing", "https://www.bing.com/search?q=%s"],
  ["brave", "Brave Search", "https://search.brave.com/search?q=%s"],
  ["startpage", "Startpage", "https://www.startpage.com/do/search?q=%s"],
  ["kagi", "Kagi", "https://kagi.com/search?q=%s"],
  ["ecosia", "Ecosia", "https://www.ecosia.org/search?q=%s"],
  ["perplexity", "Perplexity", "https://www.perplexity.ai/search?q=%s"],
];
export const BROWSER_DEFAULTS = { home: "https://www.google.com", search: "google", searchUrl: "", links: [], zoom: 100 };
export const searchUrl = (b) => b.search === "custom" ? (b.searchUrl || SEARCH_ENGINES[0][2]) : (SEARCH_ENGINES.find(([k]) => k === b.search) ?? SEARCH_ENGINES[0])[2];
const browserOptions = (w, cfg) => {
  const b = { ...BROWSER_DEFAULTS, ...(cfg ?? {}) };
  // Options set on the widget itself (from before they moved to their own card).
  if (w.home && !cfg?.home) b.home = w.home;
  if (w.links && !cfg?.links) b.links = w.links;
  return { ...b, searchUrl: w.search && !cfg?.search ? w.search : searchUrl(b), links: parseLinks(b.links) };
};

const browser = {
  title: "Web browser",
  description: "A small browser for looking things up and reading pages on this screen. Type in the bar with your keyboard (address or search). Pages scroll and click by touch; tap ⌨ to type into a page (a search box, a login), tap it again or touch anything else to give the keyboard back to your game. To swipe to another widget page, swipe on the bar. Home page, search engine, quick links, zoom and sign-ins are in the Web browser card above.",
  defaults: {},
  fields: [],
  create(host, w, { invoke, browser: bcfg }) {
    host.classList.add("w-browser");
    const o = browserOptions(w, bcfg);
    const links = o.links;
    host.innerHTML = `
      <div class="br-bar">
        <button class="br-btn" data-act="back" aria-label="Back">‹</button>
        <button class="br-btn" data-act="forward" aria-label="Forward">›</button>
        <button class="br-btn br-reload" data-act="reload" aria-label="Reload">↻</button>
        <form class="br-form"><input class="br-url" type="text" autocomplete="off" spellcheck="false" enterkeyhint="go" placeholder="Search or type an address"></form>
        <button class="br-btn br-kbd" data-act="keyboard" aria-label="Type into the page">⌨</button>
        <button class="br-btn" data-act="home" aria-label="Home">⌂</button>
      </div>
      ${links.length ? `<div class="br-links">${links.map((l, i) => `<button class="br-link" data-link="${i}">${esc(l.name)}</button>`).join("")}</div>` : ""}
      <div class="br-view"><div class="br-ph"><div class="br-ph-icon">🌐</div><div class="br-ph-title"></div><div class="br-ph-url"></div></div></div>`;
    const $ = (sel) => host.querySelector(sel);
    const input = $(".br-url"), view = $(".br-view"), kbd = $(".br-kbd"), reloadBtn = $(".br-reload");
    let page = { url: null, title: "", loading: false };
    try { page.url = localStorage.getItem("br-url") || null; } catch {}
    let opened = false, shown = false, last = "", stableKey = "", stableFor = 0, editing = false, typingPage = false, alive = true;
    const unlisten = [];
    const listen = window.__TAURI__?.event?.listen;

    const showText = () => {
      if (!editing) input.value = page.url ? (page.title && page.title !== page.url ? `${page.title} · ${shortUrl(page.url)}` : shortUrl(page.url)) : "";
      $(".br-ph-title").textContent = page.title || (page.url ? "" : "Search or type an address");
      $(".br-ph-url").textContent = page.url ? shortUrl(page.url) : "";
      reloadBtn.textContent = page.loading ? "✕" : "↻";
      reloadBtn.dataset.act = page.loading ? "stop" : "reload";
      host.classList.toggle("loading", page.loading);
    };

    const go = (text) => {
      const url = toUrl(text, o.searchUrl);
      if (!url) return;
      page = { url, title: "", loading: true };
      showText();
      // Not on screen yet: the page opens once the view is showing (sync).
      if (!opened) { try { localStorage.setItem("br-url", url); } catch {} return; }
      invoke("browser_go", { url })
        .catch((e) => { page.loading = false; page.title = String(e?.message ?? e); showText(); });
    };

    // ---- typing in the address bar (same focus handoff as the Discord box)
    const stopEditing = () => {
      if (!editing) return;
      editing = false;
      host.classList.remove("editing");
      if (document.activeElement === input) input.blur();
      invoke("deck_focus", { on: false }).catch(() => {});
      showText();
    };
    input.addEventListener("pointerdown", async (e) => {
      e.stopPropagation();
      if (typingPage) setPageKeyboard(false);
      if (!editing) {
        editing = true;
        host.classList.add("editing");
        input.value = page.url ?? "";
        await invoke("deck_focus", { on: true }).catch(() => false);
      }
      input.focus();
      input.select();
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); stopEditing(); } });
    input.addEventListener("blur", () => setTimeout(() => {
      if (editing && !(document.hasFocus() && document.activeElement === input)) stopEditing();
    }, 200));
    $(".br-form").addEventListener("submit", (e) => { e.preventDefault(); const t = input.value; stopEditing(); go(t); });

    // ---- typing into the page
    const setPageKeyboard = async (on) => {
      if (on === typingPage) return;
      typingPage = on;
      kbd.classList.toggle("on", on);
      const ok = await invoke("browser_keyboard", { on }).catch(() => false);
      if (on && !ok) { typingPage = false; kbd.classList.remove("on"); }
    };

    host.addEventListener("pointerdown", (e) => {
      const b = e.target.closest("[data-act], [data-link]");
      if (!b) return;
      e.preventDefault();
      if (b.dataset.link) return go(links[+b.dataset.link].url);
      const act = b.dataset.act;
      if (act === "keyboard") return setPageKeyboard(!typingPage);
      if (act === "home") return go(o.home || BROWSER_DEFAULTS.home);
      if (!opened) return;
      invoke("browser_act", { action: act }).catch(() => {});
    });
    // Touching anything else on the deck ends either kind of typing.
    const outside = (e) => {
      if (editing && e.target !== input) stopEditing();
      if (typingPage && !kbd.contains(e.target)) setPageKeyboard(false);
    };
    document.addEventListener("pointerdown", outside, true);

    listen?.("browser-page", (e) => {
      const p = e.payload ?? {};
      if (p.url) { page.url = p.url; try { localStorage.setItem("br-url", p.url); } catch {} }
      if ("loading" in p) page.loading = p.loading;
      if (p.title != null) page.title = p.title;
      if (p.loading) page.title = "";
      if (p.cleared) { page.url = null; try { localStorage.removeItem("br-url"); } catch {} }
      showText();
    }).then((u) => (alive ? unlisten.push(u) : u()));
    listen?.("browser-keyboard", (e) => {
      typingPage = !!e.payload?.on;
      kbd.classList.toggle("on", typingPage);
    }).then((u) => (alive ? unlisten.push(u) : u()));

    // ---- keep the page window over .br-view, or hidden
    const fullyVisible = (r) => {
      if (document.visibilityState !== "visible" || r.width < 40 || r.height < 40) return false;
      const clip = host.closest("#wpages")?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      if (r.left < clip.left - 1 || r.right > clip.right + 1 || r.top < clip.top - 1 || r.bottom > clip.bottom + 1) return false;
      // Something drawn over it (a banner, a menu)?
      for (const [fx, fy] of [[0.5, 0.5], [0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]]) {
        const el = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (!el || !view.contains(el)) return false;
      }
      return true;
    };
    const sync = () => {
      if (!alive) return;
      const r = view.getBoundingClientRect();
      const key = `${r.left},${r.top},${r.width},${r.height}`;
      // Wait for it to settle (e.g. mid-swipe) before showing.
      stableFor = key === stableKey ? stableFor + 1 : 0;
      stableKey = key;
      const want = fullyVisible(r) && stableFor >= 1;
      if (want) {
        const rect = { x: r.left, y: r.top, w: r.width, h: r.height, r: parseFloat(getComputedStyle(view).borderTopLeftRadius) || 0 };
        if (!opened) {
          opened = true;
          invoke("browser_state").then((st) => {
            // Reuse the page that's already open, or reopen the last one.
            const url = st?.url && st.url !== "about:blank" ? null : (page.url || o.home || null);
            if (st?.url && st.url !== "about:blank") { page.url = st.url; page.title = st.title || ""; showText(); }
            return invoke("browser_show", { url, ...rect, zoom: Number(o.zoom) || 100 });
          }).then(() => (shown = true)).catch((e) => { opened = false; page.title = String(e?.message ?? e); showText(); });
        } else if (!shown || key !== last) {
          shown = true;
          invoke("browser_place", rect).catch(() => {});
        }
        last = key;
      } else if (shown) {
        shown = false;
        last = "";
        if (typingPage) setPageKeyboard(false);
        invoke("browser_hide").catch(() => {});
      }
    };
    // Every couple of seconds re-send the rect anyway, in case the deck window
    // itself moved (the native side ignores it when nothing changed).
    let ticks = 0;
    const timer = setInterval(() => { if (++ticks % 13 === 0) last = ""; sync(); }, 150);
    const onResize = () => { last = ""; sync(); };
    addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", sync);
    showText();

    return {
      destroy() {
        alive = false;
        clearInterval(timer);
        removeEventListener("resize", onResize);
        document.removeEventListener("visibilitychange", sync);
        document.removeEventListener("pointerdown", outside, true);
        unlisten.forEach((u) => u());
        stopEditing();
        if (typingPage) invoke("browser_keyboard", { on: false }).catch(() => {});
        invoke("browser_hide").catch(() => {});
      },
    };
  },
};

// ------------------------------------------------------------------ Plugins
// Another app's own window shown as a page (src-tauri/src/plugins.rs,
// PLUGINS.md). Each installed manifest becomes a widget type "plugin:<id>".
// The deck only places the app's window over .pl-view and hides it when the
// page isn't fully on screen, exactly like the browser widget's page.
const pluginWidget = (m) => ({
  title: m.name,
  description: `${m.description ? `${m.description} ` : ""}Shows ${m.name}'s own window on this page. ${m.name} installed it; to remove it for good, uninstall it there.`,
  plugin: m,
  defaults: {},
  fields: [],
  create(host, _w, { invoke }) {
    host.classList.add("w-plugin");
    if (m.accent) host.style.setProperty("--pl-accent", m.accent);
    host.innerHTML = `
      <div class="pl-bar"><span class="pl-dot"></span><span class="pl-name">${esc(m.name)}</span></div>
      <div class="pl-view"><div class="pl-ph">
        <div class="pl-ph-title">${esc(m.name)}</div>
        <div class="pl-ph-msg">Starting…</div>
        <button class="pl-open" hidden>Open ${esc(m.name)}</button>
      </div></div>`;
    const view = host.querySelector(".pl-view"), msg = host.querySelector(".pl-ph-msg"), open = host.querySelector(".pl-open");
    let alive = true, shown = false, last = "", stableKey = "", stableFor = 0, busy = false, state = "";
    const say = (st) => {
      if (st === state) return;
      state = st;
      msg.textContent = {
        "not-running": `${m.name} isn't running.`,
        "not-installed": `${m.name} isn't installed any more.`,
        starting: `Starting ${m.name}…`,
      }[st] ?? st;
      open.hidden = st !== "not-running";
    };
    open.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      say("starting");
      invoke("plugin_launch", { id: m.id }).catch((err) => { state = ""; say(String(err?.message ?? err)); });
    });

    const fullyVisible = (r) => {
      if (document.visibilityState !== "visible" || r.width < 40 || r.height < 40) return false;
      const clip = host.closest("#wpages")?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      if (r.left < clip.left - 1 || r.right > clip.right + 1 || r.top < clip.top - 1 || r.bottom > clip.bottom + 1) return false;
      for (const [fx, fy] of [[0.5, 0.5], [0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]]) {
        const el = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (!el || !view.contains(el)) return false;
      }
      return true;
    };
    const hide = () => {
      if (!shown) return;
      shown = false;
      last = "";
      invoke("plugin_hide", { id: m.id }).catch(() => {});
    };
    const sync = () => {
      if (!alive || busy) return;
      const r = view.getBoundingClientRect();
      const key = `${r.left},${r.top},${r.width},${r.height}`;
      stableFor = key === stableKey ? stableFor + 1 : 0;
      stableKey = key;
      if (!(fullyVisible(r) && stableFor >= 1)) return hide();
      // While it isn't showing yet (app starting), look for its window about once a second.
      if (!shown && last === key && stableFor % 6 !== 0) return;
      if (shown && last === key) return;
      busy = true;
      invoke("plugin_place", { id: m.id, x: r.left, y: r.top, w: r.width, h: r.height, r: parseFloat(getComputedStyle(view).borderTopLeftRadius) || 0 })
        .then((st) => {
          if (!alive) return;
          shown = st === "shown";
          last = key;
          if (!shown && state !== "starting") say(st);
          if (shown) say("");
        })
        .catch((e) => { last = key; say(String(e?.message ?? e)); })
        .finally(() => { busy = false; });
    };
    // Re-send the rect every couple of seconds anyway: the app may have
    // restarted, or the deck may have moved (the native side ignores repeats).
    let ticks = 0;
    const timer = setInterval(() => { if (++ticks % 13 === 0) last = ""; sync(); }, 150);
    const onResize = () => { last = ""; sync(); };
    addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", sync);
    return {
      destroy() {
        alive = false;
        clearInterval(timer);
        removeEventListener("resize", onResize);
        document.removeEventListener("visibilitychange", sync);
        invoke("plugin_hide", { id: m.id }).catch(() => {});
      },
    };
  },
});

export const WIDGETS = { now, forecast, discord, league, t3, browser, clock, weather };

/// Replace the plugin widget types with the installed ones (plugins_list).
export let pluginProblems = []; // manifests that were refused: { id, error }
export function setPlugins(list) {
  pluginProblems = list?.problems ?? [];
  for (const k of Object.keys(WIDGETS)) if (k.startsWith("plugin:")) delete WIDGETS[k];
  for (const m of list?.plugins ?? []) WIDGETS[`plugin:${m.id}`] = pluginWidget(m);
}
export const loadPlugins = (invoke) => invoke("plugins_list").then(setPlugins).catch(() => setPlugins(null));
