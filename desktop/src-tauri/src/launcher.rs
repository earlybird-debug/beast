use std::path::{Path, PathBuf};

const ALLOWED_EXTENSIONS: [&str; 7] = ["exe", "lnk", "bat", "cmd", "url", "appref-ms", "com"];

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn string_from_wide(buffer: &[u16]) -> String {
    let end = buffer.iter().position(|&ch| ch == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end]).trim().to_string()
}

#[cfg(windows)]
fn is_allowed_launcher_link(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    [
        "http://",
        "https://",
        "steam:",
        "com.epicgames.launcher:",
        "uplay:",
        "origin:",
        "goggalaxy:",
        "battlenet:",
        "minecraft:",
        "roblox:",
        "discord:",
        "ms-windows-store:",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

pub fn launch_target(
    target: String,
    args: Option<String>,
    working_dir: Option<String>,
) -> Result<(), String> {
    let target = target.trim().trim_matches('"').trim_matches('\'').to_string();
    if target.is_empty() {
        return Err("No shortcut, program, or link is set.".to_string());
    }
    #[cfg(windows)]
    {
        launch_windows(&target, args, working_dir)
    }
    #[cfg(not(windows))]
    {
        let _ = (args, working_dir);
        Err("Launching local programs is supported on Windows.".to_string())
    }
}

#[cfg(windows)]
fn launch_windows(
    target: &str,
    args: Option<String>,
    working_dir: Option<String>,
) -> Result<(), String> {
    if is_allowed_launcher_link(target) {
        return shell_execute(target, "", "");
    }
    let path = Path::new(target);
    if !path.is_file() {
        return Err("The shortcut or program no longer exists at this path.".to_string());
    }
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(
            "Choose a shortcut (.lnk) or executable (.exe, .bat, .cmd, .url, or .appref-ms)."
                .to_string(),
        );
    }
    let params = args.unwrap_or_default();
    let directory = working_dir.unwrap_or_default().trim().to_string();
    if !directory.is_empty() && !Path::new(&directory).is_dir() {
        return Err("The working folder does not exist.".to_string());
    }

    // Launch .exe/.com programs (and shortcuts that resolve to them) with
    // Explorer as the parent process. This keeps Windows Task Manager from
    // grouping the game and its child processes under beast.
    if let Some(spec) = direct_launch_spec(path, &ext, &params, &directory) {
        if launch_with_explorer_parent(&spec).is_ok() {
            return Ok(());
        }
    }

    shell_execute(target, &params, &directory)
}

#[cfg(windows)]
fn shell_execute(target: &str, params: &str, directory: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide("open");
    let file = wide(target);
    let params_wide = wide(params);
    let dir_wide = wide(directory);
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR(params_wide.as_ptr()),
            PCWSTR(dir_wide.as_ptr()),
            SW_SHOWNORMAL,
        )
    };
    if (result.0 as isize) <= 32 {
        return Err("Windows could not start that shortcut or program.".to_string());
    }
    Ok(())
}

#[cfg(windows)]
struct DirectLaunch {
    program: PathBuf,
    args: String,
    directory: String,
}

#[cfg(windows)]
struct ShortcutInfo {
    program: PathBuf,
    args: String,
    directory: String,
}

#[cfg(windows)]
fn direct_launch_spec(
    path: &Path,
    ext: &str,
    params: &str,
    directory: &str,
) -> Option<DirectLaunch> {
    if ext == "exe" || ext == "com" {
        return Some(DirectLaunch {
            program: path.to_path_buf(),
            args: params.to_string(),
            directory: directory.to_string(),
        });
    }
    if ext != "lnk" {
        return None;
    }
    let shortcut = unsafe { resolve_shortcut(path) }?;
    let target_ext = shortcut
        .program
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if target_ext != "exe" && target_ext != "com" {
        return None;
    }
    let args = if params.trim().is_empty() {
        shortcut.args
    } else {
        params.to_string()
    };
    let dir = if directory.is_empty() {
        if !shortcut.directory.is_empty() && Path::new(&shortcut.directory).is_dir() {
            shortcut.directory
        } else {
            String::new()
        }
    } else {
        directory.to_string()
    };
    Some(DirectLaunch {
        program: shortcut.program,
        args,
        directory: dir,
    })
}

#[cfg(windows)]
unsafe fn resolve_shortcut(path: &Path) -> Option<ShortcutInfo> {
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, STGM,
    };
    use windows::Win32::UI::Shell::{IShellLinkDataList, IShellLinkW, ShellLink, SLDF_RUNAS_USER};

    let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
    let result = (|| {
        let link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        let shortcut_wide = wide(&path.to_string_lossy());
        persist
            .Load(PCWSTR(shortcut_wide.as_ptr()), STGM(0))
            .ok()?;
        let data_list: IShellLinkDataList = link.cast().ok()?;
        if let Ok(flags) = data_list.GetFlags() {
            if flags & (SLDF_RUNAS_USER.0 as u32) != 0 {
                // Keep ShellExecute's UAC prompt behavior for shortcuts set to
                // run as administrator.
                return None;
            }
        }
        let mut target_buf = [0u16; 1024];
        link.GetPath(&mut target_buf, std::ptr::null_mut(), 0).ok()?;
        let target = string_from_wide(&target_buf);
        if target.is_empty() {
            return None;
        }
        let program = PathBuf::from(target.trim().trim_matches('"'));
        if !program.is_file() {
            return None;
        }
        let mut args_buf = [0u16; 4096];
        let args = if link.GetArguments(&mut args_buf).is_ok() {
            string_from_wide(&args_buf)
        } else {
            String::new()
        };
        let mut dir_buf = [0u16; 1024];
        let directory = if link.GetWorkingDirectory(&mut dir_buf).is_ok() {
            string_from_wide(&dir_buf)
        } else {
            String::new()
        };
        Some(ShortcutInfo {
            program,
            args,
            directory,
        })
    })();
    if initialized {
        CoUninitialize();
    }
    result
}

#[cfg(windows)]
fn launch_with_explorer_parent(spec: &DirectLaunch) -> Result<(), String> {
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Threading::{
        DeleteProcThreadAttributeList, InitializeProcThreadAttributeList, OpenProcess,
        UpdateProcThreadAttribute, EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST,
        PROCESS_CREATE_PROCESS, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PARENT_PROCESS,
        STARTF_USESHOWWINDOW, STARTUPINFOEXW, STARTUPINFOW,
    };

    // CreateProcessW is gated behind the Win32_Security feature in the windows
    // crate because of its SECURITY_ATTRIBUTES parameters. Beast does not use
    // those parameters, so call the same kernel32 entry point directly to avoid
    // enabling an extra dependency feature for one call.
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateProcessW(
            lpapplicationname: *const u16,
            lpcommandline: *mut u16,
            lpprocessattributes: *const core::ffi::c_void,
            lpthreadattributes: *const core::ffi::c_void,
            binherithandles: i32,
            dwcreationflags: u32,
            lpenvironment: *const core::ffi::c_void,
            lpcurrentdirectory: *const u16,
            lpstartupinfo: *const core::ffi::c_void,
            lpprocessinformation: *mut PROCESS_INFORMATION,
        ) -> i32;
    }
    use windows::Win32::UI::WindowsAndMessaging::{
        GetShellWindow, GetWindowThreadProcessId, SW_SHOWNORMAL,
    };

    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.0.is_null() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    let shell = unsafe { GetShellWindow() };
    if shell.0.is_null() {
        return Err("Windows Explorer is not running.".to_string());
    }
    let mut explorer_pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(shell, Some(&mut explorer_pid));
    }
    if explorer_pid == 0 {
        return Err("Could not find the Windows Explorer process.".to_string());
    }
    let parent = unsafe { OpenProcess(PROCESS_CREATE_PROCESS, false, explorer_pid) }
        .map_err(|error| format!("Could not open Windows Explorer: {error}"))?;
    let parent = HandleGuard(parent);

    unsafe {
        let mut attr_size = 0usize;
        let _ = InitializeProcThreadAttributeList(None, 1, None, &mut attr_size);
        if attr_size == 0 {
            return Err("Could not prepare the Windows launch attributes.".to_string());
        }
        let mut attr_buffer = vec![0u8; attr_size];
        let attr_list =
            LPPROC_THREAD_ATTRIBUTE_LIST(attr_buffer.as_mut_ptr() as *mut core::ffi::c_void);
        InitializeProcThreadAttributeList(Some(attr_list), 1, None, &mut attr_size)
            .map_err(|error| format!("Could not initialize Windows launch attributes: {error}"))?;

        let parent_value = parent.0;
        let updated = UpdateProcThreadAttribute(
            attr_list,
            0,
            PROC_THREAD_ATTRIBUTE_PARENT_PROCESS as usize,
            Some(&parent_value as *const HANDLE as *const core::ffi::c_void),
            size_of::<HANDLE>(),
            None,
            None,
        );
        if let Err(error) = updated {
            DeleteProcThreadAttributeList(attr_list);
            return Err(format!("Could not set the parent process: {error}"));
        }

        let mut startup: STARTUPINFOEXW = std::mem::zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESHOWWINDOW;
        startup.StartupInfo.wShowWindow = SW_SHOWNORMAL.0 as u16;
        startup.lpAttributeList = attr_list;

        let program_text = spec.program.to_string_lossy();
        let mut command_line = String::with_capacity(program_text.len() + spec.args.len() + 4);
        command_line.push('"');
        command_line.push_str(&program_text);
        command_line.push('"');
        let trimmed_args = spec.args.trim();
        if !trimmed_args.is_empty() {
            command_line.push(' ');
            command_line.push_str(trimmed_args);
        }
        let program_wide = wide(&program_text);
        let mut command_wide = wide(&command_line);
        // A direct launch inherits Beast's current folder when no working
        // folder is set. Use the program's own folder, like Explorer does.
        let fallback_directory = spec
            .program
            .parent()
            .map(|parent| parent.to_string_lossy().to_string())
            .unwrap_or_default();
        let directory = if spec.directory.is_empty() {
            fallback_directory
        } else {
            spec.directory.clone()
        };
        let directory_wide = if directory.is_empty() {
            Vec::new()
        } else {
            wide(&directory)
        };
        let directory_ptr = if directory_wide.is_empty() {
            PCWSTR::null()
        } else {
            PCWSTR(directory_wide.as_ptr())
        };

        let mut process_info: PROCESS_INFORMATION = std::mem::zeroed();
        let created = CreateProcessW(
            program_wide.as_ptr(),
            command_wide.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT.0,
            std::ptr::null(),
            directory_ptr.0,
            &startup.StartupInfo as *const STARTUPINFOW as *const core::ffi::c_void,
            &mut process_info,
        );
        DeleteProcThreadAttributeList(attr_list);
        if created == 0 {
            return Err("Could not start the program.".to_string());
        }
        if !process_info.hThread.0.is_null() {
            let _ = CloseHandle(process_info.hThread);
        }
        if !process_info.hProcess.0.is_null() {
            let _ = CloseHandle(process_info.hProcess);
        }
        Ok(())
    }
}
