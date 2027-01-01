import fs from 'node:fs'
import path from 'node:path'
import { readNotes, memoRoot, noteIndexText } from '../store.js'

export const PAGE_SIZE = 12
export const noteTime = (n) => Number(n.eTs || n.ts || 0)
export function dateLabel(ts) {
  const d = new Date(Number(ts))
  if (!Number.isFinite(d.getTime()) || !Number(ts)) return '时间未记录'
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
let cache = { key: '', value: null }
export function snapshot(env = process.env) {
  const file = path.join(memoRoot(env), 'notes.jsonl')
  let key = file
  try {
    const s = fs.statSync(file, { bigint: true })
    key += ':' + s.ino + ':' + s.size + ':' + s.mtimeNs + ':' + s.ctimeNs
  } catch {
    key += ':missing'
  }
  if (cache.key === key) return cache.value
  const notes = readNotes(env)
  const active = notes
    .filter((n) => !n.deleted && !n.supersededBy)
    .sort((a, b) => noteTime(b) - noteTime(a) || a.id.localeCompare(b.id))
  const counts = new Map()
  for (const note of active)
    for (const tag of new Set(note.tags || [])) counts.set(tag, (counts.get(tag) || 0) + 1)
  const tags = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }))
  const value = {
    notes,
    active,
    tags,
    byId: new Map(notes.map((n) => [n.id, n])),
    trash: notes.filter((n) => n.deleted),
    pinned: active.filter((n) => n.pinned),
  }
  cache = { key, value }
  return value
}

export function filterNotes(notes, state) {
  const terms = state.query
    .toLowerCase()
    .split(/[\s,，、]+/)
    .filter(Boolean)
  const days = state.range === '7d' ? 7 : state.range === '30d' ? 30 : 0
  return notes.filter(
    (n) =>
      (!state.src || state.src === 'all' || (n.tags || []).includes(state.src)) &&
      (!state.cat ||
        state.cat === 'all' ||
        (state.cat === '__none' ? !(n.tags || []).length : (n.tags || []).includes(state.cat))) &&
      (!days || noteTime(n) >= Date.now() - days * 86400000) &&
      terms.every((term) => noteIndexText(n).toLowerCase().includes(term)),
  )
}

export function pageOf(notes, state) {
  const pages = Math.max(1, Math.ceil(notes.length / PAGE_SIZE))
  state.page = Math.min(pages - 1, Math.max(0, Math.floor(state.page) || 0))
  return {
    items: notes.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE),
    pages,
    index: state.page,
  }
}

export function monthsOf(notes) {
  const months = new Map()
  for (const n of notes) {
    if (!n.eTs) continue
    const key = dateLabel(n.eTs).slice(0, 7)
    if (!months.has(key)) months.set(key, [])
    months.get(key).push(n)
  }
  return [...months].sort((a, b) => b[0].localeCompare(a[0]))
}

export function randomNotes(notes, seed) {
  let x = seed >>> 0
  return notes
    .map((note) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0
      return { note, rank: x }
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8)
    .map((x) => x.note)
}

export function backupFiles(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => /^memo-backup-.*\.json$/.test(name))
      .flatMap((name) => {
        const file = path.join(dir, name)
        try {
          const stat = fs.statSync(file)
          return stat.isFile() ? [{ name, file, ts: stat.mtimeMs, size: stat.size }] : []
        } catch {
          return []
        }
      })
      .sort((a, b) => b.ts - a.ts)
  } catch {
    return []
  }
}
