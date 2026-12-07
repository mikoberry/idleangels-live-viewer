import React from 'react'
import { LANGS } from '../i18n/messages.js'
import { getLang, setLang, t, useLang } from '../i18n/index.js'

export default function LanguageSwitch() {
  useLang()
  const active = getLang()
  return (
    <div className="lang-switch" title={t('lang.title')} role="group" aria-label={t('lang.title')}>
      {LANGS.map((lang) => (
        <button
          key={lang.id}
          type="button"
          className={active === lang.id ? 'active' : ''}
          title={lang.full}
          aria-pressed={active === lang.id}
          onClick={() => setLang(lang.id)}
        >
          {lang.label}
        </button>
      ))}
    </div>
  )
}
