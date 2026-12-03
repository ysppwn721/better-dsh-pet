/**
 * ============================================================================
 * platform.js —— 平台专有能力的统一出口
 * ============================================================================
 *
 * 桌宠有四类能力建立在 Windows PowerShell + System.Speech 之上：
 *   1. 全屏检测（user32!GetForegroundWindow 拿前台窗口矩形）
 *   2. 固定指令识别（右键「语音控制」）
 *   3. 语音听写（SAPI DictationGrammar）
 *   4. 语音朗读 / 唤醒词常驻监听
 *
 * 把它们集中在这里的原因：
 *   - 非 win32 平台直接给出明确错误，而不是去 spawn 一个不存在的 powershell.exe
 *     （原实现会静默失败，用户只看到“没反应”）；
 *   - 以后换识别后端（例如接 DSH 的 speechToText）只需要改这一个文件。
 * ============================================================================
 */
const { execFile, spawn } = require('node:child_process')

const isWindows = process.platform === 'win32'
const WINDOWS_ONLY = '该功能仅 Windows 支持（依赖 PowerShell / System.Speech）'

/**
 * 运行一段 PowerShell 脚本。
 * @param {string} script - 脚本正文
 * @param {object} options - execFile 选项（timeout / windowsHide / encoding ...）
 * @param {(error: Error|null, stdout: string) => void} callback
 */
function runPowerShell(script, options, callback) {
  if (!isWindows) {
    callback(new Error(WINDOWS_ONLY), '')
    return undefined
  }
  return execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options, callback)
}

/**
 * 启动常驻 PowerShell 子进程（唤醒词监听用）。
 * @returns {import('node:child_process').ChildProcess|null} 非 Windows 返回 null
 */
function spawnPowerShell(script, options = {}) {
  if (!isWindows) return null
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options)
}

/** DSH 桌面版可执行文件的候选路径（不含任何本机硬编码路径）。 */
function desktopPathCandidates() {
  const path = require('node:path')
  return [
    process.env.DSH_PET_DESKTOP_PATH,
    process.env.DSH_DESKTOP_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'DeepSeek Harness', 'DSH Desktop', 'DSH Desktop.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DSH Desktop', 'DSH Desktop.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'DeepSeek Harness', 'DSH Desktop', 'DSH Desktop.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'DSH Desktop', 'DSH Desktop.exe'),
  ].filter(Boolean)
}

module.exports = {
  desktopPathCandidates,
  isWindows,
  runPowerShell,
  spawnPowerShell,
  WINDOWS_ONLY,
}
