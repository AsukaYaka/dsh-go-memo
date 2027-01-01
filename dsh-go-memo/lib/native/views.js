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
const button = (label, action, icon) => ({ label, action, ...(icon && { icon }) })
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
          page.index + 1 < page.pages && button('下一页', 'page-next', 'arrow'),
        ),
      ),
  ].filter(Boolean)
}

function home(m) {
  const { snap, cfg } = m
  return [
    {
      type: 'row',
      style: { columns: [3, 2], align: 'center', gap: 'S' },
      children: [
        stack(
          heading(snap.active.length + ' 条记忆'),
          caption(snap.tags.length + ' 个标签 · ' + snap.pinned.length + ' 条常驻'),
        ),
        actions(button('记一条', 'open-write', 'add', true)),
      ],
    },
    card(
      heading(!cfg.enabled ? '记忆已暂停' : cfg.extract === 'auto' ? '智能记忆已开启' : cfg.extract === 'host' ? '当前模型负责记忆' : cfg.extract === 'api' ? '提取后等待你确认' : '自动记忆未开启'),
      caption(!cfg.enabled ? '开启后恢复跨对话记忆。' : cfg.extract === 'auto'
        ? '直接聊天即可。明确的个人事实在本机即时保存，复杂事实由当前模型整理。'
        : cfg.extract === 'off' ? '旧设置已保留。开启智能记忆后，无需另配 API Key。' : '可在管理中调整记忆方式。'),
      caption(cfg.autoInject ? 'DSH 回答前自动补充背景；外部 Agent 通过记忆工具读取。' : '自动补充背景已关闭。'),
      actions(
        (!(cfg.enabled && cfg.autoInject && cfg.extract === 'auto')) && button('开启智能记忆', 'enable-memory', 'sparkle'),
        button('关于你的记忆', 'open-profile', 'user'),
        button('这次用到什么', 'open-inject', 'info'),
      ),
    ),
    form('search', '搜索记忆', field('homeQuery', '搜索', { placeholder: '关键词、人物或标签' })),
    snap.active.length
      ? stack(
          heading('最近记录'),
          list(snap.active.slice(0, 8).map((n) => noteRow(n))),
          actions(button('查看全部', 'browse-all', 'list'), button('常驻记忆', 'open-pinned', 'pin')),
        )
      : empty('可以直接开始聊天', '试着说「我住在杭州」或「以后用中文回答」。也可以点「记一条」。'),
    caption('同一主机上的对话共享记忆。记忆保存在本机，无需安装模型即可使用。'),
  ]
}

function search(m) {
  const { state: s, snap, history } = m
  const tags = snap.tags.slice(0, 20).map((t) => [t.tag, t.tag + ' · ' + t.count])
  if (s.cat && !['all', '__none'].includes(s.cat) && !tags.some(([v]) => v === s.cat))
    tags.push([s.cat, s.cat])
  const notes = filterNotes(snap.active, s)
  return [
    form(
      'search',
      '搜索',
      field('query', '关键词', { placeholder: '多个词用空格隔开' }),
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
    actions(button('按意思找', 'open-semantic', 'sparkle'), button('清除筛选', 'clear-filter', 'clear')),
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
          (s.page + 1) * 6 < years.size && button('下一页', 'page-next', 'arrow'),
        ),
      back('返回时间轴'),
    ]
  }
  return []
}

function manage(m) {
  const { snap, cfg, pendingCount } = m
  return [
    heading('管理'),
    card(
      heading('整理记忆'),
      list([
        link('待确认', '审核自动提取的内容', 'open-cands', 'inbox', pendingCount + ' 条'),
        link('分类与标签', '浏览、合并与批量整理', 'open-cats', 'folder', snap.tags.length + ' 个'),
        link('常驻记忆', '每轮提供的长期口径', 'open-pinned', 'pin', snap.pinned.length + ' 条'),
        link('重复与矛盾', '先对照原文，再决定如何处理', 'open-conflicts', 'search'),
        link('回收站', '恢复或永久删除已作废的记录', 'open-trash', 'archive', snap.trash.length + ' 条'),
      ]),
    ),
    card(
      heading('检索与保存'),
      list([
        link('本地语义模型', '下载、修复与运行验证', 'open-model', 'sparkle'),
        link('备份与导出', '完整备份、文本导出与导入', 'open-backups', 'save'),
        link('这次用到的记忆', '查看当前会话最近的注入记录', 'open-inject', 'history'),
      ]),
    ),
    card(
      heading('偏好'),
      list([
        link('全部设置', cfg.enabled ? '已开启 · 下一轮应用设置' : '已暂停', 'open-settings', 'settings'),
        link(
          '自动提取',
          cfg.extract === 'off' ? '已关闭' : cfg.extract === 'api' ? '使用外部 API' : '使用宿主模型',
          'open-extract-set',
          'robot',
        ),
        link('常规体检', '源数据、写锁与备份状态', 'open-health', 'wrench'),
        link('关于与反馈', '版本、问题反馈与项目主页', 'open-about', 'info'),
      ]),
    ),
  ]
}

function detail(m) {
  const { state: s, snap } = m
  const n = snap.byId.get(s.openId)
  if (!n) return [empty('这条记忆已不存在', '返回列表重新选择。'), back()]
  if (s.edit)
    return [
      heading('修改记忆'),
      caption('保存后保留旧版本。'),
      form(
        'save-edit',
        '保存修改',
        field('editText', '正文', { multiline: true, maxLines: 8, maxLength: 1000 }),
      ),
      actions(button('取消修改', 'edit-cancel', 'reply')),
    ]
  return [
    back(),
    s.notice && callout(s.notice, 'good'),
    n.deleted && callout('这条已在回收站，恢复后才会参与检索。', 'warn'),
    n.supersededBy && callout('这是旧版本，当前检索使用修改后的版本。'),
    card(
      text(n.text),
      caption(dateLabel(noteTime(n)) + ' · ' + (noteKind(n) === 'event' ? '生活事件' : '长期事实')),
    ),
    (n.tags || []).length > 0 && caption(n.tags.join(' · ')),
    n.supersededBy && actions(button('打开新版本', act('open-note', { id: n.supersededBy }), 'arrow')),
    !n.deleted &&
      !n.supersededBy &&
      actions(
        button(String(n.text).length > 1000 ? '在对话中修改' : '修改', 'open-edit', 'edit', true),
        button(n.pinned ? '取消常驻' : '设为常驻', 'pin-note', 'pin'),
        button('复制', 'copy-note', 'copy'),
      ),
    !n.deleted &&
      !n.supersededBy &&
      fold(
        '分类与标签',
        form('add-tag', '添加标签', field('tag', '新标签', { maxLength: 12 })),
        form(
          'remove-tag',
          '移除标签',
          select(
            'removeTag',
            '已有标签',
            (n.tags || []).slice(0, 24).map((t) => [t, t]),
          ),
        ),
        form(
          'set-kind',
          '更改类型',
          select('kind', '类型', [
            ['fact', '长期事实'],
            ['event', '生活事件'],
          ]),
        ),
      ),
    fold(
      '来源与历史',
      {
        type: 'keyValue',
        items: [
          ['记录时间', dateLabel(n.ts)],
          ['事件时间', dateLabel(n.eTs)],
          ['出处', String(n.evidence || '手动记录').slice(0, 160)],
          ['记录 ID', n.id],
        ],
      },
      m.related?.length ? list(m.related.slice(0, 12).map((n) => noteRow(n))) : caption('暂无关联记忆。'),
      ...snap.notes
        .filter((old) => old.supersededBy === n.id)
        .slice(0, 8)
        .map((old) => actions(button('查看上一版本', act('open-note', { id: old.id }), 'history'))),
    ),
    n.deleted
      ? actions(
          button(s.confirm === 'restore:' + n.id ? '确认恢复' : '恢复这一条', 'restore', 'refresh'),
          button(s.confirm === 'purge:' + n.id ? '确认永久删除' : '永久删除', 'purge', 'delete'),
        )
      : !n.supersededBy &&
        actions(
          button(s.confirm === 'forget:' + n.id ? '确认移入回收站' : '移入回收站', 'forget', 'archive'),
        ),
    s.confirm && actions(button('取消操作', 'cancel-confirm', 'clear')),
  ]
}

function settings() {
  const onOff = [
    ['on', '开启'],
    ['off', '关闭'],
  ]
  return [
    heading('全部设置'),
    form(
      'save-settings',
      '保存全部设置',
      card(
        heading('记忆与回答'),
        select('enabled', '总开关', onOff),
        select('autoInject', '自动注入', onOff),
        numeric('recallLimit', '每轮最多注入几条', 1, 10),
        numeric('injectBudget', '注入字数上限', 120, 2000),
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
        numeric('expireDays', '淡忘天数（0 为永不）', 0, 3650),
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
    heading('自动提取'),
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
    card(
      heading('外部 API'),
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
    case 'profile':
      return [
        heading('关于你的记忆'),
        caption('姓名、居住地和偏好会用于后续对话。点开可修改、移入回收站或设为常驻；删除后不再召回。'),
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
        caption('这些内容每轮都会提供，建议只保留稳定、简短的口径。'),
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
            (s.page + 1) * 40 < snap.tags.length && button('下一页', 'page-next', 'arrow'),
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
    case 'backups':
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
              m.backups
                .slice(0, 30)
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
        back(),
      ]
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
    case 'inject':
      return [
        heading('这次用到的记忆'),
        caption(m.inject?.ts ? dateLabel(m.inject.ts) : '本会话还没有注入记录'),
        list(
          (m.inject?.injected || [])
            .map((entry) => snap.byId.get(entry.id))
            .filter(Boolean)
            .map((n) => noteRow(n)),
        ),
        back(),
      ]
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
            (s.page + 1) * 40 < months.length && button('下一页', 'page-next', 'arrow'),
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
          ['find', '搜索'],
          ['again', '回顾'],
          ['tidy', '管理'],
        ],
        { type: 'segmented', value: s.tab, onChange: 'navigate' },
      ),
      ...children.filter(Boolean),
    ],
  }
}
