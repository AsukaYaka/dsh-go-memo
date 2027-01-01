// DSH lifecycle integration. Storage, capture, recall and UI remain independent.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { memoRoot, memoFile, recordInject, writeLastInject, setEventSources } from './store.js'
import { buildMemoryContext, isFollowUpPrompt } from './recall.mjs'
import { captureUserMemory, MEMORY_POLICY, PRIVATE_TURN_POLICY, isPrivateMessage } from './memory.mjs'
import { maybeExtract, rulePass } from './extractor.mjs'
import { registerTools } from './tools.js'
import { loadConfig } from './config.js'
import { installPanel } from './panel.js'

export const name = 'dsh-memo'
export const inject = ['tools']
const CONTEXT_NAMES = new Set(['dsh-memo', 'dsh-memo:policy', 'dsh-memo:extract-host', 'dsh-memo:nudge'])
export { DEFAULTS } from './config.js'
export { isFollowUpPrompt, pickPinnedNotes, renderPinnedBlock, PINNED_MAX, PINNED_TEXT_BUDGET, MEMORY_NATURAL_HINT } from './recall.mjs'

function extractText(content) {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text' || typeof p?.text === 'string').map((p) => p.text || '').join('\n').trim()
  return typeof content?.text === 'string' ? content.text.trim() : ''
}
function sessionIdOf(session) {
  if (typeof session === 'string') return session
  return [session?.id, session?.sessionId, session?.key, session?.header?.id, session?.header?.sessionId, session?.meta?.id].find((s) => typeof s === 'string' && s) || ''
}
function sourceVersion(env) {
  try {
    const s = fs.statSync(memoFile('notes.jsonl', env), { bigint: true })
    return String(s.ino) + ':' + s.size + ':' + s.mtimeNs + ':' + s.ctimeNs
  } catch { return 'missing' }
}

export function apply(ctx, liveConfig = {}) {
  const env = { ...process.env }
  const warn = (m) => { try { ctx.logger?.warn?.('dsh-memo: ' + m) } catch {} }
  const getConfig = () => {
    const cfg = loadConfig(liveConfig, env)
    setEventSources(cfg.eventSources)
    return cfg
  }
  const states = new Map(), subscriptions = new Map()
  let disposed = false
  const stateOf = (sid) => {
    const key = sid || '__default'
    let st = states.get(key)
    if (!st) {
      st = { sid: sid || '', prompt: '', previous: '', reply: '', turns: 0, turnNo: 0, generation: 0, extracted: -1, resultKey: '', recall: null, saved: [] }
      states.set(key, st)
    }
    // Bound idle session bookkeeping. In-flight assemblies keep their own state.
    states.delete(key); states.set(key, st)
    if (states.size > 64) {
      const idle = [...states].find(([id, s]) => id !== key && s.finished)
      states.delete(idle ? idle[0] : states.keys().next().value)
    }
    return st
  }
  const noteFile = (sid) => path.join(memoRoot(env), 'turn-notes-' + createHash('sha1').update(sid).digest('hex').slice(0, 16) + '.json')
  const readNotes = (sid) => {
    try {
      const result = JSON.parse(fs.readFileSync(noteFile(sid), 'utf8'))
      return result && typeof result === 'object' && !Array.isArray(result) ? result : {}
    } catch { return {} }
  }
  const turnNote = (st, result) => {
    if (!st.sid || !(st.turnNo || st.turns)) return
    let label = ''
    if (result?.entries?.length) {
      // One readable tag, with source labels excluded, fits the app's 16 chars.
      const { entries } = result
      const first = entries[0]
      let short = first.text
      try {
        const raw = fs.readFileSync(memoFile('notes.jsonl', env), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return {} } }).find((n) => n.id === first.id)
        const sources = new Set(getConfig().eventSources)
        short = raw?.aliases?.find(Boolean) || raw?.tags?.find((t) => !sources.has(t)) || short
      } catch {}
      label = '记忆本：用了' + entries.length + '条' + (short ? '·' + short : '')
    } else if (st.saved.length) label = '记忆本：记住了' + st.saved.length + '条'
    if (!label) return
    try {
      const notes = readNotes(st.sid)
      notes[String(st.turnNo || st.turns)] = { text: [...label].slice(0, 16).join(''), tone: 'info' }
      const keys = Object.keys(notes).sort((a, b) => Number(a) - Number(b))
      for (const key of keys.slice(0, Math.max(0, keys.length - 64))) delete notes[key]
      const file = noteFile(st.sid), tmp = file + '.tmp.' + process.pid
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(notes) + '\n', { mode: 0o600 })
      fs.renameSync(tmp, file)
      for (const emit of subscriptions.get(st.sid) || []) { try { emit(notes) } catch {} }
    } catch (error) { warn('回合状态保存失败：' + error.message) }
  }
  const extractTurn = (st) => {
    const cfg = getConfig(), generation = st.generation
    if (disposed || cfg.enabled === false || cfg.extract !== 'api' || st.private || st.admitted === false || !st.prompt || st.extracted === generation) return
    st.extracted = generation
    // No transcript is sent unless API extraction was explicitly configured.
    maybeExtract({ prompt: st.prompt, reply: st.reply, turn: st.turnNo || st.turns, session: st.sid, env, cfg,
      isCurrent: () => {
        const current = getConfig()
        return !disposed && current.enabled !== false && current.extract === 'api'
          && JSON.stringify(current.extractApi) === JSON.stringify(cfg.extractApi)
      },
    })
      .catch((e) => warn('提取暂未完成：' + e.message))
  }

  try {
    registerTools(ctx.tools, {
      env, warn, config: getConfig,
      session: (runtime) => sessionIdOf(runtime?.session || runtime?.agent?.session),
      canRecord: (runtime) => {
        const sid = sessionIdOf(runtime?.session || runtime?.agent?.session)
        return states.get(sid || '__default')?.private !== true
      },
    })
  } catch (e) { warn('工具注册失败：' + e.message) }

  // DSH claims inbox input before assembling a request, but only commits its
  // user/message afterwards. Prepare recall/privacy at claim time; saving still
  // waits for admission so rejected or cancelled input never becomes memory.
  const preparePrompt = (st, text, messageId = '') => {
    extractTurn(st) // fallback for older hosts which omit turn/end
    if (st.prompt && st.admitted !== false && !st.private && !isFollowUpPrompt(st.prompt) && st.prompt.length >= 6) st.previous = st.prompt
    st.prompt = text; st.reply = ''; st.generation += 1
    st.recall = null; st.resultKey = ''; st.recordedKey = ''; st.finished = false
    st.private = isPrivateMessage(text) || st.privacyTurn > 0 && st.turnPrivate; st.admitted = false; st.saved = []
    st.pending = new Map(messageId ? [[messageId, text]] : []); st.pendingTurn = 0
    if (st.private) st.previous = ''
  }
  try {
    ctx.on('agent/inbox/claimed', (event) => {
      if (disposed || event?.message?.source?.kind !== 'user') return
      const sid = sessionIdOf(event.agent?.session || event.agent)
      const text = extractText(event.message.content)
      if (!sid || !text) return
      const st = stateOf(sid), id = String(event.message.id || ''), turn = Number(event.turn)
      if (Number.isFinite(turn) && turn > 0) {
        if (st.privacyTurn !== turn) st.turnPrivate = false
        st.privacyTurn = turn
        st.turnPrivate ||= isPrivateMessage(text)
      }
      // Several user messages may be claimed for one request. The complete
      // batch supplies recall, and a private message protects that whole batch.
      if (!st.finished && st.admitted === false && st.pending?.size && Number.isFinite(turn) && st.pendingTurn === turn) {
        if (st.pending.get(id) !== text) {
          st.pending.set(id, text)
          st.prompt = [...st.pending.values()].join('\n')
          st.private ||= isPrivateMessage(text)
          if (st.private) st.previous = ''
          st.generation += 1; st.recall = null; st.resultKey = ''; st.recordedKey = ''
        }
      } else preparePrompt(st, text, id)
      if (Number.isFinite(turn) && turn > 0) { st.turnNo = Math.floor(turn); st.pendingTurn = turn }
    })
  } catch (e) { warn('当前输入监听不可用：' + e.message) }

  ctx.on('session/event', (session, event) => {
    if (disposed || !event) return
    try {
      const sid = sessionIdOf(session), st = stateOf(sid)
      if (event.type === 'turn/start') {
        const n = Number(event.data?.turn ?? event.turn)
        if (Number.isFinite(n) && n > 0) {
          st.turnNo = Math.floor(n)
          if (st.privacyTurn !== n) st.turnPrivate = false
          st.privacyTurn = n
        }
      } else if (event.type === 'assistant/message') {
        st.reply = extractText(event.data?.message?.content ?? event.data?.content).slice(0, 4000)
      } else if (event.type === 'turn/end') {
        extractTurn(st)
        st.finished = true; st.privacyTurn = 0; st.turnPrivate = false
      } else if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
        const text = extractText(event.data?.content)
        if (!text) return
        const id = String(event.data?.id || ''), claimedPrivate = st.admitted === false && st.private
        if (!id || !st.pending?.has(id)) preparePrompt(st, text)
        else st.pending.delete(id)
        st.private ||= claimedPrivate || isPrivateMessage(text)
        if (st.privacyTurn > 0) st.turnPrivate ||= st.private
        if (st.private) st.previous = ''
        st.admitted = true; st.turns += 1
        const saved = st.private ? [] : captureUserMemory(text, { env, cfg: getConfig(), session: sid })
        st.saved.push(...saved)
        if (saved.length) turnNote(st)
      }
    } catch (e) { warn('处理对话事件失败：' + e.message) }
  })

  ctx.on('system-prompt/assemble', async (assembly, host, next) => {
    try {
      if (!Array.isArray(assembly?.contexts)) return next()
      // Hosts may reuse an assembly between tool steps. Rebuild our contexts so
      // corrections, forgetting and changed settings cannot leave stale text.
      for (let i = assembly.contexts.length - 1; i >= 0; i -= 1) {
        if (CONTEXT_NAMES.has(assembly.contexts[i]?.name)) assembly.contexts.splice(i, 1)
      }
      const cfg = getConfig()
      if (disposed || cfg.enabled === false) return next()
      const sid = sessionIdOf(host?.agent?.session || host?.session)
      // An explicit unknown session must never borrow another session's prompt.
      const st = states.get(sid || '__default')
      if (!st?.prompt) return next()
      const generation = st.generation
      const attach = (name, text) => {
        if (!text) return
        const existing = assembly.contexts.find((c) => c.name === name)
        if (existing) existing.text = text
        else assembly.contexts.push({ name, text })
      }
      const pending = []
      const stage = (name, text) => pending.push({ name, text })
      // The model gets the policy in this turn, including the last turn of a chat.
      if (cfg.extract === 'auto' || cfg.extract === 'host') {
        stage('dsh-memo:policy', st.private ? PRIVATE_TURN_POLICY : MEMORY_POLICY)
      }
      if (cfg.extract === 'host' && !st.private && rulePass(st.prompt).ok) {
        stage('dsh-memo:extract-host', '本轮可能值得长期记住：' + JSON.stringify(st.prompt.slice(0, 300)) + '。只保存用户已确认、可独立理解的事实；已记过则不重复，纠正则更新。')
      }
      const turnCount = st.turnNo || st.turns + (st.admitted === false ? 1 : 0)
      if (cfg.extract === 'off' && cfg.archiveEvery > 0 && turnCount > 0 && turnCount % cfg.archiveEvery === 0 && !st.private) {
        stage('dsh-memo:nudge', '检查本轮是否有用户明确要求长期保存的事实；有则用记忆工具保存，没有就忽略。')
      }
      const key = generation + ':' + sourceVersion(env) + ':' + JSON.stringify({ ...cfg, extractApi: undefined })
      if (st.resultKey !== key) {
        st.resultKey = key
        st.recall = buildMemoryContext({ prompt: st.prompt, previous: st.previous, cfg, env })
      }
      const result = await st.recall
      // A new user turn, or a disabled setting, invalidates work already awaiting
      // the local model. Never attach an old query to the new turn.
      const current = getConfig()
      if (disposed || st.generation !== generation || current.enabled === false || current.autoInject === false && cfg.autoInject !== false) return next()
      if (JSON.stringify({ ...current, extractApi: undefined }) !== JSON.stringify({ ...cfg, extractApi: undefined })) return next()
      for (const item of pending) attach(item.name, item.text)
      attach('dsh-memo', result.text)
      if (st.recordedKey !== key) {
        st.recordedKey = key
        const { text, entries, ...meta } = result
        writeLastInject({ ts: Date.now(), sessionId: sid, query: st.private ? '' : st.prompt.slice(0, 100), ...meta, injected: entries }, env)
        if (entries.length) recordInject(entries.map((e) => e.id), env)
        turnNote(st, result)
      }
    } catch (e) { warn('记忆补充暂不可用：' + e.message) }
    return next()
  })

  try {
    ctx.on?.('dispose', () => { disposed = true; states.clear(); subscriptions.clear() })
    ctx.inject?.(['dshGo'], (scoped) => {
      const bridge = { state: 'unsupported' }
      const stop = installPanel(scoped, { bridge })
      let stopMcp
      try {
        if (typeof scoped.dshGo?.mcpServer === 'function') {
          stopMcp = scoped.dshGo.mcpServer('memory', {
            name: 'memo', args: [fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))],
            // Keep discovery while paused so an external client can still
            // forget existing data. Each tool enforces the current settings.
          })
          bridge.state = 'ready'
        }
      } catch (e) {
        bridge.state = 'error'
        warn('扩展会话接入失败：' + e.message)
      }
      try {
        scoped.dshGo?.turnNote?.('used', (scope, emit) => {
          const sid = String(scope?.sessionId || '')
          if (!sid) return () => {}
          const subs = subscriptions.get(sid) || new Set()
          subscriptions.set(sid, subs); subs.add(emit); emit(readNotes(sid))
          return () => { subs.delete(emit); if (!subs.size) subscriptions.delete(sid) }
        })
      } catch (e) { warn('回合状态暂不可用：' + e.message) }
      scoped.on?.('dispose', () => { stop?.(); stopMcp?.() })
      return stop
    })
  } catch (e) { warn('原生面板未能加载：' + e.message) }
}
