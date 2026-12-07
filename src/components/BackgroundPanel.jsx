import React from 'react'
import { t, useLang } from '../i18n/index.js'

function Slider({ label, value, min, max, step = 1, unit = '%', onChange, disabled = false }) {
  return (
    <label className={'background-row' + (disabled ? ' disabled' : '')}>
      <span className="background-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="background-value">{Math.round(value)}{unit}</span>
    </label>
  )
}

export default function BackgroundPanel({
  sources,
  source,
  transform,
  bgColor,
  onBgColorChange,
  onSourceChange,
  onUpload,
  onTransform,
  onWidthChange,
  onPreset,
  onReset,
  onClose,
}) {
  useLang()
  const known = sources.some((item) => item.id === source?.id)

  function selectSource(event) {
    const id = event.target.value
    if (!id) return onSourceChange(null)
    return onSourceChange(sources.find((item) => item.id === id) || source)
  }

  return (
    <div className="background-panel">
      <div className="background-head">
        <strong>{t('bg.title')}</strong>
        <span>{t('bg.independent')}</span>
        <button className="slot-panel-close" title={t('common.closePanel')} onClick={onClose}>×</button>
      </div>

      <div className="background-source">
        <select value={source?.id || ''} onChange={selectSource}>
          <option value="">{t('bg.none')}</option>
          {!known && source && <option value={source.id}>{source.name}{t('bg.local')}</option>}
          {sources.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
        <label className="export-chip background-upload" title={t('bg.uploadTip')}>
          {t('bg.upload')}
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) onUpload(file)
              event.target.value = ''
            }}
          />
        </label>
      </div>
      {!source && <div className="background-hint">{t('bg.hint')}</div>}

      <label className="background-row background-color-row" title={t('bg.colorTip')}>
        <span className="background-label">{t('bg.color')}</span>
        <input
          className="background-color"
          type="color"
          value={bgColor}
          onChange={(event) => onBgColorChange(event.target.value)}
        />
        <span className="background-value">{bgColor}</span>
      </label>

      <div className="background-presets">
        <button className="export-chip" disabled={!source} onClick={() => onPreset('contain')}>{t('bg.contain')}</button>
        <button className="export-chip" disabled={!source} onClick={() => onPreset('cover')}>{t('bg.cover')}</button>
        <button className="export-chip" disabled={!source} onClick={onReset}>{t('bg.reset')}</button>
      </div>

      <Slider
        label={t('bg.width')}
        value={transform.width}
        min={10}
        max={400}
        disabled={!source}
        onChange={onWidthChange}
      />
      <Slider
        label={t('bg.height')}
        value={transform.height}
        min={10}
        max={400}
        disabled={!source || transform.locked}
        onChange={(value) => onTransform({ ...transform, height: value })}
      />
      <Slider
        label={t('bg.horizontal')}
        value={transform.x}
        min={-150}
        max={150}
        disabled={!source}
        onChange={(value) => onTransform({ ...transform, x: value })}
      />
      <Slider
        label={t('bg.vertical')}
        value={transform.y}
        min={-150}
        max={150}
        disabled={!source}
        onChange={(value) => onTransform({ ...transform, y: value })}
      />
      <Slider
        label={t('bg.opacity')}
        value={transform.opacity}
        min={0}
        max={100}
        disabled={!source}
        onChange={(value) => onTransform({ ...transform, opacity: value })}
      />
      <label className={'background-lock' + (source ? '' : ' disabled')}>
        <input
          type="checkbox"
          disabled={!source}
          checked={transform.locked}
          onChange={(event) => onTransform({ ...transform, locked: event.target.checked })}
        />
        {t('bg.lockRatio')}
      </label>
    </div>
  )
}
