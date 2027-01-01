// Exercise every native route with a large synthetic library. Optional app parser
// checks are enabled with DSH_GO_PLUGIN_KIT; the portable checks also run in CI.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-native-'))
process.env.DSH_HOME = tmp
process.env.DSH_MEMO_EXPORT_DIR = path.join(tmp, 'export')
let parser = null
if (process.env.DSH_GO_PLUGIN_KIT)
  parser = (await import(pathToFileURL(path.join(process.env.DSH_GO_PLUGIN_KIT, 'lib/view-check.js'))))
    .checkView
const { installPanel } = await import('../dsh-go-memo/lib/panel.js')
const { saveConfigFile } = await import('../dsh-go-memo/lib/config.js')
const { writeLastInject } = await import('../dsh-go-memo/lib/store.js')
const { pushCandidate } = await import('../dsh-go-memo/lib/extractor.mjs')
const { exportBackup } = await import('../dsh-go-memo/scripts/backup-export.mjs')
const memo = path.join(tmp, 'memo')
fs.mkdirSync(memo, { recursive: true })
const notes = Array.from({ length: 80 }, (_, i) => ({
  id: 'm_native_' + i,
  text: '原生界面测试记录 ' + i,
  tags: ['标签' + (i % 30)],
  ts: Date.UTC(2026, 0, 1) + i,
  eTs: Date.UTC(1940 + i, 0, 1),
  kind: i % 2 ? 'event' : 'fact',
  deleted: i > 74,
  pinned: i < 2,
  ...(i < 3 ? { memory: { category: i % 2 ? 'profile' : 'preference' } } : {}),
}))
notes.push(
  { id: 'm_conflict_a', text: '我的房租 2000 元', tags: [], ts: Date.now(), deleted: false },
  { id: 'm_conflict_b', text: '我的房租 3000 元', tags: [], ts: Date.now(), deleted: false },
)
fs.writeFileSync(path.join(memo, 'notes.jsonl'), notes.map((n) => JSON.stringify(n)).join('\n') + '\n')
const candidate = pushCandidate({ candidate: { action: 'add', text: '待确认的测试内容' } })
fs.mkdirSync(process.env.DSH_MEMO_EXPORT_DIR)
const backup = path.join(process.env.DSH_MEMO_EXPORT_DIR, 'memo-backup-test.json')
exportBackup(backup)
let def
const stop = installPanel({
  dshGo: {
    on() {},
    panel(_, d) {
      def = d
      return { isLive: () => true }
    },
  },
})
const scope = { sessionId: 'native-routes' }
let checked = 0
function invoke(action, value = {}) {
  const result = def.actions[action](scope, { value })
  assert.ok(!result?.toast?.startsWith('操作未完成'), action + ': ' + result?.toast)
  return result
}
function check(label) {
  let data
  const dispose = def.data(scope, (value) => {
    data = value
  })
  dispose()
  const view = def.view(scope)
  assert.ok(!JSON.stringify(view).includes('暂时无法读取记忆'), label + ' must render')
  const bindings = new Set()
  let count = 0
  function walk(node, depth = 1) {
    count += 1
    assert.ok(depth <= 8, label + ' nesting')
    if (node.bind) {
      assert.ok(!bindings.has(node.bind), 'duplicate field ' + node.bind)
      bindings.add(node.bind)
    }
    if (node.type === 'list' && Array.isArray(node.items)) assert.ok(node.items.length <= 50)
    if (node.type === 'select' || node.type === 'segmented') assert.ok(node.options.length <= 24)
    const action = (value) => {
      const id = typeof value === 'string' ? value : value?.id
      if (id) assert.equal(typeof def.actions[id], 'function', 'missing action ' + id)
    }
    action(node.action)
    action(node.submit)
    action(node.onChange)
    if (node.type === 'confirm') action(node.id)
    for (const item of Array.isArray(node.items) ? node.items : []) {
      action(item.action)
      for (const child of item.children || []) walk(child, depth + 1)
    }
    for (const child of node.children || []) walk(child, depth + 1)
  }
  walk(view)
  assert.ok(count <= 120, label + ' component budget')
  assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 32768, label + ' byte budget')
  if (parser) {
    const result = parser(view, { budget: 'panel', data, lang: 'zh' })
    const errors = result.issues.filter((i) => i.kind !== 'note')
    assert.ok(
      result.ok && !result.truncated && !result.placeholders && !errors.length,
      label + ': ' + JSON.stringify(errors),
    )
  }
  checked += 1
  return view
}
try {
  for (const id of ['see', 'find', 'again', 'tidy']) {
    invoke('open-' + id)
    check(id)
  }
  for (const id of [
    'guide',
    'organize',
    'profile',
    'write',
    'cats',
    'tags',
    'pinned',
    'trash',
    'cands',
    'settings',
    'sources',
    'model',
    'semantic',
    'health',
    'backups',
    'inject',
    'conflicts',
    'dup',
    'about',
    'feedback',
    'extract-set',
  ]) {
    invoke('open-' + id)
    check(id)
  }
  invoke('open-again')
  invoke('again-year')
  check('year')
  invoke('page-next')
  check('year next page')
  invoke('again-random')
  check('random')
  invoke('open-month', { m: '2014-01' })
  check('month')
  invoke('open-cand', { id: candidate.id })
  check('candidate')
  invoke('open-backup', { file: backup })
  check('backup detail')
  invoke('open-note', { id: notes[0].id })
  check('detail')
  invoke('open-edit')
  check('edit')
  invoke('open-note', { id: notes[79].id })
  check('trash detail')
  invoke('open-dup-pair', { a: notes[0].id, b: notes[1].id })
  check('duplicate pair')
  invoke('open-find')
  invoke('bulk-tag-prepare', { tag: '新标签' })
  check('bulk confirmation')
  for (const enabled of [true, false]) {
    for (const autoInject of [true, false]) {
      for (const extract of ['auto', 'off', 'host', 'api']) {
        saveConfigFile({ enabled, autoInject, extract })
        invoke('open-see')
        const copy = JSON.stringify(check('home ' + [enabled, autoInject, extract].join('/')))
        assert.ok(copy.includes(!enabled ? '记忆已暂停' : !autoInject ? '自动补充背景已关闭' :
          extract === 'off' ? '只使用已保存的记忆' : extract === 'api' ? '新记忆由你确认' :
          extract === 'host' ? '当前模型帮助记忆' : '记忆正在工作'))
        if (extract === 'api') assert.ok(!copy.includes('enable-memory'), 'do not replace the chosen API')
      }
    }
  }
  saveConfigFile({ enabled: true, autoInject: true, extract: 'api' })
  invoke('open-extract-set')
  check('API connection form')
  saveConfigFile({ extract: 'auto' })
  invoke('open-note', { id: notes[1].id })
  invoke('forget')
  check('forget confirmation')
  invoke('cancel-confirm')
  for (const injected of [[], [
    { id: notes[0].id, pinned: true },
    { id: notes[79].id },
    { id: 'removed-note' },
  ]]) {
    writeLastInject({ ts: Date.now(), sessionId: scope.sessionId, query: '测试这次提供的背景', injected })
    invoke('open-inject')
    check('current session activity ' + injected.length)
  }
  invoke('open-again')
  let selected
  const unsubscribe = def.data(scope, (data) => { selected = data.navTab })
  unsubscribe()
  assert.equal(selected, 'tidy', 'review is nested under settings')
  console.log(
    '  ✓ ' +
      checked +
      ' 个原生页面通过动作、绑定与预算检查' +
      (parser ? '，并通过 DSH Go 官方解析器' : '（App 解析器检查由本机 DSH_GO_PLUGIN_KIT 提供）'),
  )
} finally {
  stop()
  fs.rmSync(tmp, { recursive: true, force: true })
}
