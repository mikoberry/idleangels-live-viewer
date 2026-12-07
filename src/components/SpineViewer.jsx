import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { t, useLang } from '../i18n/index.js'
import { displayName } from '../i18n/names.js'
import { computeFrameRect, EXPORT_HEIGHT, EXPORT_WIDTH } from '../lib/framing.js'
import { loadSpineModel } from '../lib/modelLoader.js'
import { voiceOf, dialoguesOf, skillsOf } from '../lib/bundleMeta.js'
import { spineRuntime, updatePose } from '../lib/runtimes.js'
import BackgroundLayer from './BackgroundLayer.jsx'
import FramingOverlay from './FramingOverlay.jsx'
import PlaybackControls from './PlaybackControls.jsx'

const BASE_URL = import.meta.env.BASE_URL || '/'
const BLEND_LABELS = { 0: 'Normal', 1: 'Additive', 2: 'Multiply', 3: 'Screen' }
// 光效片可能比人物大几十倍，取景时单独判断，避免人物被压成一小点。
const EFFECT_SLOT = /(^|[/_])(fx|effect)[/_]|(guangquan|guangyun)/i
// 单个模型的缩放范围：太小看不见，太大直接把整屏撑爆
const SCALE_MIN = 0.1
// 上限 1000%，放大观察局部细节用
const SCALE_MAX = 10

// 从模型目录里取 spine_<代号>，用于查语音映射（如 idleangels/spine_ad0/angel → spine_ad0）
function voiceKeyOf(model) {
  const parts = String(model?.folder || model?.id || '').split('/')
  return parts.find((part) => /^spine_/i.test(part))?.toLowerCase() || ''
}

/** 旧映射兜底：随机播放对应角色的日语语音。 */
function playLegacyVoice(key, map, audioRef) {
  const entry = map?.[key]
  if (!entry?.clips?.length) return false
  const clip = entry.clips[Math.floor(Math.random() * entry.clips.length)]
  const url = `${BASE_URL}voice/jp/${encodeURIComponent(entry.folder)}/${encodeURIComponent(clip)}`
  let audio = audioRef.current
  if (!audio) {
    audio = new Audio()
    audio.preload = 'none'
    audioRef.current = audio
  }
  audio.pause()
  audio.src = url
  audio.currentTime = 0
  audio.play().catch(() => {})
  return true
}

function isEffectSlot(slot, attachment) {
  return [slot.data.name, attachment?.name, slot.bone?.data?.name]
    .some((name) => typeof name === 'string' && EFFECT_SLOT.test(name))
}

// 背景模型要绘制在人物下面，也不参与取景，否则大背景会把人物缩得很小。
function isBackgroundModel(model) {
  const leaf = String(model?.folder || '').split('/').pop().toLowerCase()
  return leaf === 'bg' || /(^|\/)bg\//i.test(String(model?.id || ''))
}

// 默认动画优先 Idle：资源里可能写作 Idle / idle / Idle_xxx，都没有才退回第一段。
function defaultAnimation(names = []) {
  if (names.includes('Idle')) return 'Idle'
  const exact = names.find((name) => String(name).toLowerCase() === 'idle')
  if (exact) return exact
  const loose = names.find((name) => /idle/i.test(String(name)))
  return loose || names[0] || ''
}


function worldVerticesOf(runtime, slot, attachment) {
  // 3.8 的 RegionAttachment 仍按 bone 计算，4.x 改成了按 slot，签名也不同。
  if (runtime.legacy && runtime.RegionAttachment && attachment instanceof runtime.RegionAttachment) {
    const vertices = new Float32Array(8)
    attachment.computeWorldVertices(slot.bone, vertices, 0, 2)
    return vertices
  }
  const length = attachment?.worldVerticesLength
  if (!length) return null
  const vertices = new Float32Array(length)
  attachment.computeWorldVertices(slot, 0, length, vertices, 0, 2)
  return vertices
}

function boundsOf(runtime, skeleton, includeEffects) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  let found = 0
  for (const slot of skeleton.slots) {
    const attachment = slot.getAttachment()
    if (!attachment) continue
    if (!includeEffects && (slot.data.blendMode !== 0 || isEffectSlot(slot, attachment))) continue
    const vertices = worldVerticesOf(runtime, slot, attachment)
    if (!vertices) continue
    for (let i = 0; i < vertices.length; i += 2) {
      minX = Math.min(minX, vertices[i])
      maxX = Math.max(maxX, vertices[i])
      minY = Math.min(minY, vertices[i + 1])
      maxY = Math.max(maxY, vertices[i + 1])
    }
    found++
  }
  if (!found || !Number.isFinite(minX) || maxX - minX <= 0) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function pickBounds(runtime, skeleton) {
  let full
  if (typeof skeleton.getBoundsRect === 'function') {
    full = skeleton.getBoundsRect()
  } else {
    // 3.8 只有 getBounds(offset, size, temp)
    const offset = new runtime.Vector2()
    const size = new runtime.Vector2()
    skeleton.getBounds(offset, size, [])
    full = { x: offset.x, y: offset.y, width: size.x, height: size.y }
  }
  if (!Number.isFinite(full.width) || full.width <= 0) return full
  const core = boundsOf(runtime, skeleton, false)
  if (!core) return full
  const ratio = Math.max(full.width / Math.max(core.width, 1), full.height / Math.max(core.height, 1))
  return ratio > 2.5 ? core : full
}

function measureItems(items) {
  for (const item of items) {
    // 量尺寸时先归零，拿到的包围盒才是模型自身的、不含布局偏移与用户缩放。
    item.skeleton.x = 0
    item.skeleton.y = 0
    item.skeleton.scaleX = 1
    item.skeleton.scaleY = 1
    updatePose(item.runtime, item.skeleton, 0, { reset: true })
    const bounds = pickBounds(item.runtime, item.skeleton)
    const valid = Number.isFinite(bounds.width) && bounds.width > 0 && Number.isFinite(bounds.height)
    item.baseBounds = valid ? bounds : { x: 0, y: 0, width: 100, height: 100 }
  }
  return items
}

/**
 * 每个模型自己的变换（相对布局位置的偏移 + 缩放），按模型 id 保存，
 * 画面里增删模型或切换选中后仍会保留。
 */
function transformOf(transforms, id) {
  let tf = transforms.get(id)
  if (!tf) {
    tf = { x: 0, y: 0, scale: 1 }
    transforms.set(id, tf)
  }
  return tf
}

function applyTransform(item, transforms) {
  const tf = transformOf(transforms, item.model.id)
  item.skeleton.x = item.base.x + tf.x
  item.skeleton.y = item.base.y + tf.y
  item.skeleton.scaleX = tf.scale
  item.skeleton.scaleY = tf.scale
  return tf
}

/**
 * 保持每个模型自己的世界坐标；人物和它的背景本来就按同一坐标系制作。
 * 用户拖动/缩放得到的是叠加在上面的个人变换。
 */
function arrangeScene(items, transforms) {
  measureItems(items)
  for (const item of items) item.base = { x: 0, y: 0 }
  for (const item of items) applyTransform(item, transforms)
  return items
}

function fitCamera(camera, canvas, items, resetPosition = true) {
  const framed = items.filter((item) => !isBackgroundModel(item.model))
  const targets = framed.length ? framed : items
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const item of targets) {
    updatePose(item.runtime, item.skeleton, 0, { reset: true })
    const bounds = pickBounds(item.runtime, item.skeleton)
    if (!Number.isFinite(bounds.width) || bounds.width <= 0) continue
    minX = Math.min(minX, bounds.x)
    minY = Math.min(minY, bounds.y)
    maxX = Math.max(maxX, bounds.x + bounds.width)
    maxY = Math.max(maxY, bounds.y + bounds.height)
  }
  if (minX === Infinity) { minX = -100; minY = -100; maxX = 100; maxY = 100 }

  const width = Math.max(maxX - minX, 1)
  const height = Math.max(maxY - minY, 1)
  const rect = computeFrameRect(canvas.width, canvas.height)
  camera.setViewport(canvas.width, canvas.height)
  if (resetPosition) camera.position.set((minX + maxX) / 2, (minY + maxY) / 2, 0)
  camera.update()
  // 按取景框而非整块画布取景，模型才会完整落在虚线框里
  return Math.max(width / rect.w, height / rect.h) * 1.12
}

const SpineViewer = forwardRef(function SpineViewer({
  model,
  backgroundModel = null,
  background,
  backgroundTransform,
  bgColor = '#0f1218',
  showFrame = true,
  frameOnly = false,
  skillsOpen = false,
  onSkillsToggle,
}, ref) {
  const lang = useLang()
  const rootRef = useRef(null)
  const canvasRef = useRef(null)
  const cameraRef = useRef(null)
  const loadedRef = useRef([])
  const runtimeRef = useRef(null)
  const exportApiRef = useRef(null)
  const exportingRef = useRef(false)
  const fitZoomRef = useRef(1)
  const viewZoomRef = useRef(100)
  const playingRef = useRef(true)
  const speedRef = useRef(1)
  const hiddenRef = useRef(new Set())
  const pendingDeltaRef = useRef(0)
  const preferredAnimRef = useRef('')
  const syncCamerasRef = useRef(null)
  // 每个模型自己的位移/缩放，按模型 id 存；切换模型后仍保留
  const transformsRef = useRef(new Map())
  const activeIdRef = useRef('')
  const modelApiRef = useRef(null)
  const voiceMapRef = useRef(null)
  const voiceAudioRef = useRef(null)

  // 语音映射是静态表，加载失败就静默禁用，不影响模型预览。
  useEffect(() => {
    let disposed = false
    fetch(`${BASE_URL}voice-map.json`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (!disposed) voiceMapRef.current = data })
      .catch(() => {})
    return () => {
      disposed = true
      window.clearTimeout(dialogueTimerRef.current)
      voiceAudioRef.current?.pause()
    }
  }, [])

  const [animations, setAnimations] = useState([])
  const [current, setCurrent] = useState('')
  const [slots, setSlots] = useState([])
  const [hidden, setHidden] = useState([])
  const [slotsOpen, setSlotsOpen] = useState(false)
  const [slotQuery, setSlotQuery] = useState('')
  const [animationsOpen, setAnimationsOpen] = useState(true)
  const [dialogue, setDialogue] = useState('')
  const dialogueTimerRef = useRef(0)
  const [skillStage, setSkillStage] = useState('')
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [activeName, setActiveName] = useState('')
  const [modelScale, setModelScale] = useState(100)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => { playingRef.current = playing }, [playing])
  useEffect(() => { speedRef.current = speed }, [speed])

  useImperativeHandle(ref, () => ({
    kind: 'spine',
    getCanvas: () => canvasRef.current,
    getDuration: () => exportApiRef.current?.duration() || 0,
    getName: () => exportApiRef.current?.name() || '',
    prepare: (size) => exportApiRef.current?.prepare(size),
    step: (dt) => exportApiRef.current?.step(dt),
    finish: () => { exportingRef.current = false; exportApiRef.current?.finish() },
    playRandomVoice: () => playRandomVoice(),
    showRandomDialogue: () => showRandomDialogue(),
  }), [model, lang])

  function applyViewZoom(next, anchor = null) {
    const camera = cameraRef.current
    if (!camera) return
    const value = Math.min(2000, Math.max(10, next))
    let before = null
    if (anchor && camera.screenToWorld) {
      before = camera.screenToWorld(new runtimeRef.current.Vector3(anchor.x, anchor.y, 0), camera.viewportWidth, camera.viewportHeight)
    }
    viewZoomRef.current = value
    camera.zoom = fitZoomRef.current / (value / 100)
    camera.update()
    if (before) {
      const after = camera.screenToWorld(new runtimeRef.current.Vector3(anchor.x, anchor.y, 0), camera.viewportWidth, camera.viewportHeight)
      camera.position.x += before.x - after.x
      camera.position.y += before.y - after.y
      camera.update()
    }
    syncCamerasRef.current?.()
  }

  // 切换人物或合并的背景时，整条链路重新加载，但尽量保留当前播放的动画名。
  const backgroundKey = backgroundModel?.id || ''

  useEffect(() => {
    let disposed = false
    let frameId = 0
    let cleanup = () => {}

    setError('')
    setLoading(true)
    setAnimations([])
    setCurrent('')
    setSlots([])
    setHidden([])
    hiddenRef.current = new Set()
    setSlotQuery('')
    viewZoomRef.current = 100

    ;(async () => {
      try {
        const canvas = canvasRef.current
        // 画布透明，背景由 HTML 图层负责；WebCodecs 导出时先在 2D 画布画背景再叠这层。
        const gl = canvas.getContext('webgl', {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          preserveDrawingBuffer: true,
        })
        if (!gl) throw new Error(t('error.webgl'))

        // 第一个永远是当前选中的模型；可选第二个是合并模式下自带的背景。
        const sources = [{ key: 'primary', model, primary: true }]
        if (backgroundModel) sources.push({ key: 'background', model: backgroundModel, primary: false })
        const loaded = []
        const failures = []
        for (const source of sources) {
          try {
            const runtime = spineRuntime(source.model.spineVersion)
            if (!runtime) throw new Error(t('error.spineVersion', { v: source.model.spineVersionFull || t('common.unknown') }))
            const data = await loadSpineModel(gl, runtime, source.model)
            // 加载期间模型可能已经切换/组件已卸载，旧实例绝不能继续往下注册事件
            if (disposed) {
              data.atlas.dispose()
              return
            }
            // 每个模型一个 SceneRenderer：不同 Spine 版本的着色器/顶点格式不能共用。
            const renderer = new runtime.SceneRenderer(canvas, gl)
            loaded.push({ ...data, runtime, renderer, camera: renderer.camera, key: source.key, model: source.model, primary: source.primary })
          } catch (cause) {
            const message = `${source.model.name}：${cause.message || String(cause)}`
            if (source.primary) {
              // 当前模型加载失败就没法继续，先把已经加载好的额外模型释放掉。
              for (const item of loaded) {
                item.renderer.dispose()
                item.atlas.dispose()
              }
              throw new Error(message)
            }
            failures.push(message)
          }
        }
        if (disposed) {
          for (const item of loaded) {
            item.renderer.dispose()
            item.atlas.dispose()
          }
          return
        }
        if (!loaded.length) throw new Error(failures[0] || t('error.noModel'))
        if (failures.length) setError(t('error.partialFail', { msg: failures.join('；') }))

        // 背景先画、人物后画；controls / 动画名仍以 primary（人物）为准。
        const drawOrder = [
          ...loaded.filter((item) => isBackgroundModel(item.model)),
          ...loaded.filter((item) => !isBackgroundModel(item.model)),
        ]
        const primary = loaded[0]
        const runtime = primary.runtime
        loadedRef.current = loaded
        runtimeRef.current = runtime

        // 合并模式下人物和配套背景是一个整体：拖动、缩放、复位都同步作用到两者。
        const backgroundItem = backgroundModel ? loaded.find((item) => item.key === 'background') || null : null
        function linkedItems(item) {
          if (!item) return []
          if (backgroundItem && (item === primary || item === backgroundItem)) return [primary, backgroundItem]
          return [item]
        }

        // 所有模型共享同一个“动画名”；首次进入默认 Idle，手动选过的动画在切换模型时保留。
        const fallback = defaultAnimation(primary.names)
        const preferred = preferredAnimRef.current || fallback
        for (const item of loaded) {
          const name = item.names.includes(preferred) ? preferred : defaultAnimation(item.names)
          if (name) item.state.setAnimation(0, name, true)
        }
        preferredAnimRef.current = primary.names.includes(preferred) ? preferred : fallback

        const slotMeta = new Map()
        for (const slot of primary.skeleton.slots) {
          if (!slotMeta.has(slot.data.name)) {
            slotMeta.set(slot.data.name, { name: slot.data.name, blend: slot.data.blendMode })
          }
        }
        setSlots(Array.from(slotMeta.values()))
        setAnimations(primary.names)
        setCurrent(preferredAnimRef.current)

        const camera = primary.camera
        cameraRef.current = camera
        let cameraReady = false

        arrangeScene(loaded, transformsRef.current)

        // 每个 SceneRenderer 有自己的相机，缩放/平移后统一同步过来。
        function syncCameras() {
          for (const item of loaded) {
            if (item.camera === camera) continue
            item.camera.setViewport(canvas.width, canvas.height)
            item.camera.position.set(camera.position.x, camera.position.y, 0)
            item.camera.zoom = camera.zoom
            item.camera.update()
          }
        }
        syncCamerasRef.current = syncCameras

        // ---- 单个模型的选中与变换 ----
        function itemById(id) {
          return loaded.find((item) => item.model.id === id) || null
        }
        function activeItem() {
          const found = itemById(activeIdRef.current)
          if (found) return found
          activeIdRef.current = primary.model.id
          return primary
        }
        function syncActiveState() {
          const item = activeItem()
          const tf = transformOf(transformsRef.current, item.model.id)
          setActiveName(displayName(item.model))
          setModelScale(Math.round(tf.scale * 100))
        }
        function activate(item) {
          if (!item || activeIdRef.current === item.model.id) return
          activeIdRef.current = item.model.id
          syncActiveState()
        }
        syncActiveState()

        // 模型的世界包围盒：本地包围盒按自身缩放放大，再叠上位移
        function worldRectOf(item) {
          const bounds = item.baseBounds
          const scale = item.skeleton.scaleX || 1
          return {
            x: item.skeleton.x + bounds.x * scale,
            y: item.skeleton.y + bounds.y * scale,
            w: bounds.width * scale,
            h: bounds.height * scale,
          }
        }
        // 命中用「当前姿态」的紧密包围盒，比 setup pose 的基准框更贴合画面
        function liveRectOf(item) {
          const bounds = pickBounds(item.runtime, item.skeleton)
          if (!Number.isFinite(bounds.width) || bounds.width <= 0) return null
          return { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height }
        }
        function pickAt(world) {
          // 合并模式下背景也算命中区，返回人物作为整组代表；否则只命中人物。
          const targets = backgroundItem ? [primary, backgroundItem] : [primary]
          for (const item of targets) {
            const rect = liveRectOf(item) || worldRectOf(item)
            if (world.x >= rect.x && world.x <= rect.x + rect.w && world.y >= rect.y && world.y <= rect.y + rect.h) {
              return primary
            }
          }
          return null
        }
        function setItemScale(item, nextScale, anchorWorld = null) {
          const group = linkedItems(item)
          if (!group.length) return
          const leader = transformOf(transformsRef.current, group[0].model.id)
          const to = Math.min(SCALE_MAX, Math.max(SCALE_MIN, nextScale))
          if (Math.abs(to - leader.scale) < 1e-4) return
          for (const target of group) {
            const tf = transformOf(transformsRef.current, target.model.id)
            const ratio = to / tf.scale
            const ox = target.skeleton.x
            const oy = target.skeleton.y
            // 有光标锚点时，整组围绕同一个世界坐标点缩放，人物和背景不会错位
            const ax = anchorWorld ? anchorWorld.x : ox
            const ay = anchorWorld ? anchorWorld.y : oy
            tf.scale = to
            tf.x += (ax - (ax - ox) * ratio) - ox
            tf.y += (ay - (ay - oy) * ratio) - oy
            applyTransform(target, transformsRef.current)
          }
          setModelScale(Math.round(to * 100))
        }
        function resetItemTransform(item) {
          for (const target of linkedItems(item)) {
            const tf = transformOf(transformsRef.current, target.model.id)
            tf.x = 0
            tf.y = 0
            tf.scale = 1
            applyTransform(target, transformsRef.current)
          }
          setModelScale(100)
        }

        // 开发期调试接口：方便在浏览器里核对每个模型的包围盒与命中结果
        if (import.meta.env.DEV) {
          window.__spineViewer = {
            items: () => loaded.map((item) => ({
              name: item.model.name,
              id: item.model.id,
              rect: liveRectOf(item) || worldRectOf(item),
              x: item.skeleton.x,
              y: item.skeleton.y,
              scale: item.skeleton.scaleX,
              base: item.base,
            })),
            hit: (x, y) => pickAt({ x, y })?.model.name || null,
            // 世界坐标 -> canvas 像素，方便调试/自动化核对
            screenOf: (wx, wy) => {
              const point = new runtime.Vector3(wx, wy, 0)
              point.project(camera.projectionView)
              return {
                x: (point.x + 1) / 2 * canvas.width,
                y: canvas.height - ((point.y + 1) / 2 * canvas.height) - 1,
                cw: canvas.width,
                ch: canvas.height,
              }
            },
            view: () => ({ zoom: camera.zoom, x: camera.position.x, y: camera.position.y }),
          }
        }

        modelApiRef.current = {
          scaleToPercent(percent) {
            // 滑块/±按钮按百分比绝对值设置，step=1（1%）。
            const item = activeItem()
            setItemScale(item, Math.max(SCALE_MIN, Math.min(SCALE_MAX, Number(percent) / 100)))
          },
          reset() {
            if (exportingRef.current) return
            resetItemTransform(activeItem())
          },
        }

        function resize() {
          if (exportingRef.current) return
          const rect = rootRef.current.getBoundingClientRect()
          const ratio = Math.min(window.devicePixelRatio || 1, 2)
          canvas.width = Math.max(1, Math.round(rect.width * ratio))
          canvas.height = Math.max(1, Math.round(rect.height * ratio))
          fitZoomRef.current = fitCamera(camera, canvas, loaded, !cameraReady)
          cameraReady = true
          applyViewZoom(viewZoomRef.current)
        }
        resize()
        const observer = new ResizeObserver(resize)
        observer.observe(rootRef.current)

        function canvasPoint(event) {
          const rect = canvas.getBoundingClientRect()
          return {
            x: (event.clientX - rect.left) * canvas.width / Math.max(rect.width, 1),
            y: (event.clientY - rect.top) * canvas.height / Math.max(rect.height, 1),
          }
        }
        function worldPoint(event) {
          const point = canvasPoint(event)
          return camera.screenToWorld(new runtime.Vector3(point.x, point.y, 0), canvas.width, canvas.height)
        }
        function onWheel(event) {
          if (exportingRef.current) return
          event.preventDefault()
          const point = canvasPoint(event)
          const world = worldPoint(event)
          const target = pickAt(world)
          if (target) {
            // 光标在一个模型上：滚轮调整这个模型的大小
            activate(target)
            const tf = transformOf(transformsRef.current, target.model.id)
            setItemScale(target, tf.scale * Math.exp(-event.deltaY * 0.0015), world)
            return
          }
          // 空白处滚轮仍然缩放整个视图
          applyViewZoom(viewZoomRef.current * Math.exp(-event.deltaY * 0.001), point)
        }

        let drag = null
        function onPointerDown(event) {
          if (exportingRef.current) return
          const target = pickAt(worldPoint(event))
          activate(target)
          drag = { target, last: { x: event.clientX, y: event.clientY } }
          canvas.setPointerCapture(event.pointerId)
          canvas.style.cursor = target ? 'move' : 'grabbing'
        }
        function onPointerMove(event) {
          if (exportingRef.current) return
          if (!drag) {
            // 悬停在模型上时给出可拖动的提示
            canvas.style.cursor = pickAt(worldPoint(event)) ? 'move' : 'grab'
            return
          }
          const dx = event.clientX - drag.last.x
          const dy = event.clientY - drag.last.y
          drag.last = { x: event.clientX, y: event.clientY }
          const rect = canvas.getBoundingClientRect()
          const ratio = canvas.width / Math.max(rect.width, 1)
          if (drag.target) {
            // 拖模型：合并模式下人物和背景同步位移，1:1 跟随光标
            for (const target of linkedItems(drag.target)) {
              const tf = transformOf(transformsRef.current, target.model.id)
              tf.x += dx * ratio * camera.zoom
              tf.y -= dy * ratio * camera.zoom
              applyTransform(target, transformsRef.current)
            }
            return
          }
          // 拖空白：平移整个视图
          camera.position.x -= dx * ratio * camera.zoom
          camera.position.y += dy * ratio * camera.zoom
          camera.update()
          syncCameras()
        }
        function onPointerUp(event) {
          drag = null
          try { canvas.releasePointerCapture(event.pointerId) } catch { /* noop */ }
          canvas.style.cursor = 'grab'
        }
        canvas.style.cursor = 'grab'
        canvas.addEventListener('wheel', onWheel, { passive: false })
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointermove', onPointerMove)
        canvas.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointercancel', onPointerUp)

        function drawScene() {
          gl.viewport(0, 0, canvas.width, canvas.height)
          gl.clearColor(0, 0, 0, 0)
          gl.clear(gl.COLOR_BUFFER_BIT)
          for (const item of drawOrder) {
            item.state.apply(item.skeleton)
            updatePose(item.runtime, item.skeleton, pendingDeltaRef.current)
            // 槽位开关只作用于当前选中的模型，其它模型的槽位名不一定相同。
            const detached = []
            if (item.primary && hiddenRef.current.size) {
              for (const slot of item.skeleton.slots) {
                if (hiddenRef.current.has(slot.data.name) && slot.attachment) {
                  detached.push([slot, slot.attachment])
                  slot.attachment = null
                }
              }
            }
            item.renderer.begin()
            item.renderer.drawSkeleton(item.skeleton, item.pma)
            item.renderer.end()
            for (const [slot, attachment] of detached) slot.attachment = attachment
          }
        }

        function advance(seconds) {
          pendingDeltaRef.current = seconds
          for (const item of loaded) item.state.update(seconds)
        }

        function frame(now) {
          if (exportingRef.current) return
          const elapsed = Math.min((now - last) / 1000, 0.1)
          last = now
          advance(playingRef.current ? elapsed * speedRef.current : 0)
          drawScene()
          frameId = requestAnimationFrame(frame)
        }
        let last = performance.now()
        frameId = requestAnimationFrame(frame)
        // 先同步画一帧再撤掉 loading，避免遮罩消失的瞬间画布还是空的。
        pendingDeltaRef.current = 0
        drawScene()
        if (!disposed) setLoading(false)

        let snapshot = null
        exportApiRef.current = {
          name() {
            const entry = primary.state.getCurrent(0)
            return entry?.animation?.name || primary.names[0] || ''
          },
          duration() {
            // 多模型时取最长的一段，保证每个模型的动画都播完。
            return loaded.reduce((max, item) => {
              const entry = item.state.getCurrent(0)
              const value = entry?.animation?.duration || 0
              return Number.isFinite(value) ? Math.max(max, value) : max
            }, 0)
          },
          prepare(size = {}) {
            cancelAnimationFrame(frameId)
            exportingRef.current = true
            const { width = EXPORT_WIDTH, height = EXPORT_HEIGHT } = size
            const rect = computeFrameRect(canvas.width, canvas.height)
            snapshot = { width: canvas.width, height: canvas.height, zoom: camera.zoom, x: camera.position.x, y: camera.position.y }
            canvas.width = width
            canvas.height = height
            camera.setViewport(width, height)
            camera.zoom = snapshot.zoom * rect.w / width
            camera.update()
            syncCameras()
          },
          step(dtMs) {
            advance(dtMs / 1000)
            drawScene()
          },
          finish() {
            exportingRef.current = false
            snapshot = null
            resize()
            last = performance.now()
            frameId = requestAnimationFrame(frame)
          },
        }

        cleanup = () => {
          observer.disconnect()
          exportApiRef.current = null
          syncCamerasRef.current = null
          modelApiRef.current = null
          canvas.removeEventListener('wheel', onWheel)
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointermove', onPointerMove)
          canvas.removeEventListener('pointerup', onPointerUp)
          canvas.removeEventListener('pointercancel', onPointerUp)
          for (const item of loaded) {
            item.renderer.dispose()
            item.atlas.dispose()
          }
          loadedRef.current = []
        }
      } catch (cause) {
        if (!disposed) {
          setError(cause.message || String(cause))
          setLoading(false)
        }
      }
    })()

    return () => {
      disposed = true
      cancelAnimationFrame(frameId)
      cameraRef.current = null
      runtimeRef.current = null
      cleanup()
    }
  }, [model.id, backgroundKey])

  // 语言切换时刷新工具栏里的模型名（主 effect 只在模型/背景变化时跑）。
  useEffect(() => {
    const item = loadedRef.current.find((loaded) => loaded.model.id === activeIdRef.current)
    if (item) setActiveName(displayName(item.model))
  }, [lang])

  // 台词按钮：随机显示一条大厅台词，4 秒后自动消失；再次点击换一条。
  function showDialogue(lines) {
    if (!lines.length) return false
    const text = lines[Math.floor(Math.random() * lines.length)]
    setDialogue(text)
    window.clearTimeout(dialogueTimerRef.current)
    dialogueTimerRef.current = window.setTimeout(() => setDialogue(''), 4000)
    return true
  }

  function playClip(language, folder, clip) {
    const url = `${BASE_URL}voice/${language}/${encodeURIComponent(folder)}/${encodeURIComponent(clip)}`
    const audio = voiceAudioRef.current || (voiceAudioRef.current = new Audio())
    audio.pause()
    audio.src = url
    audio.currentTime = 0
    audio.play().catch(() => {})
    return true
  }

  // 语音按钮：新映射按界面语言，失败时回落到旧 voice-map 的日语语音。
  function playRandomVoice() {
    const v2 = voiceOf(model, lang)
    if (v2 && v2.clips.length) {
      const clip = v2.clips[Math.floor(Math.random() * v2.clips.length)]
      return playClip(v2.lang, v2.folder, clip)
    }
    return playLegacyVoice(voiceKeyOf(model), voiceMapRef.current, voiceAudioRef)
  }

  function showRandomDialogue() {
    return showDialogue(dialoguesOf(model))
  }

  function play(name) {
    if (!name) return
    preferredAnimRef.current = name
    // 有同名动画的模型一起切换，这样多个模型能保持同一个动作。
    for (const item of loadedRef.current) {
      if (item.names.includes(name)) item.state.setAnimation(0, name, true)
    }
    setCurrent(name)
  }

  function commitHidden(next) {
    hiddenRef.current = new Set(next)
    setHidden(next)
  }

  function toggleSlot(name) {
    commitHidden(hidden.includes(name) ? hidden.filter((item) => item !== name) : [...hidden, name])
  }

  const hiddenSet = new Set(hidden)
  const keyword = slotQuery.trim().toLowerCase()
  const shownSlots = keyword ? slots.filter((slot) => slot.name.toLowerCase().includes(keyword)) : slots

  return (
    <div className="viewer-root" ref={rootRef}>
      <BackgroundLayer source={background} transform={backgroundTransform} color={bgColor} />
      <canvas ref={canvasRef} className="viewer-canvas" />
      <FramingOverlay visible={showFrame} frameOnly={frameOnly} />
      {loading && !error && (
        <div className="viewer-loading" role="status" aria-live="polite">
          <div className="viewer-loading-card">
            <span className="viewer-spinner" aria-hidden="true" />
            <div className="viewer-loading-title">{t('viewer.loading')}</div>
            <div className="viewer-loading-name" title={model.name}>{displayName(model)}</div>
            {backgroundModel && <div className="viewer-loading-sub">{t('viewer.loadingBg')}</div>}
          </div>
        </div>
      )}
      <div className="gesture-hint">
        {backgroundModel ? t('viewer.gestureLinked') : t('viewer.gestureDrag')} · {t('viewer.gestureRest')}
      </div>
      {error && <div className="viewer-error">{error}</div>}
      {dialogue && <div className="dialogue-bubble" role="status">{dialogue}</div>}
      <div className="viewer-toolbar">
        <PlaybackControls
          playing={playing}
          onToggle={() => setPlaying((value) => !value)}
          speed={speed}
          onSpeed={setSpeed}
        />
        <span className="tool-sep" />
        <span className="tool-group" title={activeName ? t('viewer.adjusting', { name: activeName, suffix: backgroundModel ? t('viewer.bgSuffix') : '' }) : t('viewer.selectModel')}>
          <span className="tool-group-label">
            {t('viewer.model')} {activeName ? <em title={activeName}>{activeName.length > 8 ? `${activeName.slice(0, 8)}…` : activeName}</em> : '—'}
          </span>
          <button className="scale-step" title={t('viewer.shrinkModel')} onClick={() => modelApiRef.current?.scaleToPercent(modelScale - 1)}>−</button>
          <input
            className="scale-range"
            type="range"
            min={SCALE_MIN * 100}
            max={SCALE_MAX * 100}
            step="1"
            value={modelScale}
            title={t('viewer.modelScale')}
            onChange={(event) => modelApiRef.current?.scaleToPercent(Number(event.target.value))}
          />
          <span className="tool-value">{modelScale}%</span>
          <button className="scale-step" title={t('viewer.growModel')} onClick={() => modelApiRef.current?.scaleToPercent(modelScale + 1)}>+</button>
          <button title={t('viewer.resetModel')} onClick={() => modelApiRef.current?.reset()}>{t('bg.reset')}</button>
        </span>
        <span className="tool-sep" />
        <button
          className={'slot-toggle' + (slotsOpen ? ' active' : '')}
          title={t('viewer.slotTip')}
          onClick={() => setSlotsOpen((value) => !value)}
        >
          {t('viewer.slot')}
        </button>
      </div>
      {skillsOpen && (() => {
        const tree = skillsOf(model)
        const activeStage = tree.find((stage) => stage.code === skillStage) || tree[tree.length - 1]
        const groups = [
          { key: 'base', label: t('viewer.skillGroupBase'), stages: tree.filter((s) => s.group === 'base') },
          { key: 'ascend', label: t('viewer.skillGroupAscend'), stages: tree.filter((s) => s.group === 'ascend') },
        ].filter((g) => g.stages.length)
        return (
          <div className="skill-panel">
            <div className="slot-panel-head">
              <strong>{t('viewer.skillTitle')}</strong>
              <button className="slot-panel-close" title={t('common.closePanel')} onClick={() => onSkillsToggle?.(false)}>×</button>
            </div>
            {groups.map((group) => (
              <div className="skill-stage-group" key={group.key}>
                <div className="skill-stage-group-label">{group.label}</div>
                <div className="skill-stages">
                  {group.stages.map((stage) => (
                    <button
                      key={stage.code}
                      className={'skill-stage' + (activeStage && stage.code === activeStage.code ? ' active' : '')}
                      onClick={() => setSkillStage(stage.code)}
                    >
                      {stage.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <div className="skill-list">
              {activeStage?.skills.map((skill, index) => (
                <div className="skill-row" key={`${skill.star}-${skill.type}-${index}`}>
                  <div className="skill-row-head">
                    {skill.star != null && <span className="skill-star">{t('viewer.skillStar', { n: skill.star })}</span>}
                    {skill.type === 'passive' && <span className="skill-passive">{t('viewer.skillPassive')}</span>}
                    <strong>{skill.name}</strong>
                  </div>
                  {skill.desc && <div className="skill-desc" title={skill.full || skill.desc}>{skill.desc}</div>}
                </div>
              ))}
            </div>
          </div>
        )
      })()}
      {slotsOpen && (
        <div className="slot-panel">
          <div className="slot-panel-head">
            <strong>{t('viewer.slotControl')}</strong>
            <span className="slot-panel-count">{t('viewer.slotCount', { n: slots.length, hidden: hidden.length })}</span>
            <button className="slot-panel-close" title={t('common.closePanel')} onClick={() => setSlotsOpen(false)}>×</button>
          </div>
          <div className="slot-panel-actions">
            <button onClick={() => commitHidden([])}>{t('viewer.showAll')}</button>
            <button onClick={() => commitHidden(slots.map((slot) => slot.name))}>{t('viewer.hideAll')}</button>
          </div>
          <input
            className="slot-panel-search"
            value={slotQuery}
            onChange={(event) => setSlotQuery(event.target.value)}
            placeholder={t('viewer.searchSlot')}
          />
          <div className="slot-panel-list">
            {shownSlots.map((slot) => (
              <div className={'slot-row' + (hiddenSet.has(slot.name) ? ' off' : '')} key={slot.name}>
                <label className="slot-row-main" title={slot.name}>
                  <input type="checkbox" checked={!hiddenSet.has(slot.name)} onChange={() => toggleSlot(slot.name)} />
                  <span className="slot-row-name">{slot.name}</span>
                </label>
                <button className="slot-row-solo" title={t('viewer.solo')} onClick={() => commitHidden(slots.filter((item) => item.name !== slot.name).map((item) => item.name))}>{t('viewer.solo')}</button>
                {slot.blend !== 0 && <span className="slot-row-blend">{BLEND_LABELS[slot.blend] || slot.blend}</span>}
              </div>
            ))}
            {slots.length === 0 && <div className="slot-panel-empty">{t('viewer.slotEmpty')}</div>}
            {slots.length > 0 && shownSlots.length === 0 && <div className="slot-panel-empty">{t('viewer.slotNoMatch')}</div>}
          </div>
        </div>
      )}
      <div className={'viewer-controls' + (animationsOpen ? '' : ' collapsed')}>
        <button
          className="anim-toggle"
          aria-expanded={animationsOpen}
          title={animationsOpen ? t('anim.collapse') : t('anim.expand')}
          onClick={() => setAnimationsOpen((value) => !value)}
        >
          {t('viewer.animation')}
          <span className="anim-caret" aria-hidden="true">{animationsOpen ? '▾' : '▸'}</span>
          {!animationsOpen && current && <span className="anim-current">{current}</span>}
        </button>
        <div className="anim-list">
          {animations.length === 0 && <span className="hint">{t('viewer.noAnim')}</span>}
          {animations.map((name) => (
            <button key={name} className={name === current ? 'active' : ''} onClick={() => play(name)}>{name}</button>
          ))}
        </div>
      </div>
    </div>
  )
})

export default SpineViewer
