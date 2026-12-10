//! Bridge to the Discord desktop client's local RPC (the named pipe
//! \\.\pipe\discord-ipc-N), for the Discord widget: who's in your voice
//! channel, who's talking, and the channel's chat.
//!
//! Discord only lets an app use RPC after you approve it in the client, and
//! the approval has to be exchanged for a token with the app's client secret.
//! So the user makes their own app in the Discord developer portal and puts
//! its client ID and secret in Settings. The token is kept in
//! discord-token.json next to config.json and refreshed when it expires.
//!
//! One worker thread owns the pipe (synchronous handle, polled with
//! PeekNamedPipe so reads never block writes). The deck sends it requests and
//! gets responses back; Discord's events are re-emitted as "discord-event",
//! and connection changes as "discord-status".

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    os::windows::io::AsRawHandle,
    path::PathBuf,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use windows::Win32::{Foundation::HANDLE, System::Pipes::PeekNamedPipe};

const SCOPES: [&str; 2] = ["rpc", "messages.read"];
const TOKEN_URL: &str = "https://discord.com/api/oauth2/token";
const REDIRECT: &str = "http://localhost";

pub enum Msg {
    /// Client ID and secret, or None to disconnect (no Discord widget in use).
    Configure(Option<(String, String)>),
    /// Ask Discord to show its "authorize this app" prompt.
    Login,
    Rpc { cmd: String, args: Value, evt: Option<String>, reply: mpsc::Sender<Result<Value, String>> },
}

pub struct Discord {
    tx: Mutex<mpsc::Sender<Msg>>,
    status: Arc<Mutex<Value>>,
}

impl Discord {
    pub fn start(app: AppHandle, dir: PathBuf) -> Discord {
        let (tx, rx) = mpsc::channel();
        let status = Arc::new(Mutex::new(json!({ "state": "off" })));
        let worker = Worker {
            app,
            token_path: dir.join("discord-token.json"),
            rx,
            status: status.clone(),
            creds: None,
            conn: None,
            authed: false,
            refreshed: false,
            next_try: Instant::now(),
            pending: HashMap::new(),
            nonce: 0,
            http: reqwest::Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default(),
        };
        thread::spawn(move || worker.run());
        Discord { tx: Mutex::new(tx), status }
    }
    pub fn send(&self, m: Msg) {
        let _ = self.tx.lock().unwrap().send(m);
    }
    pub fn status(&self) -> Value {
        self.status.lock().unwrap().clone()
    }
}

// ------------------------------------------------------------------ pipe
struct Conn(File);

impl Conn {
    fn open() -> Option<Conn> {
        (0..10).find_map(|i| {
            fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{i}")).ok().map(Conn)
        })
    }
    fn write(&mut self, op: u32, body: &Value) -> std::io::Result<()> {
        let b = serde_json::to_vec(body)?;
        let mut buf = Vec::with_capacity(8 + b.len());
        buf.extend_from_slice(&op.to_le_bytes());
        buf.extend_from_slice(&(b.len() as u32).to_le_bytes());
        buf.extend_from_slice(&b);
        self.0.write_all(&buf)
    }
    fn available(&self) -> std::io::Result<u32> {
        let mut n = 0u32;
        unsafe { PeekNamedPipe(HANDLE(self.0.as_raw_handle()), None, 0, None, Some(&mut n), None) }
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        Ok(n)
    }
    /// One frame if a whole header is waiting (the body follows right behind it).
    fn read(&mut self) -> std::io::Result<Option<(u32, Value)>> {
        if self.available()? < 8 {
            return Ok(None);
        }
        let mut h = [0u8; 8];
        self.0.read_exact(&mut h)?;
        let op = u32::from_le_bytes([h[0], h[1], h[2], h[3]]);
        let len = u32::from_le_bytes([h[4], h[5], h[6], h[7]]) as usize;
        if len > 16 * 1024 * 1024 {
            return Err(std::io::Error::other("frame too large"));
        }
        let mut b = vec![0u8; len];
        self.0.read_exact(&mut b)?;
        Ok(Some((op, serde_json::from_slice(&b).unwrap_or(Value::Null))))
    }
}

// ------------------------------------------------------------------ worker
enum Pending {
    Caller(mpsc::Sender<Result<Value, String>>),
    Authorize,
    Authenticate,
}

struct Worker {
    app: AppHandle,
    token_path: PathBuf,
    rx: mpsc::Receiver<Msg>,
    status: Arc<Mutex<Value>>,
    creds: Option<(String, String)>,
    conn: Option<Conn>,
    authed: bool,
    refreshed: bool,
    next_try: Instant,
    pending: HashMap<String, Pending>,
    nonce: u64,
    http: reqwest::Client,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl Worker {
    fn run(mut self) {
        loop {
            loop {
                match self.rx.try_recv() {
                    Ok(m) => self.handle(m),
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => return,
                }
            }
            if self.creds.is_some() && self.conn.is_none() && Instant::now() >= self.next_try {
                self.connect();
            }
            while let Some(c) = self.conn.as_mut() {
                match c.read() {
                    Ok(Some((op, v))) => self.on_frame(op, v),
                    Ok(None) => break,
                    Err(e) => self.lost(&format!("Discord closed the connection ({e})"), 5),
                }
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    fn set_status(&self, state: &str, extra: Value) {
        let mut s = json!({ "state": state });
        if let (Some(o), Value::Object(x)) = (s.as_object_mut(), extra) {
            o.extend(x);
        }
        *self.status.lock().unwrap() = s.clone();
        let _ = self.app.emit("discord-status", s);
    }

    fn handle(&mut self, m: Msg) {
        match m {
            Msg::Configure(c) => {
                if c == self.creds {
                    return;
                }
                self.creds = c;
                self.close();
                self.next_try = Instant::now();
                if self.creds.is_none() {
                    self.set_status("off", json!({}));
                }
            }
            Msg::Login => {
                if self.conn.is_some() && !self.authed {
                    let id = self.creds.as_ref().map(|c| c.0.clone()).unwrap_or_default();
                    self.set_status("authorizing", json!({}));
                    self.request("AUTHORIZE", json!({ "client_id": id, "scopes": SCOPES }), None, Pending::Authorize);
                }
            }
            Msg::Rpc { cmd, args, evt, reply } => {
                if !self.authed {
                    let _ = reply.send(Err("Discord isn't connected".into()));
                } else {
                    self.request(&cmd, args, evt, Pending::Caller(reply));
                }
            }
        }
    }

    fn connect(&mut self) {
        let Some((id, _)) = self.creds.clone() else { return };
        match Conn::open() {
            None => {
                self.next_try = Instant::now() + Duration::from_secs(5);
                self.set_status("not-running", json!({}));
            }
            Some(mut c) => {
                if c.write(0, &json!({ "v": 1, "client_id": id })).is_err() {
                    self.next_try = Instant::now() + Duration::from_secs(5);
                    return;
                }
                self.conn = Some(c);
                self.authed = false;
                self.refreshed = false;
                self.set_status("connecting", json!({}));
            }
        }
    }

    /// Drop the connection without changing the status.
    fn close(&mut self) {
        self.conn = None;
        self.authed = false;
        for (_, p) in self.pending.drain() {
            if let Pending::Caller(tx) = p {
                let _ = tx.send(Err("Discord disconnected".into()));
            }
        }
    }

    fn lost(&mut self, why: &str, retry_secs: u64) {
        self.close();
        self.next_try = Instant::now() + Duration::from_secs(retry_secs);
        self.set_status("not-running", json!({ "error": why }));
    }

    fn request(&mut self, cmd: &str, args: Value, evt: Option<String>, p: Pending) {
        self.nonce += 1;
        let nonce = self.nonce.to_string();
        let mut frame = json!({ "cmd": cmd, "args": args, "nonce": nonce });
        if let Some(e) = evt {
            frame["evt"] = json!(e);
        }
        let Some(c) = self.conn.as_mut() else { return };
        if let Err(e) = c.write(1, &frame) {
            if let Pending::Caller(tx) = p {
                let _ = tx.send(Err(e.to_string()));
            }
            self.lost("Lost the connection to Discord", 5);
            return;
        }
        self.pending.insert(nonce, p);
    }

    fn on_frame(&mut self, op: u32, v: Value) {
        match op {
            2 => {
                // CLOSE: e.g. {"code":4000,"message":"Invalid Client ID"}
                let msg = v["message"].as_str().unwrap_or("Discord closed the connection").to_owned();
                self.close();
                self.next_try = Instant::now() + Duration::from_secs(60);
                self.set_status("error", json!({ "error": msg }));
            }
            3 => {
                if let Some(c) = self.conn.as_mut() {
                    let _ = c.write(4, &v);
                }
            }
            1 => {
                if v["cmd"] == "DISPATCH" && v["evt"] == "READY" {
                    self.after_ready();
                    return;
                }
                if let Some(p) = v["nonce"].as_str().and_then(|n| self.pending.remove(n)) {
                    self.resolve(p, v);
                } else if v["cmd"] == "DISPATCH" {
                    let _ = self.app.emit("discord-event", json!({ "evt": v["evt"], "data": v["data"] }));
                }
            }
            _ => {}
        }
    }

    fn resolve(&mut self, p: Pending, v: Value) {
        let err = (v["evt"] == "ERROR").then(|| v["data"]["message"].as_str().unwrap_or("Discord error").to_owned());
        match p {
            Pending::Caller(tx) => {
                let _ = tx.send(match err {
                    Some(e) => Err(e),
                    None => Ok(v["data"].clone()),
                });
            }
            Pending::Authorize => match err {
                Some(e) => self.set_status("needs-login", json!({ "error": e })),
                None => {
                    let code = v["data"]["code"].as_str().unwrap_or_default().to_owned();
                    match self.exchange(&code) {
                        Ok(access) => self.authenticate(&access),
                        Err(e) => self.set_status("needs-login", json!({ "error": e })),
                    }
                }
            },
            Pending::Authenticate => match err {
                None => {
                    self.authed = true;
                    self.set_status("ready", json!({ "user": v["data"]["user"] }));
                }
                Some(e) => {
                    // An expired or revoked token: try the refresh token once, then ask again.
                    if !self.refreshed {
                        self.refreshed = true;
                        if let Ok(access) = self.refresh() {
                            return self.authenticate(&access);
                        }
                    }
                    let _ = fs::remove_file(&self.token_path);
                    self.set_status("needs-login", json!({ "error": e }));
                }
            },
        }
    }

    fn after_ready(&mut self) {
        let id = self.creds.as_ref().map(|c| c.0.clone()).unwrap_or_default();
        let token = fs::read_to_string(&self.token_path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        match token.filter(|t| t["client_id"] == id.as_str()) {
            None => self.set_status("needs-login", json!({})),
            Some(t) => {
                let access = if t["expires_at"].as_u64().unwrap_or(0) < now_secs() + 3600 {
                    self.refreshed = true;
                    self.refresh().ok()
                } else {
                    t["access_token"].as_str().map(str::to_owned)
                };
                match access {
                    Some(a) => self.authenticate(&a),
                    None => self.set_status("needs-login", json!({})),
                }
            }
        }
    }

    fn authenticate(&mut self, access: &str) {
        self.request("AUTHENTICATE", json!({ "access_token": access }), None, Pending::Authenticate);
    }

    // ---- OAuth2 token endpoint (needs the client secret)
    fn token_call(&self, params: &[(&str, &str)]) -> Result<Value, String> {
        let req = self.http.post(TOKEN_URL).form(params);
        tauri::async_runtime::block_on(async move {
            let r = req.send().await.map_err(|e| e.to_string())?;
            let ok = r.status().is_success();
            let text = r.text().await.map_err(|e| e.to_string())?;
            let v: Value = serde_json::from_str(&text).map_err(|_| text.clone())?;
            if ok {
                Ok(v)
            } else {
                Err(v["error_description"].as_str().or(v["error"].as_str()).unwrap_or(&text).to_owned())
            }
        })
    }

    fn save_token(&self, v: &Value) -> Result<String, String> {
        let access = v["access_token"].as_str().ok_or("Discord sent no access token")?.to_owned();
        let id = self.creds.as_ref().map(|c| c.0.clone()).unwrap_or_default();
        let t = json!({
            "client_id": id,
            "access_token": access,
            "refresh_token": v["refresh_token"],
            "expires_at": now_secs() + v["expires_in"].as_u64().unwrap_or(604800),
        });
        let _ = fs::write(&self.token_path, serde_json::to_string_pretty(&t).unwrap_or_default());
        Ok(access)
    }

    fn exchange(&self, code: &str) -> Result<String, String> {
        let (id, secret) = self.creds.clone().ok_or("Discord isn't set up")?;
        let base = [("client_id", id.as_str()), ("client_secret", secret.as_str()), ("grant_type", "authorization_code"), ("code", code)];
        // Discord sometimes wants the app's registered redirect URI here too.
        let v = self.token_call(&base).or_else(|_| {
            let mut with = base.to_vec();
            with.push(("redirect_uri", REDIRECT));
            self.token_call(&with)
        })?;
        self.save_token(&v)
    }

    fn refresh(&self) -> Result<String, String> {
        let (id, secret) = self.creds.clone().ok_or("Discord isn't set up")?;
        let t: Value = serde_json::from_str(&fs::read_to_string(&self.token_path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let rt = t["refresh_token"].as_str().ok_or("no refresh token")?.to_owned();
        let v = self.token_call(&[("client_id", &id), ("client_secret", &secret), ("grant_type", "refresh_token"), ("refresh_token", &rt)])?;
        self.save_token(&v)
    }
}
