import { beforeEach, describe, expect, it } from 'vitest'
import { adoptDeviceCode, loadSyncConfig, saveSyncConfig, type SyncConfig } from './config'

const config = (): SyncConfig => ({ apiBase: '/api', deviceToken: 't', deviceId: 'd', storeId: 's', tenantId: 'm' })

beforeEach(() => localStorage.clear())

describe('adoptDeviceCode', () => {
  it('gives a device that was set up before counter codes its code, now and after a restart', () => {
    const c = config()
    saveSyncConfig(c)
    adoptDeviceCode(c, 'A2')
    expect(c.deviceCode).toBe('A2')
    expect(loadSyncConfig()?.deviceCode).toBe('A2')
  })

  it('changes nothing when the server sends none', () => {
    const c = { ...config(), deviceCode: 'A2' }
    saveSyncConfig(c)
    adoptDeviceCode(c, null)
    expect(loadSyncConfig()?.deviceCode).toBe('A2')
  })
})
