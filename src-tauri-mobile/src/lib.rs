//! The phone's shell: a webview over `frontend/src/mobile`, built by `npm run build:mobile`.
//! It talks to the user's Luminary server through the frontend's transport; nothing here
//! reaches the network itself. The shell holds the pairing (server and device token) in the
//! OS keychain/keystore, and scans the pairing QR code.

mod pairing;

use tauri::{plugin::TauriPlugin, Runtime, Url, Webview};
use tauri_plugin_opener::OpenerExt;

/// The app's own pages: `tauri://localhost` on iOS, `http://tauri.localhost` on Android, and
/// the page's own origin, which covers the dev server.
fn is_own(webview: &Webview<impl Runtime>, url: &Url) -> bool {
    url.scheme() == "tauri"
        || url.host_str() == Some("tauri.localhost")
        || webview
            .url()
            .is_ok_and(|here| here.origin() == url.origin())
}

/// A web link opens in the phone's browser. Followed in the webview it would replace the app,
/// and iOS offers no way back to it.
fn links<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("links")
        .on_navigation(|webview, url| {
            let outside = match url.scheme() {
                "http" | "https" => !is_own(webview, url),
                "mailto" => true,
                _ => false,
            };
            if outside {
                // Nothing to report to: the tap simply does nothing if the OS refuses.
                let _ = webview.opener().open_url(url.as_str(), None::<&str>);
            }
            !outside
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().invoke_handler(tauri::generate_handler![
        pairing::load_pairing,
        pairing::save_pairing,
        pairing::forget_pairing
    ]);
    let builder = builder.plugin(tauri_plugin_opener::init()).plugin(links());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder
        .run(tauri::generate_context!())
        .expect("Luminary could not start");
}
