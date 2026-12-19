use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPayload {
    kind: String,
    text: String,
    image_base64: String,
    mime: String,
}

#[tauri::command]
pub fn clipboard_read() -> Result<ClipboardPayload, String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|error| format!("Could not open the clipboard: {error}"))?;
    if let Ok(text) = clipboard.get_text() {
        if !text.trim().is_empty() {
            return Ok(ClipboardPayload {
                kind: "text".to_string(),
                text,
                image_base64: String::new(),
                mime: "text/plain".to_string(),
            });
        }
    }
    match clipboard.get_image() {
        Ok(image) => {
            let width = u32::try_from(image.width)
                .map_err(|_| "The clipboard image is too wide.".to_string())?;
            let height = u32::try_from(image.height)
                .map_err(|_| "The clipboard image is too tall.".to_string())?;
            if width == 0 || height == 0 {
                return Err("The clipboard image is empty.".to_string());
            }
            if (width as u64) * (height as u64) > 40_000_000 {
                return Err("The clipboard image is too large to add. Try a smaller copy.".to_string());
            }
            let mut png_bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder
                    .write_header()
                    .map_err(|error| format!("Could not encode the clipboard image: {error}"))?;
                writer
                    .write_image_data(&image.bytes)
                    .map_err(|error| format!("Could not encode the clipboard image: {error}"))?;
            }
            use base64::{engine::general_purpose::STANDARD, Engine as _};
            Ok(ClipboardPayload {
                kind: "image".to_string(),
                text: String::new(),
                image_base64: STANDARD.encode(&png_bytes),
                mime: "image/png".to_string(),
            })
        }
        Err(_) => Ok(ClipboardPayload {
            kind: "empty".to_string(),
            text: String::new(),
            image_base64: String::new(),
            mime: String::new(),
        }),
    }
}

#[tauri::command]
pub fn pick_project_path(kind: Option<String>) -> Result<Option<String>, String> {
    let dialog = rfd::FileDialog::new();
    let picked = if kind.as_deref() == Some("folder") {
        dialog.set_title("Choose a folder for this project").pick_folder()
    } else {
        dialog.set_title("Choose a file for this project").pick_file()
    };
    Ok(picked.map(|path| path.to_string_lossy().to_string()))
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn shell_open(target: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide("open");
    let file = wide(target);
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if (result.0 as isize) <= 32 {
        return Err("Windows could not open that item.".to_string());
    }
    Ok(())
}

/// Opens only Spotify's official authorization URL in the system browser for the Rust-owned PKCE flow.
pub(crate) fn open_spotify_authorize(url: &str) -> Result<(), String> {
    if !url.starts_with("https://accounts.spotify.com/authorize?")
        || url.len() > 4096
        || url.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("The Spotify sign-in address was not valid.".to_string());
    }
    #[cfg(windows)]
    {
        shell_open(url)
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("Spotify sign-in is available in the Windows desktop app.".to_string())
    }
}

/// Opens an http, https, or mailto link in the system browser. Callers validate the exact use.
pub(crate) fn open_external_url(url: &str) -> Result<(), String> {
    if url.is_empty()
        || url.len() > 4096
        || url.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("That link is not valid.".to_string());
    }
    let parsed = url::Url::parse(url).map_err(|_| "That link is not valid.".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http" | "mailto") {
        return Err("Hera can only open web and email links.".to_string());
    }
    #[cfg(windows)]
    {
        shell_open(url)
    }
    #[cfg(not(windows))]
    {
        let _ = parsed;
        Err("Opening links is available in the Windows desktop app.".to_string())
    }
}

#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return Err("Choose a folder first.".to_string());
    }
    let folder = std::path::Path::new(trimmed);
    if !folder.is_dir() {
        return Err("That folder no longer exists at this path.".to_string());
    }
    #[cfg(windows)]
    {
        shell_open(trimmed)
    }
    #[cfg(not(windows))]
    {
        Err("Opening folders is supported on Windows.".to_string())
    }
}

#[tauri::command]
pub fn open_settings_page(page: String) -> Result<(), String> {
    let uri = match page.as_str() {
        "sound" => "ms-settings:sound",
        "sound-input" => "ms-settings:sound",
        "bluetooth" => "ms-settings:bluetooth",
        "devices" => "ms-settings:devices",
        "apps" => "ms-settings:appsfeatures",
        "mouse" => "ms-settings:mousetouchpad",
        "keyboard" => "ms-settings:typing",
        "printers" => "ms-settings:printers",
        "gamebar" => "ms-settings:gaming-gamebar",
        _ => return Err("That Windows settings page is not supported.".to_string()),
    };
    #[cfg(windows)]
    {
        shell_open(uri)
    }
    #[cfg(not(windows))]
    {
        let _ = uri;
        Err("Windows settings shortcuts are available on Windows.".to_string())
    }
}

fn manufacturer_app_paths(app: &str) -> Option<(&'static str, &'static str, Vec<std::path::PathBuf>)> {
    let program_files = std::env::var_os("ProgramFiles").map(std::path::PathBuf::from);
    let program_files_x86 = std::env::var_os("ProgramFiles(x86)").map(std::path::PathBuf::from);
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from);
    let mut paths = Vec::new();
    match app {
        "ghub" => {
            if let Some(base) = program_files.as_ref() {
                paths.push(base.join("LGHUB").join("lghub.exe"));
            }
            if let Some(base) = program_files_x86.as_ref() {
                paths.push(base.join("LGHUB").join("lghub.exe"));
            }
            if let Some(base) = local_app_data.as_ref() {
                paths.push(base.join("LGHUB").join("lghub.exe"));
            }
            Some(("Logitech G HUB", "https://www.logitechg.com/ghub", paths))
        }
        "synapse" => {
            if let Some(base) = program_files.as_ref() {
                paths.push(base.join("Razer").join("Synapse3").join("WPFUI").join("Framework").join("Razer.Synapse.UI.exe"));
                paths.push(base.join("Razer").join("Synapse3").join("Razer Synapse 3.exe"));
                paths.push(base.join("Razer").join("Synapse4").join("Razer Synapse.exe"));
            }
            Some(("Razer Synapse", "https://www.razer.com/synapse-3", paths))
        }
        "wootility" => {
            if let Some(base) = local_app_data.as_ref() {
                paths.push(base.join("Programs").join("Wootility").join("Wootility.exe"));
                paths.push(base.join("Wootility").join("Wootility.exe"));
            }
            if let Some(base) = program_files.as_ref() {
                paths.push(base.join("Wootility").join("Wootility.exe"));
            }
            Some(("Wootility", "https://wooting.io/wootility", paths))
        }
        _ => None,
    }
}

fn manufacturer_app_installed(app: &str) -> bool {
    manufacturer_app_paths(app)
        .map(|(_, _, paths)| paths.iter().any(|path| path.is_file()))
        .unwrap_or(false)
}

#[derive(Serialize)]
pub struct ManufacturerAppStatus {
    ghub: bool,
    synapse: bool,
    wootility: bool,
}

/// Checks only known install locations for allowlisted manufacturer apps. It never scans disks or reads app data.
#[tauri::command]
pub fn manufacturer_app_status() -> ManufacturerAppStatus {
    ManufacturerAppStatus {
        ghub: manufacturer_app_installed("ghub"),
        synapse: manufacturer_app_installed("synapse"),
        wootility: manufacturer_app_installed("wootility"),
    }
}

/// Opens an allowlisted installed manufacturer app, or its official page when the app is not in a known location.
#[tauri::command]
pub fn open_manufacturer_app(app: String) -> Result<String, String> {
    let key = app.trim().to_lowercase();
    let Some((_name, url, paths)) = manufacturer_app_paths(&key) else {
        return Err("That manufacturer app is not supported by this shortcut.".to_string());
    };
    #[cfg(windows)]
    {
        for path in paths {
            if path.is_file() {
                let Some(target) = path.to_str() else { continue };
                shell_open(target)?;
                return Ok("app".to_string());
            }
        }
        shell_open(url)?;
        Ok("website".to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (paths, url);
        Err("Manufacturer app shortcuts are available on Windows.".to_string())
    }
}

/* ------------------------------------------------------------------ */
/* Windows Credential Manager (generic credentials, current user)     */
/* ------------------------------------------------------------------ */

const CREDENTIAL_BLOB_MAX_BYTES: usize = 2560;
const EMAIL_TOKEN_CHUNK_BYTES: usize = 2000;
const EMAIL_TOKEN_CHUNK_LIMIT: usize = 64;
const EMAIL_TOKEN_CHUNK_PREFIX: &str = "__hera_token_chunks_v1__:";
const LEGACY_EMAIL_TOKEN_CHUNK_PREFIX: &str = "__beast_token_chunks_v1__:";

fn email_token_chunk_target(target: &str, generation: usize, index: usize) -> String {
    if generation <= 1 {
        format!("{target}:chunk:{index}")
    } else {
        format!("{target}:chunk:{generation}:{index}")
    }
}

fn split_email_token_chunks(value: &str) -> Option<Vec<&str>> {
    if value.is_empty() {
        return None;
    }
    if value.len() <= CREDENTIAL_BLOB_MAX_BYTES {
        return Some(vec![value]);
    }
    if value.len() > EMAIL_TOKEN_CHUNK_BYTES * EMAIL_TOKEN_CHUNK_LIMIT {
        return None;
    }
    let mut chunks = Vec::new();
    let mut rest = value;
    while !rest.is_empty() {
        let mut end = rest.len().min(EMAIL_TOKEN_CHUNK_BYTES);
        while end > 0 && !rest.is_char_boundary(end) {
            end -= 1;
        }
        if end == 0 {
            return None;
        }
        chunks.push(&rest[..end]);
        rest = &rest[end..];
    }
    Some(chunks)
}

fn email_token_chunk_manifest(generation: usize, count: usize, total: usize) -> String {
    if generation <= 1 {
        format!("{EMAIL_TOKEN_CHUNK_PREFIX}{count}:{total}")
    } else {
        format!("{EMAIL_TOKEN_CHUNK_PREFIX}{generation}:{count}:{total}")
    }
}

fn parse_email_token_chunk_manifest(raw: &str) -> Option<(usize, usize, usize)> {
    let rest = raw
        .strip_prefix(EMAIL_TOKEN_CHUNK_PREFIX)
        .or_else(|| raw.strip_prefix(LEGACY_EMAIL_TOKEN_CHUNK_PREFIX))?;
    let parts: Vec<&str> = rest.split(':').collect();
    match parts.as_slice() {
        [count, total] => Some((1, count.parse().ok()?, total.parse().ok()?)),
        [generation, count, total] => Some((
            generation.parse().ok()?,
            count.parse().ok()?,
            total.parse().ok()?,
        )),
        _ => None,
    }
}

fn is_chunk_manifest(raw: &str) -> bool {
    raw.starts_with(EMAIL_TOKEN_CHUNK_PREFIX) || raw.starts_with(LEGACY_EMAIL_TOKEN_CHUNK_PREFIX)
}

fn legacy_credential_target(target: &str) -> Option<String> {
    target
        .strip_prefix("hera:")
        .map(|rest| format!("beast:{rest}"))
}

#[cfg(windows)]
mod secrets {
    use super::{
        email_token_chunk_manifest, email_token_chunk_target, is_chunk_manifest,
        legacy_credential_target, parse_email_token_chunk_manifest, split_email_token_chunks,
        CREDENTIAL_BLOB_MAX_BYTES, EMAIL_TOKEN_CHUNK_BYTES, EMAIL_TOKEN_CHUNK_LIMIT,
    };
    use std::ffi::c_void;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct CredentialW {
        flags: u32,
        kind: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: FileTime,
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
        fn CredReadW(
            target_name: *const u16,
            credential_type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredDeleteW(target_name: *const u16, credential_type: u32, flags: u32) -> i32;
        fn CredFree(buffer: *mut c_void);
    }

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;
    const ERROR_NOT_FOUND: i32 = 1168;

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn target_for(name: &str) -> Result<String, String> {
        match name {
            "steam-api-key" => Ok("hera:steam-api-key".to_string()),
            "spotify-soloist-key" => Ok("hera:spotify-soloist-key".to_string()),
            "spotify-auth" => Ok("hera:spotify-auth".to_string()),
            _ => Err("That secure store entry is not supported.".to_string()),
        }
    }

    pub fn write(name: &str, value: &str) -> Result<(), String> {
        write_target(&target_for(name)?, value)
    }

    pub fn write_target(target: &str, value: &str) -> Result<(), String> {
        let mut target_wide = wide(target);
        let mut user_wide = wide("hera");
        let mut bytes = value.as_bytes().to_vec();
        if bytes.is_empty() {
            return Err("The secret value is empty.".to_string());
        }
        if bytes.len() > CREDENTIAL_BLOB_MAX_BYTES {
            bytes.fill(0);
            return Err(format!(
                "Windows Credential Manager cannot store a value larger than {CREDENTIAL_BLOB_MAX_BYTES} bytes."
            ));
        }
        let mut credential = CredentialW {
            flags: 0,
            kind: CRED_TYPE_GENERIC,
            target_name: target_wide.as_mut_ptr(),
            comment: std::ptr::null_mut(),
            last_written: FileTime { low: 0, high: 0 },
            credential_blob_size: bytes.len() as u32,
            credential_blob: bytes.as_mut_ptr(),
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: std::ptr::null_mut(),
            target_alias: std::ptr::null_mut(),
            user_name: user_wide.as_mut_ptr(),
        };
        let ok = unsafe { CredWriteW(&mut credential, 0) };
        bytes.fill(0);
        if ok == 0 {
            return Err("Windows Credential Manager could not save the secret.".to_string());
        }
        if let Some(legacy) = legacy_credential_target(target) {
            let _ = remove_target_exact(&legacy);
        }
        Ok(())
    }

    pub fn read(name: &str) -> Result<Option<String>, String> {
        read_target(&target_for(name)?)
    }

    pub fn read_target(target: &str) -> Result<Option<String>, String> {
        if let Some(value) = read_target_exact(target)? {
            return Ok(Some(value));
        }
        let Some(legacy) = legacy_credential_target(target) else {
            return Ok(None);
        };
        read_target_exact(&legacy)
    }

    fn read_target_exact(target: &str) -> Result<Option<String>, String> {
        let target_wide = wide(target);
        let mut credential: *mut CredentialW = std::ptr::null_mut();
        let ok = unsafe { CredReadW(target_wide.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
        if ok == 0 {
            let code = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
            if code == ERROR_NOT_FOUND {
                return Ok(None);
            }
            return Err("Windows Credential Manager could not read the saved secret.".to_string());
        }
        if credential.is_null() {
            return Ok(None);
        }
        let result = unsafe {
            let item = &*credential;
            let slice = if item.credential_blob.is_null() || item.credential_blob_size == 0 {
                &[]
            } else {
                std::slice::from_raw_parts(item.credential_blob, item.credential_blob_size as usize)
            };
            let value = String::from_utf8_lossy(slice).to_string();
            CredFree(credential as *mut c_void);
            value
        };
        Ok(Some(result))
    }

    pub fn remove(name: &str) -> Result<(), String> {
        remove_target(&target_for(name)?)
    }

    pub fn remove_target(target: &str) -> Result<(), String> {
        remove_target_exact(target)?;
        if let Some(legacy) = legacy_credential_target(target) {
            remove_target_exact(&legacy)?;
        }
        Ok(())
    }

    fn remove_target_exact(target: &str) -> Result<(), String> {
        let target_wide = wide(target);
        let ok = unsafe { CredDeleteW(target_wide.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok == 0 {
            let code = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
            if code != ERROR_NOT_FOUND {
                return Err("Windows Credential Manager could not remove the saved secret.".to_string());
            }
        }
        Ok(())
    }

    fn chunk_read_error() -> String {
        "Windows Credential Manager could not read the saved email connection.".to_string()
    }

    fn clear_email_token_chunks(target: &str, generation: usize, start: usize) -> Result<(), String> {
        let mut index = start;
        while index < EMAIL_TOKEN_CHUNK_LIMIT {
            let chunk_target = email_token_chunk_target(target, generation, index);
            if read_target(&chunk_target)?.is_none() {
                break;
            }
            remove_target(&chunk_target)?;
            index += 1;
        }
        Ok(())
    }

    fn remove_email_token_generation(
        target: &str,
        generation: usize,
        count: usize,
    ) -> Result<(), String> {
        let bounded = count.min(EMAIL_TOKEN_CHUNK_LIMIT);
        for index in 0..bounded {
            remove_target(&email_token_chunk_target(target, generation, index))?;
        }
        clear_email_token_chunks(target, generation, bounded)
    }

    fn previous_email_token_manifest(target: &str) -> Result<Option<(usize, usize, usize)>, String> {
        let Some(raw) = read_target(target)? else {
            return Ok(None);
        };
        if !is_chunk_manifest(&raw) {
            return Ok(None);
        }
        parse_email_token_chunk_manifest(&raw).map(Some).ok_or_else(chunk_read_error)
    }

    pub fn write_email_token(target: &str, value: &str) -> Result<(), String> {
        let Some(chunks) = split_email_token_chunks(value) else {
            return Err(
                "The saved email connection is too large for Windows Credential Manager.".to_string(),
            );
        };
        let previous = previous_email_token_manifest(target)?;
        if chunks.len() == 1 {
            write_target(target, value)?;
            if let Some((generation, count, _)) = previous {
                remove_email_token_generation(target, generation, count)?;
            }
            clear_email_token_chunks(target, 1, 0)?;
            return Ok(());
        }
        let generation = previous
            .map(|(old_generation, _, _)| old_generation.saturating_add(1).max(1))
            .unwrap_or(1);
        for (index, chunk) in chunks.iter().enumerate() {
            write_target(&email_token_chunk_target(target, generation, index), chunk)?;
        }
        let manifest = email_token_chunk_manifest(generation, chunks.len(), value.len());
        write_target(target, &manifest)?;
        if let Some((old_generation, old_count, _)) = previous {
            remove_email_token_generation(target, old_generation, old_count)?;
        }
        clear_email_token_chunks(target, generation, chunks.len())?;
        Ok(())
    }

    pub fn read_email_token(target: &str) -> Result<Option<String>, String> {
        let Some(raw) = read_target(target)? else {
            return Ok(None);
        };
        if is_chunk_manifest(&raw) {
            let Some((generation, count, total)) = parse_email_token_chunk_manifest(&raw) else {
                return Err(chunk_read_error());
            };
            if generation == 0
                || count == 0
                || count > EMAIL_TOKEN_CHUNK_LIMIT
                || total > EMAIL_TOKEN_CHUNK_BYTES * EMAIL_TOKEN_CHUNK_LIMIT
            {
                return Err(chunk_read_error());
            }
            let mut value = String::with_capacity(total);
            for index in 0..count {
                let Some(chunk) = read_target(&email_token_chunk_target(target, generation, index))?
                else {
                    return Err(chunk_read_error());
                };
                value.push_str(&chunk);
            }
            if value.len() != total {
                return Err(chunk_read_error());
            }
            return Ok(Some(value));
        }
        Ok(Some(raw))
    }

    pub fn remove_email_token(target: &str) -> Result<(), String> {
        let previous = previous_email_token_manifest(target)?;
        remove_target(target)?;
        if let Some((generation, count, _)) = previous {
            remove_email_token_generation(target, generation, count)?;
        }
        clear_email_token_chunks(target, 1, 0)?;
        Ok(())
    }
}

/// Generic webview-accessible secret commands are limited to the Steam key.
/// Spotify credentials are handled only by dedicated Rust commands and never returned to the page.
fn ui_secret_allowed(name: &str) -> bool {
    name == "steam-api-key"
}

#[cfg(test)]
mod tests {
    use super::{
        email_token_chunk_manifest, email_token_chunk_target, legacy_credential_target,
        parse_email_token_chunk_manifest, split_email_token_chunks, ui_secret_allowed,
        CREDENTIAL_BLOB_MAX_BYTES, EMAIL_TOKEN_CHUNK_BYTES, EMAIL_TOKEN_CHUNK_LIMIT,
    };

    #[test]
    fn generic_secret_commands_only_allow_the_steam_key() {
        assert!(ui_secret_allowed("steam-api-key"));
        assert!(!ui_secret_allowed("spotify-auth"));
        assert!(!ui_secret_allowed("spotify-soloist-key"));
        assert!(!ui_secret_allowed("anything-else"));
    }

    #[test]
    fn email_tokens_split_into_utf8_safe_credential_chunks() {
        let small = "x".repeat(CREDENTIAL_BLOB_MAX_BYTES);
        assert_eq!(split_email_token_chunks(&small).unwrap().len(), 1);
        let large = format!("{}{}", "a".repeat(EMAIL_TOKEN_CHUNK_BYTES), "é".repeat(3000));
        let chunks = split_email_token_chunks(&large).unwrap();
        assert!(chunks.len() > 1);
        assert!(chunks.iter().all(|chunk| chunk.len() <= EMAIL_TOKEN_CHUNK_BYTES));
        assert_eq!(chunks.join(""), large);
        let first_manifest = email_token_chunk_manifest(1, chunks.len(), large.len());
        assert_eq!(parse_email_token_chunk_manifest(&first_manifest), Some((1, chunks.len(), large.len())));
        let next_manifest = email_token_chunk_manifest(2, chunks.len(), large.len());
        assert_eq!(parse_email_token_chunk_manifest(&next_manifest), Some((2, chunks.len(), large.len())));
        assert!(split_email_token_chunks(&"x".repeat(EMAIL_TOKEN_CHUNK_BYTES * EMAIL_TOKEN_CHUNK_LIMIT + 1)).is_none());
        assert!(split_email_token_chunks("").is_none());
        assert_eq!(email_token_chunk_target("hera:email:test", 1, 2), "hera:email:test:chunk:2");
        assert_eq!(email_token_chunk_target("hera:email:test", 2, 0), "hera:email:test:chunk:2:0");
        assert_eq!(
            parse_email_token_chunk_manifest("__beast_token_chunks_v1__:3:12"),
            Some((1, 3, 12))
        );
        assert_eq!(
            parse_email_token_chunk_manifest("__beast_token_chunks_v1__:2:3:12"),
            Some((2, 3, 12))
        );
    }

    #[test]
    fn legacy_credential_targets_map_to_old_prefix() {
        assert_eq!(
            legacy_credential_target("hera:email:abc"),
            Some("beast:email:abc".to_string())
        );
        assert_eq!(
            legacy_credential_target("hera:email:google-client-secret"),
            Some("beast:email:google-client-secret".to_string())
        );
        assert_eq!(legacy_credential_target("beast:steam-api-key"), None);
    }
}

#[tauri::command]
pub fn secret_set(name: String, value: String) -> Result<(), String> {
    if !ui_secret_allowed(&name) {
        return Err("That secure store entry is not accessible from here.".to_string());
    }
    #[cfg(windows)]
    {
        secrets::write(&name, &value)
    }
    #[cfg(not(windows))]
    {
        let _ = (name, value);
        Err("The secure store is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn secret_get(name: String) -> Result<Option<String>, String> {
    if !ui_secret_allowed(&name) {
        return Err("That secure store entry is not accessible from here.".to_string());
    }
    #[cfg(windows)]
    {
        secrets::read(&name)
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Err("The secure store is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn secret_delete(name: String) -> Result<(), String> {
    if !ui_secret_allowed(&name) {
        return Err("That secure store entry is not accessible from here.".to_string());
    }
    #[cfg(windows)]
    {
        secrets::remove(&name)
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Err("The secure store is available on Windows.".to_string())
    }
}

/// Rust-only secure store helpers. Values are never logged or returned through generic webview commands.
pub(crate) fn secure_set(name: &str, value: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        secrets::write(name, value)
    }
    #[cfg(not(windows))]
    {
        let _ = (name, value);
        Err("The secure store is available on Windows.".to_string())
    }
}

pub(crate) fn secure_get(name: &str) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        secrets::read(name)
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Err("The secure store is available on Windows.".to_string())
    }
}

pub(crate) fn secure_delete(name: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        secrets::remove(name)
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Err("The secure store is available on Windows.".to_string())
    }
}

fn email_secret_target(account_id: &str) -> Result<String, String> {
    if !(8..=64).contains(&account_id.len())
        || !account_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("The email account reference is not valid.".to_string());
    }
    Ok(format!("hera:email:{account_id}"))
}

/// Email tokens are only reachable through the dedicated Email commands in email.rs.
pub(crate) fn secure_email_token_set(account_id: &str, value: &str) -> Result<(), String> {
    let target = email_secret_target(account_id)?;
    #[cfg(windows)]
    {
        secrets::write_email_token(&target, value)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, value);
        Err("Windows Credential Manager is available on Windows.".to_string())
    }
}

pub(crate) fn secure_email_token_get(account_id: &str) -> Result<Option<String>, String> {
    let target = email_secret_target(account_id)?;
    #[cfg(windows)]
    {
        secrets::read_email_token(&target)
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Windows Credential Manager is available on Windows.".to_string())
    }
}

pub(crate) fn secure_email_token_delete(account_id: &str) -> Result<(), String> {
    let target = email_secret_target(account_id)?;
    #[cfg(windows)]
    {
        secrets::remove_email_token(&target)
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Windows Credential Manager is available on Windows.".to_string())
    }
}

const EMAIL_GOOGLE_SECRET_TARGET: &str = "hera:email:google-client-secret";

/// Optional Google Desktop client secret. It is only reachable through the dedicated Email commands.
pub(crate) fn secure_email_google_secret_set(value: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        secrets::write_target(EMAIL_GOOGLE_SECRET_TARGET, value)
    }
    #[cfg(not(windows))]
    {
        let _ = value;
        Err("Windows Credential Manager is available on Windows.".to_string())
    }
}

pub(crate) fn secure_email_google_secret_get() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        secrets::read_target(EMAIL_GOOGLE_SECRET_TARGET)
    }
    #[cfg(not(windows))]
    {
        Err("Windows Credential Manager is available on Windows.".to_string())
    }
}

pub(crate) fn secure_email_google_secret_delete() -> Result<(), String> {
    #[cfg(windows)]
    {
        secrets::remove_target(EMAIL_GOOGLE_SECRET_TARGET)
    }
    #[cfg(not(windows))]
    {
        Err("Windows Credential Manager is available on Windows.".to_string())
    }
}

/* ------------------------------------------------------------------ */
/* Windows Core Audio (WASAPI) volume and mute                         */
/* ------------------------------------------------------------------ */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    id: String,
    name: String,
    direction: String,
    volume: f32,
    muted: bool,
    is_default: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSessionInfo {
    id: String,
    name: String,
    process_id: u32,
    volume: f32,
    muted: bool,
}

#[cfg(windows)]
mod audio {
    use super::{AudioDeviceInfo, AudioSessionInfo};
    use std::collections::HashSet;
    use windows::core::{Interface, PCWSTR, PWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, eRender, AudioSessionStateActive, AudioSessionStateExpired,
        IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    fn init_com() -> ComGuard {
        let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
        ComGuard(initialized)
    }

    fn enumerator() -> Result<IMMDeviceEnumerator, String> {
        unsafe {
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|error| format!("Windows audio is unavailable: {error}"))
        }
    }

    fn device_id(device: &IMMDevice) -> String {
        unsafe {
            match device.GetId() {
                Ok(value) => {
                    let text = value.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(value.0 as *const _));
                    text
                }
                Err(_) => String::new(),
            }
        }
    }

    fn friendly_name(device: &IMMDevice) -> String {
        unsafe {
            let Ok(store) = device.OpenPropertyStore(STGM_READ) else {
                return String::new();
            };
            let Ok(value) = store.GetValue(&PKEY_Device_FriendlyName) else {
                return String::new();
            };
            match PropVariantToStringAlloc(&value as *const _) {
                Ok(text) => {
                    let name = text.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(text.0 as *const _));
                    name
                }
                Err(_) => String::new(),
            }
        }
    }

    fn endpoint_volume(device: &IMMDevice) -> Result<IAudioEndpointVolume, String> {
        unsafe {
            device
                .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
                .map_err(|error| format!("Could not control this audio device: {error}"))
        }
    }

    fn default_id(enumerator: &IMMDeviceEnumerator, flow: windows::Win32::Media::Audio::EDataFlow) -> String {
        unsafe {
            match enumerator.GetDefaultAudioEndpoint(flow, eConsole) {
                Ok(device) => device_id(&device),
                Err(_) => String::new(),
            }
        }
    }

    fn list_for(
        enumerator: &IMMDeviceEnumerator,
        flow: windows::Win32::Media::Audio::EDataFlow,
        direction: &str,
    ) -> Vec<AudioDeviceInfo> {
        let mut out = Vec::new();
        let default_id = default_id(enumerator, flow);
        let Ok(collection) = (unsafe { enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) }) else {
            return out;
        };
        let count = unsafe { collection.GetCount() }.unwrap_or(0);
        for index in 0..count {
            let Ok(device) = (unsafe { collection.Item(index) }) else {
                continue;
            };
            let id = device_id(&device);
            if id.is_empty() {
                continue;
            }
            let name = friendly_name(&device);
            let mut volume = 0.0f32;
            let mut muted = false;
            if let Ok(endpoint) = endpoint_volume(&device) {
                volume = unsafe { endpoint.GetMasterVolumeLevelScalar() }.unwrap_or(0.0);
                muted = unsafe { endpoint.GetMute() }.map(|value| value.as_bool()).unwrap_or(false);
            }
            out.push(AudioDeviceInfo {
                is_default: !default_id.is_empty() && default_id == id,
                id,
                name: if name.is_empty() {
                    "Audio device".to_string()
                } else {
                    name
                },
                direction: direction.to_string(),
                volume,
                muted,
            });
        }
        out
    }

    pub fn list() -> Result<Vec<AudioDeviceInfo>, String> {
        let _com = init_com();
        let enumerator = enumerator()?;
        let mut devices = list_for(&enumerator, eRender, "render");
        devices.extend(list_for(&enumerator, eCapture, "capture"));
        Ok(devices)
    }

    fn find_device(enumerator: &IMMDeviceEnumerator, id: &str) -> Result<IMMDevice, String> {
        let id_wide = wide(id);
        unsafe {
            enumerator
                .GetDevice(PCWSTR(id_wide.as_ptr()))
                .map_err(|_| "That audio device is no longer connected.".to_string())
        }
    }

    pub fn set_volume(id: &str, volume: f32) -> Result<(), String> {
        let _com = init_com();
        let enumerator = enumerator()?;
        let device = find_device(&enumerator, id)?;
        let endpoint = endpoint_volume(&device)?;
        let clamped = volume.clamp(0.0, 1.0);
        unsafe {
            endpoint
                .SetMasterVolumeLevelScalar(clamped, std::ptr::null())
                .map_err(|error| format!("Windows did not change the volume: {error}"))
        }
    }

    pub fn set_mute(id: &str, muted: bool) -> Result<(), String> {
        let _com = init_com();
        let enumerator = enumerator()?;
        let device = find_device(&enumerator, id)?;
        let endpoint = endpoint_volume(&device)?;
        unsafe {
            endpoint
                .SetMute(muted, std::ptr::null())
                .map_err(|error| format!("Windows did not change mute: {error}"))
        }
    }

    fn pwstr_text(pointer: PWSTR) -> String {
        if pointer.is_null() {
            return String::new();
        }
        let text = unsafe { pointer.to_string().unwrap_or_default() };
        unsafe { CoTaskMemFree(Some(pointer.0 as *const _)) };
        text
    }

    fn process_name(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buffer = [0u16; 1024];
            let mut length = buffer.len() as u32;
            let result = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &mut length,
            );
            let _ = CloseHandle(handle);
            result.ok()?;
            if length == 0 {
                return None;
            }
            let path = String::from_utf16_lossy(&buffer[..length as usize]);
            let name = path.rsplit(['\\', '/']).next().unwrap_or("").trim();
            if name.is_empty() {
                None
            } else {
                Some(name.to_string())
            }
        }
    }

    fn session_display_name(control: &IAudioSessionControl2, is_system: bool, pid: u32) -> String {
        let raw = unsafe { control.GetDisplayName().map(pwstr_text).unwrap_or_default() };
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('@') {
            return trimmed.to_string();
        }
        if is_system {
            return "System sounds".to_string();
        }
        if let Some(name) = process_name(pid) {
            return name;
        }
        if pid > 0 {
            return format!("App (PID {pid})");
        }
        if trimmed.is_empty() {
            "App audio".to_string()
        } else {
            trimmed.trim_start_matches('@').to_string()
        }
    }

    fn session_key(control: &IAudioSessionControl2, pid: u32, name: &str, is_system: bool) -> String {
        let instance = unsafe {
            control
                .GetSessionInstanceIdentifier()
                .map(pwstr_text)
                .unwrap_or_default()
        };
        let raw = if !instance.trim().is_empty() {
            instance.trim().to_string()
        } else if is_system {
            "system-sounds".to_string()
        } else if pid > 0 {
            format!("pid:{pid}:{name}")
        } else {
            format!("session:{name}")
        };
        raw.chars().take(400).collect()
    }

    fn default_render_device(enumerator: &IMMDeviceEnumerator) -> Result<IMMDevice, String> {
        unsafe {
            enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|_| "Windows did not report an active playback device for app volume.".to_string())
        }
    }

    fn session_manager(device: &IMMDevice) -> Result<IAudioSessionManager2, String> {
        unsafe {
            device
                .Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
                .map_err(|error| format!("Could not read app audio sessions: {error}"))
        }
    }

    pub fn list_sessions() -> Result<Vec<AudioSessionInfo>, String> {
        let _com = init_com();
        let enumerator = enumerator()?;
        let device = default_render_device(&enumerator)?;
        let manager = session_manager(&device)?;
        let sessions = unsafe {
            manager
                .GetSessionEnumerator()
                .map_err(|error| format!("Could not read app audio sessions: {error}"))?
        };
        let count = unsafe { sessions.GetCount() }.unwrap_or(0);
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for index in 0..count {
            let Ok(control) = (unsafe { sessions.GetSession(index) }) else {
                continue;
            };
            let state = unsafe { control.GetState() }.unwrap_or(AudioSessionStateActive);
            if state == AudioSessionStateExpired {
                continue;
            }
            let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                continue;
            };
            let pid = unsafe { control2.GetProcessId() }.unwrap_or(0);
            let is_system = unsafe { control2.IsSystemSoundsSession() }.0 == 0;
            let name = session_display_name(&control2, is_system, pid);
            let id = session_key(&control2, pid, &name, is_system);
            if id.is_empty() || !seen.insert(id.clone()) {
                continue;
            }
            let Ok(volume) = control2.cast::<ISimpleAudioVolume>() else {
                continue;
            };
            let level = unsafe { volume.GetMasterVolume() }.unwrap_or(0.0).clamp(0.0, 1.0);
            let muted = unsafe { volume.GetMute() }.map(|value| value.as_bool()).unwrap_or(false);
            out.push(AudioSessionInfo {
                id,
                name,
                process_id: pid,
                volume: level,
                muted,
            });
        }
        out.sort_by(|left, right| {
            left.name
                .to_lowercase()
                .cmp(&right.name.to_lowercase())
                .then(left.process_id.cmp(&right.process_id))
        });
        Ok(out)
    }

    fn with_session<T>(
        id: &str,
        action: impl FnOnce(&ISimpleAudioVolume) -> Result<T, String>,
    ) -> Result<T, String> {
        let _com = init_com();
        let enumerator = enumerator()?;
        let device = default_render_device(&enumerator)?;
        let manager = session_manager(&device)?;
        let sessions = unsafe {
            manager
                .GetSessionEnumerator()
                .map_err(|error| format!("Could not read app audio sessions: {error}"))?
        };
        let count = unsafe { sessions.GetCount() }.unwrap_or(0);
        for index in 0..count {
            let Ok(control) = (unsafe { sessions.GetSession(index) }) else {
                continue;
            };
            let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                continue;
            };
            let pid = unsafe { control2.GetProcessId() }.unwrap_or(0);
            let is_system = unsafe { control2.IsSystemSoundsSession() }.0 == 0;
            let name = session_display_name(&control2, is_system, pid);
            let key = session_key(&control2, pid, &name, is_system);
            if key != id {
                continue;
            }
            let volume = control2.cast::<ISimpleAudioVolume>().map_err(|_| {
                "This app audio session does not support volume control.".to_string()
            })?;
            return action(&volume);
        }
        Err("That app audio session has ended. Refresh app levels and try again.".to_string())
    }

    pub fn set_session_volume(id: &str, volume: f32) -> Result<(), String> {
        let clamped = volume.clamp(0.0, 1.0);
        with_session(id, |session| unsafe {
            session
                .SetMasterVolume(clamped, std::ptr::null())
                .map_err(|error| format!("Windows did not change the app volume: {error}"))
        })
    }

    pub fn set_session_mute(id: &str, muted: bool) -> Result<(), String> {
        with_session(id, |session| unsafe {
            session
                .SetMute(muted, std::ptr::null())
                .map_err(|error| format!("Windows did not change app mute: {error}"))
        })
    }
}

#[tauri::command]
pub fn audio_list_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    #[cfg(windows)]
    {
        audio::list()
    }
    #[cfg(not(windows))]
    {
        Err("Audio device control is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn audio_set_volume(id: String, volume: f32) -> Result<(), String> {
    #[cfg(windows)]
    {
        audio::set_volume(&id, volume)
    }
    #[cfg(not(windows))]
    {
        let _ = (id, volume);
        Err("Audio device control is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn audio_set_mute(id: String, muted: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        audio::set_mute(&id, muted)
    }
    #[cfg(not(windows))]
    {
        let _ = (id, muted);
        Err("Audio device control is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn audio_list_sessions() -> Result<Vec<AudioSessionInfo>, String> {
    #[cfg(windows)]
    {
        audio::list_sessions()
    }
    #[cfg(not(windows))]
    {
        Err("Per-app volume is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn audio_set_session_volume(id: String, volume: f32) -> Result<(), String> {
    #[cfg(windows)]
    {
        audio::set_session_volume(&id, volume)
    }
    #[cfg(not(windows))]
    {
        let _ = (id, volume);
        Err("Per-app volume is available on Windows.".to_string())
    }
}

#[tauri::command]
pub fn audio_set_session_mute(id: String, muted: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        audio::set_session_mute(&id, muted)
    }
    #[cfg(not(windows))]
    {
        let _ = (id, muted);
        Err("Per-app volume is available on Windows.".to_string())
    }
}

fn hub_profile_snapshot(
    data_dir: &std::path::Path,
    profile_id: &str,
) -> Result<(String, Vec<serde_json::Value>), String> {
    let raw = std::fs::read_to_string(data_dir.join("hub.json"))
        .map_err(|_| "Could not read saved audio profiles.".to_string())?;
    let value: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|_| "Saved audio profiles could not be read.".to_string())?;
    let profile = value
        .get("deviceProfiles")
        .and_then(|entries| entries.as_array())
        .and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry.get("id").and_then(|id| id.as_str()) == Some(profile_id))
        })
        .ok_or_else(|| "That audio profile no longer exists.".to_string())?;
    let name = profile
        .get("name")
        .and_then(|name| name.as_str())
        .unwrap_or("Audio profile")
        .to_string();
    let snapshots = profile
        .get("audio")
        .and_then(|audio| audio.as_array())
        .cloned()
        .unwrap_or_default();
    Ok((name, snapshots))
}

pub fn audio_profile_name(data_dir: &std::path::Path, profile_id: &str) -> Option<String> {
    hub_profile_snapshot(data_dir, profile_id)
        .ok()
        .map(|(name, _)| name)
}

/// Apply a saved audio profile across connected endpoints. Used by the desktop
/// profile shortcut so it works even when the main window is hidden in the tray.
pub fn apply_audio_profile_snapshot(
    data_dir: &std::path::Path,
    profile_id: &str,
) -> Result<serde_json::Value, String> {
    let (profile_name, snapshots) = hub_profile_snapshot(data_dir, profile_id)?;
    #[cfg(windows)]
    {
        let mut applied = 0u32;
        let mut skipped = 0u32;
        let mut failures: Vec<String> = Vec::new();
        for snapshot in &snapshots {
            let endpoint_id = snapshot
                .get("endpointId")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            if endpoint_id.is_empty() {
                skipped += 1;
                continue;
            }
            let volume = snapshot
                .get("volume")
                .and_then(|value| value.as_f64())
                .map(|value| value as f32);
            let muted = snapshot.get("muted").and_then(|value| value.as_bool());
            let mut changed = false;
            let mut missing = false;
            if let Some(level) = volume {
                match audio::set_volume(endpoint_id, level) {
                    Ok(()) => changed = true,
                    Err(error) if error.contains("no longer connected") => missing = true,
                    Err(error) => failures.push(error),
                }
            }
            if !missing {
                if let Some(mute) = muted {
                    match audio::set_mute(endpoint_id, mute) {
                        Ok(()) => changed = true,
                        Err(error) if error.contains("no longer connected") => missing = true,
                        Err(error) => failures.push(error),
                    }
                }
            }
            if missing {
                skipped += 1;
            } else if changed {
                applied += 1;
            }
        }
        Ok(serde_json::json!({
            "ok": failures.is_empty(),
            "profileId": profile_id,
            "profileName": profile_name,
            "applied": applied,
            "skipped": skipped,
            "failures": failures,
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = (&profile_name, &snapshots);
        Err("Audio profile shortcuts work in the Windows desktop app.".to_string())
    }
}
