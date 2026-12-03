/**
 * ============================================================================
 * settings-store.js —— 插件自管的配置持久化（不依赖宿主 settings 服务的写路径）
 * ============================================================================
 *
 * 为什么需要它（issue #5）：
 *   DSH 0.2.x 的 settings 服务只提供 configure / describe / update(ns, patch) /
 *   replace / mutate，没有 0.1.x 的插件注册入口 register()。插件原先
 *   `ctx.settings?.register?.(...) ?? localSettingsScope(...)` 的可选链让这次失败完全静默，
 *   而兜底作用域是只读的 → PATCH /config 恒返回 400
 *   `settings.update is not a function`，所有设置保存全部丢失，界面还看不出错。
 *
 * 这里提供一个自洽的作用域：
 *   get()          已持久化值 > base（cordis.patch.yml + Config 默认值）
 *   update(patch)  校验 → 合并 → 原子落盘（临时文件 + rename）→ 返回新值；失败抛错（不静默）
 *   watch(cb)      低频轮询快照，变化时回调；返回取消函数（替代宿主 watch）
 *   stop()         停掉轮询（插件卸载时调用）
 *
 * 存储文件：<DSH_HOME>/storages/better-dsh-pet.json
 * {
 *   "version": 1,
 *   "updatedAt": "2026-11-02T12:00:00.000Z",
 *   "values": { "petSize": 500, ... }
 * }
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const STORE_VERSION = 1

/** 读存储文件；不存在 / 空 / 损坏都返回 undefined（由调用方回落到 base）。 */
function readValues(file, logger) {
  if (!existsSync(file)) return undefined
  try {
    const text = readFileSync(file, 'utf8')
    if (!text.trim()) return undefined
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('store root must be an object')
    const values = parsed.values
    if (values === undefined) return {}
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('store.values must be an object')
    return values
  } catch (error) {
    // 文件损坏不能让桌宠起不来：告警后回落默认值，下次保存会覆盖重写。
    logger.warn?.(`[better-dsh-pet] 配置存储损坏，已回落到默认值：${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

/** 原子写：同目录临时文件 + rename，避免写到一半断电留下半个 JSON。 */
function writeValues(file, values) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({
    version: STORE_VERSION,
    updatedAt: new Date().toISOString(),
    values,
  }, null, 2)}\n`, 'utf8')
  try {
    renameSync(tmp, file)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* 清理失败忽略 */ }
    throw error
  }
}

/**
 * @param {object} options
 * @param {string} options.file 存储文件绝对路径
 * @param {object} options.base 插件默认配置（patch.yml + Config 默认值）
 * @param {(patch: object) => object} options.validate 校验/强转一次 patch，非法时抛错
 * @param {{ warn?: Function }} [options.logger]
 * @param {number} [options.pollMs] watch 轮询间隔
 */
export function createSettingsStore(options = {}) {
  const { file, base = {}, validate, logger = console, pollMs = 2000 } = options
  if (!file) throw new Error('settings store requires a file path')
  if (typeof validate !== 'function') throw new Error('settings store requires a validate function')

  // 只保留 base 里声明过的键，并逐个过 validate —— 手改文件、旧版本残留、越界值都会被挡掉。
  const sanitize = (raw) => {
    const out = {}
    const dropped = []
    for (const [key, value] of Object.entries(raw || {})) {
      if (!Object.prototype.hasOwnProperty.call(base, key)) {
        dropped.push(`${key}(未知字段)`)
        continue
      }
      try {
        Object.assign(out, validate({ [key]: value }))
      } catch (error) {
        dropped.push(`${key}(${error instanceof Error ? error.message : String(error)})`)
      }
    }
    if (dropped.length) logger.warn?.(`[better-dsh-pet] 配置存储里 ${dropped.length} 项非法值已忽略：${dropped.join(', ')}`)
    return out
  }

  let values = sanitize(readValues(file, logger))
  let timer
  let lastSnapshot = JSON.stringify(values)
  const watchers = new Set()

  const get = () => structuredClone({ ...base, ...values })

  const notifyIfChanged = () => {
    const next = JSON.stringify(values)
    if (next === lastSnapshot) return
    lastSnapshot = next
    const snapshot = get()
    for (const listener of watchers) {
      try {
        listener(snapshot)
      } catch (error) {
        logger.warn?.(`[better-dsh-pet] settings watcher failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const reload = () => {
    values = sanitize(readValues(file, logger))
    notifyIfChanged()
    return get()
  }

  const update = (patch) => {
    const clean = validate(patch)
    const next = { ...sanitize(readValues(file, logger)), ...structuredClone(clean) }
    writeValues(file, next)
    values = next
    notifyIfChanged()
    return get()
  }

  const watch = (listener) => {
    if (typeof listener !== 'function') throw new Error('settings watch requires a listener')
    watchers.add(listener)
    if (!timer) {
      timer = setInterval(reload, Math.max(250, Number(pollMs) || 2000))
      timer.unref?.()
    }
    return () => {
      watchers.delete(listener)
      if (!watchers.size) {
        clearInterval(timer)
        timer = undefined
      }
    }
  }

  const stop = () => {
    if (timer) clearInterval(timer)
    timer = undefined
    watchers.clear()
  }

  return {
    file,
    get,
    update,
    watch,
    stop,
    /** 手动重读磁盘（外部改了文件时用），变化会通知 watcher。 */
    reload,
  }
}
