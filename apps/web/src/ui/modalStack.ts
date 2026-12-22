import { useEffect, useRef, useState } from 'react'

/**
 * Open pop-ups, the newest last. Each one adds a history entry, so the phone's Back button closes the pop-up instead of
 * leaving the screen (and the bill on it). Escape does the same for a keyboard.
 */
interface Entry {
  id: string
  close: () => void
  /** Unmounted, and about to be taken off the stack unless it mounts again at once (React StrictMode does that). */
  leaving: boolean
  /** Its history entry exists. Not yet, while an earlier pop-up's entry is still being dropped. */
  pushed: boolean
}

let stack: Entry[] = []
let count = 0

// history.back() takes effect later. Anything that writes history before it does would be undone by it, so it waits.
let settling: ReturnType<typeof setTimeout> | null = null
let waiting: (() => void)[] = []

export function afterHistory(run: () => void): void {
  if (settling === null) run()
  else waiting.push(run)
}

function settled() {
  if (settling !== null) clearTimeout(settling)
  settling = null
  const queued = waiting
  waiting = []
  queued.forEach((run) => run())
}

function stepBack() {
  settling = setTimeout(settled, 1000) // in case the browser never reports the step
  window.history.back()
}

const shownId = (): string | undefined => (window.history.state as { modal?: string } | null)?.modal

function onPopState() {
  if (settling !== null) return settled() // our own step back, not the person's
  const top = stack[stack.length - 1]
  // the entry now showing is not the top pop-up's: the person went back past it
  if (top && top.pushed && !top.leaving && shownId() !== top.id) top.close()
}

if (typeof window !== 'undefined') window.addEventListener('popstate', onPopState)

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  const top = stack[stack.length - 1]
  if (top) {
    e.preventDefault()
    top.close()
  }
}

function open(id: string, close: () => void): Entry {
  const known = stack.find((e) => e.id === id)
  if (known) {
    known.leaving = false
    return known
  }
  const entry: Entry = { id, close, leaving: false, pushed: false }
  if (stack.length === 0) window.addEventListener('keydown', onKeyDown)
  stack.push(entry)
  afterHistory(() => {
    if (!stack.includes(entry)) return
    // one pop-up replacing another in the same step takes over its history entry rather than adding a second
    if (stack.some((e) => e !== entry && e.leaving && e.id === shownId())) window.history.replaceState({ modal: id }, '')
    else window.history.pushState({ modal: id }, '')
    entry.pushed = true
  })
  return entry
}

function release(entry: Entry) {
  entry.leaving = true
  queueMicrotask(() => {
    if (!entry.leaving) return
    stack = stack.filter((e) => e !== entry)
    if (stack.length === 0) window.removeEventListener('keydown', onKeyDown)
    // closed by a button: drop its history entry. If something already navigated elsewhere, leave history alone.
    if (shownId() === entry.id) stepBack()
  })
}

export function useModalHistory(onClose: () => void): void {
  const [id] = useState(() => `m${++count}-${Date.now()}`)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => {
    const mounted = open(id, () => close.current())
    return () => release(mounted)
  }, [id])
}
