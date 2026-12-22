import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { App } from './App'
import { initI18n } from './i18n'

beforeAll(async () => {
  await initI18n()
})
afterEach(() => {
  localStorage.clear()
  window.location.hash = ''
})

describe('App', () => {
  it('offers a new shop or sign-in on an unlinked phone', async () => {
    render(<App />)
    expect(await screen.findByTestId('welcome-screen')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New shop' })).toBeInTheDocument()
  })

  it('keeps pairing reachable in dev builds, without a server field', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: /pairing code/i }))
    expect(await screen.findByTestId('setup-screen')).toBeInTheDocument()
    expect(screen.queryByLabelText(/server/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled()
    await userEvent.type(screen.getByTestId('setup-token'), 'tzd.x')
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
  })

  it.each(['#/account/new', '#/onboarding'])('opens sign-up at %s', async (hash) => {
    window.location.hash = hash
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'New shop' })).toBeInTheDocument()
  })
})
