// OBS WebSocket v5 client shared by the deck and the settings window.

async function sha256b64(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

/**
 * @param invoke  Tauri invoke
 * @param onChange called whenever connection or tracked state changes
 * @param watchedInputs () => string[] input names whose mute state to track
 */
export function createObs(invoke, onChange = () => {}, watchedInputs = () => []) {
  const obs = {
    ws: null,
    connected: false,
    settings: null,
    nextId: 1,
    pending: new Map(),
    state: { record: false, stream: false, replay: false, scene: null, muted: {} },
    retryTimer: null,
    stopped: false,

    async start() {
      this.settings = await invoke("obs_settings");
      if (!this.settings.enabled) return;
      this.connect();
    },

    stop() {
      this.stopped = true;
      clearTimeout(this.retryTimer);
      try { this.ws?.close(); } catch { /* ignore */ }
    },

    connect() {
      clearTimeout(this.retryTimer);
      if (this.stopped) return;
      let ws;
      try {
        ws = new WebSocket(`ws://127.0.0.1:${this.settings.port}`, "obswebsocket.json");
      } catch {
        return this.retry();
      }
      this.ws = ws;
      ws.onmessage = (e) => this.onMessage(JSON.parse(e.data));
      ws.onclose = () => {
        if (this.ws !== ws) return;
        const was = this.connected;
        this.connected = false;
        for (const { reject } of this.pending.values()) reject(new Error("OBS disconnected"));
        this.pending.clear();
        if (was) onChange();
        this.retry();
      };
    },

    retry() {
      if (this.stopped) return;
      this.retryTimer = setTimeout(async () => {
        this.settings = await invoke("obs_settings"); // pick up a newly set password
        if (this.settings.enabled) this.connect();
      }, 4000);
    },

    async onMessage({ op, d }) {
      if (op === 0) {
        const ident = { rpcVersion: 1, eventSubscriptions: (1 << 2) | (1 << 3) | (1 << 6) };
        if (d.authentication) {
          const pw = this.settings.password ?? "";
          const secret = await sha256b64(pw + d.authentication.salt);
          ident.authentication = await sha256b64(secret + d.authentication.challenge);
        }
        this.ws.send(JSON.stringify({ op: 1, d: ident }));
      } else if (op === 2) {
        this.connected = true;
        onChange();
        this.refresh();
      } else if (op === 5) {
        const ev = d.eventData || {};
        switch (d.eventType) {
          case "RecordStateChanged": this.state.record = ev.outputActive; break;
          case "StreamStateChanged": this.state.stream = ev.outputActive; break;
          case "ReplayBufferStateChanged": this.state.replay = ev.outputActive; break;
          case "CurrentProgramSceneChanged": this.state.scene = ev.sceneName; break;
          case "InputMuteStateChanged": this.state.muted[ev.inputName] = ev.inputMuted; break;
          default: return;
        }
        onChange();
      } else if (op === 7) {
        const p = this.pending.get(d.requestId);
        if (!p) return;
        this.pending.delete(d.requestId);
        if (d.requestStatus.result) p.resolve(d.responseData || {});
        else p.reject(new Error(d.requestStatus.comment || `OBS error ${d.requestStatus.code}`));
      }
    },

    call(requestType, requestData) {
      if (!this.connected) {
        const hint = this.settings?.enabled === false
          ? "OBS control is turned off in 2ndScreen settings."
          : this.settings?.serverEnabledInObs === false
            ? "Turn it on in OBS: Tools → WebSocket Server Settings → Enable WebSocket server."
            : "Is OBS running?";
        return Promise.reject(new Error(`OBS isn't connected. ${hint}`));
      }
      const requestId = String(this.nextId++);
      return new Promise((resolve, reject) => {
        this.pending.set(requestId, { resolve, reject });
        this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
        setTimeout(() => {
          if (this.pending.delete(requestId)) reject(new Error("OBS didn't answer"));
        }, 5000);
      });
    },

    async refresh() {
      const safe = (p) => p.catch(() => null);
      const [rec, str, rep, scene] = await Promise.all([
        safe(this.call("GetRecordStatus")),
        safe(this.call("GetStreamStatus")),
        safe(this.call("GetReplayBufferStatus")),
        safe(this.call("GetCurrentProgramScene")),
      ]);
      if (rec) this.state.record = rec.outputActive;
      if (str) this.state.stream = str.outputActive;
      if (rep) this.state.replay = rep.outputActive;
      if (scene) this.state.scene = scene.sceneName ?? scene.currentProgramSceneName;
      await Promise.all([...new Set(watchedInputs())].map(async (inputName) => {
        const r = await safe(this.call("GetInputMute", { inputName }));
        if (r) this.state.muted[inputName] = r.inputMuted;
      }));
      onChange();
    },

    /** Scene and input names, for the settings pickers. */
    async lists() {
      if (!this.connected) return { scenes: [], inputs: [] };
      const [s, i] = await Promise.all([
        this.call("GetSceneList").catch(() => ({ scenes: [] })),
        this.call("GetInputList").catch(() => ({ inputs: [] })),
      ]);
      return {
        scenes: (s.scenes ?? []).map((x) => x.sceneName).reverse(),
        inputs: (i.inputs ?? []).map((x) => x.inputName),
      };
    },
  };
  return obs;
}

/** What a button's live "on" state is, and the badge to show. */
export function obsLiveState(obs, action) {
  if (!action || action.type !== "obs") return null;
  const s = obs.state;
  const data = action.data || {};
  switch (action.request) {
    case "ToggleRecord": case "StartRecord": case "StopRecord":
      return { on: s.record, badge: "REC", live: true };
    case "ToggleStream": case "StartStream": case "StopStream":
      return { on: s.stream, badge: "LIVE", live: true };
    case "ToggleReplayBuffer": case "StartReplayBuffer": case "StopReplayBuffer":
      return { on: s.replay, badge: "REPLAY", live: true };
    case "SetCurrentProgramScene":
      return { on: s.scene === data.sceneName, badge: "ON AIR" };
    case "ToggleInputMute": case "SetInputMute":
      return { on: !!s.muted[data.inputName], badge: "MUTED" };
    default:
      return { on: false };
  }
}
