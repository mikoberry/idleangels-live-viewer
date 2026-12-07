# Idle Angels Live Viewer

> [English](./README.md) · [中文](./README.zh-CN.md)

**[在线体验 → https://idleangels-live-viewer.pages.dev/](https://idleangels-live-viewer.pages.dev/)**

一个在浏览器里预览 Idle Angels Spine 角色资源的轻量工具，无需后端，选个角色就能看。

## 主要功能

- 侧栏浏览角色与背景，支持按名称、拼音、ID 搜索
- 播放 Spine 动画，可缩放模型，默认播放 `Idle`
- 底部栏一键随机显示台词、随机播放语音
- 查看角色技能，调整取景框，自定义背景颜色
- 人物与背景配对，拖动和缩放联动
- 导出 WebM / MP4 视频，或把当前模型资源打包成 zip 下载
- 中 / 英 / 日三语切换

## 技术栈

React 18 + Vite 5，Spine WebGL runtime（按资源版本自动选 3.8 / 4.1 / 4.2），JSZip，mp4-muxer / WebCodecs。原生 CSS，无 UI 框架。

## 本地运行

```bash
npm install
npm run dev
```
