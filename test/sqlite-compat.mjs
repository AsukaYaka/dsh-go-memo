import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { catalog, link, neighbors, rebuild, searchFts, topicPack } from '../dsh-go-memo/lib/db.js'
import { addNote, memoFile, setDeleted, updateNote } from '../dsh-go-memo/lib/store.js'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-sqlite-compat-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { DSH_HOME: home }
}

function withoutFts(t) {
  let disabled = true
  const exec = DatabaseSync.prototype.exec, prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (disabled && /using\s+fts5\b/i.test(sql)) throw new Error('no such module: fts5')
    assert.ok(!disabled || !/\b(?:from|into|table)\s+fts\b/i.test(sql), 'unsupported FTS table must remain untouched')
    return exec.call(this, sql)
  })
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    assert.ok(!disabled || !/\bfts\b/i.test(sql), 'unsupported FTS table must not be queried')
    return prepare.call(this, sql)
  })
  return () => { disabled = false }
}

function supportsFts() {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('create virtual table probe using fts5(tok)')
    return true
  } catch (error) {
    if (/no such module:\s*fts5/i.test(String(error?.message || error))) return false
    throw error
  } finally { db.close() }
}

test('缺少 FTS5 时主题、图谱、中文正文和别名检索仍可用', (t) => {
  const env = fixture(t)
  const a = addNote({ text: '酒馆数据在 App 私有目录', tags: ['酒馆'], aliases: ['私藏位置'] }, env)
  const b = addNote({ text: '角色卡文件与 manifest 保持同步', tags: ['酒馆'] }, env)
  const old = addNote({ text: '过时网络路线', tags: ['网络'] }, env)
  updateNote(old.id, { text: '新的网络路线' }, env)
  const deleted = addNote({ text: '已删除内容测试', tags: ['网络'] }, env)
  setDeleted(deleted.id, true, env)
  link(a.id, b.id, 'depends', '', env)
  withoutFts(t)
  assert.equal(rebuild(env).notes, 5)
  assert.equal(rebuild(env).rebuilt, false)
  assert.equal(catalog(env).find((topic) => topic.id === 'tavern').count, 2)
  assert.match(topicPack('tavern', env).text, /私有目录/)
  assert.equal(neighbors(a.id, env)[0].dst, b.id)
  assert.equal(searchFts('酒馆 私有目录', env)[0].id, a.id)
  assert.equal(searchFts('私藏位置', env)[0].id, a.id)
  assert.equal(searchFts('过时', env).length, 0)
  assert.equal(searchFts('已删除', env).length, 0)
  assert.equal(searchFts('量子纠缠', env).length, 0)
  assert.equal(searchFts('酒馆 角色卡', env, 1).length, 1)
})

test('已有 FTS 缓存换到无模块运行时仍可读取，恢复能力后自动重建', (t) => {
  if (!supportsFts()) return t.skip('此运行时本身没有 FTS5；真实无模块路径由前一项覆盖')
  const env = fixture(t)
  addNote({ text: '酒馆内容最初版本', tags: ['酒馆'] }, env)
  rebuild(env)
  const restoreFts = withoutFts(t)
  assert.equal(rebuild(env).rebuilt, true, '后端变更时应重建普通缓存')
  const added = addNote({ text: '新增索引数据位于私有目录', tags: ['酒馆'] }, env)
  assert.equal(searchFts('私有目录', env)[0].id, added.id)
  const noFts = new DatabaseSync(memoFile('index.sqlite', env))
  try { assert.equal(noFts.prepare("select v from meta where k = 'search-backend'").get().v, 'lexical') } finally { noFts.close() }
  restoreFts()
  assert.equal(rebuild(env).rebuilt, true, '能力恢复后不能复用未更新的 FTS 索引')
  assert.equal(searchFts('私有目录', env)[0].id, added.id)
  const withFts = new DatabaseSync(memoFile('index.sqlite', env))
  try { assert.equal(withFts.prepare("select v from meta where k = 'search-backend'").get().v, 'fts5') } finally { withFts.close() }
})

test('FTS 查询失败时返回真源词面结果，不把索引故障当作没有记忆', (t) => {
  if (!supportsFts()) return t.skip('此运行时没有 FTS5，已经直接使用词面检索')
  const env = fixture(t)
  const note = addNote({ text: '团子是用户的猫' }, env)
  rebuild(env)
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    if (/\bfts\s+match\b/i.test(sql)) throw new Error('simulated FTS query failure')
    return prepare.call(this, sql)
  })
  assert.equal(searchFts('团子', env)[0].id, note.id)
})
