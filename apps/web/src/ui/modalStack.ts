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
}

let stack: Entry[] = []
let count = 0

const shownId = (): string | undefined => (window.history.state as { modal?: string } | null)?.modal

function onPopState() {
  const top = stack[stack.length - 1]
  // the entry now showing is not the top pop-up's: the person went back past it
  if (top && !top.leaving && shownId() !== top.id) top.close()
}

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
  const entry: Entry = { id, close, leaving: false }
  if (stack.length === 0) {
    window.addEventListener('popstate', onPopState)
    window.addEventListener('keydown', onKeyDown)
  }
  // one pop-up replacing another in the same step takes over its history entry rather than adding a second
  const replaces = stack.some((e) => e.leaving && e.id === shownId())
  stack.push(entry)
  if (replaces) window.history.replaceState({ modal: id }, '')
  else window.history.pushState({ modal: id }, '')
  return entry
}

function release(entry: Entry) {
  entry.leaving = true
  queueMicrotask(() => {
    if (!entry.leaving) return
    stack = stack.filter((e) => e !== entry)
    if (stack.length === 0) {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('keydown', onKeyDown)
    }
    // closed by a button: drop its history entry. If something already navigated elsewhere, leave history alone.
    if (shownId() === entry.id) window.history.back()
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
