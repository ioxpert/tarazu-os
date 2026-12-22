import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiProblem } from '../auth/api'
import { defaultProfile } from '../billing/settings'
import { loadShop, saveShop } from '../billing/shopApi'
import type { MerchantProfile } from '../billing/types'
import { APPROVERS_CHANGED } from '../billing/approvals'
import { initI18n } from '../i18n'
import { ShopSettings } from './ShopSettings'

vi.mock('../billing/shopApi', () => ({ saveShop: vi.fn(), loadShop: vi.fn() }))

let profile: MerchantProfile
let owners: { id: string; display_name: string }[]
const setProfile = vi.fn(async () => {})
const db = { getAll: async () => owners }
const config = { apiBase: '/api', deviceToken: 't' }
vi.mock('./app', () => ({ useApp: () => ({ profile, setProfile, db, config }) }))

const online = (value: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value)
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } })
const saveButton = () => screen.getByTestId('shop-save')

async function renderForm() {
  render(<ShopSettings />)
  await screen.findByTestId('shop-pin')
}

beforeAll(async () => {
  await initI18n()
})
beforeEach(() => {
  profile = { ...defaultProfile(), businessId: 'biz-1', businessName: 'Rao Stores' }
  owners = [{ id: 'owner-1', display_name: 'Asha' }]
  online(true)
  // the server knows what this phone knows, unless a test says otherwise
  vi.mocked(loadShop).mockImplementation(async () => ({ id: 'biz-1', name: profile.businessName, gstMode: profile.gstMode, gstin: profile.gstin, stateCode: profile.stateCode, upiVpa: profile.upiVpa, address: profile.address, phone: profile.phone }))
})
afterEach(() => vi.resetAllMocks())

describe('ShopSettings', () => {
  it('blocks a missing or wrong GSTIN without a request', async () => {
    await renderForm()
    fireEvent.click(screen.getByTestId('shop-gst-regular'))
    type('shop-pin', '482915')
    fireEvent.click(saveButton())
    expect(await screen.findByText(/enter the 15-character gstin/i)).toBeInTheDocument()
    type('shop-gstin', '27ABC')
    fireEvent.click(saveButton())
    expect(saveShop).not.toHaveBeenCalled()
  })

  it('cannot save offline', async () => {
    online(false)
    await renderForm()
    type('shop-pin', '482915')
    expect(saveButton()).toBeDisabled()
    expect(screen.getByText(/connect to the internet/i)).toBeInTheDocument()
  })

  it.each([
    ['invalid_pin', /owner pin is not right/i],
    ['pin_locked', /too many wrong pins/i],
  ])('says what %s means', async (code, text) => {
    vi.mocked(saveShop).mockRejectedValue(new ApiProblem(401, code, ''))
    await renderForm()
    type('shop-pin', '000000')
    fireEvent.click(saveButton())
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(setProfile).not.toHaveBeenCalled()
  })

  it('keeps the server answer, state code taken from the GSTIN', async () => {
    vi.mocked(saveShop).mockImplementation(async (_c, _s, id, body) => ({ id, ...body }))
    await renderForm()
    fireEvent.click(screen.getByTestId('shop-gst-regular'))
    type('shop-gstin', '27aapfu0939f1zv')
    type('shop-pin', '482915')
    fireEvent.click(saveButton())
    await waitFor(() => expect(setProfile).toHaveBeenCalled())
    expect(setProfile).toHaveBeenCalledWith(expect.objectContaining({ gstMode: 'regular', gstin: '27AAPFU0939F1ZV', stateCode: '27' }))
  })

  it('leaves cleared UPI, address and phone cleared', async () => {
    profile = { ...profile, upiVpa: 'rao@okbank', address: '12 MG Road', phone: '9876543210' }
    vi.mocked(saveShop).mockImplementation(async (_c, _s, id, body) => ({ id, ...body }))
    await renderForm()
    type('set-vpa', '')
    type('shop-address', '')
    type('shop-phone', '')
    type('shop-pin', '482915')
    fireEvent.click(saveButton())
    await waitFor(() => expect(setProfile).toHaveBeenCalledWith(expect.objectContaining({ upiVpa: null, address: null, phone: null })))
  })

  it("shows the server's details, not this phone's old ones, before it lets anyone save", async () => {
    vi.mocked(loadShop).mockResolvedValue({ id: 'biz-1', name: 'Rao Traders', gstMode: 'regular', gstin: '27AAPFU0939F1ZV', stateCode: '27' })
    vi.mocked(saveShop).mockImplementation(async (_c, _s, id, body) => ({ id, ...body }))
    await renderForm()
    await waitFor(() => expect(screen.getByTestId('shop-name')).toHaveValue('Rao Traders'))
    type('shop-pin', '482915')
    fireEvent.click(saveButton())
    await waitFor(() => expect(saveShop).toHaveBeenCalled())
    expect(vi.mocked(saveShop).mock.calls[0][3]).toMatchObject({ gstMode: 'regular', gstin: '27AAPFU0939F1ZV' })
  })

  it('cannot save until the current details have loaded, and can try again', async () => {
    vi.mocked(loadShop).mockRejectedValueOnce(new TypeError('offline'))
    await renderForm()
    type('shop-pin', '482915')
    expect(saveButton()).toBeDisabled()
    fireEvent.click(await screen.findByRole('button', { name: /try again/i }))
    await waitFor(() => expect(saveButton()).toBeEnabled())
  })

  it('sees an owner PIN that arrives after the screen opened', async () => {
    owners = []
    render(<ShopSettings />)
    await screen.findByRole('link', { name: /set owner pin/i })
    owners = [{ id: 'owner-1', display_name: 'Asha' }]
    act(() => void window.dispatchEvent(new Event(APPROVERS_CHANGED)))
    expect(await screen.findByTestId('shop-pin')).toBeInTheDocument()
  })

  it('offers to set an owner PIN when this phone has none', async () => {
    owners = []
    render(<ShopSettings />)
    expect(await screen.findByRole('link', { name: /set owner pin/i })).toHaveAttribute('href', '#/account/pin')
    expect(saveButton()).toBeDisabled()
  })
})
