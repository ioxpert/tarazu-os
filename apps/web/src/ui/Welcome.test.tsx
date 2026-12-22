import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n, LANGUAGES, setLanguage, storedLanguage } from '../i18n'
import { ApprovalModal } from './common'
import Welcome from './Welcome'

beforeAll(async () => {
  await initI18n()
})
afterEach(async () => {
  await setLanguage('en')
  localStorage.clear()
})

describe('Welcome', () => {
  it('offers New shop and Sign in, and no pairing code outside dev', () => {
    render(<Welcome onPair={undefined} />)
    expect(screen.getByRole('link', { name: /new shop/i })).toHaveAttribute('href', '#/account/new')
    expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute('href', '#/account/signin')
    expect(screen.queryByRole('button', { name: /pairing code/i })).not.toBeInTheDocument()
  })

  it('keeps the pairing code for dev builds', () => {
    const onPair = vi.fn()
    render(<Welcome onPair={onPair} />)
    fireEvent.click(screen.getByRole('button', { name: /pairing code/i }))
    expect(onPair).toHaveBeenCalled()
  })

  it('translates when Hindi is chosen', async () => {
    render(<Welcome />)
    fireEvent.click(screen.getByTestId('lang-hi'))
    expect(await screen.findByRole('link', { name: /नई दुकान/ })).toBeInTheDocument()
  })

  it('offers only translated languages; an old Punjabi choice falls back to English', () => {
    expect(LANGUAGES.map((l) => l.code)).toEqual(['en', 'hi'])
    localStorage.setItem('tarazu.lang', 'pa')
    expect(storedLanguage()).toBe('en')
  })
})

describe('approval with no owner PIN on this phone', () => {
  it('links to setting one', async () => {
    const db = { getAll: async () => [], execute: async () => {} }
    render(<ApprovalModal db={db as never} title="Approve" onApproved={() => {}} onCancel={() => {}} />)
    expect(await screen.findByRole('link', { name: /set owner pin/i })).toHaveAttribute('href', '#/account/pin')
  })
})
