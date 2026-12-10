// Live Discord state for the deck: your current voice channel, who's in it,
// who's talking, and chat. Fed by the Rust bridge (src-tauri/src/discord.rs),
// which speaks Discord's local RPC. Widgets read `hub` and call hub.watch(fn).
//
// Chat comes from several channels at once: the voice channel's own chat
// (while you're in one) plus any text channels you've added to the widget,
// e.g. #general in a few servers. All of them stay subscribed, so flipping
// between them is instant and the ones you're not looking at count unread
// messages. hub.chats lists them; hub.select(id) picks one.

const MAX_MESSAGES = 60;
const MSG_EVTS = ["MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE"];

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

export function createDiscord(invoke, listen) {
  const hub = {
    status: { state: "off" },
    channel: null,         // voice channel { id, name, guild_id }
    guild: null,           // the voice channel's server { name, icon_url }
    members: new Map(),    // user id -> voice state (+ joinedAt)
    speaking: new Set(),   // user ids
    activity: [],          // voice channel { kind: "join" | "leave", name, at }
    chats: [],             // chats you can flip between: { id, name, guild, voice, unread }
    chat: null,            // the one being shown (an entry of `chats`)
    messages: [],          // its messages, oldest first
    login: () => invoke("discord_login"),
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    /** What the widget wants: the voice channel's chat, and/or these text channels [{ id, name?, guild? }]. */
    configureChat({ voice = true, channels = [] } = {}) {
      const next = channels.filter((c) => c?.id).map((c) => ({ id: String(c.id).trim(), name: c.name, guild: c.guild }));
      if (voice === wantVoice && JSON.stringify(next) === JSON.stringify(wanted)) return;
      wantVoice = voice;
      wanted = next;
      if (hub.status.state === "ready") syncRooms();
      refresh();
    },
    select(id) {
      selected = id;
      store.set("dc-chat", id ?? "");
      refresh();
    },
    /** Post `text` to the chat being shown, as you (Discord types it; see compose.rs). */
    send(text) {
      if (!hub.chat) return Promise.reject(new Error("No channel to send to"));
      return invoke("discord_send", { channelId: hub.chat.id, text });
    },
  };
  const watchers = new Set();
  let wantVoice = true;
  let wanted = [];                 // text channels from the widget's settings
  let selected = store.get("dc-chat") || null;
  let voiceSubs = [];              // [evt, args] subscribed for the current voice channel
  let gen = 0;                     // guards against out-of-order voice channel switches
  let session = 0;                 // bumps on every (re)connect
  const rooms = new Map();         // channel id -> { id, name, guild, messages, unread }
  const guildNames = new Map();    // guild id -> name

  const changed = () => { for (const fn of watchers) try { fn(); } catch (e) { console.error(e); } };
  const rpc = (cmd, args = {}, evt = null) => invoke("discord_rpc", { cmd, args, evt });
  const nameOf = (vs) => vs?.nick || vs?.user?.global_name || vs?.user?.username || "Someone";

  /** Rebuild hub.chats / hub.chat / hub.messages and tell the widgets. */
  function refresh() {
    const list = [];
    if (hub.channel && wantVoice) list.push({ id: hub.channel.id, name: hub.channel.name, guild: hub.guild?.name ?? null, voice: true });
    for (const w of wanted) {
      if (list.some((c) => c.id === w.id)) continue;
      const r = rooms.get(w.id);
      list.push({ id: w.id, name: r?.name ?? w.name ?? "channel", guild: r?.guild ?? w.guild ?? null, voice: false, error: r?.error });
    }
    const cur = list.find((c) => c.id === selected) ?? list[0] ?? null;
    const room = cur && rooms.get(cur.id);
    if (room) room.unread = 0;
    for (const c of list) c.unread = rooms.get(c.id)?.unread ?? 0;
    hub.chats = list;
    hub.chat = cur;
    hub.messages = room?.messages ?? [];
    changed();
  }

  async function guildName(id) {
    if (!id) return null;
    if (!guildNames.has(id)) {
      try { guildNames.set(id, (await rpc("GET_GUILD", { guild_id: id }))?.name ?? null); }
      catch { return null; }
    }
    return guildNames.get(id);
  }

  // ---- chat rooms (one per channel whose messages we follow)
  async function openRoom(id) {
    if (rooms.has(id)) return;
    const my = session;
    const r = { id, name: null, guild: null, messages: [], unread: 0 };
    rooms.set(id, r);
    try {
      const c = await rpc("GET_CHANNEL", { channel_id: id });
      if (my !== session || rooms.get(id) !== r) return;
      if (!c) throw new Error("Discord doesn't know that channel");
      r.name = c.name;
      r.messages = (c.messages ?? []).slice(-MAX_MESSAGES);
      refresh();
      for (const evt of MSG_EVTS) {
        try { await rpc("SUBSCRIBE", { channel_id: id }, evt); }
        catch (e) { console.warn(`Discord: couldn't subscribe to ${evt}:`, e); }
      }
      r.guild = await guildName(c.guild_id);
    } catch (e) {
      console.warn("Discord:", e);
      r.error = String(e?.message ?? e);
    }
    if (my === session) refresh();
  }

  function closeRoom(id) {
    if (!rooms.delete(id)) return;
    for (const evt of MSG_EVTS) rpc("UNSUBSCRIBE", { channel_id: id }, evt).catch(() => {});
  }

  /** Follow exactly the channels the widget shows. */
  function syncRooms() {
    const need = new Set(wanted.map((w) => w.id));
    if (wantVoice && hub.channel) need.add(hub.channel.id);
    for (const id of [...rooms.keys()]) if (!need.has(id)) closeRoom(id);
    for (const id of need) openRoom(id);
  }

  // ---- the voice channel
  async function loadVoice(id) {
    const my = ++gen;
    const old = voiceSubs;
    voiceSubs = [];
    await Promise.all(old.map(([evt, args]) => rpc("UNSUBSCRIBE", args, evt).catch(() => {})));
    if (my !== gen) return;
    const prevActivity = hub.channel?.id === id ? hub.activity : [];
    hub.channel = hub.guild = null;
    hub.members = new Map();
    hub.speaking = new Set();
    hub.activity = prevActivity;
    if (id) {
      try {
        const ch = await rpc("GET_CHANNEL", { channel_id: id });
        if (my !== gen) return;
        hub.channel = { id: ch.id, name: ch.name, guild_id: ch.guild_id };
        for (const vs of ch.voice_states ?? []) hub.members.set(vs.user.id, vs);
        if (ch.guild_id) rpc("GET_GUILD", { guild_id: ch.guild_id }).then((g) => { if (my === gen) { hub.guild = g; refresh(); } }).catch(() => {});
        for (const evt of ["VOICE_STATE_CREATE", "VOICE_STATE_UPDATE", "VOICE_STATE_DELETE", "SPEAKING_START", "SPEAKING_STOP"]) {
          try { await rpc("SUBSCRIBE", { channel_id: ch.id }, evt); voiceSubs.push([evt, { channel_id: ch.id }]); }
          catch (e) { console.warn(`Discord: couldn't subscribe to ${evt}:`, e); }
        }
      } catch (e) {
        console.warn("Discord:", e);
      }
    }
    if (my !== gen) return;
    syncRooms();
    refresh();
  }

  function reset() {
    session++;
    gen++;
    voiceSubs = [];
    rooms.clear();
    hub.channel = hub.guild = hub.chat = null;
    hub.members = new Map();
    hub.speaking = new Set();
    hub.activity = [];
    hub.chats = [];
    hub.messages = [];
  }

  async function start() {
    reset();
    refresh();
    try {
      await rpc("SUBSCRIBE", {}, "VOICE_CHANNEL_SELECT");
      const ch = await rpc("GET_SELECTED_VOICE_CHANNEL");
      await loadVoice(ch?.id ?? null);
    } catch (e) {
      console.warn("Discord:", e);
      syncRooms();
    }
  }

  function onEvent({ evt, data }) {
    const d = data ?? {};
    const room = d.channel_id ? rooms.get(d.channel_id) : null;
    switch (evt) {
      case "VOICE_CHANNEL_SELECT":
        loadVoice(d.channel_id ?? null);
        return;
      case "VOICE_STATE_CREATE":
        hub.members.set(d.user.id, { ...d, joinedAt: Date.now() });
        hub.activity.push({ kind: "join", name: nameOf(d), at: Date.now() });
        setTimeout(changed, 10_500); // drop the "just joined" glow
        break;
      case "VOICE_STATE_UPDATE":
        hub.members.set(d.user.id, { ...hub.members.get(d.user.id), ...d });
        break;
      case "VOICE_STATE_DELETE":
        hub.members.delete(d.user.id);
        hub.speaking.delete(d.user.id);
        hub.activity.push({ kind: "leave", name: nameOf(d), at: Date.now() });
        break;
      case "SPEAKING_START":
        hub.speaking.add(d.user_id);
        break;
      case "SPEAKING_STOP":
        hub.speaking.delete(d.user_id);
        break;
      case "MESSAGE_CREATE":
        if (!room) return;
        room.messages.push(d.message);
        if (room.messages.length > MAX_MESSAGES) room.messages.shift();
        if (hub.chat?.id !== room.id) room.unread++;
        break;
      case "MESSAGE_UPDATE":
        if (!room) return;
        room.messages = room.messages.map((m) => (m.id === d.message.id ? { ...m, ...d.message } : m));
        break;
      case "MESSAGE_DELETE":
        if (!room) return;
        room.messages = room.messages.filter((m) => m.id !== d.message?.id);
        break;
      default:
        return;
    }
    hub.activity = hub.activity.filter((a) => Date.now() - a.at < 30 * 60_000).slice(-20);
    refresh();
  }

  function onStatus(s) {
    const was = hub.status.state;
    hub.status = s ?? { state: "off" };
    if (hub.status.state === "ready" && was !== "ready") start();
    else if (hub.status.state !== "ready") { reset(); refresh(); }
    else changed();
  }

  listen("discord-status", (e) => onStatus(e.payload));
  listen("discord-event", (e) => onEvent(e.payload));
  invoke("discord_status").then(onStatus).catch(() => {});

  /** Connect only while a Discord widget is in use. */
  hub.configure = (cfg, inUse) => {
    const d = cfg?.discord ?? {};
    invoke("discord_configure", inUse ? { clientId: d.clientId ?? null, clientSecret: d.clientSecret ?? null } : { clientId: null, clientSecret: null })
      .catch(() => {});
  };
  return hub;
}

/** A Discord widget's chat channels, including the older single `channel` option. */
export function chatChannels(o) {
  if (Array.isArray(o?.channels) && o.channels.length) return o.channels.filter((c) => c?.id);
  return o?.channel ? [{ id: String(o.channel) }] : [];
}
