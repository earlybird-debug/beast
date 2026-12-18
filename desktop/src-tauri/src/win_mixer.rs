//! Labels Beast's WebView2 audio sessions for Windows mixers such as EarTrumpet.
//!
//! WebView2 plays Beast's audio in a child process, so Windows reports the
//! session as `msedgewebview2.exe`. Its icon and name are empty. EarTrumpet
//! falls back to that process and shows a generic icon. Setting the display
//! name and icon path on the Core Audio session gives it Beast's identity.
//!
//! A new session must be labeled as soon as it appears: EarTrumpet reads the
//! icon path once when it sees the session, so a slow poll can miss it.
//! `IAudioSessionNotification` handles new sessions immediately; the poll is a
//! fallback for existing sessions and newly connected playback devices.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use windows::core::{implement, Interface, Ref, PCWSTR, PWSTR};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Media::Audio::{
    eRender, AudioSessionStateActive, AudioSessionStateExpired, IAudioSessionControl,
    IAudioSessionControl2, IAudioSessionManager2, IAudioSessionNotification,
    IAudioSessionNotification_Impl, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};

pub const APP_USER_MODEL_ID: &str = "com.beast.desktop";
const DISPLAY_NAME: &str = "Beast";
// Tauri embeds the app icon group in the executable under this resource id.
const DEFAULT_ICON_RESOURCE_ID: &str = "-32512";

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn pwstr_text(pointer: PWSTR) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let text = unsafe { pointer.to_string().unwrap_or_default() };
    unsafe { CoTaskMemFree(Some(pointer.0 as *const _)) };
    text
}

fn process_table() -> HashMap<u32, (u32, String)> {
    let mut processes = HashMap::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return processes;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let end = entry
                    .szExeFile
                    .iter()
                    .position(|&value| value == 0)
                    .unwrap_or(entry.szExeFile.len());
                let image = String::from_utf16_lossy(&entry.szExeFile[..end]);
                processes.insert(entry.th32ProcessID, (entry.th32ParentProcessID, image));
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    processes
}

fn is_beast_webview2(
    pid: u32,
    own_pid: u32,
    processes: &HashMap<u32, (u32, String)>,
) -> bool {
    let Some((_, image)) = processes.get(&pid) else {
        return false;
    };
    if !image.eq_ignore_ascii_case("msedgewebview2.exe") {
        return false;
    }
    let mut current = pid;
    for _ in 0..16 {
        let Some((parent, _)) = processes.get(&current) else {
            return false;
        };
        if *parent == own_pid {
            return true;
        }
        if *parent == 0 || *parent == current {
            return false;
        }
        current = *parent;
    }
    false
}

fn icon_path(custom_icon: &Path) -> Option<String> {
    if custom_icon.is_file() {
        return Some(custom_icon.to_string_lossy().to_string());
    }
    let exe = std::env::current_exe().ok()?;
    Some(format!(
        "{},{}",
        exe.to_string_lossy(),
        DEFAULT_ICON_RESOURCE_ID
    ))
}

/// Labels one session when it belongs to a WebView2 process owned by Beast.
fn label_session(
    control: &IAudioSessionControl,
    icon: &str,
    processes: &HashMap<u32, (u32, String)>,
    own_pid: u32,
) {
    let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
        return;
    };
    let pid = unsafe { control2.GetProcessId() }.unwrap_or(0);
    if !is_beast_webview2(pid, own_pid, processes) {
        return;
    }
    if unsafe { control2.IsSystemSoundsSession() }.0 == 0 {
        return;
    }

    let display_wide = wide(DISPLAY_NAME);
    let icon_wide = wide(icon);
    let current_name = unsafe { control.GetDisplayName() }
        .map(pwstr_text)
        .unwrap_or_default();
    if current_name != DISPLAY_NAME {
        let _ = unsafe { control.SetDisplayName(PCWSTR(display_wide.as_ptr()), std::ptr::null()) };
    }
    let current_icon = unsafe { control.GetIconPath() }
        .map(pwstr_text)
        .unwrap_or_default();
    if current_icon != icon {
        let _ = unsafe { control.SetIconPath(PCWSTR(icon_wide.as_ptr()), std::ptr::null()) };
    }
}

fn state_is_expired(control: &IAudioSessionControl) -> bool {
    unsafe { control.GetState() }.map(|state| state == AudioSessionStateExpired).unwrap_or(false)
}

#[implement(IAudioSessionNotification)]
struct SessionWatcher {
    custom_icon: PathBuf,
    own_pid: u32,
}

impl IAudioSessionNotification_Impl for SessionWatcher_Impl {
    fn OnSessionCreated(&self, newsession: Ref<IAudioSessionControl>) -> windows::core::Result<()> {
        let Some(control) = newsession.as_ref() else {
            return Ok(());
        };
        if state_is_expired(control) {
            return Ok(());
        }
        let Some(icon) = icon_path(&self.custom_icon) else {
            return Ok(());
        };
        let processes = process_table();
        label_session(control, &icon, &processes, self.own_pid);
        Ok(())
    }
}

fn label_existing_sessions(
    manager: &IAudioSessionManager2,
    icon: &str,
    processes: &HashMap<u32, (u32, String)>,
    own_pid: u32,
) {
    let Ok(sessions) = (unsafe { manager.GetSessionEnumerator() }) else {
        return;
    };
    let session_count = unsafe { sessions.GetCount() }.unwrap_or(0);
    for session_index in 0..session_count {
        let Ok(control) = (unsafe { sessions.GetSession(session_index) }) else {
            continue;
        };
        let state = unsafe { control.GetState() }.unwrap_or(AudioSessionStateActive);
        if state == AudioSessionStateExpired {
            continue;
        }
        label_session(&control, icon, processes, own_pid);
    }
}

struct MixerState {
    own_pid: u32,
    custom_icon: PathBuf,
    // Keep each manager alive while its notification registration is active.
    managers: HashMap<String, IAudioSessionManager2>,
}

impl MixerState {
    fn label_sessions(&mut self, watcher: &IAudioSessionNotification) {
        let Some(icon) = icon_path(&self.custom_icon) else {
            return;
        };
        let processes = process_table();
        unsafe {
            let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return;
            };
            let Ok(devices) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
                return;
            };
            let device_count = devices.GetCount().unwrap_or(0);
            let mut seen_devices = Vec::new();
            for device_index in 0..device_count {
                let Ok(device) = devices.Item(device_index) else {
                    continue;
                };
                let device_id = device.GetId().map(pwstr_text).unwrap_or_default();
                let manager = if let Some(manager) = self.managers.get(&device_id) {
                    Some(manager.clone())
                } else {
                    match device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) {
                        Ok(manager) => {
                            if let Err(error) = manager.RegisterSessionNotification(watcher) {
                                eprintln!("beast audio notification registration failed: {error}");
                            }
                            self.managers.insert(device_id.clone(), manager.clone());
                            Some(manager)
                        }
                        Err(_) => None,
                    }
                };
                let Some(manager) = manager else {
                    continue;
                };
                seen_devices.push(device_id);
                label_existing_sessions(&manager, &icon, &processes, self.own_pid);
            }
            self.managers.retain(|id, _| seen_devices.contains(id));
        }
    }
}

/// Starts the background thread that keeps Beast's WebView2 audio sessions branded.
pub fn start(custom_icon: PathBuf, stop: Arc<AtomicBool>) {
    let _ = thread::Builder::new()
        .name("beast-audio-branding".to_string())
        .spawn(move || {
            let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
            let own_pid = std::process::id();
            let watcher: IAudioSessionNotification = SessionWatcher {
                custom_icon: custom_icon.clone(),
                own_pid,
            }
            .into();
            let mut state = MixerState {
                own_pid,
                custom_icon,
                managers: HashMap::new(),
            };
            while !stop.load(Ordering::SeqCst) {
                state.label_sessions(&watcher);
                for _ in 0..15 {
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
            }
            if initialized {
                unsafe { CoUninitialize() };
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_only_webview2_descendants_of_beast() {
        let mut processes = HashMap::new();
        processes.insert(100, (1, "beast-desktop.exe".to_string()));
        processes.insert(150, (100, "msedgewebview2.exe".to_string()));
        processes.insert(200, (150, "msedgewebview2.exe".to_string()));
        processes.insert(300, (2, "msedgewebview2.exe".to_string()));
        processes.insert(400, (100, "node.exe".to_string()));
        processes.insert(500, (500, "msedgewebview2.exe".to_string()));
        assert!(is_beast_webview2(200, 100, &processes));
        assert!(!is_beast_webview2(300, 100, &processes));
        assert!(!is_beast_webview2(400, 100, &processes));
        assert!(!is_beast_webview2(500, 100, &processes));
        assert!(!is_beast_webview2(999, 100, &processes));
    }

    #[test]
    fn uses_custom_ico_or_exe_resource_id() {
        let dir = std::env::temp_dir().join(format!("beast-mixer-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create test folder");
        let custom = dir.join("app-icon.ico");
        assert!(icon_path(&custom)
            .expect("default icon path")
            .ends_with(",-32512"));
        std::fs::write(&custom, b"ico").expect("write test icon");
        assert_eq!(
            icon_path(&custom).as_deref(),
            Some(custom.to_string_lossy().as_ref())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
