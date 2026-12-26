// The phone shell's native side (src-tauri-mobile): the keychain entry, the camera and links.

import { invoke } from "@tauri-apps/api/core"
import {
  Format,
  cancel,
  checkPermissions,
  requestPermissions,
  scan,
} from "@tauri-apps/plugin-barcode-scanner"

import { type PairingInvite, parsePairingPayload } from "@/lib/pairingQr"

import { type Pairing, decodePairing, encodePairing } from "./server"

export async function loadPairing(): Promise<Pairing | null> {
  return decodePairing(await invoke<string | null>("load_pairing"))
}

export async function savePairing(pairing: Pairing): Promise<void> {
  await invoke("save_pairing", { value: encodePairing(pairing) })
}

export async function forgetPairing(): Promise<void> {
  await invoke("forget_pairing")
}

/** A tapped web or mail link, in the phone's browser; the shell refuses any other scheme. */
export async function openLink(url: string): Promise<void> {
  await invoke("open_link", { url })
}

/**
 * The invite in the QR code the computer shows, why there is none, or null when cancelled.
 * The camera is drawn behind the page (windowed), so the page keeps a way back: drawn over
 * it, the plugin's camera has no close control on iOS.
 */
export async function scanInvite(): Promise<PairingInvite | { error: string } | null> {
  let camera = await checkPermissions()
  if (camera !== "granted") camera = await requestPermissions()
  if (camera !== "granted") {
    return { error: "Luminary needs the camera to scan the code. You can type it instead." }
  }
  let content: string
  try {
    ;({ content } = await scan({ windowed: true, formats: [Format.QRCode] }))
  } catch (err) {
    if (String(err).includes("cancelled")) return null
    throw err
  }
  return parsePairingPayload(content) ?? { error: "That is not a Luminary pairing code." }
}

export async function cancelScan(): Promise<void> {
  await cancel()
}
