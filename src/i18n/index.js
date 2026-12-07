import { useSyncExternalStore } from 'react'
import { dictionaries } from './messages.js'

const STORAGE_KEY = 'idleangels-lang'

function initialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && dictionaries[saved]) return saved
  } catch {
    // localStorage 不可用时用默认语言
  }
  return 'zh'
}

let currentLang = initialLang()
const listeners = new Set()

function emit() {
  for (const listener of listeners) listener()
}

function applyDocument() {
  if (typeof document === 'undefined') return
  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : currentLang === 'ja' ? 'ja' : 'en'
  document.title = t('app.title')
}

export function getLang() {
  return currentLang
}

export function setLang(lang) {
  if (!dictionaries[lang] || lang === currentLang) return
  currentLang = lang
  try {
    localStorage.setItem(STORAGE_KEY, lang)
  } catch {
    // 忽略存储失败，本次会话内仍然生效
  }
  applyDocument()
  emit()
}

/** 模块级翻译函数：lib 层和非 React 代码可直接 import 使用。 */
export function t(key, params) {
  let message = dictionaries[currentLang]?.[key]
  if (message === undefined) message = dictionaries.zh[key]
  if (message === undefined) return key
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      message = message.replaceAll(`{${name}}`, String(value))
    }
  }
  return message
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 组件里调用：语言切换时触发重渲染，让 t() 输出新语言。 */
export function useLang() {
  return useSyncExternalStore(subscribe, getLang, getLang)
}

applyDocument()
