// User-facing controls must change the real configuration without silently
// replacing a chosen API, erasing notes, or saving the onboarding examples.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, after } from 'node:test'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-experience-'))
process.env.DSH_HOME = tmp
const { installPanel } = await import('../dsh-go-memo/lib/panel.js')
const { loadConfig, saveConfigFile } = await import('../dsh-go-memo/lib/config.js')
const { readNotes, writeLastInject, addNote } = await import('../dsh-go-memo/lib/store.js')
let def
const bridge = { state: 'unsupported' }
const stop = installPanel({ dshGo: {
  on() {}, panel(_, value) { def = value; return { isLive: () => true } },
} }, { bridge })
const scope = { sessionId: 'experience-a' }
const invoke = (id, value = {}, s = scope) => def.actions[id](s, { value })
const copy = (s = scope) => JSON.stringify(def.view(s))
after(() => { stop(); fs.rmSync(tmp, { recursive: true, force: true }) })

test('onboarding examples are drafts and do not create memories', () => {
  const before = readNotes()
  invoke('open-guide')
  for (const id of ['demo-first', 'demo-recall']) {
    const result = invoke(id)
    assert.ok(result.insert?.length > 4)
    assert.equal(result.command, undefined)
    assert.equal(result.replace, undefined)
  }
  assert.deepEqual(readNotes(), before)
})

test('smart memory can be selected again after using API mode', () => {
  saveConfigFile({ extract: 'api' })
  const result = invoke('pick-extract', { extractMode: 'auto' })
  assert.ok(result.refresh)
  assert.equal(loadConfig().extract, 'auto')
})

test('pause and resume preserve extraction, background and API choices', () => {
  saveConfigFile({ enabled: true, extract: 'api', autoInject: false,
    recallLimit: 7, extractApi: { apiKey: 'test-key-not-returned', model: 'chosen-model' } })
  const before = loadConfig()
  invoke('pause-memory')
  assert.deepEqual(loadConfig(), { ...before, enabled: false })
  invoke('resume-memory')
  assert.deepEqual(loadConfig(), before)
  assert.ok(!copy().includes('test-key-not-returned'))
})

test('simple preferences only save submitted fields and validate atomically', () => {
  const before = loadConfig()
  invoke('save-preferences', { enabled: 'off', extractMode: 'invalid' })
  assert.deepEqual(loadConfig(), before)
  invoke('save-preferences', { autoInject: 'on' })
  assert.deepEqual(loadConfig(), { ...before, autoInject: true })
  invoke('save-preferences', { extractMode: 'auto' })
  assert.equal(loadConfig().extract, 'auto')
  assert.equal(loadConfig().recallLimit, 7)
})

test('feature page and other conversations cannot show a global activity record', () => {
  const note = addNote({ text: '仅会话甲能看到的本次使用记录' })
  writeLastInject({ ts: Date.now(), sessionId: scope.sessionId,
    query: '甲会话的问题', injected: [{ id: note.id, text: note.text }] })
  invoke('open-inject')
  assert.ok(copy().includes('甲会话的问题'))
  assert.ok(copy().includes(note.text))
  invoke('open-inject', {}, {})
  assert.ok(!copy({}).includes(note.text))
  assert.ok(!copy({}).includes('甲会话的问题'))
  const other = { sessionId: 'experience-b' }
  invoke('open-inject', {}, other)
  assert.ok(!copy(other).includes(note.text))
})

test('forgetting is reviewable and can be cancelled before writing', () => {
  const note = addNote({ text: '将要测试遗忘确认的有效记忆' })
  writeLastInject({ ts: Date.now(), sessionId: scope.sessionId,
    query: '测试遗忘后的历史显示', injected: [{ id: note.id, text: note.text }] })
  invoke('open-note', { id: note.id })
  invoke('forget')
  assert.equal(readNotes().find((n) => n.id === note.id).deleted, false)
  assert.ok(copy().includes('回收站'))
  invoke('cancel-confirm')
  assert.equal(readNotes().find((n) => n.id === note.id).deleted, false)
  invoke('forget')
  invoke('forget')
  assert.equal(readNotes().find((n) => n.id === note.id).deleted, true)
  invoke('open-inject')
  assert.ok(!copy().includes('将要测试遗忘确认的有效记忆'))
  assert.ok(copy().includes('一条已忘记或移除的记忆'))
})

test('help reports actual bridge registration and current-session activity', () => {
  for (const [state, expected] of [
    ['ready', '记忆工具已注册'], ['unsupported', '当前桥接不支持'], ['error', '记忆工具暂未连接'],
  ]) {
    bridge.state = state
    invoke('open-guide')
    assert.ok(copy().includes(expected))
    assert.ok(!copy().includes('这段对话还没有 DSH 记忆使用记录'))
  }
})
