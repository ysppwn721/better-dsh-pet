import { randomUUID } from 'node:crypto'

// Keep the DSH-owned agent alive when the pet closes. Only the reply waiter
// belongs to the pet. A previous or simultaneous DSH turn can finish first.
export function createSessionChat(ctx, timeoutMs = 120000) {
  const waiting = new Map()
  let stopped = false

  function onEvent(session, event) {
    const item = waiting.get(session.id)
    if (!item) return
    const data = event.data
    if (event.type === 'user/message' && data.id === item.id) {
      item.started = true
    } else if (item.started && event.type === 'assistant/message') {
      const parts = data.message?.content || []
      const text = parts.filter(part => part.type === 'text').map(part => part.text).join('').trim()
      if (text) item.reply = text
    } else if (item.started && event.type === 'turn/end') {
      const reason = data.reason?.kind
      if (reason === 'completed') item.finish(item.reply || '本轮已结束，完整记录可在指定会话查看。')
      else item.finish('本轮未正常完成，请到指定会话查看详情。')
    }
  }

  async function send(sessionId, text) {
    if (stopped) throw new Error('桌宠正在关闭。')
    if (new Set(ctx.get('workspaceRegistry')?.archivedSessionIds || []).has(sessionId)) throw new Error('指定的闲聊会话已归档，请先在 DSH 中恢复。')
    const controller = ctx.get('sessionController')
    const found = controller?.resolveAgent ? await controller.resolveAgent(sessionId) : { agent: ctx.agents.get(sessionId) }
    if (!found?.agent || found.error) throw new Error('无法打开指定的闲聊会话，请检查会话 ID，并确认它属于当前 DSH。')
    if (stopped) throw new Error('桌宠正在关闭。')
    if (waiting.has(sessionId)) throw new Error('上一条桌宠消息仍在等待回复，请稍后再发。')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish('消息已提交，请到指定会话查看后续回复。'), timeoutMs)
      timer.unref?.()
      function finish(reply, error) {
        clearTimeout(timer)
        waiting.delete(sessionId)
        if (error) reject(error)
        else resolve(reply)
      }
      waiting.set(sessionId, { id, started: false, reply: '', finish })
      try {
        found.agent.followup({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
      } catch (error) {
        finish(undefined, error)
      }
    })
  }

  function onDisposed(session) {
    waiting.get(session.id)?.finish('会话已关闭，请到 DSH 查看记录。')
  }
  function stop() {
    stopped = true
    for (const item of waiting.values()) item.finish('桌宠已关闭，后续回复可在指定会话查看。')
  }
  return { send, onEvent, onDisposed, stop }
}
