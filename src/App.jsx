import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import BackgroundPanel from './components/BackgroundPanel.jsx'
import ExportPanel from './components/ExportPanel.jsx'
import LanguageSwitch from './components/LanguageSwitch.jsx'
import SpineViewer from './components/SpineViewer.jsx'
import Toast from './components/Toast.jsx'
import { t, useLang } from './i18n/index.js'
import { displayName, setNames } from './i18n/names.js'
import { DEFAULT_BACKGROUND_TRANSFORM, fitBackground, transformForWidth } from './lib/background.js'
import { buildLocalLibrary, collectDroppedFiles } from './lib/dropLibrary.js'
import { loadBundleMeta, avatarUrlOf, skillsOf } from './lib/bundleMeta.js'
import { downloadModelZip } from './lib/modelZip.js'

const BASE_URL = import.meta.env.BASE_URL || '/'

// 开发时 Vite 中间件提供 /models/*；静态 Pages 上文件在 <base>models/ 下。
// 扫描器产出的 URL 以 /models/ 开头，这里统一补上 base。
function assetUrl(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return path
  return `${BASE_URL}${path.slice(1)}`
}

// IdleAngels 解包资源里人物在 */angel/*、背景在 */bg/*，同名 stem 是一对。
function pairKeyOf(model) {
  const parts = String(model.folder || '').split('/')
  const leaf = parts.pop()
  if (leaf !== 'angel' && leaf !== 'bg') return ''
  const stem = String(model.file || model.name || '').replace(/\.[^.]+$/, '').toLowerCase()
  return parts.length ? `${parts.join('/')}|${stem}` : ''
}

// 列表小字只显示 spine_ 后面的代号，如 spine_bmh_cshs -> bmh_cshs
function shortIdOf(model) {
  const parts = String(model?.id || '').split('/')
  const spine = parts.find((part) => /^spine_/i.test(part))
  if (spine) return spine.replace(/^spine_/i, '')
  return (parts[parts.length - 1] || '').replace(/\.[^.]+$/, '')
}

// 未配对时用来区分人物 / 背景：解包资源里人物在 */angel/*、背景在 */bg/*
function kindOf(model) {
  const leaf = String(model?.folder || '').split('/').pop()
  return leaf === 'angel' || leaf === 'bg' ? leaf : ''
}

function buildViewItems(models, merge) {
  if (!merge) {
    return models.map((model) => ({ key: model.id, model, mate: null, kind: kindOf(model), name: model.name, bytes: model.bytes }))
  }
  const buckets = new Map()
  const order = []
  for (const model of models) {
    const key = pairKeyOf(model)
    if (!key) {
      const singleKey = `single:${model.id}`
      buckets.set(singleKey, { key: singleKey, model, mate: null, kind: kindOf(model), name: model.name, bytes: model.bytes })
      order.push(singleKey)
      continue
    }
    const bucketKey = `pair:${key}`
    let bucket = buckets.get(bucketKey)
    if (!bucket) {
      bucket = { angel: null, bg: null }
      buckets.set(bucketKey, bucket)
      order.push(bucketKey)
    }
    const leaf = String(model.folder || '').split('/').pop()
    if (leaf === 'angel') bucket.angel = model
    else bucket.bg = model
  }
  return order.map((key) => {
    const bucket = buckets.get(key)
    if (!bucket.angel || !bucket.bg) {
      const model = bucket.angel || bucket.bg
      return { key: model.id, model, mate: null, kind: kindOf(model), name: model.name, bytes: model.bytes }
    }
    const primary = bucket.angel
    return {
      key,
      model: primary,
      mate: bucket.bg,
      name: primary.name,
      bytes: (primary.bytes || 0) + (bucket.bg.bytes || 0),
    }
  })
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) {
    const kb = value / 1024
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  }
  const mb = value / (1024 * 1024)
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

function formatZipBytes(value) {
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

async function fetchLibrary() {
  try {
    const response = await fetch(`${BASE_URL}api/models`, { cache: 'no-store' })
    // 静态托管会把未知路径回退到 index.html 并返回 200，
    // 只看 response.ok 会把 HTML 当 JSON 解析。必须验 content-type。
    if (response.ok && (response.headers.get('content-type') || '').includes('json')) {
      return await response.json()
    }
  } catch {
    // 静态托管没有 API，回落到构建时生成的 models.json。
  }
  const response = await fetch(`${BASE_URL}models.json`, { cache: 'no-store' })
  if (!response.ok) throw new Error(t('error.manifest', { msg: response.status }))
  return response.json()
}

function resolveLibraryUrls(data) {
  // 两种清单格式都吃：
  //   - 扫描器/拖入资源的旧格式 { skeletonUrl, atlasUrl, pages: [{ file, url }] }
  //   - 云端构建的新格式 { skeleton: MediaFile, atlas: MediaFile, pages: { 页名: MediaFile } }
  // 统一归一化成旧格式，下游组件和加载器不需要分叉。
  const models = (Array.isArray(data) ? data : data.models || []).map((model) => {
    // 云端清单每个文件都带 bytes；本地扫描/拖入资源的记录里是总 bytes。
    const cloudBytes = (model.skeleton?.bytes || 0) + (model.atlas?.bytes || 0)
      + (Array.isArray(model.pages)
        ? model.pages.reduce((sum, page) => sum + (page?.bytes || 0), 0)
        : Object.values(model.pages || {}).reduce((sum, file) => sum + (file?.bytes || 0), 0))
    return {
      ...model,
      bytes: Number.isFinite(model.bytes) ? model.bytes : cloudBytes,
      skeletonUrl: assetUrl(model.skeleton?.url || model.skeletonUrl),
      atlasUrl: assetUrl(model.atlas?.url || model.atlasUrl),
      pages: Array.isArray(model.pages)
        ? model.pages.map((page) => ({ ...page, url: assetUrl(page.url) }))
        : Object.entries(model.pages || {}).map(([name, file]) => ({
          ...file,
          name,
          file: name,
          url: assetUrl(file.url),
        })),
    }
  })
  const backgrounds = (data.backgrounds || []).map((item) => ({
    ...item,
    url: assetUrl(item.url),
  }))
  return { models, backgrounds }
}

export default function App() {
  const lang = useLang()
  const [models, setModels] = useState([])
  const [backgrounds, setBackgrounds] = useState([])
  const [release, setRelease] = useState(null)
  const [localModels, setLocalModels] = useState([])
  const [localBackgrounds, setLocalBackgrounds] = useState([])
  const [importing, setImporting] = useState(false)
  const [importNote, setImportNote] = useState('')
  const [dropActive, setDropActive] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [exportOpen, setExportOpen] = useState(false)
  const [zipBusy, setZipBusy] = useState(false)
  const [toast, setToast] = useState(null)
  const toastSeqRef = useRef(0)
  const showToast = useCallback((message, type = 'success') => {
    toastSeqRef.current += 1
    setToast({ id: toastSeqRef.current, message, type })
  }, [])
  const dismissToast = useCallback(() => setToast(null), [])
  const [backgroundOpen, setBackgroundOpen] = useState(false)
  const [showFrame, setShowFrame] = useState(true)
  const [frameOnly, setFrameOnly] = useState(false)
  const [background, setBackground] = useState(null)
  const [backgroundTransform, setBackgroundTransform] = useState(DEFAULT_BACKGROUND_TRANSFORM)
  const [bgColor, setBgColor] = useState('#0f1218')
  // 合并模式下与人物一起显示的背景模型（不暴露给用户单独管理）。
  const [mergedBackground, setMergedBackground] = useState(null)
  const [mergePairs, setMergePairs] = useState(true)
  const objectUrlRef = useRef(null)
  const localUrlsRef = useRef([])
  const folderInputRef = useRef(null)
  const viewerRef = useRef(null)
  const [skillsOpen, setSkillsOpen] = useState(false)

  // 元数据异步加载，加载完更新计数触发列表重渲染，让头像/台词等一次性出现。
  const [metaReady, setMetaReady] = useState(0)
  useEffect(() => {
    loadBundleMeta().then(() => setMetaReady((n) => n + 1))
  }, [])

  // release.json 可选：没有它时前端降级为不显示版本与新标签。
  useEffect(() => {
    fetch(`${BASE_URL}release.json`, { cache: 'no-store' })
      .then((response) => (response.ok && (response.headers.get('content-type') || '').includes('json') ? response.json() : null))
      .then((data) => { if (data && typeof data === 'object') setRelease(data) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetch(`${BASE_URL}name-map.json`, { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (data) setNames(data) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetchLibrary()
      .then((data) => {
        const library = resolveLibraryUrls(data)
        setModels(library.models)
        setBackgrounds(library.backgrounds)
        setSelectedId((prev) => prev || library.models[0]?.id || '')
        setLoading(false)
      })
      .catch((cause) => { setError(cause.message || String(cause)); setLoading(false) })
  }, [])

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    for (const url of localUrlsRef.current) URL.revokeObjectURL(url)
  }, [])

  function releaseObjectUrl() {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = null
    }
  }

  function changeBackground(source, { keepObjectUrl = false } = {}) {
    if (!keepObjectUrl) releaseObjectUrl()
    setBackground(source)
    setBackgroundTransform({ ...DEFAULT_BACKGROUND_TRANSFORM, ...fitBackground(source, 'cover') })
  }

  function uploadBackground(file) {
    const url = URL.createObjectURL(file)
    const probe = new Image()
    probe.onload = () => {
      releaseObjectUrl()
      objectUrlRef.current = url
      changeBackground({
        id: `upload:${file.name}:${Date.now()}`,
        name: file.name.replace(/\.[^.]+$/, ''),
        url,
        width: probe.naturalWidth,
        height: probe.naturalHeight,
      }, { keepObjectUrl: true })
    }
    probe.onerror = () => {
      URL.revokeObjectURL(url)
      setError(t('error.bgImage', { name: file.name }))
    }
    probe.src = url
  }

  function changeWidth(width) {
    setBackgroundTransform((current) => transformForWidth(current, width, background))
  }

  async function importEntries(entries, sourceLabel) {
    if (!entries.length) {
      setImportNote(t('import.noFiles'))
      return
    }
    setImporting(true)
    setImportNote('')
    try {
      const result = await buildLocalLibrary(entries)
      localUrlsRef.current.push(...result.urls)
      setLocalModels((current) => {
        const ids = new Set(current.map((item) => item.id))
        return [...current, ...result.models.filter((item) => !ids.has(item.id))]
      })
      setLocalBackgrounds((current) => {
        const ids = new Set(current.map((item) => item.id))
        return [...current, ...result.backgrounds.filter((item) => !ids.has(item.id))]
      })
      const bgPart = result.backgrounds.length ? t('import.bgPart', { n: result.backgrounds.length }) : ''
      setImportNote(result.models.length
        ? t('import.success', { source: sourceLabel, n: result.models.length, bg: bgPart })
        : t('import.noSpine', { source: sourceLabel }))
      if (result.models.length) setSelectedId(result.models[0].id)
    } catch (cause) {
      setImportNote(t('import.failed', { msg: cause.message || String(cause) }))
    } finally {
      setImporting(false)
    }
  }

  async function onDrop(event) {
    event.preventDefault()
    setDropActive(false)
    const entries = await collectDroppedFiles(event.dataTransfer)
    await importEntries(entries, t('import.sourceDrop'))
  }

  function onDragOver(event) {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropActive(true)
  }

  function onDragLeave(event) {
    if (event.currentTarget.contains(event.relatedTarget)) return
    setDropActive(false)
  }

  function clearLocal() {
    for (const url of localUrlsRef.current) URL.revokeObjectURL(url)
    localUrlsRef.current = []
    setLocalModels([])
    setLocalBackgrounds([])
    setImportNote('')
    // 清掉的是本地模型时才回落到线上第一个；原本选着线上模型则保持不变。
    setSelectedId((prev) => (localModels.some((m) => m.id === prev) ? (models[0]?.id || '') : prev))
    setMergedBackground(null)
  }

  function toggleShowFrame() {
    // 框内预览依赖取景框：隐藏取景框时一并关掉，避免没有参考框的裁剪状态
    if (showFrame && frameOnly) setFrameOnly(false)
    setShowFrame((value) => !value)
  }

  function toggleFrameOnly() {
    // 打开框内预览时，如果取景框是隐藏的，先把它打开
    if (!frameOnly && !showFrame) setShowFrame(true)
    setFrameOnly((value) => !value)
  }

  // metaReady 变化时重算列表，使异步加载的头像映射进入渲染。
  const allModels = useMemo(() => [...models, ...localModels], [models, localModels, metaReady])
  const allBackgrounds = useMemo(() => [...backgrounds, ...localBackgrounds], [backgrounds, localBackgrounds])

  // 模型库里被清掉（比如清空拖入）后，合并的背景引用也一起清掉。
  useEffect(() => {
    if (mergedBackground && !allModels.some((item) => item.id === mergedBackground.id)) {
      setMergedBackground(null)
    }
  }, [allModels, mergedBackground])

  const filtered = useMemo(() => {
    const raw = query.trim().toLowerCase()
    if (!raw) return allModels
    // 所有模型 id 都带 spine_ 前缀，搜它没有任何区分度；匹配串和输入都剥掉它。
    const keyword = raw.replace(/spine_/g, '')
    if (!keyword) return []
    return allModels.filter((model) => {
      const id = String(model.id || '').replace(/spine_/gi, '')
      return `${model.name} ${displayName(model)} ${id} ${model.group} ${model.spineVersionFull}`.toLowerCase().includes(keyword)
    })
  }, [allModels, query, lang])

  const viewItems = useMemo(() => {
    const items = buildViewItems(filtered, mergePairs)
    const newIds = new Set(release?.newIds || [])
    if (!newIds.size) return items
    for (const item of items) {
      item.isNew = newIds.has(item.model.id) || (item.mate && newIds.has(item.mate.id))
    }
    // 新资源置顶，组内保持原顺序（稳定排序）。
    return [...items.filter((item) => item.isNew), ...items.filter((item) => !item.isNew)]
  }, [filtered, mergePairs, release])
  const pairMap = useMemo(() => {
    const map = new Map()
    for (const model of allModels) {
      const key = pairKeyOf(model)
      if (!key) continue
      const leaf = String(model.folder || '').split('/').pop()
      const pair = map.get(key) || {}
      if (leaf === 'angel') pair.angel = model
      else pair.bg = model
      map.set(key, pair)
    }
    return map
  }, [allModels])

  // 选中只由用户点击决定；搜索过滤列表时不改变当前预览的模型。
  const selected = allModels.find((model) => model.id === selectedId) || null

  async function exportResources() {
    if (!selected || zipBusy) return
    setZipBusy(true)
    try {
      const models = mergedBackground ? [selected, mergedBackground] : [selected]
      const result = await downloadModelZip(models)
      showToast(t('toast.exported', { n: result.files, size: formatZipBytes(result.bytes) }), 'success')
    } catch (cause) {
      showToast(t('toast.exportFailed', { msg: cause.message || String(cause) }), 'error')
    } finally {
      setZipBusy(false)
    }
  }

  // 合并模式下，选中人物时自动把同名背景送进预览；关闭时撤掉。
  useEffect(() => {
    let background = null
    if (mergePairs && selected) {
      const key = pairKeyOf(selected)
      const bg = key ? pairMap.get(key)?.bg : null
      if (bg && bg.id !== selected.id) background = bg
    }
    setMergedBackground((current) => (current?.id === background?.id ? current : background))
  }, [mergePairs, selected, pairMap])

  return (
    <div className="app" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <input
        ref={folderInputRef}
        type="file"
        webkitdirectory=""
        multiple
        hidden
        onChange={(event) => {
          const entries = Array.from(event.target.files || []).map((file) => ({
            path: file.webkitRelativePath || file.name,
            file,
          }))
          event.target.value = ''
          importEntries(entries, t('import.sourceFolder'))
        }}
      />
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-top">
            <div>
              <div className="brand-title"><img className="brand-logo" src="/logo.jpg" alt="" width="36" height="36" />{t('app.title')}</div>
              <div className="brand-sub">{t('app.subtitle')}</div>
            </div>
          </div>
          <div className="counts">
            {localModels.length > 0 && <span>{t('app.dropped', { n: localModels.length })}</span>}
            {release?.version && <span className="count-version" title={t('app.versionTip')}>{t('app.version', { v: release.version })}</span>}
            <span className="search-tip" tabIndex={0}>
              <span className="search-tip-icon" aria-hidden="true">?</span>
              <span className="search-tip-pop" role="tooltip">{t('search.tip')}</span>
            </span>
          </div>
        </div>

        <input
          className="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('search.placeholder')}
        />

        <div className="import-actions">
          <button className="bar-button" disabled={importing} onClick={() => folderInputRef.current?.click()}>
            {importing ? t('import.importing') : t('import.folder')}
          </button>
          {localModels.length > 0 && <button className="bar-button" onClick={clearLocal}>{t('import.clear')}</button>}
        </div>
        {importNote && <div className="import-note">{importNote}</div>}

        <div className="list-head">
          <span>{t('list.title', { n: viewItems.length })}</span>
          <label className="merge-toggle" title={t('list.mergeTip')}>
            <input
              type="checkbox"
              checked={mergePairs}
              onChange={(event) => {
                const next = event.target.checked
                setMergePairs(next)
                if (next && selected) {
                  const pair = pairMap.get(pairKeyOf(selected))
                  if (pair?.angel && pair.angel.id !== selected.id) setSelectedId(pair.angel.id)
                }
              }}
            />
            {t('list.merge')}
          </label>
        </div>
        <div className="list">
          {loading && <div className="hint">{t('list.loading')}</div>}
          {error && <div className="error-box">{error}</div>}
          {!loading && !error && viewItems.length === 0 && <div className="hint">{t('list.empty')}</div>}
          {viewItems.map((entry) => {
            const model = entry.model
            const isSelected = selected && selected.id === model.id
            const issues = [
              ...(Array.isArray(model.issues) ? model.issues : []),
              ...(Array.isArray(entry.mate?.issues) ? entry.mate.issues : []),
            ]
            return (
              <div
                key={entry.key}
                className={'list-item' + (entry.isNew ? ' is-new' : '') + (isSelected ? ' selected' : '')}
              >
                <button
                  className="item-pick"
                  onClick={() => setSelectedId(model.id)}
                  title={entry.mate ? `${model.id} + ${entry.mate.id}` : model.id}
                >
                  {(() => {
                    const avatar = avatarUrlOf(model)
                    return avatar ? <img className="item-avatar" src={avatar} alt="" loading="lazy" /> : null
                  })()}
                  <span className="item-text">
                      <span className="item-name">
                      {displayName(model)}
                      <span className="item-id">({shortIdOf(model)})</span>
                      {entry.isNew && <span className="item-new">{t('list.new')}</span>}
                    </span>
                    <span className="item-meta">
                      {entry.mate
                        ? <span className="item-pair">{t('list.pair')}</span>
                        : entry.kind && <span className="item-kind">{t(entry.kind === 'angel' ? 'list.character' : 'list.background')}</span>}
                      {model.local && <span className="item-local">{t('list.droppedTag')}</span>}
                      {formatBytes(entry.bytes) && <span className="item-size">{formatBytes(entry.bytes)}</span>}
                    </span>
                    {issues.length > 0 && <span className="item-issue">{issues.join('；')}</span>}
                  </span>
                </button>
              </div>
            )
          })}
        </div>

        <div className="sidebar-footer">
          <span className="footer-label">{t('footer.language')}</span>
          <LanguageSwitch />
          <div className="footer-links">
            <a href="https://github.com/mikoberry" target="_blank" rel="noopener noreferrer" title="GitHub">
              <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
              </svg>
            </a>
            <a href="https://steamcommunity.com/id/mikoberry" target="_blank" rel="noopener noreferrer" title="Steam">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M11.979 0C5.678 0 .511 4.86.022 11.037l6.432 2.658c.545-.371 1.203-.59 1.912-.59.063 0 .125.004.188.006l2.861-4.142V8.91c0-2.495 2.028-4.524 4.524-4.524 2.494 0 4.524 2.031 4.524 4.527s-2.03 4.525-4.524 4.525h-.105l-4.076 2.911c0 .052.004.105.004.159 0 1.875-1.515 3.396-3.39 3.396-1.635 0-3.016-1.173-3.331-2.727L.436 15.27C1.862 20.307 6.486 24 11.979 24c6.627 0 11.999-5.373 11.999-12S18.605 0 11.979 0zM7.54 18.21l-1.473-.61c.262.543.714.999 1.314 1.25 1.297.539 2.793-.076 3.332-1.375.263-.63.264-1.319.005-1.949s-.75-1.121-1.377-1.383c-.624-.26-1.29-.249-1.878-.03l1.523.63c.956.4 1.409 1.5 1.009 2.455-.397.957-1.497 1.41-2.454 1.012H7.54zm11.415-9.303c0-1.662-1.353-3.015-3.015-3.015-1.665 0-3.015 1.353-3.015 3.015 0 1.665 1.35 3.015 3.015 3.015 1.663 0 3.015-1.35 3.015-3.015zm-5.273-.005c0-1.252 1.013-2.266 2.265-2.266 1.249 0 2.266 1.014 2.266 2.266 0 1.251-1.017 2.265-2.266 2.265-1.253 0-2.265-1.014-2.265-2.265z" />
              </svg>
            </a>
          </div>
        </div>
      </aside>

      <main className="main">
        <div className="stage">
          {selected
            ? (
              <SpineViewer
                ref={viewerRef}
                model={selected}
                backgroundModel={mergedBackground}
                background={background}
                backgroundTransform={backgroundTransform}
                bgColor={bgColor}
                showFrame={showFrame}
                frameOnly={frameOnly}
                skillsOpen={skillsOpen}
                onSkillsToggle={setSkillsOpen}
              />
            )
            : loading
              ? <div className="stage-loading"><span className="viewer-spinner" aria-hidden="true" /> {t('stage.loading')}</div>
              : <div className="empty">{t('stage.empty')}</div>}
        </div>
        {selected && (
          <div className="path-bar">
            <strong>{displayName(selected)}</strong>
            <span>{selected.folder || 'root'}</span>
            <code>{selected.local ? selected.file : selected.skeletonUrl}</code>
            <span className="path-actions">
              <button
                className="bar-button"
                title={t('viewer.dialogueTip')}
                onClick={() => {
                  if (!viewerRef.current?.showRandomDialogue()) showToast(t('viewer.dialogueNone'), 'error')
                }}
              >
                {t('viewer.dialogue')}
              </button>
              <button
                className="bar-button"
                title={t('viewer.voiceTip')}
                onClick={() => {
                  if (!viewerRef.current?.playRandomVoice()) showToast(t('viewer.voiceNone'), 'error')
                }}
              >
                {t('viewer.voice')}
              </button>
              {skillsOf(selected).length > 0 && (
                <button
                  className={'bar-button' + (skillsOpen ? ' active' : '')}
                  aria-expanded={skillsOpen}
                  title={t('viewer.skillTip')}
                  onClick={() => setSkillsOpen((value) => !value)}
                >
                  {t('viewer.skill')}
                </button>
              )}
              <button
                className={'bar-button' + (showFrame ? ' active' : '')}
                onClick={toggleShowFrame}
              >
                {t('bar.frame', { state: showFrame ? t('common.show') : t('common.hide') })}
              </button>
              <button
                className={'bar-button' + (frameOnly ? ' active' : '')}
                title={t('bar.frameOnlyTip')}
                onClick={toggleFrameOnly}
              >
                {t('bar.frameOnly', { state: frameOnly ? t('common.on') : t('common.off') })}
              </button>
              <button
                className={'bar-button' + (backgroundOpen ? ' active' : '')}
                onClick={() => setBackgroundOpen((value) => !value)}
              >
                {t('bar.background', { suffix: background ? t('bar.backgroundSet') : '' })}
              </button>
              <button className="bar-button primary" onClick={() => setExportOpen(true)}>{t('bar.exportVideo')}</button>
              <button
                className="bar-button"
                disabled={zipBusy || !selected}
                title={t('bar.exportResTip')}
                onClick={exportResources}
              >
                {zipBusy ? t('bar.packing') : t('bar.exportRes')}
              </button>
            </span>
          </div>
        )}
      </main>

      {dropActive && (
        <div className="drop-overlay">
          <div className="drop-card">{t('drop.hint')}</div>
        </div>
      )}

      {backgroundOpen && selected && (
        <BackgroundPanel
          sources={allBackgrounds}
          source={background}
          transform={backgroundTransform}
          bgColor={bgColor}
          onBgColorChange={setBgColor}
          onSourceChange={changeBackground}
          onUpload={uploadBackground}
          onTransform={setBackgroundTransform}
          onWidthChange={changeWidth}
          onPreset={(mode) => setBackgroundTransform((current) => ({
            ...current,
            ...fitBackground(background, mode),
            x: 0,
            y: 0,
          }))}
          onReset={() => changeBackground(background, { keepObjectUrl: objectUrlRef.current !== null })}
          onClose={() => setBackgroundOpen(false)}
        />
      )}

      {exportOpen && selected && (
        <ExportPanel
          key={selected.id}
          api={viewerRef.current}
          model={selected}
          backgroundSource={background}
          backgroundTransform={backgroundTransform}
          backgroundColor={bgColor}
          onClose={() => setExportOpen(false)}
        />
      )}

      <Toast key={toast?.id ?? 'empty'} toast={toast} onDismiss={dismissToast} />
    </div>
  )
}
