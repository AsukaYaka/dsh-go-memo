import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../dsh-go-memo/lib/index.js'
import { createServer } from '../dsh-go-memo/lib/mcp-server.mjs'
import { loadConfig, saveConfigFile } from '../dsh-go-memo/lib/config.js'
import { addNote, readNotes, isLiveNote } from '../dsh-go-memo/lib/store.js'
import { maybeExtract, readCandidates, pushCandidate, acceptCandidate } from '../dsh-go-memo/lib/extractor.mjs'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-integration-audit-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const env = { ...process.env, DSH_HOME: home, DSH_MEMO_MODEL_DIR: path.join(home, 'no-model') }
  saveConfigFile({ semantic: 'off' }, env)
  return env
}
function host(env, config = {}) {
  const old = process.env.DSH_HOME, hooks = new Map(), tools = new Map()
  process.env.DSH_HOME = env.DSH_HOME
  try {
    apply({ on: (name, fn) => hooks.set(name, fn), tools: { register: (d) => tools.set(d.name, d) } }, config)
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
  const session = { id: 'session-a' }, agent = { session }
  return {
    claim(text, id = 'message-a', turn = 1, source = 'user') {
      const message = { role: 'user', id, source: { kind: source }, content: text }
      hooks.get('agent/inbox/claimed')({ agent, message, turn })
      return message
    },
    commit(message) { hooks.get('session/event')(session, { type: 'user/message', data: message }) },
    start(turn) { hooks.get('session/event')(session, { type: 'turn/start', data: { turn } }) },
    end() { hooks.get('session/event')(session, { type: 'turn/end' }) },
    async assemble() {
      const assembly = { contexts: [] }
      await hooks.get('system-prompt/assemble')(assembly, { agent, session }, () => {})
      return assembly.contexts.map((c) => c.text).join('\n')
    },
    call(name, args) { return tools.get(name).execute(args, { agent, session }) },
  }
}
const call = (name, args, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
const output = (r) => r.result.content.map((c) => c.text).join('\n')

test('真实宿主顺序 claim → assemble → user/message：首步使用当前问题，保存等待提交', async (t) => {
  const env = fixture(t)
  addNote({ text: '团子是用户的猫' }, env)
  addNote({ text: '雪球是用户的狗' }, env)
  const h = host(env)
  const first = h.claim('团子是什么动物')
  const context = await h.assemble()
  assert.match(context, /团子是用户的猫/)
  assert.doesNotMatch(context, /雪球是用户的狗/)
  assert.match(context, /记忆跨对话保留/)
  h.commit(first); h.end()
  const second = h.claim('雪球是什么动物', 'message-b', 2)
  const next = await h.assemble()
  assert.match(next, /雪球是用户的狗/)
  assert.doesNotMatch(next, /团子是用户的猫/)
  h.commit(second); h.end()
  const fact = h.claim('我住在杭州', 'message-c', 3)
  await h.assemble()
  assert.ok(!readNotes(env).some((n) => n.text === '用户住在杭州'))
  h.commit(fact)
  assert.equal(readNotes(env).filter((n) => n.text === '用户住在杭州').length, 1)
  await h.assemble()
  assert.equal(readNotes(env).filter((n) => n.text === '用户住在杭州').length, 1)
})

test('当前私密输入在 assemble 前生效，多条同批输入不能解除私密保护', async (t) => {
  const env = fixture(t), h = host(env)
  const privateMessage = h.claim('这轮不要记录，我住在杭州')
  const normalMessage = h.claim('以后用中文回答', 'message-b')
  assert.match(await h.assemble(), /本轮用户要求不记录/)
  assert.equal((await h.call('memo_remember', { text: '用户住在杭州' })).private, true)
  h.commit(privateMessage); h.commit(normalMessage); h.end()
  assert.equal(readNotes(env).length, 0)
  const next = h.claim('我住在上海', 'message-c', 2)
  h.commit(next)
  assert.ok(readNotes(env).some((n) => n.text === '用户住在上海'))
})

test('未获宿主提交的输入不保存，下一轮不会作为追问上文', async (t) => {
  const env = fixture(t), h = host(env)
  h.claim('我住在杭州')
  await h.assemble(); h.end() // request preparation cancelled, never admitted
  h.claim('那个呢', 'message-b', 2)
  assert.doesNotMatch(await h.assemble(), /杭州/)
  assert.equal(readNotes(env).length, 0)
})

test('外部 Agent 只调用 context 也能跨会话保存明确事实，重复调用不重复写入', async (t) => {
  const env = fixture(t), first = createServer(env)
  assert.match(output(await first(call('memo_context', { query: '我住在杭州' }))), /本轮已记住 1 条/)
  await first(call('memo_context', { query: '我住在杭州。' }))
  assert.equal(readNotes(env).filter(isLiveNote).length, 1)
  const second = createServer(env)
  assert.match(output(await second(call('memo_context', { query: '我住在哪里' }))), /用户住在杭州/)
  await second(call('memo_context', { query: '我现在住在上海' }))
  const recalled = output(await first(call('memo_context', { query: '我住在哪里' })))
  assert.match(recalled, /用户住在上海/)
  assert.doesNotMatch(recalled, /用户住在杭州/)
  const tools = (await first({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools
  assert.equal(tools.find((t) => t.name === 'memo_context').annotations.readOnlyHint, false)
})

test('外部 context 尊重记录模式、总开关、引用、疑问和本轮不记录', async (t) => {
  for (const extract of ['off', 'host', 'api']) {
    const env = fixture(t)
    saveConfigFile({ extract }, env)
    await createServer(env)(call('memo_context', { query: '我住在杭州' }))
    assert.equal(readNotes(env).length, 0, extract)
  }
  const env = fixture(t), server = createServer(env)
  for (const query of ['我住在哪里', '请翻译：我住在杭州', '这轮不要记录，我住在杭州', '例如：我住在杭州']) {
    await server(call('memo_context', { query }))
  }
  assert.equal(readNotes(env).length, 0)
  saveConfigFile({ enabled: false }, env)
  await server(call('memo_context', { query: '我住在杭州' }))
  assert.equal(readNotes(env).length, 0)
})

test('暂停后仍能明确遗忘已有记忆，保存和恢复继续受总开关限制', async (t) => {
  const env = fixture(t), server = createServer(env)
  const note = addNote({ text: '团子是用户的猫' }, env)
  saveConfigFile({ enabled: false }, env)
  assert.equal((await server(call('memo_forget', { id: note.id }))).result.isError, undefined)
  assert.equal(readNotes(env).find((n) => n.id === note.id).deleted, true)
  assert.equal((await server(call('memo_forget', { id: note.id, restore: true }))).result.isError, true)
  assert.equal((await server(call('memo_remember', { text: '用户喜欢咖啡' }))).result.isError, true)
})

test('API 提取途中暂停后不再写候选，失效任务也不新发请求', async (t) => {
  const env = fixture(t), cfg = { ...loadConfig({}, env), extract: 'api', extractApi: { baseURL: 'https://example.invalid/v1', apiKey: 'test', model: 'test' } }
  const previousFetch = globalThis.fetch
  let live = true, requests = 0, finish
  const started = Promise.withResolvers()
  globalThis.fetch = async () => {
    requests += 1
    started.resolve()
    return new Promise((resolve) => { finish = () => resolve({ ok: true, json: async () => ({ choices: [{ message: { content: '{"action":"add","text":"用户住在杭州"}' } }] }) }) })
  }
  t.after(() => { globalThis.fetch = previousFetch })
  const pending = maybeExtract({ prompt: '我住在杭州', turn: 1, env, cfg, isCurrent: () => live })
  await started.promise
  live = false; finish()
  assert.equal(await pending, null)
  assert.equal(readCandidates(env).length, 0)
  assert.equal(await maybeExtract({ prompt: '我住在上海', turn: 2, env, cfg, isCurrent: () => false }), null)
  assert.equal(requests, 1)
})


test('缺少消息 ID 时仍等提交再保存，非用户来源不触发提取', async (t) => {
  const env = fixture(t), h = host(env)
  h.claim('我住在杭州', '', 1, 'runtime-context')
  assert.equal(await h.assemble(), '')
  const pending = h.claim('我住在杭州', '', 1)
  await h.assemble(); h.end()
  assert.equal(readNotes(env).length, 0)
  const next = h.claim('我住在上海', '', 2)
  h.commit(next); h.end()
  assert.equal(readNotes(env).filter(isLiveNote).length, 1)
  assert.equal(readNotes(env).find(isLiveNote).text, '用户住在上海')
  const changed = h.claim('我住在北京', 'message-changed', 3)
  changed.source = { kind: 'runtime-context' }
  h.commit(changed); h.end()
  assert.ok(!readNotes(env).some((n) => n.text === '用户住在北京'))
})

test('记忆工具与候选确认均拒绝正文、别名或来源中的凭据，正常技术术语可保存', async (t) => {
  const env = fixture(t), h = host(env)
  for (const patch of [{ tags: ['API Key=not-a-real-key'] }, { aliases: ['password=test123'] }, { evidence: '验证码：123456' }]) {
    assert.equal((await h.call('memo_remember', { text: '用户使用插件', ...patch })).ok, false)
  }
  assert.equal(readNotes(env).length, 0)
  const old = addNote({ text: '旧的插件口径' }, env)
  assert.equal((await h.call('memo_merge', { ids: [old.id], text: 'password=test123' })).ok, false)
  assert.ok(readNotes(env).find((n) => n.id === old.id && isLiveNote(n)))
  assert.equal((await h.call('memo_update', { id: old.id, aliases: ['API Key=test-key'] })).ok, false)
  const candidate = pushCandidate({ candidate: { action: 'add', text: '有效的插件口径' } }, env)
  assert.equal(acceptCandidate(candidate.id, env, { aliases: ['password=test123'] }).ok, false)
  assert.equal(readCandidates(env).find((c) => c.id === candidate.id).state, 'pending')
  assert.equal((await h.call('memo_remember', { text: '用户希望 API Key 输入框默认隐藏', tags: ['API Key', 'settings'] })).ok, true)
})


test('宿主在提交前改写 ID 或正文也不能绕过当前输入的不记录要求', async (t) => {
  const env = fixture(t), h = host(env)
  const originalPrivate = h.claim('这轮不要记录，我住在杭州')
  h.commit({ ...originalPrivate, id: 'rewritten-id', content: '我住在杭州' }); h.end()
  assert.equal((await h.call('memo_remember', { text: '用户住在杭州' })).private, true)
  assert.equal(readNotes(env).length, 0)
  const newlyPrivate = h.claim('我住在上海', 'message-b', 2)
  h.commit({ ...newlyPrivate, content: '这轮不要记录，我住在上海' }); h.end()
  assert.equal((await h.call('memo_remember', { text: '用户住在上海' })).private, true)
  assert.equal(readNotes(env).length, 0)
})


test('同真实轮次的 next-step 输入不能解除首步的不记录保护，新轮次恢复', async (t) => {
  const env = fixture(t), h = host(env)
  const first = h.claim('这轮不要记录，我住在杭州', 'private-a', 1)
  h.commit(first)
  const steering = h.claim('我叫小夏', 'steering-b', 1)
  assert.match(await h.assemble(), /本轮用户要求不记录/)
  h.commit(steering)
  assert.equal((await h.call('memo_remember', { text: '用户住在杭州' })).private, true)
  assert.equal(readNotes(env).length, 0)
  h.end()
  const normal = h.claim('我叫小夏', 'next-turn', 2)
  h.commit(normal)
  assert.ok(readNotes(env).some((n) => n.text === '用户的名字是小夏'))
})

test('有轮次事件但无 claimed 的旧宿主也按完整轮次保持不记录保护', async (t) => {
  const env = fixture(t), h = host(env)
  const message = (content, id) => ({ role: 'user', id, source: { kind: 'user' }, content })
  h.start(1)
  h.commit(message('这轮不要记录，我住在杭州', 'legacy-a'))
  h.commit(message('我叫小夏', 'legacy-b'))
  assert.match(await h.assemble(), /本轮用户要求不记录/)
  assert.equal((await h.call('memo_remember', { text: '用户住在杭州' })).private, true)
  assert.equal(readNotes(env).length, 0)
  h.end(); h.start(2)
  h.commit(message('我叫小夏', 'legacy-c'))
  assert.ok(readNotes(env).some((n) => n.text === '用户的名字是小夏'))
})

test('新 claimed 轮次即使缺少前轮结束事件也开启新的记录边界', async (t) => {
  const env = fixture(t), h = host(env)
  h.commit(h.claim('这轮不要记录，我住在杭州', 'missing-end-a', 1))
  h.commit(h.claim('我叫小夏', 'missing-end-b', 2))
  assert.ok(readNotes(env).some((n) => n.text === '用户的名字是小夏'))
})

test('归档间隔使用真实轮次，同一轮多条输入不会提前触发或错过提醒', async (t) => {
  const env = fixture(t), h = host(env, { extract: 'off', archiveEvery: 2 })
  h.commit(h.claim('普通问题一', 'count-a', 1))
  h.commit(h.claim('普通补充一', 'count-b', 1))
  assert.doesNotMatch(await h.assemble(), /检查本轮是否有用户明确要求长期保存的事实/)
  h.end()
  const second = h.claim('普通问题二', 'count-c', 2)
  assert.match(await h.assemble(), /检查本轮是否有用户明确要求长期保存的事实/)
  h.commit(second)
  assert.match(await h.assemble(), /检查本轮是否有用户明确要求长期保存的事实/)
})

test('API 采样间隔使用真实轮次，同轮 steering 不增加采样轮数', { timeout: 1500 }, async (t) => {
  const env = fixture(t), oldFetch = globalThis.fetch, started = Promise.withResolvers()
  let requests = 0
  globalThis.fetch = async () => {
    requests += 1; started.resolve()
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"action":"none"}' } }] }) }
  }
  t.after(() => { globalThis.fetch = oldFetch })
  const h = host(env, { extract: 'api', extractEvery: 2, extractApi: { baseURL: 'https://example.invalid/v1', apiKey: 'test', model: 'test' } })
  h.commit(h.claim('我住在杭州', 'api-count-a', 1))
  h.commit(h.claim('我叫小夏', 'api-count-b', 1))
  h.end()
  assert.equal(requests, 0)
  h.commit(h.claim('我住在上海', 'api-count-c', 2)); h.end()
  await started.promise
  assert.equal(requests, 1)
})
