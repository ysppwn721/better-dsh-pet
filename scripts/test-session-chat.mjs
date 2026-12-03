import assert from 'node:assert/strict'
import test from 'node:test'
import { createSessionChat } from '../lib/session-chat.js'

function setup() {
  const sent = []
  let resolveCount = 0
  const ctx = { get(name) {
    if (name === 'sessionController') return { async resolveAgent(id) {
      resolveCount++
      if (id !== 'existing') return { error: new Error('missing') }
      return { agent: { followup: message => sent.push(message) } }
    } }
    if (name === 'workspaceRegistry') return { archivedSessionIds: ['archived'] }
  } }
  return { chat: createSessionChat(ctx), sent, resolveCount: () => resolveCount }
}

test('only the reply following this user message in the bound session is displayed', async () => {
  const { chat, sent } = setup()
  const result = chat.send('existing', '沿用原有上下文')
  await Promise.resolve()
  assert.equal(sent.length, 1)
  const [message] = sent
  assert.equal(message.content[0].text, '沿用原有上下文')
  const event = (type, data, id = 'existing') => chat.onEvent({ id }, { type, data })
  const end = () => event('turn/end', { reason: { kind: 'completed' } })
  const reply = (text, id) => event('assistant/message', { message: { content: [{ type: 'text', text }] } }, id)
  await assert.rejects(chat.send('existing', '第二条'), /上一条/)
  event('user/message', { id: 'another-user-message' })
  reply('前一轮的回复')
  end()
  event('user/message', message)
  reply('这条回复属于我的消息')
  reply('另一个会话', 'other')
  end()
  assert.equal(await result, '这条回复属于我的消息')
  chat.stop()
})

test('archived, missing, disposed and unloaded sessions do not create new conversations', async () => {
  const { chat, sent, resolveCount } = setup()
  await assert.rejects(chat.send('archived', 'x'), /归档/)
  assert.equal(resolveCount(), 0)
  await assert.rejects(chat.send('missing', 'x'), /无法打开/)
  assert.equal(sent.length, 0)
  const pending = chat.send('existing', 'test')
  await Promise.resolve()
  chat.onDisposed({ id: 'existing' })
  assert.match(await pending, /已关闭/)
  const last = chat.send('existing', 'test')
  await Promise.resolve()
  chat.stop()
  assert.match(await last, /关闭/)
  await assert.rejects(chat.send('existing', 'test'), /关闭/)
})
