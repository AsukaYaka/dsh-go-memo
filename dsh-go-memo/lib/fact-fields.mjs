import { createHash } from 'node:crypto'

export const factDigest = (text) => createHash('sha256').update(String(text || '').replace(/\s+/g, '').replace(/[。！？!?.,，、；;：:]+$/g, '').toLowerCase()).digest('hex').slice(0, 20)

// Keys identify a single mutable attribute; arbitrary preferences never overwrite
// one another just because both contain the word “喜欢”.
export function classifyFact(text) {
  const s = String(text || '').trim().replace(/[。.!！]+$/, '')
  const slots = [
    ['user.name', 'profile', /^(?:我叫|我的名字是|用户(?:叫|的名字是))\s*(.{1,30})$/u, '用户的名字是', ['姓名', '名字', '称呼']],
    ['user.home', 'profile', /^(?:我|用户)(?:现在|目前)?(?:居住在|住在)\s*(.{1,50})$/u, '用户住在', ['居住地', '住址', '城市']],
    ['user.name', 'profile', /^(?:my name is|User name:)\s+(.{1,50})$/i, 'User name: ', ['name']],
    ['user.home', 'profile', /^(?:I (?:currently )?live in|User (?:currently )?lives in)\s+(.{1,70})$/i, 'User lives in ', ['home', 'city']],
    ['preference.reply-language', 'preference', /^(?:用户希望用|(?:以后|今后|请|始终|一直|默认|都|给我|回答时|回复时|跟我|和我|只|用|使用|以|\s)*)(中文|英文|简体中文|繁体中文|英语)(?:回答|回复|交流|沟通)(?:我|问题|就好|即可|吧|就行|\s)*$/u, '用户希望用', ['回复语言', '语言', '回答偏好']],
    ['preference.reply-language', 'preference', /^(?:(?:please |always )?(?:answer|respond|reply)(?: to me)? in|User prefers replies in) (Chinese|English|Japanese|Spanish)$/i, 'User prefers replies in ', ['language', 'reply preference']],
  ]
  for (const [key, category, re, prefix, aliases] of slots) {
    const match = s.match(re)
    if (match && !/[，,；;？?。!！\n]|还是|假如|假设|如果|打算|\b(?:but|because|when|and|or)\b/i.test(match[1])) {
      return { key, category, text: prefix + match[1] + (key === 'preference.reply-language' && !/^User/.test(prefix) ? '回答' : ''), aliases }
    }
  }
  if (/^(?:我(?:更|最|一直)?(?:喜欢|偏好|习惯|不喜欢|讨厌)|用户(?:更|最|一直)?(?:喜欢|偏好|习惯|不喜欢|讨厌))/.test(s) || /^(?:I (?:prefer|like|dislike|love|hate)|User (?:prefers|likes|dislikes|loves|hates))\b/i.test(s)) {
    const canonical = s.replace(/^我/, '用户').replace(/^I (prefer|like|dislike|love|hate)\b/i, 'User $1s')
    return { key: 'preference.' + factDigest(canonical), category: 'preference', text: canonical, aliases: ['偏好', 'preference'] }
  }
  return null
}


// A free-form edit can change a note's subject. Reusing the old mutable key
// would let a later name/address correction silently overwrite that new fact.
export function refreshFactMetadata(text, previous) {
  const fact = classifyFact(text)
  if (fact) return { ...(previous || {}), key: fact.key, category: fact.category }
  if (/^(?:以后|今后|从现在起|始终|每次)(?:都|就|请|要|先|不要|别)/u.test(String(text || '').trim())) {
    return { ...(previous || {}), key: 'rule.' + factDigest(text), category: 'preference' }
  }
  if (String(previous?.key || '').startsWith('statement.')) {
    return { ...previous, key: 'statement.' + factDigest(text), category: 'fact' }
  }
  return undefined
}
