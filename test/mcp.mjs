import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer } from '../dsh-go-memo/lib/mcp-server.mjs'
import { saveConfigFile } from '../dsh-go-memo/lib/config.js'
import { readNotes, isLiveNote } from '../dsh-go-memo/lib/store.js'

const serverFile = fileURLToPath(new URL('../dsh-go-memo/lib/mcp-server.mjs', import.meta.url))
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-mcp-'))
  const env = { ...process.env, DSH_HOME: home }
  saveConfigFile({ semantic: 'off' }, env)
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return env
}
const request = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params })
const call = (id, name, args) => request(id, 'tools/call', { name, arguments: args })

test('外部 Agent 可发现记忆工具和使用说明，无需额外配置密钥', async (t) => {
  const dispatch = createServer(fixture(t))
  const init = await dispatch(request(0, 'initialize', { protocolVersion: '2025-06-18' }))
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.match(init.result.instructions, /memo_context/)
  const tools = (await dispatch(request(1, 'tools/list'))).result.tools
  assert.equal(tools.length, 7)
  assert.ok(tools.some((d) => d.name === 'memo_remember'))
  assert.ok(tools.some((d) => d.name === 'memo_context'))
  assert.ok(!tools.some((d) => d.name === 'memo_export'), '不向外部 Agent 暴露任意文件写入')
})

test('两个独立外部会话共享记忆，纠正后只返回当前版本，遗忘后消失', async (t) => {
  const env = fixture(t), first = createServer(env)
  await first(call(1, 'memo_remember', { text: '用户住在杭州' }))
  const second = createServer(env)
  const before = await second(call(2, 'memo_context', { query: '我住在哪里' }))
  assert.match(before.result.content[0].text, /杭州/)
  await second(call(3, 'memo_remember', { text: '用户住在上海' }))
  const oldId = readNotes(env).find((n) => n.text === '用户住在杭州').id
  assert.match((await first(call(30, 'memo_get', { id: oldId }))).result.content[0].text, /用户住在上海/)
  const after = await first(call(4, 'memo_context', { query: '我住在哪里' }))
  assert.match(after.result.content[0].text, /上海/)
  assert.ok(!after.result.content[0].text.includes('杭州'))
  const live = readNotes(env).find(isLiveNote)
  await second(call(5, 'memo_forget', { id: live.id }))
  const forgotten = await first(call(6, 'memo_context', { query: '杭州上海住哪里' }))
  assert.ok(!forgotten.result.content[0].text.includes('用户住在上海'))
  assert.ok(!(await first(call(7, 'memo_get', { id: oldId }))).result.content[0].text.includes('用户住在上海'))
  assert.equal((await first(call(8, 'memo_remember', { text: '用户住在上海' }))).result.isError, true)
  assert.equal((await first(call(9, 'memo_remember', { text: '用户住在上海', restoreForgotten: true }))).result.isError, undefined)
})

test('参数校验、关闭设置和协议错误不会造成写入', async (t) => {
  const env = fixture(t), dispatch = createServer(env)
  for (const args of [{}, { text: 42 }, { text: 'foo', unknown: true }]) {
    const r = await dispatch(call(1, 'memo_remember', args))
    assert.equal(r.error?.code, -32602)
  }
  assert.equal((await dispatch(request(2, 'unknown'))).error.code, -32601)
  assert.equal((await dispatch(call(3, 'memo_export', {}))).error.code, -32602)
  saveConfigFile({ enabled: false }, env)
  assert.equal((await dispatch(call(4, 'memo_remember', { text: '用户喜欢苹果' }))).result.isError, true)
  assert.equal(readNotes(env).length, 0)
  assert.equal(await dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})

test('真实 stdio 子进程按行返回 JSON，错误后可继续，不输出日志污染协议', (t) => {
  const env = fixture(t)
  const messages = [
    JSON.stringify(request(1, 'initialize', { protocolVersion: '2024-11-05' })),
    '{invalid',
    JSON.stringify(call(2, 'memo_remember', { text: '用户喜欢无糖咖啡' })),
    JSON.stringify(call(3, 'memo_context', { query: '早餐喝什么' })),
    JSON.stringify(request(4, 'ping')),
  ].join('\n') + '\n'
  const child = spawnSync(process.execPath, [serverFile], { input: messages, encoding: 'utf8', env, timeout: 15000, maxBuffer: 1024 * 1024 })
  assert.equal(child.status, 0, child.stderr)
  const responses = child.stdout.trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(responses.length, 5)
  assert.ok(responses.some((r) => r.error?.code === -32700))
  assert.match(responses.find((r) => r.id === 3).result.content[0].text, /无糖咖啡/)
  assert.deepEqual(responses.find((r) => r.id === 4).result, {})
})
