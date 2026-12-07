/**
 * 从皮肤表 + 真实语音目录生成「模型 → 语音」映射。
 *
 * 皮肤表 cfg_hero_skin_unlock.csv 有 spine_name / audio_folder_name，
 * 但 audio_folder_name 不总等于真实目录（如 wu_jiang 的文件在 wu_jiang_ur 下）。
 * 因此以真实语音目录下存在的目录为准，反查皮肤表里 audio_folder_name
 * 等于它（或它去掉 _ur/_yn/_sp/_mr 后缀）的行，再用 spine_name 建 key。
 *
 * 数据源优先 SPINE_BUNDLE_DIR，语音用压缩版 opus_48k/jp/*.opus。
 * 输出 public/voice-map.json：{ "spine_ad0": { folder: "ad", clips: ["hero_ad1.opus", ...] } }
 * 本地由 Vite 中间件提供 /voice/*。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDir, '..')
const envFile = path.join(projectRoot, '.env')

function loadEnvFile() {
  const out = {}
  if (!fs.existsSync(envFile)) return out
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i)
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
  return out
}

function readTable(file) {
  const rows = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  const header = rows[0].split(',')
  return rows.slice(1).filter((line) => line.trim()).map((line) => {
    const cells = line.split(',')
    return Object.fromEntries(header.map((key, i) => [key, (cells[i] || '').trim()]))
  })
}

const env = loadEnvFile()
const bundle = process.env.SPINE_BUNDLE_DIR || env.SPINE_BUNDLE_DIR
let skinTable
let voiceRoot
let clipExt

if (bundle) {
  const root = path.resolve(projectRoot, bundle)
  skinTable = path.join(root, '4_人物技能描述', 'cfg_hero_skin_unlock.csv')
  voiceRoot = path.join(root, '3_人物语音台词', 'opus_48k', 'jp')
  clipExt = /\.opus$/i
} else {
  // 兼容旧版数据源；优先使用 SPINE_BUNDLE_DIR。
  const modelDir = path.resolve(projectRoot, env.SPINE_MODEL_DIR || process.env.SPINE_MODEL_DIR || '')
  const assetRoot = fs.existsSync(path.join(modelDir, 'idleangels')) ? path.join(modelDir, 'idleangels') : modelDir
  skinTable = process.env.SPINE_SKIN_CSV || env.SPINE_SKIN_CSV
  voiceRoot = path.join(assetRoot, 'voice', 'jp')
  clipExt = /\.wav$/i
  if (!skinTable) {
    console.error('[voice-map] 请在 .env 里设置 SPINE_SKIN_CSV（皮肤表路径）')
    process.exit(1)
  }
}

for (const [label, file] of [['皮肤表', skinTable], ['语音目录', voiceRoot]]) {
  if (!fs.existsSync(file)) {
    console.error(`[voice-map] 找不到${label}：${file}`)
    process.exit(1)
  }
}

const skins = readTable(skinTable)
const map = {}
const usedDirs = new Set()
const suffixes = ['_ur', '_yn', '_sp', '_mr', '_plus']

for (const entry of fs.readdirSync(voiceRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const folder = entry.name
  const lower = folder.toLowerCase()
  const base = suffixes.reduce((name, suffix) => (name.endsWith(suffix) ? name.slice(0, -suffix.length) : name), lower)
  const rows = skins.filter((skin) => {
    const declared = String(skin.audio_folder_name || '').toLowerCase()
    if (!declared || declared === '0') return false
    return declared === lower || declared === base
  })
  if (!rows.length) continue

  const clips = fs.readdirSync(path.join(voiceRoot, folder))
    .filter((file) => clipExt.test(file))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  if (!clips.length) continue

  usedDirs.add(folder)
  for (const skin of rows) {
    const spineName = String(skin.spine_name || '').toLowerCase()
    if (!spineName) continue
    map[`spine_${spineName}`] = { folder, clips }
  }
}

const publicDir = path.join(projectRoot, 'public')
fs.mkdirSync(publicDir, { recursive: true })
const outFile = path.join(publicDir, 'voice-map.json')
fs.writeFileSync(outFile, JSON.stringify(map, null, 2) + '\n')
console.log(`[voice-map] ${Object.keys(map).length} 个模型 → ${usedDirs.size} 个语音目录`)
console.log(`[voice-map] 写入 ${outFile}`)
