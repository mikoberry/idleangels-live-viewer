/**
 * 生成「spine_<代号> → 中/英/日角色名」映射，供模型列表按界面语言显示人名。
 *
 * 数据源优先 SPINE_BUNDLE_DIR：
 *   4_人物技能描述/cfg_hero_skin_unlock.csv → spine_name / hero_cid
 *   4_人物技能描述/cfg_hero.csv             → cid / name（中文角色名）
 *   3_人物语音台词/lang/cfg_lang_{cn,en,JP}.csv → 以中文名为 key 查 en / ja 译名
 * hero_cid 可能是 "1001|1002" 多值，取第一个能查到的。
 * 皮肤表自带 avatar_name（如「永昼之耀-阿波罗」）带皮肤前缀，只作回退。
 *
 * 用法：npm run name:map
 * 输出 public/name-map.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDir, '..')

function readTable(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const rows = text.trim().split(/\r?\n/)
  const header = rows[0].split(',')
  return rows.slice(1).filter((line) => line.trim()).map((line) => {
    const cells = line.split(',')
    return Object.fromEntries(header.map((key, i) => [key, (cells[i] || '').trim()]))
  })
}

function readEnvFile(name) {
  const file = path.join(projectRoot, name)
  if (!fs.existsSync(file)) return {}
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

const env = { ...readEnvFile('.env'), ...readEnvFile('.env.local') }
const norm = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')
const bundle = process.env.SPINE_BUNDLE_DIR || env.SPINE_BUNDLE_DIR
const bundleRoot = bundle ? path.resolve(projectRoot, bundle) : null

const skinTable = bundleRoot
  ? path.join(bundleRoot, '4_人物技能描述', 'cfg_hero_skin_unlock.csv')
  : (process.env.SPINE_SKIN_CSV || env.SPINE_SKIN_CSV)
const heroTable = bundleRoot ? path.join(bundleRoot, '4_人物技能描述', 'cfg_hero.csv') : null
const langFiles = bundleRoot ? {
  zh: path.join(bundleRoot, '3_人物语音台词', 'lang', 'cfg_lang_cn.csv'),
  en: path.join(bundleRoot, '3_人物语音台词', 'lang', 'cfg_lang_en.csv'),
  ja: path.join(bundleRoot, '3_人物语音台词', 'lang', 'cfg_lang_JP.csv'),
} : null
const langTable = bundleRoot ? null : (process.env.SPINE_LANG_CSV || env.SPINE_LANG_CSV)

const required = [['皮肤表', skinTable]]
if (bundleRoot) {
  required.push(['英雄表', heroTable], ...Object.entries(langFiles).map(([lang, file]) => [`${lang} 语言表`, file]))
} else {
  required.push(['多语言表', langTable])
}
for (const [label, file] of required) {
  if (!file) {
    console.error(`[name-map] 缺少${label}路径（请用 SPINE_BUNDLE_DIR 或旧环境变量指定）`)
    process.exit(1)
  }
  if (!fs.existsSync(file)) {
    console.error(`[name-map] 找不到${label}：${file}`)
    process.exit(1)
  }
}

let heroes
let langMaps = null
if (bundleRoot) {
  heroes = new Map(readTable(heroTable).map((row) => [String(row.cid), row]))
  langMaps = Object.fromEntries(Object.entries(langFiles).map(([lang, file]) => [
    lang,
    new Map(readTable(file).map((row) => [String(row.name || '').trim(), String(row.value || '').trim()])),
  ]))
} else {
  // 兼容旧的 heroes_multilang.csv：一列 cid + cn/en/JP。
  heroes = new Map(readTable(langTable).map((row) => [
    String(row.cid),
    { name: row.cn || '', en: row.en || '', ja: row.JP || '' },
  ]))
}

// 特殊处理：少数角色的译名与常用称呼不同，按中文名覆盖显示名。
// 目前只有这一例：2054 的 cn 是「稚日女尊」，社群通用名是「缘结神」（对应 tc 列「緣結神」）。
// 英/日名保持语言表原值不变。
const ZH_OVERRIDES = {
  稚日女尊: '缘结神',
}

const map = {}

for (const skin of readTable(skinTable)) {
  const key = norm(skin.spine_name)
  if (!key || Object.prototype.hasOwnProperty.call(map, key)) continue
  const ids = String(skin.hero_cid || '').split('|').map((id) => id.trim()).filter(Boolean)
  const hero = ids.map((id) => heroes.get(id)).find(Boolean) || {}
  const heroName = String(hero.name || '').trim()
  let zh, en, ja
  if (bundleRoot) {
    // cfg_hero.name 是中文名，语言表以中文名为 key 存其他语种译名。
    zh = (langMaps.zh.get(heroName) || heroName || skin.avatar_name || '').trim()
    en = (langMaps.en.get(heroName) || '').trim()
    ja = (langMaps.ja.get(heroName) || '').trim()
  } else {
    zh = hero.name || skin.avatar_name || ''
    en = hero.en || ''
    ja = hero.JP || ''
  }
  if (!zh && !en && !ja) continue
  map[key] = { zh: ZH_OVERRIDES[zh] || zh, en, ja }
}

const publicDir = path.join(projectRoot, 'public')
fs.mkdirSync(publicDir, { recursive: true })
const outFile = path.join(publicDir, 'name-map.json')
fs.writeFileSync(outFile, JSON.stringify(map, null, 2) + '\n')
console.log(`[name-map] ${Object.keys(map).length} 个代号 → 中英日角色名`)
console.log(`[name-map] 写入 ${outFile}`)
