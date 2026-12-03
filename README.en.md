# better-dsh-pet 🐾

<p align="center">
  <a href="https://www.npmjs.com/package/better-dsh-pet"><img alt="npm version" src="https://img.shields.io/npm/v/better-dsh-pet?label=npm&color=blue"></a>
  <a href="https://www.npmjs.com/package/better-dsh-pet"><img alt="npm monthly downloads" src="https://img.shields.io/npm/dm/better-dsh-pet?label=monthly&color=brightgreen"></a>
  <a href="https://www.npmjs.com/package/better-dsh-pet"><img alt="total downloads" src="https://img.shields.io/npm/dt/better-dsh-pet?label=total&color=success"></a>
  <a href="https://github.com/ysppwn721/better-dsh-pet"><img alt="stars" src="https://img.shields.io/github/stars/ysppwn721/better-dsh-pet?style=social"></a>
  <a href="https://github.com/ysppwn721/better-dsh-pet/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/ysppwn721/better-dsh-pet?color=orange"></a>
  <a href="https://awesome-dsh-plugin.com"><img alt="awesome dsh plugin" src="https://awesome-dsh-plugin.com/badge.svg"></a>
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20DeepSeek%20Harness-8A2BE2">
  <img alt="assets" src="https://img.shields.io/badge/assets-115%20animations-ff69b4">
</p>

A Windows desktop companion for DeepSeek Harness. Its transparent Electron window shows what the current DSH session is doing, from thinking and calling tools to waiting for your input. Version 0.4.0 was tested with DSH 0.2.3-alpha.3.

> 📌 **Derivative work notice**: This project is a modified/derived version based on [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet). Thanks to the original author for the pet animations and design.

---

## 🚀 Quick Start (Install the Plugin)

```sh
dsh plugin --profile web add better-dsh-pet
```

Restart `dsh web` after installation. On Windows, the plugin downloads Electron on first launch if it cannot find an existing installation.

## ✨ Features

- Six work animations show thinking, tool use, result processing, waiting, success and errors.
- Drag the pet between monitors, feed it, or start a Pomodoro timer from its menu.
- Choose from 115 transparent animations, set a playback order, and adjust motion and scale.
- Optional voice transcription uses DSH's speech service. Chat, task execution and generated commentary can use model tokens.

## ⚙️ Configuration

Open **Settings → 大肥鱼桌宠** in DSH or right-click the pet and choose **设置…**. Set **闲聊会话 ID** to the ID of an existing DSH session to send typed and dictated chat there. Replies appear in the pet and use that session’s model and history. Clear the field to return to standalone chat. Changes apply while the pet is running. The Chinese guide covers voice setup, animation controls and troubleshooting. [Full guide](README.md)

## 🗑️ Uninstall

```sh
dsh plugin --profile web remove better-dsh-pet
```

## 🎬 Animation Previews

> The animations have transparent backgrounds; in these GIF previews the transparent areas show the page background color, while the actual playback (webm) is transparent.

<p>
  <img src="assets/preview/daiji-huxi-xiuxian.gif" width="160" alt="Idle breathing & chill" title="Idle breathing & chill">
  <img src="assets/preview/dongzhangxiwang.gif" width="160" alt="Looking around" title="Looking around">
  <img src="assets/preview/yuandi-piaofu-tabu.gif" width="160" alt="Floating in place" title="Floating in place">
  <img src="assets/preview/yuandi-xiaoqi-chenmian.gif" width="160" alt="Napping" title="Napping">
  <img src="assets/preview/dianji-huiying-kaixin-yuedong.gif" width="160" alt="Click response - happy bounce" title="Click response - happy bounce">
  <img src="assets/preview/beishubiao-tuozhuai-xuankong-fankui.gif" width="160" alt="Dragged by the mouse" title="Dragged by the mouse">
</p>

The npm package includes all 115 WebM animations. Browse the 110 GIF previews in the repository. [GIF gallery](assets/preview/)

## 🔎 Discover More DSH Plugins

- Community plugin catalog: [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com)
- DSH official repository: [deepseek-ai/DeepSeek-Harness](https://github.com/deepseek-ai/deepseek-harness)

## 📄 License

- Code: MIT
- Animations by PC2005-cloud. The character is based on Mingyue by 上善无形, with the whale-maid design by ZipZipPipe, under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). [Upstream attribution](https://github.com/PC2005-cloud/dsh-pet#许可)
