#!/usr/bin/env node
/**
 * cdp-eval.mjs —— 对正在运行的桌宠 helper 求值一行表达式（开发/诊断用）
 * 用法: node scripts/cdp-eval.mjs "JSON.stringify(petPos)" [port] [timeoutMs]
 * 需要 helper 以 --remote-debugging-port 启动（诊断期由 main.js 的 TEMP-DEBUG 开关提供）。
 */
const port = process.argv[3] || '9339'
const timeoutMs = Number(process.argv[4] || 5000)
const expression = process.argv[2] || '1'

const deadline = Date.now() + timeoutMs
let target
while (Date.now() < deadline) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    target = list.find((item) => item.type === 'page' && String(item.url).includes('index.html'))
    if (target) break
  } catch { /* 还没起来 */ }
  await new Promise((r) => setTimeout(r, 300))
}
if (!target) {
  console.error(`[cdp] 端口 ${port} 上没有 index.html 页面`)
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
const id = 1
const result = await new Promise((done) => {
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id === id) done(msg)
  }
  ws.send(JSON.stringify({
    id,
    method: 'Runtime.evaluate',
    params: { expression, awaitPromise: true, returnByValue: true },
  }))
  setTimeout(() => done({ error: 'timeout' }), 4000)
})
if (result.error) { console.log('ERR', JSON.stringify(result.error)); process.exit(1) }
const r = result.result
if (r?.exceptionDetails) {
  console.log('EXC', r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  process.exit(1)
}
console.log(typeof r?.result?.value === 'string' ? r.result.value : JSON.stringify(r?.result?.value))
ws.close()
process.exit(0)
