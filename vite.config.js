import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectLibrary, DEFAULT_LIBRARY_DIR } from './scripts/scan-model-library.mjs'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))
let libraryRoot = DEFAULT_LIBRARY_DIR
let idPrefix = ''
let voiceRoot = ''
let avatarRoot = ''
let metaDir = ''
let networkLatency = 0
let networkKbps = 0

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function contentType(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.json') return 'application/json; charset=utf-8'
  if (ext === '.wav') return 'audio/wav'
  // 语音压缩版是 Ogg Opus 容器，浏览器需要音频 MIME 才会播放。
  if (ext === '.opus') return 'audio/ogg'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.atlas' || ext === '.txt') return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

// 资源不走 Vite 的静态打包：它们可能很大，而且随时会往 model-library 里加新模型。
// 两个中间件在 dev / preview 下都挂上，保证构建后的预览也能加载模型。
function attach(server) {
  server.middlewares.use('/api/models', async (req, res, next) => {
    if (req.method !== 'GET') return next()
    if (networkLatency) await sleep(networkLatency)
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(collectLibrary(libraryRoot, { idPrefix })))
  })

  server.middlewares.use('/models', async (req, res, next) => {
    if (req.method !== 'GET') return next()
    let relative
    try {
      relative = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '')
    } catch {
      res.statusCode = 400
      return res.end('Bad Request')
    }
    // 新解包目录用虚拟 id 前缀 idleangels/ 对齐线上 id，实际文件在 libraryRoot 下，
    // 取文件前要把这段前缀剥掉；老目录 idPrefix 为空，不受影响。
    let diskRelative = relative
    if (idPrefix) {
      const prefix = idPrefix.replace(/\/$/, '') + '/'
      if (diskRelative.startsWith(prefix)) diskRelative = diskRelative.slice(prefix.length)
    }
    const file = path.resolve(libraryRoot, diskRelative)
    if (file !== libraryRoot && !file.startsWith(libraryRoot + path.sep)) {
      res.statusCode = 403
      return res.end('Forbidden')
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
    const stat = fs.statSync(file)
    res.setHeader('Content-Type', contentType(file))
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Length', stat.size)
    if (networkLatency) await sleep(networkLatency)

    // 不限速时保持原来的流式读取；限速时按 100ms 一片吐数据，模拟弱网带宽。
    if (!networkKbps) {
      fs.createReadStream(file).pipe(res)
      return
    }
    const chunkSize = Math.max(1024, Math.round((networkKbps * 1024) / 10))
    const stream = fs.createReadStream(file, { highWaterMark: chunkSize })
    for await (const chunk of stream) {
      if (res.destroyed) return
      res.write(chunk)
      await sleep(Math.max(1, Math.round((chunk.length / (networkKbps * 1024)) * 1000)))
    }
    res.end()
  })

  // 语音：/voice/jp/<folder>/<clip>.opus → 解包目录 opus_48k 里的真实压缩音频。
  server.middlewares.use('/voice', async (req, res, next) => {
    if (req.method !== 'GET' || !voiceRoot) return next()
    let relative
    try {
      relative = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '')
    } catch {
      res.statusCode = 400
      return res.end('Bad Request')
    }
    const file = path.resolve(voiceRoot, relative)
    if (file !== voiceRoot && !file.startsWith(voiceRoot + path.sep)) {
      res.statusCode = 403
      return res.end('Forbidden')
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
    const stat = fs.statSync(file)
    res.setHeader('Content-Type', contentType(file))
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Length', stat.size)
    if (networkLatency) await sleep(networkLatency)
    if (!networkKbps) {
      fs.createReadStream(file).pipe(res)
      return
    }
    const chunkSize = Math.max(1024, Math.round((networkKbps * 1024) / 10))
    const stream = fs.createReadStream(file, { highWaterMark: chunkSize })
    for await (const chunk of stream) {
      if (res.destroyed) return
      res.write(chunk)
      await sleep(Math.max(1, Math.round((chunk.length / (networkKbps * 1024)) * 1000)))
    }
    res.end()
  })

  // 版本元数据：dev/preview 直接读本地 .deploy-release.json。
  // 否则 Vite 的 SPA fallback 会返回 index.html，前端按 content-type 守卫把它丢掉。
  server.middlewares.use('/release.json', (req, res, next) => {
    if (req.method !== 'GET') return next()
    const releasePath = path.join(projectRoot, '.deploy-release.json')
    if (!fs.existsSync(releasePath)) return next()
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(fs.readFileSync(releasePath))
  })

  // 头像：/avatar/face/<file>.webp、/avatar/hero/<file>.webp → 2_人物头像/webp_128。
  // 老数据源没有头像目录，不挂载；前端取不到时静默不显示缩略图。
  server.middlewares.use('/avatar', async (req, res, next) => {
    if (req.method !== 'GET' || !avatarRoot) return next()
    let relative
    try {
      relative = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '')
    } catch {
      res.statusCode = 400
      return res.end('Bad Request')
    }
    const file = path.resolve(avatarRoot, relative)
    if (file !== avatarRoot && !file.startsWith(avatarRoot + path.sep)) {
      res.statusCode = 403
      return res.end('Forbidden')
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
    const stat = fs.statSync(file)
    res.setHeader('Content-Type', contentType(file))
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Length', stat.size)
    fs.createReadStream(file).pipe(res)
  })
}

function modelApi() {
  return {
    name: 'spine-model-api',
    configureServer: attach,
    configurePreviewServer: attach,
  }
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, projectRoot, '') }
  // SPINE_BUNDLE_DIR 是新的分类解包目录（1_spine模型 / 2_人物头像 / 3_人物语音台词 / 4_人物技能描述）。
  // 设置后 dev 优先用它；未设置时维持老的 SPINE_MODEL_DIR 行为，不影响现有工作流。
  const bundle = env.SPINE_BUNDLE_DIR || process.env.SPINE_BUNDLE_DIR
  const configured = env.SPINE_MODEL_DIR || process.env.SPINE_MODEL_DIR
  if (bundle) {
    const bundleRoot = path.resolve(projectRoot, bundle)
    const modelDir = path.join(bundleRoot, '1_spine模型')
    libraryRoot = fs.existsSync(modelDir) ? modelDir : DEFAULT_LIBRARY_DIR
    idPrefix = 'idleangels/'
    // 头像与语音统一用压缩版：webp_128 约 12MB（原 74MB），opus_48k 约 29MB（原 254MB）。
    voiceRoot = path.join(bundleRoot, '3_人物语音台词', 'opus_48k')
    avatarRoot = path.join(bundleRoot, '2_人物头像', 'webp_128')
    metaDir = path.join(bundleRoot, '4_人物技能描述')
    console.log(`[idleangels-live-viewer] 解包目录：${bundleRoot}（模型 ${libraryRoot} / 头像 webp_128 / 语音 opus_48k）`)
  } else {
    libraryRoot = configured ? path.resolve(projectRoot, configured) : DEFAULT_LIBRARY_DIR
    idPrefix = ''
    avatarRoot = ''
    metaDir = ''
    // 旧数据源的语音目录在 idleangels/voice/ 下。
    const voiceBase = fs.existsSync(path.join(libraryRoot, 'idleangels'))
      ? path.join(libraryRoot, 'idleangels')
      : libraryRoot
    voiceRoot = path.join(voiceBase, 'voice')
  }
  networkLatency = Number(env.SPINE_NET_LATENCY_MS || process.env.SPINE_NET_LATENCY_MS || 0) || 0
  networkKbps = Number(env.SPINE_NET_KBPS || process.env.SPINE_NET_KBPS || 0) || 0
  if (networkLatency || networkKbps) {
    console.log(
      `[idleangels-live-viewer] 模拟弱网：延迟 ${networkLatency}ms，带宽 ${
        networkKbps ? `${networkKbps} KB/s` : '不限'
      }`,
    )
  }
  // VITE_BASE 用于配置静态资源基路径。
  const base = env.VITE_BASE || '/'
  console.log(
    fs.existsSync(libraryRoot)
      ? `[idleangels-live-viewer] 模型目录：${libraryRoot}`
      : `[idleangels-live-viewer] 未找到模型目录：${libraryRoot}（在 .env 里用 SPINE_MODEL_DIR 指定）`,
  )

  return {
    base,
    plugins: [react(), modelApi()],
    server: { port: 12121, strictPort: false },
    preview: { port: 12122, strictPort: false },
  }
})
