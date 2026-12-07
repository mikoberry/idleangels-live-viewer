import React, { useMemo, useRef, useState } from 'react'
import { t, useLang } from '../i18n/index.js'
import { backgroundRect, DEFAULT_BACKGROUND_TRANSFORM } from '../lib/background.js'
import { EXPORT_SIZES } from '../lib/framing.js'
import { buildExportName } from '../lib/exportName.js'
import { downloadBlob, ExportCancelled, renderVideo, supportsWebCodecs } from '../lib/videoExport.js'

const FPS_OPTIONS = [24, 30, 60]
const MAX_SECONDS = 30

export default function ExportPanel({ api, model, backgroundSource, backgroundTransform, backgroundColor, onClose }) {
  useLang()
  const [duration, setDuration] = useState(() => {
    const value = api?.getDuration?.() || 0
    return value > 0 ? Number(value.toFixed(2)) : 5
  })
  const animationDuration = useMemo(() => {
    try { return api?.getDuration?.() || 0 } catch { return 0 }
  }, [api])
  const animationName = useMemo(() => {
    try { return api?.getName?.() || '' } catch { return '' }
  }, [api])

  const [fps, setFps] = useState(60)
  const [sizeIndex, setSizeIndex] = useState(0)
  const [background, setBackground] = useState(backgroundColor || '#0f1218')
  const [crossfadeOn, setCrossfadeOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const cancelRef = useRef(false)
  // 面板打开时冻结时间戳：预览的文件名和真正落盘的名字一致
  const [stamp] = useState(() => new Date())

  const { width, height } = EXPORT_SIZES[sizeIndex]
  const frames = Math.max(1, Math.round(duration * fps))
  const crossfadeFrames = crossfadeOn ? Math.min(Math.round(0.3 * fps), Math.floor(frames / 3)) : 0
  const ext = supportsWebCodecs() ? 'mp4' : 'webm'
  const filename = useMemo(
    () => buildExportName({ model, animation: animationName, seconds: duration, fps, width, height, ext, date: stamp }),
    [model, animationName, duration, fps, width, height, ext, stamp],
  )

  async function start() {
    if (!api) return
    setError('')
    setResult(null)
    setBusy(true)
    setProgress(0)
    cancelRef.current = false
    try {
      let backgroundImage = null
      if (backgroundSource) {
        const image = new Image()
        await new Promise((resolve, reject) => {
          image.onload = resolve
          image.onerror = () => reject(new Error(t('error.bgLoadExport')))
          image.src = backgroundSource.url
        })
        backgroundImage = {
          image,
          ...backgroundRect(backgroundTransform || DEFAULT_BACKGROUND_TRANSFORM, width, height),
          opacity: (backgroundTransform?.opacity ?? 100) / 100,
        }
      }
      const output = await renderVideo({
        controller: api,
        width,
        height,
        fps,
        frames,
        crossfadeFrames,
        background,
        backgroundImage,
        onProgress: setProgress,
        shouldCancel: () => cancelRef.current,
      })
      const actualExt = output.mode === 'webcodecs' ? 'mp4' : 'webm'
      const outName = actualExt === ext
        ? filename
        : buildExportName({ model, animation: animationName, seconds: duration, fps, width, height, ext: actualExt, date: stamp })
      downloadBlob(output.blob, outName)
      setResult({ filename: outName, size: output.blob.size, frames: output.frames, mode: output.mode })
    } catch (cause) {
      setError(cause instanceof ExportCancelled ? t('export.cancelled') : (cause.message || String(cause)))
    } finally {
      setBusy(false)
      setProgress(0)
    }
  }

  return (
    <div
      className="export-backdrop"
      onPointerDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}
    >
      <div className="export-panel">
        <div className="export-head">
          <strong>{t('export.video')}</strong>
          <span>{width}×{height} · {t('export.framed')}</span>
          <button className="export-close" onClick={onClose} disabled={busy}>{t('common.close')}</button>
        </div>

        <div className="export-rows">
          <label className="export-row">
            <span>{t('export.duration')}</span>
            <div className="export-field">
              {animationDuration > 0 && (
                <button
                  className={'export-chip' + (duration === Number(animationDuration.toFixed(2)) ? ' active' : '')}
                  disabled={busy}
                  onClick={() => setDuration(Number(animationDuration.toFixed(2)))}
                >
                  {t('export.followAnim', { n: animationDuration.toFixed(2) })}
                </button>
              )}
              <input
                className="export-number"
                type="number"
                min="0.2"
                max={MAX_SECONDS}
                step="0.1"
                value={duration}
                disabled={busy}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  setDuration(Number.isFinite(next) ? Math.min(MAX_SECONDS, Math.max(0.2, next)) : 5)
                }}
              />
              <span className="export-note">
                {animationName ? t('export.currentAnim', { name: animationName }) : t('export.noAnim')}，{t('export.frames', { n: frames })}
              </span>
            </div>
          </label>

          <div className="export-row">
            <span>{t('export.resolution')}</span>
            <div className="export-field">
              {EXPORT_SIZES.map((option, index) => (
                <button
                  key={option.label}
                  className={'export-chip' + (sizeIndex === index ? ' active' : '')}
                  disabled={busy}
                  onClick={() => setSizeIndex(index)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="export-row">
            <span>{t('export.fps')}</span>
            <div className="export-field">
              {FPS_OPTIONS.map((value) => (
                <button
                  key={value}
                  className={'export-chip' + (fps === value ? ' active' : '')}
                  disabled={busy}
                  onClick={() => setFps(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

          <label className="export-row">
            <span>{t('export.background')}</span>
            <div className="export-field">
              <input
                className="export-color"
                type="color"
                value={background}
                disabled={busy}
                onChange={(event) => setBackground(event.target.value)}
              />
              <span className="export-note">
                {t('export.opaque')}
                {backgroundSource ? ` · ${t('export.bgImage', { name: backgroundSource.name })}` : ` · ${t('export.noBgImage')}`}
              </span>
            </div>
          </label>

          <label className="export-row">
            <span>{t('export.loop')}</span>
            <div className="export-field">
              <input
                type="checkbox"
                checked={crossfadeOn}
                disabled={busy}
                onChange={(event) => setCrossfadeOn(event.target.checked)}
              />
              <span className="export-note">{t('export.crossfade', { n: crossfadeFrames, format: supportsWebCodecs() ? 'MP4' : 'WebM' })}</span>
            </div>
          </label>
        </div>

        <div className="export-file">
          <span>{t('export.filename')}</span>
          <code title={filename}>{filename}</code>
        </div>

        {busy && (
          <div className="export-progress">
            <div className="export-progress-bar"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
            <span>{Math.round(progress * 100)}%</span>
          </div>
        )}
        {error && <div className="export-error">{error}</div>}
        {result && !error && (
          <div className="export-result">
            {t('export.done', {
              name: result.filename,
              size: (result.size / 1048576).toFixed(1),
              frames: result.frames,
              realtime: result.mode === 'mediarecorder' ? t('export.realtime') : '',
            })}
          </div>
        )}

        <div className="export-actions">
          {busy
            ? <button className="export-primary" onClick={() => { cancelRef.current = true }}>{t('common.cancel')}</button>
            : <button className="export-primary" onClick={start} disabled={!api}>{t('export.start')}</button>}
        </div>
      </div>
    </div>
  )
}
