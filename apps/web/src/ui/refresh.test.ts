import { afterEach, describe, expect, it, vi } from 'vitest'
import { APPROVERS_CHANGED, cacheApprovers } from '../billing/approvals'
import { refreshApprovers } from './refresh'

vi.mock('../billing/approvals', async (original) => ({ ...(await original<typeof import('../billing/approvals')>()), cacheApprovers: vi.fn() }))

const cfg = { apiBase: '/api', deviceToken: 't' }
afterEach(() => vi.resetAllMocks())

describe('refreshApprovers', () => {
  it('tries again after a failure, so a new owner PIN reaches the phone', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('slow network'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValue(new Response('[]', { status: 200 }))
    await refreshApprovers({} as never, cfg, fetchImpl, 0)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(cacheApprovers).toHaveBeenCalledTimes(1)
  })

  it('gives up quietly: billing goes on', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('offline'))
    await expect(refreshApprovers({} as never, cfg, fetchImpl, 0)).resolves.toBeUndefined()
    expect(cacheApprovers).not.toHaveBeenCalled()
  })
})

describe('cacheApprovers', () => {
  it('tells the screens that the owner PINs changed', async () => {
    const real = await vi.importActual<typeof import('../billing/approvals')>('../billing/approvals')
    const heard = vi.fn()
    window.addEventListener(APPROVERS_CHANGED, heard)
    await real.cacheApprovers({ writeTransaction: async (work: (tx: unknown) => Promise<void>) => work({ execute: async () => {} }) } as never, [])
    window.removeEventListener(APPROVERS_CHANGED, heard)
    expect(heard).toHaveBeenCalled()
  })
})
