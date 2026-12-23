import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountMode } from './onboarding/OnboardingPage'
import { requestPersistence } from './lib/storage'
import { AppProvider, useApp } from './ui/app'
import { Banner } from './ui/components'
import HomeScreen from './ui/Home'
import { useRoute } from './ui/router'
import { UpdateSlot } from './ui/UpdateBar'

const HARNESS_ENABLED = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEV_HARNESS === 'true'
// Lazy: the harness (and PowerSync with SQLite WASM behind it) never loads unless this route is opened.
const SyncHarness = lazy(() => import('./dev/SyncHarness'))
const DemoDataScreen = lazy(() => import('./dev/DemoScreen'))

// Every screen but Home is its own chunk: the first load stays small and the rest is precached by the service worker.
const BillScreen = lazy(() => import('./ui/Bill'))
const TenderScreen = lazy(() => import('./ui/Tender'))
const ReceiptScreen = lazy(() => import('./ui/Receipt'))
const ReturnsScreen = lazy(() => import('./ui/Returns'))
const StockScreen = lazy(() => import('./ui/Stock'))
const ItemFormScreen = lazy(() => import('./ui/ItemForm'))
const PurchaseRoutes = lazy(() => import('./ui/Purchase'))
const ItemDetailScreen = lazy(() => import('./ui/Stock').then((m) => ({ default: ItemDetailRoute(m.ItemDetail) })))
const KhataScreen = lazy(() => import('./ui/Khata'))
const HistoryScreen = lazy(() => import('./ui/History'))
const ReportsScreen = lazy(() => import('./ui/Reports'))
const GstSummaryScreen = lazy(() => import('./ui/GstSummary'))
const ShiftScreen = lazy(() => import('./ui/Shift'))
const IssuesScreen = lazy(() => import('./ui/Issues'))
const SettingsScreen = lazy(() => import('./ui/Settings'))
const DataLostScreen = lazy(() => import('./ui/DataLost'))
const SetupScreen = lazy(() => import('./ui/Setup'))
const Welcome = lazy(() => import('./ui/Welcome'))
// Sign-up / sign-in with a one-time code (registers this phone and stores its sync config) and the owner PIN.
const OtpOnboardingPage = lazy(() => import('./onboarding/OnboardingPage'))
const OnboardingScreen = lazy(() => import('./ui/Onboarding'))

function ItemDetailRoute(Detail: (p: { id: string }) => React.ReactElement) {
  return function Route() {
    const r = useRoute()
    return <Detail id={r.segments[2] ?? ''} />
  }
}

/** Pairing codes stay for local development until a second counter can stay in step with the first. */
function FirstRun() {
  const [pairing, setPairing] = useState(false)
  if (pairing) return <SetupScreen />
  return <Welcome onPair={HARNESS_ENABLED ? () => setPairing(true) : undefined} />
}

const ACCOUNT_MODES: Record<string, AccountMode> = { new: 'signup', signin: 'signin', pin: 'pin' }

function Routes() {
  const { t } = useTranslation()
  const app = useApp()
  const route = useRoute()
  const first = route.segments[0] ?? ''

  if (app.status === 'no_config') return <FirstRun />
  if (app.status === 'data_lost') return <DataLostScreen />
  if (app.status === 'starting') return <p role="status" style={{ padding: 16 }}>{t('common.loading')}</p>
  if (app.status === 'error') return <div style={{ padding: 16 }}><Banner kind="error">{t('app.startFailed')}</Banner></div>

  const skipped = (() => {
    try {
      return sessionStorage.getItem('tarazu.skipOnboarding') === '1'
    } catch {
      return false
    }
  })()
  if (!app.hasCatalogue && !skipped && first === '') return <OnboardingScreen />

  switch (first) {
    case 'bill': return <BillScreen />
    case 'tender': return <TenderScreen />
    case 'receipt': return <ReceiptScreen />
    case 'returns': return <ReturnsScreen />
    case 'stock':
      if (route.segments[1] === 'new') return <ItemFormScreen />
      if (route.segments[1] === 'item' && route.segments[3] === 'edit') return <ItemFormScreen key={route.segments[2]} editId={route.segments[2]} />
      if (route.segments[1] === 'item') return <ItemDetailScreen />
      if (['in', 'purchases', 'purchase', 'suppliers', 'supplier'].includes(route.segments[1] ?? '')) return <PurchaseRoutes />
      return <StockScreen />
    case 'khata': return <KhataScreen />
    case 'history': return <HistoryScreen />
    case 'reports': return route.segments[1] === 'gst' ? <GstSummaryScreen /> : <ReportsScreen />
    case 'shift': return <ShiftScreen />
    case 'issues': return <IssuesScreen />
    case 'settings': return <SettingsScreen />
    case 'demo': return HARNESS_ENABLED ? <DemoDataScreen /> : <HomeScreen />
    default: return <HomeScreen />
  }
}

export function App() {
  const { t } = useTranslation()
  const harness = HARNESS_ENABLED && window.location.hash === '#/dev/sync'
  const route = useRoute()
  const [section, page] = route.segments
  const account: AccountMode | undefined = section === 'onboarding' ? 'signup' : section === 'account' ? ACCOUNT_MODES[page ?? ''] : undefined

  useEffect(() => {
    void requestPersistence()
  }, [])

  if (account) {
    return (
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <div className="app">
          <OtpOnboardingPage key={account} mode={account} />
        </div>
      </Suspense>
    )
  }

  if (harness) {
    return (
      <Suspense fallback={<p>Loading harness…</p>}>
        <SyncHarness />
      </Suspense>
    )
  }

  return (
    <AppProvider>
      <div className="app">
        <UpdateSlot />
        <Suspense fallback={<p role="status" style={{ padding: 16 }}>{t('common.loading')}</p>}>
          <Routes />
        </Suspense>
      </div>
    </AppProvider>
  )
}
