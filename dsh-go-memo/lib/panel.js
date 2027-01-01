// Native controller: session state, guarded actions and subscriptions.
import fs from 'node:fs'
import path from 'node:path'
import { nativeView, noteRow } from './native/views.js'
import { snapshot, backupFiles, filterNotes, dateLabel } from './native/data.js'
import { loadConfig, saveConfigFile } from './config.js'
import {
  addNote,
  updateNote,
  setDeleted,
  purgeNote,
  pinNote,
  addTags,
  removeTag,
  mergeTags,
  deleteTag,
  setKind,
  noteKind,
  memoRoot,
  exportDir,
  recordSearch,
  readSearchHistory,
  clearSearchHistory,
  readLastInject,
  verifyNotes,
  notesLockStatus,
  backupStatus,
} from './store.js'
import { semanticStatus, dropSemanticCache, recallSemantic, findSimilarPairs } from './semantic.mjs'
import { embedReady } from './embed.mjs'
import { modelInstallStatus, startModelInstall } from './model-install.mjs'
import { findContradictions } from './contradictions.mjs'
import { readCandidates, acceptCandidate, setCandidateState, readApiTest, runApiTest } from './extractor.mjs'
import { exportBackup, importBackup } from '../scripts/backup-export.mjs'

const PROJECT = 'https://github.com/AsukaYaka/dsh-go-memo'
const BLOCKED = '记忆本总开关已关闭，请到「全部设置」开启'
const splitTags = (value) =>
  [
    ...new Set(
      String(value || '')
        .split(/[,，]/)
        .map((x) => x.trim().slice(0, 12))
        .filter(Boolean),
    ),
  ].slice(0, 8)
const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const fresh = () => ({
  tab: 'see',
  sub: '',
  query: '',
  cat: '',
  src: 'all',
  range: 'all',
  page: 0,
  openId: '',
  edit: false,
  confirm: '',
  notice: '',
  month: '',
  seed: 1,
  candId: '',
  candText: '',
  semanticQuery: '',
  semanticItems: [],
  semanticMessage: '输入一句话后点「按意思找」。',
  duplicateItems: [],
  duplicateMessage: '点击开始检查，使用已有的语义索引查重。',
  dupPair: null,
  conflictKey: '',
  backupFile: '',
  tagFrom: '',
  tagTo: '',
  tagDelete: '',
  bulk: null,
  history: [],
  searchGeneration: 0,
})
const messageText = (scope) =>
  String(
    (typeof scope?.message === 'string' ? scope.message : scope?.message?.text) ?? scope?.text ?? '',
  ).trim()
const toast = (text) => ({ toast: String(text).slice(0, 40) })
const valueOf = (e, key) =>
  e?.value && typeof e.value === 'object' ? (e.value[key] ?? e.value.value) : e?.value

function modelFields() {
  const job = modelInstallStatus(),
    files = embedReady()
  const ready = files && job.state === 'ready',
    running = job.state === 'running'
  return {
    modelMessage:
      running || job.state === 'failed' || ready
        ? String(job.message).slice(0, 1000)
        : files
          ? '模型文件已存在，点击检测并修复以验证运行时。'
          : '未安装本地语义模型，关键词搜索可以照常使用。',
    modelTone: ready ? 'good' : job.state === 'failed' ? 'warn' : 'info',
    modelPercent: Number(job.percent) || 0,
    modelPhase:
      job.state === 'failed'
        ? '安装失败，可重试'
        : {
            prepare: '检查环境',
            dependencies: '安装运行时',
            download: '下载模型',
            verify: '验证推理',
            ready: '安装完成',
          }[job.phase] || '尚未验证',
    modelDetails: [
      ['状态', ready ? '已通过真实推理验证' : running ? '正在安装' : '等待安装或验证'],
      ['架构', job.arch || process.arch],
      ['Python', job.python || '安装时自动检测'],
      ['模型文件', files ? '已存在' : '尚未下载完整'],
    ],
    modelActions: running
      ? []
      : [
          {
            label: ready ? '重新检测与修复' : job.state === 'failed' ? '重试安装' : '安装并验证',
            action: 'install-model',
            icon: 'download',
          },
        ],
  }
}

function formData(s) {
  const cfg = loadConfig(),
    n = snapshot().byId.get(s.openId)
  return {
    navTab: s.tab === 'again' ? 'tidy' : s.tab,
    homeQuery: '',
    query: s.query,
    cat: s.cat || 'all',
    src: s.src,
    range: s.range,
    text: '',
    kind: n ? noteKind(n) : 'fact',
    tags: '',
    tag: '',
    removeTag: n?.tags?.[0] || '',
    editText: s.edit ? String(n?.text || '') : '',
    candText: s.candText,
    semanticQuery: s.semanticQuery,
    semanticItems: s.semanticItems,
    semanticMessage: s.semanticMessage,
    semanticResultText: s.semanticMessage,
    duplicateItems: s.duplicateItems,
    duplicateMessage: s.duplicateMessage,
    tagFrom: s.tagFrom,
    tagTo: s.tagTo,
    tagDelete: s.tagDelete,
    feedback: '',
    feedbackMethod: 'github',
    sources: cfg.eventSources.join('，'),
    extractMode: cfg.extract,
    baseURL: cfg.extractApi.baseURL,
    model: cfg.extractApi.model,
    apiKey: '',
    apiTestMessage: readApiTest()?.reason || (readApiTest()?.ok ? '连接正常' : '尚未测试'),
    enabled: cfg.enabled ? 'on' : 'off',
    autoInject: cfg.autoInject ? 'on' : 'off',
    semantic: cfg.semantic,
    ...Object.fromEntries(
      [
        'recallLimit',
        'injectBudget',
        'minScore',
        'minQueryChars',
        'expireDays',
        'archiveEvery',
        'semanticMinScore',
        'extractEvery',
        'extractMinChars',
      ].map((k) => [k, String(cfg[k])]),
    ),
    ...modelFields(),
  }
}

function modelFor(s, scope, runtime) {
  const cfg = loadConfig(),
    snap = snapshot()
  const candidates =
    s.tab === 'tidy' || ['cands', 'cand'].includes(s.sub)
      ? readCandidates().filter((c) => c.state === 'pending')
      : []
  const m = {
    state: s,
    snap,
    cfg,
    version,
    candidates,
    pendingCount: candidates.length,
    history: s.tab === 'find' ? readSearchHistory(process.env, 5) : [],
    conflicts: [],
    backups: [],
    hasSession: Boolean(scope?.sessionId),
    bridge: runtime.bridge || { state: 'unknown' },
  }
  if (['conflict', 'conflicts'].includes(s.sub)) m.conflicts = findContradictions(process.env)?.pairs || []
  if (['backups', 'backup-detail'].includes(s.sub)) m.backups = backupFiles(exportDir())
  if (s.sub === 'extract-set') m.apiTest = readApiTest()
  if (['inject', 'guide'].includes(s.sub) || (s.tab === 'see' && !s.sub && !s.openId)) {
    // A global activity record belongs to no particular open conversation.
    // Never present it as evidence for a feature-page or another session.
    m.inject = scope?.sessionId ? readLastInject(process.env, scope.sessionId) : null
    if (m.inject?.sessionId !== scope?.sessionId) m.inject = null
  }
  if (s.openId) {
    try {
      const edges = fs
        .readFileSync(path.join(memoRoot(), 'edges.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(JSON.parse)
      const ids = new Set(
        edges.flatMap((e) => (e.src === s.openId ? [e.dst] : e.dst === s.openId ? [e.src] : [])),
      )
      m.related = [...ids].map((id) => snap.byId.get(id)).filter(Boolean)
    } catch {
      m.related = []
    }
  }
  if (s.sub === 'health') {
    const src = verifyNotes(),
      lock = notesLockStatus(),
      bk = backupStatus(),
      sem = semanticStatus()
    m.health = [
      ['有效记忆', String(snap.active.length)],
      ['回收站', String(snap.trash.length)],
      ['源数据', src.error ? src.error.slice(0, 100) : src.bad?.length ? src.bad.length + ' 行异常' : '正常'],
      ['重复 ID', String(src.dupIds?.length || 0)],
      ['缺失字段', String(src.missingFields?.length || 0)],
      ['写锁', lock.locked ? '正在写入' : '空闲'],
      ['备份', String(bk.count || 0) + ' 份'],
      ['语义索引', sem.cached + ' 条 · 陈旧 ' + sem.stale + ' 条'],
    ]
  }
  return m
}

function controller(s, scope, notify) {
  const refresh = (extra = {}) => ({ refresh: true, patch: formData(s), ...extra })
  const go = (patch, remember = true) => {
    if (remember) {
      s.history.push({ ...s, history: undefined })
      if (s.history.length > 16) s.history.shift()
    }
    Object.assign(s, { confirm: '', notice: '', edit: false, bulk: null, openId: '', page: 0 }, patch)
    return refresh()
  }
  const root = (tab) => {
    s.history.length = 0
    return go({ tab, sub: '', openId: '', page: 0 }, false)
  }
  const confirm = (key, message, apply) => {
    if (s.confirm !== key) {
      s.confirm = key
      return refresh(toast(message || '再点一次确认'))
    }
    s.confirm = ''
    return apply()
  }
  const note = () => snapshot().byId.get(s.openId)
  const returnTo = (sub) => (s.history.at(-1)?.sub === sub ? actions['page-back']() : go({ sub }, false))
  const actions = {
    'enable-memory': () => {
      saveConfigFile({ enabled: true, autoInject: true, extract: 'auto' })
      return refresh(toast('智能记忆已开启，直接聊天即可'))
    },
    'pause-memory': () => {
      saveConfigFile({ enabled: false })
      return refresh(toast('记忆已暂停，已有内容仍可查看'))
    },
    'resume-memory': () => {
      saveConfigFile({ enabled: true })
      return refresh(toast('记忆已恢复，保留原有设置'))
    },
    'demo-first': () => ({ insert: '以后请用中文回答。', ...toast('已放入输入框，由你决定是否发送') }),
    'demo-recall': () => ({ insert: '你还记得我希望用什么语言回答吗？', ...toast('新建对话后发送，检查是否记得') }),
    navigate: (_, e) => {
      const tab = String(valueOf(e, 'navTab'))
      return root(['see', 'find', 'again', 'tidy'].includes(tab) ? tab : 'see')
    },
    'open-see': () => root('see'),
    'open-find': () => root('find'),
    'browse-all': () => {
      Object.assign(s, { query: '', cat: '', src: 'all', range: 'all' })
      return root('find')
    },
    'open-again': () => root('again'),
    'open-tidy': () => root('tidy'),
    exit: () => root('see'),
    'page-back': () => {
      if (s.edit) {
        s.edit = false
        return refresh()
      }
      const prev = s.history.pop()
      if (prev) {
        const history = s.history
        Object.assign(s, prev, { history, confirm: '', bulk: null, searchGeneration: s.searchGeneration + 1 })
        return refresh()
      }
      return root(s.tab)
    },
    refresh: () => refresh(),
    'model-refresh': () => refresh(),
    'cancel-confirm': () => {
      s.confirm = ''
      return refresh()
    },
    'open-note': (_, e) => go({ openId: String(e?.value?.id || '') }),
    'open-edit': () => {
      const n = note()
      if (!n || n.deleted || n.supersededBy) return toast('请打开一条有效记忆后修改')
      if (String(n.text).length > 1000)
        return {
          insert: '请修改记忆 ' + n.id + '。我希望改成：',
          ...toast('正文较长，请在对话中补充修改内容'),
        }
      s.edit = true
      return refresh()
    },
    'edit-cancel': () => {
      s.edit = false
      return refresh()
    },
    'save-note': (_, e) => {
      const v = e?.value || {},
        text = String(v.text ?? v.value ?? '').trim()
      if (text.length < 4) return toast('写长一点，至少 4 个字')
      const r = addNote({ text, tags: splitTags(v.tags), kind: v.kind === 'event' ? 'event' : 'fact' })
      if (!r?.id) return toast('写入失败，稍后再试')
      root('see')
      return refresh(toast(r.duplicate ? '这条已经在记忆本里了' : '已写入'))
    },
    'save-edit': (_, e) => {
      const old = note(),
        text = String(e?.value?.editText ?? '').trim()
      if (!old) return toast('这条找不到了')
      if (text.length < 4) return toast('写长一点，至少 4 个字')
      if (old.text.replace(/\s+/g, '') === text.replace(/\s+/g, '')) return toast('内容没变，不用改')
      const r = updateNote(old.id, { text })
      if (!r?.note) return toast('未能保存修改，请重试')
      Object.assign(s, { openId: r.note.id, edit: false, notice: '已保存修改，旧版本已留档。', confirm: '' })
      return refresh(toast('已改好，旧版留档'))
    },
    'copy-note': () => ({ copy: String(note()?.text || '').slice(0, 8000), ...toast('已复制') }),
    'pin-note': () => {
      const n = note()
      if (!n) return toast('这条找不到了')
      if (!pinNote(n.id, !n.pinned)) return toast('只能设置有效记忆为常驻')
      return refresh(toast(n.pinned ? '已取消常驻' : '已设为常驻'))
    },
    forget: () =>
      confirm('forget:' + s.openId, '再点一次，移入回收站', () => {
        if (!setDeleted(s.openId, true)) return toast('未能移入回收站')
        return actions['page-back']()
      }),
    restore: () =>
      confirm('restore:' + s.openId, '再点一次，恢复这条记忆', () => {
        if (!setDeleted(s.openId, false)) return toast('恢复失败')
        return { ...actions['page-back'](), ...toast('已恢复这一条') }
      }),
    purge: () =>
      confirm('purge:' + s.openId, '再点一次，永久删除', () => {
        if (!note()?.deleted) return toast('请先移入回收站')
        if (!purgeNote(s.openId)) return toast('删除失败')
        return { ...actions['page-back'](), ...toast('已永久删除') }
      }),
    'add-tag': (_, e) => {
      const tag = String(e?.value?.tag || '')
        .trim()
        .slice(0, 12)
      if (!tag) return toast('先写分类名')
      return addTags([s.openId], tag)?.count ? refresh(toast('已添加标签')) : toast('未能添加标签')
    },
    'remove-tag': (_, e) =>
      removeTag(s.openId, String(e?.value?.removeTag || '').trim())?.count
        ? refresh(toast('已移除标签'))
        : toast('这条上没有这个标签'),
    'set-kind': (_, e) => {
      const kind = e?.value?.kind
      if (!['event', 'fact'].includes(kind)) return toast('请选择记忆类型')
      return setKind(s.openId, kind) ? refresh(toast('类型已保存')) : toast('保存失败')
    },
    search: (_, e) => {
      const v = e?.value || {},
        q = String(v.homeQuery ?? v.query ?? s.query)
          .trim()
          .slice(0, 200)
      const patch = { tab: 'find', sub: '', query: q, page: 0 }
      if ('homeQuery' in v) Object.assign(patch, { cat: '', src: 'all', range: 'all' })
      else {
        if (v.cat !== undefined) patch.cat = v.cat === 'all' ? '' : String(v.cat)
        if (v.src !== undefined) patch.src = String(v.src || 'all')
        if (v.range !== undefined) patch.range = ['all', '7d', '30d'].includes(v.range) ? v.range : 'all'
      }
      if (q) recordSearch(q)
      return go(patch, false)
    },
    'search-hit': (_, e) => {
      const q = String(e?.value?.q || '').slice(0, 200)
      if (q) recordSearch(q)
      return go({ tab: 'find', sub: '', query: q }, false)
    },
    'clear-filter': () => go({ query: '', cat: '', range: 'all', src: 'all' }, false),
    'hist-clear': () => {
      clearSearchHistory()
      return refresh(toast('搜索历史已清空'))
    },
    'pick-cat': (_, e) => go({ tab: 'find', sub: '', cat: String(e?.value?.cat || ''), query: '', page: 0 }),
    'page-next': () => {
      s.page += 1
      return refresh()
    },
    'page-prev': () => {
      s.page = Math.max(0, s.page - 1)
      return refresh()
    },
    'again-timeline': () => go({ tab: 'again', sub: '' }),
    'again-random': () => go({ tab: 'again', sub: 'random' }),
    'again-year': () => go({ tab: 'again', sub: 'year' }),
    'again-shuffle': () => {
      s.seed += 1
      return refresh()
    },
    'open-month': (_, e) => go({ tab: 'again', sub: 'month', month: String(e?.value?.m || '') }),
    'merge-tags': (_, e) => {
      const from = String(e?.value?.tagFrom || '')
          .trim()
          .slice(0, 12),
        to = String(e?.value?.tagTo || '')
          .trim()
          .slice(0, 12)
      if (!from || !to || from === to) return toast('请填两个不同的标签')
      s.tagFrom = from
      s.tagTo = to
      return confirm('merge:' + from + ':' + to, '再点一次，合并这两个标签', () => {
        const r = mergeTags(from, to)
        if (!r) return toast('合并失败')
        s.tagFrom = ''
        s.tagTo = ''
        return refresh(toast('已合并（' + r.changed + ' 条）'))
      })
    },
    'delete-tag': (_, e) => {
      const tag = String(e?.value?.tagDelete || '')
        .trim()
        .slice(0, 12)
      if (!tag) return toast('请填写标签')
      s.tagDelete = tag
      return confirm('delete:' + tag, '再点一次，从所有记忆中删除该标签', () => {
        const r = deleteTag(tag)
        s.tagDelete = ''
        return r ? refresh(toast('已删除标签（' + r.changed + ' 条）')) : toast('删除失败')
      })
    },
    'bulk-tag-prepare': (_, e) => {
      const tag = String(e?.value?.tag || '')
          .trim()
          .slice(0, 12),
        ids = filterNotes(snapshot().active, s).map((n) => n.id)
      return tag && ids.length ? go({ sub: 'bulk-tag', bulk: { tag, ids } }) : toast('请先筛选记录并填写标签')
    },
    'bulk-tag-apply': (_, e) => {
      const b = s.bulk
      if (!b) return toast('此操作已过期')
      if (!e?.value?.confirmed) return actions['page-back']()
      const ids = new Set(snapshot().active.map((n) => n.id))
      if (b.ids.some((id) => !ids.has(id))) return toast('记录已变化，请返回重新筛选')
      const r = addTags(b.ids, b.tag)
      return r
        ? { ...actions['page-back'](), ...toast('已添加标签（' + r.count + ' 条）') }
        : toast('写入失败')
    },
    'save-settings': (_, e) => {
      const v = e?.value || {},
        patch = {}
      for (const key of ['enabled', 'autoInject'])
        if (key in v) patch[key] = v[key] !== 'off' && v[key] !== false
      for (const key of [
        'recallLimit',
        'injectBudget',
        'minScore',
        'minQueryChars',
        'expireDays',
        'archiveEvery',
        'semanticMinScore',
        'extractEvery',
        'extractMinChars',
      ]) {
        if (v[key] === undefined || v[key] === '') continue
        if (!Number.isFinite(Number(v[key]))) return toast('请在数字字段填写有效数字')
        patch[key] = Number(v[key])
      }
      if (['off', 'auto'].includes(v.semantic)) patch.semantic = v.semantic
      saveConfigFile(patch)
      return refresh(toast('设置已保存，下一轮生效'))
    },
    'save-preferences': (_, e) => {
      const v = e?.value || {}, patch = {}
      for (const key of ['enabled', 'autoInject']) {
        if (!(key in v)) continue
        if (!['on', 'off', true, false].includes(v[key])) return toast('请选择开启或关闭')
        patch[key] = v[key] === 'on' || v[key] === true
      }
      if ('extractMode' in v) {
        if (!['auto', 'off', 'host', 'api'].includes(v.extractMode)) return toast('请选择记忆方式')
        patch.extract = v.extractMode
      }
      saveConfigFile(patch)
      return refresh(toast('偏好已保存，下一轮生效'))
    },
    'save-sources': (_, e) => {
      saveConfigFile({ eventSources: splitTags(e?.value?.sources) })
      return refresh(toast('来源名单已保存'))
    },
    'pick-extract': (_, e) => {
      const mode = String(e?.value?.extractMode ?? e?.value?.mode ?? 'off')
      if (!['auto', 'off', 'host', 'api'].includes(mode)) return toast('请选择提取方式')
      saveConfigFile({ extract: mode })
      return refresh(toast('提取方式已保存'))
    },
    'save-extract-api': (_, e) => {
      const v = e?.value || {},
        baseURL = String(v.baseURL || '').trim()
      if (baseURL && !['https:', 'http:'].includes(new URL(baseURL).protocol))
        return toast('API 地址需要 http 或 https')
      saveConfigFile({
        extractApi: { baseURL, model: String(v.model || ''), apiKey: String(v.apiKey || '') },
      })
      return refresh(toast('连接已保存'))
    },
    'clear-api-key': () =>
      confirm('clear-key', '再点一次，清空 API 密钥', () => {
        saveConfigFile({ clearApiKey: true })
        return refresh(toast('密钥已清空'))
      }),
    'test-api': () => ({
      pending: { label: '测试连接', timeoutMs: 30_000 },
      result: async (signal) => {
        if (signal?.aborted) return toast('已取消')
        const result = await runApiTest(process.env, undefined, signal)
        if (signal?.aborted) return toast('已取消')
        return {
          ...toast(result.ok ? '连接正常' : '连接失败，检查地址和密钥'),
          patch: { apiTestMessage: result.reason || '连接正常' },
        }
      },
    }),
    'open-cand': (_, e) => {
      const id = String(e?.value?.id || '')
      return go({
        sub: 'cand',
        candId: id,
        candText: String(readCandidates().find((c) => c.id === id)?.candidate?.text || ''),
      })
    },
    'cand-accept': () => {
      const r = acceptCandidate(s.candId)
      return r && r.ok !== false ? returnTo('cands') : toast(r?.error || '这条已处理')
    },
    'cand-accept-edit': (_, e) => {
      const text = String(e?.value?.candText || '').trim()
      if (text.length < 4) return toast('至少写 4 个字')
      const r = acceptCandidate(s.candId, process.env, { text })
      return r && r.ok !== false ? returnTo('cands') : toast(r?.error || '这条已处理')
    },
    'cand-reject': () =>
      confirm('cand-reject:' + s.candId, '再点一次，忽略这条建议', () =>
        setCandidateState(s.candId, 'rejected') ? returnTo('cands') : toast('这条已处理'),
      ),
    'semantic-search': (_, e) => {
      const q = String(e?.value?.semanticQuery || '')
        .trim()
        .slice(0, 200)
      if (!q) return toast('先写一句想找什么')
      s.semanticQuery = q
      const generation = ++s.searchGeneration
      return {
        pending: { label: '正在按意思找', timeoutMs: 30_000 },
        result: async (signal) => {
          const cfg = loadConfig(),
            hits = await recallSemantic(q, process.env, 12, {
              minCos: cfg.semanticMinScore,
              expireDays: cfg.expireDays,
            })
          if (signal?.aborted || generation !== s.searchGeneration || s.sub !== 'semantic')
            return toast('本次搜索已结束')
          s.semanticItems = (hits || []).map((h) =>
            noteRow(h.note, { trailing: Math.round(h.cos * 100) + '%' }),
          )
          s.semanticMessage =
            hits === null
              ? '模型暂不可用，请安装或修复本地模型。'
              : hits.length
                ? '找到 ' + hits.length + ' 条相近记忆'
                : '没有达到相似度门槛的记忆，换个说法试试。'
          return {
            patch: { semanticItems: s.semanticItems, semanticMessage: s.semanticMessage },
            ...toast(s.semanticMessage),
          }
        },
      }
    },
    'scan-duplicates': () => ({
      pending: { label: '检查相似记忆', timeoutMs: 30_000 },
      result: async (signal) => {
        const pairs = await findSimilarPairs()
        if (signal?.aborted || s.sub !== 'dup') return toast('检查已结束')
        s.duplicateItems = (pairs || []).slice(0, 40).map((p) => ({
          title: String(p.a.text).slice(0, 50),
          subtitle: String(p.b.text).slice(0, 60),
          trailing: Math.round(p.cos * 100) + '%',
          action: { id: 'open-dup-pair', args: { a: p.a.id, b: p.b.id } },
        }))
        s.duplicateMessage =
          pairs === null ? '尚无可用索引，请先使用语义检索建立索引。' : pairs.length + ' 对高度相似记录'
        return { patch: { duplicateItems: s.duplicateItems, duplicateMessage: s.duplicateMessage } }
      },
    }),
    'open-dup-pair': (_, e) =>
      go({ sub: 'dup-pair', dupPair: { a: String(e?.value?.a || ''), b: String(e?.value?.b || '') } }),
    'dup-drop': () =>
      confirm('dup-b', '再点一次，作废记忆 B', () =>
        setDeleted(s.dupPair?.b, true) ? returnTo('dup') : toast('记录已变化'),
      ),
    'dup-drop-a': () =>
      confirm('dup-a', '再点一次，作废记忆 A', () =>
        setDeleted(s.dupPair?.a, true) ? returnTo('dup') : toast('记录已变化'),
      ),
    'open-conflict': (_, e) => go({ sub: 'conflict', conflictKey: String(e?.value?.key || '') }),
    'back-conflicts': () => go({ sub: 'conflicts' }, false),
    'install-model': () => {
      const r = startModelInstall()
      notify?.()
      return refresh(toast(r.started ? '已开始安装，可在本页查看进度' : '正在安装，请稍候'))
    },
    'sem-rebuild': () => {
      dropSemanticCache()
      return refresh(toast('缓存已清空，下次检索时重建'))
    },
    'sem-drop': () =>
      confirm('sem-drop', '再点一次，清空语义缓存', () => {
        dropSemanticCache()
        return refresh(toast('语义缓存已清空'))
      }),
    'open-backup': (_, e) => {
      const file = String(e?.value?.file || '')
      return backupFiles(exportDir()).some((b) => b.file === file)
        ? go({ sub: 'backup-detail', backupFile: file })
        : toast('找不到这份备份')
    },
    'backup-import': () =>
      confirm('backup:' + s.backupFile, '再点一次，覆盖导入此备份', () => {
        if (!backupFiles(exportDir()).some((b) => b.file === s.backupFile)) return toast('备份已不存在')
        const r = importBackup(s.backupFile, { env: process.env })
        return { ...returnTo('backups'), ...toast('已导入 ' + r.notes + ' 条') }
      }),
    'export-full': () => {
      const dir = exportDir()
      fs.mkdirSync(dir, { recursive: true })
      const r = exportBackup(path.join(dir, 'memo-backup-' + Date.now() + '.json'))
      return refresh(toast('已导出完整备份 ' + r.counts.notes + ' 条'))
    },
    export: () => {
      const dir = exportDir()
      fs.mkdirSync(dir, { recursive: true })
      const notes = snapshot().active
      fs.writeFileSync(
        path.join(dir, 'memory-' + Date.now() + '.md'),
        '# 记忆本导出\n\n' +
          notes
            .map(
              (n) =>
                '- [' +
                dateLabel(n.ts) +
                '] ' +
                n.text +
                ((n.tags || []).length ? '  #' + n.tags.join(' #') : ''),
            )
            .join('\n') +
          '\n',
      )
      return toast('已导出 ' + notes.length + ' 条到 Download/DSH-Go')
    },
    'check-update': () => ({ link: PROJECT + '/actions' }),
    'support-star': () => ({ link: PROJECT }),
    'support-continue': () => root('see'),
    'feedback-list': () => ({ link: PROJECT + '/issues' }),
    'feedback-submit': (_, e) => {
      const v = e?.value || {},
        text = String(v.feedback || '')
          .trim()
          .slice(0, 400)
      if (text.length < 4) return toast('请先填写反馈内容')
      if (v.feedbackMethod === 'copy') return { copy: text, ...toast('反馈内容已复制') }
      if (v.feedbackMethod === 'local') {
        fs.mkdirSync(memoRoot(), { recursive: true })
        fs.appendFileSync(
          path.join(memoRoot(), 'feedback.jsonl'),
          JSON.stringify({ ts: Date.now(), text }) + '\n',
        )
        return toast('已保存到本机 feedback.jsonl')
      }
      return {
        link:
          PROJECT +
          '/issues/new?title=' +
          encodeURIComponent('[反馈] 记忆本使用反馈') +
          '&body=' +
          encodeURIComponent(text),
      }
    },
  }
  const routes = {
    guide: 'guide',
    organize: 'organize',
    profile: 'profile',
    write: 'write',
    cats: 'cats',
    tags: 'tags',
    pinned: 'pinned',
    trash: 'trash',
    cands: 'cands',
    settings: 'settings',
    sources: 'sources',
    model: 'model',
    sem: 'model',
    semantic: 'semantic',
    health: 'health',
    backups: 'backups',
    inject: 'inject',
    conflicts: 'conflicts',
    dup: 'dup',
    about: 'about',
    support: 'about',
    feedback: 'feedback',
    'extract-set': 'extract-set',
    more: 'more',
  }
  for (const [id, sub] of Object.entries(routes))
    actions['open-' + id] = () =>
      go({
        sub,
        ...(sub === 'semantic'
          ? {
              semanticItems: [],
              semanticMessage: '输入一句话后点「按意思找」。',
              searchGeneration: s.searchGeneration + 1,
            }
          : {}),
      })
  const writes = new Set([
    'save-note',
    'save-edit',
    'pin-note',
    'forget',
    'restore',
    'purge',
    'add-tag',
    'remove-tag',
    'set-kind',
    'merge-tags',
    'delete-tag',
    'bulk-tag-apply',
    'cand-accept',
    'cand-accept-edit',
    'cand-reject',
    'dup-drop',
    'dup-drop-a',
    'backup-import',
  ])
  return Object.fromEntries(
    Object.entries(actions).map(([id, fn]) => [
      id,
      (_, e) => (writes.has(id) && !loadConfig().enabled ? toast(BLOCKED) : fn(scope, e)),
    ]),
  )
}

export function installPanel(ctx, runtime = {}) {
  const states = new Map(),
    subscriptions = new Set()
  const stateFor = (scope) => {
    const key = String(scope?.sessionId || '')
    if (!states.has(key)) {
      if (states.size >= 64) {
        const stale = [...states.keys()].find((k) => ![...subscriptions].some((x) => x.key === k))
        if (stale !== undefined) states.delete(stale)
      }
      states.set(key, fresh())
    }
    return states.get(key)
  }
  const notify = () => {
    for (const entry of subscriptions) {
      try {
        entry.emit(modelFields())
      } catch {}
    }
  }
  const guard =
    (fn) =>
    (...args) => {
      try {
        const r = fn(...args)
        if (r?.result) {
          const run = r.result
          r.result = async (signal) => {
            try {
              return await run(signal)
            } catch (e) {
              return toast(signal?.aborted ? '操作已取消' : '操作未完成：' + e.message)
            }
          }
        }
        return r
      } catch (e) {
        return toast('操作未完成：' + e.message)
      }
    }
  const def = {
    view: (scope) => {
      try {
        return nativeView(modelFor(stateFor(scope), scope, runtime))
      } catch {
        return {
          v: 2,
          type: 'stack',
          children: [
            { type: 'callout', text: '暂时无法读取记忆，请返回首页重试。', tone: 'warn' },
            { type: 'actions', items: [{ label: '回首页', action: 'exit' }] },
          ],
        }
      }
    },
    data: (scope, emit) => {
      const s = stateFor(scope)
      emit(formData(s))
      const entry = { key: String(scope?.sessionId || ''), emit }
      subscriptions.add(entry)
      // Only installation status is polled. Never overwrite an in-progress form draft.
      const timer = setInterval(() => {
        if (['model', 'sem'].includes(s.sub)) {
          try {
            emit(modelFields())
          } catch {}
        }
      }, 1000)
      timer.unref?.()
      entry.dispose = () => {
        clearInterval(timer)
        subscriptions.delete(entry)
      }
      return entry.dispose
    },
    actions: Object.fromEntries(
      Object.keys(controller(fresh(), {}, notify)).map((id) => [
        id,
        guard((scope, event) => controller(stateFor(scope), scope, notify)[id](scope, event)),
      ]),
    ),
  }
  const onSave = guard((scope) => {
    if (!loadConfig().enabled) return toast(BLOCKED)
    const text = messageText(scope)
    if (text.length < 4) return toast('这条太短了，没记')
    const saved = addNote({ text, kind: 'fact', evidence: '长按回复保存', session: scope?.sessionId || '' })
    if (!saved) return toast('写入失败，请重试')
    Object.assign(stateFor(scope), fresh(), { openId: saved.id })
    return {
      ...toast((saved.duplicate ? '这条已在记忆本里：' : '已记到记忆本：') + text.slice(0, 18)),
      open: 'panel:memo',
    }
  })
  def.actions['save-message'] = onSave
  ctx.dshGo.on('save-message', onSave)
  let handle = ctx.dshGo.panel('memo', def)
  const timer = setInterval(() => {
    try {
      if (handle?.isLive && !handle.isLive()) handle = ctx.dshGo.panel('memo', def)
    } catch {}
  }, 5000)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    for (const entry of [...subscriptions]) entry.dispose()
    states.clear()
  }
}
