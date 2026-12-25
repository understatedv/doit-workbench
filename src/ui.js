const W = Workbench,
  $ = (id) => document.getElementById(id)
const { num, arr, obj, stamp, clamp, day: dayOf, isDone } = W,
  off = C.offset ?? 480
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const icon = (s, z = 17) =>
  `<svg aria-hidden="true" width="${z}" height="${z}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">${ICONS[s] || ''}</svg>`
const button = (a, label, cls = '', tip = '', attrs = '') =>
  `<button class="${cls}" data-action="${esc(a)}" ${tip ? 'aria-label="' + esc(tip) + '" title="' + esc(tip) + '"' : ''} ${attrs}>${label}</button>`
const badge = (txt, color = '', ico = '') =>
  `<span class="badge ${color}">${ico ? icon(ico, 14) : ''}${esc(txt)}</span>`
const pad = (n) => String(n).padStart(2, '0')
const count = (n) => (num(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '—')
const fixed = (v, p = 1) => (num(v) ? v.toFixed(p) : '—')
const day = (t) => dayOf(t, off),
  now = () => (C.example ? demoTS : Date.now())
const clock = (t, ms = false) =>
  num(stamp(t)) ? new Date(stamp(t) + off * 60000).toISOString().slice(11, ms ? 23 : 19) : '—'
const dateLabel = (t) => (!t ? '—' : +t.slice(5, 7) + ' 月 ' + +t.slice(8, 10) + ' 日')
const full = (t) => (num(stamp(t)) ? dateLabel(day(t)) + ' ' + clock(t) : '暂无记录')
const elapsed = (ms) =>
  !num(ms) || ms < 0
    ? '—'
    : ms < 1000
      ? Math.round(ms) + ' 毫秒'
      : ms < 60000
        ? Math.floor(ms / 1000) + ' 秒'
        : ms < 3600000
          ? Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms / 1000) % 60) + ' 秒'
          : Math.floor(ms / 36e5) + ' 小时 ' + Math.floor((ms / 60000) % 60) + ' 分'
const dayAdd = (date, amount) =>
  new Date(Date.parse(date + 'T00:00:00Z') + amount * 864e5).toISOString().slice(0, 10)
const pct = (x) => (num(x) ? (x % 1 === 0 ? x.toFixed(0) : x.toFixed(1)) + '%' : '—')
const tip = (name, value) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`
const kv = (pairs) => '<dl class="kv">' + pairs.map(([k, v]) => tip(k, v)).join('') + '</dl>'
const box = (title, inside, tail = '') =>
  `<section class="box"><div class="boxHd"><h2>${title}</h2>${tail}</div>${inside}</section>`
const line = (pc, tone = '', title = '') =>
  `<span class="bar ${tone}" role="progressbar" aria-label="${esc(title || '进度')}" ${num(pc) ? 'aria-valuenow="' + clamp(pc, 0, 100).toFixed(4) + '"' : ''}><i style="width:${num(pc) ? clamp(pc, 0, 100) : 0}%"></i></span>`
const more = () => icon('chevron-right', 17)
const lab = (j, k) => W.describe(C, { ...j, key: k, part: k === j.key ? j.part : null })
const keyTitle = lab
const jid = (j) => 'job:' + j.name
const openNode = (j, k) => 'open:node:' + j.name + ':' + k
const demoTS = Date.parse(dayOf(Date.now(), off) + 'T12:00:00Z') - off * 60000
const nav = [
  ['home', 'layers', '项目总览'],
  ['daily', 'calendar-days', '每日进展'],
  ['queue', 'git-branch', '任务接续'],
  ['resources', 'activity', '设备监测'],
]
const storageKey = 'wb.1.' + C.id + '.'
let storage = false
function read(k, fallback) {
  try {
    const v = localStorage.getItem(storageKey + k)
    storage = true
    return v ? JSON.parse(v) : fallback
  } catch {
    return fallback
  }
}
function write(k, x) {
  if (C.example) return
  try {
    localStorage.setItem(storageKey + k, JSON.stringify(x))
    storage = true
  } catch {
    storage = false
  }
}
const saved = obj(read('ui', {}))
let view = nav.some((n) => n[0] === saved.view) ? saved.view : 'home',
  openStage = !!saved.openStage,
  stage =
    Number.isInteger(saved.stage) && saved.stage >= 0 && saved.stage <= C.parts.length
      ? saved.stage
      : 0,
  datePick = '',
  filter = 'all',
  eventPage = 0,
  rangePick = 15,
  graphMode = 'hour',
  drawer = '',
  stack = [],
  focusReturn = null,
  lastRefresh = 0,
  stats = arr(read('stats', []))
    .filter((x) => Array.isArray(x) && num(x[0]))
    .slice(-3700),
  journal = W.ledger(arr(read('events', [])), C.flows),
  rows = journal.all(),
  prevProgress = obj(read('recent', {})),
  lastMark = {},
  d = null,
  prog = {},
  jobs = [],
  alerts = [],
  stale = true,
  lastError = '',
  lastData = null,
  waitingSince = Date.now(),
  epoch = 0,
  pendingSave = null,
  counter = 0,
  chartRefs = new Map(),
  locked = false,
  cleaned = false,
  lastDay = '',
  freshAfter = 0
const colors = ['#205af6', '#03b790', '#fbac3c', '#7b6def']
function flash(msg) {
  $('toast').textContent = msg
  $('toast').className = 'on'
  clearTimeout(pendingSave)
  pendingSave = setTimeout(() => ($('toast').className = ''), 3200)
}
function persist() {
  write('ui', { view, openStage, stage })
}
function redraw(el, html) {
  if (el._src === html) return
  const template = document.createElement('template')
  template.innerHTML = html
  function sync(a, b) {
    if (a !== el && (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName)) {
      a.replaceWith(b.cloneNode(true))
      return
    }
    if (a.nodeType === 3) {
      if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue
      return
    }
    if (a.nodeType !== 1 && a !== el) return
    if (a !== el) {
      if (a.dataset?.chart && a.dataset.chart === b.dataset.chart) return
      for (const x of Array.from(a.attributes))
        if (!b.hasAttribute(x.name)) a.removeAttribute(x.name)
      for (const x of b.attributes)
        if (a.getAttribute(x.name) !== x.value) a.setAttribute(x.name, x.value)
      if (a.tagName === 'INPUT' && document.activeElement !== a && a.value !== b.value)
        a.value = b.value
    }
    let i = 0
    for (const child of b.childNodes) {
      if (i >= a.childNodes.length) a.append(child.cloneNode(true))
      else sync(a.childNodes[i], child)
      i++
    }
    while (a.childNodes.length > i) a.lastChild.remove()
  }
  const focus = el.contains(document.activeElement) ? document.activeElement : null,
    act = focus?.getAttribute('data-action')
  sync(el, template.content)
  el._src = html
  if (act && (!focus.isConnected || focus.dataset.action !== act))
    el.querySelector('[data-action="' + CSS.escape(act) + '"]')?.focus({ preventScroll: true })
}
function validSrc(z) {
  return z && num(z.ts) && num(stamp(z.at))
}
function lastKnown(z) {
  const copy = structuredClone(z)
  const chosen = Object.fromEntries(
    [
      'cpu',
      'free',
      'ct',
      'mem',
      'total',
      'gpu',
      'cores',
      'mempc',
      'ac',
      'W',
      'battery',
      'at',
      'ts',
      'runtime',
      'period_ms',
      'ready_by_device',
    ]
      .filter((k) => k in copy)
      .map((k) => [k, copy[k]]),
  )
  chosen.job = { accepted: copy.job?.accepted }
  const r = obj(copy.workflow),
    w = obj(r.workspace)
  chosen.workflow = { batches: r.batches }
  const ws = {
    phase: w.phase,
    manual: w.manual,
    saving: w.saving,
    control_error: w.control_error,
    issue: w.issue,
    feed: {},
  }
  for (const [k, f] of Object.entries(obj(w.feed)))
    if (W.idok(k) && f)
      ws.feed[k] = Object.fromEntries(
        [
          'done',
          'verify',
          'at',
          'output',
          'events',
          'plan',
          'start',
          'receipts',
          'errors',
          'deadline',
          'pid',
          'flow',
          'folder',
          'hold',
          'holds',
          'issue',
          'changed',
        ]
          .filter((key) => key in f)
          .map((key) => [key, f[key]]),
      )
  chosen.workflow.workspace = ws
  return chosen
}
function ingest(z, cache = false) {
  const ok = W.snapshotCheck(z, d, now())
  if (ok === 'invalid' || ok === 'future') {
    lastError = ok === 'invalid' ? '采样格式不完整' : '本机与采集时间不一致'
    return
  }
  if (ok !== 'ok') return
  const r = obj(z.workflow),
    snapshot = lastKnown(z),
    t = z.ts * 1000
  lastError = ''
  counter++
  if (
    snapshot.runtime?.issue &&
    !num(snapshot.runtime.seconds) &&
    num(d?.runtime?.seconds) &&
    z.ts - d.runtime.at < 30
  )
    snapshot.runtime = { ...d.runtime, held: true, moving: false, issue: 'clock' }
  const result = W.normalizeJobs(snapshot, C, jobs)
  jobs = result.jobs
  alerts = result.bad
  if (!Array.isArray(r.batches) && d) {
    jobs = lastData.map((j) => ({ ...j, uncertain: true, late: true }))
    alerts.push('queue')
  }
  lastData = jobs
  d = snapshot
  prog = W.progress(d, C)
  rows = journal.sync(jobs)
  for (const j of jobs) {
    prevProgress[j.name] = W.updateAdvance(prevProgress[j.name], j, t)
    const found = prevProgress[j.name]
    if (found?.confirmed) lastMark[j.name] = found.confirmed
  }
  const ts = day(t),
    isFresh = now() - t < 15000
  if (!cache && isFresh) {
    const g = obj(d.gpu)
    stats.push([
      t,
      W.between(d.cpu, 100) ? d.cpu : null,
      W.between(g.util, 100) ? g.util : null,
      num(d.mempc) ? d.mempc : null,
      num(g.vram) ? g.vram : null,
    ])
    stats = stats.filter((a) => t - a[0] < 36e5).slice(-3700)
    if (!C.example) {
      if (counter % 10 === 1) write('stats', stats)
      write('recent', prevProgress)
      write('events', rows)
      if (!alerts.length) write('latest', d)
    }
  }
  stale = !isFresh
  render()
}
const liveNow = () => (stale && d ? d.ts * 1000 : now())
const getDay = () => datePick || day(now())
const today = () => W.splitDay(C, rows, getDay())
const safety = () => !!d?.workflow?.workspace?.manual || !!d?.workflow?.workspace?.saving
const loading = () => !!d?.workflow?.workspace?.saving
const activeJobs = () => jobs.filter((j) => j.active && !j.uncertain && !j.late)
const focusJob = () => activeJobs()[0] || jobs.find((j) => !j.complete) || null
const task = (key) => jobs.find((j) => j.name === key)
function padTime(n) {
  return n === 0 ? '少于 1 秒' : elapsed(n)
}
const summary = lab
function decisionJobs() {
  return jobs.flatMap((j) =>
    Object.entries(j.f.holds || {})
      .filter(([, v]) => v === 'decision')
      .map(([k]) => [j, k]),
  )
}
function readyInfo(id) {
  const x = d?.ready_by_device?.[id]
  return W.scoreAvailability(x && !stale && !safety() ? x : null, liveNow())
}
function latestReceipt(j) {
  return rows
    .filter((r) => r.name === j.name && (!j.f.plan || j.f.plan === r.plan) && isDone(r.state))
    .at(-1)
}
function freshAge(j) {
  return !!j.late || !!(j.active && num(j.at) && liveNow() - j.at > 35000)
}
function status(j) {
  if (stale) return ['上次记录', 'muted', 'history']
  if (j.uncertain || freshAge(j)) return ['待核实', 'amber', 'circle-alert']
  if (j.complete) return ['已核验', 'green', 'check']
  if (j.state === 'failed') return ['运行故障', 'red', 'circle-alert']
  if (j.paused || safety()) return [loading() ? '正在保存' : '暂停派发', 'amber', 'circle-pause']
  if (j.active) return [j.state === 'verifying' ? '核验中' : '进行中', 'blue', 'activity']
  if (j.fault) return ['需排查', 'red', 'circle-alert']
  return ['等待条件', 'muted', 'clock-3']
}
const markClass = {
  decision: ['等你决定', 'amber'],
  done: ['已核验', 'green'],
  running: ['正在计算', 'blue'],
  error: ['运行故障', 'red'],
  blocked: ['前置失败', 'amber'],
  waiting: ['等前置项', 'muted'],
  pending: ['等待派发', 'muted'],
  hold: ['已暂停', 'amber'],
  unknown: ['待核实', 'amber'],
}
function stateNode(s, j) {
  return (stale || j.uncertain || freshAge(j)) && j.key === s.k && !j.done.includes(s.k)
    ? 'unknown'
    : W.taskState(s, j)
}
function msgJob(j) {
  if (!j) return '暂无已登记的计算'
  if (j.uncertain || freshAge(j)) return '正在等待新的任务回执'
  if (j.complete) return '本批已结束'
  if (j.paused) {
    const k = Object.keys(j.f.holds || {})[0]
    return k
      ? keyTitle(j, k) + ' · ' + (holdText[j.f.holds[k]] || '等待条件')
      : '暂停接续，等待条件恢复'
  }
  if (j.state === 'failed') {
    const step = j.errors.find((k) => j.steps.some((s) => s.k === k))
    return step ? keyTitle(j, step) + '未通过' : '本批执行中断'
  }
  if (j.state === 'verifying') return '正在核验' + keyTitle(j, j.key)
  if (j.active && j.key) return (stale ? '上次在' : '正在') + summary(j, j.key)
  return j.active ? '准备派发下一项' : '等待任务确认'
}
function whatNext(j) {
  if (!j) return prog.all ? '本项目计划已完成' : '还没有下一批的启动记录'
  if (j.uncertain || freshAge(j) || stale) return '等状态更新后确认'
  if (j.fault && !j.active) return '先排查失败的任务'
  if (j.paused || safety()) return '等待安全检查与恢复'
  const afterCurrent = j.steps.find(
    (s) =>
      s.deps?.includes(j.key) &&
      !j.done.includes(s.k) &&
      s.deps.every((k) => k === j.key || j.done.includes(k)),
  )
  if (afterCurrent && (!j.next || j.steps.indexOf(afterCurrent) < j.steps.indexOf(j.next)))
    return afterCurrent.device + ' · ' + keyTitle(j, afterCurrent.k)
  if (j.next) return j.next.device + ' · ' + keyTitle(j, j.next.k)
  if (j.complete) return '本批结束，可查验收记录'
  if (j.active && j.n === j.total - 1) return '核对本批结果'
  return '等执行器确认接续计划'
}

// Guide a non-specialist from "what's happening" to the original records.
function reason() {
  const fault = jobs.find((j) => j.fault && !j.active && !j.complete),
    late = jobs.find((j) => j.uncertain || freshAge(j)),
    warning = ['CPU', 'GPU'].find((k) => ['alarm', 'late'].includes(readyInfo(k).level))
  if (stale)
    return {
      type: 'amber',
      heading: '上次记录',
      body: '暂时收不到新读数，显示的是 ' + full(d.ts) + ' 的进度。',
      target: 'status',
    }
  if (safety())
    return {
      type: 'amber',
      heading: '暂停派发',
      body: '核对执行端的保护条件和保存位置。',
      target: 'status',
    }
  if (!activeJobs().length && decisionJobs().length)
    return {
      type: 'amber',
      heading: '需要你决定',
      body: '其余能独立执行的工作已处理。还有 ' + decisionJobs().length + ' 项在等你的选择。',
      target: 'decisions',
    }
  if (prog.issue)
    return {
      type: 'red',
      heading: '进度待核实',
      body: prog.issue + '，保留当前任务读数。',
      target: 'formula',
    }
  if (late)
    return {
      type: 'amber',
      heading: '等新回执',
      body: late.title + ' 暂时没有新状态，保留上次结果。',
      target: jid(late),
    }
  if (warning)
    return {
      type: 'red',
      heading: warning + ' 接续慢',
      body: '这条队列有就绪任务，已等 ' + elapsed(readyInfo(warning).time) + '，需核对派发。',
      target: 'wait:' + warning,
    }
  if (fault) {
    const step = fault.errors.find((k) => fault.steps.some((s) => s.k === k))
    return {
      type: 'red',
      heading: '需要检查',
      body:
        (step ? keyTitle(fault, step) : fault.title) +
        ' 未通过。' +
        (activeJobs().length ? '其余任务还在继续。' : '查看这一步的运行记录。'),
      target: step ? 'node:' + fault.name + ':' + step : jid(fault),
    }
  }
  if (prog.all)
    return {
      type: 'green',
      heading: '计划已完成',
      body: '全部已登记的工作已验收，记录已归入每日进展。',
      target: 'formula',
    }
  const j = focusJob(),
    held = j?.f?.holds || {},
    first = Object.keys(held)[0]
  if (first)
    return {
      type: 'amber',
      heading: '待处理',
      body: keyTitle(j, first) + ' · ' + (holdText[held[first]] || '等待执行条件'),
      target: 'node:' + j.name + ':' + first,
    }
  return {
    type: 'info',
    heading: '任务依赖',
    body: C.purpose || '核验通过后自动接续可运行的任务。',
    target: 'doit',
  }
}
function story(j) {
  if (stale) return ['上次记录', j ? msgJob(j) : '上次运行已结束', '暂时只显示上一次收到的记录。']
  if (loading() || safety()) return ['暂停接续', '正在等待恢复', '请在本机执行端查看状态。']
  if (prog.all)
    return ['已完成', '计划中的任务都完成了', '可以在每日进展中查看已完成的工作和交接记录。']
  if (!activeJobs().length && decisionJobs().length)
    return [
      '需要你决定',
      '独立任务已处理',
      '还有 ' + decisionJobs().length + ' 项要等你决定。点下方查看。',
    ]
  if (!j) return ['等待任务', '当前没有正在进行的任务', '等待下一份执行记录。']
  return [
    j.title,
    msgJob(j),
    j.fault ? '有任务未通过。点开查看影响范围。' : C.purpose || '点开查看当前工作的前置条件。',
  ]
}

function mesh() {
  let p = '',
    dots = ''
  for (let i = 0; i < 32; i++) {
    const a = i / 31
    let row = ''
    for (let u = 0; u <= 100; u++) {
      const t = u / 100,
        x = t * 730
      const y =
        158 +
        (a - 0.5) * 84 +
        Math.sin(7.6 * t + 1.04 + 1.8 * a) * 46 +
        Math.sin(10.7 * t - 3.2 * a) * 21 +
        13 * Math.cos(8 * a + 3 * t) +
        (t - 0.4) * -22
      row += (u ? ' L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
      if (((i * 19 + u * 23) % 173 === 3 || (i === 12 && u === 72)) && t > 0.32)
        dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i % 3 === 0 ? 2.4 : 1.55}" fill="#bceaff" opacity=".88"/>`
    }
    p += `<path d="${row}" opacity="${(0.54 - 0.22 * a).toFixed(2)}"/>`
  }
  return `<svg class="mesh" viewBox="0 0 730 290" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="ribbon"><stop stop-color="#166bfc" stop-opacity="0"/><stop offset=".41" stop-color="#398bff"/><stop offset=".78" stop-color="#80ecff"/><stop offset="1" stop-color="#409bff"/></linearGradient></defs><g stroke="url(#ribbon)" stroke-width=".87" fill="none">${p}</g>${dots}</svg>`
}
const ribbon = mesh()
const planned = (x) =>
  !num(x) ? '—' : x === 100 ? '100%' : x > 99.99 ? '99.99%' : fixed(x, 2) + '%'
const ratio = (x) => (num(x) && x > 0 && x < 0.01 ? fixed(x, 4) + '%' : planned(x))
const timeCost = (sec) =>
  !num(sec)
    ? '—'
    : sec < 60
      ? count(Math.round(sec * 100) / 100) + ' 秒'
      : sec < 3600
        ? fixed(sec / 60) + ' 分钟'
        : fixed(sec / 3600) + ' 小时'
const timeLeft = (sec) =>
  !num(sec)
    ? '—'
    : sec > 86400 * 1.5
      ? fixed(sec / 86400) + ' 天'
      : sec >= 3600
        ? fixed(sec / 3600) + ' 小时'
        : sec >= 60
          ? fixed(sec / 60, 0) + ' 分钟'
          : sec > 0
            ? '不到 1 分钟'
            : '0 分钟'
const projectValue = () => W.timeView(C, prog, jobs, d, W.estimate(C, prog, jobs))
const workClock = (seconds) =>
  num(seconds)
    ? Math.floor(seconds / 3600) +
      ' 小时 ' +
      pad(Math.floor(seconds / 60) % 60) +
      ' 分 ' +
      pad(Math.floor(seconds) % 60) +
      ' 秒'
    : '等待采样'
function project() {
  const u = projectValue(),
    todayGain = dailyMetric(W.splitDay(C, rows, day(now()))).gain,
    show = !!openStage,
    eta = u.issue
      ? '查看原因'
      : u.all
        ? '查看明细'
        : (stale ? '上次预计' : '预计还需约 ') + '<b>' + timeLeft(u.left) + '</b>'
  return `<section class="project"><div class="projectTop">
    ${button('toggleStage', `<span class="overall">${esc(C.scope)}总进度</span><strong class="bigPct">${planned(u.pct)}</strong><span class="fullGoal">/ 100%</span><span class="projectName" title="${esc(C.name)}">${u.issue ? esc(C.name) : u.all ? '总用时 ' + workClock(u.spent) : '已算 ' + workClock(u.spent)}</span>`, 'titleOp', '展开或收起各项进度', `aria-expanded="${show}"`)}
    <div class="summaryOps">${todayGain ? button('nav:daily', icon('calendar-days', 15) + ' 今日 ' + esc(todayGain.replace(/^(总进度 |已记录 )/, '')), 'todayQuick', '查看今日进展') : ''}${button('open:formula', icon('clock-3', 16) + '<span>' + eta + '</span>' + more(), 'timeBtn', '查看剩余时间和计算依据')}
    ${button('toggleStage', (show ? '收起分项' : '查看分项') + ' ' + icon(show ? 'chevron-down' : 'chevron-right', 16), 'textBtn', null, `aria-expanded="${show}"`)}</div></div>
    ${button('toggleStage', line(u.pct, u.all ? 'green' : 'blue', C.scope + '总进度'), 'projectBtn', '查看各项进度', `aria-expanded="${show}"`)}
    ${u.issue ? `<div class="planIssue">${esc(u.issue)}，可以继续查看当前任务。</div>` : ''}
    ${show ? stageList(u) : ''}</section>`
}
function stageList(u) {
  if (u.issue) return '<div class="planNote">等同一份计划的回执到齐后显示分项。</div>'
  const selected = u.parts[stage - 1]
  return `<div class="stageList ${u.parts.length === 4 ? 'four' : ''}">${u.parts
    .map((item, i) => {
      const active = stage === i + 1,
        done = item.done
      return button(
        'stage:' + (i + 1),
        `<span class="numIcon ${done ? 'green' : item.running ? 'blue' : 'inactive'}">${done ? icon('check', 17) : pad(i + 1)}</span><span class="stageText"><strong>${esc(item.name)}</strong><small>${done ? '已用 ' : '预计 '}${timeCost(item.work)}</small></span>${done ? badge('已完成', 'green') : item.running ? badge(planned(item.pct), 'blue') : badge(item.wait, 'muted')}${icon(active ? 'chevron-down' : 'chevron-right', 15)}`,
        'phaseBtn ' + (active ? 'selected' : ''),
        null,
        'aria-expanded="' + active + '"',
      )
    })
    .join(
      '',
    )}</div><div class="planNote"><span>已算 ${timeCost(u.spent)}，预计共需 ${timeCost(u.duration)}。<span class="deskOnly">暂停和空等不计时。</span></span>${button('open:formula', '查看用时 ' + more(), 'textBtn')}</div>${selected ? stageDetails(stage, selected, u) : ''}`
}
function stageDetails(i, part, u) {
  const title = `<div class="flexEdge"><b>${esc(part.name)}</b>${button('open:formula', '查看用时 ' + more(), 'textBtn')}</div>`
  const wrap = (html) => `<div class="stageDetail">${title}${html}</div>`
  const j = task(C.batch)
  return wrap(
    C.parts[i - 1].keys
      .map((k) => {
        const s = j.steps.find((z) => z.k === k)
        return s
          ? hlink(
              openNode(j, k),
              lab(j, k),
              timeCost(C.budget.units[k]) + ' · ' + markClass[stateNode(s, j)][0],
            )
          : ''
      })
      .join(''),
  )
}
function advanceLine(j) {
  if (!j?.active || !j.f.start) return ''
  return (
    '<div class="kickoff">' +
    icon('activity', 16) +
    '<span>本步已用 ' +
    elapsed(liveNow() - stamp(j.f.start)) +
    '</span></div>'
  )
}
function hero() {
  const j = focusJob(),
    s = story(j),
    a = reason(),
    device = j?.device,
    ready = j && j.n < j.total && !j.uncertain,
    units = '项',
    isGauge = ready && !j.paused,
    color =
      stale || safety() || j?.uncertain
        ? 'muted'
        : j?.fault && !j.active
          ? 'red'
          : !j?.active
            ? 'amber'
            : 'mint',
    label = prog.all
      ? '全部完成'
      : stale
        ? '上次状态'
        : safety()
          ? '暂停中'
          : j?.fault && !j.active
            ? '执行中断'
            : j?.active
              ? '当前任务'
              : '任务状态'
  return `<div class="heroWrap"><section class="hero">
    ${ribbon}<div class="heroMain"><div class="eyebrow"><span class="signal ${color}"></span>${label}<i></i>${esc(s[0])}${device && !stale ? ' <span class="cpuTag">' + device + '</span>' : ''}</div>
    <h1>${esc(s[1])}</h1><p>${esc(s[2])}</p>
    ${isGauge ? `<div class="heroProgress"><div class="rowHead"><span>本批已通过 <b>${count(j.n)}</b> / ${count(j.total)} ${units}</span><b>${pct((100 * j.n) / j.total)}</b></div>${line((100 * j.n) / j.total, 'light', '当前批次')}</div>` : ''}</div>
    <div class="heroLinks">${j ? button('open:' + jid(j), '查看当前任务 ' + icon('arrow-up-right', 16), 'ghost') : button('nav:daily', '查看进展 ' + more(), 'ghost')}</div>
    ${advanceLine(j)}</section><div class="why">${button('open:' + a.target, `<span class="icoWrap ${a.type}">${icon(a.type === 'green' ? 'check' : a.type === 'red' ? 'circle-alert' : a.type === 'info' ? 'git-branch' : 'flag', 18)}</span><span class="explanation"><b>${esc(a.heading)}</b><span>${esc(a.body)}</span></span><span class="textBtn">看依据 ${more()}</span>`, 'explainBtn')}</div></div>`
}

function batchRow(j, simple = false) {
  const label = j.complete
    ? '已归档'
    : j.n === j.total
      ? '等最终回执'
      : count(j.n) + ' / ' + count(j.total) + ' 项'
  return button(
    'open:' + jid(j),
    `<span class="icoWrap ${j.complete ? 'green' : 'blue'}">${icon(j.complete ? 'check' : 'workflow', 17)}</span><span class="grow"><b>${esc(j.title)}</b><small>${esc(j.complete ? full(j.at) + ' 结束' : msgJob(j))}</small></span><span class="hideSmall">${esc(label)}</span>${badge(...status(j))}${more()}`,
    'entry',
  )
}
function picker() {
  const date = getDay(),
    isToday = date === day(now())
  return `<div class="picker">${button('day:-1', icon('chevron-left', 15), 'mini', '前一天')}<label><input type="date" value="${date}" max="${day(now())}" id="date" aria-label="选择日期"><span>${icon('calendar-days', 15)}${dateLabel(date)}</span></label>${button('day:1', more(), 'mini', '后一天', isToday ? 'disabled' : '')}${!isToday ? button('day:0', '今天', 'textBtn') : ''}</div>`
}
function dailyMetric(t) {
  const credit = W.dailyCredit(C, projectValue(), t),
    s = credit?.value
  const gain =
    s > 0
      ? (credit.complete ? '总进度 +' : '已记录 +') +
        (s < 0.01 ? fixed(s, 4) : fixed(s, 2)) +
        ' 个百分点'
      : ''
  return { n: t.tasks, unit: ' 项', title: '项任务已核验', val: (h) => h.tasks, gain }
}
function dayStats(t, mini = false) {
  const metric = dailyMetric(t),
    v = metric.n,
    countName = metric.title
  const what = t.seen ? (v ? '本日累计' : '当前记录') : '暂无回执'
  return `<div class="dStats"><div><b class="bigCount">${t.seen ? count(v) : '—'}</b> <strong>${countName}</strong></div>
  ${!t.seen ? '<div class="noDay">' + icon('calendar-days', 23) + '<p>这天还没有收到任务完成记录。</p></div>' : hours(t, mini)}
  <div class="dayBottom"><span>${icon('calendar-check-2', 15)}${metric.gain || what}</span>${mini ? button('nav:daily', '看日报 ' + more(), 'textBtn') : button('open:calendar', '统计口径 ' + more(), 'textBtn')}</div>`
}
function hours(t, mini) {
  const m = dailyMetric(t)
  if (!mini && graphMode === 'cumulative')
    return `<div class="chartHolder"><div data-chart="daily" class="plot"></div><small>${m.title} · 当日累计</small></div>`
  const dateNow = day(liveNow()),
    currHour = +clock(liveNow()).slice(0, 2)
  const counts = t.hours.map(m.val)
  const peak = Math.max(1, ...counts),
    active = counts.lastIndexOf(Math.max(...counts))
  let b = ''
  for (let i = 0; i < 24; i++) {
    const v = counts[i],
      pct = (v / peak) * 100,
      one = m.unit,
      label = pad(i) + ':00–' + pad(i + 1) + ':00　' + count(v) + one,
      future = t.date > dateNow || (t.date === dateNow && i > currHour)
    b += button(
      'hour:' + i,
      `<span class="slot"><span class="column" style="height:${v ? Math.max(4, pct) : 0}%"></span>${active === i && v ? `<b class="peak">${count(v)}</b>` : ''}</span><small>${i % 4 === 0 || i === 23 ? pad(i) : ' '}</small>`,
      'hbar ' + (future ? 'future' : '') + (currHour === i && dateNow === t.date ? ' cur' : ''),
      label,
      future ? 'disabled' : '',
    )
  }
  return `<div class="hist ${mini ? '' : 'large'}" aria-label="每小时完成数，点柱形查看明细"><div class="gridLines"></div>${b}</div>`
}
function hourDetail(i) {
  const t = today(),
    h = t.hours[i]
  return {
    title: pad(i) + ':00 – ' + pad(i + 1) + ':00',
    eyebrow: dateLabel(t.date) + ' · 小时明细',
    html:
      '<p>核验任务 ' +
      h.tasks +
      ' 项。</p>' +
      eventList(t.receipts.filter((r) => clock(r.end || r.t).slice(0, 2) === pad(i)).reverse(), 60),
  }
}
function dial(value, type) {
  const v = W.between(value, 100) ? value : null
  return `<span class="gauge ${type}"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="22"/><circle cx="26" cy="26" r="22" stroke-dasharray="${(v || 0) * 1.3823} 140"/></svg><strong>${v === null ? '—' : Math.round(v) + '<small>%</small>'}</strong></span>`
}
function onDevice(id) {
  return activeJobs().flatMap((j) =>
    j.workers?.length
      ? j.workers
          .filter((w) => w.device === id && W.idok(w.key))
          .map((w) => ({ ...j, key: w.key, device: w.device }))
      : j.device === id
        ? [j]
        : [],
  )
}
function lane(id) {
  const cpu = id === 'CPU',
    busy = onDevice(id),
    j = busy[0],
    wait = readyInfo(id),
    late = jobs.find((a) => a.device === id && a.active && (a.uncertain || freshAge(a))),
    cand = jobs.flatMap((j) => j.todo.filter((s) => s.device === id).map((s) => [j, s]))[0]
  if (stale)
    return [
      j ? keyTitle(j, j.key) : '上次状态',
      '本机连线恢复后再确认',
      jid(j || { name: '' }),
      '上次记录',
      'muted',
    ]
  if (safety()) return ['已暂停派发', '等本机确认是否已保存', 'status', '保护中', 'amber']
  if (late) return ['等执行器确认', '当前任务状态尚未更新', jid(late), '待核实', 'amber']
  if (j) {
    const secondary = j.name !== focusJob()?.name || j.key !== focusJob()?.key,
      current = secondary && j.n < j.total ? j.title + ' · ' + j.n + ' / ' + j.total : lab(j, j.key)
    let next = whatNext(j)
    if (next.startsWith(id + ' · ')) next = next.slice(6)
    if (j.workers?.length && j.next) next = keyTitle(j, j.next.k)
    if (secondary && j.active && j.key && j.n < j.total) {
      const short = (k) => keyTitle(j, k).replace(/^.*? · 第 /, '第 ')
      return [
        current,
        '正在做' + short(j.key) + '，接下来' + (j.next ? short(j.next.k) : next),
        jid(j),
        '在算',
        'blue',
      ]
    }
    return [
      current + (busy.length > 1 ? ' 等 ' + busy.length + ' 项' : ''),
      '接下来 · ' + next,
      jid(j),
      '在算',
      'blue',
    ]
  }
  if (['alarm', 'late'].includes(wait.level))
    return ['有就绪任务未派发', '已等待 ' + elapsed(wait.time), 'wait:' + id, '延迟', 'red']
  if (cand)
    return [keyTitle(cand[0], cand[1].k), '等待执行器确认资源与顺序', jid(cand[0]), '排队', 'amber']
  if (prog.all) return ['没有剩余计算', '已完成的任务在每日进展里', 'status', '已结束', 'green']
  return [
    '没有在跑的任务',
    cpu ? '暂未收到新的 CPU 任务' : '暂未收到新的 GPU 任务',
    'wait:' + id,
    '空闲',
    'muted',
  ]
}
function devices(mini = false) {
  const lanes = ['CPU', 'GPU']
    .map((id) => {
      const cpu = id === 'CPU',
        [x, y, a, state, col] = lane(id)
      return button(
        'open:' + (a === 'job:' ? 'status' : a),
        `<span class="who">${mini ? '<span class="icoWrap blue">' + icon(cpu ? 'cpu' : 'microchip', 20) + '</span>' : dial(cpu ? d.cpu : d.gpu?.util, cpu ? 'blue' : 'teal')}<span>${id}</span></span><span class="grow"><span class="titleLine"><b>${esc(x)}</b>${badge(state, col)}</span><small>${esc(y)}</small></span>${more()}`,
        'lane',
      )
    })
    .join('')
  return `<div class="lanes">${lanes}</div><div class="dayBottom"><span>${icon('circle-help', 15)}${mini ? '按当前任务分配显示' : '圆环显示整机占用'}</span>${button(mini ? 'nav:queue' : 'nav:resources', mini ? '看任务接续 ' + more() : '设备详情 ' + more(), 'textBtn')}</div>`
}
function dailyPage() {
  const t = today()
  const title = `<div class="tabs">${button('graph:hour', '按小时', graphMode === 'hour' ? 'sel' : '')}${button('graph:cumulative', '累计', graphMode === 'cumulative' ? 'sel' : '')}</div>`
  const detail = eventList(t.receipts.slice().reverse(), 30),
    recap = '累计收到 ' + t.tasks + ' 项核验回执。'
  const timeline = rows
    .filter((e) => day(e.t) === t.date && (!isDone(e.state) || !e.end || day(e.end) === t.date))
    .reverse()
  const show = timeline.filter(
    (r) =>
      filter === 'all' ||
      (filter === 'ok' && isDone(r.state)) ||
      (filter === 'err' && ['failed', 'paused', 'blocked', 'task_error'].includes(r.state)),
  )
  const pages = Math.max(1, Math.ceil(show.length / 10))
  eventPage = Math.min(pages - 1, eventPage)
  const pageBar =
    pages <= 1
      ? ''
      : `<div class="pages">${button('page:-1', icon('chevron-left', 16), 'mini', '上一页', eventPage ? '' : 'disabled')} 第 ${eventPage + 1} / ${pages} 页 ${button('page:1', more(), 'mini', '下一页', eventPage + 1 === pages ? 'disabled' : '')}</div>`
  return `<div class="pageHeading"><div><h1>每日进展</h1><p>${t.seen ? esc(recap) : '选择有记录的日期查看。'}</p></div><div class="actions">${picker()}${button('export', icon('download', 16) + ' 导出日报', 'btn', null, !t.seen ? 'disabled' : '')}</div></div>
   ${weekly()}<div class="two daily">${box('完成量', dayStats(t), title)}${box('这天完成了什么', `<div class="scrollList">${detail}</div><div class="dayBottom"><span>核验 ${t.tasks} 项</span></div>`)}</div>
   ${box(
     '接续记录',
     `<div class="events">${eventList(show.slice(eventPage * 10, (eventPage + 1) * 10), 10)}</div>${pageBar}`,
     `<div class="tabs">${[
       ['all', '全部'],
       ['ok', '已通过'],
       ['err', '需留意'],
     ]
       .map(([v, k]) => button('filter:' + v, k, filter === v ? 'sel' : ''))
       .join('')}</div>`,
   )}`
}
function weekly() {
  const date = getDay(),
    end = day(now()),
    last = dayAdd(date, 3) > end ? end : dayAdd(date, 3)
  return `<div class="week">${Array.from({ length: 7 }, (_, i) => {
    const key = dayAdd(last, i - 6),
      t = W.splitDay(C, rows, key)
    const m = dailyMetric(t),
      n = m.n
    return button(
      'pick:' + key,
      `<span>${key === end ? '今天' : key === dayAdd(end, -1) ? '昨天' : key.slice(5).replace('-', '/')}</span><b>${t.seen ? count(n) : '—'}<small>${t.seen ? m.unit : ''}</small></b>`,
      key === date ? 'selected' : '',
      key,
    )
  }).join('')}</div>`
}
function exportDay() {
  const t = today()
  let lines = [
    '# ' + C.name + ' · ' + t.date,
    '',
    '任务核验 ' + t.tasks + ' 项。',
    '',
    ...t.receipts.map(
      (r) =>
        '- ' +
        clock(r.end || r.t) +
        '　' +
        (C.labels?.[r.name] || r.name) +
        '　' +
        r.key +
        '　已核验',
    ),
  ]
  const gain = dailyMetric(t).gain,
    work = projectValue()
  if (gain) lines.push('', gain + '。当天的计算时间按同时运行的区间合并。')
  if (t.date === day(d.ts) && !work.issue)
    lines.push(
      '',
      '截至 ' +
        full(d.ts) +
        '，' +
        C.scope +
        '完成 ' +
        planned(work.pct) +
        '。' +
        (work.all ? '全部完成。' : '预计剩余 ' + timeLeft(work.left) + '，暂停和等待另计。'),
    )
  if (t.date === day(d.ts))
    lines.push(
      '',
      '## 最近状态 · ' + full(d.ts),
      '',
      story(focusJob()).slice(1).join('。'),
      '',
      reason().body,
      '',
      ...jobs
        .filter((j) => j.active)
        .map((j) => j.title + '　' + j.n + '/' + j.total + '　下一步 ' + whatNext(j)),
    )
  lines.push('', '复用已通过的结果不重复计数。')
  const url = URL.createObjectURL(
      new Blob(['\ufeff' + lines.join('\n')], { type: 'text/markdown;charset=utf-8' }),
    ),
    a = document.createElement('a')
  a.href = url
  a.download = '计算进展_' + t.date + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
const eventText = {
  starting: '已派发',
  first_output: '首次输出',
  between: '已核验',
  accepted: '已核验',
  verified_existing: '沿用已验收结果',
  complete: '批次结束',
  paused: '暂停',
  blocked: '等条件',
  failed: '运行故障',
  task_error: '未能完成',
  ready: '已就绪',
  resumed: '检查接续条件',
  verifying: '核验中',
}
function eventList(list, max = 30) {
  if (!list.length) return '<p class="quiet">这个范围内还没有对应的接续记录。</p>'
  return (
    list
      .slice(0, max)
      .map((e) => {
        const j = task(e.name),
          title = C.archivedNames?.[e.plan] || j?.title || C.labels?.[e.name] || e.name
        const label = e.key && j ? keyTitle(j, e.key) : e.key || '批次'
        const past = j && j.f.plan && j.f.plan !== e.plan
        const inner = `<time>${clock(e.t)}</time><i class="dot ${isDone(e.state) || e.state === 'complete' ? 'teal' : ['starting', 'first_output'].includes(e.state) ? 'blue' : 'amber'}"></i><div class="grow"><b>${esc(label)}</b><small>${esc(title)}${past ? ' · 旧版记录' : ''}</small></div>${badge(eventText[e.state] || e.state, isDone(e.state) ? 'green' : e.state === 'starting' ? 'blue' : 'muted')}${j ? more() : ''}`
        if (past) return button('open:old:' + e.name + ':' + e.plan, inner, 'event')
        return j
          ? button(
              e.key && j.steps.some((s) => s.k === e.key) ? openNode(j, e.key) : 'open:' + jid(j),
              inner,
              'event',
            )
          : '<div class="event">' + inner + '</div>'
      })
      .join('') +
    (list.length > max
      ? '<p class="quiet">显示最近 ' + max + ' 条。详细记录见对应批次日志。</p>'
      : '')
  )
}

function pageHeading(title, copy, side = '') {
  return `<div class="pageHeading"><div><h1>${esc(title)}</h1><p>${esc(copy)}</p></div>${side}</div>`
}
function queuePage() {
  const active = jobs.filter((j) => !j.complete),
    done = jobs.filter((j) => j.complete)
  const pairs = W.pairsOf(rows).reverse(),
    pt = pairs[0]
  const pending = active.filter((j) => j.paused || j.fault || j.uncertain || j.late)
  const decisions = decisionJobs()
  const msg = activeJobs().length
    ? '可以独立做的工作仍在继续。需要判断的分支单独保留。'
    : decisions.length
      ? '其他可执行的任务已做完。请查看待决定清单。'
      : '有前置条件的任务会单独列出，完成记录已归档。'
  return (
    pageHeading(
      '任务接续',
      msg,
      button('open:doit', icon('git-branch') + ' doit 运行规则', 'btn'),
    ) +
    `<div class="two"><div class="col">${box('待办与进行中', active.map((j) => batchRow(j)).join('') || '<p class="quiet">当前没有正在执行的任务。</p>', badge(active.length + ' 批', 'blue'))}
    ${active.map((j) => `<div class="box"><div class="boxHd"><h2>${esc(j.title)} · 节点</h2>${button('open:' + jid(j), '查看详情 ' + more(), 'textBtn')}</div>${nodeMap(j)}</div>`).join('')}
    ${done.length ? box('已归档', done.map((j) => batchRow(j)).join('')) : ''}</div>
    <div class="col">${box('设备分配', devices(false))}
    ${box(
      '待决定与受阻事项',
      (decisions.length
        ? decisions
            .map(([j, k]) =>
              button(openNode(j, k), esc(keyTitle(j, k)) + ' · 等你决定 ' + more(), 'entry'),
            )
            .join('')
        : '') +
        pending
          .map((j) =>
            button(
              'open:' + jid(j),
              icon('circle-alert', 17) +
                '<span class="grow">' +
                esc(j.title) +
                '</span>' +
                badge(...status(j)) +
                more(),
              'entry',
            ),
          )
          .join('') +
        (!decisions.length ? '<p class="quiet">暂时没有明确要求你决定的事项。</p>' : ''),
    )}
    ${box('最近一次接续', pt ? pairCard(pt) + '<div class="dayBottom"><span>派发和真正开始分开记录</span>' + button('open:pairs', '历史接续 ' + more(), 'textBtn') + '</div>' : '<p class="quiet">还没有连续的验收和派发记录。</p>')}
    </div></div>`
  )
}
function pairCard(p) {
  const j = task(p.name),
    name = (k) => (j ? keyTitle(j, k) : k)
  return `<div class="timesteps">
    <div><i></i><span>${esc(name(p.from))}通过</span><time>${clock(p.base, true)}</time></div>
    <div><i></i><span>派发${esc(name(p.to))}</span><time>${clock(p.at, true)}</time></div>
    <div><i></i><span>计算端开始</span><time>${p.begin ? clock(p.begin) : '未单独上报'}</time></div>
    <div><i></i><span>首次输出</span><time>${p.first ? clock(p.first) : '未单独上报'}</time></div></div>
    ${badge('验收到派发相隔 ' + padTime(p.lag), p.lag >= 10000 ? 'amber' : 'green', 'timer')}`
}
function nodeMap(j) {
  if (!j.steps?.length || j.planMismatch || !j.hasIds)
    return '<p class="quiet">本批暂时只提供合计数，等收到各节点的回执再展示。</p>'
  let map = ''
  map += j.steps
    .map((s) => {
      let st = stateNode(s, j)
      return button(
        openNode(j, s.k),
        `<span class="icoWrap ${markClass[st][1]}">${icon(s.device === 'GPU' ? 'microchip' : 'cpu', 17)}</span><span class="grow"><b>${esc(lab(j, s.k))}</b><small>${s.device} · ${s.deps.length ? '有 ' + s.deps.length + ' 项前置条件' : '可以独立核对'}</small></span>${badge(markClass[st][0], markClass[st][1])}${more()}`,
        'entry',
      )
    })
    .join('')
  return map
}
function cpuTemp() {
  return num(d.ct) && W.between(d.ct, 140) ? fixed(d.ct, 1) + ' °C' : '无读数'
}
function mem(v, max) {
  return num(v) && num(max) && max > 0 && v >= 0 && v <= max
    ? fixed(v, 1) + ' / ' + fixed(max, 1) + ' GiB'
    : '无读数'
}
function units(v, s, dec = 1) {
  return num(v) ? fixed(v, dec) + ' ' + s : '无读数'
}
function resourcePage() {
  const periods = [5, 15, 60],
    g = obj(d.gpu),
    watts = arr(d.W),
    cores = arr(d.cores)
  return (
    pageHeading(
      '设备监测',
      '占用率包含这台电脑上的其他程序，项目分配以执行器的任务记录为准。',
      `<div class="tabs">${periods.map((p) => button('range:' + p, p === 60 ? '1 小时' : p + ' 分钟', p === rangePick ? 'sel' : '')).join('')}</div>`,
    ) +
    `<div class="two equal">${['CPU', 'GPU']
      .map((key, i) => {
        const info = lane(key),
          name = i ? C.gpu : cores.length ? cores.length + ' 个处理器线程' : '处理器'
        return box(
          key + ' <small>' + esc(name) + '</small>',
          `<div class="metricLine"><b>${pct(i ? g.util : d.cpu)}</b><span>${i ? units(g.temp, '°C', 0) : cpuTemp()} ・ ${units(i ? g.power : watts.length === cores.length + 1 ? watts.at(-1) : null, 'W')}</span></div>
      <div class="chartHolder hardware"><div data-chart="${key}" class="plot"></div></div>
      <div class="dayBottom">${badge(info[3], info[4])} <b>${esc(info[0])}</b></div>`,
          button('open:wait:' + key, '任务分配 ' + more(), 'textBtn'),
        )
      })
      .join('')}</div>
    <div class="two equal">${box('处理器各核心', `<div class="cores">${cores.map((v, i) => `<div><span>核心 ${i + 1}</span>${line(v, 'blue', '核心 ' + (i + 1) + ' 占用')}<strong>${pct(v)}</strong><small>${watts.length === cores.length + 1 ? units(watts[i], 'W') : '无读数'}</small></div>`).join('') || '<p class="quiet">没有分核心读数。</p>'}</div>`)}${box(
      '容量与供电',
      kv([
        ['内存', mem(d.mem, d.total)],
        ['显存', mem(g.vram, g.vtotal)],
        ['磁盘剩余空间', units(d.free, 'GiB')],
        ['外接电源', d.ac === 1 ? '已连接' : d.ac === 0 ? '未接入' : '无读数'],
        ['电池余量', W.between(d.battery, 100) ? pct(d.battery) : '无读数'],
        ['上次采样', full(d.ts)],
      ]),
    )}</div>
    <p class="smallNote">曲线记录打开工作台期间的本机采样。间隔超过 15 秒的地方留空。缺失的温度读数不代表低温。</p>`
  )
}
function hardwareHome() {
  const data = arr(d.cores),
    n = C.coreCount || data.length || 0,
    power = arr(d.W),
    g = obj(d.gpu)
  const watts = power.length === n + 1 ? power[n] : null
  const valid = (v, limit = 100) => W.between(v, limit)
  const clean = (v, digits = 1) => (valid(v) ? fixed(v, digits) + '%' : '—')
  const wat = (v) => (valid(v, 2000) ? fixed(v, 1) + ' W' : '—')
  const util = valid(d.mempc)
    ? d.mempc
    : valid(d.mem, d.total) && d.total > 0
      ? (100 * d.mem) / d.total
      : null
  const capacity = valid(d.mem, d.total) && d.total > 0
  const powerSource =
    (d.ac === 1 ? '接通电源' : d.ac === 0 ? '电池供电' : '未上报') +
    (valid(d.battery) ? ' · ' + d.battery + '%' : '')
  const cell = (name, v, cls = '') =>
    `<div class="hwItem ${cls}"><span>${esc(name)}</span><b>${esc(v)}</b></div>`
  const columns = Array.from({ length: n }, (_, i) => {
    const v = data[i],
      ok = valid(v),
      w = wat(power.length >= n ? power[i] : null)
    return `<div class="coreBar" aria-label="核心 ${i + 1}，负载 ${clean(v, 0)}，功率 ${w}"><span>${clean(v, 0)}</span><div class="meter ${ok ? '' : 'absent'}"><i style="height:${ok ? v : 0}%"></i></div><span class="coreLabel">C${i + 1}</span><strong>${w}</strong></div>`
  }).join('')
  const cpu = `<section class="box hwCpu"><div class="boxHd"><h2>整机 CPU</h2><div class="hwCaption">${n ? '<span><i></i>' + n + ' 个处理器线程</span>' : ''}${button('nav:resources', '设备详情 ' + more(), 'textBtn')}</div></div>
    <div class="hwMetric"><b>${clean(d.cpu)}</b><span>封装功率 <strong>${wat(watts)}</strong></span>${C.processor ? '<small>' + esc(C.processor) + '</small>' : ''}</div>
    ${n ? `<div class="coreGrid" style="--num-cores:${Math.min(n, 8)}">${columns}</div>` : '<p class="quiet">当前没有分核心负载读数。</p>'}
    <div class="hwNote">${C.coreNote ? esc(C.coreNote) : '上方为核心负载，下方为各核心功率。'}</div>
  </section>`
  const memory = `<section class="box hwMem"><div class="boxHd"><h2>物理内存</h2>${badge(valid(util) ? clean(util) + ' 已用' : '未上报', 'blue')}</div>
    <div class="hwMetric"><b>${capacity ? fixed(d.mem) : '—'}</b><span>/ ${num(d.total) && d.total > 0 ? fixed(d.total) : '—'} GiB</span></div>
    ${line(util, 'blue', '物理内存占用率')}
    <div class="hwList">${cell('可用内存', capacity ? fixed(d.total - d.mem) + ' GiB' : '—')}
      ${cell(C.diskName || '磁盘剩余', units(d.free, 'GiB'))}${cell('电源', powerSource)}
      ${cell('CPU 温度', valid(d.ct, 140) ? fixed(d.ct) + ' °C' : '传感器暂不可用', valid(d.ct, 140) ? '' : 'nodata')}</div></section>`
  const gpu = `<section class="box hwGpu">${cell('本机显卡', C.gpuLabel || C.gpu, 'hwGpuName')}${cell('GPU 利用率', clean(g.util, 0))}
    ${cell('显存占用', valid(g.vram, g.vtotal) && g.vtotal > 0 ? fixed(g.vram, 2) + ' / ' + count(g.vtotal) + ' GiB' : '—')}
    ${cell('GPU 功率', wat(g.power))}${cell('GPU 温度', valid(g.temp, 150) ? fixed(g.temp, 0) + ' °C' : '—', valid(g.temp, 150) && valid(g.oplim, 150) && g.temp >= g.oplim ? 'warm' : '')}
  </section>`
  return `<div class="hwGrid ${stale ? 'past' : ''}" aria-label="${stale ? '上次采样的设备状态' : '本机硬件实时读数'}">${cpu}${memory}${gpu}</div>`
}
function home() {
  const t = today()
  return (
    project() +
    hero() +
    hardwareHome() +
    `<div class="two mainGrid">${box(t.date === day(now()) ? '今日进展' : '每日进展', dayStats(t, true), picker())}
   ${box('谁在算，下一步做什么', devices(true), button('nav:resources', icon('activity', 15) + ' 设备', 'textBtn'))}</div>`
  )
}
function drawCharts() {
  for (const [key, x] of chartRefs)
    if (!x.el.isConnected || x.el.dataset.chart !== key) {
      x.chart.destroy()
      chartRefs.delete(key)
    }
  document.querySelectorAll('[data-chart]').forEach((el) => {
    const key = el.dataset.chart,
      daily = key === 'daily',
      gpu = key === 'GPU',
      data = [],
      x = [],
      w = Math.floor(el.getBoundingClientRect().width)
    if (!w) return
    let start = 0,
      end = 24,
      max = 100
    if (daily) {
      const t = today(),
        m = dailyMetric(t)
      let acc = 0
      x.push(0)
      data.push(0)
      t.hours.forEach((h, i) => {
        if (t.date < day(liveNow()) || i <= +clock(liveNow()).slice(0, 2)) {
          x.push(i + 1)
          acc += m.val(h)
          data.push(acc)
        }
      })
      max = Math.max(1, Math.ceil(acc * 1.12))
    } else {
      end = d.ts
      start = end - rangePick * 60
      for (const sample of stats) {
        const t = sample[0] / 1000
        if (t < start || t > end) continue
        if (x.length && t - x.at(-1) > 15) {
          x.push(x.at(-1) + 1)
          data.push(null)
        }
        x.push(t)
        data.push(sample[gpu ? 2 : 1] ?? null)
      }
    }
    const signature = [
      w,
      start,
      end,
      max,
      key,
      x.length,
      getDay(),
      daily ? data.join('-') : '',
    ].join('/')
    const prev = chartRefs.get(key)
    if (prev && prev.el === el && prev.signature === signature) return
    const plotColor = gpu ? '#0ca58a' : '#245deb',
      fill = gpu ? '#0ca58a17' : '#245deb14'
    const axesCol = '#7d8ba2',
      range = (u, lo, hi) => [start, end],
      yRange = (u, lo, hi) => [0, max]
    if (prev && prev.el === el && prev.w === w) {
      prev.chart.setData([x, data], false)
      prev.chart.setScale('x', { min: start, max: end })
      prev.chart.setScale('y', { min: 0, max })
      prev.signature = signature
      prev.chart.redraw()
      return
    }
    prev?.chart.destroy()
    el.replaceChildren()
    const legend = document.createElement('div')
    legend.className = 'plotLegend'
    const options = {
      width: w,
      height: daily ? 197 : 171,
      padding: [12, 6, 0, 4],
      cursor: { drag: { x: false, y: false }, points: { size: 7 } },
      legend: { show: false },
      scales: { x: { time: false, range }, y: { range: yRange } },
      axes: [
        {
          stroke: axesCol,
          font: '11px "Segoe UI"',
          ticks: { show: false },
          size: 24,
          space: 60,
          grid: { show: false },
          values: (u, vs) => vs.map((v) => (daily ? pad(v) + '时' : clock(v).slice(0, 5))),
        },
        {
          stroke: axesCol,
          font: '11px "Segoe UI"',
          size: 43,
          ticks: { show: false },
          grid: { stroke: '#e7ecf4', width: 1 },
          values: (_, vs) => vs.map((v) => (daily ? count(v) : v + '%')),
        },
      ],
      series: [
        {},
        {
          stroke: plotColor,
          width: 2,
          fill,
          spanGaps: false,
          points: { size: 4, show: daily || x.length < 8 },
        },
      ],
      hooks: {
        setCursor: [
          (u) => {
            const i = u.cursor.idx,
              v = u.data[1]?.[i]
            legend.textContent = num(v)
              ? (daily ? pad(u.data[0][i]) + ' 时' : clock(u.data[0][i])) +
                '   ' +
                count(v) +
                (daily ? dailyMetric(today()).unit : '%')
              : ''
          },
        ],
      },
    }
    const chart = new uPlot(options, [x, data], el)
    el.append(legend)
    chartRefs.set(key, { w, signature, chart, el })
  })
}

// Read-only drawer. The most important explanation precedes the technical evidence.
const sect = (title, body) => `<section class="section"><h3>${esc(title)}</h3>${body}</section>`
const explain = (text, color = 'blue') => `<div class="hint ${color}">${esc(text)}</div>`
const hlink = (a, main, sub = '') =>
  button(
    a,
    `<span class="grow"><b>${esc(main)}</b>${sub ? '<small>' + esc(sub) + '</small>' : ''}</span>${more()}`,
    'entry',
  )
function formula() {
  const u = projectValue(),
    b = C.budget,
    eyebrow = C.scope + ' · 用时预估'
  if (u.issue)
    return { title: '等待读数', eyebrow, html: explain(u.issue + '。当前批次仍可查看。', 'amber') }
  const title = u.all ? '本轮已全部完成' : '预计还需约 ' + timeLeft(u.left)
  const after =
    u.all || u.left < 3600
      ? ''
      : sect(
          '照现在的速度继续算',
          kv(
            [1, 4, 8, 24]
              .filter((h) => h <= u.left / 3600)
              .map((h) => [
                '再算 ' + h + ' 小时',
                '约 ' + fixed(((u.spent + 3600 * h) * 100) / u.duration, 1) + '%',
              ]),
          ),
        )
  const head =
    explain(
      '已经算了约 ' +
        timeCost(u.spent) +
        '，预计总共需要 ' +
        timeCost(u.duration) +
        '。目前完成约 ' +
        planned(u.pct) +
        '。',
    ) +
    sect(
      '时间怎么记',
      '<p>从开始计算到现在，扣掉暂停和空等。CPU 和 GPU 一起算的一小时只算一小时。每天的记录在午夜分开。</p><p>总进度按已用计算时间占预计总时间的比例显示。运行速度有变化时，预计余量会跟着调整。最后一项通过检查后才显示 100%。</p>',
    )
  return {
    title,
    eyebrow,
    html:
      after +
      head +
      sect(
        '当前任务',
        kv([
          ['已完成', prog.count + ' / ' + C.target + ' 项'],
          ['剩余工时', timeCost(u.left)],
        ]) + '<p>并行时用时可能更短，暂停、重试或需要人工决定会延后完成。</p>',
      ),
  }
}
const holdText = {
  permission: '等待授权',
  dependency: '等待前置结果',
  decision: '需要你决定',
  safety: '等待安全条件',
  science: '核验未通过',
  execution: '运行出错',
  deadline: '已到授权期限',
  paused: '暂停派发',
}
function details(route) {
  const [type, id, key] = route.split(':'),
    j = task(id)
  if (type === 'decisions')
    return {
      title: '现在需要你决定',
      eyebrow: '接续条件',
      html:
        decisionJobs()
          .map(([j, k]) => hlink(openNode(j, k), keyTitle(j, k), j.title))
          .join('') || '<p>当前没有待决事项。</p>',
    }
  if (type === 'hour') return hourDetail(+id)
  if (type === 'old') {
    return {
      title: '早期计划记录',
      eyebrow: (j?.title || id) + ' · ' + key.slice(0, 10),
      html:
        explain('这是更改方案前的运行记录，已与当前批次分开。') +
        sect(
          '当时的事件',
          kv(
            rows
              .filter((e) => e.name === id && e.plan === key)
              .map((e) => [clock(e.t), e.key + ' ' + (eventText[e.state] || e.state)]),
          ),
        ),
    }
  }
  if (type === 'job' && j) {
    const current = j.steps.find((s) => s.k === j.key),
      last = latestReceipt(j)
    const relevant = rows
      .filter((x) => x.name === id && (!j.f.plan || x.plan === j.f.plan))
      .reverse()
    return {
      title: j.title,
      eyebrow: (j.device || '本机') + ' · 批次',
      html:
        explain(
          j.uncertain
            ? '正在等完整的任务读数。'
            : C.purpose || '通过检查后，继续派发已经获得许可的任务。',
        ) +
        sect(
          '现在做到哪一步',
          kv([
            ['状态', msgJob(j)],
            ['通过', j.n + ' / ' + j.total + ' 项'],
            ['最近验收', last ? full(last.t) + ' · ' + keyTitle(j, last.key) : '还没有完成记录'],
            ['最近采样', full(j.at)],
            ['下一步', whatNext(j)],
          ]),
        ) +
        (current
          ? sect(
              '当前步骤',
              hlink(openNode(j, current.k), keyTitle(j, current.k), '查看前置条件和受影响的任务'),
            )
          : '') +
        sect('任务顺序', nodeMap(j)) +
        sect(
          '执行详情',
          kv([
            ['批次标识', j.name],
            ['计划版本', j.f.plan?.slice(0, 12) || '无读数'],
            ['本次派发', full(j.f.start)],
            ['截止时间', j.f.deadline ? full(j.f.deadline) : '按计划完成后结束'],
          ]),
        ) +
        sect('最近事件', eventList(relevant, 8)),
    }
  }
  if (type === 'node' && j) {
    const s = j.steps.find((z) => z.k === key)
    if (!s)
      return {
        title: '计划已变化',
        eyebrow: j.title,
        html: hlink('open:' + jid(j), '查看当前批次'),
      }
    const st = stateNode(s, j),
      dependents = j.steps.filter((x) => x.deps.includes(key))
    const here = rows.filter((e) => e.name === id && e.key === key && e.plan === j.f.plan)
    const find = (state) => here.filter((e) => e.state === state).at(-1)?.t
    const reason = j.f.holds?.[key]
    const why = holdText
    return {
      title: lab(j, key),
      eyebrow: j.title + ' · ' + key,
      html:
        sect(
          '当前状态',
          kv([
            ['设备', s.device],
            ['状态', why[reason] || markClass[st][0]],
            ['计划工时', timeCost(C.budget.units[key])],
            ['派发', full(find('starting'))],
            ['首次输出', full(find('first_output'))],
            ['核验', full(j.f.verify?.[key])],
          ]),
        ) +
        sect(
          '要等什么',
          s.deps
            .map((k) =>
              hlink(
                openNode(j, k),
                lab(j, k),
                j.done.includes(k) ? '已核验' : j.errors.includes(k) ? '出错' : '尚未完成',
              ),
            )
            .join('') || '<p>没有前置任务。派发前需要确认资源和授权。</p>',
        ) +
        sect(
          '影响哪些任务',
          dependents.map((x) => hlink(openNode(j, x.k), lab(j, x.k), x.device)).join('') ||
            '<p>没有后续任务。</p>',
        ) +
        sect('下一步', hlink('open:' + jid(j), whatNext(j), '查看批次')),
    }
  }
  if (type === 'formula') return formula()

  if (type === 'wait') {
    const s = lane(id),
      r = readyInfo(id),
      g = id === 'GPU'
    return {
      title: id + ' · ' + s[3],
      eyebrow: '设备分配',
      html:
        explain(s[0] + '。' + s[1]) +
        sect(
          '任务状态',
          kv([
            [
              '项目分配',
              onDevice(id)
                .map((j) => j.title)
                .join('、') || '没有活动任务回执',
            ],
            ['整机占用率', pct(g ? d.gpu?.util : d.cpu)],
            ['确认就绪后等待', num(r.time) ? elapsed(r.time) : '未上报完整就绪条件'],
          ]),
        ) +
        sect(
          '什么时候算漏接',
          '<p>这条队列必须同时具备前置结果、授权、可用资源和安全条件。就绪 10 秒还没派发时检查，60 秒仍没启动时标红。</p><p>只有整机占用率，没有当前任务的就绪时间，就无法确认漏接时长。</p>',
        ) +
        hlink('nav:queue', '查看任务接续'),
    }
  }

  if (type === 'pairs') {
    const pairs = W.pairsOf(rows).reverse()
    return {
      title: '从验收到下一项派发',
      eyebrow: 'doit · 交接时刻',
      html:
        explain(
          '两条事件之间的间隔表示派发用了多久。计算端开始、第一次写出结果，分别看各自的时间。',
        ) +
        pairs
          .slice(0, 32)
          .map((p) => sect((C.labels?.[p.name] || p.name) + ' · ' + clock(p.at), pairCard(p)))
          .join(''),
    }
  }
  if (type === 'doit')
    return {
      title: '完成一项，接着做什么？',
      eyebrow: 'doit · 0.37.0',
      html:
        explain('接续由本机执行器负责。这个页面读取执行器的回执，关掉页面不会中断任务。') +
        sect(
          '按条件接续',
          '<p>先验收已完成的结果，跳过已经通过的节点。按 CPU 和 GPU 分别寻找有授权、资源充足、依赖已满足的任务。</p><p>需要判断的任务先保留。独立的任务可以先跑，只有依赖它的分支等待。</p>',
        ) +
        sect('派发记录', hlink('open:pairs', '查看派发时间记录')),
    }
  if (type === 'calendar')
    return {
      title: '每日进展',
      eyebrow: '任务回执',
      html: explain(
        '按本地日期统计已验收的任务，每个计划的同一项只记一次。没有完成时刻的旧回执不计入当天。',
      ),
    }
  if (type === 'status')
    return {
      title: '本机连接与控制',
      eyebrow: '本机状态',
      html:
        explain(
          stale
            ? '上次采样距现在已超过 15 秒，计时已冻结。页面断开不会停止后台执行器。'
            : '采集时间表示连接是否正常。任务输出和验收记录可以说明工作推进了多少。',
        ) +
        sect(
          '三种时间',
          kv([
            ['原始采样', full(d?.ts)],
            [
              '最近任务变化',
              full(
                Math.max(
                  0,
                  ...Object.values(prevProgress)
                    .filter(Boolean)
                    .map((x) => x.when || 0),
                ) || null,
              ),
            ],
            ['最近验收', full(rows.filter((e) => isDone(e.state)).at(-1)?.t)],
            ['本机检查', C.example ? '例子回放' : '每秒检查一次新快照'],
            ['本机缓存', storage ? '可用' : '当前会话'],
            ['计算控制', '只读'],
          ]),
        ) +
        sect(
          '接续与记录',
          hlink('open:doit', 'doit 接续规则') + hlink('open:calendar', '每日统计规则'),
        ),
    }
  return { title: '节点已更新', eyebrow: '当前记录', html: hlink('nav:queue', '回到最新任务') }
}
function renderDrawer() {
  if (!drawer || !d) return
  const x = details(drawer)
  redraw(
    $('dialoghead'),
    `<div class="flexEdge"><div class="crumb">${stack.length ? button('back', icon('chevron-left', 16) + ' 返回', 'textBtn') : icon('panel-right-open', 18)}${esc(x.eyebrow)}</div>${button('close', icon('x', 21), 'mini', '关闭详情 Esc')}</div><h2 id="drawerTitle">${esc(x.title)}</h2>`,
  )
  redraw($('dialogbody'), x.html)
}
function show(target) {
  if (!d || !target) return
  const dl = $('drawer')
  if (dl.open && drawer && drawer !== target)
    stack.push({
      route: drawer,
      top: $('dialogbody').scrollTop,
      act: document.activeElement?.dataset.action,
    })
  else if (!dl.open) {
    focusReturn = document.activeElement
    stack = []
  }
  drawer = target
  renderDrawer()
  if (!dl.open) dl.showModal()
  $('dialogbody').scrollTop = 0
  dl.querySelector('[data-action="close"]')?.focus({ preventScroll: true })
}
function closeDrawer(back = false) {
  if (back && stack.length) {
    const prev = stack.pop()
    drawer = prev.route
    renderDrawer()
    $('dialogbody').scrollTop = prev.top
    if (prev.act)
      $('drawer')
        .querySelector('[data-action="' + CSS.escape(prev.act) + '"]')
        ?.focus({ preventScroll: true })
    return
  }
  drawer = ''
  stack = []
  if ($('drawer').open) $('drawer').close()
  if (focusReturn?.isConnected) focusReturn.focus({ preventScroll: true })
}
function render() {
  const t = now(),
    age = d ? t - d.ts * 1000 : Infinity
  stale = age > 15000 || age < -5000
  lastDay = day(now())
  redraw(
    $('nav'),
    nav
      .map(([k, ic, n]) =>
        button(
          'nav:' + k,
          icon(ic, 17) + '<span>' + n + '</span>',
          k === view ? 'active' : '',
          null,
          k === view ? 'aria-current="page"' : '',
        ),
      )
      .join(''),
  )
  const label = C.example ? '示例回放' : !d ? '连接中' : stale ? '上次记录' : '本机实时'
  redraw(
    $('health'),
    `<i class="signal ${stale ? 'amber' : 'mint'}"></i><span>${label}</span>${d ? '<time>' + clock(d.ts) + '</time>' : ''}`,
  )
  $('health').disabled = !d
  let note = ''
  if (!d && t - waitingSince > 1000)
    note = '没有读到同目录的 live.js。请将工作台与采集文件放在一起，页面会自动重新连接。'
  else if (d && stale) note = '采样已过期 · 显示 ' + full(d.ts) + ' 的上次记录，计时已暂停。'
  else if (d?.runtime?.held && d.ts - d.runtime.at > 3)
    note = '正在补读计时记录，暂时保留上次完整用时。'
  else if (alerts.length) note = '部分任务正在交接，暂时保留最近完整记录。'
  else if (lastError) note = lastError
  redraw(
    $('notice'),
    note
      ? '<div class="notice">' +
          icon('circle-alert', 16) +
          esc(note) +
          button('reload', '重试', 'textBtn') +
          '</div>'
      : '',
  )
  if (!d) {
    if (note) redraw($('root'), '<div class="empty">等待本机采集器…</div>')
    return
  }
  const root =
    view === 'daily'
      ? dailyPage()
      : view === 'queue'
        ? queuePage()
        : view === 'resources'
          ? resourcePage()
          : home()
  redraw($('root'), root)
  redraw(
    $('foot'),
    `<span>${icon('eye', 15)} 只读 · ${esc(C.node)}<i></i>${C.example ? '离线示例' : '关掉页面不影响计算'}</span>${button('open:status', '连接与说明 ' + icon('circle-help', 15), 'textBtn')}`,
  )
  renderDrawer()
  drawCharts()
  document.documentElement.dataset.state = stale ? 'stale' : 'live'
}
function activate(a) {
  const [act, x] = a.split(':')
  if (act === 'open') {
    show(a.slice(5))
    return
  }
  if (act === 'close' || act === 'back') {
    closeDrawer(act === 'back')
    return
  }
  if (act === 'nav') {
    if (!nav.some((n) => n[0] === x)) return
    closeDrawer()
    view = x
    if (view === 'home') datePick = ''
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  if (act === 'toggleStage') {
    openStage = !openStage
    if (!openStage) stage = 0
  }
  if (act === 'stage') stage = stage === +x ? 0 : +x
  if (act === 'day') datePick = +x === 0 ? '' : dayAdd(getDay(), +x)
  if (act === 'pick') datePick = x
  if (act === 'day' || act === 'pick') if (datePick >= day(now())) datePick = ''
  if (act === 'hour') {
    show(a)
    return
  }
  if (act === 'export') {
    exportDay()
    return
  }
  if (act === 'range') rangePick = +x
  if (act === 'graph') graphMode = x
  if (act === 'filter') {
    filter = x
    eventPage = 0
  }
  if (act === 'page') {
    eventPage = Math.max(0, eventPage + +x)
  }
  if (['nav', 'day', 'pick'].includes(act)) eventPage = 0
  if (act === 'reload') {
    poll()
    return
  }
  persist()
  render()
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]')
  if (!btn || btn.disabled) return
  activate(btn.dataset.action)
})
document.addEventListener('change', (e) => {
  if (e.target.id === 'date' && e.target.value) activate('pick:' + e.target.value)
})
$('drawer').addEventListener('cancel', (e) => {
  e.preventDefault()
  closeDrawer(true)
})
$('drawer').addEventListener('click', (e) => {
  if (e.target === $('drawer') && e.clientX < $('drawer').getBoundingClientRect().left)
    closeDrawer()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !drawer && !$('drawer').open && view === 'home') {
    if (stage) stage = 0
    else openStage = false
    persist()
    render()
  }
})
window.addEventListener('resize', () =>
  requestAnimationFrame(() => {
    if (d) drawCharts()
  }),
)
function preview() {
  const ts = demoTS,
    iso = (t) => new Date(t).toISOString(),
    past = (s) => iso(ts - s * 1000),
    done = ['parse', 'clean', 'outline']
  const ev = [
    ['parse', 3900, 3880],
    ['clean', 3879, 3510],
    ['outline', 3509, 2400],
  ].flatMap(([k, t, a]) => [
    [past(t), k, 'starting'],
    [past(a), k, 'between'],
  ])
  ev.push([past(2399), 'summarize', 'starting'])
  ingest({
    ts: ts / 1000,
    at: iso(ts),
    job: { accepted: 3 },
    runtime: {
      revision: 'wall-1',
      at: ts / 1000,
      seconds: 3900,
      by_day: { [day(ts)]: 3900 },
      running: { summarize: 2399 },
    },
    workflow: {
      batches: [
        {
          name: 'pipeline',
          n: 3,
          total: 5,
          state: 'running',
          active: true,
          key: 'summarize',
          at: iso(ts),
          device: 'CPU',
        },
      ],
      workspace: {
        feed: {
          pipeline: {
            done,
            events: ev,
            verify: { parse: past(3880), clean: past(3510), outline: past(2400) },
            errors: [],
            plan: 'example',
            start: past(2399),
          },
        },
      },
    },
  })
}
let timer = null,
  source = null
function poll() {
  if (!C.live || locked) return
  clearTimeout(timer)
  locked = true
  const s = document.createElement('script')
  source = s
  let done = false,
    received = false
  window.refreshBoard = (z) => {
    if (document.currentScript !== s || done) return
    received = true
    try {
      ingest(z)
    } catch (err) {
      lastError = '本次记录未能完整读取'
      console.error(err)
    }
  }
  const timeout = setTimeout(() => finish('等待本机快照'), 4500)
  function finish(msg = '') {
    if (done) return
    done = true
    clearTimeout(timeout)
    s.remove()
    if (msg) lastError = msg
    locked = false
    source = null
    if (!document.hidden) {
      const cadence = clamp(C.poll || 1000, 1000, 5000)
      const due = d?.period_ms === 1000 ? d.ts * 1000 + 1250 - Date.now() : cadence
      timer = setTimeout(poll, due > 50 && due < 1600 ? Math.max(150, due) : cadence)
    }
  }
  s.onload = () => finish(received ? '' : '暂时没有可读取的快照')
  s.onerror = () => finish('本机快照暂时不可用')
  s.src = './live.js?v=' + Date.now()
  document.head.appendChild(s)
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer)
  else {
    poll()
    render()
  }
})
document.title = C.name + ' · 计算工作台'
render()
if (C.example) preview()
else {
  const cached = read('latest', null)
  if (validSrc(cached))
    try {
      ingest(cached, true)
    } catch {}
  poll()
  setInterval(() => {
    if (document.hidden) return
    if (
      !d ||
      stale !== now() - d.ts * 1000 > 15000 ||
      day(now()) !== lastDay ||
      lastError ||
      d.ready_by_device ||
      jobs.some((j) => j.active && num(j.at) && now() - j.at >= 35000 && !stale && !j.late)
    )
      render()
  }, 1000)
}
