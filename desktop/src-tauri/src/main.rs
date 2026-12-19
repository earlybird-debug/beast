#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod email;
mod extras;
mod games;
mod launcher;
#[cfg(windows)]
mod win_mixer;
mod spotify;
mod spotify_sdk;
mod startup;

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{image::Image, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_updater::UpdaterExt;

struct RunningServer {
    port: u16,
    child: Child,
}
struct ServerProcess(Mutex<Option<RunningServer>>);
struct IconHandles(Mutex<Vec<isize>>);
struct UpdaterProgressState(Mutex<UpdaterProgress>);

struct LifecycleState {
    stop: Arc<AtomicBool>,
}

struct ScanState {
    cancel: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
}

#[cfg(windows)]
struct ToastHandles(Mutex<Vec<windows::UI::Notifications::ToastNotification>>);

#[derive(Clone, Serialize, Default)]
struct UpdaterProgress {
    phase: String,
    downloaded: u64,
    total: Option<u64>,
    error: String,
}

#[derive(Serialize)]
struct UpdaterStatus {
    configured: bool,
    #[serde(rename = "currentVersion")]
    current_version: String,
    endpoint: String,
    reason: String,
}

#[derive(Serialize)]
struct UpdateInfo {
    configured: bool,
    available: bool,
    #[serde(rename = "currentVersion")]
    current_version: String,
    version: String,
    notes: String,
    date: String,
    reason: String,
}

#[derive(Serialize)]
struct InstallResult {
    installed: bool,
    version: String,
}

/// Match the native Windows 11 caption to the app shell: #000505 bar, #F2ECDF text.
/// Older Windows 10 builds ignore the colour attributes and keep the system dark bar.
#[cfg(windows)]
fn apply_dwm_title_bar(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    use std::mem::size_of;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *const c_void,
            value_size: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE_OLD: u32 = 19;
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    let Ok(handle) = window.hwnd() else {
        return;
    };
    let hwnd = handle.0;
    let set = |attribute: u32, value: u32| -> i32 {
        // SAFETY: hwnd comes from the live window and value points at a u32 for its full size.
        unsafe {
            DwmSetWindowAttribute(
                hwnd,
                attribute,
                (&value as *const u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            )
        }
    };

    if set(DWMWA_USE_IMMERSIVE_DARK_MODE, 1) != 0 {
        let _ = set(DWMWA_USE_IMMERSIVE_DARK_MODE_OLD, 1);
    }
    // COLORREF is 0x00BBGGRR: caption and border #000505, title text #F2ECDF.
    let _ = set(DWMWA_BORDER_COLOR, 0x0005_0500);
    let _ = set(DWMWA_CAPTION_COLOR, 0x0005_0500);
    let _ = set(DWMWA_TEXT_COLOR, 0x00DF_ECF2);
}

// Held for the lifetime of the process so a fixed loopback port acts as a
// single-instance lock and two windows never write the same library.
struct InstanceGuard {
    _listener: TcpListener,
}

const INSTANCE_PORT: u16 = 47823;
const INSTANCE_REQUEST: &str = "activate";
const INSTANCE_REPLY_PREFIX: &str = "hera-instance ";
const LEGACY_INSTANCE_REPLY_PREFIX: &str = "beast-instance ";

fn log_line(data_dir: &Path, message: &str) {
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir.join("desktop.log"))
    {
        let _ = writeln!(file, "{message}");
    }
}

fn runtime_roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        roots.push(resource_dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            roots.push(exe_dir.to_path_buf());
        }
    }
    roots
}

fn find_runtime(app: &tauri::AppHandle) -> Option<(PathBuf, PathBuf)> {
    for root in runtime_roots(app) {
        for base in [
            root.clone(),
            root.join("runtime"),
            root.join("resources"),
            root.join("resources").join("runtime"),
        ] {
            let node = base.join("node.exe");
            for server in [base.join("hera").join("server.js"), base.join("server.js")] {
                if node.is_file() && server.is_file() {
                    return Some((node, server));
                }
            }
        }
    }
    None
}

fn wait_for_server(port: u16, child: &mut Child) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return false;
        }
        if TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok() {
            return true;
        }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

fn start_server(
    app: &tauri::AppHandle,
    data_dir: &Path,
    preferred_port: Option<u16>,
) -> Result<(u16, Child), String> {
    let (node, server_js) = find_runtime(app).ok_or_else(|| {
        "Could not find the bundled runtime (node.exe and server.js). Run npm run prepare:runtime before building."
            .to_string()
    })?;
    let port = match preferred_port {
        Some(port) => port,
        None => {
            let listener = TcpListener::bind(("127.0.0.1", 0))
                .map_err(|error| format!("Could not reserve a local port: {error}"))?;
            let port = listener
                .local_addr()
                .map_err(|error| format!("Could not read the local port: {error}"))?
                .port();
            drop(listener);
            port
        }
    };

    let mut command = Command::new(&node);
    command
        .arg(&server_js)
        .current_dir(server_js.parent().unwrap_or_else(|| Path::new(".")))
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("HERA_DATA_DIR", data_dir)
        .env("HERA_VERSION", app.package_info().version.to_string())
        .env("HERA_PARENT_WATCH", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the local server with {}: {error}", node.display()))?;
    if wait_for_server(port, &mut child) {
        Ok((port, child))
    } else {
        let _ = child.kill();
        let _ = child.wait();
        Err("The local hera server did not become ready on 127.0.0.1.".to_string())
    }
}

/* ------------------------------------------------------------------ */
/* Tray, close behavior, reminder notifications, local scan commands   */
/* ------------------------------------------------------------------ */

fn close_to_tray_from_json(raw: &str) -> bool {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|value| {
            value
                .get("settings")
                .and_then(|settings| settings.get("closeToTray"))
                .and_then(|setting| setting.as_bool())
        })
        .unwrap_or(true)
}

fn close_to_tray_enabled(data_dir: &Path) -> bool {
    fs::read_to_string(data_dir.join("library.json"))
        .map(|raw| close_to_tray_from_json(&raw))
        .unwrap_or(true)
}

fn current_server_port(app: &tauri::AppHandle) -> Option<u16> {
    let state = app.state::<ServerProcess>();
    let guard = state.0.lock().ok()?;
    guard.as_ref().map(|server| server.port)
}

fn decode_chunked_body(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut position = 0usize;
    let mut output: Vec<u8> = Vec::new();
    loop {
        let line_end = bytes[position..]
            .windows(2)
            .position(|pair| pair == b"\r\n")
            .map(|offset| position + offset)
            .ok_or_else(|| "bad chunk header".to_string())?;
        let line = std::str::from_utf8(&bytes[position..line_end])
            .map_err(|_| "bad chunk header".to_string())?;
        let size_text = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16)
            .map_err(|_| "bad chunk size".to_string())?;
        position = line_end + 2;
        if size == 0 {
            break;
        }
        if position + size + 2 > bytes.len() {
            return Err("chunk is incomplete".to_string());
        }
        output.extend_from_slice(&bytes[position..position + size]);
        position += size;
        if &bytes[position..position + 2] != b"\r\n" {
            return Err("bad chunk ending".to_string());
        }
        position += 2;
    }
    String::from_utf8(output).map_err(|_| "chunked response was not UTF-8".to_string())
}

fn local_http(port: u16, method: &str, path: &str, body: Option<&str>) -> Result<String, String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(700))
        .map_err(|error| format!("connect failed: {error}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(4)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
    let payload = body.unwrap_or("");
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.as_bytes().len()
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("request failed: {error}"))?;
    let mut raw = String::new();
    stream
        .read_to_string(&mut raw)
        .map_err(|error| format!("response failed: {error}"))?;
    let (head, response_body) = raw.split_once("\r\n\r\n").unwrap_or((raw.as_str(), ""));
    let status_line = head.lines().next().unwrap_or("");
    let ok = status_line
        .split_whitespace()
        .nth(1)
        .map(|code| code.starts_with('2'))
        .unwrap_or(false);
    if !ok {
        return Err(format!("server returned {status_line}"));
    }
    let chunked = head
        .lines()
        .any(|line| line.to_ascii_lowercase().starts_with("transfer-encoding:") && line.to_ascii_lowercase().contains("chunked"));
    if chunked {
        decode_chunked_body(response_body)
    } else {
        Ok(response_body.to_string())
    }
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year - if month <= 2 { 1 } else { 0 };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = month + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Parse the ISO-8601 UTC timestamps written by server.js (for example 2026-12-16T10:00:00.000Z).
fn parse_iso_ms(value: &str) -> Option<i64> {
    let value = value.trim();
    let (main, offset_seconds) = if let Some(stripped) = value.strip_suffix('Z').or_else(|| value.strip_suffix('z')) {
        (stripped, 0i64)
    } else {
        let index = value.rfind(|ch| ch == '+' || ch == '-')?;
        if index < 19 {
            return None;
        }
        let tz = &value[index..];
        let sign = if tz.starts_with('-') { -1i64 } else { 1i64 };
        let digits: String = tz.chars().skip(1).filter(|ch| *ch != ':').collect();
        if digits.len() != 4 || !digits.chars().all(|ch| ch.is_ascii_digit()) {
            return None;
        }
        let hours = digits[0..2].parse::<i64>().ok()?;
        let minutes = digits[2..4].parse::<i64>().ok()?;
        (&value[..index], sign * (hours * 3600 + minutes * 60))
    };
    let bytes = main.as_bytes();
    if bytes.len() < 19 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let year = main[0..4].parse::<i64>().ok()?;
    let month = main[5..7].parse::<i64>().ok()?;
    let day = main[8..10].parse::<i64>().ok()?;
    let hour = main[11..13].parse::<i64>().ok()?;
    let minute = main[14..16].parse::<i64>().ok()?;
    let second = main[17..19].parse::<i64>().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let mut millis = 0i64;
    if main.len() > 19 {
        let fraction = main.get(19..)?;
        let fraction = fraction.strip_prefix('.')?;
        if fraction.is_empty() || fraction.len() > 9 || !fraction.chars().all(|ch| ch.is_ascii_digit()) {
            return None;
        }
        let mut padded = fraction.chars().take(3).collect::<String>();
        while padded.len() < 3 {
            padded.push('0');
        }
        millis = padded.parse::<i64>().ok()?;
    }
    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_seconds;
    Some(seconds * 1000 + millis)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn sanitize_js_id(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(80)
        .collect()
}

fn window_eval(app: &tauri::AppHandle, script: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(script);
    }
}

#[cfg(windows)]
fn bring_main_window_to_front(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{BringWindowToTop, SetForegroundWindow};

    if let Ok(handle) = window.hwnd() {
        let hwnd = HWND(handle.0);
        unsafe {
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

#[cfg(not(windows))]
fn bring_main_window_to_front(_window: &tauri::WebviewWindow) {}

fn show_main_window(app: &tauri::AppHandle, route: Option<&str>, focus_id: Option<&str>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    bring_main_window_to_front(&window);
    let mut script = String::new();
    if let Some(route) = route {
        let safe_route: String = route
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '/')
            .collect();
        script.push_str(&format!(
            "window.location.hash = '#/{}'; window.dispatchEvent(new CustomEvent('hera:reminders-changed'));",
            safe_route
        ));
    }
    if let Some(id) = focus_id {
        let id = sanitize_js_id(id);
        if !id.is_empty() {
            script.push_str(&format!(
                "setTimeout(() => window.dispatchEvent(new CustomEvent('hera:reminder-focus', {{ detail: '{}' }})), 320);",
                id
            ));
        }
    }
    if !script.is_empty() {
        let _ = window.eval(&script);
    }
}

fn activate_main_window(app: &tauri::AppHandle) {
    for _ in 0..100 {
        if app.get_webview_window("main").is_some() {
            let app_on_main = app.clone();
            let _ = app.run_on_main_thread(move || {
                show_main_window(&app_on_main, None, None);
            });
            return;
        }
        if app.state::<LifecycleState>().stop.load(Ordering::SeqCst) {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn start_instance_listener(app: tauri::AppHandle, listener: TcpListener) {
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
            let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));
            let Ok(reader_stream) = stream.try_clone() else {
                continue;
            };
            let mut reader = BufReader::new(reader_stream);
            let mut request = String::new();
            if reader.read_line(&mut request).is_err() {
                continue;
            }
            if request.trim() != INSTANCE_REQUEST {
                let _ = stream.write_all(b"hera-instance invalid\n");
                continue;
            }
            let reply = format!("{INSTANCE_REPLY_PREFIX}{}\n", std::process::id());
            if stream.write_all(reply.as_bytes()).is_err() {
                continue;
            }
            let _ = stream.flush();
            let mut ready = String::new();
            if reader.read_line(&mut ready).is_err() {
                continue;
            }
            if ready.trim() != "go" {
                continue;
            }
            activate_main_window(&app);
        }
    });
}

enum ExistingInstance {
    Hera,
    LegacyBeast(u32),
    None,
}

fn contact_existing_instance() -> ExistingInstance {
    let addr = SocketAddr::from(([127, 0, 0, 1], INSTANCE_PORT));
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match TcpStream::connect_timeout(&addr, Duration::from_millis(300)) {
            Ok(mut stream) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                if stream
                    .write_all(format!("{INSTANCE_REQUEST}\n").as_bytes())
                    .is_err()
                {
                    return ExistingInstance::None;
                }
                let _ = stream.flush();
                let Ok(reader_stream) = stream.try_clone() else {
                    return ExistingInstance::None;
                };
                let mut reader = BufReader::new(reader_stream);
                let mut reply = String::new();
                if reader.read_line(&mut reply).is_err() {
                    return ExistingInstance::None;
                }
                let reply = reply.trim();
                if let Some(pid_text) = reply.strip_prefix(INSTANCE_REPLY_PREFIX) {
                    let Ok(pid) = pid_text.parse::<u32>() else {
                        return ExistingInstance::None;
                    };
                    #[cfg(windows)]
                    unsafe {
                        use windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;
                        let _ = AllowSetForegroundWindow(pid);
                    }
                    #[cfg(not(windows))]
                    let _ = pid;
                    let _ = stream.write_all(b"go\n");
                    let _ = stream.flush();
                    return ExistingInstance::Hera;
                }
                if let Some(pid_text) = reply.strip_prefix(LEGACY_INSTANCE_REPLY_PREFIX) {
                    if let Ok(pid) = pid_text.parse::<u32>() {
                        return ExistingInstance::LegacyBeast(pid);
                    }
                }
                return ExistingInstance::None;
            }
            Err(_) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(100));
            }
            Err(_) => return ExistingInstance::None,
        }
    }
}

#[cfg(windows)]
fn stop_legacy_beast(pid: u32) -> bool {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };

    if pid == 0 {
        return false;
    }
    let Ok(handle) = (unsafe {
        OpenProcess(
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
    }) else {
        return false;
    };
    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    let image = unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        )
    };
    let mut stopped = false;
    if image.is_ok() && length > 0 {
        let path = String::from_utf16_lossy(&buffer[..length as usize]);
        if Path::new(&path)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("beast-desktop.exe"))
        {
            stopped = unsafe { TerminateProcess(handle, 0) }.is_ok();
        }
    }
    let _ = unsafe { CloseHandle(handle) };
    stopped
}

#[cfg(not(windows))]
fn stop_legacy_beast(_pid: u32) -> bool {
    false
}

fn notify_ui_changed(app: &tauri::AppHandle) {
    window_eval(
        app,
        "window.dispatchEvent(new CustomEvent('hera:reminders-changed'));",
    );
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn normalize_snooze_minutes(value: i64) -> u32 {
    if (1..=1440).contains(&value) {
        value as u32
    } else {
        10
    }
}

fn parse_snooze_minutes(value: &Value) -> u32 {
    value
        .get("snoozeMinutes")
        .and_then(Value::as_i64)
        .map(normalize_snooze_minutes)
        .unwrap_or(10)
}

fn snooze_action_label(minutes: u32) -> String {
    let minutes = normalize_snooze_minutes(minutes as i64);
    if minutes < 60 {
        return format!("Snooze {minutes} min");
    }
    let hours = minutes / 60;
    let rest = minutes % 60;
    if rest == 0 {
        format!("Snooze {hours} hr")
    } else {
        format!("Snooze {hours} hr {rest} min")
    }
}

fn reminder_toast_xml(id: &str, title: &str, kind: &str, snooze_minutes: u32) -> String {
    let safe_id = sanitize_js_id(id);
    let safe_title = escape_xml(title.chars().take(120).collect::<String>().as_str());
    let heading = if kind == "timer" { "Timer finished" } else { "Reminder" };
    let detail = if kind == "timer" {
        "Time is up."
    } else {
        "Your reminder is due."
    };
    let snooze_label = escape_xml(&snooze_action_label(snooze_minutes));
    format!(
        r#"<toast activationType="foreground" launch="open:{safe_id}"><visual><binding template="ToastGeneric"><text>hera · {heading}</text><text>{safe_title}</text><text>{detail}</text></binding></visual><actions><action content="{snooze_label}" arguments="snooze:{safe_id}" activationType="foreground"/><action content="Done" arguments="done:{safe_id}" activationType="foreground"/><action content="Open" arguments="open:{safe_id}" activationType="foreground"/></actions></toast>"#
    )
}

fn missed_summary_text(count: usize) -> String {
    if count == 1 {
        "1 reminder came due while Hera was closed.".to_string()
    } else {
        format!("{count} reminders came due while Hera was closed.")
    }
}

fn missed_summary_toast_xml(count: usize) -> String {
    let body = escape_xml(&missed_summary_text(count));
    format!(
        r#"<toast activationType="foreground" launch="open-missed"><visual><binding template="ToastGeneric"><text>hera · Missed reminders</text><text>{body}</text></binding></visual><actions><action content="Open Reminders" arguments="open-missed" activationType="foreground"/></actions></toast>"#
    )
}

fn handle_toast_activation(
    app: &tauri::AppHandle,
    reminder_id: &str,
    arguments: &str,
    snooze_minutes: u32,
) {
    let raw = arguments.trim();
    if raw == "open-missed" || (raw.is_empty() && reminder_id.trim().is_empty()) {
        show_main_window(app, Some("reminders"), None);
        notify_ui_changed(app);
        return;
    }
    let raw = if raw.is_empty() {
        format!("open:{reminder_id}")
    } else {
        raw.to_string()
    };
    let (action, argument_id) = raw.split_once(':').unwrap_or(("open", reminder_id));
    let id = sanitize_js_id(if argument_id.trim().is_empty() {
        reminder_id
    } else {
        argument_id.trim()
    });
    if id.is_empty() {
        return;
    }
    match action {
        "snooze" | "done" => {
            if let Some(port) = current_server_port(app) {
                let payload = if action == "snooze" {
                    let minutes = normalize_snooze_minutes(snooze_minutes as i64);
                    serde_json::json!({ "action": "snooze", "minutes": minutes }).to_string()
                } else {
                    r#"{"action":"done"}"#.to_string()
                };
                let _ = local_http(
                    port,
                    "POST",
                    &format!("/api/reminders/{id}/action"),
                    Some(&payload),
                );
                notify_ui_changed(app);
            }
        }
        "open" => {
            show_main_window(app, Some("reminders"), Some(&id));
            notify_ui_changed(app);
        }
        _ => {}
    }
}

#[cfg(windows)]
fn show_reminder_toast(
    app: &tauri::AppHandle,
    id: &str,
    title: &str,
    kind: &str,
    snooze_minutes: u32,
) -> Result<(), String> {
    use windows::core::{HSTRING, IInspectable, Interface};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{
        ToastActivatedEventArgs, ToastNotification, ToastNotificationManager,
    };

    let xml = XmlDocument::new().map_err(|error| format!("toast XML: {error}"))?;
    xml.LoadXml(&HSTRING::from(reminder_toast_xml(
        id,
        title,
        kind,
        snooze_minutes,
    )))
    .map_err(|error| format!("toast XML load: {error}"))?;
    let notification = ToastNotification::CreateToastNotification(&xml)
        .map_err(|error| format!("toast create: {error}"))?;
    let app_handle = app.clone();
    let reminder_id = id.to_string();
    let snooze_minutes = normalize_snooze_minutes(snooze_minutes as i64);
    notification
        .Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_sender, args| {
                let arguments = args
                    .as_ref()
                    .and_then(|value| value.cast::<ToastActivatedEventArgs>().ok())
                    .and_then(|event| event.Arguments().ok())
                    .map(|value| value.to_string_lossy())
                    .unwrap_or_default();
                handle_toast_activation(&app_handle, &reminder_id, &arguments, snooze_minutes);
                Ok(())
            },
        ))
        .map_err(|error| format!("toast listener: {error}"))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        "com.hera.desktop",
    ))
    .map_err(|error| format!("toast notifier: {error}"))?;
    notifier
        .Show(&notification)
        .map_err(|error| format!("toast show: {error}"))?;
    if let Ok(mut handles) = app.state::<ToastHandles>().0.lock() {
        if handles.len() >= 24 {
            handles.remove(0);
        }
        handles.push(notification);
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_reminder_toast(
    _app: &tauri::AppHandle,
    _id: &str,
    _title: &str,
    _kind: &str,
    _snooze_minutes: u32,
) -> Result<(), String> {
    Err("Windows notifications are only available on Windows.".to_string())
}

#[cfg(windows)]
fn show_missed_summary_toast(app: &tauri::AppHandle, count: usize) -> Result<(), String> {
    use windows::core::{HSTRING, IInspectable, Interface};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{
        ToastActivatedEventArgs, ToastNotification, ToastNotificationManager,
    };

    let xml = XmlDocument::new().map_err(|error| format!("toast XML: {error}"))?;
    xml.LoadXml(&HSTRING::from(missed_summary_toast_xml(count)))
        .map_err(|error| format!("toast XML load: {error}"))?;
    let notification = ToastNotification::CreateToastNotification(&xml)
        .map_err(|error| format!("toast create: {error}"))?;
    let app_handle = app.clone();
    notification
        .Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_sender, args| {
                let arguments = args
                    .as_ref()
                    .and_then(|value| value.cast::<ToastActivatedEventArgs>().ok())
                    .and_then(|event| event.Arguments().ok())
                    .map(|value| value.to_string_lossy())
                    .unwrap_or_default();
                handle_toast_activation(&app_handle, "", &arguments, 10);
                Ok(())
            },
        ))
        .map_err(|error| format!("toast listener: {error}"))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        "com.hera.desktop",
    ))
    .map_err(|error| format!("toast notifier: {error}"))?;
    notifier
        .Show(&notification)
        .map_err(|error| format!("toast show: {error}"))?;
    if let Ok(mut handles) = app.state::<ToastHandles>().0.lock() {
        if handles.len() >= 24 {
            handles.remove(0);
        }
        handles.push(notification);
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_missed_summary_toast(_app: &tauri::AppHandle, _count: usize) -> Result<(), String> {
    Err("Windows notifications are only available on Windows.".to_string())
}

fn start_reminder_scheduler(app: tauri::AppHandle) {
    let stop = app.state::<LifecycleState>().stop.clone();
    let log_dir = data_dir_for(&app).unwrap_or_default();
    thread::spawn(move || {
        let mut shown: HashSet<String> = HashSet::new();
        let mut pending_ack: HashSet<String> = HashSet::new();
        let mut missed_summary_shown = false;
        let mut missed_pending_ack: HashSet<String> = HashSet::new();
        let mut failed_logged: HashSet<String> = HashSet::new();
        loop {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            thread::sleep(Duration::from_millis(750));
            if stop.load(Ordering::SeqCst) {
                return;
            }
            let Some(port) = current_server_port(&app) else {
                continue;
            };
            let Ok(body) = local_http(port, "GET", "/api/reminders", None) else {
                continue;
            };
            let Ok(value) = serde_json::from_str::<Value>(&body) else {
                continue;
            };
            let Some(list) = value.get("reminders").and_then(Value::as_array) else {
                continue;
            };
            let snooze_minutes = parse_snooze_minutes(&value);
            let now = now_ms();

            // Reminders that came due while Hera was closed are grouped into one
            // summary toast instead of firing a burst of individual alerts.
            let mut missed_items: Vec<(String, String, String)> = Vec::new();
            let mut live_missed_keys: HashSet<String> = HashSet::new();
            for reminder in list {
                if reminder.get("status").and_then(Value::as_str) != Some("upcoming") {
                    continue;
                }
                let Some(id) = reminder.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let Some(due) = reminder.get("dueAt").and_then(Value::as_str) else {
                    continue;
                };
                let key = format!("{id}|{due}");
                if reminder.get("notifiedForDueAt").and_then(Value::as_str) == Some(due) {
                    missed_pending_ack.remove(&key);
                    continue;
                }
                let missed_while_closed = reminder
                    .get("missedAt")
                    .and_then(Value::as_str)
                    .map(|stamp| !stamp.trim().is_empty())
                    .unwrap_or(false);
                if missed_while_closed {
                    live_missed_keys.insert(key.clone());
                    missed_items.push((id.to_string(), due.to_string(), key));
                }
            }
            if !missed_items.is_empty() {
                if !missed_summary_shown {
                    match show_missed_summary_toast(&app, missed_items.len()) {
                        Ok(()) => {
                            missed_summary_shown = true;
                            notify_ui_changed(&app);
                        }
                        Err(error) => {
                            if failed_logged.insert("missed-summary".to_string()) {
                                log_line(
                                    &log_dir,
                                    &format!("Missed reminder summary notification failed: {error}"),
                                );
                            }
                        }
                    }
                }
                if missed_summary_shown {
                    for (_, _, key) in &missed_items {
                        missed_pending_ack.insert(key.clone());
                    }
                    let mut acked = false;
                    for (id, due, key) in &missed_items {
                        if !missed_pending_ack.contains(key) {
                            continue;
                        }
                        let payload = serde_json::json!({ "dueAt": due }).to_string();
                        match local_http(
                            port,
                            "POST",
                            &format!("/api/reminders/{id}/notified"),
                            Some(&payload),
                        ) {
                            Ok(_) => {
                                missed_pending_ack.remove(key);
                                acked = true;
                            }
                            Err(error) => {
                                if failed_logged.insert(format!("ack|{key}")) {
                                    log_line(
                                        &log_dir,
                                        &format!("Could not mark missed reminder notified: {error}"),
                                    );
                                }
                            }
                        }
                    }
                    if acked {
                        notify_ui_changed(&app);
                    }
                }
            }
            missed_pending_ack.retain(|key| live_missed_keys.contains(key));

            let mut live_keys: HashSet<String> = HashSet::new();
            for reminder in list {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                if reminder.get("status").and_then(Value::as_str) != Some("upcoming") {
                    continue;
                }
                let Some(id) = reminder.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let Some(due) = reminder.get("dueAt").and_then(Value::as_str) else {
                    continue;
                };
                let key = format!("{id}|{due}");
                if reminder.get("notifiedForDueAt").and_then(Value::as_str) == Some(due) {
                    pending_ack.remove(&key);
                    continue;
                }
                // Missed-while-closed reminders are handled by the grouped summary toast.
                if reminder
                    .get("missedAt")
                    .and_then(Value::as_str)
                    .map(|stamp| !stamp.trim().is_empty())
                    .unwrap_or(false)
                {
                    continue;
                }
                live_keys.insert(key.clone());
                let payload = serde_json::json!({ "dueAt": due }).to_string();
                // A toast already appeared in this session but the server did not save the
                // notified marker yet (for example during a server restart). Retry the marker
                // without showing a second toast; this also prevents repeats after an app restart.
                if shown.contains(&key) {
                    if pending_ack.contains(&key) {
                        match local_http(
                            port,
                            "POST",
                            &format!("/api/reminders/{id}/notified"),
                            Some(&payload),
                        ) {
                            Ok(_) => {
                                pending_ack.remove(&key);
                                notify_ui_changed(&app);
                            }
                            Err(error) => {
                                if failed_logged.insert(format!("ack|{key}")) {
                                    log_line(
                                        &log_dir,
                                        &format!("Could not mark reminder notified: {error}"),
                                    );
                                }
                            }
                        }
                    }
                    continue;
                }
                let Some(due_ms) = parse_iso_ms(due) else {
                    continue;
                };
                if due_ms > now {
                    continue;
                }
                let title = reminder
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Reminder");
                let kind = reminder
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("reminder");
                match show_reminder_toast(&app, id, title, kind, snooze_minutes) {
                    Ok(()) => {
                        if shown.len() > 1000 {
                            shown.clear();
                        }
                        shown.insert(key.clone());
                        match local_http(
                            port,
                            "POST",
                            &format!("/api/reminders/{id}/notified"),
                            Some(&payload),
                        ) {
                            Ok(_) => {
                                pending_ack.remove(&key);
                            }
                            Err(error) => {
                                pending_ack.insert(key.clone());
                                if failed_logged.insert(format!("ack|{key}")) {
                                    log_line(
                                        &log_dir,
                                        &format!("Could not mark reminder notified: {error}"),
                                    );
                                }
                            }
                        }
                        notify_ui_changed(&app);
                    }
                    Err(error) => {
                        if failed_logged.insert(key) {
                            log_line(&log_dir, &format!("Reminder notification failed: {error}"));
                        }
                    }
                }
            }
            pending_ack.retain(|key| live_keys.contains(key));
        }
    });
}

fn setup_tray(app: &tauri::App, data_dir: &Path) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "tray-open", "Open Hera", true, None::<&str>)?;
    let reminders_item = MenuItem::with_id(app, "tray-reminders", "Reminders", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &reminders_item, &separator, &quit_item])?;
    let icon_bytes = fs::read(data_dir.join("app-icon.png"))
        .unwrap_or_else(|_| include_bytes!("../icons/32x32.png").to_vec());
    let icon = Image::from_bytes(&icon_bytes)?;
    TrayIconBuilder::with_id("hera-tray")
        .icon(icon)
        .tooltip("hera")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main_window(app, None, None),
            "tray-reminders" => show_main_window(app, Some("reminders"), None),
            "tray-quit" => {
                app.state::<LifecycleState>().stop.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle(), None, None);
            }
        })
        .build(app)?;
    Ok(())
}

#[tauri::command]
async fn scan_installed_games(state: tauri::State<'_, ScanState>) -> Result<games::GameScanResult, String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("A game scan is already running.".to_string());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let cancel = state.cancel.clone();
    let running = state.running.clone();
    struct RunningGuard(Arc<AtomicBool>);
    impl Drop for RunningGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = RunningGuard(running);
        games::scan_installed_games(&cancel)
    })
    .await
    .map_err(|error| format!("The scan could not run: {error}"))?;
    Ok(result)
}

#[tauri::command]
fn cancel_game_scan(state: tauri::State<'_, ScanState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

/* ------------------------------------------------------------------ */
/* Windows icons, shortcuts, and launching                             */
/* ------------------------------------------------------------------ */

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn write_ico(png: &[u8], path: &Path) -> Result<(), String> {
    if png.len() < 24 || &png[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("The icon is not a PNG image.".to_string());
    }
    let width = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
    let height = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
    let w = if width >= 256 { 0u8 } else { width as u8 };
    let h = if height >= 256 { 0u8 } else { height as u8 };
    let mut ico = Vec::with_capacity(22 + png.len());
    ico.extend_from_slice(&0u16.to_le_bytes());
    ico.extend_from_slice(&1u16.to_le_bytes());
    ico.extend_from_slice(&1u16.to_le_bytes());
    ico.push(w);
    ico.push(h);
    ico.push(0);
    ico.push(0);
    ico.extend_from_slice(&1u16.to_le_bytes());
    ico.extend_from_slice(&32u16.to_le_bytes());
    ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes());
    ico.extend_from_slice(png);
    fs::write(path, ico).map_err(|error| format!("Could not save the shortcut icon: {error}"))
}

#[cfg(windows)]
fn apply_window_icon(
    window: &tauri::WebviewWindow,
    bytes: &[u8],
    handles: &IconHandles,
) -> Result<(), String> {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, DestroyIcon, GetSystemMetrics, SendMessageW, SetClassLongPtrW,
        SetWindowPos, GCLP_HICON, GCLP_HICONSM, HICON, ICON_BIG, ICON_SMALL, ICON_SMALL2,
        LR_DEFAULTCOLOR, SM_CXICON, SM_CXSMICON, SM_CYICON, SM_CYSMICON, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_SETICON,
    };

    let hwnd = window.hwnd().map_err(|error| format!("Could not find the window: {error}"))?;
    let (small_w, small_h, big_w, big_h) = unsafe {
        (
            GetSystemMetrics(SM_CXSMICON).max(16),
            GetSystemMetrics(SM_CYSMICON).max(16),
            GetSystemMetrics(SM_CXICON).max(32),
            GetSystemMetrics(SM_CYICON).max(32),
        )
    };

    let hicon_small = unsafe {
        CreateIconFromResourceEx(bytes, true, 0x0003_0000, small_w, small_h, LR_DEFAULTCOLOR)
    }
    .map_err(|error| format!("Could not build the small icon: {error}"))?;
    let hicon_big = unsafe {
        CreateIconFromResourceEx(bytes, true, 0x0003_0000, big_w, big_h, LR_DEFAULTCOLOR)
    }
    .map_err(|error| format!("Could not build the taskbar icon: {error}"))?;

    unsafe {
        SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_SMALL as usize)),
            Some(LPARAM(hicon_small.0 as isize)),
        );
        SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_SMALL2 as usize)),
            Some(LPARAM(hicon_small.0 as isize)),
        );
        SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_BIG as usize)),
            Some(LPARAM(hicon_big.0 as isize)),
        );
        SetClassLongPtrW(hwnd, GCLP_HICON, hicon_big.0 as isize);
        SetClassLongPtrW(hwnd, GCLP_HICONSM, hicon_small.0 as isize);
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_NOACTIVATE,
        );
    }

    if let Ok(mut stored) = handles.0.lock() {
        for old in stored.drain(..) {
            unsafe {
                let _ = DestroyIcon(HICON(old as *mut core::ffi::c_void));
            }
        }
        stored.push(hicon_small.0 as isize);
        stored.push(hicon_big.0 as isize);
    }
    Ok(())
}

#[cfg(windows)]
fn collect_shortcuts(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() && depth > 0 {
            collect_shortcuts(&path, depth - 1, out);
        } else if path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false)
        {
            out.push(path);
        }
    }
}

#[cfg(windows)]
fn update_shortcut_icon(shortcut: &Path, icon_location: &str) -> bool {
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, STGM,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let Ok(link) = CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER)
        else {
            return false;
        };
        let Ok(persist) = link.cast::<IPersistFile>() else {
            return false;
        };
        let shortcut_wide = wide(&shortcut.to_string_lossy());
        if persist.Load(PCWSTR(shortcut_wide.as_ptr()), STGM(0)).is_err() {
            return false;
        }
        let mut target_buf = [0u16; 1024];
        if link
            .GetPath(&mut target_buf, std::ptr::null_mut(), 0)
            .is_err()
        {
            return false;
        }
        let end = target_buf.iter().position(|&ch| ch == 0).unwrap_or(target_buf.len());
        let target = String::from_utf16_lossy(&target_buf[..end]);
        if !target.to_ascii_lowercase().ends_with("hera-desktop.exe") {
            return false;
        }
        let icon_wide = wide(icon_location);
        if link
            .SetIconLocation(PCWSTR(icon_wide.as_ptr()), 0)
            .is_err()
        {
            return false;
        }
        persist
            .Save(PCWSTR(shortcut_wide.as_ptr()), true)
            .is_ok()
    }
}

#[cfg(windows)]
fn update_hera_shortcuts(icon_location: Option<&Path>) {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    let fallback = std::env::current_exe()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default();
    let location = icon_location
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or(fallback);
    if location.is_empty() {
        return;
    }

    let mut dirs = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        dirs.push(PathBuf::from(&appdata).join("Microsoft/Windows/Start Menu/Programs"));
        dirs.push(
            PathBuf::from(&appdata)
                .join("Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar"),
        );
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        dirs.push(PathBuf::from(profile).join("Desktop"));
    }
    let mut shortcuts = Vec::new();
    for dir in dirs {
        collect_shortcuts(&dir, 2, &mut shortcuts);
    }
    let mut changed = false;
    for shortcut in shortcuts {
        if update_shortcut_icon(&shortcut, &location) {
            changed = true;
        }
    }
    if changed {
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }
}

#[cfg(windows)]
fn persist_icon_and_shortcuts(
    app: &tauri::AppHandle,
    bytes: &[u8],
    custom: bool,
) -> Result<(), String> {
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("data");
    fs::create_dir_all(&data_dir).map_err(|error| error.to_string())?;
    let ico_path = data_dir.join("app-icon.ico");
    if custom {
        write_ico(bytes, &ico_path)?;
        update_hera_shortcuts(Some(&ico_path));
    } else {
        let _ = fs::remove_file(&ico_path);
        update_hera_shortcuts(None);
    }
    Ok(())
}

#[tauri::command]
fn set_app_icon(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    bytes: Vec<u8>,
    handles: tauri::State<'_, IconHandles>,
) -> Result<(), String> {
    let icon = Image::from_bytes(&bytes).map_err(|error| format!("Could not read the icon: {error}"))?;
    window
        .set_icon(icon)
        .map_err(|error| format!("Could not set the window icon: {error}"))?;
    #[cfg(windows)]
    {
        apply_window_icon(&window, &bytes, &handles)?;
        persist_icon_and_shortcuts(&app, &bytes, true)?;
    }
    #[cfg(not(windows))]
    let _ = (&app, &handles);
    Ok(())
}

#[tauri::command]
fn reset_app_icon(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    handles: tauri::State<'_, IconHandles>,
) -> Result<(), String> {
    let bytes = include_bytes!("../icons/128x128.png");
    let icon = Image::from_bytes(bytes)
        .map_err(|error| format!("Could not read the default icon: {error}"))?;
    window
        .set_icon(icon)
        .map_err(|error| format!("Could not reset the window icon: {error}"))?;
    #[cfg(windows)]
    {
        apply_window_icon(&window, bytes, &handles)?;
        persist_icon_and_shortcuts(&app, bytes, false)?;
    }
    #[cfg(not(windows))]
    let _ = (&app, &handles);
    Ok(())
}

#[tauri::command]
fn pick_launcher_target() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Choose a game or app")
        .add_filter(
            "Programs and shortcuts",
            &["exe", "lnk", "bat", "cmd", "url", "appref-ms"],
        )
        .pick_file();
    Ok(picked.map(|path| path.to_string_lossy().to_string()))
}

#[tauri::command(rename_all = "camelCase")]
fn launch_target(
    target: String,
    args: Option<String>,
    working_dir: Option<String>,
) -> Result<(), String> {
    launcher::launch_target(target, args, working_dir)
}

/* ------------------------------------------------------------------ */
/* Updater                                                             */
/* ------------------------------------------------------------------ */

fn updater_config(app: &tauri::AppHandle) -> (String, String) {
    let Some(value) = app.config().plugins.0.get("updater") else {
        return (String::new(), String::new());
    };
    let pubkey = value
        .get("pubkey")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let endpoint = value
        .get("endpoints")
        .and_then(|item| item.as_array())
        .and_then(|items| items.first())
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    (pubkey, endpoint)
}

fn updater_status_value(app: &tauri::AppHandle) -> UpdaterStatus {
    let (pubkey, endpoint) = updater_config(app);
    let current_version = app.package_info().version.to_string();
    let mut reason = String::new();
    if pubkey.is_empty() || pubkey.contains("REPLACE") {
        reason = "The update signing public key is not configured.".to_string();
    } else if endpoint.is_empty() || endpoint.contains("REPLACE") {
        reason = "The update release endpoint is not configured.".to_string();
    }
    UpdaterStatus {
        configured: reason.is_empty(),
        current_version,
        endpoint,
        reason,
    }
}

#[tauri::command]
fn updater_status(app: tauri::AppHandle) -> UpdaterStatus {
    updater_status_value(&app)
}

#[tauri::command]
async fn updater_check(app: tauri::AppHandle) -> Result<UpdateInfo, String> {
    let status = updater_status_value(&app);
    if !status.configured {
        return Ok(UpdateInfo {
            configured: false,
            available: false,
            current_version: status.current_version,
            version: String::new(),
            notes: String::new(),
            date: String::new(),
            reason: status.reason,
        });
    }
    let updater = app
        .updater()
        .map_err(|error| format!("The updater could not start: {error}"))?;
    match updater.check().await {
        Ok(Some(update)) => Ok(UpdateInfo {
            configured: true,
            available: true,
            current_version: update.current_version.clone(),
            version: update.version.clone(),
            notes: update.body.clone().unwrap_or_default(),
            date: update.date.map(|date| date.to_string()).unwrap_or_default(),
            reason: String::new(),
        }),
        Ok(None) => Ok(UpdateInfo {
            configured: true,
            available: false,
            current_version: status.current_version,
            version: String::new(),
            notes: String::new(),
            date: String::new(),
            reason: String::new(),
        }),
        Err(error) => Err(format!(
            "Could not check for updates. The release feed may not be published yet. ({error})"
        )),
    }
}

fn data_dir_for(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|path| path.join("data"))
}

fn stop_server(server: &ServerProcess) -> Result<Option<u16>, String> {
    let running = server
        .0
        .lock()
        .map_err(|_| "Could not lock the bundled server state.".to_string())?
        .take();
    let Some(RunningServer { port, mut child }) = running else {
        return Ok(None);
    };

    // Closing stdin asks the server to exit through its parent watch. Wait for
    // that first, then terminate and reap it so Windows releases file locks.
    drop(child.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return Ok(Some(port)),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => break,
        }
    }
    let _ = child.kill();
    child
        .wait()
        .map(|_| Some(port))
        .map_err(|error| format!("Could not stop the bundled server before installing the update: {error}"))
}

fn set_running_server(server: &ServerProcess, port: u16, child: Child) -> Result<(), String> {
    let mut state = server
        .0
        .lock()
        .map_err(|_| "Could not lock the bundled server state.".to_string())?;
    *state = Some(RunningServer { port, child });
    Ok(())
}

fn stop_server_before_install<I, R>(
    server: &ServerProcess,
    install: I,
    restart: R,
) -> Result<(), String>
where
    I: FnOnce() -> Result<(), String>,
    R: FnOnce(u16) -> Result<Child, String>,
{
    let stopped_port = stop_server(server)?;
    match install() {
        Ok(()) => Ok(()),
        Err(install_error) => {
            let Some(port) = stopped_port else {
                return Err(install_error);
            };
            match restart(port) {
                Ok(child) => {
                    set_running_server(server, port, child)?;
                    Err(install_error)
                }
                Err(restart_error) => Err(format!(
                    "{install_error} The local server could not be restarted: {restart_error}"
                )),
            }
        }
    }
}

#[tauri::command]
async fn updater_install(
    app: tauri::AppHandle,
    progress: tauri::State<'_, UpdaterProgressState>,
) -> Result<InstallResult, String> {
    let status = updater_status_value(&app);
    if !status.configured {
        return Err(status.reason);
    }
    let updater = app
        .updater()
        .map_err(|error| format!("The updater could not start: {error}"))?;
    let update = updater
        .check()
        .await
        .map_err(|error| format!("Could not check for updates: {error}"))?
        .ok_or_else(|| "No newer stable release is available.".to_string())?;
    let version = update.version.clone();
    if let Some(data_dir) = data_dir_for(&app) {
        let _ = fs::write(
            data_dir.join("update-pending.json"),
            format!("{{\"version\":\"{}\"}}", version.replace('"', "")),
        );
    }
    if let Ok(mut state) = progress.0.lock() {
        *state = UpdaterProgress {
            phase: "downloading".to_string(),
            downloaded: 0,
            total: None,
            error: String::new(),
        };
    }
    let progress_state = progress.inner();
    let downloaded = update
        .download(
            |chunk, total| {
                if let Ok(mut state) = progress_state.0.lock() {
                    state.phase = "downloading".to_string();
                    state.downloaded = state.downloaded.saturating_add(chunk as u64);
                    state.total = total;
                }
            },
            || {
                if let Ok(mut state) = progress_state.0.lock() {
                    state.phase = "installing".to_string();
                }
            },
        )
        .await;
    // On Windows the plugin launches the installer and calls process::exit(0),
    // which skips RunEvent::Exit. Stop the local Spotify player and the bundled
    // server first so soloist.exe and node.exe cannot keep files locked while
    // NSIS replaces them.
    spotify::stop_spotify(app.state::<spotify::SpotifyState>().inner());
    let restart_data_dir = data_dir_for(&app);
    let restart_app = app.clone();
    let result = match downloaded {
        Ok(bytes) => stop_server_before_install(
            app.state::<ServerProcess>().inner(),
            || update.install(bytes).map_err(|error| error.to_string()),
            |port| {
                let dir = restart_data_dir
                    .as_deref()
                    .ok_or_else(|| "The app data folder could not be found.".to_string())?;
                let (_, child) = start_server(&restart_app, dir, Some(port))?;
                log_line(
                    dir,
                    &format!(
                        "Restarted hera server on 127.0.0.1:{port} after the update installer failed to start."
                    ),
                );
                Ok(child)
            },
        ),
        Err(error) => Err(error.to_string()),
    };
    match result {
        Ok(()) => {
            if let Ok(mut state) = progress.0.lock() {
                state.phase = "done".to_string();
            }
            Ok(InstallResult {
                installed: true,
                version,
            })
        }
        Err(error) => {
            if let Some(data_dir) = data_dir_for(&app) {
                let _ = fs::remove_file(data_dir.join("update-pending.json"));
            }
            if let Ok(mut state) = progress.0.lock() {
                state.phase = "error".to_string();
                state.error = error.clone();
            }
            Err(format!("The update could not be installed: {error}"))
        }
    }
}

#[tauri::command]
fn updater_progress(progress: tauri::State<'_, UpdaterProgressState>) -> UpdaterProgress {
    progress
        .0
        .lock()
        .map(|state| state.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn updater_take_completion(app: tauri::AppHandle) -> Option<String> {
    let data_dir = data_dir_for(&app)?;
    let path = data_dir.join("update-complete.json");
    let raw = fs::read_to_string(&path).ok()?;
    let _ = fs::remove_file(&path);
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    value
        .get("version")
        .and_then(|item| item.as_str())
        .map(|item| item.to_string())
}

#[tauri::command]
fn updater_restart(app: tauri::AppHandle) {
    app.restart();
}

fn record_update_completion(data_dir: &Path, current_version: &str) {
    let pending = data_dir.join("update-pending.json");
    let Ok(raw) = fs::read_to_string(&pending) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        let _ = fs::remove_file(&pending);
        return;
    };
    let version = value
        .get("version")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .to_string();
    let _ = fs::remove_file(&pending);
    if !version.is_empty() && version == current_version {
        let _ = fs::write(
            data_dir.join("update-complete.json"),
            format!("{{\"version\":\"{}\"}}", version.replace('"', "")),
        );
    }
}

fn library_global_shortcuts(data_dir: &Path) -> (String, String) {
    let palette_default = "Ctrl+Alt+Space".to_string();
    let quick_default = "Ctrl+Alt+C".to_string();
    let raw = fs::read_to_string(data_dir.join("library.json")).unwrap_or_default();
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return (palette_default, quick_default);
    };
    let map = &value["settings"]["globalShortcuts"];
    let pick = |key: &str, default: &str| {
        map.get(key)
            .and_then(|item| item.as_str())
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| default.to_string())
    };
    (
        pick("commandPalette", &palette_default),
        pick("quickCapture", &quick_default),
    )
}

fn profile_shortcut_path(data_dir: &Path) -> PathBuf {
    data_dir.join("audio-profile-shortcut.json")
}

fn read_saved_profile_shortcut(data_dir: &Path) -> (String, String) {
    let raw = fs::read_to_string(profile_shortcut_path(data_dir)).unwrap_or_default();
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return (String::new(), String::new());
    };
    let shortcut = value
        .get("shortcut")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let profile_id = value
        .get("profileId")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    (shortcut, profile_id)
}

fn register_profile_shortcut(
    app: &tauri::AppHandle,
    shortcut_text: &str,
    profile_id: &str,
) -> Result<(), String> {
    let shortcut = shortcut_text
        .parse::<Shortcut>()
        .map_err(|error| format!("The audio profile shortcut is not valid: {error}"))?;
    let manager = app.global_shortcut();
    let profile_for_callback = profile_id.to_string();
    manager
        .on_shortcut(shortcut, move |app, _shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let Some(data_dir) = data_dir_for(app) else {
                return;
            };
            let profile = profile_for_callback.clone();
            match extras::apply_audio_profile_snapshot(&data_dir, &profile) {
                Ok(result) => {
                    let applied = result.get("applied").and_then(|value| value.as_u64()).unwrap_or(0);
                    let skipped = result.get("skipped").and_then(|value| value.as_u64()).unwrap_or(0);
                    let ok = result.get("ok").and_then(|value| value.as_bool()).unwrap_or(false);
                    let name = result
                        .get("profileName")
                        .and_then(|value| value.as_str())
                        .unwrap_or("audio profile")
                        .to_string();
                    log_line(
                        &data_dir,
                        &format!(
                            "Audio profile shortcut applied “{name}”: {applied} endpoints changed, {skipped} skipped."
                        ),
                    );
                    let detail = serde_json::json!({
                        "profileId": profile,
                        "profileName": name,
                        "applied": applied,
                        "skipped": skipped,
                        "ok": ok,
                        "failures": result.get("failures").cloned().unwrap_or_else(|| serde_json::json!([])),
                    });
                    window_eval(
                        app,
                        &format!(
                            "window.dispatchEvent(new CustomEvent('hera:audio-profile-applied', {{ detail: {} }}));",
                            detail
                        ),
                    );
                }
                Err(error) => {
                    log_line(&data_dir, &format!("Audio profile shortcut failed: {error}"));
                    let detail = serde_json::json!({
                        "profileId": profile,
                        "ok": false,
                        "error": error,
                    });
                    window_eval(
                        app,
                        &format!(
                            "window.dispatchEvent(new CustomEvent('hera:audio-profile-applied', {{ detail: {} }}));",
                            detail
                        ),
                    );
                }
            }
        })
        .map_err(|error| {
            format!(
                "The audio profile shortcut could not be registered. Another app may already use it. ({error})"
            )
        })
}

fn apply_global_shortcuts(app: &tauri::AppHandle, palette: &str, quick: &str) -> Value {
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let mut errors: Vec<String> = Vec::new();

    match palette.parse::<Shortcut>() {
        Ok(shortcut) => {
            if let Err(error) = manager.on_shortcut(shortcut, |app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    show_main_window(app, None, None);
                    window_eval(
                        app,
                        "setTimeout(() => window.dispatchEvent(new CustomEvent('hera:open-palette')), 50);",
                    );
                }
            }) {
                errors.push(format!(
                    "The command palette shortcut could not be registered. Another app may already use it. ({error})"
                ));
            }
        }
        Err(error) => errors.push(format!("The command palette shortcut is not valid: {error}")),
    }

    match quick.parse::<Shortcut>() {
        Ok(shortcut) => {
            if let Err(error) = manager.on_shortcut(shortcut, |app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    show_main_window(app, None, None);
                    window_eval(
                        app,
                        "setTimeout(() => window.dispatchEvent(new CustomEvent('hera:quick-capture')), 60);",
                    );
                }
            }) {
                errors.push(format!(
                    "The quick capture shortcut could not be registered. Another app may already use it. ({error})"
                ));
            }
        }
        Err(error) => errors.push(format!("The quick capture shortcut is not valid: {error}")),
    }

    if let Some(data_dir) = data_dir_for(app) {
        let (profile_shortcut, profile_id) = read_saved_profile_shortcut(&data_dir);
        if !profile_shortcut.is_empty() && !profile_id.is_empty() {
            if profile_shortcut.eq_ignore_ascii_case(palette) || profile_shortcut.eq_ignore_ascii_case(quick) {
                errors.push(
                    "The saved audio profile shortcut conflicts with another global shortcut. Choose a new one in Devices."
                        .to_string(),
                );
            } else if let Err(error) = register_profile_shortcut(app, &profile_shortcut, &profile_id) {
                errors.push(error);
            }
        }
    }

    serde_json::json!({ "ok": errors.is_empty(), "errors": errors })
}

#[tauri::command]
fn set_global_shortcuts(app: tauri::AppHandle, shortcuts: Value) -> Result<Value, String> {
    let palette = shortcuts
        .get("commandPalette")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    let quick = shortcuts
        .get("quickCapture")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    if palette.is_empty() || quick.is_empty() {
        return Err("Set both global shortcuts before applying them.".to_string());
    }
    if palette.eq_ignore_ascii_case(quick) {
        return Err("Choose different shortcuts for the command palette and quick capture.".to_string());
    }
    if let Some(data_dir) = data_dir_for(&app) {
        let (profile_shortcut, _) = read_saved_profile_shortcut(&data_dir);
        if !profile_shortcut.is_empty()
            && (profile_shortcut.eq_ignore_ascii_case(palette) || profile_shortcut.eq_ignore_ascii_case(quick))
        {
            return Err(
                "Choose a different shortcut for the audio profile or clear its shortcut in Devices first."
                    .to_string(),
            );
        }
    }
    Ok(apply_global_shortcuts(&app, palette, quick))
}

#[tauri::command]
fn audio_profile_shortcut_status(app: tauri::AppHandle) -> Value {
    let data_dir = data_dir_for(&app).unwrap_or_default();
    let (shortcut, profile_id) = read_saved_profile_shortcut(&data_dir);
    let profile_name = if profile_id.is_empty() {
        None
    } else {
        extras::audio_profile_name(&data_dir, &profile_id)
    };
    serde_json::json!({
        "ok": true,
        "shortcut": shortcut,
        "profileId": profile_id,
        "profileName": profile_name.clone().unwrap_or_default(),
        "available": !shortcut.is_empty() && profile_name.is_some(),
    })
}

#[tauri::command]
fn set_audio_profile_shortcut(
    app: tauri::AppHandle,
    shortcut: String,
    profile_id: String,
) -> Result<Value, String> {
    let data_dir = data_dir_for(&app).ok_or_else(|| "Could not find hera's data folder.".to_string())?;
    let shortcut = shortcut.trim().to_string();
    let profile_id = profile_id.trim().to_string();
    let clearing = shortcut.is_empty();
    if !clearing {
        if profile_id.is_empty() {
            return Err("Choose a saved audio profile first.".to_string());
        }
        if extras::audio_profile_name(&data_dir, &profile_id).is_none() {
            return Err("That audio profile no longer exists.".to_string());
        }
        shortcut
            .parse::<Shortcut>()
            .map_err(|error| format!("The audio profile shortcut is not valid: {error}"))?;
        let (palette, quick) = library_global_shortcuts(&data_dir);
        if shortcut.eq_ignore_ascii_case(&palette) || shortcut.eq_ignore_ascii_case(&quick) {
            return Err(
                "Choose a shortcut that is not used by the command palette or quick capture."
                    .to_string(),
            );
        }
    }
    let path = profile_shortcut_path(&data_dir);
    let previous = fs::read_to_string(&path).ok();
    if clearing {
        let _ = fs::remove_file(&path);
    } else {
        let payload = serde_json::json!({ "shortcut": shortcut, "profileId": profile_id });
        let body = serde_json::to_string_pretty(&payload)
            .map_err(|error| format!("Could not save the audio profile shortcut: {error}"))?;
        fs::write(&path, format!("{body}\n"))
            .map_err(|error| format!("Could not save the audio profile shortcut: {error}"))?;
    }
    let (palette, quick) = library_global_shortcuts(&data_dir);
    let result = apply_global_shortcuts(&app, &palette, &quick);
    let errors = result
        .get("errors")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    let profile_error = errors
        .iter()
        .filter_map(|value| value.as_str())
        .find(|message| message.to_ascii_lowercase().contains("audio profile"))
        .map(str::to_string);
    if let Some(error) = profile_error {
        match previous {
            Some(body) => {
                let _ = fs::write(&path, body);
            }
            None => {
                let _ = fs::remove_file(&path);
            }
        }
        let _ = apply_global_shortcuts(&app, &palette, &quick);
        return Err(error);
    }
    Ok(audio_profile_shortcut_status(app))
}

fn is_app_navigation(target: &tauri::Url, port: u16) -> bool {
    target.scheme() == "http"
        && target.host_str() == Some("127.0.0.1")
        && target.port() == Some(port)
}

fn copy_dir_recursive(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::create_dir_all(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let destination = target.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &destination)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), &destination)?;
        }
    }
    Ok(())
}

fn legacy_copy_target_ready(data_dir: &Path) -> Result<bool, String> {
    if !data_dir.exists() {
        return Ok(true);
    }
    if !data_dir.is_dir() {
        return Err(format!(
            "Could not use the Hera data path {} because it is not a folder.",
            data_dir.display()
        ));
    }
    let mut entries = fs::read_dir(data_dir)
        .map_err(|error| format!("Could not read the Hera data folder: {error}"))?;
    Ok(entries.next().is_none())
}

/// Copy local data from the old app id on the first Hera launch.
fn migrate_legacy_data_dir(data_dir: &Path) -> Result<bool, String> {
    #[cfg(windows)]
    {
        if !legacy_copy_target_ready(data_dir)? {
            return Ok(false);
        }
        let Some(local) = std::env::var_os("LOCALAPPDATA") else {
            return Ok(false);
        };
        let legacy_dir = PathBuf::from(local).join("com.beast.desktop").join("data");
        if !legacy_dir.is_dir() {
            return Ok(false);
        }
        if let Err(error) = copy_dir_recursive(&legacy_dir, data_dir) {
            let _ = fs::remove_dir_all(data_dir);
            let message = format!(
                "Could not copy local data from {}: {error}",
                legacy_dir.display()
            );
            eprintln!("{message}");
            return Err(message);
        }
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = data_dir;
        Ok(false)
    }
}

fn migrate_legacy_library_settings(library_file: &Path) {
    let Ok(raw) = fs::read_to_string(library_file) else {
        return;
    };
    let Ok(mut value) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let Some(spotify) = value
        .get_mut("settings")
        .and_then(|settings| settings.get_mut("spotify"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    let mut changed = false;
    for key in ["deviceName", "sdkDeviceName"] {
        if spotify
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|name| name.eq_ignore_ascii_case("beast"))
        {
            spotify.insert(key.to_string(), Value::String("hera".to_string()));
            changed = true;
        }
    }
    if changed {
        if let Ok(text) = serde_json::to_string_pretty(&value) {
            let temp = library_file.with_file_name("library.json.migrate.tmp");
            let saved = fs::write(&temp, format!("{text}\n")).is_ok()
                && fs::rename(&temp, library_file).is_ok();
            if !saved {
                let _ = fs::remove_file(&temp);
            }
        }
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config_dir = app
        .path()
        .app_local_data_dir()
        .or_else(|_| app.path().app_data_dir())?;
    let data_dir = config_dir.join("data");
    let mut stopped_legacy_instance = false;
    let instance_guard = match TcpListener::bind(("127.0.0.1", INSTANCE_PORT)) {
        Ok(listener) => listener,
        Err(_) => match contact_existing_instance() {
            ExistingInstance::Hera => {
                log_line(&data_dir, "Asked the running hera window to open.");
                std::process::exit(0);
            }
            ExistingInstance::LegacyBeast(pid) => {
                let _ = stop_legacy_beast(pid);
                let deadline = Instant::now() + Duration::from_secs(5);
                loop {
                    match TcpListener::bind(("127.0.0.1", INSTANCE_PORT)) {
                        Ok(listener) => {
                            stopped_legacy_instance = true;
                            break listener;
                        }
                        Err(error) => {
                            match contact_existing_instance() {
                                ExistingInstance::Hera => {
                                    log_line(&data_dir, "Asked the running hera window to open.");
                                    std::process::exit(0);
                                }
                                ExistingInstance::LegacyBeast(other_pid)
                                    if other_pid != pid =>
                                {
                                    let _ = stop_legacy_beast(other_pid);
                                }
                                _ => {}
                            }
                            if Instant::now() >= deadline {
                                return Err(format!(
                                    "Could not close the old Beast window. Quit it from the tray, then open Hera again. ({error})"
                                )
                                .into());
                            }
                            thread::sleep(Duration::from_millis(100));
                        }
                    }
                }
            }
            ExistingInstance::None => {
                log_line(&data_dir, "Another hera desktop window is already running.");
                std::process::exit(0);
            }
        },
    };
    let instance_listener = instance_guard
        .try_clone()
        .map_err(|error| format!("Could not share the instance listener: {error}"))?;
    app.manage(InstanceGuard {
        _listener: instance_guard,
    });
    start_instance_listener(app.handle().clone(), instance_listener);

    // Migrate only after Hera owns the instance lock, so a failed launch changes nothing.
    let migrated_legacy_data = migrate_legacy_data_dir(&data_dir)?;
    fs::create_dir_all(&data_dir)?;
    if migrated_legacy_data {
        migrate_legacy_library_settings(&data_dir.join("library.json"));
        log_line(&data_dir, "Copied local data from the previous app folder.");
    }
    if stopped_legacy_instance {
        log_line(&data_dir, "Closed the old Beast window and took over the app lock.");
    }
    if startup::migrate_legacy() {
        log_line(&data_dir, "Moved Windows startup entry from the previous app name.");
    }
    record_update_completion(&data_dir, &app.package_info().version.to_string());

    match start_server(app.handle(), &data_dir, None) {
        Ok((port, child)) => {
            log_line(&data_dir, &format!("Started hera server on 127.0.0.1:{port}"));
            *app.state::<ServerProcess>().0.lock().unwrap() = Some(RunningServer { port, child });
            let url: tauri::Url = format!("http://127.0.0.1:{port}/").parse()?;
            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png"))?;
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("hera")
                .icon(icon)?
                // Tauri's native OLE drop handler blocks HTML5 drag-and-drop
                // (capture reordering, dropzones) inside WebView2 on Windows.
                .disable_drag_drop_handler()
                .inner_size(1280.0, 840.0)
                .min_inner_size(960.0, 640.0)
                .resizable(true)
                .theme(Some(tauri::Theme::Dark))
                .background_color(tauri::window::Color(0, 5, 5, 255))
                .on_navigation(move |target| is_app_navigation(target, port))
                .build()?;
            #[cfg(windows)]
            apply_dwm_title_bar(&window);
            let handles = app.state::<IconHandles>();
            let saved_icon = fs::read(data_dir.join("app-icon.png")).ok();
            let icon_bytes: &[u8] = saved_icon
                .as_deref()
                .unwrap_or(include_bytes!("../icons/128x128.png"));
            #[cfg(windows)]
            {
                if let Err(error) = apply_window_icon(&window, icon_bytes, &handles) {
                    log_line(&data_dir, &format!("Could not apply the window icon: {error}"));
                }
                if saved_icon.is_some() {
                    let _ = persist_icon_and_shortcuts(app.handle(), icon_bytes, true);
                }
            }
            #[cfg(not(windows))]
            let _ = (&window, &handles, icon_bytes);
            if let Err(error) = setup_tray(app, &data_dir) {
                log_line(&data_dir, &format!("Could not create the tray icon: {error}"));
            }
            #[cfg(windows)]
            win_mixer::start(
                data_dir.join("app-icon.ico"),
                app.state::<LifecycleState>().stop.clone(),
            );
            start_reminder_scheduler(app.handle().clone());
            let (palette, quick) = library_global_shortcuts(&data_dir);
            let shortcut_result = apply_global_shortcuts(app.handle(), &palette, &quick);
            if shortcut_result.get("ok").and_then(|value| value.as_bool()) != Some(true) {
                log_line(
                    &data_dir,
                    &format!("Global shortcuts: {}", shortcut_result["errors"]),
                );
            }
            Ok(())
        }
        Err(message) => {
            log_line(&data_dir, &format!("Launch failed: {message}"));
            Err(message.into())
        }
    }
}

fn main() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
        let app_id = wide(win_mixer::APP_USER_MODEL_ID);
        let _ = SetCurrentProcessExplicitAppUserModelID(windows::core::PCWSTR(app_id.as_ptr()));
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(ServerProcess(Mutex::new(None)))
        .manage(IconHandles(Mutex::new(Vec::new())))
        .manage(spotify::SpotifyState::new())
        .manage(spotify_sdk::SpotifySdkState::new())
        .manage(email::EmailState::new())
        .manage(UpdaterProgressState(Mutex::new(UpdaterProgress::default())))
        .manage(LifecycleState {
            stop: Arc::new(AtomicBool::new(false)),
        })
        .manage(ScanState {
            cancel: Arc::new(AtomicBool::new(false)),
            running: Arc::new(AtomicBool::new(false)),
        });
    #[cfg(windows)]
    let builder = builder.manage(ToastHandles(Mutex::new(Vec::new())));
    let app = builder
        .invoke_handler(tauri::generate_handler![
            set_app_icon,
            reset_app_icon,
            pick_launcher_target,
            launch_target,
            updater_status,
            updater_check,
            updater_install,
            updater_progress,
            updater_take_completion,
            updater_restart,
            scan_installed_games,
            cancel_game_scan,
            extras::clipboard_read,
            extras::pick_project_path,
            extras::open_folder,
            extras::open_settings_page,
            extras::manufacturer_app_status,
            extras::open_manufacturer_app,
            extras::secret_set,
            extras::secret_get,
            extras::secret_delete,
            spotify::spotify_status,
            spotify::spotify_set_key,
            spotify::spotify_disconnect,
            spotify::spotify_pick_executable,
            spotify::spotify_start,
            spotify::spotify_stop,
            spotify::spotify_command,
            spotify_sdk::spotify_sdk_status,
            spotify_sdk::spotify_sdk_begin_auth,
            spotify_sdk::spotify_sdk_cancel_auth,
            spotify_sdk::spotify_sdk_disconnect,
            spotify_sdk::spotify_sdk_access_token,
            spotify_sdk::spotify_sdk_api,
            extras::audio_list_devices,
            extras::audio_set_volume,
            extras::audio_set_mute,
            extras::audio_list_sessions,
            extras::audio_set_session_volume,
            extras::audio_set_session_mute,
            audio_profile_shortcut_status,
            set_audio_profile_shortcut,
            set_global_shortcuts,
            email::email_status,
            email::email_config_set,
            email::email_google_secret_set,
            email::email_connect,
            email::email_cancel_connect,
            email::email_reconnect,
            email::email_enable_send,
            email::email_disconnect,
            email::email_set_cache,
            email::email_clear_cache,
            email::email_list_folders,
            email::email_list_messages,
            email::email_get_message,
            email::email_save_attachment,
            email::email_fetch_image,
            email::email_open_external,
            email::email_drafts_list,
            email::email_draft_save,
            email::email_draft_delete,
            email::email_send,
            startup::startup_status,
            startup::set_startup_enabled
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let hide_to_tray = data_dir_for(window.app_handle())
                    .map(|data_dir| close_to_tray_enabled(&data_dir))
                    .unwrap_or(true);
                if hide_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(setup)
        .build(tauri::generate_context!())
        .expect("error while building hera");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            app_handle
                .state::<LifecycleState>()
                .stop
                .store(true, Ordering::SeqCst);
            spotify::stop_spotify(app_handle.state::<spotify::SpotifyState>().inner());
            let state = app_handle.state::<ServerProcess>();
            let _ = stop_server(state.inner());
        };
    });
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;

    fn process_is_running(pid: u32) -> bool {
        use std::ffi::c_void;

        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn GetExitCodeProcess(handle: *mut c_void, code: *mut u32) -> i32;
            fn CloseHandle(handle: *mut c_void) -> i32;
        }

        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            ok && code == STILL_ACTIVE
        }
    }

    fn reserve_port() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("reserve test port");
        let port = listener.local_addr().expect("read test port").port();
        drop(listener);
        port
    }

    fn test_data_dir(label: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let data_dir = std::env::temp_dir().join(format!(
            "hera-updater-{label}-test-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&data_dir).expect("create test data folder");
        data_dir
    }

    fn spawn_bundled_server(port: u16, data_dir: &Path) -> Child {
        use std::os::windows::process::CommandExt;

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let node = root.join("runtime").join("node.exe");
        let server_js = root.join("runtime").join("hera").join("server.js");
        assert!(node.is_file(), "missing bundled runtime: {}", node.display());
        assert!(server_js.is_file(), "missing bundled server: {}", server_js.display());

        let mut child = Command::new(&node)
            .arg(&server_js)
            .current_dir(server_js.parent().expect("server folder"))
            .env("HOST", "127.0.0.1")
            .env("PORT", port.to_string())
            .env("HERA_DATA_DIR", data_dir)
            .env("HERA_VERSION", "test")
            .env("HERA_PARENT_WATCH", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("start bundled server");
        assert!(
            wait_for_server(port, &mut child),
            "bundled server did not become ready"
        );
        child
    }

    fn get_info(port: u16) -> String {
        use std::io::{Read, Write};

        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let mut stream =
            TcpStream::connect_timeout(&addr, Duration::from_secs(1)).expect("connect to server");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("set read timeout");
        stream
            .write_all(b"GET /api/info HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .expect("send request");
        let mut response = String::new();
        stream.read_to_string(&mut response).expect("read response");
        response
    }

    #[test]
    fn bundled_server_exits_before_install_runs() {
        let port = reserve_port();
        let data_dir = test_data_dir("stop");
        let child = spawn_bundled_server(port, &data_dir);
        let pid = child.id();
        assert!(process_is_running(pid), "test server should be running before install");

        let server = ServerProcess(Mutex::new(Some(RunningServer { port, child })));
        let mut install_ran = false;
        let mut install_saw_running = None;
        let mut install_saw_port_open = None;
        let result = stop_server_before_install(
            &server,
            || {
                install_ran = true;
                install_saw_running = Some(process_is_running(pid));
                let addr = SocketAddr::from(([127, 0, 0, 1], port));
                install_saw_port_open =
                    Some(TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok());
                Ok(())
            },
            |_| Err("restart must not run when install succeeds".to_string()),
        );

        assert!(result.is_ok(), "stop before install failed: {result:?}");
        assert!(install_ran, "install step did not run");
        assert_eq!(
            install_saw_running,
            Some(false),
            "node.exe was still running when install started"
        );
        assert_eq!(
            install_saw_port_open,
            Some(false),
            "server port was still open when install started"
        );
        assert!(server.0.lock().expect("server state").is_none());
        assert!(!process_is_running(pid), "node.exe stayed alive after stop");
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn failed_install_restarts_server_on_same_port() {
        let port = reserve_port();
        let data_dir = test_data_dir("restart");
        let child = spawn_bundled_server(port, &data_dir);
        let old_pid = child.id();
        assert!(process_is_running(old_pid), "test server should be running before install");

        let server = ServerProcess(Mutex::new(Some(RunningServer { port, child })));
        let mut install_ran = false;
        let mut restart_port = None;
        let result = stop_server_before_install(
            &server,
            || {
                install_ran = true;
                assert!(
                    !process_is_running(old_pid),
                    "server should be stopped before install runs"
                );
                Err("The update installer could not start.".to_string())
            },
            |stopped_port| {
                restart_port = Some(stopped_port);
                Ok(spawn_bundled_server(stopped_port, &data_dir))
            },
        );

        assert!(install_ran, "install step did not run");
        assert_eq!(restart_port, Some(port), "restart should use the stopped port");
        let error = result.expect_err("failed install should return an error");
        assert!(error.contains("installer could not start"), "{error}");
        assert!(!error.contains("could not be restarted"), "{error}");

        let restarted_pid = {
            let state = server.0.lock().expect("server state");
            let running = state.as_ref().expect("restarted server should be stored");
            assert_eq!(running.port, port);
            running.child.id()
        };
        assert_ne!(restarted_pid, old_pid, "restart should start a new process");
        assert!(process_is_running(restarted_pid), "restarted server should be alive");
        assert!(!process_is_running(old_pid), "old server should stay stopped");
        let response = get_info(port);
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(response.contains("\"ok\":true"), "{response}");
        assert!(response.contains("\"version\":\"test\""), "{response}");

        assert_eq!(
            stop_server(&server).expect("stop restarted server"),
            Some(port)
        );
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn decodes_chunked_http_bodies() {
        let body = decode_chunked_body("b\r\n{\"ok\":true,\r\n6\r\n\"a\":1}\r\n0\r\n\r\n")
            .expect("decode chunked");
        assert_eq!(body, "{\"ok\":true,\"a\":1}");
        assert!(decode_chunked_body("zz\r\n").is_err());
    }

    #[test]
    fn app_navigation_allows_only_the_local_server_origin() {
        let allowed: tauri::Url = "http://127.0.0.1:49773/spotify?x=1".parse().unwrap();
        assert!(is_app_navigation(&allowed, 49773));
        let other_port: tauri::Url = "http://127.0.0.1:49774/".parse().unwrap();
        assert!(!is_app_navigation(&other_port, 49773));
        let localhost: tauri::Url = "http://localhost:49773/".parse().unwrap();
        assert!(!is_app_navigation(&localhost, 49773));
        let https: tauri::Url = "https://127.0.0.1:49773/".parse().unwrap();
        assert!(!is_app_navigation(&https, 49773));
        let external: tauri::Url = "https://example.com/".parse().unwrap();
        assert!(!is_app_navigation(&external, 49773));
    }

    #[test]
    fn close_to_tray_defaults_on_and_respects_false() {
        assert!(close_to_tray_from_json("{}"));
        assert!(close_to_tray_from_json("not json"));
        assert!(close_to_tray_from_json(r#"{"settings":{"closeToTray":true}}"#));
        assert!(!close_to_tray_from_json(r#"{"settings":{"closeToTray":false}}"#));
        assert!(close_to_tray_from_json(r#"{"settings":{"closeToTray":"no"}}"#));
    }

    #[test]
    fn parses_reminder_timestamps() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso_ms("2026-12-16T10:30:00Z"), Some(1_797_417_000_000));
        assert_eq!(parse_iso_ms("2026-12-16T11:30:00.250+01:00"), Some(1_797_417_000_250));
        assert_eq!(parse_iso_ms("not a date"), None);
        assert_eq!(parse_iso_ms(""), None);
    }

    #[test]
    fn toast_xml_has_actions_and_escapes_title() {
        let xml = reminder_toast_xml("rem_123", "Call <Sam> & Co", "reminder", 10);
        assert!(xml.contains("Call &lt;Sam&gt; &amp; Co"));
        assert!(xml.contains("arguments=\"snooze:rem_123\""));
        assert!(xml.contains("arguments=\"done:rem_123\""));
        assert!(xml.contains("arguments=\"open:rem_123\""));
        assert!(xml.contains("Snooze 10 min"));
        let timer = reminder_toast_xml("rem_9", "Tea", "timer", 15);
        assert!(timer.contains("Timer finished"));
        assert!(timer.contains("Snooze 15 min"));
        let long = reminder_toast_xml("rem_5", "Lunch", "reminder", 90);
        assert!(long.contains("Snooze 1 hr 30 min"));
    }

    #[test]
    fn snooze_labels_and_setting_parse_safely() {
        assert_eq!(snooze_action_label(5), "Snooze 5 min");
        assert_eq!(snooze_action_label(60), "Snooze 1 hr");
        assert_eq!(snooze_action_label(90), "Snooze 1 hr 30 min");
        assert_eq!(snooze_action_label(1440), "Snooze 24 hr");
        assert_eq!(snooze_action_label(0), "Snooze 10 min");
        assert_eq!(parse_snooze_minutes(&serde_json::json!({})), 10);
        assert_eq!(parse_snooze_minutes(&serde_json::json!({ "snoozeMinutes": 25 })), 25);
        assert_eq!(parse_snooze_minutes(&serde_json::json!({ "snoozeMinutes": 0 })), 10);
        assert_eq!(parse_snooze_minutes(&serde_json::json!({ "snoozeMinutes": 99999 })), 10);
        assert_eq!(parse_snooze_minutes(&serde_json::json!({ "snoozeMinutes": "45" })), 10);
    }

    #[test]
    fn missed_summary_toast_uses_clear_count_and_opens_reminders() {
        let one = missed_summary_toast_xml(1);
        assert!(one.contains("hera · Missed reminders"));
        assert!(one.contains("1 reminder came due while Hera was closed."));
        assert!(one.contains("content=\"Open Reminders\""));
        assert!(one.contains("arguments=\"open-missed\""));
        let many = missed_summary_toast_xml(3);
        assert!(many.contains("3 reminders came due while Hera was closed."));
        assert!(missed_summary_text(0).contains("0 reminders"));
    }

    #[test]
    fn legacy_copy_accepts_missing_or_empty_folder_only() {
        let root = test_data_dir("legacy-target");
        let missing = root.join("missing");
        assert!(legacy_copy_target_ready(&missing).expect("missing folder is ready"));
        fs::create_dir_all(&missing).expect("create empty folder");
        assert!(legacy_copy_target_ready(&missing).expect("empty folder is ready"));
        fs::write(missing.join("library.json"), "{}").expect("write file");
        assert!(!legacy_copy_target_ready(&missing).expect("non-empty folder is not ready"));
        let file = root.join("not-a-folder");
        fs::write(&file, "x").expect("write file path");
        assert!(legacy_copy_target_ready(&file).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_legacy_data_tree() {
        let root = test_data_dir("legacy-copy");
        let source = root.join("old");
        let target = root.join("new");
        fs::create_dir_all(source.join("backups").join("snapshots")).expect("create legacy tree");
        fs::write(source.join("library.json"), "{\"items\":[]}").expect("write library");
        fs::write(
            source.join("backups").join("snapshots").join("auto.beastbackup"),
            b"archive",
        )
        .expect("write snapshot");
        copy_dir_recursive(&source, &target).expect("copy legacy data");
        assert_eq!(
            fs::read_to_string(target.join("library.json")).expect("read library"),
            "{\"items\":[]}"
        );
        assert_eq!(
            fs::read(target.join("backups").join("snapshots").join("auto.beastbackup"))
                .expect("read snapshot"),
            b"archive"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrates_legacy_spotify_device_name_in_library() {
        let root = test_data_dir("legacy-library");
        let file = root.join("library.json");
        fs::write(
            &file,
            r#"{"settings":{"spotify":{"deviceName":"beast","sdkDeviceName":"beast","clientId":"abc"}},"items":[]}"#,
        )
        .expect("write library");
        migrate_legacy_library_settings(&file);
        let value: Value = serde_json::from_str(
            &fs::read_to_string(&file).expect("read library"),
        )
        .expect("parse library");
        assert_eq!(value["settings"]["spotify"]["deviceName"], "hera");
        assert_eq!(value["settings"]["spotify"]["sdkDeviceName"], "hera");
        assert_eq!(value["settings"]["spotify"]["clientId"], "abc");
        let _ = fs::remove_dir_all(&root);
    }
}
