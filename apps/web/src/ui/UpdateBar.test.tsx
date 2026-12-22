import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CartLine } from '../billing/types'
import { initI18n } from '../i18n'
import { billStore } from './billStore'
import { UpdateBar } from './UpdateBar'

const line: CartLine = {
  lineId: 'l1', productId: 'p1', name: 'Parle-G', localName: null, hsn: null, qtyMilli: 1000, unit: 'piece',
  unitPricePaise: 500, priceSource: 'retail', taxInclusive: true, taxRateBp: 0, taxRateSource: 'none', discount: null,
}

beforeAll(async () => {
  await initI18n()
})
beforeEach(() => {
  billStore.clear()
  window.location.hash = ''
})

describe('a new version of the app', () => {
  it('is applied at once on the home screen with no bill open', () => {
    const apply = vi.fn()
    render(<UpdateBar apply={apply} />)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('waits while a bill is open, until the cashier asks for it', () => {
    billStore.addLine(line)
    const apply = vi.fn()
    render(<UpdateBar apply={apply} />)
    expect(apply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('update-apply'))
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('waits on another screen, where something typed would be lost', () => {
    window.location.hash = '#/stock/in'
    const apply = vi.fn()
    render(<UpdateBar apply={apply} />)
    expect(apply).not.toHaveBeenCalled()
    act(() => {
      window.location.hash = '#/'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(apply).toHaveBeenCalledTimes(1)
  })
})
