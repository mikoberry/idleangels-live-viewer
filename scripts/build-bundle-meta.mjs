/**
 * 从解包资源目录生成前端需要的元数据映射。
 *
 * 数据源（SPINE_BUNDLE_DIR）：
 *   4_人物技能描述/cfg_hero_skin_unlock.csv  皮肤表：spine_name / avatar_icon_b / hero_cid / audio_folder_name
 *   4_人物技能描述/cfg_hero.csv              英雄表：cid / skill_ids（第一个 sid 的第 3-4 位是角色码）
 *   4_人物技能描述/cfg_skill.csv             技能表：sid（阶段码+角色码+星级）/ name / info / simple_info / anim
 *   3_人物语音台词/dialogue/cfg_lobby_girl_dialog.csv  大厅台词：cid / girl_dialog / girl_dialog_after_switch*
 *
 * 输出（public/）：
 *   avatar-map.json  { "xxx": { "hero": "1000_CZ.webp", "face": "1000_CZ.webp" } }
 *   dialogue-map.json { "xxx": ["台词1", "台词2", ...] }
 *   skill-map.json   { "xxx": [{ code, label, skills: [{ star, type, name, info, ... }] }] }
 *   voice-map-v2.json { "xxx": { jp: { folder, clips }, en: {...}, kor: {...} } }
 *
 * 头像与语音一律用压缩版：2_人物头像/webp_128、3_人物语音台词/opus_48k。
 *
 * 关联链路：皮肤表 spine_name（归一化）作为 key；hero_cid → cfg_hero 的 skill_ids 提取角色码
 * → cfg_skill 里同角色码的 sid 按「阶段码 + 星级」组装技能树。
 * 头像路径指向 dev 的 /avatar/<hero|face>/<file>.webp，语音指向 /voice/<lang>/<folder>/<clip>.opus，
 * 两者都由 vite.config.js 从压缩版目录提供。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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

function readTable(file) {
  if (!fs.existsSync(file)) return []
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const rows = text.trim().split(/\r?\n/)
  const header = rows[0].split(',')
  return rows.slice(1).filter((line) => line.trim()).map((line) => {
    const cells = line.split(',')
    return Object.fromEntries(header.map((key, i) => [key, (cells[i] || '').trim()]))
  })
}

// 与前端/i18n 的归一化口径一致：spine_ 前缀去掉、只留字母数字小写。
const norm = (value) => String(value || '').toLowerCase().replace(/^spine_/i, '').replace(/[^a-z0-9]/g, '')

const env = { ...readEnvFile('.env'), ...readEnvFile('.env.local') }
const bundle = process.env.SPINE_BUNDLE_DIR || env.SPINE_BUNDLE_DIR
if (!bundle) {
  console.error('[bundle-meta] 请在 .env 里设置 SPINE_BUNDLE_DIR')
  process.exit(1)
}
const root = path.resolve(projectRoot, bundle)
if (!fs.existsSync(root)) {
  console.error(`[bundle-meta] 解包目录不存在：${root}`)
  process.exit(1)
}

const skinTable = path.join(root, '4_人物技能描述', 'cfg_hero_skin_unlock.csv')
const heroTable = path.join(root, '4_人物技能描述', 'cfg_hero.csv')
const skillTable = path.join(root, '4_人物技能描述', 'cfg_skill.csv')
const dialogTable = path.join(root, '3_人物语音台词', 'dialogue', 'cfg_lobby_girl_dialog.csv')
const voiceRoot = path.join(root, '3_人物语音台词', 'opus_48k')
const heroDir = path.join(root, '2_人物头像', 'webp_128', 'hero')
const faceDir = path.join(root, '2_人物头像', 'webp_128', 'face')

// 语音目录按语言扫描：{ jp: { ad: [clips] }, en: {...}, kor: {...} }
const LANGUAGES = ['jp', 'en', 'kor']
const voiceClips = {}
for (const lang of LANGUAGES) {
  const clips = Object.create(null)
  const langDir = path.join(voiceRoot, lang)
  if (fs.existsSync(langDir)) {
    for (const entry of fs.readdirSync(langDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const files = fs.readdirSync(path.join(langDir, entry.name)).filter((f) => /\.opus$/i.test(f)).sort()
      if (files.length) clips[entry.name] = files
    }
  }
  voiceClips[lang] = clips
}

const skins = readTable(skinTable)
const heroes = readTable(heroTable)
const skills = readTable(skillTable)
const dialogs = readTable(dialogTable)
const heroFiles = new Set(fs.existsSync(heroDir) ? fs.readdirSync(heroDir) : [])
const faceFiles = new Set(fs.existsSync(faceDir) ? fs.readdirSync(faceDir) : [])

// cfg_skill.sid = [type 1主动/2被动][stage档位][角色码2位][idx4][seq]001。
// ★ stage 是「品质档位」不是基础星级：1=本体低星(N/R/R+/SR/SR+/SSR)、
//   2=本体高星(SSR+/UR/MR)、3/4=UR升级效果、5=UR+、6=MR、8=IR。
// 本体星级权威来源是 cfg_hero.quality_level(+from_mr/from_ur)：
//   ql 1..6 → N/R/R+/SR/SR+/SSR；ql=7 且 from_ur → UR；from_mr → MR；否则 SSR+。
// 关键规则：本体 ≤ SSR 的角色只有一档「本体」两个普通技能，没有 UR/UR+/MR/IR 阶段，
//   不能把 role 复用的其他角色 stage5/6/8 技能串进来。
const BODY_STARS = { 1: 'N', 2: 'R', 3: 'R+', 4: 'SR', 5: 'SR+', 6: 'SSR' }
const HIGH_STAGE_LABEL = { 5: 'UR+', 6: 'MR', 8: 'IR' }
const ASCEND_STAGES = new Set(['UR', 'UR+', 'MR', 'IR'])
const bodyOf = (ql, fromMr, fromUr) => {
  if (ql >= 7) return fromMr ? 'MR' : fromUr ? 'UR' : 'SSR+'
  return BODY_STARS[ql] || 'SSR'
}
const SID_RE = /^([12])(\d)(\d{2})(\d)(\d)(\d{3})$/
const parseSid = (sid) => {
  const match = String(sid || '').match(SID_RE)
  if (!match) return null
  return { type: match[1], stage: match[2], role: match[3], star: match[4], seq: match[5] }
}

// 台词按 cid 聚合，一个角色最多取 6 条，避免映射文件过大。
const dialogByCid = new Map()
for (const row of dialogs) {
  const cid = String(row.cid || '').trim()
  const text = String(row.girl_dialog || '').trim()
  if (!cid || !text) continue
  const list = dialogByCid.get(cid) || []
  if (list.length < 6 && !list.includes(text)) list.push(text)
  dialogByCid.set(cid, list)
}

// cid → 角色码集合（3 位：role 2 位 + 角色子码 sub 1 位）+ 阶段过滤。
// 常规角色：从 cfg_hero.skill_ids 的所有 sid 提取（同一角色的主动 sub=0、被动 sub 可能不同）。
// skill_ids 全 0 的角色（UR/MR 起的成长角色）在表里没有角色码，按 cid 推算：
//   cid 2084-2099 → role = cid - 2000, sub = 0
//   cid 2100+     → role = 10 + floor((cid-2100)/10), sub = (cid-2100)%10
// 新角色与老角色复用 role（如 role11 既是盖亚也是处女座），靠 stage 区分：
// 老角色用 stage1，新角色用 stage2+，所以新角色只取 stage>=2，避免串味。
const codeInfoByCid = new Map()
for (const row of heroes) {
  const cid = Number(String(row.cid || '').trim())
  if (!cid) continue
  const qualityLevel = Number(row.quality_level) || 0
  const fromMr = String(row.from_mr) === '1'
  const fromUr = String(row.from_ur) === '1'
  const body = bodyOf(qualityLevel, fromMr, fromUr)
  const ids = String(row.skill_ids || '').split('|').filter((id) => id && id !== '0')
  const roles = new Set()
  for (const id of ids) {
    const parsed = parseSid(id)
    if (parsed) roles.add(parsed.role)
  }
  if (roles.size) {
    // skill_ids 有效的常规角色。按本体星级决定该角色「应该有」哪些档位：
    //   本体 ≤ SSR（ql<=6）→ 只有 stage1（本体两技能）。
    //   本体 SSR+（ql=7 无 from）→ stage2(本体) + stage4(UR升级) + stage5(UR+) + stage6(MR) + stage8(IR)。
    //   本体 UR/MR（from_ur/from_mr）→ stage2(本体) + stage5(UR+) + stage6(MR) + stage8(IR)。
    // stage3 是低阶形态的升级档，SSR+/UR/MR 起手角色没有，不显示。
    // 注意 cid2100+ 新角色与老角色复用 role（如 role11 盖亚/处女座），靠 stage + sub 区分。
    const lowBody = qualityLevel <= 6
    const stages = lowBody ? ['1']
      : (fromMr || fromUr) ? ['2', '5', '6', '8']
        : ['2', '4', '5', '6', '8']
    codeInfoByCid.set(cid, {
      roles, qualityLevel, fromMr, fromUr, body, stages,
      bodyStage: lowBody ? '1' : '2',
      sub: cid >= 2100 ? (cid - 2100) % 10 : null,
      derived: cid >= 2100,
    })
  } else if (cid >= 2100) {
    // cid2100+ 新角色（如处女座）多为 MR/UR 起手，只有 stage2 本体 + stage5/6/8 进阶。
    const role = 10 + Math.floor((cid - 2100) / 10)
    codeInfoByCid.set(cid, {
      roles: new Set([String(role).padStart(2, '0')]),
      qualityLevel, fromMr, fromUr, body,
      stages: (fromMr || fromUr) ? ['2', '5', '6', '8'] : ['2', '4', '5', '6', '8'],
      bodyStage: '2',
      sub: (cid - 2100) % 10,
      derived: true,
    })
  } else if (cid >= 2084) {
    // cid 2084-2099（海拉/乌列尔/普罗米修斯）skill_ids 全 0，但 sid 是老格式：
    // idx4=0~5 是星级，seq 恒为 1。与 cid2100+ 新格式不同，不按子码过滤、不做 seq→星级换算。
    // 本体 UR/SSR+ 起手，只有 stage2 本体 + stage5/6/8 进阶（无 stage3/4 升级档）。
    codeInfoByCid.set(cid, {
      roles: new Set([String(cid - 2000).padStart(2, '0')]),
      qualityLevel, fromMr, fromUr, body,
      stages: ['2', '5', '6', '8'],
      bodyStage: '2',
    })
  }
}

// 角色码（2 位 role）→ 该角色所有技能。
// 不能只用 cfg_hero.skill_ids 里出现的 3 位 code（role+sub）建索引：
// skill_ids 只列 4 条代表技能（如阿瑞斯 118301001|118302001|218311001...），
// 同 role 的 IR/MR 星级变体（188301001~188351001）没列进去，按 code 取会只剩 0/1 星。
// 过滤空名字与纯效果补充项（如「神鬼乱舞-神圣伤害1」这类子效果），只留可见技能。
const VALID_STAGES = new Set(['1', '2', '3', '4', '5', '6', '8'])
const skillByRole = new Map()
for (const row of skills) {
  const parsed = parseSid(row.sid)
  const name = String(row.name || '').trim()
  if (!parsed || !name || !VALID_STAGES.has(parsed.stage)) continue
  if (/-神圣伤害|-死亡触发|-击杀免疫/.test(name)) continue
  // 部分技能（如处女座的「律令审判」）没有 simple_info，描述写在 info 里，两者取其一。
  const desc = String(row.simple_info || '').trim() || String(row.info || '').trim()
  if (!desc) continue
  const list = skillByRole.get(parsed.role) || []
  list.push({
    stage: parsed.stage,
    star: Number(parsed.star), // 老角色是星级；新角色是角色子码
    sub: Number(parsed.star),
    type: parsed.type === '2' ? 'passive' : 'active',
    seq: parsed.seq,
    name,
    desc,
    full: String(row.info || '').trim(),
    anim: String(row.prepare_anim || '').split('|')[0] || '',
    skillAnim: String(row.skill_anim || '').split('|')[0] || '',
    icon: String(row.icon || '').trim(),
  })
  skillByRole.set(parsed.role, list)
}

// 把某个角色的技能列表组装成按档位分组、档位内按星级排序的树。
// 只取该角色本体星级应有的档位（info.stages），绝不串入其他角色的进阶技能。
// 档位标签：本体档用真实本体星级（N/R/R+/SR/SR+/SSR/SSR+/UR/MR），
//          进阶档用 UR/UR+/MR/IR；stage4 归到 UR「升级普通技能的效果」。
function buildSkillTree(info) {
  const allowed = new Set(info.stages)
  const list = []
  for (const role of info.roles) {
    for (const skill of skillByRole.get(role) || []) {
      if (!allowed.has(skill.stage)) continue
      // 新角色按子码过滤，避免同 role 的多个角色互相串技能（如 role11 的处女座/天秤座/倪克斯）。
      if (info.derived && skill.sub !== info.sub) continue
      // 老角色 idx4 才是星级，有效范围只有 0~5（对应觉醒 0~5 星）。
      // idx4>=6 是策划塞的额外条目（-被动/-生命/-晕眩 子效果、开场状态、独立技能如「星守」），
      // 不是星级；若当星级会出现「6 星/7 星」。进阶档的 0~5 变体已覆盖该技能，这里丢弃溢出项。
      if (!info.derived && Number(skill.sub) > 5) continue
      list.push({ ...skill })
    }
  }
  if (!list.length) return []
  // 老角色 sid 第 5 位（sub）是星级（0~5），直接保留。
  // 新角色第 5 位是「角色子码」，同一技能的不同星级变体在第 6 位 seq，按同名分组换算。
  if (info.derived) {
    const byName = new Map()
    for (const skill of list) {
      const key = `${skill.stage}|${skill.name}`
      const bucket = byName.get(key) || []
      bucket.push(skill)
      byName.set(key, bucket)
    }
    for (const bucket of byName.values()) {
      // 同名多条 = 星级变体，seq 即星级；单条 = 基础 0 星。
      // 星级封顶 5（awake_count 0~5），seq=6/7 是策划塞的额外变体（如「狮心觉醒」161096001~161097001），
      // 不能显示成 6/7 星：同一技能的 0~5 星变体已覆盖，这里丢弃溢出项。
      for (const skill of bucket) {
        const star = bucket.length > 1 ? Number(skill.seq) : 0
        if (star > 5) skill._drop = true
        else skill.star = star
      }
    }
    for (let i = list.length - 1; i >= 0; i--) if (list[i]._drop) list.splice(i, 1)
  }
  const byStage = new Map()
  for (const skill of list) {
    const bucket = byStage.get(skill.stage) || []
    bucket.push(skill)
    byStage.set(skill.stage, bucket)
  }
  // stage → 展示标签：本体档显示本体星级，4=UR升级，5=UR+，6=MR，8=IR。
  const labelOf = (stage) => {
    if (stage === info.bodyStage) return info.body
    return HIGH_STAGE_LABEL[stage] || (stage === '4' ? 'UR' : `S${stage}`)
  }
  return info.stages
    .filter((stage) => byStage.has(stage))
    .map((stage) => {
      const bucket = byStage.get(stage)
      const label = labelOf(stage)
      const isBody = stage === info.bodyStage
      if (isBody) {
        // 本体档的 idx4 不是星级：stage1 里 0=主动、1=被动（技能类型标记），
        // stage2 里是角色子码。直接当星级会得到「0 0 1 1 1 1」（阿修罗）或全 0（处女座）。
        // 真实星级来自解锁顺序：cfg_hero_awake 的 skill_open 随 awake_count 逐级开放
        // （1 → 1|2 → 1|2|3 → …），即按 主动→被动、seq 顺序逐个解锁，对应 0,1,2… 星。
        // 因此本体档按 (type, sub, seq) 排序后，序号即星级。
        bucket.sort((a, b) => a.type.localeCompare(b.type) || a.sub - b.sub || a.seq.localeCompare(b.seq))
        // 星级封顶 5：个别皮肤（薇儿丹蒂/天照大神）的 skill_ids 串了别的角色码，
        // 本体档混进 9 个技能，序号会到 8；封顶避免越界（这些是历史串味，非本体技能）。
        bucket.forEach((skill, i) => { skill.star = Math.min(i, 5) })
      } else {
        // 进阶档 idx4/seq 是觉醒星级变体（0~5），按星级排序。
        bucket.sort((a, b) => a.star - b.star || a.type.localeCompare(b.type) || a.seq.localeCompare(b.seq))
      }
      return {
        code: stage,
        label,
        group: isBody ? 'base' : 'ascend',
        skills: bucket,
      }
    })
}

const avatarMap = {}
const dialogueMap = {}
const skillMap = {}
const voiceMap = {}
const cidsOf = (row) => String(row.hero_cid || '').split('|').map((v) => v.trim()).filter(Boolean)

for (const row of skins) {
  const key = norm(row.spine_name)
  if (!key) continue

  // 语音：audio_folder_name 归一化后直接对应 voice/<lang>/<folder>/。
  // 目录名可能是 audio_folder_name 去掉后缀（如 wu_jiang_ur → wu_jiang），做多级回退。
  const rawFolder = norm(row.audio_folder_name)
  const voiceEntry = {}
  for (const lang of LANGUAGES) {
    const clips = voiceClips[lang]
    let folder = rawFolder
    if (!folder || !clips[folder]) {
      const stripped = rawFolder.replace(/(ur|sp|yn|mr|plus)$/, '')
      if (stripped && clips[stripped]) folder = stripped
    }
    if (folder && clips[folder]) voiceEntry[lang] = { folder, clips: clips[folder] }
  }
  if (Object.keys(voiceEntry).length) voiceMap[key] = voiceEntry

  const icon = String(row.avatar_icon_b || '').trim()
  if (icon) {
    // 皮肤表写的是 1000_CZ.png，压缩版目录里是同名 .webp。
    const webp = icon.replace(/\.[^.]+$/, '.webp')
    const avatar = {}
    if (heroFiles.has(webp)) avatar.hero = webp
    if (faceFiles.has(webp)) avatar.face = webp
    if (avatar.hero || avatar.face) avatarMap[key] = avatar
  }

  for (const cid of cidsOf(row)) {
    if (!dialogueMap[key] && dialogByCid.has(cid)) dialogueMap[key] = dialogByCid.get(cid)
    if (!skillMap[key]) {
      const info = codeInfoByCid.get(Number(cid))
      if (info) {
        const tree = buildSkillTree(info)
        if (tree.length) skillMap[key] = tree
      }
    }
  }
}

const publicDir = path.join(projectRoot, 'public')
fs.mkdirSync(publicDir, { recursive: true })
const write = (name, data) => {
  const file = path.join(publicDir, name)
  fs.writeFileSync(file, JSON.stringify(data))
  console.log(`[bundle-meta] ${name}：${Object.keys(data).length} 条`)
}
write('avatar-map.json', avatarMap)
write('dialogue-map.json', dialogueMap)
write('skill-map.json', skillMap)
write('voice-map-v2.json', voiceMap)

if (fs.existsSync(path.join(projectRoot, 'dist'))) {
  const distDir = path.join(projectRoot, 'dist')
  for (const name of ['avatar-map.json', 'dialogue-map.json', 'skill-map.json', 'voice-map-v2.json']) {
    fs.copyFileSync(path.join(publicDir, name), path.join(distDir, name))
  }
}
