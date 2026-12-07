import JSZip from 'jszip'
import { t } from '../i18n/index.js'

// 从 URL 取原始文件名；清单里的 blob URL 没有路径时用 fallback。
function nameFromUrl(url, fallback) {
  try {
    const name = decodeURIComponent(new URL(url, window.location.href).pathname.split('/').pop() || '')
    return name || fallback
  } catch {
    return fallback
  }
}

function safeName(name) {
  return String(name || 'model').replace(/[\\/:*?"<>|]/g, '_')
}

function zipPathFor(model, file, fallback) {
  // 清单里的 folder 是从模型根目录算起的完整路径（idleangels/xxx/angel）。
  // 压缩包只保留最后一级（angel / bg）：既能区分同名的人物和背景，又不套多余层级。
  const parts = String(model.folder || '').split('/').filter(Boolean)
  const dir = parts[parts.length - 1] || ''
  const name = safeName(file || fallback)
  return dir ? `${dir}/${name}` : name
}

/**
 * 把模型用的 Spine 原始资源（skel / atlas / 贴图页）打成 zip 并触发下载。
 * models 可以放多个：合并人物+背景时传两个，按各自 folder 分目录，解压后路径可直接用。
 */
export async function downloadModelZip(models, { onProgress } = {}) {
  const entries = []
  for (const model of models) {
    const stem = String(model.file || model.name || 'model').replace(/\.[^.]+$/, '')
    entries.push({
      url: model.skeletonUrl,
      path: zipPathFor(model, model.file || `${stem}.skel`, 'model.skel'),
      image: false,
    })
    entries.push({
      url: model.atlasUrl,
      path: zipPathFor(model, nameFromUrl(model.atlasUrl, `${stem}.atlas`), 'model.atlas'),
      image: false,
    })
    for (const page of model.pages || []) {
      entries.push({
        url: page.url,
        path: zipPathFor(model, page.file || page.name || nameFromUrl(page.url, 'page.png'), 'page.png'),
        image: true,
      })
    }
  }

  const zip = new JSZip()
  const used = new Set()
  let done = 0
  for (const entry of entries) {
    if (!entry.url || used.has(entry.path)) continue
    used.add(entry.path)
    const response = await fetch(entry.url)
    if (!response.ok) throw new Error(t('error.downloadFailed', { path: entry.path, status: response.status }))
    const blob = await response.blob()
    zip.file(entry.path, blob, entry.image
      ? { compression: 'STORE' }
      : { compression: 'DEFLATE', compressionOptions: { level: 6 } })
    done++
    onProgress?.(done, entries.length)
  }

  const blob = await zip.generateAsync({ type: 'blob' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeName(models[0]?.name || 'spine')}_spine_resources.zip`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
  return { files: used.size, bytes: blob.size }
}
