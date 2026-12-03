#!/usr/bin/env node
/**
 * ============================================================================
 * test-settings-store.mjs —— 配置持久化存储的单元测试（开发用，不进 npm 包）
 * ============================================================================
 *
 * 覆盖 issue #5 的修复要点：
 *   - 首次启动回落到插件默认值；
 *   - update() 返回合并值、原子落盘、重启（新实例）后读回；
 *   - 越界 / 未知字段被拒绝且不落盘；
 *   - 存储文件损坏 / 含非法值时回落默认值而不是让桌宠起不来；
 *   - get() 返回副本（外部改返回值不影响存储）；
 *   - watch() 能感知外部改动（撑起 enabled=false 停止桌宠的语义），取消后不再通知。
 *
 * 运行：node scripts/test-settings-store.mjs
 * ============================================================================
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createSettingsStore } from '../lib/settings-store.js'

const dir = mkdtempSync(join(tmpdir(), 'pet-settings-store-'))
const file = join(dir, 'nested', 'better-dsh-pet.json')
const base = { enabled: true, petSize: 460, moveChance: 20, activityLevel: 'normal' }
const logger = { warn: () => {} }

const validate = (patch) => {
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.prototype.hasOwnProperty.call(base, key)) throw new Error(`unknown setting ${key}`)
    const fallback = base[key]
    if (typeof fallback === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`${key} must be boolean`)
      out[key] = value
    } else if (typeof fallback === 'number') {
      const n = Number(value)
      if (!Number.isFinite(n)) throw new Error(`${key} must be a number`)
      if (key === 'petSize' && (n < 100 || n > 1000)) throw new Error('petSize out of range')
      if (key === 'moveChance' && (n < 0 || n > 100)) throw new Error('moveChance out of range')
      out[key] = n
    } else {
      if (value !== 'quiet' && value !== 'normal' && value !== 'lively') throw new Error(`${key} invalid`)
      out[key] = value
    }
  }
  return out
}

const make = (overrides = {}) => createSettingsStore({ file, base, validate, logger, pollMs: 200, ...overrides })
const readStore = () => JSON.parse(readFileSync(file, 'utf8'))
const clean = () => { for (const entry of readdirSync(dirname(file) || dir) ) { void entry } }

let pass = 0
let fail = 0
const t = async (name, fn) => {
  try {
    await fn()
    console.log(`PASS  ${name}`)
    pass += 1
  } catch (error) {
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : String(error)}`)
    fail += 1
  }
}

await t('首次启动回落到插件默认值', () => {
  const store = make()
  assert.deepEqual(store.get(), base)
  store.stop()
})

await t('update() 合并并原子落盘', () => {
  const store = make()
  const next = store.update({ petSize: 500, moveChance: 37 })
  assert.equal(next.petSize, 500)
  assert.equal(next.moveChance, 37)
  assert.equal(next.enabled, true, '未改动的字段要保留默认值')
  const raw = readStore()
  assert.equal(raw.version, 1)
  assert.equal(raw.values.petSize, 500)
  assert.equal(raw.values.moveChance, 37)
  assert.ok(!('enabled' in raw.values), '只落盘显式改过的字段')
  store.stop()
})

await t('重启（新实例）后读回持久化值', () => {
  const store = make()
  assert.equal(store.get().petSize, 500)
  assert.equal(store.get().moveChance, 37)
  store.stop()
})

await t('越界值被拒绝且不落盘', () => {
  const store = make()
  assert.throws(() => store.update({ petSize: 99999 }), /out of range/)
  assert.equal(readStore().values.petSize, 500, '拒绝写入后磁盘内容不变')
  assert.equal(store.get().petSize, 500, '内存值也不变')
  store.stop()
})

await t('未知字段被拒绝', () => {
  const store = make()
  assert.throws(() => store.update({ nope: 1 }), /unknown setting/)
  store.stop()
})

await t('存储文件损坏时回落默认值（不抛错）', () => {
  writeFileSync(file, 'not-json-at-all', 'utf8')
  const store = make()
  assert.deepEqual(store.get(), base)
  store.stop()
})

await t('文件里的非法/未知值逐项忽略，合法项保留', () => {
  writeFileSync(file, JSON.stringify({
    version: 1,
    values: { petSize: 480, moveChance: 999, junk: 1, activityLevel: 'lively' },
  }), 'utf8')
  const store = make()
  const values = store.get()
  assert.equal(values.petSize, 480)
  assert.equal(values.activityLevel, 'lively')
  assert.equal(values.moveChance, 20, '越界值回落默认')
  assert.ok(!('junk' in values), '未知字段被丢弃')
  store.stop()
})

await t('get() 返回副本，外部修改不影响存储', () => {
  const store = make()
  const values = store.get()
  values.petSize = 999
  assert.equal(store.get().petSize, 480)
  store.stop()
})

await t('不留临时文件', () => {
  const files = readdirSync(dirname(file))
  assert.deepEqual(files.filter((name) => name.endsWith('.tmp')), [])
})

await t('watch() 感知外部改动', async () => {
  const store = make()
  let seen = null
  const unwatch = store.watch((next) => { seen = next })
  writeFileSync(file, JSON.stringify({ version: 1, values: { petSize: 520 } }), 'utf8')
  for (let i = 0; i < 20 && !seen; i++) await delay(50)
  assert.ok(seen, 'watcher 应被调用')
  assert.equal(seen.petSize, 520)
  unwatch()
  store.stop()
})

await t('unwatch() 后不再收到通知', async () => {
  const store = make()
  let calls = 0
  const unwatch = store.watch(() => { calls += 1 })
  store.update({ moveChance: 44 })
  assert.equal(calls, 1, '自身写入也要通知一次')
  unwatch()
  store.update({ moveChance: 45 })
  await delay(400)
  assert.equal(calls, 1, '取消后不再通知')
  store.stop()
})

rmSync(dir, { recursive: true, force: true })
console.log(`\n[settings-store] ${pass} passed / ${fail} failed`)
process.exit(fail ? 1 : 0)
