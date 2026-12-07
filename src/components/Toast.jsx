import { useEffect, useState } from 'react'
import { t, useLang } from '../i18n/index.js'

const VISIBLE_MS = 3200
const LEAVE_MS = 220

/**
 * 轻量 message 提示：右下角浮层，自动消失。
 * toast = { id, type: 'success' | 'error' | 'info', message }
 * 由 App 用 key={toast.id} 挂载，每次新提示都会重新计时。
 */
export default function Toast({ toast, onDismiss }) {
  useLang()
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    if (!toast) return undefined
    const hide = setTimeout(() => setLeaving(true), VISIBLE_MS)
    const remove = setTimeout(onDismiss, VISIBLE_MS + LEAVE_MS)
    return () => {
      clearTimeout(hide)
      clearTimeout(remove)
    }
  }, [toast, onDismiss])

  if (!toast) return null

  return (
    <div className="toast-viewport" aria-live="polite">
      <div className={`toast toast-${toast.type || 'info'}${leaving ? ' leaving' : ''}`} role="status">
        <span className="toast-dot" aria-hidden="true" />
        <span className="toast-text">{toast.message}</span>
        <button className="toast-close" onClick={onDismiss} aria-label={t('toast.close')} title={t('common.close')}>×</button>
      </div>
    </div>
  )
}
