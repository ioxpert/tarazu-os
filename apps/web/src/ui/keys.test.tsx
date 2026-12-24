import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { splitQuantity } from './Bill'
import { Keypad } from './components'
import { useShortcuts } from './keys'

beforeAll(async () => {
  await initI18n()
})

const done = vi.fn()
function Pad() {
  const [v, setV] = useState('40')
  return (
    <div className="screen">
      <output data-testid="v">{v}</output>
      <input data-testid="field" />
      <Keypad value={v} onChange={setV} decimal />
      <button type="button" className="btn-primary" onClick={done}>Done</button>
    </div>
  )
}
/** Keys `gap` ms apart, on a clock of their own. */
let clock = 1000
const press = (keys: string[], gap: number, target: Element | Window = window) => {
  for (const key of keys) {
    clock += gap
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    Object.defineProperty(e, 'timeStamp', { value: clock })
    fireEvent(target, e)
  }
}
const value = () => screen.getByTestId('v').textContent

describe('the keyboard on a keypad', () => {
  it('types, deletes and finishes', () => {
    done.mockClear()
    render(<Pad />)
    press(['Backspace', 'Backspace', '5', '0', '.', '5'], 120)
    expect(value()).toBe('50.5')
    press(['Enter'], 120)
    expect(done).toHaveBeenCalledTimes(1)
  })
  it('takes a scanner burst back out, its Enter too', () => {
    done.mockClear()
    render(<Pad />)
    clock += 1000
    press([...'8901719101236', 'Enter'], 8)
    expect(value()).toBe('40')
    expect(done).not.toHaveBeenCalled()
  })
  it('leaves a text field alone', () => {
    done.mockClear()
    render(<Pad />)
    press(['7', 'Enter'], 120, screen.getByTestId('field'))
    expect(value()).toBe('40')
    expect(done).not.toHaveBeenCalled()
  })
})

describe('shortcuts', () => {
  it('fire once however long the key is held, and not behind a pop-up', () => {
    const pay = vi.fn()
    const S = ({ modal }: { modal: boolean }) => {
      useShortcuts({ F9: pay })
      return modal ? <div className="modal" /> : null
    }
    const { rerender } = render(<S modal={false} />)
    fireEvent.keyDown(window, { key: 'F9' })
    fireEvent.keyDown(window, { key: 'F9', repeat: true })
    expect(pay).toHaveBeenCalledTimes(1)
    rerender(<S modal />)
    fireEvent.keyDown(window, { key: 'F9' })
    expect(pay).toHaveBeenCalledTimes(1)
  })
})

it.each([
  ['3*parle', 3000, 'parle'],
  ['1.5 * sugar', 1500, 'sugar'],
  ['3*', 3000, ''],
  ['parle', 1000, 'parle'],
  ['0*parle', null, 'parle'],
  ['7up', 1000, '7up'],
])('splitQuantity(%s)', (text, qtyMilli, rest) => {
  expect(splitQuantity(text)).toMatchObject({ qtyMilli, rest })
})
