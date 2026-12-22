import { useState } from 'react'
import { seedStarterPack } from '../catalogue/seed'
import type { StoreType } from '../catalogue/starterPack/types'
import { useApp } from '../ui/app'
import { Banner, Button, Header, Screen } from '../ui/components'
import { navigate } from '../ui/router'
import { seedDemoData } from './demoData'

/** DEV ONLY (#/demo): one tap fills this device with demo trade. Plain English on purpose: merchants never see it. */
export default function DemoDataScreen() {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null)

  const load = async (type: StoreType | null) => {
    if (!app.rt || !app.db) return
    const { tenantId, storeId, deviceId, actorUserId } = app.rt.config
    const scope = { tenantId, storeId, deviceId, actorUserId: actorUserId ?? null }
    setBusy(true)
    try {
      setMsg({ kind: 'info', text: 'Loading…' })
      if (type) await seedStarterPack(app.rt.writer, app.db, scope, type)
      const done = await seedDemoData(app.rt.writer, app.db, scope, {
        onProgress: (d, total) => setMsg({ kind: 'info', text: `Creating sales: day ${d} of ${total}` }),
      })
      void app.rt.refresh()
      await app.reload()
      setMsg({ kind: 'ok', text: done ? `Added ${done.bills} bills and ${done.customers} customers.` : 'This device already has demo data.' })
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen testId="demo-screen">
      <Header title="Demo data" />
      <div className="screen-body">
        <p className="muted">Adds two weeks of made-up sales, customers, suppliers and stock to this device.</p>
        {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
        {app.hasCatalogue ? (
          <Button variant="primary" disabled={busy} onClick={() => void load(null)} data-testid="demo-load">Load demo data</Button>
        ) : (
          <>
            <Button variant="primary" disabled={busy} onClick={() => void load('grocery')} data-testid="demo-grocery">Grocery / Kirana demo</Button>
            <Button disabled={busy} onClick={() => void load('general')} data-testid="demo-general">General store demo</Button>
          </>
        )}
        <Button onClick={() => navigate('/')}>Go to home</Button>
      </div>
    </Screen>
  )
}
