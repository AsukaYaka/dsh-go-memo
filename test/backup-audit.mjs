import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { exportBackup, importBackup } from '../dsh-go-memo/scripts/backup-export.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-backup-audit-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'memo')
  fs.mkdirSync(dir)
  const env = { DSH_HOME: root }
  const oldNote = { id: 'old', text: '现有记忆', ts: 1 }
  fs.writeFileSync(path.join(dir, 'notes.jsonl'), JSON.stringify(oldNote) + '\n')
  fs.writeFileSync(path.join(dir, 'edges.jsonl'), '')
  const file = path.join(root, 'import.json')
  const writeBackup = (notes, edges = [], extra = {}) => {
    const data = { notes, edges, config: {} }
    fs.writeFileSync(file, JSON.stringify({ format: 'dsh-memo-backup', version: 1, exportedAt: 1, counts: { notes: notes.length, edges: edges.length }, data, checksum: createHash('sha256').update(JSON.stringify(data)).digest('hex'), ...extra }))
    return file
  }
  return { root, dir, env, file, writeBackup, oldNote }
}

test('拒绝校验和正确但内容无效的备份，预览和导入都不改变原库', (t) => {
  const f = fixture(t)
  const original = fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8')
  for (const notes of [[null], [{ id: 'new', ts: 1 }], [{ id: 'new', ts: 'yesterday', text: '无效时间' }], [{ id: 'a', ts: 1, text: '一' }, { id: 'a', ts: 2, text: '二' }], [{ id: 'a', ts: 1, text: '一', tags: '不是数组' }]]) {
    f.writeBackup(notes)
    for (const dryRun of [true, false]) assert.throws(() => importBackup(f.file, { env: f.env, dryRun }), /备份/)
    assert.equal(fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8'), original)
  }
})

test('缺失或不支持的版本、无效关系、数量不符不能覆盖现有记忆', (t) => {
  const f = fixture(t)
  for (const extra of [{ version: 0 }, { version: '1' }, { counts: { notes: 99, edges: 0 } }]) {
    f.writeBackup([f.oldNote], [], extra)
    assert.throws(() => importBackup(f.file, { env: f.env }), /备份/)
  }
  f.writeBackup([f.oldNote], [{ src: 'old', dst: 'missing' }])
  assert.throws(() => importBackup(f.file, { env: f.env }), /备份/)
})

test('第二份文件写入失败时不留下只导入一半的记忆库', (t) => {
  const f = fixture(t)
  f.writeBackup([{ id: 'new', text: '待导入记忆', ts: 2 }])
  const original = fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8')
  const write = fs.writeFileSync
  fs.writeFileSync = function (file, ...args) {
    if (String(file).includes('edges.jsonl.import.')) throw new Error('模拟磁盘写入失败')
    return write.call(this, file, ...args)
  }
  try { assert.throws(() => importBackup(f.file, { env: f.env }), /模拟磁盘写入失败/) } finally { fs.writeFileSync = write }
  assert.equal(fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8'), original)
  assert.deepEqual(fs.readdirSync(f.dir).filter((name) => name.includes('.import.')), [])
})

test('安装升级后的备份保持旧版本、回收站和记忆元数据', (t) => {
  const f = fixture(t)
  const rows = [{ id: 'v1', text: '用户住在杭州', ts: 1, supersededBy: 'v2' }, { id: 'v2', text: '用户住在上海', ts: 2, replaces: 'v1', memory: { key: 'user.home', category: 'profile' } }, { id: 'trash', text: '已忘记', ts: 3, deleted: true }]
  f.writeBackup(rows)
  const result = importBackup(f.file, { env: f.env })
  assert.equal(result.live, 1)
  const out = path.join(f.root, 'export.json')
  exportBackup(out, f.env)
  assert.deepEqual(JSON.parse(fs.readFileSync(out)).data.notes, rows)
})

test('第二个源文件替换失败时回滚已替换的记忆', (t) => {
  const f = fixture(t)
  f.writeBackup([{ id: 'new', text: '待导入记忆', ts: 2 }])
  const original = fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8')
  const rename = fs.renameSync
  fs.renameSync = function (from, to) {
    if (String(from).includes('edges.jsonl.import.')) throw new Error('模拟替换失败')
    return rename.call(this, from, to)
  }
  try { assert.throws(() => importBackup(f.file, { env: f.env }), /模拟替换失败/) } finally { fs.renameSync = rename }
  assert.equal(fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8'), original)
  assert.deepEqual(fs.readdirSync(f.dir).filter((name) => name.includes('.import.')), [])
})

test('导出新备份失败时保留同名的上一份有效备份', (t) => {
  const f = fixture(t)
  const out = path.join(f.root, 'export.json')
  exportBackup(out, f.env)
  const original = fs.readFileSync(out, 'utf8')
  const write = fs.writeFileSync
  fs.writeFileSync = function (file, ...args) {
    if (String(file).startsWith(out)) throw new Error('模拟导出写入失败')
    return write.call(this, file, ...args)
  }
  try { assert.throws(() => exportBackup(out, f.env), /模拟导出写入失败/) } finally { fs.writeFileSync = write }
  assert.equal(fs.readFileSync(out, 'utf8'), original)
  assert.equal(fs.existsSync(out + '.tmp.' + process.pid), false)
})

test('旧库的数字字符串时间可无损备份往返，导出不制造无法导回的文件', (t) => {
  const f = fixture(t)
  const legacy = { id: 'legacy', text: '用户希望回答简短一些', ts: '1798848000000', tags: [] }
  fs.writeFileSync(path.join(f.dir, 'notes.jsonl'), JSON.stringify(legacy) + '\n')
  exportBackup(f.file, f.env)
  importBackup(f.file, { env: f.env })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'notes.jsonl'), 'utf8')), legacy)
  const original = fs.readFileSync(f.file, 'utf8')
  fs.writeFileSync(path.join(f.dir, 'notes.jsonl'), JSON.stringify({ ...legacy, tags: '错误字段' }) + '\n')
  assert.throws(() => exportBackup(f.file, f.env), /备份.*tags/)
  assert.equal(fs.readFileSync(f.file, 'utf8'), original)
})
