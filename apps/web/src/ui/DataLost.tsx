import { useTranslation } from 'react-i18next'
import { startOnFreshDatabase } from '../sync/config'
import { Banner, Button, Screen } from './components'
import { navigate } from './router'

/** The phone's own records are gone. Selling stays closed until the owner signs in, which makes this a new counter. */
export default function DataLostScreen() {
  const { t } = useTranslation()
  return (
    <Screen testId="data-lost-screen">
      <div className="screen-body">
        <h1>{t('dataLost.title')}</h1>
        <Banner kind="error">{t('dataLost.what')}</Banner>
        <ul>
          <li>{t('dataLost.safe')}</li>
          <li>{t('dataLost.gone')}</li>
          <li>{t('dataLost.notYet')}</li>
        </ul>
        <p>{t('dataLost.next')}</p>
        <Button variant="primary" onClick={() => { startOnFreshDatabase(); navigate('/account/signin') }} data-testid="data-lost-signin">{t('welcome.signIn')}</Button>
      </div>
    </Screen>
  )
}
