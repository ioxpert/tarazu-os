import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { updateCustomer } from '../khata/party'
import { EditParty } from './EditParty'

vi.mock('../khata/party', () => ({ updateCustomer: vi.fn(async () => {}) }))
const rt = { writer: 'w', config: { actorUserId: null }, refresh: async () => {} }
vi.mock('./app', () => ({ useApp: () => ({ rt }) }))

const party = { id: 'p1', name: 'Agarwal', phone: '9876543210', creditLimitPaise: 50_000, balancePaise: 0, oldestDays: 0 }
const onSaved = vi.fn(async () => {})
const show = (kind: 'customer' | 'supplier') => render(<EditParty party={party as never} kind={kind} onSaved={onSaved} onClose={() => {}} />)
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } })
const save = () => fireEvent.click(screen.getByTestId('ec-save'))

beforeAll(async () => {
  await initI18n()
})
beforeEach(() => vi.clearAllMocks())

describe('EditParty', () => {
  it('sends only what was changed', async () => {
    show('customer')
    type('ec-name', 'Agarwal Traders')
    save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(updateCustomer).toHaveBeenCalledWith('w', 'p1', { name: 'Agarwal Traders' }, null)
  })

  it('a supplier has no credit limit, and an empty phone removes it', async () => {
    show('supplier')
    expect(screen.queryByTestId('ec-limit')).toBeNull()
    expect(screen.getByText('Supplier name')).toBeInTheDocument()
    type('ec-phone', ' ')
    save()
    await waitFor(() => expect(updateCustomer).toHaveBeenCalledWith('w', 'p1', { phone: null }, null))
  })

  it('a limit that cannot be read is refused, never taken as no limit', async () => {
    show('customer')
    type('ec-limit', 'abc')
    save()
    expect(await screen.findByText('Check the credit limit.')).toBeInTheDocument()
    expect(updateCustomer).not.toHaveBeenCalled()
  })

  it('a GSTIN can be added to either', async () => {
    show('supplier')
    type('ec-gstin', '27aapfu0939f1zv')
    save()
    await waitFor(() => expect(updateCustomer).toHaveBeenCalledWith('w', 'p1', { gstin: '27AAPFU0939F1ZV' }, null))
  })

  it('a name is needed', () => {
    show('supplier')
    type('ec-name', '  ')
    expect(screen.getByTestId('ec-save')).toBeDisabled()
  })
})
