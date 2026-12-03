import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(here, '..')
const defaultHelperMain = resolve(packageRoot, 'runtime', 'electron-helper', 'main.js')

// Only probe local paths here. A missing Windows runtime is prepared by a
// supervised child, so installation never blocks the host event loop.
function resolveElectronPath(candidates = []) {
  const seen = new Set()
  const list = []
  const push = (value) => {
    if (!value || seen.has(value)) return
    seen.add(value)
    list.push(value)
  }
  for (const value of candidates) push(value)
  if (process.env.DSH_PET_ELECTRON_PATH) push(process.env.DSH_PET_ELECTRON_PATH)
  try {
    const resolved = require('electron')
    if (typeof resolved === 'string' && resolved) push(resolved)
  } catch {
    /* electron 未安装时跳过 */
  }
  // 常见 Electron 安装位置（便于其他电脑直接跑通；不再依赖本机开发目录）。
  const localCandidates = [
    process.env.DSH_HOME && join(process.env.DSH_HOME, 'electron', 'electron.exe'),
    join(process.env.USERPROFILE || '', '.dsh', 'electron', 'electron.exe'),
    join(process.env.APPDATA || '', 'npm', 'node_modules', 'electron', 'dist', 'electron.exe'),
    join(process.env.USERPROFILE || '', 'AppData', 'Roaming', 'npm', 'node_modules', 'electron', 'dist', 'electron.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'Electron', 'electron.exe'),
    'C:/Program Files/Electron/electron.exe',
    'C:/Program Files (x86)/Electron/electron.exe',
  ]
  for (const candidate of localCandidates) push(candidate)
  if (process.env.ELECTRON_PATH) push(process.env.ELECTRON_PATH)
  return list.find((value) => existsSync(value))
}

function defaultLaunch(options = {}) {
  const electronPath = resolveElectronPath([options.electronPath])
  if (!electronPath && process.platform === 'win32') {
    return { command: process.execPath, args: [join(packageRoot, 'scripts', 'ensure-electron.mjs')], installer: true }
  }
  if (!electronPath) {
    throw new Error('better-dsh-pet: cannot resolve Electron executable. Set DSH_PET_ELECTRON_PATH or install electron.')
  }
  const helperPath = options.helperPath || defaultHelperMain
  return { command: electronPath, args: [helperPath] }
}

/**
 * 桌面 Helper 进程管理器。
 *
 * 新架构下 Helper 不再通过 stdin 协议通信，而是轮询宿主暴露的
 * /plugins/better-dsh-pet/status HTTP 端点；因此这里只负责拉起/守护 Electron 进程。
 *
 * 重启策略：起始间隔 restartDelayMs（默认 750ms），每次失败翻倍，封顶 maxRestartDelayMs
 * （默认 15s）；Helper 稳定存活 stableRunMs（默认 30s）后把退避重置回起始值。
 * 这样“Electron 起不来”时不会被每 750ms 重拉一次刷屏，“偶发崩溃”又能快速恢复。
 */
export class HelperProcess {
  constructor(options = {}, logger = console) {
    this.options = options
    this.logger = logger
    this.child = undefined
    this.stopping = false
    this.restartSuppressed = false
    this.restartTimer = undefined
    this.restartAttempts = 0
    this.stableTimer = undefined
  }

  start() {
    if (this.child || this.stopping || this.restartSuppressed) return this.child
    const helperPath = this.options.helperPath || defaultHelperMain
    let launch
    try {
      launch = this.options.command
        ? { command: this.options.command, args: this.options.args || [helperPath] }
        : defaultLaunch(this.options)
    } catch (error) {
      this.#scheduleRestart(error.message)
      return
    }
    const command = launch.command
    const args = launch.installer ? launch.args : this.options.args || launch.args

    const childEnv = { ...process.env, ...this.options.env }
    // DSH 0.2.0 桌面端把宿主跑在 ELECTRON_RUN_AS_NODE=1 下（用自带 Electron 二进制充当
    // Node），该变量会随 process.env 继承给桌宠 Helper，使它退化为纯 Node 进程：
    // require('electron') 直接 MODULE_NOT_FOUND → 窗口起不来，Helper 秒退后被看门狗
    // 每 750ms 重拉（表现为大肥鱼一直不出现）。独立 Electron 窗口必须摘掉这个开关。
    if (launch.installer && process.versions.electron) childEnv.ELECTRON_RUN_AS_NODE = '1'
    else delete childEnv.ELECTRON_RUN_AS_NODE
    delete childEnv.ELECTRON_NO_ATTACH_CONSOLE
    const child = spawn(command, args, {
      cwd: this.options.cwd || packageRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    // spawn 失败（ENOENT / EACCES 等）只发 'error' 不发 'exit'，两条路径都要收敛到同一次收尾，
    // 否则 this.child 会一直挂着，看门狗再也拉不起新进程。
    let settled = false
    const finalize = (reason) => {
      if (settled) return
      settled = true
      if (this.stableTimer) {
        clearTimeout(this.stableTimer)
        this.stableTimer = undefined
      }
      if (this.child !== child) return
      this.child = undefined
      if (this.stopping || this.restartSuppressed) return
      const installFailed = launch.installer && child.exitCode !== 0
      this.#scheduleRestart(reason, installFailed ? 5 * 60 * 1000 : undefined)
    }
    child.once('error', (error) => {
      this.logger.error?.(`better-dsh-pet helper failed to start: ${error.message}`)
      finalize('failed to start')
    })
    child.once('exit', (code, signal) => {
      finalize(`exited (code=${String(code)}, signal=${String(signal)})`)
    })
    child.stdout.on('data', (chunk) => {
      const line = String(chunk).trim()
      if (line) this.logger.debug?.(`better-dsh-pet helper: ${line}`)
    })
    child.stderr.on('data', (chunk) => {
      const line = String(chunk).trim()
      if (line) this.logger.warn?.(`better-dsh-pet helper: ${line}`)
    })
    // 稳定存活一段时间后复位退避，避免一次启动失败永久拖慢后续重启。
    if (launch.installer) return child
    const stableRunMs = this.options.stableRunMs ?? 30000
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined
      if (this.child === child) this.restartAttempts = 0
    }, stableRunMs)
    this.stableTimer.unref?.()
    return child
  }

  /**
   * 停止 Helper，并等待它真正退出。
   *
   * 旧实现只 `kill()` 不等待：快速重载/重启时旧 Electron 可能还在退出过程中，
   * 新实例又拉起一个，用户会短暂看到两个宠物窗口。返回 Promise 让调用方
   * （Cordis 的 dispose、restart 流程）能串行等完再启动下一个。
   *
   * @param {string} reason
   * @param {number} timeoutMs 等待上限，超时强杀并放行
   * @returns {Promise<void>}
   */
  stop(reason = 'plugin-disposed', timeoutMs = 3000) {
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = undefined
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.stableTimer = undefined
    const child = this.child
    if (!child) return Promise.resolve()
    if (child.exitCode !== null || child.signalCode) {
      this.child = undefined
      return Promise.resolve()
    }
    const settled = new Promise((resolve) => {
      let timer
      const done = () => {
        if (timer) clearTimeout(timer)
        resolve()
      }
      child.once('exit', done)
      child.once('close', done)
      child.once('error', done)
      timer = setTimeout(() => {
        // Windows 上没有优雅信号，kill() 本身就是 TerminateProcess；这里只是兜底放行。
        try { child.kill('SIGKILL') } catch { /* 进程可能已经退出 */ }
        resolve()
      }, Math.max(0, timeoutMs))
      timer.unref?.()
    })
    try {
      child.kill()
    } catch {
      /* 进程可能已经退出 */
    }
    return settled
  }

  /** 用户主动关闭：只禁止退出后自动重启，不主动杀进程，让 Helper 自己优雅退出。 */
  suppressRestart() {
    this.restartSuppressed = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = undefined
  }

  #scheduleRestart(reason = 'exited', delayOverride) {
    if (this.restartTimer || this.stopping || this.restartSuppressed) return
    const base = this.options.restartDelayMs ?? 750
    const max = this.options.maxRestartDelayMs ?? 15000
    const delay = delayOverride ?? Math.min(base * 2 ** this.restartAttempts, max)
    this.restartAttempts += 1
    this.logger.warn?.(`better-dsh-pet helper ${reason}; restarting in ${delay}ms (attempt ${this.restartAttempts})`)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      this.start()
    }, delay)
    this.restartTimer.unref?.()
  }
}

export {
  defaultHelperMain,
  defaultLaunch,
  packageRoot,
  resolveElectronPath,
}
