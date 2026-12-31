import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import * as macBundle from './macos-daemon-bundle'
import { whenTerminalsRestored } from '../../launch/terminals-restored-signal'
import {
  materializeMacDaemonBundle,
  removeAbandonedMacStagingCopies,
  reuseCheckedMacDaemonCopy
} from './macos-daemon-bundle-materialization'
import { retireUnusedMacDaemonCopy } from './macos-daemon-bundle-retirement'
import { macDaemonJitCopiesToKeep, recordMacDaemonNodeStandby } from './macos-daemon-jit-copy'

/** Past a usual Bun start, which then needs no Node copy. */
const NODE_STANDBY_DELAY_MS = 2_500
const BACKGROUND_COPY_TIMEOUT_MS = 5 * 60_000

type EntryFileName = Parameters<typeof materializeMacDaemonBundle>[2]

type NodeDaemonStandby = {
  /** Resolves to Node's copy once ready, or null; the Node launch reports any failure itself. */
  settled: () => Promise<macBundle.MacDaemonBundle | null>
  discard: () => Promise<void>
}

/** Copies the Node helper beside a Bun launch that is not quick, so falling back does not start cold. */
export function startNodeDaemonStandby(
  root: string,
  entryFileName: EntryFileName,
  prepareByMs: number,
  signal: AbortSignal | undefined
): NodeDaemonStandby {
  const discarded = new AbortController()
  const expired = AbortSignal.timeout(Math.max(0, prepareByMs - Date.now()))
  const stop = AbortSignal.any([discarded.signal, expired, ...(signal ? [signal] : [])])
  let copying: Promise<macBundle.MacDaemonBundle | null> | null = null
  const timer = setTimeout(() => {
    copying = materializeMacDaemonBundle(root, stop, entryFileName).catch(() => null)
  }, NODE_STANDBY_DELAY_MS)
  return {
    settled: async () => {
      clearTimeout(timer)
      return copying
    },
    discard: async () => {
      clearTimeout(timer)
      discarded.abort()
      const bundle = await copying
      if (bundle) {
        macBundle.releaseMacDaemonCopy(bundle.directory)
        const keep = await macDaemonJitCopiesToKeep(root, getAppEnvironment().getVersion())
        if (keep.has(bundle.directory)) {
          return
        }
        await retireUnusedMacDaemonCopy(bundle.directory)
      }
    }
  }
}

/** Codesign takes 9 to 18 s on Intel, so a Bun daemon that fails must find Node's copy checked. */
export async function prepareNodeStandbyCopy(
  root: string,
  version: string,
  signal: AbortSignal
): Promise<void> {
  const { directory } = await materializeMacDaemonBundle(
    root,
    AbortSignal.any([signal, AbortSignal.timeout(BACKGROUND_COPY_TIMEOUT_MS)]),
    undefined,
    { codesignTimeoutMs: BACKGROUND_COPY_TIMEOUT_MS }
  )
  await recordMacDaemonNodeStandby(directory, version)
}

/** The check takes 1 to 3 s on Apple silicon and 9 to 43 s on Intel, where no launch can wait for it. */
export const MAC_TAKEOVER_MAKES_COPY = process.arch === 'arm64'
/** Longest wait at an app start for a copy being made; on an idle Apple silicon Mac it takes up to 12 s. */
export const TAKEOVER_COPY_WAIT_MS = 12_000
/** Only for the look at a finished copy's files, on a disk that hangs. */
const COPY_LOOKUP_TIMEOUT_MS = 5_000
/** The check stays clear of the app's start, also when no window ever restores its terminals. */
const BACKGROUND_COPY_DELAY_MS = 30_000
const TERMINALS_RESTORED_WAIT_MS = 2 * 60_000

const backgroundCopies = new Map<string, Promise<void>>()

const logCopy = (state: 'ready' | 'not ready', startedAt: number): void =>
  console.warn(
    `[daemon] macOS terminal host copy ${state} for a takeover after ${Date.now() - startedAt} ms`
  )

/** The copy that an earlier start left for this takeover, or null. */
export async function findReadyMacTakeoverCopy(
  root: string,
  signal: AbortSignal | undefined,
  entryFileName?: EntryFileName
): Promise<macBundle.MacDaemonBundle | null> {
  const startedAt = Date.now()
  const found = await Promise.race([
    reuseCheckedMacDaemonCopy(root, entryFileName),
    delay(COPY_LOOKUP_TIMEOUT_MS, null, { ref: false, signal }).catch(() => null)
  ])
  if (found || !MAC_TAKEOVER_MAKES_COPY) {
    logCopy(found ? 'ready' : 'not ready', startedAt)
  }
  if (!found) {
    return null
  }
  void removeAbandonedMacStagingCopies(root)
  return found
}

/** The copy a takeover runs from; one that the launch had no time for is made for the next start. */
export async function makeMacTakeoverCopy(
  root: string,
  signal: AbortSignal,
  entryFileName?: EntryFileName
): Promise<macBundle.MacDaemonBundle> {
  const startedAt = Date.now()
  try {
    const bundle = await materializeMacDaemonBundle(root, signal, entryFileName, {
      requireRecord: true
    })
    logCopy('ready', startedAt)
    void removeAbandonedMacStagingCopies(root)
    return bundle
  } catch (error) {
    logCopy('not ready', startedAt)
    finishMacTakeoverCopyInBackground(root)
    throw error
  }
}

/** Once per app run, and never on a launch's time, so a slow check still finishes for the next start. */
export function finishMacTakeoverCopyInBackground(root: string): void {
  if (!backgroundCopies.has(root)) {
    backgroundCopies.set(root, prepareCopyInBackground(root))
  }
}

async function prepareCopyInBackground(root: string): Promise<void> {
  await Promise.race([
    whenTerminalsRestored(),
    delay(TERMINALS_RESTORED_WAIT_MS, undefined, { ref: false })
  ])
  await delay(BACKGROUND_COPY_DELAY_MS, undefined, { ref: false })
  const startedAt = Date.now()
  try {
    await removeAbandonedMacStagingCopies(root)
    await materializeMacDaemonBundle(
      root,
      AbortSignal.timeout(BACKGROUND_COPY_TIMEOUT_MS),
      undefined,
      { requireRecord: true, codesignTimeoutMs: BACKGROUND_COPY_TIMEOUT_MS }
    )
    console.warn(
      `[daemon] macOS terminal host copy is checked and ready for a takeover, made in ${Date.now() - startedAt} ms`
    )
  } catch (error) {
    console.warn(
      `[daemon] Could not prepare the macOS terminal host copy for a takeover in ${Date.now() - startedAt} ms`,
      error
    )
  }
}
