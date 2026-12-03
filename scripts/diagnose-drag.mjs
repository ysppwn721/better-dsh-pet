#!/usr/bin/env node
/**
 * ============================================================================
 * diagnose-drag.mjs —— 「桌面无法拖动」诊断脚本（开发用，不进 npm 包）
 * ============================================================================
 *
 * 【为什么需要】
 *   拖拽这条链路有三段：① 宿主窗口的鼠标穿透状态（setIgnoreMouseEvents + forward）
 *   ② 渲染进程收到 pointerdown/pointermove ③ renderer 里的 clampAcrossScreens 把
 *   新坐标夹回屏幕。三段任一坏掉，用户看到的现象都是「拖不动」。这个脚本用真实
 *   Electron 窗口 + CDP 的 Input.dispatchMouseEvent 直接给渲染进程灌鼠标事件，
 *   把 ②③ 单独验掉；如果 ②③ 正常，问题就只可能在 ①（穿透/转发），不用瞎猜。
 *
 * 【做什么】
 *   1. 起一个临时的 helper 实例（独立 user-data-dir，不打扰正在跑的桌宠）；
 *   2. 读 screens / petPos / hitEl 的 client rect / 窗口尺寸；
 *   3. 收集渲染进程的未捕获异常（若脚本在绑定监听前就抛错，这里能看到）；
 *   4. 模拟 hover → pointerdown → 多次 pointermove → pointerup，翻看 petPos 每一步；
 *   5. 汇报节点：事件是否到达、dragState 是否置位、petPos 是否被夹住。
 *
 * 【怎么跑】
 *   node scripts/diagnose-drag.mjs
 *   可选环境变量：DSH_PET_ELECTRON_PATH、DSH_PET_DIAG_PORT（默认 9337）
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
const PORT = Number(process.env.DSH_PET_DIAG_PORT || 9337)

if (!existsSync(ELECTRON) || !existsSync(HELPER)) {
  console.error(`[diag] 缺文件: ELECTRON=${ELECTRON} HELPER=${HELPER}`)
  process.exit(1)
}

const userDataDir = await mkdtemp(join(tmpdir(), 'dsh-pet-diag-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(ELECTRON, [HELPER, `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDataDir}`], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let helperLog = ''
child.stdout.on('data', (c) => { helperLog += c })
child.stderr.on('data', (c) => { helperLog += c })

const shutdown = async () => {
  try { child.kill() } catch { /* ignore */ }
  await delay(400)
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
  console.error('[diag] renderer target 没出现')
  console.error(helperLog.slice(-3000))
  await shutdown()
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no }).catch(async () => {
  console.error('[diag] CDP 连接失败')
  await shutdown()
  process.exit(1)
})
let seq = 0
const pending = new Map()
const exceptions = []
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  if (msg.method === 'Runtime.exceptionThrown') {
    exceptions.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text)
    return
  }
  const done = pending.get(msg.id)
  if (done) { pending.delete(msg.id); done(msg) }
}
const send = (method, params = {}) => new Promise((done) => {
  const id = ++seq
  pending.set(id, done)
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (res.error) return { error: res.error }
  const r = res.result?.result
  if (res.result?.exceptionDetails) return { error: res.result.exceptionDetails.text || 'exception' }
  return { value: r?.value }
}
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', {
  type, x, y, button: 'left', clickCount: 1, ...extra,
})

await send('Runtime.enable')
await delay(1200)

const state = await evaluate(`(() => {
  const r = hitEl.getBoundingClientRect()
  return {
    innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio,
    screens, petPos: { x: petPos.x, y: petPos.y }, size,
    hitRect: { l: r.left, t: r.top, w: r.width, h: r.height },
    ignoreSent: lastIgnoreMouseSent,
    forceClickThrough: !!forceClickThrough,
    hasBridge: !!window.petBridge,
    bridgeKeys: window.petBridge ? Object.keys(window.petBridge) : [],
    dragStateActive: dragState.active,
  }
})()`)
console.log('[diag] 初始状态:', JSON.stringify(state.value ?? state.error, null, 2))
if (exceptions.length) console.log('[diag] 渲染进程异常:', exceptions)

const s = state.value
if (!s) {
  await shutdown()
  process.exit(1)
}

const cx = Math.round(s.hitRect.l + s.hitRect.w / 2)
const cy = Math.round(s.hitRect.t + s.hitRect.h / 2)
console.log(`[diag] 拟拖拽起点 = (${cx}, ${cy})`)

// hover 到宠物身上，看命中判定是否把 ignore 关掉
await mouse('mouseMoved', cx, cy, { buttons: 0 })
await delay(250)
const afterHover = await evaluate('({ ignoreSent: lastIgnoreMouseSent, lastMouse, insideCheck: (() => { const r = hitEl.getBoundingClientRect(); return lastMouse.x >= r.left && lastMouse.x <= r.right && lastMouse.y >= r.top && lastMouse.y <= r.bottom })() })')
console.log('[diag] hover 之后:', JSON.stringify(afterHover.value ?? afterHover.error))

// pointerdown
await mouse('mousePressed', cx, cy, { buttons: 1 })
await delay(120)
const afterDown = await evaluate('({ active: dragState.active, dragging: dragState.dragging, sx: dragState.sx, sy: dragState.sy, ignoreSent: lastIgnoreMouseSent })')
console.log('[diag] pointerdown 之后:', JSON.stringify(afterDown.value ?? afterDown.error))

// 分步拖动（每次 -60,-30），记录 petPos
const trace = []
for (let i = 1; i <= 5; i += 1) {
  const x = cx - 60 * i
  const y = cy - 30 * i
  await mouse('mouseMoved', x, y, { buttons: 1 })
  await delay(90)
  const p = await evaluate('({ x: petPos.x, y: petPos.y, dragging, active: dragState.active, movementHint: { mx: lastMouse.x, my: lastMouse.y } })')
  trace.push({ step: i, at: [x, y], pet: p.value ?? p.error })
}
console.log('[diag] 拖动轨迹:')
for (const t of trace) console.log('   ', JSON.stringify(t))

await mouse('mouseReleased', cx - 300, cy - 150, { buttons: 0 })
await delay(150)
const afterUp = await evaluate('({ active: dragState.active, dragging, ignoreSent: lastIgnoreMouseSent, petPos: { x: petPos.x, y: petPos.y } })')
console.log('[diag] pointerup 之后:', JSON.stringify(afterUp.value ?? afterUp.error))

const moved = trace.some((t) => t.pet && typeof t.pet.x === 'number'
  && (Math.abs(t.pet.x - s.petPos.x) > 1 || Math.abs(t.pet.y - s.petPos.y) > 1))

console.log('')
console.log(`[diag] 结论: 事件到达=${afterDown.value?.active === true}  拖动置位=${trace.some((t) => t.pet?.dragging)}  petPos 变化=${moved}`)
console.log(moved ? '[diag] 渲染进程侧拖拽链路正常 → 问题在宿主窗口的鼠标穿透/转发' : '[diag] 渲染进程侧拖拽链路有问题 → 见上面轨迹')
if (helperLog.trim()) console.log('[diag] helper 日志尾部:\n' + helperLog.slice(-1500))

await shutdown()
process.exit(0)
