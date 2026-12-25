import { onBackButtonPress } from "@tauri-apps/api/app"
import type { PluginListener } from "@tauri-apps/api/core"
import { useEffect, useRef } from "react"

type Listen = (handler: () => void) => Promise<PluginListener>

/**
 * Android's back gesture, given to the screen opened last. Listening replaces the OS's own
 * back, which closes the app, so it listens only while some screen wants it.
 */
export class BackStack {
  private handlers: (() => void)[] = []
  private listener: Promise<PluginListener | null> | null = null
  private listen: Listen

  constructor(listen: Listen) {
    this.listen = listen
  }

  push(handler: () => void): () => void {
    this.handlers.push(handler)
    this.sync()
    return () => {
      this.handlers.splice(this.handlers.lastIndexOf(handler), 1)
      this.sync()
    }
  }

  private sync() {
    if (this.handlers.length > 0 && !this.listener) {
      this.listener = this.listen(() => this.handlers.at(-1)?.()).catch(() => null)
    } else if (this.handlers.length === 0 && this.listener) {
      const held = this.listener
      this.listener = null
      void held.then((l) => l?.unregister())
    }
  }
}

const stack = new BackStack((handler) => onBackButtonPress(handler))

/** While mounted, Android's back gesture runs onBack instead of closing the app. */
export function useBack(onBack: () => void) {
  const latest = useRef(onBack)
  useEffect(() => {
    latest.current = onBack
  })
  useEffect(() => stack.push(() => latest.current()), [])
}
