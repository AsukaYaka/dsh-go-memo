import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { rebuild, catalog } from '../dsh-go-memo/lib/db.js'
import { apply } from '../dsh-go-memo/lib/index.js'
import { createServer } from '../dsh-go-memo/lib/mcp-server.mjs'
import { loadConfig } from '../dsh-go-memo/lib/config.js'
import { captureFacts } from '../dsh-go-memo/lib/memory.mjs'
import { buildMemoryContext } from '../dsh-go-memo/lib/recall.mjs'
import { acquireFileLock, parseNoteLines } from '../dsh-go-memo/lib/integrity.mjs'
import { addNote, memoFile, readNotes, readLastInject, recordInject, setDeleted, updateNote } from '../dsh-go-memo/lib/store.js'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-reliability-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const env = { ...process.env, DSH_HOME: home }
  return { env, cfg: { ...loadConfig({}, env), semantic: 'off', minQueryChars: 1 } }
}
function host(env) {
  const previous = process.env.DSH_HOME, events = {}, tools = new Map()
  process.env.DSH_HOME = env.DSH_HOME
  try {
    apply({ on: (k, fn) => { events[k] = fn }, tools: { register: (d) => tools.set(d.name, d) } }, { semantic: 'off' })
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
  return {
    user: (sid, text) => events['session/event']({ id: sid }, { type: 'user/message', data: { source: { kind: 'user' }, content: text } }),
    call: (sid, tool, args) => tools.get(tool).execute(args, { session: { id: sid } }),
    assemble: (sid) => events['system-prompt/assemble']({ contexts: [] }, { session: { id: sid } }, () => {}),
  }
}
const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

test('刚用过的记忆在下轮仍满足相同召回门槛', async (t) => {
  const f = fixture(t)
  const note = addNote({ text: '团子是用户的猫' }, f.env)
  const first = await buildMemoryContext({ ...f, prompt: '团子' })
  assert.ok(first.entries.some((e) => e.id === note.id))
  recordInject([note.id], f.env)
  const again = await buildMemoryContext({ ...f, prompt: '团子' })
  assert.ok(again.entries.some((e) => e.id === note.id))
  assert.equal(again.entries[0].score, first.entries[0].score)
})

test('未启用过期设置时，长期事实不会因写入年份久远掉出召回', async (t) => {
  const f = fixture(t)
  addNote({ text: '团子是用户的猫' }, f.env)
  const file = memoFile('notes.jsonl', f.env), notes = readNotes(f.env)
  notes[0].ts = Date.UTC(2010, 0, 1)
  fs.writeFileSync(file, JSON.stringify(notes[0]) + '\n')
  assert.equal((await buildMemoryContext({ ...f, prompt: '团子' })).entries.length, 1)
})

test('模糊提问和客套话不会仅凭用户、怎么、什么等词返回不相关记忆', async (t) => {
  const f = fixture(t)
  for (const text of ['用户今天解决了一个问题', '用户喜欢喝咖啡', '用户的项目需要先备份']) addNote({ text }, f.env)
  for (const prompt of ['用户想知道怎么回事', '我应该怎么做', '是什么东西', '好的谢谢']) {
    const result = await buildMemoryContext({ ...f, prompt })
    assert.equal(result.entries.length, 0, prompt)
  }
})

test('不把点餐、叫人、住院、过去偏好和无问号的疑问当作个人档案', () => {
  for (const prompt of ['我叫个外卖', '我叫他小王', '我叫你先备份', '我住院了', '我喜欢过喝咖啡', '我喜欢什么水果', '我喜欢咖啡还是茶', 'I like what you suggested', 'I live in London sometimes']) {
    assert.deepEqual(captureFacts(prompt), [], prompt)
  }
  assert.equal(captureFacts('我叫小夏')[0].text, '用户的名字是小夏')
  assert.equal(captureFacts('我不喜欢香菜')[0].text, '用户不喜欢香菜')
})

test('本轮拒绝记录在工具层生效，会话之间隔离；下一轮可恢复保存', async (t) => {
  const f = fixture(t), h = host(f.env)
  const old = addNote({ text: '用户的猫叫团子' }, f.env)
  h.user('private', '这轮不要记录，我的猫叫雪球')
  assert.equal((await h.call('private', 'memo_remember', { text: '用户的猫叫雪球' })).ok, false)
  assert.equal((await h.call('private', 'memo_update', { id: old.id, text: '用户的猫叫雪球' })).ok, false)
  h.user('other', '普通问题')
  assert.equal((await h.call('other', 'memo_remember', { text: '用户喜欢茶' })).ok, true)
  assert.equal((await h.call('private', 'memo_forget', { id: old.id })).ok, true, '仍允许用户遗忘已有事实')
  assert.equal((await h.call('private', 'memo_forget', { id: old.id, restore: true })).ok, false)
  h.user('private', '记住我的猫叫雪球')
  assert.equal((await h.call('private', 'memo_remember', { text: '用户的猫叫雪球' })).ok, true)
})

test('外部 MCP 当前问题中的拒绝记录生效，独立连接不受影响', async (t) => {
  const f = fixture(t), a = createServer(f.env), b = createServer(f.env)
  const context = await a(call(1, 'memo_context', { query: '这轮别记，我养了一只猫' }))
  assert.match(context.result.content[0].text, /不要.*保存|不记录/)
  assert.equal((await a(call(2, 'memo_remember', { text: '用户养了一只猫' }))).result.isError, true)
  assert.equal((await b(call(3, 'memo_remember', { text: '用户喜欢无糖咖啡' }))).result.isError, undefined)
  await a(call(4, 'memo_context', { query: '正常问题' }))
  assert.equal((await a(call(5, 'memo_remember', { text: '用户喜欢茶' }))).result.isError, undefined)
})

test('索引不可写不改变记忆提交结果，也不重复写入 force 记录', (t) => {
  const f = fixture(t)
  fs.mkdirSync(memoFile('INDEX.md', f.env), { recursive: true })
  let note
  assert.doesNotThrow(() => { note = addNote({ text: '应该只提交一次', force: true }, f.env) })
  assert.ok(note?.id)
  assert.equal(readNotes(f.env).length, 1)
  const result = updateNote(note.id, { text: '更新也只提交一次' }, f.env)
  assert.ok(result?.note?.id)
  assert.equal(readNotes(f.env).length, 2)
})

test('重写好行时保留损坏行原文，长坏行的隔离内容不被摘要截断', (t) => {
  const f = fixture(t)
  const note = addNote({ text: '完好的记录' }, f.env)
  const broken = '{"text":"' + '可抢救的内容'.repeat(150)
  fs.appendFileSync(memoFile('notes.jsonl', f.env), broken + '\n')
  assert.equal(parseNoteLines(broken).bad[0].raw, broken)
  assert.ok(setDeleted(note.id, true, f.env))
  assert.ok(fs.readFileSync(memoFile('notes.jsonl', f.env), 'utf8').split('\n').includes(broken))
  assert.ok(fs.readFileSync(memoFile('notes.jsonl.bad', f.env), 'utf8').split('\n').includes(broken))
})

test('最后一行没有换行符时，新增记录仍是独立且完整的 JSON 行', (t) => {
  const f = fixture(t)
  addNote({ text: '第一条' }, f.env)
  const file = memoFile('notes.jsonl', f.env)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').trimEnd())
  addNote({ text: '第二条' }, f.env)
  assert.equal(readNotes(f.env).length, 2)
  fs.appendFileSync(file, '{broken')
  addNote({ text: '第三条' }, f.env)
  assert.equal(readNotes(f.env).length, 3)
})

test('超过失效时长但仍活着的写入进程不能被抢锁', async (t) => {
  const f = fixture(t), file = memoFile('test.lock', f.env)
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("ready");setInterval(()=>{},1000)'], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => child.kill('SIGKILL'))
  await once(child.stdout, 'data')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, host: os.hostname(), at: Date.now() - 60000 }))
  assert.throws(() => acquireFileLock(file, { timeoutMs: 80, retryMs: 10 }), { code: 'LOCK_TIMEOUT' })
})

test('重建索引失败不清空可用缓存，修改主题后无需手动删除数据库', (t) => {
  const f = fixture(t)
  const note = addNote({ text: '接口规范要求写清版本号', tags: ['接口'] }, f.env)
  rebuild(f.env)
  const source = memoFile('notes.jsonl', f.env), valid = fs.readFileSync(source, 'utf8')
  fs.appendFileSync(source, JSON.stringify(note) + '\n') // duplicate primary key
  assert.throws(() => rebuild(f.env, { force: true }))
  const db = new DatabaseSync(memoFile('index.sqlite', f.env))
  try { assert.equal(db.prepare('select count(*) as n from notes').get().n, 1) } finally { db.close() }
  fs.writeFileSync(source, valid)
  fs.writeFileSync(memoFile('topics.json', f.env), JSON.stringify({ topics: [{ id: 'api', title: '接口', tags: ['接口'], groups: {} }] }))
  assert.equal(catalog(f.env).find((c) => c.id === 'api')?.count, 1)
})

test('过期设置也应用于核心偏好，默认仍支持两字问题', async (t) => {
  const f = fixture(t)
  const note = addNote({ text: '用户的名字是小夏', memory: { key: 'user.name', category: 'profile' } }, f.env)
  fs.writeFileSync(memoFile('notes.jsonl', f.env), JSON.stringify({ ...note, ts: Date.now() - 50 * 86400000 }) + '\n')
  assert.equal((await buildMemoryContext({ ...f, cfg: { ...f.cfg, expireDays: 30 }, prompt: '名字' })).entries.length, 0)
  addNote({ text: '团子是用户的猫' }, f.env)
  const cfg = { ...loadConfig({}, f.env), semantic: 'off' }
  assert.ok((await buildMemoryContext({ env: f.env, cfg, prompt: '团子' })).entries.some((e) => e.text.includes('团子')))
})

test('释放锁不删除被替换的锁文件', (t) => {
  const f = fixture(t), file = memoFile('replace.lock', f.env)
  const release = acquireFileLock(file)
  const replacement = JSON.stringify({ pid: 99999, at: Date.now(), token: 'another-owner' })
  fs.writeFileSync(file, replacement)
  release()
  assert.equal(fs.readFileSync(file, 'utf8'), replacement)
})

test('无法建立文件锁时不绕过锁写入，也不会无限循环', (t) => {
  const f = fixture(t)
  fs.mkdirSync(memoFile('notes.jsonl.lock', f.env), { recursive: true })
  assert.equal(addNote({ text: '这次不能写入' }, f.env), null)
  assert.equal(fs.existsSync(memoFile('notes.jsonl', f.env)), false)
})

test('不记录的用户问题不写入召回快照，也不作为下一轮追问的保存上文', async (t) => {
  const f = fixture(t), h = host(f.env)
  h.user('s', '这轮不要记录，临时材料叫蓝色玫瑰')
  await h.assemble('s')
  assert.equal(readLastInject(f.env, 's').query, '')
  h.user('s', '那个呢')
  await h.assemble('s')
  assert.equal(readLastInject(f.env, 's').contextQuery, undefined)
})
