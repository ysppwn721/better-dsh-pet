#!/usr/bin/env node
/**
 * ============================================================================
 * smoke-settings.mjs —— 设置链路冒烟测试（开发用，不进 npm 包）
 * ============================================================================
 *
 * 【为什么需要】
 *   桌宠有两套设置 UI（右键「设置…」面板版 / 右键「设置」快捷版）和三条写入路径
 *   （面板保存、快捷保存、宿主 PATCH）。这类“两处都要改”的代码很容易漏字段——
 *   历史上 weatherCity 就是这样漏掉的。这个脚本用一个真实 Electron 窗口 + CDP
 *   把两套表单渲染出来，逐项比对字段集与读取结果，并顺带验证宿主 PATCH 的校验。
 *
 * 【做什么】
 *   1. 渲染面板版 + 快捷版设置表单，比对两边暴露的配置 key 集合是否一致；
 *   2. 检查数字夹取（超上限）、宠物宽度取整、文本 trim、空唤醒词回落；
 *   3. 检查分段按钮（快捷版枚举）写入 dataset.value 后读取是否一致；
 *   4. 直接打宿主 /config 的 PATCH：非法类型 / 非法枚举 / null / 未知 key 必须 400，
 *      合法值必须 200 且不会污染其它设置。
 *
 * 【怎么跑】
 *   node scripts/smoke-settings.mjs
 *   需要 DSH 正在运行（默认 http://127.0.0.1:19387），且 Electron 已就绪
 *   （~/.dsh/electron/electron.exe，或设置 DSH_PET_ELECTRON_PATH）。
 *   DSH 0.2.3 可通过 DSH_PET_SMOKE_COOKIE 提供测试 profile 的登录 Cookie。
 *   运行期间会短暂弹出一个额外的透明桌宠窗口，脚本结束后自动关闭。
 * ============================================================================
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync as readFile } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const HERE = dirname(fileURLToPath(import.meta.url))
const HELPER = resolve(HERE, '..', 'runtime', 'electron-helper', 'main.js')
const ELECTRON = process.env.DSH_PET_ELECTRON_PATH
  || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'electron', 'electron.exe')
const ORIGIN = process.env.DSH_PET_WEBUI_URL || 'http://127.0.0.1:19387'
const STATUS_URL = `${ORIGIN.replace(/\/$/, '')}/plugins/better-dsh-pet/status`
const CONFIG_URL = `${ORIGIN.replace(/\/$/, '')}/plugins/better-dsh-pet/config`
const PORT = Number(process.env.DSH_PET_SMOKE_PORT || 9223)

const requestConfig = (options = {}) => {
  const headers = new Headers(options.headers)
  if (process.env.DSH_PET_SMOKE_COOKIE) headers.set('cookie', process.env.DSH_PET_SMOKE_COOKIE)
  if (process.env.DSH_PET_HELPER_TOKEN) headers.set('x-dsh-pet-token', process.env.DSH_PET_HELPER_TOKEN)
  return fetch(CONFIG_URL, { ...options, headers, cache: 'no-store', redirect: 'error' })
}

const failures = []
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

if (!existsSync(ELECTRON)) {
  console.error(`[smoke] Electron not found: ${ELECTRON}（可用 DSH_PET_ELECTRON_PATH 指定）`)
  process.exit(1)
}
if (!existsSync(HELPER)) {
  console.error(`[smoke] helper not found: ${HELPER}`)
  process.exit(1)
}

const initialConfig = await requestConfig()
if (!initialConfig.ok) throw new Error(`读取测试配置失败 (HTTP ${initialConfig.status})，请检查 DSH_PET_WEBUI_URL 和测试 profile 的登录凭据。`)
const before = await initialConfig.json()
const userDataDir = await mkdtemp(join(tmpdir(), 'dsh-pet-smoke-'))
const env = { ...process.env, DSH_PET_STATUS_URL: STATUS_URL, DSH_PET_EMOTION_PACE: 'slow' }
delete env.ELECTRON_RUN_AS_NODE
delete env.DSH_PET_SMOKE_COOKIE
const child = spawn(ELECTRON, [HELPER, `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDataDir}`], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let helperLog = ''
child.stdout.on('data', (chunk) => { helperLog += chunk })
child.stderr.on('data', (chunk) => { helperLog += chunk })

const shutdown = async () => {
  try { child.kill() } catch { /* ignore */ }
  await delay(300)
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
}

const fail = async (message) => {
  console.error(`[smoke] ${message}`)
  console.error(helperLog.slice(-2000))
  await shutdown()
  process.exit(1)
}

// ---- 等渲染进程就绪 ----
let target
for (let i = 0; i < 60; i += 1) {
  await delay(500)
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    target = list.find((item) => item.type === 'page' && String(item.url).includes('index.html'))
    if (target) break
  } catch { /* 还没起来 */ }
}
if (!target) await fail('renderer target 未出现')

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no }).catch(() => fail('CDP 连接失败'))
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

const EXPRESSION = `(() => {
  const out = {}
  const ids = (root) => Array.from(root.querySelectorAll('[id]')).map((el) => el.id)

  out.catalog = ORDERED_ACTIONS
  const originalCity = CONFIG.weatherCity
  CONFIG.weatherCity = '北京 "A" & <B>'
  renderSettingsPanelContent()
  CONFIG.weatherCity = originalCity
  const panel = document.getElementById('settings-panel')
  out.quotedCity = panel.querySelector('#set-weatherCity').value
  out.selectedActions = parseList('是啊，吃什么，吃饭团, 开心小跑')
  out.panelIds = ids(panel)
  out.panelKeys = Object.keys(readSettingsValues(panel, 'panel'))

  // 夹取 / 取整 / trim / 空值回落
  panel.querySelector('#set-petSize').value = '523'
  panel.querySelector('#set-moveChance').value = '55'
  panel.querySelector('#set-voiceSilenceMs').value = '9999'
  panel.querySelector('#set-weatherCity').value = '  北京  '
  panel.querySelector('#set-wakeWord').value = ''
  panel.querySelector('#set-bubbleStates').value = 'SUCCESS, ERROR'
  const edited = readSettingsValues(panel, 'panel')
  out.panelEdited = {
    petSize: edited.petSize, moveChance: edited.moveChance, voiceSilenceMs: edited.voiceSilenceMs,
    weatherCity: edited.weatherCity, wakeWord: edited.wakeWord, bubbleStates: edited.bubbleStates,
  }

  menuPage = 'settings'
  renderSettingsPage()
  const menu = document.getElementById('menu')
  out.menuIds = ids(menu)
  out.menuKeys = Object.keys(readSettingsValues(menu, 'menu'))

  // 分段按钮：点第 3 个（快速）后应能从 dataset 读回
  const seg = menu.querySelector('#ms-emotionPace')
  seg.querySelectorAll('input[type=radio]')[2].click()
  out.menuEmotionPace = readSettingsValues(menu, 'menu').emotionPace
  out.menuEmotionPaceDataset = seg.dataset.value
  return JSON.stringify(out)
})()`

const response = await evaluate(EXPRESSION)
const raw = response?.result?.result?.value
if (typeof raw !== 'string') await fail(`renderer 求值失败: ${JSON.stringify(response).slice(0, 400)}`)
const out = JSON.parse(raw)

console.log('=== 表单字段一致性 ===')
console.log(`panel ids=${out.panelIds.length} keys=${out.panelKeys.length} / menu ids=${out.menuIds.length} keys=${out.menuKeys.length}`)
check('两套 UI 配置键集合一致', out.panelKeys.length > 0
  && out.panelKeys.length === out.menuKeys.length
  && out.panelKeys.every((key) => out.menuKeys.includes(key)),
  `仅panel=${JSON.stringify(out.panelKeys.filter((k) => !out.menuKeys.includes(k)))} 仅menu=${JSON.stringify(out.menuKeys.filter((k) => !out.panelKeys.includes(k)))}`)
check('两套 UI DOM id 数量一致', out.panelIds.length === out.menuIds.length)

const thumbs = readdirSync(resolve(HERE, '..', 'assets', 'thumb'))
  .filter((name) => name.endsWith('.webm')).map((name) => name.slice(0, -5)).sort()
check('播放列表覆盖随包的每个动画', JSON.stringify(out.catalog.sort()) === JSON.stringify(thumbs))
check('含引号与尖括号的城市名完整显示', out.quotedCity === '北京 "A" & <B>')
check('中文逗号分隔并保留动作名中的标点', JSON.stringify(out.selectedActions) === JSON.stringify(['是啊，吃什么', '吃饭团', '开心小跑']))
console.log('=== 取值规则 ===')
check('数字超上限被夹取', out.panelEdited.voiceSilenceMs === 5000, String(out.panelEdited.voiceSilenceMs))
check('宠物宽度按 10 取整', out.panelEdited.petSize === 520, String(out.panelEdited.petSize))
check('文本两端空白被去掉', out.panelEdited.weatherCity === '北京', JSON.stringify(out.panelEdited.weatherCity))
check('空唤醒词回落到默认值', out.panelEdited.wakeWord === '大肥鱼', JSON.stringify(out.panelEdited.wakeWord))
check('列表字段解析成数组', Array.isArray(out.panelEdited.bubbleStates) && out.panelEdited.bubbleStates.length === 2,
  JSON.stringify(out.panelEdited.bubbleStates))
check('分段按钮读取与 dataset 一致', out.menuEmotionPace === 'fast' && out.menuEmotionPaceDataset === 'fast',
  `${out.menuEmotionPace}/${out.menuEmotionPaceDataset}`)

console.log('=== 宿主 PATCH 校验 ===')
const patch = async (body) => {
  const result = await requestConfig({
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: result.status, body: await result.json().catch(() => null) }
}
const cases = [
  ['数字字段收到字符串 → 400', { moveChance: 'x' }, 400],
  ['数字字段收到 null → 400', { moveChance: null }, 400],
  ['枚举字段收到非法值 → 400', { emotionPace: 'nope' }, 400],
  ['枚举字段收到数字 → 400', { activityLevel: 5 }, 400],
  ['未知字段 → 400', { unknownSetting: 1 }, 400],
  ['数字越界（schema 范围）→ 400', { petSize: 99999 }, 400],
  ['数字低于下限 → 400', { voiceSilenceMs: 10 }, 400],
  ['合法值 → 200', { moveChance: before.moveChance, emotionPace: before.emotionPace }, 200],
]
for (const [label, body, expect] of cases) {
  const result = await patch(body)
  check(label, result.status === expect, `got ${result.status}${result.body?.error ? ` ${result.body.error}` : ''}`)
}

console.log('=== 持久化（issue #5）===')
// 落盘路径与 lib/index.js 的 SETTINGS_STORE_FILE() 保持一致。
const storeFile = join(process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh'),
  'storages', 'better-dsh-pet.json')
const testSize = before.petSize === 500 ? 480 : 500
const write = await patch({ petSize: testSize })
check('写入新值 → 200', write.status === 200 && write.body?.petSize === testSize,
  `got ${write.status} petSize=${write.body?.petSize}`)
let stored = null
try { stored = JSON.parse(await readFile(storeFile, 'utf8')) } catch { /* 文件不存在 */ }
check('已原子落盘到 storages/better-dsh-pet.json', stored?.values?.petSize === testSize,
  stored ? `values.petSize=${stored.values?.petSize}` : `no file: ${storeFile}`)
const reread = await (await requestConfig()).json()
check('GET /config 返回新值', reread.petSize === testSize, `petSize=${reread.petSize}`)
const restore = await patch({ petSize: before.petSize })
check('恢复原值 → 200', restore.status === 200 && restore.body?.petSize === before.petSize,
  `got ${restore.status} petSize=${restore.body?.petSize}`)

const after = await (await requestConfig()).json()
check('配置未被污染', after.moveChance === before.moveChance
  && after.emotionPace === before.emotionPace
  && after.weatherCity === before.weatherCity
  && after.petSize === before.petSize)

await shutdown()
if (failures.length) {
  console.error(`\n[smoke] ${failures.length} 项失败：${failures.join(' / ')}`)
  process.exit(1)
}
console.log('\n[smoke] 全部通过')
process.exit(0)
