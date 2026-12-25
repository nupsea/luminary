//! The phone's shell: a webview over `frontend/src/mobile`, built by `npm run build:mobile`.
//! It talks to the user's Luminary server through the frontend's transport; nothing here
//! reaches the network itself. The shell holds the pairing (server and device token) in the
//! OS keychain/keystore, and scans the pairing QR code.

mod pairing;

use tauri::{AppHandle, Url};
use tauri_plugin_opener::OpenerExt;

/// A link the reader tapped, opened in the phone's browser: followed in the webview it would
/// replace the app, and iOS offers no way back. Web and mail links only.
#[tauri::command]
fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return Err(format!("not a web link: {}", url.scheme()));
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().invoke_handler(tauri::generate_handler![
        pairing::load_pairing,
        pairing::save_pairing,
        pairing::forget_pairing,
        open_link
    ]);
    let builder = builder.plugin(tauri_plugin_opener::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder
        .run(tauri::generate_context!())
        .expect("Luminary could not start");
}
