import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { PinStep } from './PinStep'

beforeAll(async () => {
  await initI18n()
})

function enter(pin: string, again: string) {
  const onSave = vi.fn(async () => {})
  const onSkip = vi.fn()
  render(<PinStep onSave={onSave} onSkip={onSkip} />)
  fireEvent.change(screen.getByLabelText(/^owner pin/i), { target: { value: pin } })
  fireEvent.change(screen.getByLabelText(/enter the pin again/i), { target: { value: again } })
  fireEvent.click(screen.getByRole('button', { name: /save pin/i }))
  return { onSave, onSkip }
}

describe('PinStep', () => {
  it.each([
    ['12345', '12345', /6 to 8 digits/i],
    ['12345a', '12345a', /6 to 8 digits/i],
    ['123456', '123457', /do not match/i],
  ])('rejects %s / %s without saving', (pin, again, message) => {
    const { onSave } = enter(pin, again)
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('saves a good PIN, and can be skipped', async () => {
    const { onSave, onSkip } = enter('482915', '482915')
    expect(onSave).toHaveBeenCalledWith('482915')
    await waitFor(() => expect(screen.getByRole('button', { name: /skip for now/i })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }))
    expect(onSkip).toHaveBeenCalled()
  })
})
