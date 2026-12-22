import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { initI18n, setLanguage } from '../i18n'
import { SyncStatusBadge } from './SyncStatusBadge'
import { syncStore } from './syncStore'

beforeAll(async () => {
  await initI18n()
})
afterEach(async () => {
  syncStore.reset()
  await setLanguage('en')
})

describe('SyncStatusBadge', () => {
  it('shows the three states as the store changes', () => {
    render(<SyncStatusBadge />)
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'saved_on_device')

    act(() => syncStore.update({ hasSynced: true, connected: true, lastSyncedAt: Date.now() }))
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'backed_up')
    expect(screen.getByText('Backed up')).toBeInTheDocument()

    act(() => syncStore.update({ pendingOps: 4 }))
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'saved_on_device')
    expect(screen.getByText(/4 entries unsent/)).toBeInTheDocument()

    act(() => syncStore.update({ authProblem: 'device_revoked' }))
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'action_required')
    expect(screen.getByRole('status')).toHaveAttribute('title', expect.stringContaining('revoked'))
  })

  it('speaks the shop\'s language', async () => {
    await setLanguage('hi')
    render(<SyncStatusBadge />)
    act(() => syncStore.update({ hasSynced: true, connected: true, lastSyncedAt: Date.now() }))
    expect(screen.getByText('बैकअप हो गया')).toBeInTheDocument()
    act(() => syncStore.update({ pendingOps: 4 }))
    expect(screen.getByText(/4 एंट्री नहीं भेजी गईं/)).toBeInTheDocument()
  })
})
