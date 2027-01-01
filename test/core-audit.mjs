import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { link } from '../dsh-go-memo/lib/db.js'
import { loadConfig } from '../dsh-go-memo/lib/config.js'
import { captureFacts, captureUserMemory, hasSecret, rememberFact } from '../dsh-go-memo/lib/memory.mjs'
import { buildMemoryContext, coreNotes } from '../dsh-go-memo/lib/recall.mjs'
import { addNote, readNotes, isLiveNote, updateNote, pinNote } from '../dsh-go-memo/lib/store.js'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-core-audit-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const env = { ...process.env, DSH_HOME: home }
  return { env, cfg: { ...loadConfig({}, env), semantic: 'off' }, live: () => readNotes(env).filter(isLiveNote) }
}

test('中文密钥、令牌和英文简写凭据不进入自动或工具记忆', (t) => {
  const f = fixture(t)
  for (const text of [
    '记住我的 token 是 example-credential-12345',
    '记住我的密钥是 example-credential-12345',
    '记住我的 API 令牌是 example-credential-12345',
    '记住我的 secret = example-credential-12345',
    '记住 client_secret: example-credential-12345',
    '记住 refresh_token=example-credential-12345',
    '记住 Authorization: Bearer example-credential-12345',
  ]) {
    assert.equal(hasSecret(text), true, text)
    assert.deepEqual(captureFacts(text), [], text)
    assert.equal(rememberFact({ text }, f.env), null, text)
  }
  assert.equal(f.live().length, 0)
  assert.equal(hasSecret('用户希望减少 token 消耗'), false)
  assert.equal(hasSecret('用户使用 tokenizers 分词器'), false)
})

test('旧库同一属性有多个值时，重复确认当前值也原子取代所有冲突版本', (t) => {
  const f = fixture(t)
  const previous = ['用户住在杭州', '用户住在上海', '用户住在南京'].map((text) => addNote({ text }, f.env))
  const unrelated = addNote({ text: '用户的猫叫团子' }, f.env)
  const result = rememberFact({ text: '用户住在上海' }, f.env)
  assert.ok(result?.id)
  assert.equal(result.duplicate, undefined)
  assert.deepEqual(f.live().map((n) => n.text).sort(), ['用户住在上海', unrelated.text].sort())
  for (const note of previous) assert.equal(readNotes(f.env).find((n) => n.id === note.id).supersededBy, result.id)
  assert.equal(result.memory.key, 'user.home')
})

test('旧库多个冲突值更新为新值，只保留一个有效版本', (t) => {
  const f = fixture(t)
  for (const text of ['用户的名字是小夏', '用户的名字是小秋']) addNote({ text }, f.env)
  rememberFact({ text: '用户的名字是小冬' }, f.env)
  assert.deepEqual(f.live().map((n) => n.text), ['用户的名字是小冬'])
  assert.equal(readNotes(f.env).filter((n) => n.supersededBy).length, 2)
})

test('重复确认旧记忆会补充属性，随后真正重复不会继续写版本', (t) => {
  const f = fixture(t)
  addNote({ text: '用户住在杭州' }, f.env)
  assert.equal(rememberFact({ text: '用户住在杭州' }, f.env).memory.key, 'user.home')
  const count = readNotes(f.env).length
  assert.equal(rememberFact({ text: '用户住在杭州' }, f.env).duplicate, true)
  assert.equal(readNotes(f.env).length, count)
})

test('编辑改变事实主体后，不会被原属性的下一次更新抹掉', (t) => {
  const f = fixture(t)
  const name = rememberFact({ text: '用户的名字是小夏' }, f.env)
  const cat = updateNote(name.id, { text: '用户的猫叫团子' }, f.env).note
  assert.equal(cat.memory, undefined)
  rememberFact({ text: '用户的名字是小秋' }, f.env)
  assert.ok(f.live().some((n) => n.id === cat.id))
  assert.ok(f.live().some((n) => n.text === '用户的名字是小秋'))
})

test('编辑为同一属性仍保留分类，中文语言偏好的标准正文可继续更新', (t) => {
  const f = fixture(t)
  const old = rememberFact({ text: '用户住在杭州' }, f.env)
  const changed = updateNote(old.id, { text: '用户住在上海' }, f.env).note
  assert.equal(changed.memory.key, 'user.home')
  captureUserMemory('以后用中文回答', f)
  captureUserMemory('以后用英文回答', f)
  assert.deepEqual(f.live().filter((n) => n.memory?.key === 'preference.reply-language').map((n) => n.text), ['用户希望用英文回答'])
})

test('新爱好不会挤掉跨对话所需的姓名、居住地和回复语言', async (t) => {
  const f = fixture(t)
  for (const text of ['我叫小夏', '我住在杭州', '以后用英文回答', '我喜欢咖啡', '我喜欢苹果', '我喜欢跑步']) captureUserMemory(text, f)
  const result = await buildMemoryContext({ ...f, prompt: '帮我安排周末活动' })
  assert.match(result.text, /小夏/)
  assert.match(result.text, /杭州/)
  assert.match(result.text, /英文回答/)
  assert.equal(result.entries.filter((n) => n.pinned).length, 3)
  assert.ok(result.text.length <= f.cfg.injectBudget)
})

test('旧档案无需迁移即可作为核心背景，显式常驻仍然优先', (t) => {
  const f = fixture(t)
  addNote({ text: '用户的名字是小夏' }, f.env)
  addNote({ text: '用户住在杭州' }, f.env)
  const pinned = addNote({ text: '用户希望大改前先做备份' }, f.env)
  pinNote(pinned.id, true, f.env)
  const picked = coreNotes(readNotes(f.env))
  assert.equal(picked[0].id, pinned.id)
  assert.ok(picked.some((n) => n.text.includes('小夏')))
  assert.ok(picked.some((n) => n.text.includes('杭州')))
})

test('边追加和整库导入共享写锁，不拿到锁时不会绕过保护追加', (t) => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.env.DSH_HOME, 'memo', 'notes.jsonl.lock'), { recursive: true })
  assert.equal(link('a', 'b', 'depends', '', f.env), null)
  assert.equal(fs.existsSync(path.join(f.env.DSH_HOME, 'memo', 'edges.jsonl')), false)
})

test('图谱边的最后一行没有换行时仍能完整追加和判重', (t) => {
  const f = fixture(t)
  assert.ok(link('a', 'b', 'depends', '', f.env))
  const file = path.join(f.env.DSH_HOME, 'memo', 'edges.jsonl')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').trimEnd())
  assert.ok(link('b', 'c', 'refines', '', f.env))
  assert.equal(link('b', 'c', 'refines', '', f.env).duplicate, true)
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).length, 2)
})

test('多个进程同时建立同一条图谱边不会重复写入', async (t) => {
  const f = fixture(t)
  const source = 'import { link } from ' + JSON.stringify(new URL('../dsh-go-memo/lib/db.js', import.meta.url).href) + '; for (let i = 0; i < 10; i++) { if (!link("a", "b", "depends", "", process.env)) process.exitCode = 1 }'
  const jobs = Array.from({ length: 3 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], { env: f.env, stdio: 'ignore' })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('edge writer exited with ' + code)))
  }))
  await Promise.all(jobs)
  const file = path.join(f.env.DSH_HOME, 'memo', 'edges.jsonl')
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).length, 1)
})
