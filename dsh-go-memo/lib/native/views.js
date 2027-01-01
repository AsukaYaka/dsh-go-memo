// Only documented DSH Go v2 components. Geometry and colors follow the app.
import { noteKind } from '../store.js'
import { dateLabel, noteTime, pageOf, filterNotes, monthsOf, randomNotes } from './data.js'

const bind = (key) => ({ $: 'data.' + key })
const text = (value, size = 'body', tone) => ({
  type: 'text',
  text: String(value),
  ...(tone && { tone }),
  style: { size },
})
const caption = (value) => text(value, 'caption', 'muted')
const heading = (value) => ({ type: 'text', text: value, style: { size: 'subtitle', weight: 'semibold' } })
const button = (label, action, icon, primary = false) => ({ label, action, ...(icon && { icon }), ...(primary && { style: 'primary' }) })
const actions = (...items) => ({ type: 'actions', items: items.filter(Boolean) })
const stack = (...children) => ({
  type: 'stack',
  style: { gap: 'M' },
  children: children.flat().filter(Boolean),
})
const card = (...children) => ({ ...stack(...children), style: { card: 'surface', padding: 'M', gap: 'S' } })
const fold = (label, ...children) => ({
  type: 'collapsible',
  label,
  expanded: false,
  children: children.flat().filter(Boolean),
})
const field = (key, label, extra = {}) => ({
  type: 'textField',
  label,
  bind: 'data.' + key,
  maxLength: 80,
  ...extra,
})
const select = (key, label, pairs, extra = {}) => ({
  type: 'select',
  bind: 'data.' + key,
  label,
  options: pairs.map(([value, label]) => ({ value, label })),
  ...extra,
})
const numeric = (key, label, min, max, step = 1) => ({
  type: 'number',
  label,
  bind: 'data.' + key,
  min,
  max,
  step,
})
const form = (submit, submitLabel, ...children) => ({
  type: 'form',
  submit,
  submitLabel,
  children: children.flat().filter(Boolean),
})
const empty = (title, message, icon = 'note') => ({ type: 'emptyState', title, message, icon })
const link = (title, subtitle, action, icon, trailing) => ({
  title,
  ...(subtitle && { subtitle }),
  action,
  ...(icon && { icon }),
  ...(trailing && { trailing }),
})
const list = (items) => ({ type: 'list', items })
const callout = (value, tone = 'info') => ({ type: 'callout', text: value, tone })
const act = (id, args) => ({ id, args })
const back = (label = '返回') => actions(button(label, 'page-back', 'reply'))
const timeLabel = (ts) => {
  const d = new Date(Number(ts))
  return dateLabel(ts) + (Number.isFinite(d.getTime()) && Number(ts) ? ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : '')
}

export function noteRow(note, extra = {}) {
  return {
    title: String(note.text).replace(/\s+/g, ' ').slice(0, 72),
    subtitle: [dateLabel(noteTime(note)), ...(note.tags || []).slice(0, 2)].join(' · '),
    icon: note.pinned ? 'pin' : 'note',
    action: act('open-note', { id: note.id }),
    ...extra,
  }
}

function paged(notes, state, message = '试试其他关键词，或清除筛选条件。') {
  const page = pageOf(notes, state)
  return [
    notes.length ? list(page.items.map((n) => noteRow(n))) : empty('没有找到记忆', message, 'search'),
    page.pages > 1 &&
      stack(
        caption('第 ' + (page.index + 1) + ' / ' + page.pages + ' 页 · 共 ' + notes.length + ' 条'),
        actions(
          page.index > 0 && button('上一页', 'page-prev', 'reply'),
          page.index + 1 < page.pages && button('下一页', 'page-next', 'more'),
        ),
      ),
  ].filter(Boolean)
}

function memoryStatus(cfg) {
  if (!cfg.enabled) return {
    title: '记忆已暂停', tone: 'muted',
    detail: '暂不保存，也不自动使用记忆。已有内容仍可查看、忘记或移除，随时可以继续。',
  }
  if (!cfg.autoInject) return {
    title: '自动补充背景已关闭', tone: 'warn',
    detail: cfg.extract === 'off'
      ? '不会自动记录新内容，也不会在 DSH 回答前补充旧记忆。仍可手动管理。'
      : '仍按你选择的方式记录，但 DSH 回答前不会自动带上旧记忆。',
  }
  if (cfg.extract === 'off') return {
    title: '只使用已保存的记忆', tone: 'info',
    detail: '回答时会参考相关背景。自动记录已关闭，需要时可以手动记一条。',
  }
  if (cfg.extract === 'api') return {
    title: '新记忆由你确认', tone: 'info',
    detail: '回答时会参考相关背景。额外服务提取的新内容，确认后才会记住。',
  }
  if (cfg.extract === 'host') return {
    title: '当前模型帮助记忆', tone: 'good',
    detail: '回答时自动补充背景，由当前对话模型判断和保存值得记住的内容。',
  }
  return {
    title: '记忆正在工作', tone: 'good',
    detail: '直接聊天即可。明确的个人事实及时记下，相关背景会在后续 DSH 对话中自动补充。',
  }
}

function useSummary(m) {
  if (!m.hasSession) return '在具体对话中打开，可查看那次回答用了什么背景。'
  if (!m.inject) return '这段对话还没有 DSH 记忆使用记录。'
  const count = m.inject.injected?.length || 0
  return count ? '最近一次 DSH 回答前补充了 ' + count + ' 条背景。' : '最近一次没有补充记忆，点开查看。'
}

function home(m) {
  const { snap, cfg } = m
  const status = memoryStatus(cfg)
  const profile = snap.active.filter((n) => ['profile', 'preference'].includes(n.memory?.category))
  const recent = [...snap.active].sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0) || a.id.localeCompare(b.id))
  return [
    {
      type: 'text', text: snap.active.length ? '聊过的事，接着聊' : '让每次聊天，都接得上',
      style: { size: 'title', weight: 'bold' },
    },
    caption(snap.active.length ? '已记住 ' + snap.active.length + ' 件事，你随时可以修改或忘记。' : '记住你的偏好和背景，新对话也不用从头介绍。'),
    card(
      { type: 'badge', text: status.title, tone: status.tone },
      text(status.detail),
      actions(
        !cfg.enabled && button('继续使用记忆', 'resume-memory', 'play', true),
        cfg.enabled && cfg.extract === 'off' && button('开启智能记忆', 'enable-memory', 'sparkle', true),
        cfg.enabled && !cfg.autoInject && cfg.extract !== 'off' && button('调整自动使用', 'open-tidy', 'settings'),
        button('怎样使用', 'open-guide', 'question'),
      ),
    ),
    actions(button('记一条', 'open-write', 'add', true), button('查看全部', 'browse-all', 'list')),
    profile.length > 0 && card(
      heading('关于你'),
      list(profile.slice(0, 3).map((n) => noteRow(n, { subtitle: n.memory?.category === 'preference' ? '你的偏好' : '你说过的个人背景' }))),
      actions(button('查看关于你的记忆', 'open-profile', 'user')),
    ),
    snap.active.length
      ? stack(
          heading('最近记住的事'),
          list(recent.slice(0, 5).map((n) => noteRow(n, { subtitle: '记于 ' + dateLabel(n.ts) }))),
        )
      : empty('可以直接开始聊天', '告诉 AI 你的偏好，或说「记住：以后回答简短一些」。示例不会自动存入记忆。', 'chat'),
    list([link('这次用到什么', useSummary(m), 'open-inject', 'history')]),
    caption('记忆保存在当前主机。无需另配密钥或下载模型，即可开始使用。'),
  ]
}

function search(m) {
  const { state: s, snap, history } = m
  const tags = snap.tags.slice(0, 20).map((t) => [t.tag, t.tag + ' · ' + t.count])
  if (s.cat && !['all', '__none'].includes(s.cat) && !tags.some(([v]) => v === s.cat))
    tags.push([s.cat, s.cat])
  const notes = filterNotes(snap.active, s)
  return [
    heading('全部记忆'),
    caption('点开一条即可修改或忘记。'),
    form(
      'search',
      '搜索',
      field('query', '想找什么', { placeholder: '搜索人物、偏好或一件事' }),
      fold(
        '筛选条件',
        select('cat', '分类', [['all', '全部标签'], ['__none', '未分类'], ...tags]),
        select('range', '时间', [
          ['all', '全部时间'],
          ['7d', '近 7 天'],
          ['30d', '近 30 天'],
        ]),
        select('src', '来源', [
          ['all', '全部来源'],
          ...[
            ...new Set([
              ...m.cfg.eventSources,
              ...snap.tags.filter((t) => t.count > snap.active.length / 2).map((t) => t.tag),
              ...(s.src !== 'all' ? [s.src] : []),
            ]),
          ]
            .slice(0, 23)
            .map((t) => [t, t]),
        ]),
      ),
    ),
    actions(
      button('记一条', 'open-write', 'add'),
      button('按意思找', 'open-semantic', 'sparkle'),
      Boolean(s.query || s.cat || s.src !== 'all' || s.range !== 'all') && button('清除筛选', 'clear-filter', 'clear'),
    ),
    !s.query &&
      history.length > 0 &&
      fold(
        '最近搜索',
        list(history.map((q) => link(q, '', act('search-hit', { q }), 'history'))),
        actions(button('清空历史', 'hist-clear', 'clear')),
      ),
    caption(notes.length + ' 条结果' + (s.query ? ' · ' + s.query : '')),
    ...paged(notes, s),
    notes.length > 0 &&
      Boolean(s.query || s.cat || s.src !== 'all' || s.range !== 'all') &&
      fold(
        '整理这些结果',
        form('bulk-tag-prepare', '预览批量添加标签', field('tag', '标签', { maxLength: 12 })),
      ),
  ]
}

function review(m) {
  const { state: s, snap } = m
  const months = monthsOf(snap.active)
  if (s.sub === 'month') {
    const notes = months.find(([key]) => key === s.month)?.[1] || []
    return [heading(s.month), ...paged(notes, s), back('返回时间轴')]
  }
  if (s.sub === 'random')
    return [
      heading('随机重温'),
      caption('重新遇见一些可能忘了的记录。'),
      list(randomNotes(snap.active, s.seed).map((n) => noteRow(n))),
      actions(button('换一批', 'again-shuffle', 'refresh')),
      back('返回时间轴'),
    ]
  if (s.sub === 'year') {
    const years = new Map()
    for (const [month, notes] of months) {
      const y = month.slice(0, 4)
      years.set(y, (years.get(y) || 0) + notes.length)
    }
    return [
      heading('这一年'),
      ...[...years]
        .slice(s.page * 6, s.page * 6 + 6)
        .map(([y, n]) =>
          card(
            heading(y + ' · ' + n + ' 条'),
            list(
              months
                .filter(([k]) => k.startsWith(y))
                .map(([key, rows]) =>
                  link(key, '', act('open-month', { m: key }), 'calendar', rows.length + ' 条'),
                ),
            ),
          ),
        ),
      years.size > 6 &&
        actions(
          s.page > 0 && button('上一页', 'page-prev', 'reply'),
          (s.page + 1) * 6 < years.size && button('下一页', 'page-next', 'more'),
        ),
      back('返回时间轴'),
    ]
  }
  return []
}

function manage(m) {
  const { snap, cfg, pendingCount } = m
  const status = memoryStatus(cfg)
  return [
    heading('记忆设置'),
    { type: 'badge', text: status.title, tone: status.tone },
    form(
      'save-preferences', '保存偏好',
      select('enabled', '使用记忆', [['on', '开启'], ['off', '暂停保存和使用']]),
      select('autoInject', '回答前自动补充背景', [['on', '开启'], ['off', '关闭']]),
      select('extractMode', '怎样记住新内容', [
        ['auto', '智能记忆（推荐）'], ['off', '由我手动记录'],
        ['host', '交给当前对话模型'], ['api', '额外服务提取，逐条确认'],
      ]),
    ),
    caption('暂停会保留已有记忆。自动补充背景用于 DSH 对话；外部 Agent 的用法见「怎样使用」。'),
    pendingCount > 0 && list([link('有 ' + pendingCount + ' 条新记忆待确认', '核对内容和出处后再记住', 'open-cands', 'check')]),
    card(
      heading('你的数据'),
      list([
        link('关于你的记忆', '查看已保存的个人背景和偏好', 'open-profile', 'user'),
        link('回收站', '恢复或移除已忘记的内容', 'open-trash', 'archive', snap.trash.length + ' 条'),
        link('备份与导出', '保存副本，或从备份恢复', 'open-backups', 'save'),
        link('回顾往事', '按月份翻阅，或随机重温', 'open-again', 'history'),
      ]),
    ),
    fold(
      '进阶选项',
      list([
        link('回答背景与检索参数', '条数、字数和有效期', 'open-settings', 'settings'),
        link('记录方式与额外服务', cfg.extract === 'api' ? '正在使用额外服务' : '当前模式无需额外服务', 'open-extract-set', 'robot'),
        link('按意思查找', '可选的本地模型', 'open-model', 'sparkle'),
        link('整理记忆', '标签、常驻与重复检查', 'open-organize', 'folder'),
        link('检查运行状态', '源数据、写锁与备份状态', 'open-health', 'wrench'),
      ]),
    ),
    list([
      link('怎样使用', '跨对话记忆、修改与忘记', 'open-guide', 'question'),
      link('关于与反馈', '版本 ' + m.version, 'open-about', 'info'),
    ]),
  ]
}

function organize(m) {
  return [
    heading('整理记忆'),
    list([
      link('待确认', '审核额外服务提取的内容', 'open-cands', 'check', m.pendingCount + ' 条'),
      link('分类与标签', '浏览、合并与批量整理', 'open-cats', 'folder', m.snap.tags.length + ' 个'),
      link('常驻记忆', '优先提供的长期口径', 'open-pinned', 'pin', m.snap.pinned.length + ' 条'),
      link('重复与矛盾', '对照原文后再处理', 'open-conflicts', 'search'),
    ]),
    back(),
  ]
}

function guide(m) {
  const bridge = m.bridge?.state
  const bridgeText = bridge === 'ready'
    ? '外部 Agent 的记忆工具已注册。升级后新建会话，让 Codex、Claude 等客户端发现 memo 工具；它们需在每轮调用 memo_context 才能取得背景。'
    : bridge === 'unsupported'
      ? '当前桥接不支持向外部 Agent 提供记忆工具。DSH 对话可正常使用；外部 Agent 需升级主机桥接。'
      : bridge === 'error'
        ? '外部 Agent 的记忆工具暂未连接。可先使用 DSH 对话，并在检查运行状态或重启引擎后重试。'
        : 'DSH 对话会自动补充背景。外部 Agent 还需兼容的主机桥接与 memo 工具；是否读写记忆取决于客户端和模型。'
  return [
    heading('不必学设置，直接聊'),
    { type: 'steps', items: [
      { label: '告诉它一件值得记住的事', status: 'current', detail: '例如「以后回答简短一些」。个人背景、稳定偏好适合长期记住。' },
      { label: '新建对话，接着聊', status: 'todo', detail: '相关背景会在 DSH 回答前补充，不需要重新介绍。保存结果可在首页核对。' },
      { label: '有变化，就纠正', status: 'todo', detail: '直接说明新情况；也可点开记忆修改，或点「忘记这条」。' },
    ] },
    card(
      heading('试一试'),
      caption('按钮只把示例放进输入框，由你决定是否发送。请按真实偏好修改。'),
      actions(button('填写第一句话', 'demo-first', 'chat', true), button('填写新对话追问', 'demo-recall', 'reply')),
    ),
    fold(
      '记住什么，由你决定',
      text('记忆会参考你明确说过的长期事实和偏好。临时任务、引用、猜测和密码密钥不应保存。'),
      text('说「这轮别记」可阻止本轮保存；这不会删除聊天记录或关闭已有背景的读取。'),
      text('忘记会停止后续使用并移入回收站。本机历史和已有备份仍可能保留。'),
    ),
    fold('Codex、Claude 等外部 Agent', text(bridgeText), caption('同一主机共享记忆，不同主机不会自动同步。')),
    list([link('查看这次用到的背景', useSummary(m), 'open-inject', 'history')]),
    back(),
  ]
}

function detail(m) {
  const { state: s, snap } = m
  const n = snap.byId.get(s.openId)
  if (!n) return [empty('这条记忆已不存在', '返回列表重新选择。'), back()]
  const active = !n.deleted && !n.supersededBy
  if (s.edit && active)
    return [
      heading('修改记忆'),
      caption('写下现在的情况，保存后会保留旧版本。'),
      form('save-edit', '保存修改', field('editText', '记忆内容', { multiline: true, maxLines: 8, maxLength: 1000 })),
      actions(button('取消修改', 'edit-cancel', 'reply')),
    ]
  return [
    back('返回记忆列表'),
    s.notice && callout(s.notice, 'good'),
    n.deleted && callout('已经忘记这条，不会再用来补充回答。可从回收站恢复。', 'warn'),
    n.supersededBy && callout('这是旧版本。后续回答会使用修改后的记忆。'),
    card(
      text(n.text),
      caption(dateLabel(noteTime(n)) + ' · ' + (noteKind(n) === 'event' ? '一段经历' : '长期记忆')),
    ),
    n.supersededBy && actions(button('查看现在的记忆', act('open-note', { id: n.supersededBy }), 'reply', true)),
    active && actions(
      button(String(n.text).length > 1000 ? '在对话中修改' : '修改', 'open-edit', 'edit', true),
      button(s.confirm === 'forget:' + n.id ? '确认忘记这条' : '忘记这条', 'forget', 'archive'),
    ),
    s.confirm === 'forget:' + n.id && callout('确认后，这条不再用于后续回答，并移入回收站。旧版本和已有备份可能保留。', 'warn'),
    s.confirm === 'purge:' + n.id && callout('确认后从当前记忆库移除。为防误删会保留本机快照，已有备份不会一起删除。', 'warn'),
    s.confirm === 'restore:' + n.id && callout(n.supersededBy
      ? '这是已被更新的旧版本，请打开当前记忆。'
      : '确认后，这条将重新参与后续回答的背景检索。'),
    s.confirm && actions(button('取消操作', 'cancel-confirm', 'clear')),
    active && fold(
      '更多操作',
      caption('常驻记忆会优先补充，仍受每轮条数和字数限制。'),
      actions(button(n.pinned ? '取消常驻' : '设为常驻', 'pin-note', 'pin'), button('复制内容', 'copy-note', 'copy')),
      form('add-tag', '添加标签', field('tag', '新标签', { maxLength: 12 })),
      (n.tags || []).length > 0 && form('remove-tag', '移除标签', select('removeTag', '已有标签', (n.tags || []).slice(0, 24).map((t) => [t, t]))),
      form('set-kind', '更改类型', select('kind', '记忆类型', [['fact', '长期事实'], ['event', '生活事件']])),
    ),
    fold(
      '来源与修改历史',
      { type: 'keyValue', items: [
        ['记下的时间', dateLabel(n.ts)],
        ...(n.eTs ? [['事情发生的时间', dateLabel(n.eTs)]] : []),
        ['怎么记下的', String(n.evidence || '手动记录').slice(0, 160)],
        ...((n.tags || []).length ? [['标签', n.tags.join(' · ').slice(0, 200)]] : []),
      ] },
      m.related?.length ? list(m.related.slice(0, 8).map((n) => noteRow(n))) : caption('暂无关联记忆。'),
      ...snap.notes.filter((old) => old.supersededBy === n.id).slice(0, 8).map((old) =>
        actions(button('查看上一版本', act('open-note', { id: old.id }), 'history'))),
      caption('记录编号：' + n.id),
    ),
    n.deleted && actions(
      !n.supersededBy && button(s.confirm === 'restore:' + n.id ? '确认恢复' : '恢复这条', 'restore', 'refresh'),
      button(s.confirm === 'purge:' + n.id ? '确认从库中移除' : '从库中移除', 'purge', 'delete'),
    ),
  ]
}

function settings() {
  const onOff = [
    ['on', '开启'],
    ['off', '关闭'],
  ]
  return [
    heading('回答背景与检索参数'),
    form(
      'save-settings',
      '保存参数',
      card(
        heading('记忆与回答'),
        select('enabled', '使用记忆', onOff),
        select('autoInject', '回答前自动补充背景', onOff),
        numeric('recallLimit', '每轮最多提供几条背景', 1, 10),
        numeric('injectBudget', '背景内容字数上限', 120, 2000),
      ),
      fold(
        '检索与归档',
        select('semantic', '语义检索', [
          ['auto', '自动使用本地模型'],
          ['off', '仅关键词'],
        ]),
        numeric('semanticMinScore', '语义命中门槛', 0.3, 0.95, 0.01),
        numeric('minScore', '关键词命中门槛', 0, 20),
        numeric('minQueryChars', '最短问题字数', 1, 50),
        numeric('expireDays', '只使用多少天内的记忆（0 为不限）', 0, 3650),
        numeric('archiveEvery', '每多少轮提醒归档（0 为关闭）', 0, 100),
      ),
      fold(
        '自动提取频率',
        numeric('extractEvery', '每隔几轮提取', 1, 50),
        numeric('extractMinChars', '提取最短字数', 4, 500),
      ),
    ),
    list([
      link('本地语义模型', '', 'open-model', 'sparkle'),
      link('自动提取与 API', '', 'open-extract-set', 'robot'),
      link('来源名单', '', 'open-sources', 'folder'),
    ]),
    back(),
  ]
}

function modelView() {
  return [
    heading('本地语义模型'),
    caption('bge-small-zh · 约 24 MB · 512 维 · CPU 本地运行'),
    { type: 'callout', text: bind('modelMessage'), tone: bind('modelTone') },
    { type: 'progress', value: bind('modelPercent'), max: 100, label: bind('modelPhase') },
    { type: 'keyValue', items: bind('modelDetails') },
    { type: 'actions', items: bind('modelActions') },
    caption(
      '首次安装需要联网。依赖只使用预编译包，自动检测 arm64；完成后会执行一次真实推理。安装中可以离开此页。',
    ),
    actions(button('刷新状态', 'model-refresh', 'refresh')),
    fold('索引维护', actions(button('重建语义索引', 'sem-rebuild', 'refresh'))),
    fold(
      '安装说明',
      caption(
        'Python 与 onnxruntime、tokenizers 放在本机运行环境。模型文件校验通过后才替换旧文件，失败可重试；已有的完整文件会复用。',
      ),
    ),
    back(),
  ]
}

function extraction(m) {
  const { cfg } = m
  return [
    heading('怎样记住新内容'),
    caption('推荐智能记忆：明确的个人事实即时保存，复杂事实由当前对话模型整理；额外 API 提取的内容先进入待确认。'),
    form(
      'pick-extract',
      '保存提取方式',
      select('extractMode', '提取方式', [
        ['auto', '智能记忆（推荐）'],
        ['off', '关闭'],
        ['host', '宿主模型'],
        ['api', '外部 API'],
      ]),
    ),
    cfg.extract === 'api' && card(
      heading('额外服务连接'),
      caption('开启外部 API 后会向填写的服务发送相关对话，并产生调用费用。密钥保存后不回显。'),
      form(
        'save-extract-api',
        '保存连接',
        field('baseURL', 'API 地址', { maxLength: 300 }),
        field('model', '模型 ID', { maxLength: 80 }),
        field('apiKey', 'API Key', {
          maxLength: 256,
          placeholder: cfg.extractApi.apiKey ? '已保存，留空保持原样' : '填写密钥',
        }),
      ),
      actions(button('测试连接', 'test-api', 'refresh'), button('清空密钥', 'clear-api-key', 'clear')),
      { type: 'text', text: bind('apiTestMessage'), tone: 'muted' },
    ),
    back(),
  ]
}

function secondary(m) {
  const { state: s, snap } = m
  switch (s.sub) {
    case 'guide':
      return guide(m)
    case 'organize':
      return organize(m)
    case 'profile':
      return [
        heading('关于你的记忆'),
        caption('这里是已保存的个人背景和偏好。点开可修改或忘记；实际使用仍受相关性和背景字数限制。'),
        ...paged(snap.active.filter((n) => ['profile', 'preference'].includes(n.memory?.category)), s, '开始聊天后，这里会逐渐记住你明确说过的个人事实和偏好。'),
        back(),
      ]
    case 'write':
      return [
        heading('记一条'),
        form(
          'save-note',
          '保存记忆',
          field('text', '记住什么', {
            multiline: true,
            maxLines: 6,
            maxLength: 1000,
            placeholder: '写下以后还会用到的事实或经历',
          }),
          fold(
            '分类与标签（可选）',
            select('kind', '类型', [
              ['fact', '长期事实'],
              ['event', '生活事件'],
            ]),
            field('tags', '标签', { placeholder: '用逗号分隔，最多 8 个' }),
          ),
        ),
        back(),
      ]
    case 'settings':
      return settings()
    case 'model':
    case 'sem':
      return modelView()
    case 'semantic':
      return [
        heading('按意思找'),
        caption('用一句自然的话描述想找的内容。结果可以点开查看全文。'),
        form('semantic-search', '按意思找', field('semanticQuery', '想找什么', { maxLength: 200 })),
        { type: 'text', text: bind('semanticMessage'), tone: 'muted' },
        { type: 'list', items: bind('semanticItems') },
        actions(button('本地语义模型', 'open-model', 'sparkle')),
        back(),
      ]
    case 'pinned':
      return [
        heading('常驻记忆'),
        caption('这些内容会优先作为背景提供，仍受每轮条数和字数限制。适合稳定、简短的偏好。'),
        ...paged(snap.pinned, s),
        back(),
      ]
    case 'cats':
      return [
        heading('分类与标签'),
        list(
          snap.tags
            .slice(s.page * 40, s.page * 40 + 40)
            .map(({ tag, count }) => link(tag, '', act('pick-cat', { cat: tag }), 'folder', count + ' 条')),
        ),
        snap.tags.length > 40 &&
          actions(
            s.page > 0 && button('上一页', 'page-prev', 'reply'),
            (s.page + 1) * 40 < snap.tags.length && button('下一页', 'page-next', 'more'),
          ),
        actions(button('合并与删除标签', 'open-tags', 'edit')),
        back(),
      ]
    case 'tags':
      return [
        heading('合并标签'),
        caption('只修改标签，记忆原文与版本保持不变。'),
        form(
          'merge-tags',
          s.confirm.startsWith('merge:') ? '确认合并' : '预览合并',
          field('tagFrom', '原标签', { maxLength: 12 }),
          field('tagTo', '目标标签', { maxLength: 12 }),
        ),
        fold(
          '移除标签',
          form(
            'delete-tag',
            s.confirm.startsWith('delete:') ? '确认删除标签' : '预览删除',
            field('tagDelete', '标签名称', { maxLength: 12 }),
          ),
        ),
        back(),
      ]
    case 'sources':
      return [
        heading('来源名单'),
        caption('带有这些来源标签的条目默认属于生活事件。'),
        form(
          'save-sources',
          '保存来源',
          field('sources', '来源标签', { maxLength: 200, placeholder: '用逗号分隔' }),
        ),
        back(),
      ]
    case 'trash':
    case 'trash-group':
      return [
        heading('回收站'),
        caption('点开一条后恢复或永久删除。永久删除前会保留快照。'),
        ...paged(snap.trash, s, '回收站是空的。'),
        back(),
      ]
    case 'extract-set':
      return extraction(m)
    case 'cands':
      return [
        heading('待确认'),
        caption('核对内容和出处后再收下。'),
        ...paged(
          m.candidates.map((c) => ({ id: c.id, text: c.candidate?.text || '', ts: c.ts })),
          s,
        ).map((node) =>
          node.type === 'list'
            ? list(
                node.items.map((item) => ({
                  ...item,
                  action: act('open-cand', { id: item.action.args.id }),
                })),
              )
            : node,
        ),
        back(),
      ]
    case 'cand': {
      const c = m.candidates.find((c) => c.id === s.candId)
      return c
        ? [
            heading(c.candidate?.action === 'update' ? '确认修改建议' : '确认新增记忆'),
            card(
              text(c.candidate?.text || ''),
              caption(String(c.source?.prompt || c.why || '').slice(0, 200)),
            ),
            c.candidate?.targetId &&
              snap.byId.has(c.candidate.targetId) &&
              card(heading('原记忆'), text(snap.byId.get(c.candidate.targetId).text)),
            form(
              'cand-accept-edit',
              '按修改后的内容收下',
              field('candText', '核对正文', { multiline: true, maxLength: 1000, maxLines: 6 }),
            ),
            actions(
              button('直接收下', 'cand-accept', 'check'),
              button(s.confirm === 'cand-reject:' + c.id ? '确认忽略' : '忽略', 'cand-reject', 'clear'),
            ),
            back('返回待确认'),
          ]
        : [empty('这条建议已处理', '返回列表查看其他建议。'), back()]
    }
    case 'conflicts':
      return [
        heading('需要确认的矛盾'),
        caption('规则检测只提供线索，请核对原文。不同时间的取值可能只是变化。'),
        actions(button('检查相似记忆', 'open-dup', 'search')),
        ...paged(
          m.conflicts.map((p) => ({
            id: p.key,
            text: p.subject + '的' + p.attr + '：' + p.a.value + ' / ' + p.b.value,
          })),
          s,
        ).map((node) =>
          node.type === 'list'
            ? list(
                node.items.map((item) => ({
                  ...item,
                  subtitle: '点开对照两条原文',
                  action: act('open-conflict', { key: item.action.args.id }),
                })),
              )
            : node,
        ),
        back(),
      ]
    case 'conflict': {
      const p = m.conflicts.find((p) => p.key === s.conflictKey)
      return p
        ? [
            heading('核对矛盾'),
            ...[p.a, p.b].map((n, i) =>
              card(
                heading(i ? '记忆 B' : '记忆 A'),
                text(n.text),
                actions(button('打开并修改', act('open-note', { id: n.id }), 'edit')),
              ),
            ),
            back('返回矛盾列表'),
          ]
        : [empty('这对记录已变化', '返回重新检查。'), back()]
    }
    case 'dup':
      return [
        heading('相似记忆'),
        caption('只显示高度相似的记录，不会自动删除。'),
        { type: 'text', text: bind('duplicateMessage'), tone: 'muted' },
        { type: 'list', items: bind('duplicateItems') },
        actions(button('开始检查', 'scan-duplicates', 'search')),
        back(),
      ]
    case 'dup-pair':
      return [
        heading('对照相似记忆'),
        ...[s.dupPair?.a, s.dupPair?.b].map((id, i) =>
          card(heading(i ? '记忆 B' : '记忆 A'), text(snap.byId.get(id)?.text || '记录已不存在')),
        ),
        actions(
          button(s.confirm === 'dup-b' ? '确认保留 A' : '保留 A，作废 B', 'dup-drop', 'archive'),
          button(s.confirm === 'dup-a' ? '确认保留 B' : '保留 B，作废 A', 'dup-drop-a', 'archive'),
        ),
        back('都保留，返回'),
      ]
    case 'bulk-tag':
      return [
        heading('批量添加标签'),
        callout('将给 ' + (s.bulk?.ids.length || 0) + ' 条记忆添加「' + (s.bulk?.tag || '') + '」。'),
        { type: 'confirm', id: 'bulk-tag-apply', confirmLabel: '确认添加', cancelLabel: '取消' },
      ]
    case 'backups': {
      const page = pageOf(m.backups, s)
      return [
        heading('备份与导出'),
        caption('导出到 Download/DSH-Go，可复制到其他设备。完整备份可再次导入。'),
        actions(
          button('导出完整备份', 'export-full', 'save', true),
          button('导出成文本', 'export', 'document'),
        ),
        heading('从备份导入'),
        m.backups.length
          ? list(
              page.items
                .map((b) =>
                  link(
                    b.name,
                    dateLabel(b.ts) + ' · ' + Math.ceil(b.size / 1024) + ' KB',
                    act('open-backup', { file: b.file }),
                    'document',
                  ),
                ),
            )
          : caption('导出目录还没有完整备份。'),
        page.pages > 1 && stack(
          caption('第 ' + (page.index + 1) + ' / ' + page.pages + ' 页 · 共 ' + m.backups.length + ' 份备份'),
          actions(
            page.index > 0 && button('上一页', 'page-prev', 'reply'),
            page.index + 1 < page.pages && button('下一页', 'page-next', 'more'),
          ),
        ),
        back(),
      ]
    }
    case 'backup-detail':
      return [
        heading('导入备份'),
        text(s.backupFile.split('/').pop()),
        callout('导入会替换当前数据，并先自动备份。请确认选中了正确文件。', 'warn'),
        actions(
          button(
            s.confirm === 'backup:' + s.backupFile ? '确认覆盖导入' : '导入此备份',
            'backup-import',
            'save',
          ),
        ),
        back(),
      ]
    case 'inject': {
      if (!m.hasSession) return [
        heading('这次用到什么'),
        empty('请从具体对话中打开', '这里展示 DSH 回答前实际补充的背景，不会借用其他对话的记录。', 'chat'),
        back(),
      ]
      if (!m.inject) return [
        heading('这次用到什么'),
        empty('还没有使用记录', '在 DSH 对话中发一条消息后再看。外部 Agent 的工具调用不显示在这里。', 'history'),
        back(),
      ]
      const entries = m.inject.injected || []
      return [
        heading('最近一次补充的背景'),
        caption(timeLabel(m.inject.ts) + ' · DSH 对话 · ' + entries.length + ' 条'),
        m.inject.query && card(heading('当时你说'), text(m.inject.query)),
        entries.length ? list(entries.slice(0, 10).map((entry) => {
          const n = snap.byId.get(entry.id)
          if (!n || n.deleted) return { title: '一条已忘记或移除的记忆', subtitle: '当时曾补充，现在不会再使用', icon: 'archive' }
          return noteRow(n, { subtitle: n.supersededBy ? '当时使用的旧版本，现已更新' : entry.pinned ? '个人背景或常驻记忆' : entry.level || '与当时的话题相关' })
        })) : empty('这次没有补充记忆', m.inject.via === 'off'
          ? '当时自动补充背景处于关闭状态。可到设置中开启。'
          : '可能没有相关内容，或问题过短。记忆仍然保留，可以到「全部」中查找。', 'info'),
        caption('这是 DSH 回答前提供给模型的背景记录；模型是否采用，取决于实际回答。外部 Agent 的调用不在这里。'),
        back(),
      ]
    }
    case 'health':
      return [
        heading('常规体检'),
        { type: 'keyValue', items: m.health },
        actions(button('刷新检查', 'refresh', 'refresh')),
        back(),
      ]
    case 'about':
    case 'support':
      return [
        heading('记忆本'),
        caption('版本 ' + m.version + ' · 数据保存在本机'),
        list([
          link('反馈与评论', '报告问题或提出建议', 'open-feedback', 'chat'),
          link('项目主页', '', 'support-star', 'code'),
        ]),
        actions(button('查看更新', 'check-update', 'refresh')),
        back(),
      ]
    case 'feedback':
      return [
        heading('反馈与评论'),
        form(
          'feedback-submit',
          '提交反馈',
          field('feedback', '反馈内容', { multiline: true, maxLength: 400, maxLines: 6 }),
          select('feedbackMethod', '提交方式', [
            ['github', '在 GitHub 确认提交'],
            ['copy', '复制内容'],
            ['local', '仅保存到本机'],
          ]),
        ),
        back(),
      ]
    default:
      return manage(m)
  }
}

export function nativeView(m) {
  const { state: s } = m
  let children
  if (s.openId) children = detail(m)
  else if (s.tab === 'again' && ['', 'month', 'random', 'year'].includes(s.sub)) {
    if (!s.sub) {
      const months = monthsOf(m.snap.active)
      children = [
        heading('回顾'),
        caption('按事情发生的月份翻阅。没有事件日期的记录可在搜索中找到。'),
        actions(button('随机重温', 'again-random', 'sparkle'), button('这一年', 'again-year', 'calendar')),
        months.length
          ? list(
              months
                .slice(s.page * 40, s.page * 40 + 40)
                .map(([key, rows]) =>
                  link(key, '', act('open-month', { m: key }), 'calendar', rows.length + ' 条'),
                ),
            )
          : empty('还没有带日期的事件', '可以先用「随机重温」翻阅已有记忆。', 'calendar'),
        months.length > 40 &&
          actions(
            s.page > 0 && button('上一页', 'page-prev', 'reply'),
            (s.page + 1) * 40 < months.length && button('下一页', 'page-next', 'more'),
          ),
      ]
    } else children = review(m)
  } else if (s.sub) children = secondary(m)
  else children = s.tab === 'find' ? search(m) : s.tab === 'tidy' ? manage(m) : home(m)
  return {
    v: 2,
    type: 'stack',
    title: '记忆本',
    accent: 'app',
    style: { gap: 'M', padding: 'S' },
    children: [
      select(
        'navTab',
        '记忆本',
        [
          ['see', '记忆'],
          ['find', '全部'],
          ['tidy', '设置'],
        ],
        { type: 'segmented', value: s.tab === 'again' ? 'tidy' : s.tab, onChange: 'navigate' },
      ),
      ...children.filter(Boolean),
    ],
  }
}
