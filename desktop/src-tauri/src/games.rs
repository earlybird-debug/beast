use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSuggestion {
    pub id: String,
    pub name: String,
    pub target: String,
    pub source: String,
    pub icon: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameScanResult {
    pub suggestions: Vec<GameSuggestion>,
    pub cancelled: bool,
}

const MAX_SUGGESTIONS: usize = 160;
const MAX_START_MENU: usize = 80;

fn cancelled(flag: &AtomicBool) -> bool {
    flag.load(Ordering::SeqCst)
}

fn stable_id(source: &str, target: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in format!("{source}|{target}").bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("found-{hash:016x}")
}

fn push_suggestion(
    out: &mut Vec<GameSuggestion>,
    seen: &mut HashSet<String>,
    name: &str,
    target: &str,
    source: &str,
    icon_path: Option<&Path>,
) {
    let name = name.trim();
    let target = target.trim();
    if name.is_empty() || target.is_empty() || out.len() >= MAX_SUGGESTIONS {
        return;
    }
    let key = target.replace('/', "\\").to_ascii_lowercase();
    if !seen.insert(key) {
        return;
    }
    let icon = icon_path.and_then(icon_data_url);
    out.push(GameSuggestion {
        id: stable_id(source, target),
        name: name.chars().take(80).collect(),
        target: target.to_string(),
        source: source.to_string(),
        icon,
    });
}

#[cfg(windows)]
fn quoted_values(line: &str) -> Vec<String> {
    let mut values = Vec::new();
    let mut current = String::new();
    let mut in_quote = false;
    let mut escape = false;
    for ch in line.chars() {
        if in_quote {
            if escape {
                current.push(ch);
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                values.push(std::mem::take(&mut current));
                in_quote = false;
            } else {
                current.push(ch);
            }
        } else if ch == '"' {
            in_quote = true;
            current.clear();
        }
    }
    values
}

#[cfg(windows)]
fn vdf_pairs(text: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for line in text.lines() {
        let values = quoted_values(line);
        if values.len() >= 2 {
            pairs.push((values[0].clone(), values[1].clone()));
        }
    }
    pairs
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn registry_string(subkey: &str, value_name: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::WIN32_ERROR;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    let subkey_wide = wide(subkey);
    let value_wide = wide(value_name);
    let mut size = 0u32;
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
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

#[cfg(windows)]
fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

#[cfg(windows)]
fn steam_install_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(value) = registry_string("Software\\Valve\\Steam", "SteamPath") {
        roots.push(PathBuf::from(value.replace('/', "\\")));
    }
    if let Some(base) = env_path("PROGRAMFILES(X86)") {
        roots.push(base.join("Steam"));
    }
    if let Some(base) = env_path("PROGRAMFILES") {
        roots.push(base.join("Steam"));
    }
    if let Some(base) = env_path("LOCALAPPDATA") {
        roots.push(base.join("Programs").join("Steam"));
    }
    let mut seen = HashSet::new();
    roots.retain(|path| {
        let key = path.to_string_lossy().to_ascii_lowercase();
        seen.insert(key) && path.is_dir()
    });
    roots
}

#[cfg(windows)]
fn steam_libraries(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut libraries = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |path: PathBuf| {
        let key = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        if path.is_dir() && seen.insert(key) {
            libraries.push(path);
        }
    };
    for root in roots {
        add(root.clone());
        let steamapps = if root
            .file_name()
            .map(|name| name.to_string_lossy().eq_ignore_ascii_case("steamapps"))
            .unwrap_or(false)
        {
            root.clone()
        } else {
            root.join("steamapps")
        };
        add(steamapps.clone());
        for vdf in [
            steamapps.join("libraryfolders.vdf"),
            root.join("config").join("libraryfolders.vdf"),
            root.join("steamapps").join("libraryfolders.vdf"),
        ] {
            let Ok(text) = fs::read_to_string(&vdf) else {
                continue;
            };
            for (key, value) in vdf_pairs(&text) {
                let is_path_line = key.eq_ignore_ascii_case("path");
                let is_legacy_numeric = key.chars().all(|ch| ch.is_ascii_digit())
                    && (value.contains('\\') || value.contains('/') || value.contains(':'));
                if is_path_line || is_legacy_numeric {
                    add(PathBuf::from(value));
                }
            }
        }
    }
    libraries
}

#[cfg(windows)]
fn looks_like_helper_exe(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    [
        "unins",
        "uninstall",
        "redist",
        "vcredist",
        "dxsetup",
        "directx",
        "setup",
        "install",
        "repair",
        "crash",
        "updater",
        "update",
        "helper",
        "report",
        "config",
    ]
    .iter()
    .any(|part| lower.contains(part))
}

#[cfg(windows)]
fn choose_exe(install_dir: &Path, display_name: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let collect = |dir: &Path, out: &mut Vec<PathBuf>| {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten().take(220) {
            let path = entry.path();
            if path.is_file()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| ext.eq_ignore_ascii_case("exe"))
                    .unwrap_or(false)
            {
                out.push(path);
            }
        }
    };
    collect(install_dir, &mut candidates);
    if candidates.is_empty() {
        if let Ok(entries) = fs::read_dir(install_dir) {
            for entry in entries.flatten().take(24) {
                let path = entry.path();
                if path.is_dir() {
                    collect(&path, &mut candidates);
                    if candidates.len() >= 12 {
                        break;
                    }
                }
            }
        }
    }
    let tokens: Vec<String> = display_name
        .to_ascii_lowercase()
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|token| token.len() >= 3)
        .map(|token| token.to_string())
        .collect();
    candidates.sort_by_key(|path| {
        let stem = path
            .file_stem()
            .map(|value| value.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let helper = path
            .file_name()
            .map(|value| looks_like_helper_exe(&value.to_string_lossy()))
            .unwrap_or(false);
        let token_match = tokens.iter().any(|token| stem.contains(token));
        (helper, !token_match, stem.len())
    });
    candidates.into_iter().next()
}

#[cfg(windows)]
fn scan_steam(
    cancel: &AtomicBool,
    out: &mut Vec<GameSuggestion>,
    seen: &mut HashSet<String>,
) {
    let roots = steam_install_roots();
    for library in steam_libraries(&roots) {
        if cancelled(cancel) || out.len() >= MAX_SUGGESTIONS {
            return;
        }
        let apps_dir = if library
            .file_name()
            .map(|name| name.to_string_lossy().eq_ignore_ascii_case("steamapps"))
            .unwrap_or(false)
        {
            library.clone()
        } else {
            library.join("steamapps")
        };
        let Ok(entries) = fs::read_dir(&apps_dir) else {
            continue;
        };
        let mut manifests: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.is_file()
                    && path
                        .file_name()
                        .map(|name| {
                            let lower = name.to_string_lossy().to_ascii_lowercase();
                            lower.starts_with("appmanifest_") && lower.ends_with(".acf")
                        })
                        .unwrap_or(false)
            })
            .collect();
        manifests.sort();
        for manifest in manifests {
            if cancelled(cancel) || out.len() >= MAX_SUGGESTIONS {
                return;
            }
            let Ok(text) = fs::read_to_string(&manifest) else {
                continue;
            };
            let pairs = vdf_pairs(&text);
            let get = |key: &str| {
                pairs
                    .iter()
                    .find(|(name, _)| name.eq_ignore_ascii_case(key))
                    .map(|(_, value)| value.clone())
            };
            let Some(appid) = get("appid") else {
                continue;
            };
            if appid.trim().is_empty() || !appid.chars().all(|ch| ch.is_ascii_digit()) {
                continue;
            }
            let name = get("name").unwrap_or_default();
            let install_dir = get("installdir").unwrap_or_default();
            if name.trim().is_empty() || install_dir.trim().is_empty() {
                continue;
            }
            let name_lower = name.to_ascii_lowercase();
            if ["redistributable", "steam linux runtime", "steamvr", "proton"]
                .iter()
                .any(|part| name_lower.contains(part))
            {
                continue;
            }
            let target = format!("steam://rungameid/{}", appid.trim());
            if seen.contains(&target.to_ascii_lowercase()) {
                continue;
            }
            let exe = choose_exe(&apps_dir.join("common").join(&install_dir), &name);
            push_suggestion(out, seen, &name, &target, "Steam", exe.as_deref());
        }
    }
}

#[cfg(windows)]
fn scan_epic(cancel: &AtomicBool, out: &mut Vec<GameSuggestion>, seen: &mut HashSet<String>) {
    let Some(program_data) = env_path("PROGRAMDATA") else {
        return;
    };
    let manifest_dir = program_data
        .join("Epic")
        .join("EpicGamesLauncher")
        .join("Data")
        .join("Manifests");
    let Ok(entries) = fs::read_dir(&manifest_dir) else {
        return;
    };
    let mut manifests: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| ext.eq_ignore_ascii_case("item"))
                    .unwrap_or(false)
        })
        .collect();
    manifests.sort();
    for manifest in manifests {
        if cancelled(cancel) || out.len() >= MAX_SUGGESTIONS {
            return;
        }
        let Ok(text) = fs::read_to_string(&manifest) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        if value.get("bIsIncompleteInstall").and_then(|item| item.as_bool()) == Some(true) {
            continue;
        }
        let name = value
            .get("DisplayName")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .trim();
        let install_location = value
            .get("InstallLocation")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .trim();
        let launch_executable = value
            .get("LaunchExecutable")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .trim();
        if name.is_empty() || install_location.is_empty() {
            continue;
        }
        let install_path = PathBuf::from(install_location);
        if !install_path.is_dir() {
            continue;
        }
        let exe_path = install_path.join(launch_executable.replace('/', "\\"));
        let (target, icon_path) = if !launch_executable.is_empty() && exe_path.is_file() {
            (exe_path.to_string_lossy().to_string(), Some(exe_path))
        } else {
            let namespace = value
                .get("CatalogNamespace")
                .and_then(|item| item.as_str())
                .unwrap_or("");
            let item_id = value
                .get("CatalogItemId")
                .and_then(|item| item.as_str())
                .unwrap_or("");
            let app_name = value
                .get("AppName")
                .and_then(|item| item.as_str())
                .unwrap_or("");
            if namespace.is_empty() || item_id.is_empty() || app_name.is_empty() {
                continue;
            }
            (
                format!(
                    "com.epicgames.launcher://apps/{}%3A{}%3A{}?action=launch&silent=true",
                    namespace, item_id, app_name
                ),
                choose_exe(&install_path, name),
            )
        };
        push_suggestion(out, seen, name, &target, "Epic Games", icon_path.as_deref());
    }
}

#[cfg(windows)]
fn collect_lnk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= 400 {
            return;
        }
        let path = entry.path();
        if path.is_dir() && depth > 0 {
            collect_lnk(&path, depth - 1, out);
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
fn resolve_lnk(shortcut: &Path) -> Option<PathBuf> {
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

    unsafe {
        let link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        let shortcut_wide = wide(&shortcut.to_string_lossy());
        persist
            .Load(PCWSTR(shortcut_wide.as_ptr()), STGM(0))
            .ok()?;
        let mut target_buf = [0u16; 1024];
        link.GetPath(&mut target_buf, std::ptr::null_mut(), 0)
            .ok()?;
        let end = target_buf
            .iter()
            .position(|&ch| ch == 0)
            .unwrap_or(target_buf.len());
        let target = String::from_utf16_lossy(&target_buf[..end]);
        let target = target.trim().trim_matches('"');
        if target.is_empty() {
            return None;
        }
        let path = PathBuf::from(target);
        if path.is_file() {
            Some(path)
        } else {
            None
        }
    }
}

#[cfg(windows)]
fn scan_start_menu(
    cancel: &AtomicBool,
    out: &mut Vec<GameSuggestion>,
    seen: &mut HashSet<String>,
) {
    let mut dirs = Vec::new();
    if let Some(appdata) = env_path("APPDATA") {
        dirs.push(
            appdata
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    if let Some(program_data) = env_path("PROGRAMDATA") {
        dirs.push(
            program_data
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    let mut shortcuts = Vec::new();
    for dir in dirs {
        collect_lnk(&dir, 3, &mut shortcuts);
    }
    let mut found: Vec<(String, PathBuf)> = Vec::new();
    let current_exe = std::env::current_exe()
        .ok()
        .map(|path| path.to_string_lossy().to_ascii_lowercase());
    for shortcut in shortcuts {
        if cancelled(cancel) {
            return;
        }
        let Some(stem) = shortcut.file_stem().map(|value| value.to_string_lossy().trim().to_string())
        else {
            continue;
        };
        if stem.is_empty() {
            continue;
        }
        let name_lower = stem.to_ascii_lowercase();
        let excluded = [
            "uninstall",
            "unins",
            "readme",
            "documentation",
            "manual",
            "license",
            "release notes",
            "changelog",
            "website",
            "help",
            "repair",
            "diagnostic",
            "setup",
            "install ",
            "beast",
        ]
        .iter()
        .any(|part| name_lower.contains(part));
        if excluded {
            continue;
        }
        let Some(target) = resolve_lnk(&shortcut) else {
            continue;
        };
        if target
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| !ext.eq_ignore_ascii_case("exe"))
            .unwrap_or(true)
        {
            continue;
        }
        let target_text = target.to_string_lossy().to_string();
        let target_lower = target_text.to_ascii_lowercase();
        if target_lower.starts_with("c:\\windows\\")
            || target_lower.contains("\\windows\\system32\\")
            || target_lower.contains("\\windows\\syswow64\\")
            || current_exe.as_deref() == Some(target_lower.as_str())
        {
            continue;
        }
        found.push((stem, target));
    }
    found.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
    found.dedup_by(|a, b| a.1.to_string_lossy().eq_ignore_ascii_case(&b.1.to_string_lossy()));
    let mut added = 0usize;
    for (name, target) in found {
        if cancelled(cancel) || out.len() >= MAX_SUGGESTIONS || added >= MAX_START_MENU {
            return;
        }
        let before = out.len();
        let target_text = target.to_string_lossy().to_string();
        push_suggestion(
            out,
            seen,
            &name,
            &target_text,
            "Start Menu",
            Some(target.as_path()),
        );
        if out.len() > before {
            added += 1;
        }
    }
}

#[cfg(not(windows))]
fn scan_other(_cancel: &AtomicBool) -> GameScanResult {
    GameScanResult {
        suggestions: Vec::new(),
        cancelled: false,
    }
}

pub fn scan_installed_games(cancel: &AtomicBool) -> GameScanResult {
    let mut out: Vec<GameSuggestion> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    #[cfg(windows)]
    {
        unsafe {
            use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        if !cancelled(cancel) {
            scan_steam(cancel, &mut out, &mut seen);
        }
        if !cancelled(cancel) {
            scan_epic(cancel, &mut out, &mut seen);
        }
        if !cancelled(cancel) {
            scan_start_menu(cancel, &mut out, &mut seen);
        }
        GameScanResult {
            suggestions: out,
            cancelled: cancelled(cancel),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (cancel, &mut out, &mut seen);
        scan_other(cancel)
    }
}

/* ------------------------------------------------------------------ */
/* Windows icon extraction to PNG data URL                             */
/* ------------------------------------------------------------------ */

#[cfg(windows)]
fn icon_data_url(path: &Path) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows::Win32::UI::Shell::{
        SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON,
    };
    use windows::Win32::UI::WindowsAndMessaging::DestroyIcon;

    if !path.is_file() {
        return None;
    }
    let path_wide = wide(&path.to_string_lossy());
    let mut info = SHFILEINFOW::default();
    let result = unsafe {
        SHGetFileInfoW(
            PCWSTR(path_wide.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if result == 0 || info.hIcon.0.is_null() {
        return None;
    }
    let encoded = unsafe { hicon_to_data_url(info.hIcon) };
    unsafe {
        let _ = DestroyIcon(info.hIcon);
    }
    encoded
}

#[cfg(windows)]
unsafe fn hicon_to_data_url(hicon: windows::Win32::UI::WindowsAndMessaging::HICON) -> Option<String> {
    use std::mem::size_of;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetIconInfo, ICONINFO};

    let mut icon_info = ICONINFO::default();
    if GetIconInfo(hicon, &mut icon_info).is_err() {
        return None;
    }
    let cleanup_bitmaps = || {
        unsafe {
            if !icon_info.hbmColor.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
            }
            if !icon_info.hbmMask.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
            }
        }
    };
    if icon_info.hbmColor.0.is_null() {
        cleanup_bitmaps();
        return None;
    }
    let mut bitmap = BITMAP::default();
    let read = GetObjectW(
        HGDIOBJ(icon_info.hbmColor.0),
        size_of::<BITMAP>() as i32,
        Some(&mut bitmap as *mut _ as *mut core::ffi::c_void),
    );
    if read == 0 || bitmap.bmWidth <= 0 || bitmap.bmHeight <= 0 {
        cleanup_bitmaps();
        return None;
    }
    let width = bitmap.bmWidth as u32;
    let height = bitmap.bmHeight as u32;
    if width == 0 || height == 0 || width > 256 || height > 256 {
        cleanup_bitmaps();
        return None;
    }

    let hdc = GetDC(None);
    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader = BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width as i32,
        biHeight: -(height as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };
    let mut pixels = vec![0u8; (width * height * 4) as usize];
    let lines = GetDIBits(
        hdc,
        icon_info.hbmColor,
        0,
        height,
        Some(pixels.as_mut_ptr() as *mut core::ffi::c_void),
        &mut bmi,
        DIB_RGB_COLORS,
    );
    if lines == 0 {
        ReleaseDC(None, hdc);
        cleanup_bitmaps();
        return None;
    }

    let has_alpha = pixels.chunks_exact(4).any(|pixel| pixel[3] != 0);
    if !has_alpha && !icon_info.hbmMask.0.is_null() {
        let mut mask_bmi = BITMAPINFO::default();
        mask_bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut mask = vec![0u8; (width * height * 4) as usize];
        if GetDIBits(
            hdc,
            icon_info.hbmMask,
            0,
            height,
            Some(mask.as_mut_ptr() as *mut core::ffi::c_void),
            &mut mask_bmi,
            DIB_RGB_COLORS,
        ) != 0
        {
            for (index, pixel) in pixels.chunks_exact_mut(4).enumerate() {
                if mask[index * 4] == 0 {
                    pixel[3] = 255;
                }
            }
        } else {
            for pixel in pixels.chunks_exact_mut(4) {
                pixel[3] = 255;
            }
        }
    } else if !has_alpha {
        for pixel in pixels.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
    }

    let mut rgba = vec![0u8; pixels.len()];
    for (src, dst) in pixels.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
        dst[0] = src[2];
        dst[1] = src[1];
        dst[2] = src[0];
        dst[3] = src[3];
    }
    ReleaseDC(None, hdc);
    cleanup_bitmaps();

    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&rgba).ok()?;
    }
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(png_bytes);
    Some(format!("data:image/png;base64,{encoded}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_stable_and_distinct() {
        let a = stable_id("Steam", "steam://rungameid/730");
        let b = stable_id("Steam", "steam://rungameid/730");
        let c = stable_id("Steam", "steam://rungameid/570");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.starts_with("found-"));
    }

    #[cfg(windows)]
    #[test]
    fn vdf_pairs_read_paths_and_manifests() {
        let text = "\"libraryfolders\"\n{\n \"0\"\n {\n  \"path\" \"C:\\\\Program Files (x86)\\\\Steam\"\n  \"apps\"\n  {\n   \"730\" \"123\"\n  }\n }\n}";
        let pairs = vdf_pairs(text);
        assert!(pairs
            .iter()
            .any(|(key, value)| key == "path" && value == r"C:\Program Files (x86)\Steam"));
        let manifest = "\"AppState\"\n{\n \"appid\" \"730\"\n \"name\" \"Counter-Strike 2\"\n \"installdir\" \"Counter-Strike Global Offensive\"\n}";
        let app = vdf_pairs(manifest);
        assert!(app.iter().any(|(key, value)| key == "name" && value == "Counter-Strike 2"));
        assert!(app.iter().any(|(key, value)| key == "appid" && value == "730"));
    }

    #[cfg(windows)]
    #[test]
    fn quoted_values_unescape_backslashes() {
        let values = quoted_values("\"path\" \"D:\\\\Games\\\\SteamLibrary\"");
        assert_eq!(values, vec![String::from("path"), String::from(r"D:\Games\SteamLibrary")]);
    }

    #[test]
    fn pre_cancelled_scan_returns_nothing() {
        let cancel = AtomicBool::new(true);
        let result = scan_installed_games(&cancel);
        assert!(result.cancelled);
        assert!(result.suggestions.is_empty());
    }

}
