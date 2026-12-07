# Idle Angels Live Viewer

> [English](./README.md) · [中文](./README.zh-CN.md)

**[Live Demo → https://idleangels-live-viewer.pages.dev/](https://idleangels-live-viewer.pages.dev/)**

A lightweight browser-based viewer for Idle Angels Spine assets. No backend needed — pick a character and start playing.

## What it does

- Browse characters and backgrounds in the sidebar; search by name, pinyin, or ID
- Play Spine animations with adjustable model scale, defaulting to `Idle`
- Show a random lobby line or play a random voice clip from the bottom bar
- View character skills, adjust the framing box, and set a custom background color
- Pair a character with its background so they move and scale together
- Export WebM / MP4 videos, or download the current model's Spine assets as a zip
- Switch between Chinese, English, and Japanese

## Tech stack

React 18 + Vite 5, Spine WebGL runtime (3.8 / 4.1 / 4.2 selected by asset version), JSZip, mp4-muxer / WebCodecs. Plain CSS, no UI framework.

## Run locally

```bash
npm install
npm run dev
```
