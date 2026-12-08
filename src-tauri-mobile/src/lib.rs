//! The phone's shell: a webview over `frontend/src/mobile`, built by `npm run build:mobile`.
//! It talks to the user's Luminary server through the frontend's transport; nothing here
//! reaches the network itself. The shell holds the pairing (server and device token) in the
//! OS keychain/keystore, and scans the pairing QR code.

mod pairing;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().invoke_handler(tauri::generate_handler![
        pairing::load_pairing,
        pairing::save_pairing,
        pairing::forget_pairing
    ]);
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder
        .run(tauri::generate_context!())
        .expect("Luminary could not start");
}
