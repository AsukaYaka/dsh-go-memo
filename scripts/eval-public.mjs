// Deterministic public lexical evaluation. Does not access DSH_HOME or models.
import fs from 'node:fs'
import path from 'node:path'
import { rankLexical, tokens } from '../dsh-go-memo/lib/retrieval.mjs'

const fixture = JSON.parse(fs.readFileSync(new URL('../test/fixtures/retrieval.json', import.meta.url), 'utf8'))
const notes = fixture.notes.map((n, i) => ({ ts: i + 1, ...n }))
// Frozen pre-refactor lexical baseline, without time/usage penalties. This gives
// the old implementation the benefit of its best-case fresh, unused corpus.
function baseline(query) {
  const q = tokens(query)
  const synonyms = {
    文件: ['目录', '路径', '文件夹'], 目录: ['文件夹', '路径', '文件'],
    装: ['安装', '添加'], 安装: ['装', '添加'], 开: ['启动', '打开'], 启动: ['开', '打开'],
    卡: ['角色卡', '卡片'], 角色卡: ['卡', '卡片'], 图: ['图片', '图像'], 删: ['删除', '清掉'],
    报错: ['出错', '失败', '崩'], 崩: ['报错', '崩溃', '失败'], 模型: ['model', '大模型'], 版本: ['version', '发版'],
  }
  for (const t of [...q]) for (const alt of synonyms[t] || []) q.add(alt)
  const docs = notes.map((note) => ({ note, terms: tokens([note.text, ...(note.tags || []), ...(note.aliases || [])].join(' ')) }))
  const df = new Map()
  for (const d of docs) for (const term of d.terms) df.set(term, (df.get(term) || 0) + 1)
  return docs.flatMap((d) => {
    const shared = [...q].filter((t) => d.terms.has(t))
    const score = shared.reduce((sum, term) => sum + Math.log(1 + notes.length / df.get(term)), 0)
    return shared.length >= 2 || shared.some((t) => t.length >= 2) && score >= 1 ? [{ note: d.note, score }] : []
  }).sort((a, b) => b.score - a.score || b.note.ts - a.note.ts).slice(0, 5)
}
function evaluate(search) {
  const rows = fixture.queries.map((item) => {
    const got = search(item.query).filter((h) => h.score >= 1).map((h) => h.note.id)
    const position = got.findIndex((id) => item.expect.includes(id))
    return { ...item, got, rank: position < 0 ? 0 : position + 1 }
  })
  const answerable = rows.filter((r) => r.expect.length), negatives = rows.filter((r) => !r.expect.length)
  return {
    hitAt1: answerable.filter((r) => r.rank === 1).length / answerable.length,
    hitAt3: answerable.filter((r) => r.rank > 0 && r.rank <= 3).length / answerable.length,
    mrrAt5: answerable.reduce((n, r) => n + (r.rank ? 1 / r.rank : 0), 0) / answerable.length,
    abstention: negatives.filter((r) => !r.got.length).length / negatives.length,
    rows,
  }
}
const report = {
  scope: '公开合成词面评测，不代表真实用户分布或语义模型准确率；baseline 保留原同义词扩展，不包含时间/使用惩罚。',
  notes: notes.length, queries: fixture.queries.length,
  baseline: evaluate(baseline), current: evaluate((q) => rankLexical(q, notes, 5)),
}
if (process.argv[2]) {
  const file = path.resolve(process.argv[2])
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n')
}
for (const name of ['baseline', 'current']) {
  const r = report[name], pct = (v) => (v * 100).toFixed(1) + '%'
  console.log(name + ': Hit@1 ' + pct(r.hitAt1) + ', Hit@3 ' + pct(r.hitAt3) + ', MRR@5 ' + r.mrrAt5.toFixed(3) + ', 无答案拒答 ' + pct(r.abstention))
}
for (const r of report.current.rows.filter((r) => r.expect.length ? r.rank !== 1 : r.got.length)) console.log(JSON.stringify(r))
if (report.current.hitAt1 < 0.85 || report.current.hitAt3 < 0.95 || report.current.abstention < 0.9) process.exitCode = 1
