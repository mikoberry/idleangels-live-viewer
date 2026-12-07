// 新分类解包目录的元数据：头像 / 大厅台词 / 技能。
// 三份 JSON 都是可选的，加载失败就退回空对象，不影响模型列表和预览。
// key 与 name-map 一致：spine_<代号> 去掉前缀后只留字母数字小写。
import { characterKeyOf } from '../i18n/names.js'

const BASE_URL = import.meta.env.BASE_URL || '/'

const loaders = new Map()
function load(name) {
  if (!loaders.has(name)) {
    const promise = fetch(`${BASE_URL}${name}`, { cache: 'no-store' })
      .then((response) => (response.ok && (response.headers.get('content-type') || '').includes('json') ? response.json() : null))
      .catch(() => null)
    loaders.set(name, promise)
  }
  return loaders.get(name)
}

let avatarMap = Object.create(null)
let dialogueMap = Object.create(null)
let skillMap = Object.create(null)
let voiceMapV2 = Object.create(null)

/** 在 App 启动时调用一次；失败静默降级。 */
export async function loadBundleMeta() {
  const [avatars, dialogues, skills, voices] = await Promise.all([
    load('avatar-map.json'), load('dialogue-map.json'), load('skill-map.json'), load('voice-map-v2.json'),
  ])
  avatarMap = avatars && typeof avatars === 'object' ? avatars : Object.create(null)
  dialogueMap = dialogues && typeof dialogues === 'object' ? dialogues : Object.create(null)
  skillMap = skills && typeof skills === 'object' ? skills : Object.create(null)
  voiceMapV2 = voices && typeof voices === 'object' ? voices : Object.create(null)
  return {
    avatars: Object.keys(avatarMap).length,
    dialogues: Object.keys(dialogueMap).length,
    skills: Object.keys(skillMap).length,
    voices: Object.keys(voiceMapV2).length,
  }
}

const entryOf = (map, model) => {
  const key = characterKeyOf(model)
  return key ? map[key] : null
}

/** 头像 URL：face 是 256×256 方图，最适合列表缩略图；hero 是竖版立绘，只作回退。 */
export function avatarUrlOf(model) {
  const entry = entryOf(avatarMap, model)
  if (!entry) return ''
  const file = entry.face || entry.hero
  if (!file) return ''
  const kind = entry.face ? 'face' : 'hero'
  return `${BASE_URL}avatar/${kind}/${encodeURIComponent(file)}`
}

/** 大厅台词数组，最多 6 条。 */
export function dialoguesOf(model) {
  return entryOf(dialogueMap, model) || []
}

/** 成长技能树：按阶段分组，每段含 skills[{ star, type, name, desc, full, anim }]。 */
export function skillsOf(model) {
  return entryOf(skillMap, model) || []
}

/**
 * 多语言语音：{ folder, clips, lang }。界面语言 → 语音语言：ja→jp、en→en、其余→jp。
 * 取不到目标语言时回退到 jp（原声），仍取不到返回 null，让调用方继续用旧 voice-map。
 */
export function voiceOf(model, interfaceLang) {
  const entry = entryOf(voiceMapV2, model)
  if (!entry) return null
  const preferred = interfaceLang === 'en' ? 'en' : 'jp'
  const chosen = entry[preferred] || entry.jp
  if (!chosen) return null
  return { ...chosen, lang: entry[preferred] ? preferred : 'jp' }
}
