#!/usr/bin/env node
/**
 * ============================================================================
 * test-screen-geometry.mjs —— 多显示器位置/拖拽几何的回归测试（开发用，不进 npm 包）
 * ============================================================================
 *
 * 背景：桌宠窗口原本只覆盖主屏 workArea，宠物在窗口内移动，因此「主屏在下、
 * 副屏在上」时拖不到副屏。现在画布 = 所有显示器并集，渲染进程按宿主下发的
 * screens（每块屏幕的 workArea 换算成画布坐标）做夹取：
 *   - 随机走动 / 改尺寸 / 贴边指令 → 夹在当前所在屏幕内；
 *   - 拖拽 → 允许跨屏，但落进多屏拼接的空洞时吸附回最近的屏幕。
 *
 * 本脚本不依赖真实多屏：起一个真实 Electron 窗口，用 CDP 把 screens 换成
 * 模拟布局，直接断言几何函数。
 *
 * 运行：node scripts/test-screen-geometry.mjs
 * ============================================================================
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const HERE = dirname(fileURLToPath(import.meta.url))
const HELPER = resolve(HERE, '..', 'runtime', 'electron-helper', 'main.js')
const ELECTRON = process.env.DSH_PET_ELECTRON_PATH
  || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'electron', 'electron.exe')
const PORT = Number(process.env.DSH_PET_GEOMETRY_PORT || 9224)

if (!existsSync(ELECTRON)) {
  console.error(`[geometry] Electron not found: ${ELECTRON}`)
  process.exit(1)
}

const userDataDir = await mkdtemp(join(tmpdir(), 'dsh-pet-geometry-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(ELECTRON, [HELPER, `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDataDir}`], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let log = ''
child.stdout.on('data', (chunk) => { log += chunk })
child.stderr.on('data', (chunk) => { log += chunk })

const shutdown = async () => {
  try { child.kill() } catch { /* ignore */ }
  await delay(300)
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
}

let target
for (let i = 0; i < 60; i += 1) {
  await delay(500)
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    target = list.find((item) => item.type === 'page' && String(item.url).includes('index.html'))
    if (target) break
  } catch { /* 还没起来 */ }
}
if (!target) {
  console.error('[geometry] renderer target 未出现')
  console.error(log.slice(-1500))
  await shutdown()
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
let seq = 0
const pending = new Map()
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  const done = pending.get(msg.id)
  if (done) { pending.delete(msg.id); done(msg) }
}
const evaluate = (expression) => new Promise((done) => {
  const id = ++seq
  pending.set(id, done)
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
})

const EXPRESSION = String.raw`(() => {
  const out = {}
  size = 460
  const petW = size
  const petH = size * 9 / 16
  const center = (p) => ({ x: p.x + petW / 2, y: p.y + petH / 2 })
  const insideAny = (p) => {
    const c = center(p)
    return screens.some((s) => c.x >= s.x && c.x <= s.x + s.width && c.y >= s.y && c.y <= s.y + s.height)
  }

  // ---- 模拟「主屏在下、副屏在上」，两屏同宽 ----
  screens = [
    { x: 0, y: 0, width: 1920, height: 1080, primary: false },
    { x: 0, y: 1080, width: 1920, height: 1040, primary: true },
  ]
  const primary = screens[1]
  petPos = { x: primary.x + primary.width - petW - 24, y: primary.y + primary.height - petH - 24 }
  out.startScreenIsPrimary = activeScreen().primary === true
  out.primaryBounds = boundsFor(primary)

  // 向上拖 1200px：应该越过主屏上边界进入副屏
  const up = clampAcrossScreens(petPos.x, petPos.y - 1200)
  out.dragUp = up
  out.dragUpOnSecondary = screens[0] === screens.find((s) => {
    const c = { x: up.x + petW / 2, y: up.y + petH / 2 }
    return c.x >= s.x && c.x <= s.x + s.width && c.y >= s.y && c.y <= s.y + s.height
  })

  // 拖出画布很远：必须夹回并集内，且仍然落在某块屏幕上
  const far = clampAcrossScreens(-9999, -9999)
  out.farDrag = far
  out.farDragVisible = insideAny(far)

  // ---- 死区吸附：副屏比主屏窄，右侧上方的三角空洞 ----
  screens = [
    { x: 0, y: 0, width: 1280, height: 1080, primary: false },
    { x: 0, y: 1080, width: 1920, height: 1040, primary: true },
  ]
  const dead = clampAcrossScreens(1800, 500)
  out.deadZoneDrag = dead
  out.deadZoneSnappedIntoRealScreen = insideAny(dead)

  // ---- 单屏回退（没有多屏时行为与旧版一致）----
  screens = [{ x: 0, y: 0, width: 1920, height: 1080, primary: true }]
  const single = clampAcrossScreens(-999, 9999)
  out.singleScreen = single
  out.singleScreenBounds = boundsFor(screens[0])
  out.singleScreenMatchesOldBehaviour = single.x === -143.75 && Math.abs(single.y - 821.25) < 0.01

  // ---- 横排双屏：左副右主，中心跨越边界 ----
  screens = [
    { x: -1920, y: 0, width: 1920, height: 1080, primary: false },
    { x: 0, y: 0, width: 1920, height: 1080, primary: true },
  ]
  petPos = { x: -500, y: 400 }
  out.horizontalCrossOnLeft = screenContaining(petPos.x + petW / 2, petPos.y + petH / 2)?.primary === false
  const cross = clampAcrossScreens(-500, 400)
  out.horizontalCrossStays = Math.abs(cross.x + 500) < 0.01 && Math.abs(cross.y - 400) < 0.01
  screens[0].id = 'left'
  screens[1].id = 'main'
  petPos = { x: -500, y: 400 }
  savePosition()
  out.restored = restorePosition()
  screens = screens.filter(item => item.primary)
  const primaryPos = restorePosition()
  out.unpluggedOnPrimary = primaryPos.x >= screens[0].x && primaryPos.y >= screens[0].y
  return JSON.stringify(out)
})()`

const response = await evaluate(EXPRESSION)
const raw = response?.result?.result?.value
if (typeof raw !== 'string') {
  console.error('[geometry] 求值失败:', JSON.stringify(response).slice(0, 400))
  await shutdown()
  process.exit(1)
}
const out = JSON.parse(raw)

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
  if (ok) pass += 1
  else fail += 1
}

console.log('=== 竖向双屏（主屏在下、副屏在上）===')
check('初始位置在主屏', out.startScreenIsPrimary === true)
check('主屏边界按 workArea 换算', Math.abs(out.primaryBounds.minY - 1080) < 0.01
  && Math.abs(out.primaryBounds.maxX - (1920 - 316.25)) < 0.01)
check('向上拖拽可跨到副屏', out.dragUpOnSecondary === true, JSON.stringify(out.dragUp))
check('拖出画布外被夹回且仍可见', out.farDragVisible === true, JSON.stringify(out.farDrag))

console.log('=== 死区吸附（副屏窄于主屏）===')
check('落进拼接空洞时吸附回真实屏幕', out.deadZoneSnappedIntoRealScreen === true, JSON.stringify(out.deadZoneDrag))

console.log('=== 单屏回退 ===')
check('单屏下与旧行为一致', out.singleScreenMatchesOldBehaviour === true, JSON.stringify(out.singleScreen))
check('单屏边界 = 窗口边界', Math.abs(out.singleScreenBounds.minY) < 0.01
  && Math.abs(out.singleScreenBounds.maxY - 821.25) < 0.01)

console.log('=== 横排双屏（左副右主）===')
check('宠物中心判定在左副屏', out.horizontalCrossOnLeft === true)
check('跨屏拖拽位置保持不变', out.horizontalCrossStays === true)

check('记住副屏的拖放位置', out.restored.x === -500 && out.restored.y === 400)
check('拔掉副屏后回到主屏', out.unpluggedOnPrimary)
await shutdown()
if (fail) {
  console.error(`\n[geometry] ${fail} 项失败`)
  process.exit(1)
}
console.log('\n[geometry] 全部通过')
process.exit(0)
