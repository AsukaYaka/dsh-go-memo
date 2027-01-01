// Environment-free stdio entry registered through DSH Go's native MCP bridge.
// No npm dependencies, no network listener, and absolutely no stdout logging.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { registerTools } from './tools.js'
import { loadConfig } from './config.js'
import { MEMORY_POLICY, isPrivateMessage } from './memory.mjs'
import { setEventSources } from './store.js'

const ALLOWED = new Set(['memo_context', 'memo_remember', 'memo_search', 'memo_get', 'memo_update', 'memo_forget', 'memo_list'])
const READ_ONLY = new Set(['memo_search', 'memo_get', 'memo_list'])
const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18']
const LIMIT = 256 * 1024
const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

function validate(value, schema, depth = 0) {
  if (depth > 8) return false
  if (schema.enum && !schema.enum.includes(value)) return false
  if (schema.type === 'string') return typeof value === 'string' && value.length <= 10000
  if (schema.type === 'number' || schema.type === 'integer') return typeof value === 'number' && Number.isFinite(value) && (schema.type !== 'integer' || Number.isInteger(value))
  if (schema.type === 'boolean') return typeof value === 'boolean'
  if (schema.type === 'array') return Array.isArray(value) && value.length <= 100 && value.every((v) => validate(v, schema.items || {}, depth + 1))
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    if ((schema.required || []).some((k) => !Object.hasOwn(value, k))) return false
    return Object.entries(value).every(([key, val]) => schema.properties?.[key] ? validate(val, schema.properties[key], depth + 1) : schema.additionalProperties !== false)
  }
  return true
}

export function createServer(env = process.env) {
  const definitions = new Map()
  // Scoped to this stdio client, never shared across independent connections.
  // memo_context starts a turn; the client must send the actual current query.
  let privateTurn = false
  const config = () => {
    const cfg = loadConfig({}, env)
    setEventSources(cfg.eventSources)
    return cfg
  }
  registerTools({ register: (d) => { if (ALLOWED.has(d.name)) definitions.set(d.name, d) } }, {
    env, config, session: () => '', warn: () => {},
    onContext: (query) => { privateTurn = isPrivateMessage(query) },
    canRecord: () => !privateTurn,
  })
  return async (request) => {
    const id = request?.id ?? null
    const error = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
    if (!request || Array.isArray(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') return error(-32600, 'Invalid Request')
    if (!Object.hasOwn(request, 'id')) return null
    if (typeof id !== 'string' && typeof id !== 'number') return error(-32600, 'Invalid id')
    const params = request.params || {}
    let result
    switch (request.method) {
      case 'initialize':
        result = {
          protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'dsh-go-memo', version: VERSION },
          instructions: '每轮处理用户请求前先调用 memo_context，query 使用当前用户问题原文，不要改写或补充事实。智能记忆模式会即时保存其中明确的事实。按 memo_context 返回的当前设置决定是否自动保存。' + (['auto', 'host'].includes(config().extract) ? MEMORY_POLICY : '自动记忆已关闭，仅在用户明确要求时保存。'),
        }
        break
      case 'ping': result = {}; break
      case 'tools/list':
        result = { tools: [...definitions.values()].map((d) => ({
          name: d.name, description: d.description, inputSchema: d.parameters,
          annotations: { readOnlyHint: READ_ONLY.has(d.name), destructiveHint: ['memo_forget', 'memo_update'].includes(d.name), openWorldHint: false },
        })) }
        break
      case 'tools/call': {
        const def = definitions.get(params.name)
        if (!def) return error(-32602, 'Unknown tool')
        const args = params.arguments ?? {}
        if (!validate(args, def.parameters)) return error(-32602, '参数格式不正确，请按工具说明填写。')
        try {
          const value = await def.execute(args)
          result = { content: [{ type: 'text', text: String(value?.summary || JSON.stringify(value)) }], ...(value?.ok === false || value?.error ? { isError: true } : {}) }
        } catch {
          result = { isError: true, content: [{ type: 'text', text: '记忆操作未完成，请稍后重试或在记忆本面板检查状态。' }] }
        }
        break
      }
      default: return error(-32601, 'Method not found')
    }
    return { jsonrpc: '2.0', id, result }
  }
}

export function serve(input = process.stdin, output = process.stdout, env = process.env) {
  const dispatch = createServer(env)
  let buffer = Buffer.alloc(0), chain = Promise.resolve(), queued = 0, discarding = false
  const send = (data) => { if (data) output.write(JSON.stringify(data) + '\n') }
  const malformed = () => send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid or oversized JSON' } })
  input.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
    let end
    while ((end = buffer.indexOf(10)) >= 0) {
      const line = buffer.subarray(0, end)
      buffer = buffer.subarray(end + 1)
      if (discarding) { discarding = false; continue }
      if (line.length > LIMIT) { malformed(); continue }
      if (!line.toString('utf8').trim()) continue
      let request
      try { request = JSON.parse(line.toString('utf8')) } catch { malformed(); continue }
      if (queued >= 32) {
        if (Object.hasOwn(request || {}, 'id')) send({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Too many pending requests' } })
        continue
      }
      queued += 1
      chain = chain.then(() => dispatch(request)).then(send).catch(() => {
        if (Object.hasOwn(request || {}, 'id')) send({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'Internal error' } })
      }).finally(() => { queued -= 1 })
    }
    if (buffer.length > LIMIT) { buffer = Buffer.alloc(0); discarding = true; malformed() }
  })
  input.on('end', () => { if (buffer.length && !discarding) malformed() })
  return () => chain
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) serve()
