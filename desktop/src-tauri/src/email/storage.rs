use std::fs;
use std::path::Path;

use sha2::{Digest, Sha256};

use super::model::*;

/* ------------------------------------------------------------------ */
/* Windows DPAPI encryption for local drafts and optional cache        */
/* ------------------------------------------------------------------ */

#[cfg(windows)]
pub(super) fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            data_descr: *const u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *const c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let mut input = data.to_vec();
    let mut output = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let input_blob = DataBlob {
        cb_data: input.len() as u32,
        pb_data: input.as_mut_ptr(),
    };
    let ok = unsafe {
        CryptProtectData(
            &input_blob,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            0x1,
            &mut output,
        )
    };
    input.fill(0);
    if ok == 0 || output.pb_data.is_null() {
        return Err("Windows could not protect local email data.".to_string());
    }
    let result = unsafe {
        std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
    };
    unsafe {
        LocalFree(output.pb_data as *mut c_void);
    }
    Ok(result)
}

#[cfg(not(windows))]
pub(super) fn dpapi_protect(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("Windows DPAPI is available on Windows.".to_string())
}

#[cfg(windows)]
pub(super) fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            data_descr: *mut *mut u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *const c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let mut input = data.to_vec();
    let mut output = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let input_blob = DataBlob {
        cb_data: input.len() as u32,
        pb_data: input.as_mut_ptr(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            0x1,
            &mut output,
        )
    };
    input.fill(0);
    if ok == 0 || output.pb_data.is_null() {
        return Err("Windows could not read protected local email data.".to_string());
    }
    let result = unsafe {
        std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
    };
    unsafe {
        LocalFree(output.pb_data as *mut c_void);
    }
    Ok(result)
}

#[cfg(not(windows))]
pub(super) fn dpapi_unprotect(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("Windows DPAPI is available on Windows.".to_string())
}

pub(super) fn load_drafts(dir: &Path) -> Vec<EmailDraft> {
    let Ok(raw) = fs::read(dir.join(DRAFTS_FILE)) else {
        return Vec::new();
    };
    if raw.is_empty() {
        return Vec::new();
    }
    let Ok(plain) = dpapi_unprotect(&raw) else {
        return Vec::new();
    };
    let Ok(file) = serde_json::from_slice::<DraftFile>(&plain) else {
        return Vec::new();
    };
    let mut drafts: Vec<EmailDraft> = file
        .drafts
        .into_iter()
        .filter(|draft| !draft.id.is_empty())
        .collect();
    drafts.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    drafts
}

pub(super) fn save_drafts(dir: &Path, mut drafts: Vec<EmailDraft>) -> Result<(), EmailError> {
    drafts.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let plain = serde_json::to_vec(&DraftFile {
        version: 1,
        drafts,
    })
    .map_err(|_| EmailError::new("storage", "Could not prepare local drafts."))?;
    let protected = dpapi_protect(&plain)
        .map_err(|_| EmailError::new("storage", "Could not encrypt local email drafts."))?;
    write_bytes_atomic(&dir.join(DRAFTS_FILE), &protected)
}

pub(super) fn load_account_cache(dir: &Path, account_id: &str) -> AccountCache {
    let Ok(raw) = fs::read(cache_file(dir, account_id)) else {
        return AccountCache::default();
    };
    if raw.is_empty() {
        return AccountCache::default();
    }
    let Ok(plain) = dpapi_unprotect(&raw) else {
        return AccountCache::default();
    };
    serde_json::from_slice(&plain).unwrap_or_default()
}

pub(super) fn trim_account_cache(cache: &mut AccountCache) {
    while cache.messages.len() > 12 {
        let oldest = cache
            .messages
            .iter()
            .min_by_key(|(_, cached)| cached.saved_at_ms)
            .map(|(key, _)| key.clone());
        if let Some(key) = oldest {
            cache.messages.remove(&key);
        } else {
            break;
        }
    }
    while cache.details.len() > 60 {
        let oldest = cache
            .details
            .iter()
            .min_by_key(|(_, cached)| cached.saved_at_ms)
            .map(|(key, _)| key.clone());
        if let Some(key) = oldest {
            cache.details.remove(&key);
        } else {
            break;
        }
    }
}

pub(super) fn save_account_cache(dir: &Path, account_id: &str, mut cache: AccountCache) {
    trim_account_cache(&mut cache);
    let Ok(plain) = serde_json::to_vec(&cache) else {
        return;
    };
    let Ok(protected) = dpapi_protect(&plain) else {
        return;
    };
    let _ = write_bytes_atomic(&cache_file(dir, account_id), &protected);
}

pub(super) fn cache_key(parts: &[&str]) -> String {
    let digest = Sha256::digest(parts.join("\u{1f}").as_bytes());
    digest.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}
