import { useSyncExternalStore } from 'react'
import type { Unit } from '../catalogue/types'
import type { PurchaseLineInput } from '../purchase/commit'

export interface DraftLine extends PurchaseLineInput {
  key: string
  name: string
  unit: Unit
}

export interface PurchaseDraft {
  supplier: { id: string; name: string } | null
  supplierRef: string
  lines: DraftLine[]
  /** Fixed for this purchase, so saving it twice cannot enter the stock twice. */
  requestId: string
}

/**
 * The supplier bill being entered. Kept outside the screen so that going to add a new item and coming back finds it as
 * it was. In memory only: unlike the bill, it does not survive a reload.
 */
const empty = (): PurchaseDraft => ({ supplier: null, supplierRef: '', lines: [], requestId: crypto.randomUUID() })
let state = empty()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export const purchaseStore = {
  get: (): PurchaseDraft => state,
  subscribe(l: () => void) {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  set(patch: Partial<Omit<PurchaseDraft, 'requestId'>>) {
    state = { ...state, ...patch }
    emit()
  },
  clear() {
    state = empty()
    emit()
  },
}

export function usePurchase(): PurchaseDraft {
  return useSyncExternalStore(purchaseStore.subscribe, purchaseStore.get)
}
