/* Reducer shared by the offline UI and the Node test suite. No file access. */
;(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.Workbench = factory()
})(globalThis, function () {
  'use strict'
  const num = (x) => typeof x === 'number' && Number.isFinite(x)
  const arr = (x) => (Array.isArray(x) ? x : [])
  const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {})
  const between = (n, hi) => num(n) && n >= 0 && n <= hi
  const stamp = (x) =>
    num(x) ? (x > 1e12 ? x : x * 1000) : typeof x === 'string' && x ? Date.parse(x) : NaN
  const idok = (s) => typeof s === 'string' && /^[a-zA-Z0-9_\-]{1,90}$/.test(s)

  const states = new Set([
    'verified_existing',
    'between',
    'starting',
    'first_output',
    'failed',
    'paused',
    'task_error',
    'complete',
    'blocked',
    'ready',
    'resumed',
    'verifying',
    'accepted',
  ])
  const isDone = (s) => s === 'between' || s === 'verified_existing' || s === 'accepted'
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi))
  function day(t, off = 480) {
    const ms = stamp(t)
    return num(ms) ? new Date(ms + off * 60000).toISOString().slice(0, 10) : ''
  }
  function progress(d, c) {
    const count = d.job?.accepted
    if (
      !Number.isSafeInteger(count) ||
      !between(count, c.target) ||
      !Number.isSafeInteger(c.target) ||
      c.target <= 0
    )
      return { issue: '完成数缺失或超出计划', pct: null, count: null }
    return { issue: '', count, pct: (100 * count) / c.target, all: count === c.target }
  }
  // Plan seconds remain distinct from verified counts. Parallel lanes share the same clock.
  function estimate(c, p, jobs = []) {
    const b = obj(c.budget),
      cost = obj(b.units),
      j = jobs.find((x) => x.name === c.batch)
    const invalid = (issue) => ({ issue, parts: [], pct: null, earned: null, keys: [] })
    const target = c.target,
      plan = arr(c.parts)
    if (
      p.issue ||
      !j?.hasIds ||
      j.uncertain ||
      j.planMismatch ||
      j.total !== target ||
      j.n !== p.count ||
      j.done.length !== j.n
    )
      return invalid(p.issue || '等待同一批次的完整回执')
    const declared = plan.flatMap((x) => arr(x.keys)),
      known = new Set(declared)
    if (
      known.size !== target ||
      declared.length !== target ||
      !plan.every((x) => x.keys.length && x.name) ||
      declared.some((k) => !idok(k) || !(num(cost[k]) && cost[k] > 0)) ||
      j.done.some((k) => !known.has(k) || j.errors.includes(k))
    )
      return invalid('计划工时与任务清单不一致')
    const sum = (items) => items.reduce((a, k) => a + cost[k], 0)
    const total = sum(declared),
      earned = sum(j.done),
      all = j.n === target
    const parts = plan.map((group) => {
      const work = sum(group.keys),
        earn = sum(group.keys.filter((k) => j.done.includes(k)))
      const running =
        !!j.active && group.keys.some((k) => k === j.key || j.workers?.some((w) => w.key === k))
      const done = group.keys.every((k) => j.done.includes(k))
      return {
        name: group.name,
        work,
        earn,
        done,
        running: running && !done,
        wait: earn ? '进行中' : '待开始',
        pct: done ? 100 : Math.min(99.99, (100 * earn) / work),
        weight: (100 * work) / total,
      }
    })
    return {
      id: b.id,
      issue: '',
      pct: all ? 100 : Math.min(99.99, (100 * earned) / total),
      earned,
      total,
      parts,
      all,
      keys: j.done,
      left: all ? 0 : total - earned,
    }
  }
  // Rehearse the remaining tasks in dependency order, using the advertised device slots.
  function remaining(c, j, active = {}) {
    const finish = new Map(j.done.map((k) => [k, 0])),
      units = c.budget.units,
      slots = {}
    const list = arr(c.steps?.[c.batch]).filter((s) => !finish.has(s.k))
    const lanes = c.capacity || {}
    const ready = (s) => s.deps.every((k) => finish.has(k))
    for (const s of list) {
      const n = lanes[s.device] ?? 1
      if (!Number.isInteger(n) || n < 1 || n > 64 || !['CPU', 'GPU'].includes(s.device)) return null
      slots[s.device] ??= Array(n).fill(0)
    }
    while (list.length) {
      let chosen = -1,
        soon = Infinity,
        slot = 0,
        started = false
      for (let i = 0; i < list.length; i++) {
        const s = list[i]
        if (!ready(s)) continue
        const lane = slots[s.device],
          first = Math.min(...lane),
          now = num(active[s.k])
        const t = Math.max(first, ...s.deps.map((k) => finish.get(k)))
        if (chosen < 0 || (now && !started) || (now === started && t < soon)) {
          chosen = i
          soon = t
          slot = lane.indexOf(first)
          started = now
        }
      }
      if (chosen < 0) return null
      const s = list.splice(chosen, 1)[0],
        cost = units[s.k],
        spent = active[s.k]
      if (!num(cost) || cost <= 0) return null
      const eta = soon + Math.max(0.01, cost - (num(spent) && spent >= 0 ? spent : 0))
      finish.set(s.k, eta)
      slots[s.device][slot] = eta
    }
    return Math.max(0, ...finish.values())
  }
  function timeView(c, p, jobs, d, base) {
    if (base.issue) return base
    const time = d?.runtime,
      j = jobs.find((j) => j.name === c.batch)
    const observed =
      time?.revision === 'wall-1' &&
      num(time.seconds) &&
      time.seconds >= 0 &&
      num(d.ts) &&
      Math.abs(time.at - d.ts) < 2
    const spent = observed ? time.seconds : base.earned
    const running = observed && j.active && !j.late ? obj(time.running) : {}
    const planned = remaining(c, j, running)
    if (planned == null) return { ...base, pct: null, issue: '任务先后顺序或设备配置有误' }
    const left = base.all ? 0 : Math.max(0.01, planned)
    const duration = spent + left
    const pct = base.all ? 100 : Math.min(99.99, (spent / duration) * 100)
    return {
      ...base,
      spent,
      left,
      duration,
      pct,
      byDay: observed ? obj(time.by_day) : {},
      observed,
      active: !!j.active,
    }
  }
  function dailyCredit(c, estimate, t) {
    if (estimate.issue || !(estimate.duration > 0)) return null
    const seconds = estimate.byDay?.[t.date]
    if (num(seconds) && seconds >= 0)
      return { value: (100 * seconds) / estimate.duration, complete: estimate.observed, seconds }
    if (!t.seen) return null
    const accounted = t.receipts
      .filter((r) => r.name === c.batch && estimate.keys.includes(r.key))
      .reduce((n, r) => n + c.budget.units[r.key], 0)
    return { value: (100 * accounted) / estimate.total, complete: false, seconds: accounted }
  }
  function planFor(name, c) {
    return arr(c.steps?.[name])
  }
  function checkGraph(steps) {
    const map = new Map(steps.map((x) => [x.k, x])),
      seen = new Set(),
      visiting = new Set()
    if (map.size !== steps.length) throw Error('节点名重复')
    function visit(k) {
      if (!map.has(k) || !idok(k)) throw Error('前置项缺失')
      if (visiting.has(k)) throw Error('检测到循环依赖')
      if (seen.has(k)) return
      visiting.add(k)
      for (const dep of map.get(k).deps || []) visit(dep)
      visiting.delete(k)
      seen.add(k)
    }
    steps.forEach((t) => visit(t.k))
    return true
  }
  function taskState(s, j) {
    if (j.errors.includes(s.k)) return 'error'
    if (j.done.includes(s.k)) return 'done'
    if (j.f.holds?.[s.k] === 'decision') return 'decision'
    if (j.f.holds?.[s.k] === 'dependency') return 'waiting'
    if (j.f.holds?.[s.k]) return 'hold'
    if (j.active && (j.key === s.k || j.workers?.some((w) => w.key === s.k)))
      return j.late ? 'unknown' : 'running'
    if (s.deps.some((k) => j.errors.includes(k))) return 'blocked'
    if (s.deps.some((k) => !j.done.includes(k))) return 'waiting'
    return j.paused ? 'hold' : 'pending'
  }
  function normalizeJobs(d, c, prev = []) {
    const r = obj(d.workflow),
      w = obj(r.workspace),
      feed = obj(w.feed)
    const list = arr(r.batches),
      jobs = [],
      bad = []
    for (const raw of list) {
      if (!idok(raw?.name)) continue
      const name = raw.name,
        old = prev.find((j) => j.name === name)
      let f = obj(feed[name])
      const pinned = c.stepsPlan?.[name],
        planMismatch = !!pinned && !!f.plan && f.plan !== pinned
      const invalid =
        !Number.isInteger(raw.n) ||
        !Number.isInteger(raw.total) ||
        raw.total < 1 ||
        !between(raw.n, raw.total)
      const inconsistent = f.issue || f.changed || w.issue || invalid
      if (inconsistent) {
        bad.push(name)
        const same =
          old &&
          old.key === (raw.key || '') &&
          old.n === raw.n &&
          old.total === raw.total &&
          old.state === raw.state &&
          (!f.plan || old.f.plan === f.plan)
        if (old && (same || invalid)) {
          jobs.push({ ...old, uncertain: true, late: true })
          continue
        }
        if (invalid) continue
        f = {}
      }
      let steps = planMismatch ? [] : planFor(name, c)
      const done = [...new Set(arr(f.done).filter(idok))]
      const errors = arr(f.errors).filter(idok),
        active = !!raw.active && !['complete', 'failed', 'blocked', 'paused'].includes(raw.state)
      const at = stamp(raw.at),
        age = stamp(d.ts) - at
      const late = active && (raw.late || !(age <= 35000 && age >= -3000))
      const paused = ['paused', 'blocked'].includes(raw.state) || w.manual === true
      const key = idok(raw.key) ? raw.key : ''
      const j = {
        ...raw,
        name,
        key,
        f,
        active,
        paused,
        at,
        steps,
        late,
        done,
        errors,
        uncertain: !!inconsistent,
        fault: !!raw.errors || errors.length > 0 || raw.state === 'failed',
        title: c.labels?.[name] || raw.title || name,
        planMismatch,
        historyMismatch: planMismatch,
        device:
          steps.find((s) => s.k === key)?.device ||
          (['CPU', 'GPU'].includes(raw.device) ? raw.device : null),
        complete: raw.state === 'complete' && !raw.errors && !errors.length,
        hasIds: Array.isArray(f.done),
      }
      j.next = steps.find((s) => taskState(s, j) === 'pending') || null
      j.todo = steps.filter((s) => taskState(s, j) === 'pending')
      if ((!j.hasIds && raw.n > 0) || j.planMismatch || j.complete) {
        j.next = null
        j.todo = []
      }
      if (j.planMismatch) bad.push(name)
      jobs.push(j)
    }
    return { jobs, bad }
  }

  // Receipts are unique per plan and node. Replayed acknowledgements don't
  // create a second day of work. Times are milliseconds in memory.
  function ledger(previous, imports = []) {
    const book = new Map(),
      imported = new Set()
    function push(name, plan, at, key, state, extra = {}) {
      const t = stamp(at)
      if (!idok(name) || !num(t) || (!idok(key) && key !== '') || !states.has(state)) return
      const v = idok(plan) ? plan : 'local'
      const unique = [name, v, key, isDone(state) ? 'ok' : state, isDone(state) ? '' : t].join('/')
      const old = book.get(unique)
      if (old && (old.t <= t || (old.state === 'between' && state === 'verified_existing'))) {
        if (num(extra.end) && !old.end) old.end = extra.end
        if (num(extra.start) && !old.start) old.start = extra.start
        return
      }
      const row = { name, plan: v, t, key, state }
      for (const f of ['start', 'end']) if (num(extra[f] ?? old?.[f])) row[f] = extra[f] ?? old[f]
      book.set(unique, row)
    }
    function restore(a) {
      for (const x of arr(a)) {
        if (x) push(x.name, x.plan, x.t, x.key, x.state, x)
      }
    }
    restore(previous)
    for (const src of imports)
      for (const [at, key, state, plan] of src.events || [])
        push(src.id, plan || src.plan, at, key, state)
    function sync(jobs) {
      for (const j of jobs) {
        if (j.uncertain) continue
        const f = j.f,
          p = f.plan || 'local'
        for (const e of arr(f.events)) if (Array.isArray(e)) push(j.name, p, e[0], e[1], e[2])
        if (j.active && j.key && f.start) push(j.name, p, f.start, j.key, 'starting')
        for (const k of j.done) {
          const t = f.verify?.[k],
            receipt = obj(f.receipts?.[k])
          const rec = { start: stamp(receipt.start), end: stamp(receipt.end) }
          if (t) push(j.name, p, t, k, 'accepted', rec)
        }
        if (j.active && j.key && f.output?.first_at)
          push(j.name, p, f.output.first_at, j.key, 'first_output')
      }
      return all()
    }
    function all() {
      return [...book.values()].sort((a, b) => a.t - b.t).slice(-4800)
    }
    return { all, push, sync, restore }
  }
  function splitDay(c, rows, date, marks = []) {
    const hours = Array.from({ length: 24 }, () => ({ tasks: 0 }))
    const offset = c.offset ?? 480
    const receipts = [],
      carried = [],
      failures = [],
      labels = new Set()
    for (const ev of rows) {
      if (['failed', 'task_error', 'blocked'].includes(ev.state) && day(ev.t, offset) === date)
        failures.push(ev)
      if (!isDone(ev.state) || !ev.key) continue
      const t = ev.end || ev.t
      if (day(t, offset) !== date) continue
      if (ev.state === 'verified_existing' && !ev.end) {
        carried.push(ev)
        continue
      }
      const identity = ev.name + '/' + ev.plan + '/' + ev.key
      if (labels.has(identity)) continue
      labels.add(identity)
      receipts.push(ev)
      const h = new Date(t + offset * 60000).getUTCHours()
      hours[h].tasks++
    }
    const sum = (k) => hours.reduce((n, h) => n + h[k], 0)
    const tasks = sum('tasks')
    return {
      date,
      hours,
      groups: [],
      receipts,
      carried,
      failures,
      tasks,
      extraEvents: [],
      seen: !!(tasks || carried.length || failures.length),
    }
  }
  function pairsOf(rows) {
    const prev = new Map(),
      out = []
    for (const row of rows) {
      const id = row.name + '/' + row.plan
      if (isDone(row.state)) prev.set(id, row)
      if (['paused', 'task_error', 'blocked', 'failed', 'complete'].includes(row.state))
        prev.delete(id)
      if (row.state === 'starting' && prev.has(id)) {
        const last = prev.get(id)
        prev.delete(id)
        if (last.key === row.key || last.t > row.t) continue
        const match = rows.find(
          (r) =>
            r.plan === row.plan &&
            r.name === row.name &&
            r.key === row.key &&
            isDone(r.state) &&
            r.t >= row.t,
        )
        const initial = rows.find(
          (r) =>
            r.plan === row.plan &&
            r.name === row.name &&
            r.key === row.key &&
            r.state === 'first_output' &&
            r.t >= row.t,
        )
        out.push({
          name: row.name,
          from: last.key,
          to: row.key,
          at: row.t,
          base: last.t,
          lag: row.t - last.t,
          begin: match?.start >= row.t ? match.start : null,
          first: initial?.t ?? null,
        })
      }
    }
    return out
  }
  function scoreAvailability(q, at) {
    if (!q) return { level: 'unknown', time: null }
    if (
      q.blocked ||
      q.protected ||
      q.paused ||
      !q.authorized ||
      !q.healthy ||
      !q.resources ||
      q.sleeping
    )
      return { level: 'hold', time: null }
    if (q.running || q.dispatchAt) return { level: 'busy', time: null }
    const start = stamp(q.readyAt),
      span = stamp(at) - start
    if (!q.ready || !num(start) || !between(span, 30 * 86400000))
      return { level: 'unknown', time: null }
    return { level: span >= 60000 ? 'alarm' : span >= 10000 ? 'late' : 'ready', time: span }
  }
  function snapshotCheck(d, last, now = Date.now()) {
    if (!d || !num(d.ts) || !num(stamp(d.at)) || Math.abs(stamp(d.at) - d.ts * 1000) > 3000)
      return 'invalid'
    if (d.ts * 1000 > now + 5000) return 'future'
    if (last && d.ts <= last.ts) return d.ts === last.ts ? 'same' : 'old'
    return 'ok'
  }
  function updateAdvance(prior, j, ts) {
    if (j.uncertain) return prior
    const f = j.f,
      step = j.step,
      signature = [f.plan, j.key, j.n, j.done.join(','), step, j.state].join('|')
    if (prior?.signature === signature) return prior
    const confirmed = Math.max(
      ...Object.values(obj(f.verify))
        .map(stamp)
        .filter((n) => num(n) && n <= ts + 2000),
      0,
    )
    return {
      signature,
      when: prior ? ts : confirmed || null,
      seen: !!prior,
      confirmed,
      step,
      firstStep: !!prior && num(step),
    }
  }
  function describe(c, j) {
    return c.text?.[j.key] || j.key || j.title
  }
  return {
    num,
    arr,
    obj,
    between,
    stamp,
    idok,
    isDone,
    clamp,
    day,
    progress,
    estimate,
    remaining,
    timeView,
    dailyCredit,
    planFor,
    checkGraph,
    taskState,
    normalizeJobs,
    ledger,
    splitDay,
    pairsOf,
    scoreAvailability,
    snapshotCheck,
    updateAdvance,
    describe,
  }
})
