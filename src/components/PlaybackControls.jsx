import React from 'react'
import { t, useLang } from '../i18n/index.js'

const SPEED_MIN = 0.1
const SPEED_MAX = 3

export default function PlaybackControls({ playing, onToggle, speed, onSpeed }) {
  useLang()
  return (
    <>
      <button className={playing ? 'active play-toggle' : 'play-toggle'} onClick={onToggle}>
        {playing ? t('playback.pause') : t('playback.play')}
      </button>
      <input
        className="speed-range"
        type="range"
        min={SPEED_MIN}
        max={SPEED_MAX}
        step="0.05"
        value={speed}
        title={t('playback.speed')}
        onChange={(event) => onSpeed(Number(event.target.value))}
      />
      <button className="speed-value" title={t('playback.resetSpeed')} onClick={() => onSpeed(1)}>
        {String(Number(speed.toFixed(2)))}×
      </button>
    </>
  )
}
