use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupStatus {
    pub supported: bool,
    pub enabled: bool,
    pub registered_path: String,
    pub current_path: String,
}

#[cfg(windows)]
mod win {
    use super::StartupStatus;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, WIN32_ERROR};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_BINARY, REG_SZ,
        RRF_RT_REG_BINARY, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const RUN_VALUE: &str = "Hera";
    const LEGACY_RUN_VALUE: &str = "Beast";
    const APPROVED_RUN_KEY: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn read_string(subkey: &str, value: &str) -> Option<String> {
        let subkey_wide = wide(subkey);
        let value_wide = wide(value);
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
        let mut size = 0u32;
        let first = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                PCWSTR(value_wide.as_ptr()),
                flags,
                None,
                None,
                Some(&mut size),
            )
        };
        if first != WIN32_ERROR(0) || size == 0 || size > 32 * 1024 {
            return None;
        }
        let mut buffer = vec![0u16; (size as usize / 2).max(1) + 1];
        let mut actual = (buffer.len() * 2) as u32;
        let second = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                PCWSTR(value_wide.as_ptr()),
                flags,
                None,
                Some(buffer.as_mut_ptr() as *mut core::ffi::c_void),
                Some(&mut actual),
            )
        };
        if second != WIN32_ERROR(0) {
            return None;
        }
        let end = buffer.iter().position(|&ch| ch == 0).unwrap_or(buffer.len());
        let text = String::from_utf16_lossy(&buffer[..end]);
        if text.trim().is_empty() {
            None
        } else {
            Some(text.trim().to_string())
        }
    }

    fn read_binary(subkey: &str, value: &str) -> Option<Vec<u8>> {
        let subkey_wide = wide(subkey);
        let value_wide = wide(value);
        let mut size = 0u32;
        let first = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                PCWSTR(value_wide.as_ptr()),
                RRF_RT_REG_BINARY,
                None,
                None,
                Some(&mut size),
            )
        };
        if first != WIN32_ERROR(0) || size == 0 || size > 1024 {
            return None;
        }
        let mut buffer = vec![0u8; size as usize];
        let mut actual = size;
        let second = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                PCWSTR(value_wide.as_ptr()),
                RRF_RT_REG_BINARY,
                None,
                Some(buffer.as_mut_ptr() as *mut core::ffi::c_void),
                Some(&mut actual),
            )
        };
        if second != WIN32_ERROR(0) {
            return None;
        }
        buffer.truncate(actual as usize);
        Some(buffer)
    }

    fn approved_enabled() -> bool {
        match read_binary(APPROVED_RUN_KEY, RUN_VALUE) {
            // StartupApproved uses odd markers for disabled entries (0x01, 0x03, ...)
            // and even markers for enabled entries (0x02, 0x04, 0x06, ...).
            Some(bytes) if !bytes.is_empty() => bytes[0] & 1 == 0,
            _ => true,
        }
    }

    fn current_exe_path() -> String {
        std::env::current_exe()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default()
    }

    fn command_path(command: &str) -> String {
        let trimmed = command.trim();
        let path = if let Some(rest) = trimmed.strip_prefix('"') {
            rest.split('"').next().unwrap_or("")
        } else {
            trimmed
        };
        path.trim().to_string()
    }

    fn same_path(left: &str, right: &str) -> bool {
        !left.is_empty() && !right.is_empty() && left.eq_ignore_ascii_case(right)
    }

    fn delete_value(subkey: &str, value: &str) -> WIN32_ERROR {
        let subkey_wide = wide(subkey);
        let value_wide = wide(value);
        let mut key = HKEY::default();
        let opened = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                None,
                KEY_SET_VALUE,
                &mut key,
            )
        };
        if opened != WIN32_ERROR(0) {
            return if opened == ERROR_FILE_NOT_FOUND {
                WIN32_ERROR(0)
            } else {
                opened
            };
        }
        let removed = unsafe { RegDeleteValueW(key, PCWSTR(value_wide.as_ptr())) };
        unsafe {
            let _ = RegCloseKey(key);
        }
        if removed == ERROR_FILE_NOT_FOUND {
            WIN32_ERROR(0)
        } else {
            removed
        }
    }

    fn write_run_value(command: &str) -> WIN32_ERROR {
        let run_key_wide = wide(RUN_KEY);
        let value_wide = wide(RUN_VALUE);
        let mut key = HKEY::default();
        let created = unsafe {
            RegCreateKeyW(
                HKEY_CURRENT_USER,
                PCWSTR(run_key_wide.as_ptr()),
                &mut key,
            )
        };
        if created != WIN32_ERROR(0) {
            return created;
        }
        let command_wide = wide(command);
        let bytes = unsafe {
            std::slice::from_raw_parts(
                command_wide.as_ptr() as *const u8,
                command_wide.len() * 2,
            )
        };
        let written = unsafe {
            RegSetValueExW(
                key,
                PCWSTR(value_wide.as_ptr()),
                None,
                REG_SZ,
                Some(bytes),
            )
        };
        unsafe {
            let _ = RegCloseKey(key);
        }
        written
    }

    fn write_binary(subkey: &str, value: &str, bytes: &[u8]) -> WIN32_ERROR {
        let subkey_wide = wide(subkey);
        let value_wide = wide(value);
        let mut key = HKEY::default();
        let created = unsafe {
            RegCreateKeyW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_wide.as_ptr()),
                &mut key,
            )
        };
        if created != WIN32_ERROR(0) {
            return created;
        }
        let written = unsafe {
            RegSetValueExW(
                key,
                PCWSTR(value_wide.as_ptr()),
                None,
                REG_BINARY,
                Some(bytes),
            )
        };
        unsafe {
            let _ = RegCloseKey(key);
        }
        written
    }

    fn approval_disabled(bytes: Option<&Vec<u8>>) -> bool {
        bytes.is_some_and(|value| !value.is_empty() && value[0] & 1 == 1)
    }

    fn migrate_run_entry(legacy_was_disabled: bool, legacy_approved: Option<&Vec<u8>>) -> bool {
        if read_string(RUN_KEY, RUN_VALUE).is_some() {
            return true;
        }
        let current = current_exe_path();
        if current.is_empty() {
            return false;
        }
        if legacy_was_disabled {
            let Some(bytes) = legacy_approved else {
                return false;
            };
            if write_binary(APPROVED_RUN_KEY, RUN_VALUE, bytes) != WIN32_ERROR(0) {
                return false;
            }
            if write_run_value(&format!("\"{current}\"")) != WIN32_ERROR(0) {
                let _ = delete_value(APPROVED_RUN_KEY, RUN_VALUE);
                return false;
            }
            return true;
        }
        if delete_value(APPROVED_RUN_KEY, RUN_VALUE) != WIN32_ERROR(0) {
            return false;
        }
        write_run_value(&format!("\"{current}\"")) == WIN32_ERROR(0)
    }

    pub fn migrate_legacy() -> bool {
        let legacy = read_string(RUN_KEY, LEGACY_RUN_VALUE);
        let legacy_approved = read_binary(APPROVED_RUN_KEY, LEGACY_RUN_VALUE);
        if legacy.is_none() && legacy_approved.is_none() {
            return false;
        }
        let legacy_was_disabled = approval_disabled(legacy_approved.as_ref());
        if let Some(command) = legacy {
            let path = command_path(&command);
            let is_legacy = std::path::Path::new(&path)
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("beast-desktop.exe"));
            if is_legacy {
                if !migrate_run_entry(legacy_was_disabled, legacy_approved.as_ref()) {
                    return false;
                }
                let _ = delete_value(RUN_KEY, LEGACY_RUN_VALUE);
                let _ = delete_value(APPROVED_RUN_KEY, LEGACY_RUN_VALUE);
                return true;
            }
        }
        if legacy_approved.is_some() && read_string(RUN_KEY, LEGACY_RUN_VALUE).is_none() {
            let _ = delete_value(APPROVED_RUN_KEY, LEGACY_RUN_VALUE);
            return true;
        }
        false
    }

    pub fn status() -> StartupStatus {
        let current = current_exe_path();
        let registered = read_string(RUN_KEY, RUN_VALUE).unwrap_or_default();
        let registered_path = command_path(&registered);
        let enabled = !registered.is_empty()
            && same_path(&registered_path, &current)
            && approved_enabled();
        StartupStatus {
            supported: true,
            enabled,
            registered_path,
            current_path: current,
        }
    }

    pub fn set_enabled(enabled: bool) -> Result<StartupStatus, String> {
        let run_key_wide = wide(RUN_KEY);
        let value_wide = wide(RUN_VALUE);
        let mut key = HKEY::default();
        if enabled {
            let current = current_exe_path();
            if current.is_empty() {
                return Err("Could not find the hera executable path.".to_string());
            }
            let command = format!("\"{current}\"");
            let written = write_run_value(&command);
            if written != WIN32_ERROR(0) {
                return Err(format!(
                    "Could not add hera to Windows startup apps (error {}).",
                    written.0
                ));
            }
            let cleanup = delete_value(APPROVED_RUN_KEY, RUN_VALUE);
            let mut next = status();
            // The Run entry is written. Do not report startup as off if only the
            // stale StartupApproved cleanup failed.
            if cleanup != WIN32_ERROR(0) {
                next.enabled = true;
            }
            return Ok(next);
        }
        let opened = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(run_key_wide.as_ptr()),
                None,
                KEY_SET_VALUE,
                &mut key,
            )
        };
        if opened == WIN32_ERROR(0) {
            let removed = unsafe { RegDeleteValueW(key, PCWSTR(value_wide.as_ptr())) };
            unsafe {
                let _ = RegCloseKey(key);
            }
            if removed != WIN32_ERROR(0) && removed != ERROR_FILE_NOT_FOUND {
                return Err(format!(
                    "Could not remove hera from Windows startup apps (error {}).",
                    removed.0
                ));
            }
        } else if opened != ERROR_FILE_NOT_FOUND {
            return Err(format!(
                "Could not open Windows startup settings (error {}).",
                opened.0
            ));
        }
        let _ = delete_value(APPROVED_RUN_KEY, RUN_VALUE);
        Ok(status())
    }
}

/// Move the pre-rename Windows startup entry to Hera on first launch.
pub fn migrate_legacy() -> bool {
    #[cfg(windows)]
    {
        win::migrate_legacy()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
pub fn startup_status() -> StartupStatus {
    #[cfg(windows)]
    {
        win::status()
    }
    #[cfg(not(windows))]
    {
        StartupStatus {
            supported: false,
            enabled: false,
            registered_path: String::new(),
            current_path: String::new(),
        }
    }
}

#[tauri::command]
pub fn set_startup_enabled(enabled: bool) -> Result<StartupStatus, String> {
    #[cfg(windows)]
    {
        win::set_enabled(enabled)
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Launch on startup is only available in the Windows desktop app.".to_string())
    }
}
