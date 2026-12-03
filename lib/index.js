/**
 * ============================================================================
 * better-dsh-pet 宿主半侧（host half）—— 桌面宠物插件的 DSH 服务端入口
 * ============================================================================
 *
 * 联动模型（桌面独立气泡版）：
 *   - 插件由 DSH 启动/停止，不要求用户单独打开桌宠；
 *   - 监听 DSH 的 session/event，把真实 Agent 状态压缩成状态对象；
 *   - 通过 /plugins/better-dsh-pet/status HTTP 端点暴露给 Electron 桌面 Helper；
 *   - Electron Helper 轮询该端点，驱动透明置顶气泡窗口播放对应动画；
 *   - 在 DSH 设置页暴露配置项（大小、气泡、活跃度等）。
 *
 * 本文件同时保留 /pet/thumb 静态资源路由，方便需要直接访问动画的旧版页面。
 * ============================================================================
 */
import Schema from '@deepseek-ai/schemastery'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { stat } from 'node:fs/promises'
import { join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { createSessionChat } from './session-chat.js'
import { CompanionReducer } from './pet-reducer.js'
import { HelperProcess } from './pet-helper-process.js'
import { createSettingsStore } from './settings-store.js'
import {
  CompanionMessageKind,
  CompanionState,
} from './pet-protocol.js'
const PACKAGE_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

export const name = 'better-dsh-pet'
export const inject = ['sessions', 'agents', 'webServer']
export const CONFIG_ENDPOINT = '/plugins/better-dsh-pet/config'
export const STATUS_ENDPOINT = '/plugins/better-dsh-pet/status'
export const CLOSE_ENDPOINT = '/plugins/better-dsh-pet/close'
export const CHAT_ENDPOINT = '/plugins/better-dsh-pet/chat'
export const LOOK_ENDPOINT = '/plugins/better-dsh-pet/look'
export const TRANSCRIBE_ENDPOINT = '/plugins/better-dsh-pet/transcribe'
export const FESTIVAL_PLAY_ENDPOINT = '/plugins/better-dsh-pet/festival'
export const INTENT_ENDPOINT = '/plugins/better-dsh-pet/intent'
export const TASK_ENDPOINT = '/plugins/better-dsh-pet/task'
export const ROUTE_PREFIX = '/pet'

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('启用桌面小宠物'),
  scale: Schema.number().min(0.7).max(1.4).step(0.05).default(1).role('slider').description('角色大小'),
  bubbleScale: Schema.number().min(0.8).max(1.2).step(0.05).default(1).role('slider').description('气泡大小'),
  activityLevel: Schema.union([
    Schema.const('quiet').description('安静'),
    Schema.const('normal').description('标准'),
    Schema.const('lively').description('活泼'),
  ]).default('normal').description('空闲微动作频率'),
  reducedMotion: Schema.boolean().default(false).description('减少走动、循环帧和程序化晃动'),
  emotionPace: Schema.union([
    Schema.const('slow').description('缓慢'),
    Schema.const('normal').description('标准'),
    Schema.const('fast').description('快速'),
  ]).default('slow').description('情绪自动衰减速度（空闲/等待时心情与精力的自然变化；互动奖励不受影响）'),
  bubbleMode: Schema.union([
    Schema.const('always').description('常驻显示'),
    Schema.const('hidden').description('完全隐藏'),
    Schema.const('custom').description('自定义显示状态'),
  ]).default('always').description('气泡显示模式'),
  bubbleStates: Schema.array(Schema.string()).default(['SUCCESS', 'ERROR', 'WAITING']).description('自定义模式下显示气泡的状态'),
  includeSubagents: Schema.boolean().default(false).description('允许子 Agent 抢占宠物状态'),
  workMinutes: Schema.number().min(1).max(120).step(1).default(25).description('番茄钟工作时长（分钟）'),
  breakMinutes: Schema.number().min(1).max(60).step(1).default(5).description('番茄钟休息时长（分钟）'),
  chatSessionId: Schema.string().default('').description('闲聊使用的已有 DSH 会话 ID（留空使用独立闲聊）'),
  walkEnabled: Schema.boolean().default(true).description('待机时是否允许走动'),
  enabledActions: Schema.array(Schema.string()).default([]).description('自定义待机动作（留空=全部动作）'),
  actionOrder: Schema.array(Schema.string()).default([]).description('自定义待机动作播放顺序（留空=随机）'),
  petSize: Schema.number().min(100).max(1000).step(10).default(460).description('宠物宽度（px）'),
  moveChance: Schema.number().min(0).max(100).step(1).default(20).description('移动频繁度（百分比）'),
  actionDelayMs: Schema.number().min(0).max(5000).step(100).default(0).description('动作切换间隔（毫秒）'),
  playbackRate: Schema.number().min(1).max(2).step(0.1).default(1).role('slider').description('动画播放速度（1.0x～2.0x）'),
  voiceEnabled: Schema.boolean().default(true).description('是否启用语音功能（麦克风；唤醒词与固定指令识别仅 Windows）'),
  voiceWakeAutoStart: Schema.boolean().default(false).description('启动桌宠时自动开启语音唤醒（麦克风）'),
  voiceSilenceMs: Schema.number().min(300).max(5000).step(100).default(1200).description('语音断句静音时长（毫秒）'),
  voiceAutoSend: Schema.boolean().default(true).description('语音识别后自动发送'),
  voiceAutoRecord: Schema.boolean().default(true).description('闲聊时说“大肥鱼”自动开始录音'),
  holidayEnabled: Schema.boolean().default(false).description('启用节日祝福识别（阳历与农历）'),
  wakeWord: Schema.string().default('大肥鱼').description('语音唤醒词（例如：大肥鱼）'),
  taskCwd: Schema.string().default('').description('复杂任务工作目录（留空=用户主目录）'),
  weatherCity: Schema.string().default('').description('查天气默认城市（留空=自动定位）'),
}).description('由 DeepSeek Harness 状态驱动的桌面大肥鱼')

const defaults = Object.freeze({
  enabled: true,
  scale: 1,
  bubbleScale: 1,
  activityLevel: 'normal',
  reducedMotion: false,
  emotionPace: 'slow',
  bubbleMode: 'always',
  bubbleStates: ['SUCCESS', 'ERROR', 'WAITING'],
  includeSubagents: false,
  workMinutes: 25,
  breakMinutes: 5,
  chatSessionId: '',
  walkEnabled: true,
  enabledActions: [],
  actionOrder: [],
  petSize: 460,
  moveChance: 20,
  actionDelayMs: 0,
  playbackRate: 1,
  voiceEnabled: true,
  voiceWakeAutoStart: false,
  voiceSilenceMs: 1200,
  voiceAutoSend: true,
  voiceAutoRecord: true,
  holidayEnabled: false,
  wakeWord: '大肥鱼',
  taskCwd: '',
  weatherCity: '',
})

function publicConfig(config = {}) {
  return {
    enabled: config.enabled ?? defaults.enabled,
    scale: config.scale ?? defaults.scale,
    bubbleScale: config.bubbleScale ?? defaults.bubbleScale,
    activityLevel: config.activityLevel ?? defaults.activityLevel,
    reducedMotion: config.reducedMotion ?? defaults.reducedMotion,
    emotionPace: config.emotionPace ?? defaults.emotionPace,
    bubbleMode: config.bubbleMode ?? defaults.bubbleMode,
    bubbleStates: Array.isArray(config.bubbleStates) ? config.bubbleStates : defaults.bubbleStates,
    includeSubagents: config.includeSubagents ?? defaults.includeSubagents,
    workMinutes: config.workMinutes ?? defaults.workMinutes,
    breakMinutes: config.breakMinutes ?? defaults.breakMinutes,
    chatSessionId: (config.chatSessionId ?? '').trim(),
    walkEnabled: config.walkEnabled ?? defaults.walkEnabled,
    enabledActions: Array.isArray(config.enabledActions) ? config.enabledActions : defaults.enabledActions,
    actionOrder: Array.isArray(config.actionOrder) ? config.actionOrder : defaults.actionOrder,
    petSize: config.petSize ?? defaults.petSize,
    moveChance: config.moveChance ?? defaults.moveChance,
    actionDelayMs: config.actionDelayMs ?? defaults.actionDelayMs,
    playbackRate: config.playbackRate ?? defaults.playbackRate,
    voiceEnabled: config.voiceEnabled ?? defaults.voiceEnabled,
    voiceWakeAutoStart: config.voiceWakeAutoStart ?? defaults.voiceWakeAutoStart,
    voiceSilenceMs: config.voiceSilenceMs ?? defaults.voiceSilenceMs,
    voiceAutoSend: config.voiceAutoSend ?? defaults.voiceAutoSend,
    voiceAutoRecord: config.voiceAutoRecord ?? defaults.voiceAutoRecord,
    holidayEnabled: config.holidayEnabled ?? defaults.holidayEnabled,
    wakeWord: config.wakeWord || defaults.wakeWord,
    taskCwd: config.taskCwd || defaults.taskCwd,
    weatherCity: config.weatherCity || defaults.weatherCity,
  }
}

/**
 * 宿主 settings 服务不可用时的兜底存储（见 settings-store.js / issue #5）。
 *
 * DSH 0.2.x 的 settings 服务没有 `register()`（只有 configure/update/describe），
 * 且在 profile 里可能是 disabled；原来的只读兜底会让 /config 的 PATCH 恒 400，
 * 所有设置保存丢失。现在改为插件自管：校验后原子落盘到
 * `<DSH_HOME>/storages/better-dsh-pet.json`，重启后读回。
 */
const SETTINGS_STORE_FILE = () => join(resolveDshHome(), 'storages', 'better-dsh-pet.json')

function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

// 联合类型（Schema.union）的取值白名单：readPatch 校验时用它兜住脏值。
const SETTING_ENUMS = Object.freeze({
  activityLevel: ['quiet', 'normal', 'lively'],
  bubbleMode: ['always', 'hidden', 'custom'],
  emotionPace: ['slow', 'normal', 'fast'],
})

// 数值字段的取值范围（与 Config schema 的 min/max 保持一致）：越界直接拒绝，不静默截断。
const SETTING_RANGES = Object.freeze({
  scale: [0.7, 1.4],
  bubbleScale: [0.8, 1.2],
  petSize: [100, 1000],
  moveChance: [0, 100],
  actionDelayMs: [0, 5000],
  playbackRate: [1, 2],
  workMinutes: [1, 120],
  breakMinutes: [1, 60],
  voiceSilenceMs: [300, 5000],
})

/**
 * 按 defaults 的类型校验并强转一次 PATCH。
 *
 * readPatch 原来只校验 key 名，值是什么类型都会原样写进 settings；任意本地页面都能
 * `PATCH {"moveChance":"x"}`，然后桌宠侧拿到 NaN（走动静默失效、设置页显示 NaN）。
 * 这里以 defaults 为类型基准做最小校验：boolean / number / string[] / string(枚举)。
 */
function coercePatch(value) {
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    const fallback = defaults[key]
    if (typeof fallback === 'boolean') {
      if (typeof raw !== 'boolean') throw new Error(`setting ${key} must be a boolean`)
      out[key] = raw
    } else if (typeof fallback === 'number') {
      // JSON.stringify(NaN) 会变成 null，所以 null/'' 必须一并拒绝（否则 Number(null)=0 静默写 0）。
      if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) {
        throw new Error(`setting ${key} must be a finite number`)
      }
      const n = Number(raw)
      if (!Number.isFinite(n)) throw new Error(`setting ${key} must be a finite number`)
      const range = SETTING_RANGES[key]
      if (range && (n < range[0] || n > range[1])) {
        throw new Error(`setting ${key} must be within ${range[0]}..${range[1]}`)
      }
      out[key] = n
    } else if (Array.isArray(fallback)) {
      if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
        throw new Error(`setting ${key} must be an array of strings`)
      }
      out[key] = raw
    } else if (typeof fallback === 'string') {
      if (typeof raw !== 'string') throw new Error(`setting ${key} must be a string`)
      const allowed = SETTING_ENUMS[key]
      if (allowed && !allowed.includes(raw)) throw new Error(`setting ${key} must be one of: ${allowed.join(' / ')}`)
      out[key] = key === 'chatSessionId' ? raw.trim() : raw
    }
  }
  return out
}

async function readPatch(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 8192) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('patch must be an object')
  const allowed = new Set(Object.keys(defaults))
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('patch contains an unknown setting')
  return coercePatch(value)
}

async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 64 * 1024) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createConfigHandler(settings) {
  return async (req, res) => {
    if (!isLoopback(req.socket?.remoteAddress)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    const origin = req.headers?.origin
    if (origin) {
      let originHost
      try { originHost = new URL(origin).host } catch {}
      if (!originHost || originHost !== req.headers.host) {
        jsonResponse(res, 403, { error: 'origin mismatch' })
        return
      }
    }
    if (req.method === 'GET') {
      jsonResponse(res, 200, settings.get())
      return
    }
    if (req.method !== 'PATCH') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    try {
      await settings.update(await readPatch(req))
      jsonResponse(res, 200, settings.get())
    } catch (error) {
      jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/** 旧版 /pet 静态资源路由：服务插件包内 assets/thumb 下的 WebM。 */
function createAssetHandler(config = {}) {
  const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const thumbRoot = join(packageRoot, 'assets', 'thumb')
  const fullRoot = config.fullRoot ?? join(resolveDshHome(), 'pet-assets')
  const MIME = {
    '.webm': 'video/webm',
    '.mp4': 'video/mp4',
    '.png': 'image/png',
    '.json': 'application/json; charset=utf-8',
  }

  const resolveAsset = (root, rel) => {
    if (rel.length === 0) return undefined
    const candidate = normalize(join(root, rel))
    const rootWithSep = root.endsWith(sep) ? root : root + sep
    if (candidate !== root && !candidate.startsWith(rootWithSep)) return undefined
    return candidate
  }

  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const rest = decodeURIComponent(url.pathname.slice(ROUTE_PREFIX.length + 1))
    const [scope, ...nameParts] = rest.split('/')
    if (scope !== 'thumb' && scope !== 'full') {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('better-dsh-pet: expected /pet/{thumb|full}/<file>')
      return
    }
    const fileName = nameParts.join('/')
    const root = scope === 'thumb' ? thumbRoot : fullRoot
    const file = resolveAsset(root, fileName)
    if (file === undefined) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('better-dsh-pet: invalid path')
      return
    }
    if (!existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(scope === 'full'
        ? `better-dsh-pet: original asset not downloaded yet — run the fetch-assets script to populate ${fullRoot}`
        : 'better-dsh-pet: asset not found')
      return
    }
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
    const contentType = MIME[ext] ?? 'application/octet-stream'
    const { size } = await stat(file)
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': size,
      'cache-control': 'public, max-age=3600',
    })
    const stream = createReadStream(file)
    stream.on('error', () => { res.destroy() })
    stream.pipe(res)
  }
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console
  const base = publicConfig(config)
  // 宿主 settings 服务可用（DSH 0.1.x）时优先用它；否则用插件自管的持久化存储
  // （DSH 0.2.x 没有 register()，见 settings-store.js / issue #5）。
  const forms = typeof ctx.get === 'function' ? ctx.get('settings') : ctx.settings
  if (typeof forms?.configure === 'function' && !forms.register) {
    ctx.effect(() => forms.configure({ auto: false }), 'better-dsh-pet: custom settings page')
  }
  const settings = forms?.register?.('better-dsh-pet', Config, {
    base,
    applies: 'live',
  }) ?? createSettingsStore({
    file: SETTINGS_STORE_FILE(),
    base,
    validate: coercePatch,
    logger,
  })

  let bridge
  let reducer
  let restartTimer
  const { webServer } = ctx
  const host = webServer.host
  const origin = webServer.getOrigin?.()
    ?? `${webServer.protocol ?? 'http:'}//${host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host}:${webServer.port}`
  const helperToken = randomUUID()
  const idleStatus = {
    state: CompanionState.IDLE,
    message: '大肥鱼在这儿等新任务哦~',
    detail: '大肥鱼 · 等待下一次任务',
    project: undefined,
    task: undefined,
    progress: undefined,
  }
  let currentStatus = idleStatus
  let pulse = undefined
  let tasks = []
  let tokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  let balance = null
  let balanceTimer = null
  let transcript = []
  let chatHistory = []
  let roast = null
  const sessionChat = createSessionChat(ctx)
  const persona = '你是住在 DeepSeek Harness 桌面上的鲸鱼娘溟月，昵称大肥鱼。性格可爱、俏皮、有点懒。'
  let festivalPlayRequest = null
  let userClosed = false
  let lastEnabled = settings.get().enabled !== false
  const taskHandles = new Map()
  let taskArchiveTimer = null
  let helperWatchdogTimer = null
  let stopping
  let disposed = false

  const getFestivalPlayRequest = () => {
    if (!festivalPlayRequest) return null
    if (festivalPlayRequest.expiresAt <= Date.now()) {
      festivalPlayRequest = null
      return null
    }
    return festivalPlayRequest
  }

  const queueFestivalPlayRequest = (festivalId) => {
    festivalPlayRequest = {
      token: randomUUID(),
      festivalId,
      requestedAt: Date.now(),
      expiresAt: Date.now() + 10000,
    }
    return festivalPlayRequest
  }

  const applyMessages = (messages) => {
    for (const message of messages) {
      if (!message?.kind) continue
      if (message.kind === CompanionMessageKind.STATE) {
        pulse = undefined
        currentStatus = {
          ...currentStatus,
          state: message.state,
          message: message.message || currentStatus.message,
          detail: message.detail || currentStatus.detail,
          sessionId: message.sessionId,
          phase: message.phase,
          project: message.project,
          task: message.task,
          progress: message.progress,
        }
      } else if (message.kind === CompanionMessageKind.PULSE) {
        const ttlMs = Number(message.ttlMs || 1800)
        pulse = {
          state: message.state,
          message: message.message || '',
          detail: message.detail || '',
          sessionId: message.sessionId,
          ttlMs,
          expiresAt: Date.now() + ttlMs,
          resumeState: message.resumeState,
          resumeMessage: message.resumeMessage,
          resumeDetail: message.resumeDetail,
        }
        // 脉冲结束后应回到 resumeState。这里立即同步 currentStatus，
        // 避免脉冲过期后状态接口回退到旧的“整理结果”等中间状态。
        if (message.resumeState) {
          currentStatus = {
            ...currentStatus,
            state: message.resumeState,
            sessionId: message.resumeSessionId,
            phase: message.resumePhase,
            project: message.resumeProject,
            task: message.resumeTask,
            progress: message.resumeProgress,
            message: message.resumeMessage || currentStatus.message,
            detail: message.resumeDetail || currentStatus.detail,
          }
        }
      } else if (message.kind === CompanionMessageKind.TASK) {
        currentStatus = {
          ...currentStatus,
          task: message.task ?? currentStatus.task,
          progress: message.progress ?? currentStatus.progress,
          project: message.project ?? currentStatus.project,
          message: message.message || currentStatus.message,
          detail: message.detail || currentStatus.detail,
        }
      } else if (message.kind === CompanionMessageKind.TASKS) {
        tasks = Array.isArray(message.tasks) ? message.tasks : []
      }
    }
  }

  const resolveApiKey = async () => {
    let apiKey = process.env.DEEPSEEK_API_KEY
    if (!apiKey) {
      try {
        const credentials = ctx.get('credentials')
        if (credentials?.resolve) {
          const resolved = await credentials.resolve('DEEPSEEK_API_KEY')
          apiKey = resolved?.value
        }
      } catch {
        apiKey = undefined
      }
    }
    if (!apiKey) {
      try {
        const home = resolveDshHome()
        const text = readFileSync(join(home, '.credentials.yaml'), 'utf8')
        const match = text.match(/^\s*DEEPSEEK_API_KEY:\s*(.+?)\s*$/m)
        if (match) apiKey = match[1].trim()
      } catch {
        apiKey = undefined
      }
    }
    return apiKey
  }

  const appendTranscript = (role, content) => {
    const text = Array.isArray(content)
      ? content.map((part) => {
          if (typeof part === 'string') return part
          if (part?.type === 'text') return part.text || ''
          if (part?.text) return part.text
          return ''
        }).filter(Boolean).join(' ')
      : typeof content === 'string' ? content : ''
    if (!text.trim()) return
    transcript.push({ role, content: text.trim() })
    // 只保留最近 10 条，避免上下文无限增长。
    if (transcript.length > 10) transcript = transcript.slice(-10)
  }

  const generateRoast = async () => {
    const apiKey = await resolveApiKey()
    if (!apiKey || transcript.length === 0) return
    // 只取最近 5 条，且每条截断到 150 字，降低 Token 消耗。
    const recent = transcript.slice(-5).map((item) => {
      const content = item.content.length > 150 ? `${item.content.slice(0, 150)}…` : item.content
      return `${item.role === 'user' ? '用户' : '大肥鱼'}: ${content}`
    }).join('\n')
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: persona + '请根据用户和 AI 的对话，用一句简短、可爱、俏皮的话吐槽/点评这次对话。要求：中文，不超过30个字，语气像大肥鱼，不要解释，不要引号。' },
            { role: 'user', content: `对话内容：\n${recent}` },
          ],
          max_tokens: 80,
          temperature: 1.1,
          stream: false,
        }),
      })
      if (!response.ok) return
      const data = await response.json()
      const text = data?.choices?.[0]?.message?.content
      if (typeof text === 'string' && text.trim()) {
        roast = text.trim().replace(/^["“”]+|["“”]+$/g, '')
      }
    } catch {
      // 吐槽失败时静默，不影响主功能。
    }
  }

  const generateChatReply = async (userMessage) => {
    const apiKey = await resolveApiKey()
    if (!apiKey) return '我还没连上 DeepSeek API，暂时不能闲聊哦~'
    const text = String(userMessage || '').trim()
    if (!text) return '你说什么？我没听清~'
    chatHistory.push({ role: 'user', content: text.slice(0, 500) })
    if (chatHistory.length > 20) chatHistory = chatHistory.slice(-20)
    const messages = [
      { role: 'system', content: persona + '喜欢用短句和颜文字。请用中文简短回复，一般不超过60字。' },
      ...chatHistory,
    ]
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages,
          max_tokens: 200,
          temperature: 0.9,
          stream: false,
        }),
      })
      if (!response.ok) {
        chatHistory.pop()
        return `DeepSeek 接口出错了（${response.status}），稍后再试吧~`
      }
      const data = await response.json()
      const reply = data?.choices?.[0]?.message?.content
      if (typeof reply === 'string' && reply.trim()) {
        const clean = reply.trim().replace(/^["“”]+|["“”]+$/g, '')
        chatHistory.push({ role: 'assistant', content: clean })
        return clean
      }
      chatHistory.pop()
      return '我好像走神了，再说一遍好吗？'
    } catch {
      chatHistory.pop()
      return '网络开小差了，等会儿再聊吧~'
    }
  }

  const classifyIntent = async (text) => {
    const apiKey = await resolveApiKey()
    if (!apiKey) return { type: 'chat' }
    const input = String(text || '').trim().slice(0, 200)
    if (!input) return { type: 'chat' }
    const system = `你是命令分类器。判断用户这句话是“闲聊”还是“任务命令”。只输出 JSON，不要解释。
可用 action：pomodoro_start, pomodoro_stop, feed, hide, close, balance, roast, settings, open_web, remind, move_pet。
move_pet 的 args 用 {"position":"left|right|center|top|bottom"}。
输出示例：
{"type":"chat"}
{"type":"command","action":"pomodoro_start","args":{}}
{"type":"command","action":"open_web","args":{"url":"https://..."}}
{"type":"command","action":"move_pet","args":{"position":"left"}}
{"type":"command","action":"remind","args":{"text":"喝水","minutes":10}}
{"type":"task","task":"帮我在项目里搜索 xxx 并总结"}
{"type":"task","task":"查一下今天的天气然后提醒我"}`
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: input },
          ],
          max_tokens: 120,
          temperature: 0,
          stream: false,
        }),
      })
      if (!response.ok) return { type: 'chat' }
      const data = await response.json()
      const raw = data?.choices?.[0]?.message?.content || ''
      const match = raw.match(/\{[\s\S]*\}/)
      if (!match) return { type: 'chat' }
      const parsed = JSON.parse(match[0])
      if (parsed?.type === 'command') return { type: 'command', action: parsed.action, args: parsed.args || {} }
      if (parsed?.type === 'task') return { type: 'task', task: parsed.task || input }
      return { type: 'chat' }
    } catch {
      return { type: 'chat' }
    }
  }

  const executeTask = async (taskText) => {
    const input = String(taskText || '').trim().slice(0, 500)
    if (!input) return '任务内容为空~'
    // 优先在 DSH 内打开一个新的真实对话，把任务作为首条消息，cwd 为当前工作目录
    try {
      const agents = ctx.agents
      if (agents?.create) {
        const parent = agents.roots?.()[0] || agents.list?.()[0]
        const sessionId = randomUUID()
        const cwd = settings.get().taskCwd?.trim() || homedir()
        const handle = await agents.create({
          sessionId,
          meta: { cwd },
          agentOptions: parent?.options,
        })
        try {
          handle.agent.followup({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: `请实际执行以下任务（可以使用文件系统/命令/工具）：\n${input}` }],
            source: { kind: 'user' },
          })
        } catch (error) {
          await handle.dispose()
          throw error
        }
        taskHandles.set(sessionId, handle)
        return `已在 DSH 中打开新对话并开始执行任务，会话 ID：${sessionId}`
      }
    } catch {
      // 创建新会话失败时走下面的独立 LLM fallback
    }

    const apiKey = await resolveApiKey()
    if (!apiKey) return '未能打开 DSH 会话，也没有可用于备用服务的 API Key。'
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: '你是 better-dsh-pet 桌宠的任务执行助手。用户会给你一个任务请求。请在独立上下文中完成推理，并返回简短的结果摘要（不超过80字），不要询问额外问题，直接给出结果或明确的下一步建议。' },
            { role: 'user', content: input },
          ],
          max_tokens: 300,
          temperature: 0.7,
          stream: false,
        }),
      })
      if (!response.ok) return `任务执行接口出错了（${response.status}）`
      const data = await response.json()
      const reply = data?.choices?.[0]?.message?.content
      if (typeof reply === 'string' && reply.trim()) {
        return reply.trim().replace(/^["“”]+|["“”]+$/g, '')
      }
      return '任务执行完成，但没有返回结果~'
    } catch {
      return '任务执行时网络开小差了，稍后再试~'
    }
  }

  // —— 看一眼屏幕 ——
  // 桌宠只负责“说”，看图得靠能看图的模型：先用独立脚本截屏（不依赖 DSH 插件工具，
  // DSH 关掉也能用），再把截图丢给一条 DSH 会话，让它用 read_image 看并回一两句话。
  const LOOK_TIMEOUT_MS = 120 * 1000
  let lookSessionId
  let lookHandle
  let lookPending
  let lookBusy = false

  const messageText = (content) => {
    if (Array.isArray(content)) {
      return content.map((part) => {
        if (typeof part === 'string') return part
        if (part?.type === 'text') return part.text || ''
        return part?.text || ''
      }).filter(Boolean).join(' ')
    }
    return typeof content === 'string' ? content : ''
  }

  const captureScreen = () => new Promise((done) => {
    const script = process.env.DSH_PET_SCREEN_SCRIPT
    let command, args
    if (script) {
      if (!existsSync(script)) { done({ ok: false, error: `找不到截图脚本 ${script}` }); return }
      command = process.env.DSH_PET_PYTHON || 'python'
      args = [script, '--max-width', '1600']
    } else if (process.platform === 'win32') {
      command = 'powershell.exe'
      args = ['-NoProfile', '-NonInteractive', '-File', join(PACKAGE_ROOT, 'lib', 'capture-screen.ps1')]
    } else {
      done({ ok: false, error: '请通过 DSH_PET_SCREEN_SCRIPT 配置截图脚本' })
      return
    }
    execFile(command, args, {
      timeout: 30000,
      windowsHide: true,
      // Python 在管道下默认按控制台代码页输出，中文路径会变乱码 —— 强制 UTF-8。
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    }, (error, stdout) => {
      if (error) { done({ ok: false, error: String(error.message || error) }); return }
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean)
      const last = lines[lines.length - 1] || ''
      try {
        const data = JSON.parse(last)
        done(data?.ok ? data : { ok: false, error: data?.error || '截图失败' })
      } catch {
        done({ ok: false, error: `截图脚本输出无法解析：${last.slice(0, 120)}` })
      }
    })
  })

  const releaseLookSession = () => {
    lookPending?.finish('')
    const handle = lookHandle
    lookHandle = undefined
    lookSessionId = undefined
    return handle?.dispose?.()
  }

  const ensureLookSession = async () => {
    const agents = ctx.agents
    if (!agents?.create || disposed) return undefined
    if (lookHandle && agents.get?.(lookSessionId) && lookHandle.agent?.status !== 'running') return lookHandle
    await releaseLookSession()
    if (disposed) return undefined
    const parent = agents.roots?.()[0] || agents.list?.()[0]
    const sessionId = randomUUID()
    const cwd = settings.get().taskCwd?.trim() || homedir()
    const handle = await agents.create({ sessionId, meta: { cwd }, agentOptions: parent?.options })
    if (disposed) {
      await handle.dispose?.()
      return undefined
    }
    lookSessionId = sessionId
    lookHandle = handle
    return handle
  }

  const lookScreen = async () => {
    if (lookBusy) return { ok: true, reply: '正在看呢，稍等一下下…' }
    lookBusy = true
    try {
      const shot = await captureScreen()
      if (!shot?.ok) return { ok: false, reply: `看不了：${shot?.error || '截不到屏'}` }
      let handle
      try {
        handle = await ensureLookSession()
      } catch {
        handle = undefined
      }
      if (!handle) {
        return { ok: true, reply: `截好啦，图存在 ${shot.path}（这会儿没有能看图的会话）`, path: shot.path }
      }
      const request = [
        '看一眼屏幕。',
        `截图文件：${shot.path}`,
        shot.title ? `前台窗口：${shot.title}` : '',
        '先用 read_image 打开这张图，然后用你平时说话的方式说一两句（不超过 40 字，不要报告体、不要列点、不要罗列界面细节，说你看到的最有意思的那一点就行）。',
      ].filter(Boolean).join('\n')
      const reply = await new Promise((done) => {
        const timer = setTimeout(() => {
          lookPending = undefined
          done('')
        }, LOOK_TIMEOUT_MS)
        lookPending = {
          sessionId: lookSessionId,
          text: '',
          finish: (value) => {
            clearTimeout(timer)
            lookPending = undefined
            done(value)
          },
        }
        try {
          handle.agent.followup({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: request }],
            source: { kind: 'user' },
          })
        } catch {
          clearTimeout(timer)
          lookPending = undefined
          done('')
        }
      })
      return { ok: true, reply: reply || '看完了，一时间不知道说啥…', path: shot.path }
    } finally {
      lookBusy = false
    }
  }

  const refreshBalance = async () => {
    const apiKey = await resolveApiKey()
    if (!apiKey) {
      balance = null
      return
    }
    try {
      const response = await fetch('https://api.deepseek.com/user/balance', {
        headers: { authorization: `Bearer ${apiKey}` },
        cache: 'no-store',
      })
      if (!response.ok) {
        balance = null
        return
      }
      const data = await response.json()
      const info = Array.isArray(data?.balance_infos) ? data.balance_infos[0] : undefined
      if (info) {
        balance = {
          currency: info.currency || 'CNY',
          total: info.total_balance,
          granted: info.granted_balance,
          toppedUp: info.topped_up_balance,
          isAvailable: data.is_available !== false,
          updatedAt: Date.now(),
        }
      } else {
        balance = null
      }
    } catch {
      balance = null
    }
  }

  const getStatus = () => ({
    ...currentStatus,
    tasks,
    pulse: pulse && pulse.expiresAt > Date.now() ? pulse : undefined,
    festivalPlay: getFestivalPlayRequest(),
    tokenUsage,
    balance,
    roast,
    config: publicConfig(settings.get()),
  })

  const stopRuntime = (reason = 'settings-change') => {
    // stop() 返回「旧 Helper 真正退出」的 Promise：调用方等待它，避免快速重启时
    // 新旧两个 Electron 窗口并存。返回值同时透传给 Cordis 的 dispose。
    if (reason === 'user-closed') {
      // The helper quits after receiving the HTTP response. Keep its handle
      // so a concurrent disable or plugin unload can still await its exit.
      bridge?.suppressRestart()
    } else if (bridge) {
      const stopped = bridge.stop(reason)
      bridge = undefined
      stopping = stopped
      void stopped.then(() => { if (stopping === stopped) stopping = undefined })
    }
    if (balanceTimer) clearInterval(balanceTimer)
    balanceTimer = undefined
    reducer = undefined
    tasks = []
    pulse = undefined
    currentStatus = idleStatus
    return stopping
  }

  const scheduleRestart = () => {
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      startRuntime(settings.get())
    }, 400)
    restartTimer.unref?.()
  }

  const startRuntime = (resolved) => {
    if (resolved.enabled === false) {
      logger.info?.('better-dsh-pet is disabled')
      return
    }
    if (bridge || disposed || userClosed) return
    if (stopping) {
      void stopping.then(() => startRuntime(settings.get()))
      return
    }
    const helperConfig = config.helper ?? {}
    const resolvedStatusUrl = origin + STATUS_ENDPOINT
    bridge = new HelperProcess({
      ...helperConfig,
      env: {
        ...helperConfig.env,
        DSH_PET_SCALE: String(resolved.scale ?? defaults.scale),
        DSH_PET_BUBBLE_SCALE: String(resolved.bubbleScale ?? defaults.bubbleScale),
        DSH_PET_ACTIVITY_LEVEL: String(resolved.activityLevel ?? defaults.activityLevel),
        DSH_PET_REDUCED_MOTION: resolved.reducedMotion === true ? '1' : '0',
        DSH_PET_EMOTION_PACE: String(resolved.emotionPace ?? defaults.emotionPace),
        DSH_PET_BUBBLE_MODE: String(resolved.bubbleMode ?? defaults.bubbleMode),
        DSH_PET_BUBBLE_STATES: (Array.isArray(resolved.bubbleStates) ? resolved.bubbleStates : defaults.bubbleStates).join(','),
        DSH_PET_WORK_MINUTES: String(resolved.workMinutes ?? defaults.workMinutes),
        DSH_PET_BREAK_MINUTES: String(resolved.breakMinutes ?? defaults.breakMinutes),
        DSH_PET_STATUS_URL: resolvedStatusUrl,
        DSH_PET_HELPER_TOKEN: helperToken,
        DSH_PET_WEBUI_URL: String(config.webuiUrl ?? process.env.DSH_PET_WEBUI_URL ?? origin),
        DSH_PET_PLAYBACK_RATE: String(resolved.playbackRate ?? defaults.playbackRate),
        DSH_PET_VOICE_ENABLED: resolved.voiceEnabled === false ? '0' : '1',
        DSH_PET_VOICE_WAKE_AUTO_START: resolved.voiceWakeAutoStart === true ? '1' : '0',
        DSH_PET_VOICE_SILENCE_MS: String(resolved.voiceSilenceMs ?? defaults.voiceSilenceMs),
        DSH_PET_VOICE_AUTO_SEND: resolved.voiceAutoSend === false ? '0' : '1',
        DSH_PET_VOICE_AUTO_RECORD: resolved.voiceAutoRecord === false ? '0' : '1',
        DSH_PET_HOLIDAY_ENABLED: resolved.holidayEnabled === true ? '1' : '0',
        DSH_PET_WAKE_WORD: resolved.wakeWord || defaults.wakeWord,
        DSH_PET_TASK_CWD: resolved.taskCwd || '',
      },
    }, logger)
    reducer = new CompanionReducer({ includeSubagents: resolved.includeSubagents === true })
    bridge.start()
    void refreshBalance()
    if (!balanceTimer) {
      balanceTimer = setInterval(() => void refreshBalance(), 5 * 60 * 1000)
      balanceTimer.unref?.()
    }
    logger.info?.(`better-dsh-pet desktop helper started (status: ${resolvedStatusUrl})`)
  }

  const ensureHelperRunning = () => {
    try {
      if (settings.get().enabled === false) return
      if (userClosed) return
      if (!bridge) startRuntime(settings.get())
    } catch {
      // 启动失败时静默，等下一个周期再试。
    }
  }

  const stopTaskSession = async (sessionId, reason = 'session archived') => {
    const handle = taskHandles.get(sessionId)
    if (!handle) return
    taskHandles.delete(sessionId)
    try {
      // 先优雅取消：停止当前回合，保留会话内容，用户取消归档后还能继续看/用。
      handle.agent?.cancel?.({ kind: 'hook', reason: `better-dsh-pet: ${reason}` })
      // 如果取消后仍然在跑（例如正在执行外部命令/子代理），3 秒后强制销毁，杜绝“看似关了还在跑”。
      const forceTimer = setTimeout(() => {
        if (handle.agent?.status === 'running') {
          void handle.dispose?.().catch?.(() => {})
        }
      }, 3000)
      forceTimer.unref?.()
    } catch {
      // 取消失败时直接销毁，避免后台继续烧 token。
      try { await handle.dispose?.() } catch { /* ignore */ }
    }
  }

  const checkTaskArchived = () => {
    if (!taskHandles.size) return
    const archived = new Set(ctx.get('workspaceRegistry')?.archivedSessionIds || [])
    for (const [sessionId, handle] of taskHandles) {
      if (archived.has(sessionId)) {
        void stopTaskSession(sessionId, 'session archived')
      } else if (!ctx.agents?.get?.(sessionId)) {
        // 会话已不在 live registry（被删除/销毁），直接清理引用。
        taskHandles.delete(sessionId)
        try { void handle.dispose?.().catch?.(() => {}) } catch { /* ignore */ }
      }
    }
  }

  const offEvent = ctx.on('session/event', (session, event) => {
    sessionChat.onEvent(session, event)
    // 看屏幕：把这条会话最后一段 assistant 文本攒下来，turn/end 时交回。
    if (lookPending && session.id === lookPending.sessionId) {
      if (event?.type === 'assistant/message') {
        const text = messageText(event.data?.message?.content)
        if (text) lookPending.text = text
      } else if (event?.type === 'turn/end') {
        lookPending.finish(lookPending.text)
      }
    }
    if (!bridge || !reducer) return
    // 捕获 token 用量：assistant/message 会携带 adapter 上报的 usage。
    if (event?.type === 'assistant/message') {
      const usage = event.data?.usage ?? event.data?.message?.usage
      if (usage) {
        const input = Number(usage.inputTokens ?? usage.promptTokens ?? usage.input ?? 0) || 0
        const output = Number(usage.outputTokens ?? usage.completionTokens ?? usage.output ?? 0) || 0
        tokenUsage.inputTokens += input
        tokenUsage.outputTokens += output
        tokenUsage.totalTokens += Number.isFinite(usage.totalTokens) ? usage.totalTokens : input + output
      }
    }
    // 记录本次对话文本，供“吐槽”功能使用。
    if (event?.type === 'user/message') {
      appendTranscript('user', event.data?.content)
    } else if (event?.type === 'assistant/message') {
      appendTranscript('assistant', event.data?.message?.content)
    }
    // 每轮对话结束后自动刷新一次余额。
    if (event?.type === 'turn/end') {
      void refreshBalance()
    }
    applyMessages(reducer.handle(session, event))
  }, { global: true })
  const offDisposed = ctx.on('session/disposed', (session) => {
    sessionChat.onDisposed(session)
    if (session.id === lookSessionId) {
      lookPending?.finish('')
      lookHandle = undefined
      lookSessionId = undefined
    }
    if (taskHandles.has(session.id)) {
      const handle = taskHandles.get(session.id)
      taskHandles.delete(session.id)
      try { void handle?.dispose?.().catch?.(() => {}) } catch { /* ignore */ }
    }
    if (!bridge || !reducer) return
    applyMessages(reducer.disposeSession(session))
  }, { global: true })

  if (!taskArchiveTimer) {
    taskArchiveTimer = setInterval(() => {
      try { checkTaskArchived() } catch { /* ignore */ }
    }, 2000)
    taskArchiveTimer.unref?.()
  }
  if (!helperWatchdogTimer) {
    helperWatchdogTimer = setInterval(() => ensureHelperRunning(), 5000)
    helperWatchdogTimer.unref?.()
  }

  const unwatch = settings.watch((next) => {
    const wasEnabled = lastEnabled
    lastEnabled = next.enabled !== false
    if (next.enabled === false) {
      if (restartTimer) {
        clearTimeout(restartTimer)
        restartTimer = undefined
      }
      userClosed = true
      stopRuntime('settings-change')
      return
    }
    // 用户从右键菜单“本次关闭”后，只有显式从“禁用”切回“启用”才复活；
    // 其他设置变化不应把已经手动关闭的桌宠又拉起来。
    if (userClosed) {
      if (!(wasEnabled === false && next.enabled === true)) return
      userClosed = false
    }
    if (!bridge) {
      scheduleRestart()
      return
    }
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = undefined
    }
    // 非启用类配置通过 status 里的 config 实时下发给 Helper；这里不重启进程。
    if (reducer) applyMessages(reducer.setIncludeSubagents(next.includeSubagents))
    logger.debug?.('better-dsh-pet settings changed; Helper will pick it up on next poll')
  })

  // The Electron helper has no browser cookie. Its per-instance credential is scoped
  // to these routes. Browser calls still pass through DSH peer authentication.
  function registerLocal(path, methods, handle) {
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path,
      auth: ({ headers }) => {
        const token = typeof headers.get === 'function' ? headers.get('x-dsh-pet-token') : headers['x-dsh-pet-token']
        return token === helperToken ? 'anonymous' : 'required'
      },
      handler(req, res, peer) {
        if (!isLoopback(req.socket?.remoteAddress) || (peer && peer.principal?.kind !== 'owner')) {
          return jsonResponse(res, 403, { error: 'local owner access only' })
        }
        if (req.headers.origin && req.headers.origin !== `${webServer.protocol ?? 'http:'}//${req.headers.host}`) {
          return jsonResponse(res, 403, { error: 'origin mismatch' })
        }
        if (!methods.includes(req.method)) return jsonResponse(res, 405, { error: 'method not allowed' })
        return handle(req, res)
      },
    }), `better-dsh-pet: ${path}`)
  }

  const navigationClients = new Set()
  registerLocal('/plugins/better-dsh-pet/navigation', ['GET', 'POST'], async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write(': connected\\n\\n')
      navigationClients.add(res)
      res.once('close', () => navigationClients.delete(res))
      return
    }
    const target = (await readJsonBody(req)).sessionId
    const client = Array.from(navigationClients).at(-1)
    if (client && typeof target === 'string' && target) {
      client.write(`data: ${JSON.stringify(target)}\\n\\n`)
      return jsonResponse(res, 200, { opened: true })
    }
    return jsonResponse(res, 200, { opened: false })
  })
  registerLocal(CONFIG_ENDPOINT, ['GET', 'PATCH'], createConfigHandler(settings))
  registerLocal(STATUS_ENDPOINT, ['GET'], (_req, res) => jsonResponse(res, 200, getStatus()))
  registerLocal(FESTIVAL_PLAY_ENDPOINT, ['POST'], async (req, res) => {
    try {
      const body = await readJsonBody(req)
      const festivalId = typeof body?.festivalId === 'string' ? body.festivalId.trim() : ''
      if (!festivalId) {
        jsonResponse(res, 400, { error: 'festivalId is required' })
        return
      }
      if (settings.get().holidayEnabled !== true) {
        jsonResponse(res, 409, { error: 'holidayEnabled is disabled' })
        return
      }
      const festival = queueFestivalPlayRequest(festivalId)
      jsonResponse(res, 200, { ok: true, festival })
    } catch (error) {
      jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  })
  registerLocal('/plugins/better-dsh-pet/roast', ['POST'], async (_req, res) => {
    await generateRoast()
    jsonResponse(res, 200, { ok: true, roast })
  })
  registerLocal('/plugins/better-dsh-pet/refresh-balance', ['POST'], async (_req, res) => {
    await refreshBalance()
    jsonResponse(res, 200, { ok: true, balance })
  })
  registerLocal(CHAT_ENDPOINT, ['POST'], async (req, res) => {
    try {
      const body = await readJsonBody(req)
      const message = typeof body?.message === 'string' ? body.message : ''
      const text = message.trim()
      if (!text) throw new Error('消息不能为空。')
      const sessionId = settings.get().chatSessionId.trim()
      if (body.chatSessionId !== undefined && body.chatSessionId !== sessionId) throw new Error('闲聊会话已更换，请确认后重新发送。')
      const reply = sessionId ? await sessionChat.send(sessionId, text) : await generateChatReply(text)
      jsonResponse(res, 200, { ok: true, reply })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, reply: error instanceof Error ? error.message : String(error) })
    }
  })
  registerLocal(LOOK_ENDPOINT, ['POST'], async (_req, res) => {
    try {
      const result = await lookScreen()
      jsonResponse(res, 200, result)
    } catch (error) {
      jsonResponse(res, 500, {
        ok: false,
        reply: `看的时候出了点岔子：${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })
  registerLocal(TRANSCRIBE_ENDPOINT, ['POST'], async (req, res) => {
    try {
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 24 * 1024 * 1024) throw new Error('audio too large')
        chunks.push(chunk)
      }
      const wav = Buffer.concat(chunks)
      // 转写统一交给 DSH 自带的语音服务（ctx.speechToText）：模型准备 / 下载 / Silero VAD /
      // 推理 worker 全部由宿主管理。插件不再自带 SenseVoice 模型，也不再依赖 sherpa-onnx-node
      // （同一个模型同时服务 DSH 语音输入和桌宠，避免两份 230MB 权重）。
      const speech = ctx.get('speechToText')
      if (!speech) {
        jsonResponse(res, 503, {
          ok: false,
          error: 'DSH 未启用语音输入（speechToText 服务不可用），请在「设置 → 插件」里启用 Voice Input',
        })
        return
      }
      let transcript
      try {
        const spec = speech.resolve({ audio: wav })
        transcript = await speech.transcribe(spec, AbortSignal.timeout(120 * 1000))
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error)
        // 最常见的失败是宿主还没准备模型；把它翻译成用户能照做的中文提示。
        const notPrepared = /prepare|unprepared|not ready/i.test(raw)
        jsonResponse(res, 503, {
          ok: false,
          error: notPrepared
            ? 'DSH 语音模型还没准备好：请在「设置 → 插件 → Voice Input」里点 Download and prepare，完成后重试'
            : `DSH 语音识别失败：${raw}`,
        })
        return
      }
      jsonResponse(res, 200, {
        ok: true,
        text: String(transcript?.text ?? ''),
        audioSeconds: transcript?.audioSeconds,
        inferenceSeconds: transcript?.inferenceSeconds,
      })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })
  registerLocal(INTENT_ENDPOINT, ['POST'], async (req, res) => {
    try {
      const body = await readJsonBody(req)
      const text = typeof body?.text === 'string' ? body.text : ''
      const result = await classifyIntent(text)
      jsonResponse(res, 200, { ok: true, ...result })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, type: 'chat', error: error instanceof Error ? error.message : String(error) })
    }
  })
  registerLocal(TASK_ENDPOINT, ['POST'], async (req, res) => {
    try {
      const body = await readJsonBody(req)
      const task = typeof body?.task === 'string' ? body.task : ''
      const result = await executeTask(task)
      jsonResponse(res, 200, { ok: true, result })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, result: error instanceof Error ? error.message : String(error) })
    }
  })
  registerLocal(CLOSE_ENDPOINT, ['POST'], async (_req, res) => {
    // 用户从右键菜单选择“本次关闭”时，先通知宿主停止守护，
    // 避免 Helper 进程退出后被 HelperProcess 自动拉起。
    // 这里不主动 kill，让 Electron 自己 app.quit() 优雅退出。
    userClosed = true
    stopRuntime('user-closed')
    jsonResponse(res, 200, { ok: true })
  })
  ctx.effect(() => webServer.register({
    kind: 'prefix', path: ROUTE_PREFIX, handler: createAssetHandler(config),
  }), 'better-dsh-pet: assets')
  startRuntime(settings.get())

  ctx.effect(() => () => {
    disposed = true
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = undefined
    if (taskArchiveTimer) clearInterval(taskArchiveTimer)
    taskArchiveTimer = undefined
    if (helperWatchdogTimer) clearInterval(helperWatchdogTimer)
    helperWatchdogTimer = undefined
    for (const handle of taskHandles.values()) {
      try { void handle?.dispose?.().catch?.(() => {}) } catch { /* ignore */ }
    }
    taskHandles.clear()
    for (const client of navigationClients) client.end()
    navigationClients.clear()
    sessionChat.stop()
    offEvent?.()
    offDisposed?.()
    unwatch()
    // 自管存储的 watch 轮询要显式停掉（宿主 settings 服务分支没有 stop）。
    settings.stop?.()
    // 返回 Promise：Cordis 会等旧 Helper 退出后再完成卸载，避免与新实例重叠。
    return Promise.all([stopRuntime('dsh-host-stop'), releaseLookSession()])
  })
}

export {
  CompanionMessageKind,
  CompanionReducer,
  CompanionState,
  HelperProcess,
}
