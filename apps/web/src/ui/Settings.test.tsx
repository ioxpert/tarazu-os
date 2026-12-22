import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyOwnerPinGuarded } from '../billing/approvals'
import { savePolicy } from '../billing/policy'
import { initI18n } from '../i18n'
import SettingsScreen from './Settings'

vi.mock('../billing/policy', () => ({ savePolicy: vi.fn() }))
vi.mock('../billing/approvals', async (original) => ({ ...(await original<typeof import('../billing/approvals')>()), verifyOwnerPinGuarded: vi.fn() }))
vi.mock('./ShopSettings', () => ({ ShopSettings: () => null }))
vi.mock('./PairCounter', () => ({ PairCounter: () => null }))
vi.mock('./DataSettings', () => ({ DataSettings: () => null }))
vi.mock('../sync/SyncStatusBadge', () => ({ SyncStatusBadge: () => null }))
vi.mock('./printing', () => ({ DEFAULT_PRINTER: { kind: null, widthMm: 58, lang: 'en', autoPrint: false }, loadPrinterSettings: async () => ({ kind: null, widthMm: 58, lang: 'en', autoPrint: false }), savePrinterSettings: vi.fn(), connectPrinter: vi.fn() }))

const app = {
  profile: { rounding: 'nearest_rupee', businessId: 'biz-1' },
  policy: { maxCashierDiscountBp: 1000 },
  db: { getAll: async () => [{ id: 'owner-1' }] },
  setProfile: vi.fn(),
  setPolicy: vi.fn(),
}
vi.mock('./app', () => ({ useApp: () => app }))

beforeAll(async () => {
  await initI18n()
})
beforeEach(() => vi.clearAllMocks())

const limit = () => screen.getByTestId('set-max-discount')
const save = () => fireEvent.click(screen.getByTestId('save-settings'))
function ownerApproves() {
  vi.mocked(verifyOwnerPinGuarded).mockResolvedValue({ ok: true, approverUserId: 'owner-1', displayName: 'Asha' })
  for (const d of '482915') fireEvent.click(screen.getByRole('button', { name: d }))
  fireEvent.click(screen.getByTestId('approval-confirm'))
}

describe('the cashier discount limit', () => {
  it('does not change until the owner enters their PIN', async () => {
    render(<SettingsScreen />)
    fireEvent.change(limit(), { target: { value: '50' } })
    save()
    expect(await screen.findByTestId('approval-modal')).toBeInTheDocument()
    // nothing logs a settings change, so the dialog neither claims to nor asks why
    expect(screen.getByTestId('approval-modal')).not.toHaveTextContent(/recorded/i)
    expect(screen.queryByLabelText(/reason/i)).not.toBeInTheDocument()
    expect(savePolicy).not.toHaveBeenCalled()
    ownerApproves()
    await waitFor(() => expect(savePolicy).toHaveBeenCalledWith(app.db, { maxCashierDiscountBp: 5000 }))
    expect(app.setPolicy).toHaveBeenCalledWith({ maxCashierDiscountBp: 5000 })
    expect(screen.queryByTestId('approval-modal')).not.toBeInTheDocument()
  })

  it('stays as it was when the PIN screen is closed', async () => {
    render(<SettingsScreen />)
    fireEvent.change(limit(), { target: { value: '50' } })
    save()
    fireEvent.click(await screen.findByRole('button', { name: /close/i }))
    expect(savePolicy).not.toHaveBeenCalled()
    expect(app.setProfile).not.toHaveBeenCalled()
  })

  it('needs no PIN to save rounding with the limit unchanged', async () => {
    render(<SettingsScreen />)
    fireEvent.click(screen.getByRole('checkbox', { name: /round/i }))
    save()
    await waitFor(() => expect(app.setProfile).toHaveBeenCalledWith({ ...app.profile, rounding: 'none' }))
    expect(screen.queryByTestId('approval-modal')).not.toBeInTheDocument()
  })
})
