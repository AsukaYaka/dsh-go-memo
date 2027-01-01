// Pure lexical ranking. No filesystem, wall clock, usage feedback or model calls.
// A fact's relevance must not change merely because it was read in another turn.
const STOP = new Set(('the an and or of to in is are was were my your user how what why when should can could would please thanks').split(' '))
const FILLER = /为什么|怎么(?:样|办|回事)?|如何|什么|哪里|哪个|是否|想知道|还记得|用户|我的|你的|他的|她的|我们|你们|他们|这个|那个|一个|一些|时候|现在|之前|以后|应该|可以|需要|知道|还是|已经|今天|东西|问题|好的|谢谢/gu

/** Chinese bigrams and whole Latin words. Keep the public token API stable. */
export function tokens(text) {
  return new Set(tokenSequence(text))
}
function tokenSequence(text) {
  const s = String(text || '').normalize('NFKC').toLowerCase()
  const out = s.match(/[a-z0-9_]{2,}/g) || []
  for (const seg of s.match(/[\u4e00-\u9fff]+/g) || []) {
    if (seg.length === 1) out.push(seg)
    for (let i = 0; i + 2 <= seg.length; i++) out.push(seg.slice(i, i + 2))
  }
  return out
}

const SYNONYMS = {
  文件: ['目录', '路径', '文件夹'], 目录: ['文件夹', '路径', '文件'],
  安装: ['添加'], 启动: ['打开'], 角色卡: ['卡片'],
  删除: ['清理', '卸载'], 清理: ['删除', '卸载'],
  报错: ['出错', '失败', '崩溃'], 崩溃: ['报错', '失败'],
  模型: ['model', '大模型'], 版本: ['version', '发版'],
}
const terms = (text) => new Set([...tokens(String(text || '').replace(FILLER, ' '))].filter((t) => t.length >= 2 && !STOP.has(t)))
const compact = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')

export function rankLexical(query, notes, limit = 4) {
  const original = terms(query)
  if (!original.size) return []
  const weights = new Map([...original].map((t) => [t, 1]))
  for (const term of original) {
    for (const alias of SYNONYMS[term] || []) for (const alt of terms(alias)) {
      if (!weights.has(alt)) weights.set(alt, 0.45)
    }
  }
  const docs = notes.map((note) => {
    const body = terms(note.text), aliases = terms((note.aliases || []).join(' ')), tags = terms((note.tags || []).join(' '))
    const frequency = new Map()
    for (const t of tokenSequence(String(note.text || '').replace(FILLER, ' '))) frequency.set(t, (frequency.get(t) || 0) + 1)
    return { note, body, aliases, tags, frequency, all: new Set([...body, ...aliases, ...tags]) }
  })
  const df = new Map()
  for (const doc of docs) for (const term of doc.all) df.set(term, (df.get(term) || 0) + 1)
  const average = docs.reduce((n, d) => n + d.all.size, 0) / Math.max(1, docs.length)
  const phrase = compact(query)
  return docs.flatMap((doc) => {
    let score = 0
    const shared = []
    for (const [term, weight] of weights) {
      if (!doc.all.has(term)) continue
      shared.push(term)
      const fieldWeight = doc.body.has(term) ? 1 : doc.aliases.has(term) ? 0.9 : 0.55
      // Smoothed IDF with bounded length normalization; long notes do not win
      // simply by containing many overlapping Chinese bigrams.
      const idf = 1 + Math.log(1 + (docs.length - df.get(term) + 0.5) / (df.get(term) + 0.5))
      const length = 0.75 + 0.25 * doc.all.size / Math.max(1, average)
      const tf = doc.frequency.get(term) || 1
      score += weight * fieldWeight * idf * (tf * 2.2) / (tf + 1.2 * length)
    }
    if (!shared.length) return []
    const coverage = shared.filter((t) => original.has(t)).length / original.size
    score *= 0.7 + 0.3 * coverage
    if (phrase.length >= 2 && [doc.note.text, ...(doc.note.aliases || [])].some((s) => compact(s).includes(phrase))) score += 1.5
    return [{ note: doc.note, score, hits: shared.length, shared }]
  }).sort((a, b) => b.score - a.score || Number(b.note.ts) - Number(a.note.ts) || String(a.note.id).localeCompare(String(b.note.id)))
    .slice(0, Math.max(1, Math.floor(Number(limit) || 4)))
}
