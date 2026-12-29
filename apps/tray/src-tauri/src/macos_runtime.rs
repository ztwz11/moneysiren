//! Own only the bundled child; a CLI-provided runtime is never terminated here.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    net::TcpListener,
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

struct Runtime {
    status: &'static str,
    url: Option<String>,
    child: Option<Child>,
    discovery: Option<PathBuf>,
}

static RUNTIME: Mutex<Runtime> = Mutex::new(Runtime {
    status: "idle", url: None, child: None, discovery: None,
});
static EXITING: AtomicBool = AtomicBool::new(false);

pub fn status() -> String { RUNTIME.lock().unwrap().status.into() }
pub fn base_url() -> Option<String> { RUNTIME.lock().unwrap().url.clone() }

pub fn restore(app: &AppHandle) {
    if base_url().is_some() {
        let _ = super::open_hud_window(app);
    } else if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn start(app: &AppHandle) {
    {
        let mut state = RUNTIME.lock().unwrap();
        if matches!(state.status, "starting" | "ready") || EXITING.load(Ordering::SeqCst) {
            return;
        }
        state.status = "starting";
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = launch(&app);
        if EXITING.load(Ordering::SeqCst) { return; }
        match result {
            Ok(url) => {
                {
                    let mut state = RUNTIME.lock().unwrap();
                    state.url = Some(url);
                    state.status = "ready";
                }
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.hide();
                    }
                    let _ = super::open_hud_window(&handle);
                });
            }
            Err(message) => {
                cleanup();
                RUNTIME.lock().unwrap().status = message;
            }
        }
    });
}

fn launch(app: &AppHandle) -> Result<String, &'static str> {
    let client = reqwest::blocking::Client::builder()
        .no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2)).build().map_err(|_| "startup-failed")?;

    if let Ok(configured) = std::env::var(super::WEB_URL_ENV_KEY) {
        let url = super::normalize_loopback_base_url(&configured).ok_or("invalid-runtime")?;
        if wait_for_health(&client, &url, None) { return Ok(url); }
        return Err("external-runtime-unavailable");
    }

    let resources = app.path().resource_dir().map_err(|_| "runtime-missing")?;
    let node = resources.join("native-runtime/bin/node");
    let server = resources.join("native-runtime/web/apps/web/server.js");
    if !node.is_file() || !server.is_file() || !resources.join("native-runtime/parent-watch.cjs").is_file() {
        return Err("runtime-missing");
    }
    let data = data_dir().ok_or("data-unavailable")?;
    fs::create_dir_all(&data).map_err(|_| "data-unavailable")?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "port-unavailable")?;
    let port = listener.local_addr().map_err(|_| "port-unavailable")?.port();
    drop(listener);
    let url = format!("http://127.0.0.1:{port}");
    let mut command = Command::new(node);
    command.arg("--require").arg(resources.join("native-runtime/parent-watch.cjs"))
        .arg(&server).current_dir(&data)
        .env("HOSTNAME", "127.0.0.1").env("PORT", port.to_string())
        .env("MONEYSIREN_WEB_URL", &url)
        .env("MONEYSIREN_DESKTOP_APP", std::env::current_exe().map_err(|_| "runtime-missing")?)
        // Finder does not inherit shell secrets; preserve explicit process env only.
        .env("MONEYSIREN_DB_PATH", std::env::var_os("MONEYSIREN_DB_PATH")
            .unwrap_or_else(|| data.join("moneysiren.sqlite").into_os_string()))
        .env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // Next standalone changes cwd to its immutable bundle directory. Route all
    // existing writable stores to Application Support, never into the signed app.
    for (key, filename) in [
        ("MONEYSIREN_NOTIFICATION_PREFS_PATH", "notification-preferences.json"),
        ("MONEYSIREN_CREDENTIAL_VAULT_PATH", "credentials-vault.json"),
        ("MONEYSIREN_CODEX_RESET_CREDIT_OBSERVATIONS_PATH", "codex-reset-credit-observations.json"),
        ("MONEYSIREN_CODEX_RESET_CREDIT_ALERT_HISTORY_PATH", "codex-reset-credit-alert-history.json"),
    ] {
        command.env(key, std::env::var_os(key).unwrap_or_else(|| data.join(filename).into_os_string()));
    }
    let child = command.spawn().map_err(|_| "runtime-launch-failed")?;
    let pid = child.id();
    {
        let mut state = RUNTIME.lock().unwrap();
        state.child = Some(child);
        if EXITING.load(Ordering::SeqCst) {
            drop(state);
            cleanup();
            return Err("startup-failed");
        }
    }
    if !wait_for_health(&client, &url, Some(pid)) { return Err("runtime-launch-failed"); }

    // This file contains process discovery metadata only, never credentials.
    let path = data.join("native-runtime.json");
    let temporary = data.join("native-runtime.json.tmp");
    let payload = serde_json::json!({
        "version": 1, "appPid": std::process::id(), "serverPid": pid,
        "port": port, "product": "MoneySiren"
    });
    let mut file = OpenOptions::new().create(true).truncate(true).write(true)
        .mode(0o600).open(&temporary).map_err(|_| "data-unavailable")?;
    file.write_all(payload.to_string().as_bytes()).map_err(|_| "data-unavailable")?;
    fs::rename(temporary, &path).map_err(|_| "data-unavailable")?;
    RUNTIME.lock().unwrap().discovery = Some(path);
    Ok(url)
}

fn wait_for_health(client: &reqwest::blocking::Client, url: &str, pid: Option<u32>) -> bool {
    let deadline = Instant::now() + Duration::from_secs(45);
    while Instant::now() < deadline && !EXITING.load(Ordering::SeqCst) {
        if let Some(child) = RUNTIME.lock().unwrap().child.as_mut() {
            if !matches!(child.try_wait(), Ok(None)) { return false; }
        }
        if let Ok(response) = client.get(format!("{url}/api/local/health")).send() {
            if response.status().is_success() {
                if let Ok(body) = response.json::<serde_json::Value>() {
                    if valid_health(&body, pid) { return true; }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

fn valid_health(body: &serde_json::Value, pid: Option<u32>) -> bool {
    body["product"] == "MoneySiren" && body["desktopProtocol"] == 1 &&
    body["status"] == "ok" && body["loopbackOnly"] == true &&
    pid.is_none_or(|value| body["runtimePid"].as_u64() == Some(value as u64))
}

fn data_dir() -> Option<PathBuf> {
    std::env::var_os("MONEYSIREN_DESKTOP_DATA_DIR").map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home)
            .join("Library/Application Support/MoneySiren")))
}

fn cleanup() {
    let mut state = RUNTIME.lock().unwrap();
    if let Some(mut child) = state.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if let Some(path) = state.discovery.take() { let _ = fs::remove_file(path); }
    state.url = None;
}

pub fn stop() {
    EXITING.store(true, Ordering::SeqCst);
    cleanup();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn health_requires_product_protocol_and_owned_pid() {
        let body = serde_json::json!({"product":"MoneySiren", "desktopProtocol":1,
            "status":"ok", "loopbackOnly":true, "runtimePid":123});
        assert!(valid_health(&body, Some(123)));
        assert!(valid_health(&body, None));
        assert!(!valid_health(&body, Some(124)));
        assert!(!valid_health(&serde_json::json!({"status":"ok"}), None));
        let mut incompatible = body.clone();
        incompatible["desktopProtocol"] = 2.into();
        assert!(!valid_health(&incompatible, None));
    }
}
