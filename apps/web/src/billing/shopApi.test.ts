import { describe, expect, it, vi } from 'vitest'
import { ApiProblem } from '../auth/api'
import { saveShop } from './shopApi'

const cfg = { apiBase: '/api', deviceToken: 'tzd.a.b.c' }
const staff = { userId: 'owner-1', pin: '482915' }
const body = { name: 'Rao Stores', gstMode: 'non_gst' as const, address: '12 MG Road' }

describe('saveShop', () => {
  it('puts the shop with the device token and the owner PIN headers', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: 'biz-1', ...body }), { status: 200 }))
    await expect(saveShop(cfg, staff, 'biz-1', body, fetchImpl)).resolves.toMatchObject({ id: 'biz-1', name: 'Rao Stores' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/identity/businesses/biz-1')
    expect(init.method).toBe('PUT')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tzd.a.b.c', 'X-Staff-Id': 'owner-1', 'X-Staff-Pin': '482915' })
    expect(JSON.parse(init.body as string)).toEqual(body)
  })

  it('throws the server code on refusal', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 'pin_locked' }), { status: 401 }))
    const error = await saveShop(cfg, staff, 'biz-1', body, fetchImpl).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiProblem)
    expect((error as ApiProblem).code).toBe('pin_locked')
  })
})
