import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LANGUAGES, setLanguage, storedLanguage, type LanguageCode } from '../i18n'
import { Button, Screen } from './components'

/** First run on a phone with no shop: pick a language, then start a shop or sign in to one. */
export default function Welcome({ onPair }: { onPair?: () => void }) {
  const { t } = useTranslation()
  const [lang, setLang] = useState<LanguageCode>(storedLanguage())
  return (
    <Screen testId="welcome-screen">
      <div className="screen-body">
        <h1>{t('welcome.title')}</h1>
        <p className="muted">{t('welcome.explain')}</p>
        <div className="chips" role="group" aria-label={t('settings.language')}>
          {LANGUAGES.map((l) => (
            <button type="button" key={l.code} className="chip" aria-pressed={lang === l.code} onClick={() => { setLang(l.code); void setLanguage(l.code) }} data-testid={`lang-${l.code}`}>{l.label}</button>
          ))}
        </div>
        <a className="btn btn-primary" href="#/account/new">{t('welcome.newShop')}</a>
        <a className="btn btn-secondary" href="#/account/signin">{t('welcome.signIn')}</a>
        {onPair && <Button variant="ghost" onClick={onPair}>{t('welcome.pair')}</Button>}
      </div>
    </Screen>
  )
}
