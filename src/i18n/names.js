// 角色名映射：public/name-map.json（由 npm run name:map 生成）。
// 跟随 i18n 当前语言，组件因 useLang() 重渲染时 displayName() 自动取对应语言。
import { getLang } from './index.js'

let names = Object.create(null)

export function setNames(data) {
  names = data && typeof data === 'object' ? data : Object.create(null)
}

/** 从 folder / id 里取 spine_<代号>，去掉前缀并归一化成 name-map 的键。 */
export function characterKeyOf(model) {
  const parts = String(model?.folder || model?.id || '').split('/')
  const spine = parts.find((part) => /^spine_/i.test(part)) || ''
  return spine.replace(/^spine_/i, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** 当前语言的人物名；无映射时回退到资源自带 name。 */
export function displayName(model) {
  const fallback = model?.name || ''
  const key = characterKeyOf(model)
  if (!key) return fallback
  const entry = names[key]
  if (!entry) return fallback
  return entry[getLang()] || entry.zh || fallback
}
