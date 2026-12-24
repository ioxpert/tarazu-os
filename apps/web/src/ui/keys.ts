import { useEffect, useRef, type RefObject } from 'react'

/** The pop-up on top, if any: keys belong to it alone. */
const topModal = (): Element | null => [...document.querySelectorAll('.modal')].at(-1) ?? null

const typing = (e: KeyboardEvent): boolean => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))

/**
 * Counter shortcuts of one screen, by key: 'F9', or 'Alt+1'. They work while the search box has focus, never while a
 * pop-up is open, and a key held down counts once (holding F9 must not pay and then confirm).
 */
export function useShortcuts(map: Record<string, (() => void) | undefined>) {
  const latest = useRef(map)
  useEffect(() => {
    latest.current = map
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
      const name = e.altKey ? `Alt+${e.code.replace(/^(Digit|Numpad)/, '')}` : e.key
      if (!(name in latest.current)) return
      e.preventDefault() // also when it does nothing now: F-keys must never fall through to the browser
      if (!e.repeat && !topModal()) latest.current[name]?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/** Longest gap between two keys of a barcode scanner, and the keys that make a burst (see catalogue/scanner.ts). */
const SCAN_GAP_MS = 40
const SCAN_KEYS = 3

/**
 * Lets the keyboard work an on-screen keypad: digits, point, Backspace, and Enter for the main button beside it.
 * A barcode scanner types too, so a burst is taken back out: a stray scan must never become an amount, nor its Enter
 * finish the sale.
 */
export function useKeypadKeys(ref: RefObject<HTMLElement | null>, value: string, press: (key: string) => void, reset: (value: string) => void) {
  const latest = useRef({ value, press, reset })
  useEffect(() => {
    latest.current = { value, press, reset }
  })
  useEffect(() => {
    let last = Number.NEGATIVE_INFINITY
    let run = 0
    let before = ''
    const onKey = (e: KeyboardEvent) => {
      const pad = ref.current
      if (!pad || e.ctrlKey || e.altKey || e.metaKey || e.isComposing || typing(e)) return
      const modal = topModal()
      if (modal && !modal.contains(pad)) return
      const { value, press, reset } = latest.current
      const quick = e.timeStamp - last <= SCAN_GAP_MS
      if (e.key.length === 1 && !e.repeat) {
        if (!quick) {
          run = 0
          before = value
        }
        run++
        last = e.timeStamp
        if (run >= SCAN_KEYS) {
          e.preventDefault()
          if (run === SCAN_KEYS) reset(before)
          return
        }
      }
      if (e.key === 'Enter') {
        const scanned = quick && run >= SCAN_KEYS
        run = 0
        if (scanned) return e.preventDefault()
        if (e.repeat || e.defaultPrevented) return
        // a focused button keeps its own Enter
        if (e.target instanceof Element && e.target.closest('button, a')) return
        e.preventDefault()
        pad.closest('.modal, .screen')?.querySelector<HTMLButtonElement>('.btn-primary:not(:disabled)')?.click()
        return
      }
      const key = e.key === 'Backspace' ? 'back' : e.key === ',' ? '.' : e.key
      if (!/^(\d|\.|back)$/.test(key)) return
      e.preventDefault()
      // typing an amount leaves the button tapped before it, so that Enter means the main button again
      pad.focus({ preventScroll: true })
      press(key)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ref])
}

/** useShortcuts for a screen that returns early while it has nothing to show, where a hook would come too late. */
export function Shortcuts({ map }: { map: Record<string, (() => void) | undefined> }) {
  useShortcuts(map)
  return null
}
