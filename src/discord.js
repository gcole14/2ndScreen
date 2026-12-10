// Live Discord state for the deck: your current voice channel, who's in it,
// who's talking, and its chat. Fed by the Rust bridge (src-tauri/src/discord.rs),
// which speaks Discord's local RPC. Widgets read `hub` and call hub.watch(fn).

const MAX_MESSAGES = 60;

export function createDiscord(invoke, listen) {
  const hub = {
    status: { state: "off" },
    channel: null,         // voice channel { id, name, guild_id }
    guild: null,           // { name, icon_url }
    members: new Map(),    // user id -> voice state (+ joinedAt)
    speaking: new Set(),   // user ids
    chat: null,            // { id, name } of the channel whose messages we show
    messages: [],
    activity: [],          // { kind: "join" | "leave", name, at }
    login: () => invoke("discord_login"),
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    setChatChannel(id) {
      id = (id || "").trim() || null;
      if (id === chatOverride) return;
      chatOverride = id;
      if (hub.status.state === "ready") loadChannel(hub.channel?.id ?? null);
    },
  };
  const watchers = new Set();
  let chatOverride = null;
  let channelSubs = [];    // [evt, args] we subscribed to for the current channel
  let gen = 0;             // guards against out-of-order channel switches

  const changed = () => { for (const fn of watchers) try { fn(); } catch (e) { console.error(e); } };
  const rpc = (cmd, args = {}, evt = null) => invoke("discord_rpc", { cmd, args, evt });
  const nameOf = (vs) => vs?.nick || vs?.user?.global_name || vs?.user?.username || "Someone";

  async function sub(evt, args) {
    try { await rpc("SUBSCRIBE", args, evt); channelSubs.push([evt, args]); }
    catch (e) { console.warn(`Discord: couldn't subscribe to ${evt}:`, e); }
  }

  function reset() {
    channelSubs = [];
    hub.channel = hub.guild = hub.chat = null;
    hub.members = new Map();
    hub.speaking = new Set();
    hub.messages = [];
    hub.activity = [];
  }

  async function loadChannel(id) {
    const my = ++gen;
    const old = channelSubs;
    channelSubs = [];
    await Promise.all(old.map(([evt, args]) => rpc("UNSUBSCRIBE", args, evt).catch(() => {})));
    if (my !== gen) return;
    const prevActivity = hub.channel?.id === id ? hub.activity : [];
    reset();
    hub.activity = prevActivity;
    if (!id && !chatOverride) return changed();
    try {
      const ch = id ? await rpc("GET_CHANNEL", { channel_id: id }) : null;
      if (my !== gen) return;
      if (ch) {
        hub.channel = { id: ch.id, name: ch.name, guild_id: ch.guild_id };
        for (const vs of ch.voice_states ?? []) hub.members.set(vs.user.id, vs);
        changed();
        if (ch.guild_id) rpc("GET_GUILD", { guild_id: ch.guild_id }).then((g) => { if (my === gen) { hub.guild = g; changed(); } }).catch(() => {});
        for (const evt of ["VOICE_STATE_CREATE", "VOICE_STATE_UPDATE", "VOICE_STATE_DELETE", "SPEAKING_START", "SPEAKING_STOP"]) {
          await sub(evt, { channel_id: ch.id });
        }
      }
      // The chat: the voice channel's own text chat, unless a text channel is picked.
      const chatId = chatOverride ?? ch?.id;
      const c = chatId === ch?.id ? ch : await rpc("GET_CHANNEL", { channel_id: chatId });
      if (my !== gen) return;
      hub.chat = { id: c.id, name: c.name };
      hub.messages = (c.messages ?? []).slice(-MAX_MESSAGES);
      changed();
      for (const evt of ["MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE"]) await sub(evt, { channel_id: c.id });
    } catch (e) {
      console.warn("Discord:", e);
      changed();
    }
  }

  async function start() {
    reset();
    changed();
    try {
      await rpc("SUBSCRIBE", {}, "VOICE_CHANNEL_SELECT");
      const ch = await rpc("GET_SELECTED_VOICE_CHANNEL");
      await loadChannel(ch?.id ?? null);
    } catch (e) {
      console.warn("Discord:", e);
    }
  }

  function onEvent({ evt, data }) {
    const d = data ?? {};
    switch (evt) {
      case "VOICE_CHANNEL_SELECT":
        loadChannel(d.channel_id ?? null);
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
        if (d.channel_id !== hub.chat?.id) return;
        hub.messages.push(d.message);
        if (hub.messages.length > MAX_MESSAGES) hub.messages.shift();
        break;
      case "MESSAGE_UPDATE":
        if (d.channel_id !== hub.chat?.id) return;
        hub.messages = hub.messages.map((m) => (m.id === d.message.id ? { ...m, ...d.message } : m));
        break;
      case "MESSAGE_DELETE":
        if (d.channel_id !== hub.chat?.id) return;
        hub.messages = hub.messages.filter((m) => m.id !== d.message?.id);
        break;
      default:
        return;
    }
    hub.activity = hub.activity.filter((a) => Date.now() - a.at < 30 * 60_000).slice(-20);
    changed();
  }

  function onStatus(s) {
    const was = hub.status.state;
    hub.status = s ?? { state: "off" };
    if (hub.status.state === "ready" && was !== "ready") start();
    else if (hub.status.state !== "ready") { gen++; reset(); changed(); }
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
