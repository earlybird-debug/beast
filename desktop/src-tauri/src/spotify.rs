/* Local Spotify Soloist adapter.
   - The Soloist API key is stored only in Windows Credential Manager and is passed to the
     user-selected official soloist.exe at process start. It is never returned to the webview or logged.
   - Soloist's WebSocket has no authentication/TLS. Beast binds it to 127.0.0.1 on an OS-chosen port,
     connects only from Rust, and exposes a small allowlisted command surface through Tauri.
   - The player is started only by an explicit user action. */

use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use serde_json::{json, Map, Value};

pub const SOLOIST_SECRET_NAME: &str = "spotify-soloist-key";
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_MESSAGE_BYTES: usize = 2 * 1024 * 1024;
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(15);
const AUTH_WAIT: Duration = Duration::from_millis(1600);
static MASK_COUNTER: AtomicU64 = AtomicU64::new(1);

fn platform_supported() -> bool {
    cfg!(all(target_os = "windows", target_arch = "x86_64"))
}

fn platform_label() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/* ------------------------------------------------------------------ */
/* Soloist manager state                                               */
/* ------------------------------------------------------------------ */

struct Inner {
    generation: u64,
    child: Option<Child>,
    writer: Option<TcpStream>,
    ws_connected: bool,
    phase_hint: String,
    last_error: String,
    exit_code: Option<i32>,
    logged_in: bool,
    is_active: bool,
    device_name: String,
    playback: Option<Value>,
    queue: Option<Value>,
}

impl Inner {
    fn initial() -> Self {
        Self {
            generation: 0,
            child: None,
            writer: None,
            ws_connected: false,
            phase_hint: "stopped".to_string(),
            last_error: String::new(),
            exit_code: None,
            logged_in: false,
            is_active: false,
            device_name: "beast".to_string(),
            playback: None,
            queue: None,
        }
    }
}

pub struct SpotifyState {
    inner: Arc<Mutex<Inner>>,
}

impl SpotifyState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner::initial())),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, Inner>, String> {
        self.inner
            .lock()
            .map_err(|_| "Could not lock the local Spotify player state.".to_string())
    }
}

struct SoloistDirs {
    root: PathBuf,
    data_dir: PathBuf,
    cache_dir: PathBuf,
}

fn soloist_dirs(app: &tauri::AppHandle) -> Result<SoloistDirs, String> {
    use tauri::Manager;
    let base = app
        .path()
        .app_local_data_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|error| format!("Could not find Beast's local data folder: {error}"))?;
    let root = base.join("data").join("spotify-soloist");
    Ok(SoloistDirs {
        data_dir: root.join("data"),
        cache_dir: root.join("cache"),
        root,
    })
}

fn key_present() -> bool {
    crate::extras::secure_get(SOLOIST_SECRET_NAME)
        .ok()
        .flatten()
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
}

fn validate_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.len() < 10
        || key.len() > 4096
        || !key.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
    {
        return Err("Enter a valid Soloist API key: printable characters with no spaces.".to_string());
    }
    Ok(key.to_string())
}

fn validate_device_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(|ch| ch.is_control()) {
        return Err("Choose a device name from 1 to 40 printable characters.".to_string());
    }
    Ok(name.to_string())
}

fn validate_executable(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Choose the extracted soloist.exe from Spotify's official Windows x64 build.".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_file() {
        return Err("That soloist.exe file no longer exists at this path.".to_string());
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name != "soloist.exe" {
        return Err("Choose the soloist.exe file from the extracted Spotify Soloist build.".to_string());
    }
    Ok(path)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyStatus {
    supported: bool,
    platform: String,
    key_present: bool,
    running: bool,
    ws_connected: bool,
    phase: String,
    message: String,
    device_name: String,
    logged_in: bool,
    is_active: bool,
    playback: Option<Value>,
    queue: Option<Value>,
    exit_code: Option<i32>,
    data_dir: String,
    cache_dir: String,
    updated_at: u64,
}

fn compute_phase(inner: &Inner) -> String {
    match inner.phase_hint.as_str() {
        "expired_build" | "start_failed" | "crashed" | "stopped" => return inner.phase_hint.clone(),
        "unavailable" => return "unavailable".to_string(),
        "starting" if !inner.ws_connected => return "starting".to_string(),
        "starting" if !inner.logged_in => return "waiting_pairing".to_string(),
        _ => {}
    }
    if inner.child.is_none() {
        return "stopped".to_string();
    }
    if !inner.ws_connected {
        return "unavailable".to_string();
    }
    if !inner.logged_in {
        return "waiting_pairing".to_string();
    }
    match inner
        .playback
        .as_ref()
        .and_then(|playback| playback.get("status"))
        .and_then(Value::as_str)
    {
        Some("playing") | Some("buffering") => "playing".to_string(),
        Some("paused") => "paused".to_string(),
        _ => "ready".to_string(),
    }
}

fn build_status(
    app: &tauri::AppHandle,
    inner: &Inner,
    override_phase: Option<&str>,
    override_message: Option<&str>,
) -> SpotifyStatus {
    let (data_dir, cache_dir) = soloist_dirs(app)
        .map(|dirs| {
            (
                dirs.data_dir.to_string_lossy().to_string(),
                dirs.cache_dir.to_string_lossy().to_string(),
            )
        })
        .unwrap_or_default();
    let phase = override_phase
        .map(str::to_string)
        .unwrap_or_else(|| compute_phase(inner));
    let message = override_message
        .map(str::to_string)
        .unwrap_or_else(|| inner.last_error.clone());
    SpotifyStatus {
        supported: platform_supported(),
        platform: platform_label(),
        key_present: key_present(),
        running: inner.child.is_some(),
        ws_connected: inner.ws_connected,
        phase,
        message,
        device_name: inner.device_name.clone(),
        logged_in: inner.logged_in,
        is_active: inner.is_active,
        playback: inner.playback.clone(),
        queue: inner.queue.clone(),
        exit_code: inner.exit_code,
        data_dir,
        cache_dir,
        updated_at: now_ms(),
    }
}

/// Stop any running Soloist process and make its old threads harmless. Never panics or logs the key.
fn stop_running(state: &SpotifyState) {
    let child = match state.lock() {
        Ok(mut inner) => {
            inner.generation = inner.generation.wrapping_add(1);
            let child = inner.child.take();
            inner.writer = None;
            inner.ws_connected = false;
            inner.phase_hint = "stopped".to_string();
            inner.last_error.clear();
            inner.exit_code = None;
            inner.logged_in = false;
            inner.is_active = false;
            inner.playback = None;
            inner.queue = None;
            child
        }
        Err(_) => None,
    };
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Called by the Tauri shell on exit and before an update install.
pub fn stop_spotify(state: &SpotifyState) {
    stop_running(state);
}

/* ------------------------------------------------------------------ */
/* Tauri commands                                                      */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn spotify_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<SpotifyStatus, String> {
    let inner = state.lock()?;
    Ok(build_status(&app, &inner, None, None))
}

#[tauri::command]
pub fn spotify_set_key(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    value: String,
) -> Result<SpotifyStatus, String> {
    if !platform_supported() {
        return Err("Spotify Soloist is supported only in the Windows x64 Beast desktop build.".to_string());
    }
    let key = validate_key(&value)?;
    crate::extras::secure_set(SOLOIST_SECRET_NAME, &key)?;
    let inner = state.lock()?;
    Ok(build_status(&app, &inner, None, None))
}

#[tauri::command]
pub fn spotify_disconnect(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<SpotifyStatus, String> {
    stop_running(state.inner());
    let key_result = crate::extras::secure_delete(SOLOIST_SECRET_NAME);
    let mut dir_error = String::new();
    if let Ok(dirs) = soloist_dirs(&app) {
        if dirs.root.exists() {
            if let Err(error) = fs::remove_dir_all(&dirs.root) {
                dir_error = format!("Could not remove Beast's local Soloist session folder: {error}");
            }
        }
    }
    key_result?;
    if !dir_error.is_empty() {
        return Err(dir_error);
    }
    let inner = state.lock()?;
    Ok(build_status(&app, &inner, None, None))
}

#[tauri::command]
pub fn spotify_pick_executable() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Choose soloist.exe from the official Spotify Soloist build")
        .add_filter("Spotify Soloist", &["exe"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name != "soloist.exe" {
        return Err("Choose the soloist.exe file from the extracted Spotify Soloist build.".to_string());
    }
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn spotify_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<SpotifyStatus, String> {
    stop_running(state.inner());
    let inner = state.lock()?;
    Ok(build_status(&app, &inner, None, None))
}

#[tauri::command(rename_all = "camelCase")]
pub fn spotify_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    executable: String,
    device_name: String,
) -> Result<SpotifyStatus, String> {
    if !platform_supported() {
        let inner = state.lock()?;
        return Ok(build_status(
            &app,
            &inner,
            Some("unsupported"),
            Some("Spotify Soloist is supported only in the Windows x64 Beast desktop build."),
        ));
    }

    let device_name = validate_device_name(&device_name)?;
    let executable = match validate_executable(&executable) {
        Ok(path) => path,
        Err(message) => {
            let inner = state.lock()?;
            if inner.child.is_some() {
                return Ok(build_status(&app, &inner, None, None));
            }
            return Ok(build_status(
                &app,
                &inner,
                Some("missing_executable"),
                Some(&message),
            ));
        }
    };
    let key = match crate::extras::secure_get(SOLOIST_SECRET_NAME) {
        Ok(Some(value)) if validate_key(&value).is_ok() => validate_key(&value)?,
        Ok(_) => {
            let inner = state.lock()?;
            if inner.child.is_some() {
                return Ok(build_status(&app, &inner, None, None));
            }
            return Ok(build_status(
                &app,
                &inner,
                Some("missing_key"),
                Some("No Soloist API key is saved. Add your own key in Settings → Integrations → Spotify."),
            ));
        }
        Err(_) => return Err("Could not read the saved Soloist key from Windows Credential Manager.".to_string()),
    };

    let dirs = soloist_dirs(&app)?;
    fs::create_dir_all(&dirs.data_dir).map_err(|error| format!("Could not create the Soloist data folder: {error}"))?;
    fs::create_dir_all(&dirs.cache_dir).map_err(|error| format!("Could not create the Soloist cache folder: {error}"))?;
    let _ = fs::remove_file(dirs.data_dir.join("ws.addr"));
    let _ = fs::remove_file(dirs.data_dir.join("ws.port"));

    stop_running(state.inner());

    let mut command = Command::new(&executable);
    command
        .arg("--device-name")
        .arg(&device_name)
        .arg("--api-key")
        .arg(&key)
        .arg("--data-dir")
        .arg(&dirs.data_dir)
        .arg("--cache-dir")
        .arg(&dirs.cache_dir)
        .arg("--ws")
        .arg("127.0.0.1:0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let child = command
        .spawn()
        .map_err(|error| format!("Could not start soloist.exe: {error}"))?;

    let generation = {
        let mut inner = state.lock()?;
        inner.generation = inner.generation.wrapping_add(1);
        inner.child = Some(child);
        inner.writer = None;
        inner.ws_connected = false;
        inner.phase_hint = "starting".to_string();
        inner.last_error.clear();
        inner.exit_code = None;
        inner.logged_in = false;
        inner.is_active = false;
        inner.device_name = device_name.clone();
        inner.playback = None;
        inner.queue = None;
        inner.generation
    };

    let deadline = Instant::now() + DISCOVERY_TIMEOUT;
    let mut endpoint: Option<(TcpStream, TcpStream)> = None;
    while Instant::now() < deadline {
        let exited = {
            let mut inner = state.lock()?;
            if inner.generation != generation {
                return Ok(build_status(&app, &inner, None, None));
            }
            let status = inner.child.as_mut().and_then(|child| child.try_wait().ok()).flatten();
            if let Some(status) = status {
                let code = status.code();
                inner.child = None;
                inner.ws_connected = false;
                inner.writer = None;
                inner.exit_code = code;
                inner.playback = None;
                inner.queue = None;
                if code == Some(10) {
                    inner.phase_hint = "expired_build".to_string();
                    inner.last_error =
                        "Spotify Soloist build expired (exit code 10). Download a newer official build."
                            .to_string();
                } else {
                    inner.phase_hint = "start_failed".to_string();
                    inner.last_error = format!(
                        "Soloist exited during startup (exit code {}). Check that your key is valid, the build is Windows x64, and soloist.exe is in a writable folder.",
                        code.map(|value| value.to_string()).unwrap_or_else(|| "unknown".to_string())
                    );
                }
                true
            } else {
                inner.child.is_none()
            }
        };
        if exited {
            let inner = state.lock()?;
            return Ok(build_status(&app, &inner, None, None));
        }
        if let Some((addr, port)) = read_ws_runtime(&dirs.data_dir) {
            if let Some(socket) = parse_loopback_endpoint(&addr, port) {
                if let Ok(pair) = ws_connect(socket) {
                    endpoint = Some(pair);
                    break;
                }
            }
        }
        thread::sleep(Duration::from_millis(50));
    }

    let Some((writer, reader)) = endpoint else {
        let child = {
            let mut inner = state.lock()?;
            if inner.generation != generation {
                return Ok(build_status(&app, &inner, None, None));
            }
            inner.ws_connected = false;
            inner.writer = None;
            inner.phase_hint = "start_failed".to_string();
            inner.last_error =
                "Soloist did not open its loopback WebSocket within 15 seconds. Check the key and the official Windows x64 build."
                    .to_string();
            inner.child.take()
        };
        if let Some(mut child) = child {
            let _ = child.kill();
            let _ = child.wait();
        }
        let inner = state.lock()?;
        return Ok(build_status(&app, &inner, None, None));
    };

    {
        let mut inner = state.lock()?;
        if inner.generation != generation {
            return Ok(build_status(&app, &inner, None, None));
        }
        inner.writer = Some(writer);
        inner.ws_connected = true;
        inner.phase_hint.clear();
        inner.last_error.clear();
    }

    let (first_tx, first_rx) = mpsc::channel::<()>();
    spawn_ws_reader(state.inner.clone(), generation, reader, first_tx);
    spawn_process_monitor(state.inner.clone(), generation);
    let _ = first_rx.recv_timeout(AUTH_WAIT);

    let inner = state.lock()?;
    Ok(build_status(&app, &inner, None, None))
}

fn build_command_messages(command: &str, value: Option<&Value>) -> Result<Vec<Value>, String> {
    let messages = match command {
        "play" => {
            if value.map(|entry| !entry.is_null()).unwrap_or(false) {
                return Err("Starting a specific Spotify URI is not supported in this prototype.".to_string());
            }
            vec![json!({"type": "command", "command": "play"})]
        }
        "pause" => vec![json!({"type": "command", "command": "pause"})],
        "skip_next" => vec![json!({"type": "command", "command": "skip_next"})],
        "skip_prev" => vec![json!({"type": "command", "command": "skip_prev"})],
        "activate" => vec![json!({"type": "command", "command": "activate"})],
        "deactivate" => vec![json!({"type": "command", "command": "deactivate"})],
        "get_state" => vec![json!({"type": "command", "command": "get_state"})],
        "get_auth_state" => vec![json!({"type": "command", "command": "get_auth_state"})],
        "get_queue" => vec![json!({"type": "command", "command": "get_queue", "limit": 10})],
        "seek" => {
            let position = value
                .and_then(|entry| entry.get("positionMs").and_then(Value::as_f64).or_else(|| entry.as_f64()))
                .ok_or_else(|| "Seek needs a position in milliseconds.".to_string())?;
            if !position.is_finite() || !(0.0..=86_400_000.0).contains(&position) {
                return Err("Seek position is outside the allowed range.".to_string());
            }
            vec![json!({"type": "command", "command": "seek", "position_ms": position.round() as i64})]
        }
        "set_volume" => {
            let volume = value
                .and_then(|entry| entry.get("volume").and_then(Value::as_f64).or_else(|| entry.as_f64()))
                .ok_or_else(|| "Volume needs a number from 0 to 100.".to_string())?;
            if !volume.is_finite() || !(0.0..=100.0).contains(&volume) {
                return Err("Volume must be from 0 to 100.".to_string());
            }
            vec![json!({"type": "command", "command": "set_volume", "volume": volume.round() as i64})]
        }
        "set_shuffle" => {
            let enabled = value
                .and_then(Value::as_bool)
                .ok_or_else(|| "Shuffle needs true or false.".to_string())?;
            vec![json!({"type": "command", "command": "set_shuffle", "enabled": enabled})]
        }
        "set_repeat" => {
            let mode = value.and_then(Value::as_str).unwrap_or("");
            match mode {
                "off" => vec![
                    json!({"type": "command", "command": "set_repeat_track", "enabled": false}),
                    json!({"type": "command", "command": "set_repeat_context", "enabled": false}),
                ],
                "context" => vec![
                    json!({"type": "command", "command": "set_repeat_track", "enabled": false}),
                    json!({"type": "command", "command": "set_repeat_context", "enabled": true}),
                ],
                "track" => vec![
                    json!({"type": "command", "command": "set_repeat_context", "enabled": false}),
                    json!({"type": "command", "command": "set_repeat_track", "enabled": true}),
                ],
                _ => return Err("Repeat must be off, context, or track.".to_string()),
            }
        }
        _ => return Err("That Spotify control is not supported.".to_string()),
    };
    Ok(messages)
}

#[tauri::command]
pub fn spotify_command(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    command: String,
    value: Option<Value>,
) -> Result<SpotifyStatus, String> {
    let messages = build_command_messages(&command, value.as_ref())?;
    {
        let mut inner = state.lock()?;
        if inner.child.is_none() || !inner.ws_connected {
            return Err("Soloist is not running or its local connection is not ready.".to_string());
        }
        if !inner.logged_in
            && !matches!(command.as_str(), "get_state" | "get_queue" | "get_auth_state")
        {
            return Err("Soloist is not paired with Spotify yet.".to_string());
        }
        inner.last_error.clear();
        let writer = inner
            .writer
            .as_mut()
            .ok_or_else(|| "The local Soloist connection is not ready.".to_string())?;
        for message in &messages {
            write_ws_text(writer, message)?;
        }
    }
    let inner = state.lock()?;
    Ok(build_status(&app, &inner, None, None))
}

/* ------------------------------------------------------------------ */
/* Loopback discovery + WebSocket client                               */
/* ------------------------------------------------------------------ */

fn parse_loopback_endpoint(addr: &str, port: u16) -> Option<SocketAddr> {
    if port == 0 {
        return None;
    }
    let ip: IpAddr = addr.trim().parse().ok()?;
    if !ip.is_loopback() {
        return None;
    }
    Some(SocketAddr::new(ip, port))
}

fn read_ws_runtime(data_dir: &Path) -> Option<(String, u16)> {
    let addr = fs::read_to_string(data_dir.join("ws.addr")).ok()?.trim().to_string();
    let port_text = fs::read_to_string(data_dir.join("ws.port")).ok()?;
    let port = port_text.trim().parse::<u16>().ok()?;
    if addr.is_empty() || port == 0 {
        return None;
    }
    Some((addr, port))
}

fn ws_accept_for(key: &str) -> String {
    let mut input = Vec::with_capacity(key.len() + WS_GUID.len());
    input.extend_from_slice(key.as_bytes());
    input.extend_from_slice(WS_GUID.as_bytes());
    BASE64.encode(sha1(&input))
}

fn ws_connect(socket: SocketAddr) -> Result<(TcpStream, TcpStream), String> {
    let stream = TcpStream::connect_timeout(&socket, Duration::from_millis(900))
        .map_err(|error| format!("WebSocket connect failed: {error}"))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let nonce_seed = format!("{}-{}-{}", now_ms(), std::process::id(), MASK_COUNTER.fetch_add(1, Ordering::SeqCst));
    let nonce_hash = sha1(nonce_seed.as_bytes());
    let client_key = BASE64.encode(&nonce_hash[..16]);
    let request = format!(
        "GET / HTTP/1.1\r\nHost: {}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {}\r\nSec-WebSocket-Version: 13\r\n\r\n",
        socket, client_key
    );
    let mut writer = stream
        .try_clone()
        .map_err(|error| format!("WebSocket clone failed: {error}"))?;
    writer
        .write_all(request.as_bytes())
        .map_err(|error| format!("WebSocket handshake write failed: {error}"))?;
    let _ = writer.flush();

    let mut reader = stream;
    let mut response = Vec::new();
    let mut byte = [0u8; 1];
    while response.len() < 8192 {
        reader
            .read_exact(&mut byte)
            .map_err(|error| format!("WebSocket handshake read failed: {error}"))?;
        response.push(byte[0]);
        if response.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    if !response.ends_with(b"\r\n\r\n") {
        return Err("WebSocket handshake response was too large.".to_string());
    }
    let text = String::from_utf8_lossy(&response);
    let mut lines = text.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    if !status_line.starts_with("HTTP/1.1 101") {
        return Err(format!("WebSocket handshake was rejected: {}", status_line.chars().take(80).collect::<String>()));
    }
    let mut accept = "";
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("sec-websocket-accept") {
                accept = value.trim();
                break;
            }
        }
    }
    let expected = ws_accept_for(&client_key);
    if accept.is_empty() || accept != expected {
        return Err("WebSocket handshake returned an invalid accept key.".to_string());
    }

    let _ = reader.set_read_timeout(None);
    let _ = writer.set_write_timeout(Some(Duration::from_secs(5)));
    Ok((writer, reader))
}

struct WsFrame {
    fin: bool,
    opcode: u8,
    payload: Vec<u8>,
}

fn read_ws_frame(stream: &mut TcpStream) -> Result<WsFrame, String> {
    let mut head = [0u8; 2];
    stream
        .read_exact(&mut head)
        .map_err(|error| format!("WebSocket read failed: {error}"))?;
    if head[0] & 0x70 != 0 {
        return Err("WebSocket frame used unsupported extensions.".to_string());
    }
    let fin = head[0] & 0x80 != 0;
    let opcode = head[0] & 0x0f;
    let masked = head[1] & 0x80 != 0;
    let mut length = (head[1] & 0x7f) as usize;
    if length == 126 {
        let mut bytes = [0u8; 2];
        stream
            .read_exact(&mut bytes)
            .map_err(|error| format!("WebSocket length read failed: {error}"))?;
        length = u16::from_be_bytes(bytes) as usize;
    } else if length == 127 {
        let mut bytes = [0u8; 8];
        stream
            .read_exact(&mut bytes)
            .map_err(|error| format!("WebSocket length read failed: {error}"))?;
        let declared = u64::from_be_bytes(bytes);
        if declared > MAX_WS_MESSAGE_BYTES as u64 {
            return Err("WebSocket frame is too large.".to_string());
        }
        length = declared as usize;
    }
    if length > MAX_WS_MESSAGE_BYTES {
        return Err("WebSocket frame is too large.".to_string());
    }
    if opcode >= 0x8 && length > 125 {
        return Err("WebSocket control frame is too large.".to_string());
    }
    let mask = if masked {
        let mut bytes = [0u8; 4];
        stream
            .read_exact(&mut bytes)
            .map_err(|error| format!("WebSocket mask read failed: {error}"))?;
        Some(bytes)
    } else {
        None
    };
    let mut payload = vec![0u8; length];
    if length > 0 {
        stream
            .read_exact(&mut payload)
            .map_err(|error| format!("WebSocket payload read failed: {error}"))?;
    }
    if let Some(mask) = mask {
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
    }
    Ok(WsFrame { fin, opcode, payload })
}

fn write_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> Result<(), String> {
    if payload.len() > MAX_WS_MESSAGE_BYTES {
        return Err("WebSocket message is too large.".to_string());
    }
    let seed = format!("{}-{}-{}", now_ms(), std::process::id(), MASK_COUNTER.fetch_add(1, Ordering::SeqCst));
    let hash = sha1(seed.as_bytes());
    let mask = [hash[0], hash[1], hash[2], hash[3]];
    let mut frame = Vec::with_capacity(payload.len() + 14);
    frame.push(0x80 | (opcode & 0x0f));
    let length = payload.len();
    if length <= 125 {
        frame.push(0x80 | (length as u8));
    } else if length <= 65535 {
        frame.push(0x80 | 126);
        frame.extend_from_slice(&(length as u16).to_be_bytes());
    } else {
        frame.push(0x80 | 127);
        frame.extend_from_slice(&(length as u64).to_be_bytes());
    }
    frame.extend_from_slice(&mask);
    for (index, byte) in payload.iter().enumerate() {
        frame.push(byte ^ mask[index % 4]);
    }
    stream
        .write_all(&frame)
        .map_err(|error| format!("WebSocket write failed: {error}"))?;
    let _ = stream.flush();
    Ok(())
}

fn write_ws_text(stream: &mut TcpStream, value: &Value) -> Result<(), String> {
    let text = serde_json::to_string(value).map_err(|error| format!("Could not encode command: {error}"))?;
    write_ws_frame(stream, 0x1, text.as_bytes())
}

/* ------------------------------------------------------------------ */
/* Background threads                                                  */
/* ------------------------------------------------------------------ */

fn ensure_playback_map<'a>(inner: &'a mut Inner, active: bool) -> &'a mut Map<String, Value> {
    let needs_new = !inner
        .playback
        .as_ref()
        .map(|value| value.is_object())
        .unwrap_or(false);
    if needs_new {
        inner.playback = Some(json!({
            "type": "playback_state",
            "status": "idle",
            "item": null,
            "context": null,
            "position": {"position_ms": 0, "timestamp_ms": now_ms(), "speed": 0},
            "volume": 0,
            "is_active": active,
            "options": {"shuffle": false, "repeat": "off", "playback_speed": 1, "modes": {}},
            "available_actions": {}
        }));
    }
    inner
        .playback
        .as_mut()
        .and_then(Value::as_object_mut)
        .expect("playback snapshot is an object")
}

fn clean_position(value: &Value) -> Value {
    let position_ms = value
        .get("position_ms")
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite())
        .map(|number| number.max(0.0).round() as i64)
        .unwrap_or(0);
    let timestamp_ms = value
        .get("timestamp_ms")
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite())
        .map(|number| number.max(0.0).round() as i64)
        .unwrap_or_else(|| now_ms() as i64);
    let speed = value
        .get("speed")
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite())
        .map(|number| number.clamp(0.0, 4.0))
        .unwrap_or(0.0);
    json!({"position_ms": position_ms, "timestamp_ms": timestamp_ms, "speed": speed})
}

fn clean_error_message(raw: &str) -> String {
    raw.chars()
        .filter(|ch| !ch.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(300)
        .collect()
}

fn handle_event(inner: &Arc<Mutex<Inner>>, generation: u64, value: &Value) {
    let event_type = value.get("type").and_then(Value::as_str).unwrap_or("");
    let Ok(mut guard) = inner.lock() else {
        return;
    };
    if guard.generation != generation {
        return;
    }
    match event_type {
        "auth_state" => {
            let logged_in = value.get("logged_in").and_then(Value::as_bool).unwrap_or(false);
            let is_active = value.get("is_active").and_then(Value::as_bool).unwrap_or(false);
            let device_name: String = value
                .get("device_name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .filter(|ch| !ch.is_control())
                .take(40)
                .collect();
            guard.logged_in = logged_in;
            guard.is_active = is_active;
            guard.ws_connected = true;
            if !device_name.trim().is_empty() {
                guard.device_name = device_name.trim().to_string();
            }
            if matches!(guard.phase_hint.as_str(), "starting" | "waiting_pairing" | "unavailable") {
                guard.phase_hint.clear();
            }
            guard.last_error.clear();
            if !logged_in {
                guard.is_active = false;
                guard.playback = None;
                guard.queue = None;
            } else {
                if let Some(playback) = guard.playback.as_mut().and_then(Value::as_object_mut) {
                    playback.insert("is_active".to_string(), json!(is_active));
                }
                let messages = [
                    json!({"type": "command", "command": "get_state"}),
                    json!({"type": "command", "command": "get_queue", "limit": 10}),
                ];
                if let Some(writer) = guard.writer.as_mut() {
                    for message in &messages {
                        let _ = write_ws_text(writer, message);
                    }
                }
            }
        }
        "playback_state" => {
            guard.ws_connected = true;
            guard.logged_in = true;
            if let Some(active) = value.get("is_active").and_then(Value::as_bool) {
                guard.is_active = active;
            }
            if matches!(guard.phase_hint.as_str(), "starting" | "unavailable") {
                guard.phase_hint.clear();
            }
            guard.playback = Some(value.clone());
        }
        "track_changed" => {
            let active = guard.is_active;
            let item = value.get("item").cloned().unwrap_or(Value::Null);
            {
                let playback = ensure_playback_map(&mut guard, active);
                playback.insert("item".to_string(), item);
            }
            guard.ws_connected = true;
        }
        "playback_changed" => {
            let status = value
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("idle")
                .to_string();
            let active = guard.is_active;
            {
                let playback = ensure_playback_map(&mut guard, active);
                playback.insert("status".to_string(), Value::String(status));
            }
            guard.ws_connected = true;
        }
        "volume_changed" => {
            let active = guard.is_active;
            let volume = value
                .get("volume")
                .and_then(Value::as_f64)
                .filter(|number| number.is_finite())
                .map(|number| number.clamp(0.0, 100.0).round() as i64)
                .unwrap_or(0);
            {
                let playback = ensure_playback_map(&mut guard, active);
                playback.insert("volume".to_string(), json!(volume));
            }
            guard.ws_connected = true;
        }
        "device_changed" => {
            if let Some(is_active) = value.get("is_active").and_then(Value::as_bool) {
                guard.is_active = is_active;
                if let Some(playback) = guard.playback.as_mut().and_then(Value::as_object_mut) {
                    playback.insert("is_active".to_string(), json!(is_active));
                }
            }
            if let Some(name) = value.get("device_name").and_then(Value::as_str) {
                let clean: String = name.chars().filter(|ch| !ch.is_control()).take(40).collect();
                if !clean.trim().is_empty() {
                    guard.device_name = clean.trim().to_string();
                }
            }
        }
        "context_changed" => {
            let active = guard.is_active;
            let context = value.get("context").cloned().unwrap_or(Value::Null);
            {
                let playback = ensure_playback_map(&mut guard, active);
                playback.insert("context".to_string(), context);
            }
        }
        "options_changed" => {
            let active = guard.is_active;
            let options = value
                .get("options")
                .cloned()
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            {
                let playback = ensure_playback_map(&mut guard, active);
                playback.insert("options".to_string(), options);
            }
        }
        "position_sync" => {
            let active = guard.is_active;
            let position = clean_position(value.get("position").unwrap_or(&Value::Null));
            {
                let playback = ensure_playback_map(&mut guard, active);
                playback.insert("position".to_string(), position);
            }
        }
        "queue_changed" => {
            let mut queue = value.clone();
            if let Some(object) = queue.as_object_mut() {
                for key in ["previous", "upcoming"] {
                    match object.get_mut(key).and_then(Value::as_array_mut) {
                        Some(array) => array.truncate(10),
                        None => {
                            object.insert(key.to_string(), json!([]));
                        }
                    }
                }
            } else {
                queue = json!({"previous": [], "upcoming": []});
            }
            guard.queue = Some(queue);
        }
        "error" => {
            let message = value.get("message").and_then(Value::as_str).unwrap_or("");
            let clean = clean_error_message(message);
            if !clean.is_empty() {
                guard.last_error = clean;
            }
        }
        _ => {}
    }
}

fn spawn_ws_reader(
    inner: Arc<Mutex<Inner>>,
    generation: u64,
    mut reader: TcpStream,
    first_tx: mpsc::Sender<()>,
) {
    thread::spawn(move || {
        let mut fragments = Vec::new();
        let mut in_text = false;
        let mut announced = false;
        loop {
            let Ok(frame) = read_ws_frame(&mut reader) else {
                break;
            };
            match frame.opcode {
                0x1 | 0x0 => {
                    if frame.opcode == 0x1 {
                        fragments.clear();
                        in_text = true;
                    } else if !in_text {
                        continue;
                    }
                    if fragments.len() + frame.payload.len() > MAX_WS_MESSAGE_BYTES {
                        fragments.clear();
                        in_text = false;
                        continue;
                    }
                    fragments.extend_from_slice(&frame.payload);
                    if !frame.fin {
                        continue;
                    }
                    let payload = std::mem::take(&mut fragments);
                    in_text = false;
                    let Ok(text) = String::from_utf8(payload) else {
                        continue;
                    };
                    let Ok(value) = serde_json::from_str::<Value>(&text) else {
                        continue;
                    };
                    let is_auth = value.get("type").and_then(Value::as_str) == Some("auth_state");
                    handle_event(&inner, generation, &value);
                    if is_auth && !announced {
                        announced = true;
                        let _ = first_tx.send(());
                    }
                }
                0x8 => break,
                0x9 => {
                    if frame.payload.len() <= 125 {
                        if let Ok(mut guard) = inner.lock() {
                            if guard.generation == generation {
                                if let Some(writer) = guard.writer.as_mut() {
                                    let _ = write_ws_frame(writer, 0xA, &frame.payload);
                                }
                            }
                        }
                    }
                }
                0xA => {}
                _ => {}
            }
        }
        if let Ok(mut guard) = inner.lock() {
            if guard.generation == generation {
                guard.ws_connected = false;
                guard.writer = None;
                if guard.phase_hint.is_empty() && guard.child.is_some() {
                    guard.phase_hint = "unavailable".to_string();
                    guard.last_error = "The local Soloist WebSocket closed unexpectedly.".to_string();
                }
            }
        }
    });
}

fn spawn_process_monitor(inner: Arc<Mutex<Inner>>, generation: u64) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(350));
        let Ok(mut guard) = inner.lock() else {
            return;
        };
        if guard.generation != generation {
            return;
        }
        let Some(child) = guard.child.as_mut() else {
            return;
        };
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code();
                guard.child = None;
                guard.exit_code = code;
                guard.ws_connected = false;
                guard.writer = None;
                guard.logged_in = false;
                guard.is_active = false;
                guard.playback = None;
                guard.queue = None;
                if code == Some(10) {
                    guard.phase_hint = "expired_build".to_string();
                    guard.last_error =
                        "Spotify Soloist build expired (exit code 10). Download a newer official build."
                            .to_string();
                } else {
                    guard.phase_hint = "crashed".to_string();
                    guard.last_error = match code {
                        Some(code) => format!("Soloist stopped unexpectedly (exit code {code})."),
                        None => "Soloist stopped unexpectedly.".to_string(),
                    };
                }
                return;
            }
            Ok(None) => {}
            Err(_) => {}
        }
    });
}

/* ------------------------------------------------------------------ */
/* SHA-1 for the WebSocket handshake and unit tests                    */
/* ------------------------------------------------------------------ */

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in message.chunks_exact(64) {
        let mut w = [0u32; 80];
        for (index, word) in w.iter_mut().take(16).enumerate() {
            let start = index * 4;
            *word = u32::from_be_bytes([chunk[start], chunk[start + 1], chunk[start + 2], chunk[start + 3]]);
        }
        for index in 16..80 {
            let value = w[index - 3] ^ w[index - 8] ^ w[index - 14] ^ w[index - 16];
            w[index] = value.rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h[0], h[1], h[2], h[3], h[4]);
        for (index, word) in w.iter().enumerate() {
            let (func, constant) = match index {
                0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9eba1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32),
                _ => (b ^ c ^ d, 0xca62c1d6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(func)
                .wrapping_add(e)
                .wrapping_add(constant)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    let mut output = [0u8; 20];
    for (index, word) in h.iter().enumerate() {
        output[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn test_inner() -> Inner {
        let mut inner = Inner::initial();
        inner.generation = 1;
        inner
    }

    #[test]
    fn sha1_matches_known_vectors_and_ws_accept() {
        assert_eq!(hex(&sha1(b"abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            hex(&sha1(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        assert_eq!(
            ws_accept_for("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn loopback_endpoint_validation_rejects_lan_and_zero_port() {
        assert_eq!(
            parse_loopback_endpoint("127.0.0.1", 45678),
            Some(SocketAddr::from(([127, 0, 0, 1], 45678)))
        );
        assert!(parse_loopback_endpoint("::1", 45678).is_some());
        assert!(parse_loopback_endpoint("0.0.0.0", 45678).is_none());
        assert!(parse_loopback_endpoint("192.168.1.20", 45678).is_none());
        assert!(parse_loopback_endpoint("127.0.0.1", 0).is_none());
        assert!(parse_loopback_endpoint("not-an-address", 45678).is_none());
    }

    #[test]
    fn runtime_files_are_read_and_bad_ports_are_ignored() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let dir = std::env::temp_dir().join(format!("beast-spotify-ws-test-{}-{stamp}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::write(dir.join("ws.addr"), "127.0.0.1\n").expect("write addr");
        fs::write(dir.join("ws.port"), "54321\n").expect("write port");
        assert_eq!(read_ws_runtime(&dir), Some(("127.0.0.1".to_string(), 54321)));
        fs::write(dir.join("ws.port"), "0\n").expect("write port");
        assert_eq!(read_ws_runtime(&dir), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn device_names_keys_and_executables_are_validated() {
        assert_eq!(validate_device_name("  Kitchen speaker ").unwrap(), "Kitchen speaker");
        assert!(validate_device_name("").is_err());
        assert!(validate_device_name(&"x".repeat(41)).is_err());
        assert!(validate_device_name("bad\nname").is_err());

        assert_eq!(validate_key("  abcdefghijklmnop1234 ").unwrap(), "abcdefghijklmnop1234");
        assert!(validate_key("short").is_err());
        assert!(validate_key("has space in the key").is_err());
        assert!(validate_key("line\nbreak").is_err());

        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let dir = std::env::temp_dir().join(format!("beast-spotify-exe-test-{}-{stamp}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        let soloist = dir.join("soloist.exe");
        let other = dir.join("other.exe");
        fs::write(&soloist, b"test").expect("write soloist");
        fs::write(&other, b"test").expect("write other");
        assert_eq!(validate_executable(soloist.to_str().unwrap()).unwrap(), soloist);
        assert!(validate_executable(other.to_str().unwrap()).is_err());
        assert!(validate_executable(dir.join("missing.exe").to_str().unwrap()).is_err());
        assert!(validate_executable("").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase_derivation_covers_pairing_playback_and_errors() {
        let mut inner = test_inner();
        assert_eq!(compute_phase(&inner), "stopped");

        inner.child = None;
        inner.phase_hint = "expired_build".to_string();
        assert_eq!(compute_phase(&inner), "expired_build");

        // Use a live child handle only for the phase checks that need child.is_some().
        let mut command = Command::new("cmd");
        command.args(["/C", "ping", "-n", "3", "127.0.0.1"]);
        command.stdout(Stdio::null()).stderr(Stdio::null());
        let child = command.spawn().expect("spawn harmless test child");
        inner.phase_hint = "starting".to_string();
        inner.child = Some(child);
        assert_eq!(compute_phase(&inner), "starting");

        inner.ws_connected = true;
        inner.logged_in = false;
        assert_eq!(compute_phase(&inner), "waiting_pairing");

        inner.logged_in = true;
        inner.phase_hint.clear();
        inner.playback = Some(json!({"status": "playing"}));
        assert_eq!(compute_phase(&inner), "playing");
        inner.playback = Some(json!({"status": "paused"}));
        assert_eq!(compute_phase(&inner), "paused");
        inner.playback = Some(json!({"status": "idle"}));
        assert_eq!(compute_phase(&inner), "ready");

        inner.ws_connected = false;
        assert_eq!(compute_phase(&inner), "unavailable");
        if let Some(mut child) = inner.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    #[test]
    fn command_messages_are_allowlisted_and_ordered() {
        let play = build_command_messages("play", None).expect("play");
        assert_eq!(play[0]["command"], "play");
        assert!(build_command_messages("play", Some(&json!({"uri": "spotify:track:x"}))).is_err());
        assert!(build_command_messages("open_url", None).is_err());

        let repeat = build_command_messages("set_repeat", Some(&json!("context"))).expect("repeat");
        assert_eq!(repeat.len(), 2);
        assert_eq!(repeat[0]["command"], "set_repeat_track");
        assert_eq!(repeat[0]["enabled"], false);
        assert_eq!(repeat[1]["command"], "set_repeat_context");
        assert_eq!(repeat[1]["enabled"], true);
        let track = build_command_messages("set_repeat", Some(&json!("track"))).expect("repeat track");
        assert_eq!(track[0]["command"], "set_repeat_context");
        assert_eq!(track[1]["command"], "set_repeat_track");
        assert!(build_command_messages("set_repeat", Some(&json!("forever"))).is_err());

        let seek = build_command_messages("seek", Some(&json!({"positionMs": 1234.6}))).expect("seek");
        assert_eq!(seek[0]["position_ms"], 1235);
        assert!(build_command_messages("seek", Some(&json!({"positionMs": -1}))).is_err());
        assert!(build_command_messages("seek", Some(&json!({"positionMs": 99_999_999}))).is_err());

        let volume = build_command_messages("set_volume", Some(&json!({"volume": 42}))).expect("volume");
        assert_eq!(volume[0]["volume"], 42);
        assert!(build_command_messages("set_volume", Some(&json!({"volume": 101}))).is_err());
        let shuffle = build_command_messages("set_shuffle", Some(&json!(true))).expect("shuffle");
        assert_eq!(shuffle[0]["enabled"], true);
        assert!(build_command_messages("set_shuffle", Some(&json!("yes"))).is_err());
    }

    #[test]
    fn websocket_frames_roundtrip_and_client_frames_are_masked() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind loopback");
        let addr = listener.local_addr().expect("addr");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let server_text = [0x81u8, 2, b'o', b'k'];
            stream.write_all(&server_text).expect("write server frame");
            let mut head = [0u8; 2];
            stream.read_exact(&mut head).expect("read client head");
            assert_eq!(head[0], 0x81);
            assert!(head[1] & 0x80 != 0, "client frame must be masked");
            let length = (head[1] & 0x7f) as usize;
            let mut mask = [0u8; 4];
            stream.read_exact(&mut mask).expect("read mask");
            let mut payload = vec![0u8; length];
            stream.read_exact(&mut payload).expect("read payload");
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[index % 4];
            }
            assert_eq!(String::from_utf8(payload).unwrap(), "hello");
        });
        let mut client = TcpStream::connect(addr).expect("connect");
        let frame = read_ws_frame(&mut client).expect("read server frame");
        assert!(frame.fin);
        assert_eq!(frame.opcode, 0x1);
        assert_eq!(frame.payload, b"ok");
        write_ws_frame(&mut client, 0x1, b"hello").expect("write client frame");
        server.join().expect("server thread");
    }

    #[test]
    fn unknown_large_frames_are_rejected() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind loopback");
        let addr = listener.local_addr().expect("addr");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut big = vec![0u8; MAX_WS_MESSAGE_BYTES + 1];
            big[0] = 0x81;
            big[1] = 127;
            big[2..10].copy_from_slice(&(MAX_WS_MESSAGE_BYTES as u64 + 1).to_be_bytes());
            let _ = stream.write_all(&big[..10]);
        });
        let mut client = TcpStream::connect(addr).expect("connect");
        assert!(read_ws_frame(&mut client).is_err());
        server.join().expect("server thread");
    }
}
