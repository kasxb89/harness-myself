/** Client-owned observation of the optional Desktop preload. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DesktopUpdateBridge, DesktopUpdatePresentation, DesktopUpdateView } from '../types.ts'

/**
 * Identify a release that the shell can download or install without another check.
 * @param state - The current shell-owned release and failure state.
 * @returns Whether a discovered release remains actionable.
 */
export function hasDesktopUpdate(state: DesktopUpdatePresentation | undefined): boolean {
  if (state?.phase === 'available' || state?.phase === 'ready') return true
  if (state?.phase !== 'error' || !state.version) return false
  switch (state.failure) {
    case 'download':
    case 'download-network':
    case 'install':
    case 'install-network':
    case 'stop-failed':
    case 'tasks-changed':
    case 'tasks-unavailable':
      return true
    default:
      return false
  }
}

/** Owns one preload subscription across settings and sidebar controls. */
export class DesktopUpdateSource {
  /** Framework-observed carrier status shared by both sidebar controls. */
  readonly store = createSnapshotStore<DesktopUpdateView>({ failed: false, opening: false })
  private live = true
  private received = false
  private openingOperation: symbol | undefined
  private readonly unsubscribe: (() => void) | undefined

  /** @param bridge - Optional isolated Electron API, absent in ordinary browsers. */
  constructor(private readonly bridge: DesktopUpdateBridge | undefined) {
    this.unsubscribe = bridge?.subscribe((presentation) => {
      if (!this.live) return
      this.received = true
      const previous = this.store.getSnapshot()
      const startedDownload = presentation.phase === 'downloading' && previous.presentation?.phase !== 'downloading'
      if (startedDownload) this.openingOperation = undefined
      this.store.set({ ...previous, presentation, failed: false })
    })
    void bridge?.status().then((presentation) => {
      if (this.live && !this.received) this.store.set({ ...this.store.getSnapshot(), presentation })
    }, () => {
      if (this.live && !this.received) this.store.set({ ...this.store.getSnapshot(), failed: true })
    })
  }

  /** Open the current update action, including an already discovered release. */
  open(): void {
    const bridge = this.bridge
    if (!this.live || bridge === undefined) return
    this.run(() => bridge.open())
  }

  /** Run a manual check without implicitly accepting an available download. */
  check(): void {
    const bridge = this.bridge
    if (!this.live || typeof bridge?.check !== 'function') return
    this.run(bridge.check.bind(bridge))
  }

  /** Check for a release, or resume the discovered update through the shell's confirmations. */
  activate(): void {
    if (!this.live || typeof this.bridge?.check !== 'function') return
    const state = this.store.getSnapshot().presentation
    if (hasDesktopUpdate(state) || state?.phase === 'downloading' || state?.phase === 'verifying') this.open()
    else this.check()
  }

  /** Coalesce actions while allowing the shell's download progress window to reopen. */
  private run(action: () => Promise<void>): void {
    const state = this.store.getSnapshot()
    // A status click can reopen progress while the original confirmation is
    // pending. Each operation releases only its own lock, in either finish order.
    const progress = state.presentation?.phase === 'downloading' || state.presentation?.phase === 'verifying'
    const pending = progress ? 'openingProgress' : 'opening'
    if (state[pending] || (state.presentation !== undefined && state.presentation.configurationError === undefined
      && ['checking', 'installing'].includes(state.presentation.phase))) return
    const operation = Symbol()
    this.openingOperation = operation
    this.store.set({ ...state, [pending]: true })
    void Promise.resolve().then(() => { if (this.live) return action() }).catch(() => {
      if (this.live && this.openingOperation === operation) this.store.set({ ...this.store.getSnapshot(), failed: true })
    }).finally(() => {
      if (!this.live) return
      if (this.openingOperation === operation) this.openingOperation = undefined
      this.store.set({ ...this.store.getSnapshot(), [pending]: false })
    })
  }

  /** Detach the carrier and ignore any pending status or action completion. */
  dispose(): void { this.live = false; this.unsubscribe?.() }
}
