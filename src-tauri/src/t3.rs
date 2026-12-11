//! T3 Code status for the T3 widget, read straight from T3 Code's own files
//! (read-only; T3 Code never notices):
//!   ~/.t3/userdata/statev2.sqlite       threads, runs and what each run is doing
//!   ~/.t3/userdata/server-runtime.json  whether T3 Code is open
//!   ~/.t3/caches/<provider>.json        plan usage limits (Claude, Codex, ...)

use std::{fs, path::PathBuf};

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};

/// SECONDSCREEN_T3_HOME overrides ~/.t3 (for testing against a copy).
fn home() -> Option<PathBuf> {
    if let Ok(h) = std::env::var("SECONDSCREEN_T3_HOME") {
        return Some(PathBuf::from(h));
    }
    std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".t3"))
}

/// Item types that mean "T3 is waiting on you".
const ASKS: &[&str] = &["approval_request", "user_input_request", "secret_request"];
/// Item types that don't describe what the agent is doing.
const QUIET: &[&str] = &["checkpoint", "system_notice", "notification", "user_message", "compaction"];

pub fn status() -> Result<Value, String> {
    let home = home().ok_or("no home folder")?;
    let data = home.join("userdata");
    let open = server_open(&data);
    let limits = limits(&home.join("caches"));
    let db = data.join("statev2.sqlite");
    if !db.exists() {
        return Ok(json!({ "installed": false, "open": false, "threads": [], "limits": limits }));
    }
    let threads = threads(&db).map_err(|e| format!("couldn't read T3 Code's data: {e}"))?;
    Ok(json!({ "installed": true, "open": open, "threads": threads, "limits": limits }))
}

fn server_open(data: &std::path::Path) -> bool {
    let Ok(text) = fs::read_to_string(data.join("server-runtime.json")) else { return false };
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return false };
    v["pid"].as_u64().is_some_and(|pid| crate::fg::pid_alive(pid as u32))
}

fn threads(db: &std::path::Path) -> rusqlite::Result<Vec<Value>> {
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    c.busy_timeout(std::time::Duration::from_millis(500))?;

    // Each live thread's latest run, newest activity first. Threads cleared
    // (settled) in T3 Code drop off until a new run starts after the clear;
    // snoozed threads stay hidden until the snooze ends. Times are ISO-8601 UTC
    // with milliseconds, so they compare as strings.
    let mut stmt = c.prepare(
        "SELECT t.thread_id, t.title, p.title, r.run_id, r.status, r.requested_at, r.completed_at
         FROM orchestration_v2_projection_threads t
         JOIN orchestration_v2_projection_runs r ON r.thread_id = t.thread_id
           AND r.ordinal = (SELECT max(ordinal) FROM orchestration_v2_projection_runs WHERE thread_id = t.thread_id)
         LEFT JOIN projection_projects p ON p.project_id = t.project_id
         WHERE t.archived_at IS NULL AND t.deleted_at IS NULL
           AND NOT (
             json_extract(t.payload_json, '$.settledAt') IS NOT NULL
             AND coalesce(json_extract(t.payload_json, '$.settledOverride'), 'settled') = 'settled'
             AND r.requested_at <= json_extract(t.payload_json, '$.settledAt')
           )
           AND coalesce(json_extract(t.payload_json, '$.snoozedUntil'), '') <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         ORDER BY coalesce(r.completed_at, r.requested_at) DESC
         LIMIT 8",
    )?;
    let rows: Vec<(String, String, Option<String>, String, String, String, Option<String>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))?
        .collect::<Result<_, _>>()?;

    let mut items = c.prepare(
        "SELECT type, status, payload_json FROM orchestration_v2_projection_turn_items
         WHERE run_id = ?1 ORDER BY ordinal DESC LIMIT 40",
    )?;
    let mut out = Vec::new();
    for (id, title, project, run, status, started, finished) in rows {
        let mut doing = None;
        let mut ask = None;
        let mut todo = None;
        if status == "running" {
            let list: Vec<(String, String, String)> = items
                .query_map([&run], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<Result<_, _>>()?;
            for (kind, st, payload) in &list {
                let p: Value = serde_json::from_str(payload).unwrap_or(Value::Null);
                let open = !matches!(st.as_str(), "completed" | "cancelled" | "failed");
                if ask.is_none() && open && ASKS.contains(&kind.as_str()) {
                    ask = Some(describe_ask(kind, &p));
                }
                if todo.is_none() && kind == "todo_list" {
                    todo = describe_todo(&p);
                }
                if doing.is_none() && !QUIET.contains(&kind.as_str()) && !ASKS.contains(&kind.as_str()) {
                    doing = Some(describe(kind, open, &p));
                }
            }
        }
        // The last thing the agent said (shown once it's done).
        let last_said = c
            .query_row(
                "SELECT payload_json FROM orchestration_v2_projection_messages
                 WHERE thread_id = ?1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 1",
                [&id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|p| serde_json::from_str::<Value>(&p).ok())
            .and_then(|p| p["text"].as_str().map(|s| one_line(s, 160)));
        out.push(json!({
            "id": id, "title": title, "project": project, "status": status,
            "startedAt": started, "finishedAt": finished,
            "doing": doing, "ask": ask, "todo": todo, "lastSaid": last_said,
        }));
    }
    Ok(out)
}

fn one_line(s: &str, max: usize) -> String {
    let line = s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = line.trim_start_matches(['#', '*', '-', ' ']).replace("**", "").replace('`', "");
    if line.chars().count() > max {
        format!("{}…", line.chars().take(max - 1).collect::<String>().trim_end())
    } else {
        line
    }
}

fn file_name(p: &str) -> &str {
    p.rsplit(['\\', '/']).next().unwrap_or(p)
}

/// What the agent is doing, in a few words. `open` = still in progress.
fn describe(kind: &str, open: bool, p: &Value) -> Value {
    let s = |k: &str| p[k].as_str().unwrap_or("");
    let text = match kind {
        "reasoning" => "Thinking".to_string(),
        "assistant_message" => one_line(s("text"), 120),
        "command_execution" => format!("Running {}", one_line(s("input"), 80)),
        "dynamic_tool" => {
            let tool = s("toolName");
            let input = &p["input"];
            let desc = input["description"].as_str().map(|d| one_line(d, 90));
            match (tool, desc) {
                (_, Some(d)) if !d.is_empty() => d,
                ("Read", _) => format!("Reading {}", file_name(input["file_path"].as_str().unwrap_or(""))),
                ("Edit" | "Write", _) => format!("Editing {}", file_name(input["file_path"].as_str().unwrap_or(""))),
                ("Grep" | "Glob", _) => "Searching the code".into(),
                (t, _) if t.starts_with("mcp__") => format!("Using {}", t.trim_start_matches("mcp__").replace("__", ": ").replace('_', " ")),
                (t, _) => format!("Using {t}"),
            }
        }
        "file_change" => format!("Editing {}", file_name(s("fileName"))),
        "file_search" => one_line(if s("title").is_empty() { "Searching files" } else { s("title") }, 90),
        "web_search" => "Searching the web".into(),
        "todo_list" => "Planning".into(),
        "error" => "Hit an error".into(),
        other => other.replace('_', " "),
    };
    json!({ "kind": kind, "text": text, "active": open })
}

fn describe_ask(kind: &str, p: &Value) -> Value {
    let (what, text) = match kind {
        "user_input_request" => (
            "question",
            p["questions"][0]["question"].as_str().map(|q| one_line(q, 140)).unwrap_or_else(|| "Has a question for you".into()),
        ),
        "secret_request" => ("secret", p["label"].as_str().map(|l| one_line(l, 120)).unwrap_or_else(|| "Needs a secret".into())),
        _ => {
            let k = p["requestKind"].as_str().unwrap_or("");
            let detail = p["prompt"].as_str().or(p["title"].as_str()).map(|t| one_line(t, 140));
            ("permission", detail.unwrap_or_else(|| format!("Wants permission{}", if k.is_empty() { String::new() } else { format!(": {}", k.replace(['-', '_'], " ")) })))
        }
    };
    json!({ "kind": what, "text": text })
}

fn describe_todo(p: &Value) -> Option<Value> {
    let steps = p["steps"].as_array()?;
    if steps.is_empty() {
        return None;
    }
    let done = steps.iter().filter(|s| s["status"] == "completed").count();
    let now = steps
        .iter()
        .find(|s| s["status"] == "in_progress" || s["status"] == "inProgress")
        .and_then(|s| s["text"].as_str().map(|t| one_line(t, 90)));
    Some(json!({ "done": done, "total": steps.len(), "now": now }))
}

/// Plan limits T3 Code last fetched for each signed-in provider.
fn limits(caches: &std::path::Path) -> Vec<Value> {
    let Ok(dir) = fs::read_dir(caches) else { return Vec::new() };
    let mut out: Vec<Value> = dir
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_str::<Value>(&fs::read_to_string(e.path()).ok()?).ok())
        .filter(|v| v["enabled"] != false && v["usageLimits"]["windows"].as_array().is_some_and(|w| !w.is_empty()))
        .map(|v| {
            let u = &v["usageLimits"];
            json!({
                "provider": v["displayName"],
                "plan": v["auth"]["label"].as_str().or(v["auth"]["type"].as_str()),
                "checkedAt": u["checkedAt"],
                "windows": u["windows"].as_array().unwrap().iter().map(|w| json!({
                    "id": w["id"], "label": w["label"], "usedPercent": w["usedPercent"], "resetsAt": w["resetsAt"],
                })).collect::<Vec<_>>(),
                "resets": u["resetCredits"]["availableCount"],
            })
        })
        .collect();
    out.sort_by(|a, b| a["provider"].as_str().cmp(&b["provider"].as_str()));
    out
}

#[cfg(test)]
mod tests {
    /// Prints the status from this PC's T3 Code: cargo test --lib t3 -- --ignored --nocapture
    #[test]
    #[ignore]
    fn live() {
        println!("{}", serde_json::to_string_pretty(&super::status().unwrap()).unwrap());
    }
}
