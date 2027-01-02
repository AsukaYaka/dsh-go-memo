import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../dsh-go-memo/lib/index.js'
import { loadConfig, saveConfigFile } from '../dsh-go-memo/lib/config.js'
import { captureFacts, captureUserMemory, rememberFact } from '../dsh-go-memo/lib/memory.mjs'
import { buildMemoryContext, fuseRecall } from '../dsh-go-memo/lib/recall.mjs'
import { addNote, readNotes, isLiveNote, setDeleted } from '../dsh-go-memo/lib/store.js'
import { readCandidates } from '../dsh-go-memo/lib/extractor.mjs'

const tick = () => new Promise((resolve) => setImmediate(resolve))
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-behaviour-'))
  const env = { ...process.env, DSH_HOME: home }
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const cfg = { ...loadConfig({}, env), semantic: 'off' }
  return { env, cfg, notes: () => readNotes(env).filter(isLiveNote) }
}
function host(env, config = {}) {
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = env.DSH_HOME
  const events = {}, tools = new Map(), bridges = []
  try {
    apply({
      on: (event, fn) => { events[event] = fn },
      tools: { register: (d) => tools.set(d.name, d) },
      inject: (_, fn) => fn({ dshGo: { on() {}, panel: () => ({}), mcpServer: (...args) => { bridges.push(args); return () => {} } }, on() {} }),
    }, { semantic: 'off', ...config })
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  return {
    tools, bridges,
    user: (sid, text) => events['session/event']({ id: sid }, { type: 'user/message', data: { source: { kind: 'user' }, content: text } }),
    event: (sid, event) => events['session/event']({ id: sid }, event),
    async assemble(sid, assembly = { contexts: [] }) {
      await events['system-prompt/assemble'](assembly, { session: { id: sid } }, () => {})
      return assembly.contexts
    },
  }
}

test('安装默认可用，当轮落盘；不发下一条消息也不丢，重启后新会话能用', async (t) => {
  const f = fixture(t), h = host(f.env)
  h.user('old-chat', '我住在杭州')
  assert.equal(f.notes()[0].text, '用户住在杭州')
  assert.equal(f.notes()[0].session, 'old-chat')
  const h2 = host(f.env)
  h2.user('new-chat', '帮我安排周末活动')
  const contexts = await h2.assemble('new-chat')
  assert.ok(contexts.find((c) => c.name === 'dsh-memo').text.includes('杭州'))
  assert.equal(h2.bridges[0][1].name, 'memo')
  assert.ok(h2.bridges[0][1].args[0].endsWith('/lib/mcp-server.mjs'))
  assert.equal(h2.bridges[0][1].env, undefined)
})

test('无需记住指令也识别姓名和偏好，语言偏好会更新而非叠加', (t) => {
  const f = fixture(t)
  for (const prompt of ['我叫小夏', '我喜欢喝无糖咖啡', '以后用中文回答', '以后用英文回答']) captureUserMemory(prompt, f)
  const live = f.notes()
  assert.equal(live.length, 3)
  assert.ok(live.some((n) => n.text === '用户的名字是小夏'))
  assert.ok(live.some((n) => n.text.includes('无糖咖啡')))
  assert.ok(live.some((n) => n.text === '用户希望用英文回答'))
  assert.equal(readNotes(f.env).filter((n) => n.supersededBy).length, 1)
})

test('暂停后共享 MCP 仍可发现，外部客户端不用重新启用就能遗忘', async (t) => {
  const f = fixture(t), h = host(f.env)
  const note = addNote({ text: '暂停后需要遗忘的事实' }, f.env)
  saveConfigFile({ enabled: false }, f.env)
  const bridge = h.bridges[0][1]
  assert.equal(bridge.available?.() ?? true, true)
  const result = await h.tools.get('memo_forget').execute({ id: note.id })
  assert.notEqual(result.ok, false)
  assert.equal(readNotes(f.env).find((n) => n.id === note.id).deleted, true)
})

test('A → B → A 的事实变更保留历史，只保留一个有效版本', (t) => {
  const f = fixture(t)
  for (const place of ['杭州', '上海', '杭州']) captureUserMemory('我住在' + place, f)
  assert.equal(f.notes().length, 1)
  assert.equal(f.notes()[0].text, '用户住在杭州')
  assert.equal(readNotes(f.env).length, 3)
  assert.equal(readNotes(f.env).filter((n) => n.supersededBy).length, 2)
})

test('手动记忆工具也更新同一属性；来源采用调用上下文', async (t) => {
  const f = fixture(t), h = host(f.env)
  const tool = h.tools.get('memo_remember')
  const first = await tool.execute({ text: '用户住在杭州' }, { session: { id: 'source-a' } })
  const second = await tool.execute({ text: '用户住在上海' }, { session: { id: 'source-b' } })
  assert.equal(second.replaced, first.id)
  assert.equal(f.notes()[0].session, 'source-b')
})

test('原生记忆工具的新增、重复、纠正和拒绝结果均可无损 JSON 往返', async (t) => {
  const f = fixture(t), h = host(f.env)
  const tool = h.tools.get('memo_remember')
  const execute = async (args) => {
    // The native host validates the complete value before rendering summary.
    // A stdio MCP call only sees rendered text and would miss an undefined field.
    const value = await tool.execute(args)
    assert.deepEqual(value, JSON.parse(JSON.stringify(value)))
    return value
  }
  const added = await execute({ text: '用户住在杭州' })
  assert.equal(added.ok, true)
  assert.equal(Object.hasOwn(added, 'replaced'), false)
  assert.equal(f.notes().length, 1)
  const duplicate = await execute({ text: '用户住在杭州' })
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.id, added.id)
  assert.equal(readNotes(f.env).length, 1)
  const updated = await execute({ text: '用户住在上海' })
  assert.equal(updated.replaced, added.id)
  assert.deepEqual(f.notes().map((n) => n.id), [updated.id])
  const rejected = await execute({ text: '' })
  assert.equal(rejected.ok, false)
  assert.equal(readNotes(f.env).length, 2)
})

test('问题、引用、假设、密钥、一次性任务和别记声明不会被本地规则存成事实', () => {
  for (const prompt of ['我住在哪里？', '“我住在杭州”用英语怎么说', '假设我住在杭州', '我住在杭州，不要记住', '我叫小夏，别记这个', '记住我的密码 123456', '记住我的密码是123456', '记住 API Key: sk-abcdefghijklmnopqrstuvwxyz', '帮我写一个页面', '我喜欢什么水果？', '比如：我叫小夏', '我住在杭州吗', '翻译 I live in London']) {
    assert.deepEqual(captureFacts(prompt), [], prompt)
  }
  assert.equal(captureFacts('I live in London')[0].text, 'User lives in London')
  assert.equal(captureFacts('remember that I live in London')[0].text, 'User lives in London')
  assert.equal(captureFacts('I prefer tea')[0].text, 'User prefers tea')
})

test('明确的记住请求可保存多个事实；不把助手回复当事实', async (t) => {
  const f = fixture(t), h = host(f.env)
  h.user('s', '记住：以后都先备份再修改。我的猫叫团子。')
  assert.equal(f.notes().length, 2)
  h.event('s', { type: 'assistant/message', data: { content: '用户住在火星' } })
  h.event('s', { type: 'turn/end' })
  assert.equal(f.notes().length, 2)
  assert.ok(!(await h.assemble('s')).map((c) => c.text).join('').includes('火星'))
})

test('删除后不再召回或被动复活；用户明确要求记住时可重新保存', async (t) => {
  const f = fixture(t)
  captureUserMemory('我住在杭州', f)
  const old = f.notes()[0]
  setDeleted(old.id, true, f.env)
  const result = await buildMemoryContext({ ...f, prompt: '杭州周末去哪玩' })
  assert.equal(result.text, '')
  captureUserMemory('我住在杭州', f)
  assert.equal(f.notes().length, 0)
  captureUserMemory('记住我住在杭州', f)
  assert.equal(f.notes().length, 1)
})

test('工具步骤重组保留记忆；同一个 assembly 不重复追加', async (t) => {
  const f = fixture(t), h = host(f.env)
  h.user('s', '我住在杭州')
  const assembly = { contexts: [] }
  await h.assemble('s', assembly); await h.assemble('s', assembly)
  assert.equal(assembly.contexts.filter((c) => c.name === 'dsh-memo').length, 1)
  assert.ok((await h.assemble('s')).some((c) => c.name === 'dsh-memo'))
})

test('同一 assembly 中的记忆在修改、遗忘和关闭后立即刷新', async (t) => {
  const f = fixture(t), h = host(f.env)
  const assembly = { contexts: [{ name: 'other-plugin', text: '保留其它插件内容' }] }
  h.user('s', '我住在杭州')
  await h.assemble('s', assembly)
  assert.ok(assembly.contexts.find((c) => c.name === 'dsh-memo').text.includes('杭州'))
  const updated = await h.tools.get('memo_remember').execute({ text: '用户住在上海' })
  await h.assemble('s', assembly)
  const current = assembly.contexts.find((c) => c.name === 'dsh-memo').text
  assert.ok(current.includes('上海'))
  assert.ok(!current.includes('杭州'))
  await h.tools.get('memo_forget').execute({ id: updated.id })
  await h.assemble('s', assembly)
  assert.ok(!assembly.contexts.some((c) => c.name === 'dsh-memo'))
  assert.ok(assembly.contexts.some((c) => c.name === 'dsh-memo:policy'))
  saveConfigFile({ enabled: false }, f.env)
  await h.assemble('s', assembly)
  assert.deepEqual(assembly.contexts, [{ name: 'other-plugin', text: '保留其它插件内容' }])
})

test('同一 assembly 换到不记录轮次时撤回原来的保存策略', async (t) => {
  const f = fixture(t), h = host(f.env)
  const assembly = { contexts: [] }
  h.user('s', '普通问题')
  await h.assemble('s', assembly)
  assert.match(assembly.contexts.find((c) => c.name === 'dsh-memo:policy').text, /主动.*保存/)
  h.user('s', '这轮不要记录')
  await h.assemble('s', assembly)
  const policies = assembly.contexts.filter((c) => c.name === 'dsh-memo:policy')
  assert.equal(policies.length, 1)
  assert.match(policies[0].text, /不记录/)
  assert.ok(!policies[0].text.includes('主动'))
})

test('显式未知会话不借用其它会话内容；过时异步组装作废', async (t) => {
  const f = fixture(t), h = host(f.env, { extract: 'off' })
  addNote({ text: '插件清理之前先备份', kind: 'fact' }, f.env)
  h.user('a', '插件清理之前怎么做')
  assert.deepEqual(await h.assemble('unknown'), [])
  const stale = h.assemble('a')
  h.user('a', '量子色动力学不存在的词语')
  assert.ok(!(await stale).some((c) => c.name === 'dsh-memo'))
  assert.ok(!(await h.assemble('a')).some((c) => c.name === 'dsh-memo'))
})

test('规则关闭时不自动写入；总开关关闭时记忆工具也停止', async (t) => {
  const f = fixture(t), h = host(f.env, { extract: 'off' })
  h.user('s', '我住在杭州')
  assert.equal(f.notes().length, 0)
  saveConfigFile({ enabled: false }, f.env)
  assert.equal((await h.tools.get('memo_remember').execute({ text: '用户喜欢香蕉' })).disabled, true)
  assert.deepEqual(await h.assemble('s'), [])
})

test('关键词检索跨旧类型池；语义零命中也保留明确的词面命中', async (t) => {
  const f = fixture(t)
  const note = addNote({ text: '猕猴桃大棚每周六开放', kind: 'event' }, f.env)
  const r = await buildMemoryContext({ ...f, cfg: { ...f.cfg, semantic: 'auto' }, prompt: '猕猴桃大棚什么时候开放', semanticRecall: async () => [] })
  assert.ok(r.entries.some((e) => e.id === note.id))
  assert.equal(r.via, 'hybrid')
})

test('混合召回同时保留语义与关键词通道，重复项只出现一次', () => {
  const a = { id: 'a', text: 'a', ts: 1 }, b = { id: 'b', text: 'b', ts: 2 }
  const hits = fuseRecall([{ note: a, score: 4 }], [{ note: b, cos: 0.8 }, { note: a, cos: 0.7 }])
  assert.deepEqual(hits.map((h) => h.note.id), ['a', 'b'])
})

test('语义计算期间被删除的记忆不会出现在返回上下文中', async (t) => {
  const f = fixture(t)
  const note = addNote({ text: '猕猴桃大棚每周六开放' }, f.env)
  const r = await buildMemoryContext({ ...f, cfg: { ...f.cfg, semantic: 'auto' }, prompt: '猕猴桃大棚开放时间', semanticRecall: async () => { setDeleted(note.id, true, f.env); return [{ note, cos: 0.9 }] } })
  assert.equal(r.text, '')
})

test('核心偏好、检索结果和提示合计严格受字数预算约束，出处 ID 完整', async (t) => {
  const f = fixture(t)
  captureUserMemory('我住在杭州', f)
  for (let i = 0; i < 10; i++) addNote({ text: '猕猴桃大棚开放时间' + i + '，'.repeat(450) }, f.env)
  for (const injectBudget of [120, 140, 220, 520, 1000, 2000]) {
    const r = await buildMemoryContext({ ...f, cfg: { ...f.cfg, injectBudget }, prompt: '猕猴桃大棚开放时间' })
    assert.ok(r.text.length <= injectBudget, r.text.length + ' > ' + injectBudget)
    assert.equal(new Set(r.entries.map((e) => e.id)).size, r.entries.length)
    for (const e of r.entries) assert.ok(r.text.includes(e.id))
  }
})

test('额外 API 在 turn/end 处理最后一轮，重复结束事件不会重复提取', async (t) => {
  const f = fixture(t), h = host(f.env, { extract: 'api', extractEvery: 1, extractApi: { apiKey: 'test-only', baseURL: 'https://example.invalid/v1', model: 'test' } })
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'add', text: '用户的猫叫团子' }) } }] })) }
  t.after(() => { globalThis.fetch = realFetch })
  h.user('final-turn', '记住我的猫叫团子')
  h.event('final-turn', { type: 'turn/end' }); h.event('final-turn', { type: 'turn/end' })
  for (let i = 0; i < 30 && !readCandidates(f.env).length; i++) await tick()
  assert.equal(calls, 1)
  assert.equal(readCandidates(f.env)[0]?.session, 'final-turn')
  assert.equal(f.notes().length, 0, '额外 API 结果先进入待确认')
})
