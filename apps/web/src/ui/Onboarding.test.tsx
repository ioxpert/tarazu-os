import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import OnboardingScreen from './Onboarding'

let finishSeeding: () => void
vi.mock('../catalogue/seed', () => ({ seedStarterPack: () => new Promise<void>((resolve) => (finishSeeding = resolve)) }))
const app = { db: {}, rt: { writer: {}, config: {}, refresh: async () => {} }, reload: async () => {} }
vi.mock('./app', () => ({ useApp: () => app }))

beforeAll(async () => {
  await initI18n()
})

describe('choosing a starter pack', () => {
  it('does not pull the shopkeeper back to Home when loading finishes after they moved on', async () => {
    const { unmount } = render(<OnboardingScreen />)
    fireEvent.click(screen.getByTestId('pack-grocery'))
    // the first items make Home appear while the rest still load; the shopkeeper opens Bill
    unmount()
    window.location.hash = '#/bill'
    await act(async () => finishSeeding())
    expect(window.location.hash).toBe('#/bill')
  })
})
