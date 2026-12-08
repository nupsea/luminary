//! The phone's pairing, one keychain entry: the frontend's JSON of {server, token} (#535).
//! The token admits this phone to the user's library, so it never sits in webview storage.

use std::sync::OnceLock;

use keyring_core::{Entry, Error};

const SERVICE: &str = "sh.luminary.mobile";
const ACCOUNT: &str = "pairing";

static STORE_READY: OnceLock<()> = OnceLock::new();

#[cfg(target_os = "android")]
fn register_store() -> Result<(), String> {
    // Tauri sets the ndk-context the store reads the app's Context from.
    let store = android_native_keyring_store::Store::new().map_err(|e| e.to_string())?;
    keyring_core::set_default_store(store);
    Ok(())
}

#[cfg(target_os = "ios")]
fn register_store() -> Result<(), String> {
    let store = apple_native_keyring_store::protected::Store::new().map_err(|e| e.to_string())?;
    keyring_core::set_default_store(store);
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn register_store() -> Result<(), String> {
    Err("This build has no keychain to keep a pairing in.".into())
}

fn entry() -> Result<Entry, String> {
    // A failure is not cached: the next call tries again.
    if STORE_READY.get().is_none() {
        register_store()?;
        let _ = STORE_READY.set(());
    }
    Entry::new(SERVICE, ACCOUNT).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_pairing() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn save_pairing(value: String) -> Result<(), String> {
    entry()?.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn forget_pairing() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
