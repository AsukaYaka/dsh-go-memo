// Exercise user-visible recovery and deletion with an isolated memory library.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-ux-audit-'))
process.env.DSH_HOME = tmp
process.env.DSH_MEMO_EXPORT_DIR = path.join(tmp, 'exports')
const { installPanel } = await import('../dsh-go-memo/lib/panel.js')
const { saveConfigFile, loadConfig } = await import('../dsh-go-memo/lib/config.js')
const { addNote, readNotes, setDeleted, updateNote } = await import('../dsh-go-memo/lib/store.js')
const { pushCandidate, readCandidates } = await import('../dsh-go-memo/lib/extractor.mjs')
let def
const stop = installPanel({ dshGo: {
  on() {}, panel(_, value) { def = value; return { isLive: () => true } },
} })
const scope = { sessionId: 'ux-audit' }
const invoke = (id, value = {}) => def.actions[id](scope, { value })
const view = () => def.view(scope)
const copy = () => JSON.stringify(view())
after(() => { stop(); fs.rmSync(tmp, { recursive: true, force: true }) })

test('paused users can forget and remove data without enabling memory again', () => {
  const note = addNote({ text: '用户暂停之后仍然可以删除的记忆' })
  saveConfigFile({ enabled: false })
  invoke('open-see')
  assert.ok(copy().includes('仍可查看、忘记或移除'))
  const count = readNotes().length
  assert.ok(invoke('save-note', { text: '暂停时不应该保存这条记忆' }).toast.includes('总开关已关闭'))
  assert.equal(readNotes().length, count)
  invoke('open-note', { id: note.id })
  invoke('forget')
  assert.equal(readNotes().find((n) => n.id === note.id).deleted, false)
  invoke('forget')
  assert.equal(readNotes().find((n) => n.id === note.id).deleted, true)
  invoke('open-note', { id: note.id })
  assert.ok(invoke('restore').toast.includes('总开关已关闭'))
  invoke('purge')
  invoke('purge')
  assert.ok(!readNotes().some((n) => n.id === note.id))
  assert.equal(loadConfig().enabled, false)
})

test('paused users can reject an extracted suggestion without saving it', () => {
  const candidate = pushCandidate({ candidate: { action: 'add', text: '暂停时需要拒绝的额外服务建议' } })
  saveConfigFile({ enabled: false })
  invoke('open-cand', { id: candidate.id })
  invoke('cand-reject')
  invoke('cand-reject')
  assert.equal(readCandidates().find((c) => c.id === candidate.id).state, 'rejected')
  assert.equal(loadConfig().enabled, false)
})

test('an obsolete deleted version is never presented as restored active memory', () => {
  saveConfigFile({ enabled: true })
  const old = addNote({ text: '用户以前住在杭州' })
  const updated = updateNote(old.id, { text: '用户现在住在上海' }).note
  setDeleted(old.id, true)
  invoke('open-note', { id: old.id })
  assert.ok(copy().includes('查看现在的记忆'))
  assert.ok(!copy().includes('恢复这条'))
  invoke('restore')
  assert.ok(invoke('restore').toast.includes('旧版本'))
  const notes = readNotes()
  assert.equal(notes.find((n) => n.id === old.id).deleted, true)
  assert.equal(notes.find((n) => n.id === old.id).supersededBy, updated.id)
})

test('backup navigation reaches every backup, including files beyond the old thirty-file cut-off', () => {
  fs.mkdirSync(process.env.DSH_MEMO_EXPORT_DIR, { recursive: true })
  const expected = new Set()
  for (let i = 0; i < 35; i += 1) {
    const name = 'memo-backup-' + String(i).padStart(2, '0') + '.json'
    const file = path.join(process.env.DSH_MEMO_EXPORT_DIR, name)
    fs.writeFileSync(file, '{}')
    fs.utimesSync(file, new Date(1700000000000 + i * 1000), new Date(1700000000000 + i * 1000))
    expected.add(name)
  }
  invoke('open-backups')
  const seen = new Set()
  for (let page = 0; page < 3; page += 1) {
    const pageView = view()
    for (const node of pageView.children) {
      if (node.type !== 'list') continue
      for (const item of node.items) {
        if (item.action?.id !== 'open-backup') continue
        assert.ok(!seen.has(item.title), 'a backup appears on multiple pages')
        seen.add(item.title)
      }
    }
    assert.ok(JSON.stringify(pageView).includes('第 ' + (page + 1) + ' / 3 页'))
    if (page < 2) invoke('page-next')
  }
  assert.deepEqual(seen, expected)
  invoke('open-backup', { file: path.join(process.env.DSH_MEMO_EXPORT_DIR, 'memo-backup-00.json') })
  assert.ok(copy().includes('导入备份'))
})
