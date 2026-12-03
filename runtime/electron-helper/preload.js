const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('petBridge', {
  onStatus(callback) {
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('pet:status', listener)
    return () => ipcRenderer.removeListener('pet:status', listener)
  },
  close(reason) {
    ipcRenderer.send('pet:closed', reason || 'user')
  },
  hide() {
    ipcRenderer.send('pet:hide')
  },
  openWebUi(url) {
    ipcRenderer.send('pet:open-webui', url)
  },
  openSession(sessionId) {
    return ipcRenderer.invoke('pet:open-session', sessionId)
  },
  onResetPosition(callback) {
    ipcRenderer.on('pet:reset-position', callback)
    return () => ipcRenderer.removeListener('pet:reset-position', callback)
  },
  openDesktop() {
    ipcRenderer.send('pet:open-desktop')
  },
  moveBy(dx, dy) {
    ipcRenderer.send('pet:move-by', { dx, dy })
  },
  endDrag() {
    ipcRenderer.send('pet:drag-end')
  },
  setIgnoreMouse(ignore) {
    ipcRenderer.send('pet:set-ignore-mouse', { ignore })
  },
  /** 宿主回传的"穿透状态真实值"，用来校正渲染进程侧的去重缓存。 */
  onIgnoreMouseState(callback) {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('pet:ignore-mouse-state', listener)
    return () => ipcRenderer.removeListener('pet:ignore-mouse-state', listener)
  },
  setForceClickThrough(enabled) {
    ipcRenderer.send('pet:set-force-click-through', enabled)
  },
  onForceClickThrough(callback) {
    const listener = (_event, enabled) => callback(enabled)
    ipcRenderer.on('pet:force-click-through', listener)
    return () => ipcRenderer.removeListener('pet:force-click-through', listener)
  },
  beep() {
    ipcRenderer.send('pet:beep')
  },
  saveConfig(patch) {
    // invoke 才能拿到写入结果：失败时渲染进程会弹气泡提示（以前是 send，失败被静默吞掉）。
    return ipcRenderer
      .invoke('pet:save-config', patch)
      .catch((error) => ({ ok: false, error: String((error && error.message) || error) }))
  },
  /** 看一眼屏幕：宿主截屏 → 让 DSH 会话里的模型看图 → 回一两句话。 */
  lookScreen() {
    return ipcRenderer
      .invoke('pet:look-screen')
      .catch((error) => ({ ok: false, reply: String((error && error.message) || error) }))
  },
  requestRoast() {
    ipcRenderer.send('pet:request-roast')
  },
  refreshBalance() {
    ipcRenderer.send('pet:refresh-balance')
  },
  startVoice() {
    ipcRenderer.send('pet:voice-start')
  },
  toggleWakeWord() {
    ipcRenderer.send('pet:wake-word-toggle')
  },
  setWakeWord(word) {
    ipcRenderer.send('pet:set-wake-word', word)
  },
  onVoiceResult(callback) {
    const listener = (_event, result) => callback(result)
    ipcRenderer.on('pet:voice-result', listener)
    return () => ipcRenderer.removeListener('pet:voice-result', listener)
  },
  onWakeState(callback) {
    const listener = (_event, enabled) => callback(enabled)
    ipcRenderer.on('pet:wake-state', listener)
    return () => ipcRenderer.removeListener('pet:wake-state', listener)
  },
  /** 显示器布局变化（副屏插拔 / 分辨率变化）时，宿主会推送新的屏幕坐标表。 */
  onScreens(callback) {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('pet:screens', listener)
    return () => ipcRenderer.removeListener('pet:screens', listener)
  },
  sendChat(message, chatSessionId) {
    return ipcRenderer.invoke('pet:chat', message, chatSessionId)
  },
  classifyIntent(text) {
    return ipcRenderer.invoke('pet:intent', text)
  },
  executeTask(task) {
    return ipcRenderer.invoke('pet:task', task)
  },
  getWeather(city) {
    return ipcRenderer.invoke('pet:weather', city)
  },
  startDictation() {
    ipcRenderer.send('pet:dictation-start')
  },
  onDictationResult(callback) {
    const listener = (_event, result) => callback(result)
    ipcRenderer.on('pet:dictation-result', listener)
    return () => ipcRenderer.removeListener('pet:dictation-result', listener)
  },
  transcribe(wavBuffer) {
    return ipcRenderer.invoke('pet:transcribe', wavBuffer)
  },
  checkUpdate() {
    ipcRenderer.send('pet:check-update')
  },
  onUpdateResult(callback) {
    const listener = (_event, result) => callback(result)
    ipcRenderer.on('pet:update-result', listener)
    return () => ipcRenderer.removeListener('pet:update-result', listener)
  },
})
