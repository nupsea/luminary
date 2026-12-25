// The phone shell's native side (src-tauri-mobile): the keychain entry, the camera and links.

import { invoke } from "@tauri-apps/api/core"
import {
  Format,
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

/** The invite in the QR code the computer shows, or why there is none. */
export async function scanInvite(): Promise<PairingInvite | { error: string }> {
  let camera = await checkPermissions()
  if (camera !== "granted") camera = await requestPermissions()
  if (camera !== "granted") {
    return { error: "Luminary needs the camera to scan the code. You can type it instead." }
  }
  const { content } = await scan({ windowed: false, formats: [Format.QRCode] })
  return parsePairingPayload(content) ?? { error: "That is not a Luminary pairing code." }
}
