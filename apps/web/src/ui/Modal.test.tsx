import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { Modal } from './common'

beforeAll(async () => {
  await initI18n()
})
beforeEach(async () => {
  // the last test's pop-up steps back as it is unmounted; the app writes no history until that has landed, nor do we
  await new Promise((r) => setTimeout(r, 30))
  window.history.pushState(null, '', '#/bill')
})

/** Closing really unmounts, as in the app. */
function Screen({ onClose, inside }: { onClose: () => void; inside?: string }) {
  const [open, setOpen] = useState(true)
  return open ? (
    <Modal title="Discount" testId="m" onClose={() => { onClose(); setOpen(false) }}>
      <button type="button" data-testid="go" onClick={() => { window.location.hash = inside ?? '/stock'; setOpen(false) }}>go</button>
    </Modal>
  ) : null
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))
const back = async () => {
  await act(async () => window.history.back())
  await settle()
}

describe('pop-ups and the Back button', () => {
  it('stays open once mounted', async () => {
    const onClose = vi.fn()
    render(<StrictMode><Screen onClose={onClose} /></StrictMode>)
    await settle()
    expect(screen.getByTestId('m')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(window.history.state?.modal).toBeDefined()
  })

  it('closes on Escape, once, and leaves no history entry behind', async () => {
    const onClose = vi.fn()
    render(<StrictMode><Screen onClose={onClose} /></StrictMode>)
    await settle()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(window.history.state).toBeNull())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('#/bill')
  })

  it('closes on Back, once, and stays on the screen', async () => {
    const onClose = vi.fn()
    render(<StrictMode><Screen onClose={onClose} /></StrictMode>)
    await settle()
    await back()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('m')).not.toBeInTheDocument()
    expect(window.location.hash).toBe('#/bill')
  })

  it('closes only the top one of two', async () => {
    const under = vi.fn()
    const over = vi.fn()
    render(<StrictMode><Screen onClose={under} /><Screen onClose={over} /></StrictMode>)
    await settle()
    fireEvent.keyDown(window, { key: 'Escape' })
    await settle()
    expect(over).toHaveBeenCalledTimes(1)
    expect(under).not.toHaveBeenCalled()
    await back()
    expect(under).toHaveBeenCalledTimes(1)
  })

  it('does not go back when the pop-up itself moved to another screen', async () => {
    render(<StrictMode><Screen onClose={vi.fn()} /></StrictMode>)
    await settle()
    fireEvent.click(screen.getByTestId('go'))
    await settle()
    expect(window.location.hash).toBe('#/stock')
  })
})
