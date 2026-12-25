'use strict'
const assert = require('node:assert/strict')
const W = require('../src/core.js')
const c = require('../example.json')
let passed = 0
function test(name, run) {
  run()
  console.log('pass', name)
  passed++
}
test('weighted progression at each accepted unit', () => {
  const order = ['parse', 'clean', 'outline', 'summarize', 'report']
  let prev = -1
  for (let i = 0; i <= c.target; i++) {
    const done = order.slice(0, i)
    const p = W.progress({ job: { accepted: i } }, c)
    const e = W.estimate(c, p, [
      { name: c.batch, hasIds: true, total: c.target, n: i, done, errors: [] },
    ])
    assert.equal(e.issue, '')
    assert.equal(
      e.total,
      Object.values(c.budget.units).reduce((x, y) => x + y),
    )
    assert.equal(
      e.earned,
      done.reduce((n, k) => n + c.budget.units[k], 0),
    )
    assert.equal(e.left, e.total - e.earned)
    assert.ok(Math.abs(e.parts.reduce((a, b) => a + b.weight, 0) - 100) < 1e-8)
    assert.equal(e.all, i === c.target)
    if (e.all) assert.equal(e.pct, 100)
    assert.ok(e.pct > prev)
    prev = e.pct
  }
})
test('out of range or missing values are never completion', () => {
  for (const accepted of [-1, c.target + 0.2, '1', null, Infinity, undefined, NaN]) {
    const p = W.progress({ job: { accepted } }, c)
    assert.ok(p.issue)
    assert.equal(W.estimate(c, p).pct, null)
  }
  assert.ok(W.estimate({ ...c, budget: {} }, { count: 0, pct: 0 }).issue)
})
test('dependency validation and branch isolation', () => {
  const steps = W.planFor('pipeline', c)
  assert.ok(W.checkGraph(steps))
  assert.throws(() =>
    W.checkGraph([
      { k: 'a', deps: ['b'] },
      { k: 'b', deps: ['a'] },
    ]),
  )
  assert.throws(() => W.checkGraph([{ k: 'a' }, { k: 'a' }]))
  assert.throws(() => W.checkGraph([{ k: 'a', deps: ['unknown'] }]))
  const j = { errors: ['clean'], done: ['parse'], f: {} }
  assert.equal(
    W.taskState(
      steps.find((s) => s.k === 'summarize'),
      j,
    ),
    'blocked',
  )
  assert.equal(
    W.taskState(
      steps.find((s) => s.k === 'outline'),
      j,
    ),
    'pending',
  )
  j.f.holds = { outline: 'decision' }
  assert.equal(
    W.taskState(
      steps.find((s) => s.k === 'outline'),
      j,
    ),
    'decision',
  )
})
test('midnight, repeated success, previously accepted, and plan changes', () => {
  const log = W.ledger(),
    at = Date.parse('2025-05-01T16:00:00Z')
  const add = (delta, key, state, plan = 'a') => log.push('pipeline', plan, at + delta, key, state)
  add(-50, 'parse', 'between')
  add(20, 'parse', 'between')
  add(30, 'parse', 'verified_existing')
  add(50, 'clean', 'starting')
  add(55, 'clean', 'first_output')
  add(501, 'clean', 'between')
  add(502, 'old', 'verified_existing')
  add(701, 'parse', 'between', 'b')
  const records = W.ledger(log.all()).all()
  const a = W.splitDay(c, records, '2025-05-01'),
    b = W.splitDay(c, records, '2025-05-02')
  assert.equal(a.tasks, 1)
  assert.equal(a.hours[23].tasks, 1)
  assert.equal(b.tasks, 2)
  assert.equal(b.carried.length, 1)
  assert.equal(b.hours[0].tasks, 2)
  assert.equal(W.pairsOf(records)[0].lag, 100)
  assert.equal(W.pairsOf(records)[0].first, at + 55)
})
test('data validity, heartbeat, stale and protected devices', () => {
  const ms = Date.parse('2025-05-01T16:00:00Z'),
    at = new Date(ms).toISOString()
  const z = { at, ts: ms / 1000 }
  assert.equal(W.snapshotCheck(z, null, ms), 'ok')
  assert.equal(W.snapshotCheck(z, z, ms), 'same')
  assert.equal(W.snapshotCheck(z, { ts: z.ts + 1 }, ms), 'old')
  assert.equal(W.snapshotCheck(z, null, ms - 6000), 'future')
  assert.equal(W.snapshotCheck({ ...z, at: null }, null, ms), 'invalid')
  const q = { authorized: true, resources: true, healthy: true, ready: true, readyAt: at }
  for (const [t, k] of [
    [0, 'ready'],
    [9999, 'ready'],
    [10000, 'late'],
    [59999, 'late'],
    [60000, 'alarm'],
  ])
    assert.equal(W.scoreAvailability(q, ms + t).level, k)
  for (const key of ['paused', 'sleeping', 'protected', 'blocked'])
    assert.equal(W.scoreAvailability({ ...q, [key]: true }, ms + 61000).level, 'hold')
  assert.equal(W.scoreAvailability({ ...q, authorized: false }, ms + 61000).level, 'hold')
  assert.equal(W.scoreAvailability({ ...q, running: true }, ms + 61000).level, 'busy')
  assert.equal(W.scoreAvailability(null, ms).level, 'unknown')
})
test('bad frame preserves previous job, active work ages independently', () => {
  const ms = Date.parse('2025-05-01T16:00:00Z'),
    at = new Date(ms).toISOString()
  const f = { done: ['parse'], plan: 'one' },
    node = { name: 'pipeline', state: 'running', key: 'clean', n: 1, total: 5, at, active: true }
  const frame = {
    ts: ms / 1000,
    workflow: { batches: [node], workspace: { feed: { pipeline: f } } },
  }
  const j = W.normalizeJobs(frame, c).jobs[0]
  assert.ok(!j.late)
  assert.equal(j.next.k, 'outline')
  const x = W.updateAdvance(null, j, ms)
  assert.deepEqual(W.updateAdvance(x, j, ms + 10000), x)
  assert.ok(W.normalizeJobs({ ...frame, ts: ms / 1000 + 36 }, c).jobs[0].late)
  f.changed = true
  assert.ok(W.normalizeJobs(frame, c, [j]).jobs[0].uncertain)
})
test('elapsed time includes partial work and excludes parallel overlap', () => {
  const done = ['parse', 'clean']
  const j = { name: c.batch, hasIds: true, total: c.target, n: 2, done, errors: [], active: true }
  const now = Date.now() / 1000,
    p = W.progress({ job: { accepted: 2 } }, c)
  const base = W.estimate(c, p, [j])
  const alt = structuredClone(c)
  alt.steps.pipeline.find((s) => s.k === 'outline').device = 'GPU'
  const d = {
    ts: now,
    runtime: {
      revision: 'wall-1',
      at: now,
      seconds: 460,
      running: { outline: 110, summarize: 70 },
    },
  }
  const value = W.timeView(alt, p, [j], d, base)
  assert.equal(value.left, 4800 - 70 + 300)
  assert.equal(value.spent, 460)
  assert.ok(Math.abs(value.pct - (460 / (460 + 5030)) * 100) < 1e-5)
  assert.equal(W.timeView(c, p, [j], { ts: now }, base).left, 5700)
})
test('malformed and mismatched plan cannot report 100%', () => {
  const j = {
    name: c.batch,
    hasIds: true,
    total: c.target,
    n: 5,
    done: ['parse', 'clean', 'outline', 'summarize', 'report'],
    errors: ['parse'],
  }
  assert.equal(W.estimate(c, W.progress({ job: { accepted: 5 } }, c), [j]).pct, null)
  assert.equal(
    W.remaining(
      { ...c, steps: { pipeline: [{ k: 'parse', device: 'CPU', deps: ['parse'] }] } },
      { done: [] },
    ),
    null,
  )
})
test('a retry has a fresh status even while its details arrive', () => {
  const ts = 1780000000,
    at = new Date(ts * 1000).toISOString()
  const job = {
    name: 'pipeline',
    state: 'failed',
    key: '',
    n: 0,
    total: 5,
    at,
    active: false,
    errors: 1,
  }
  const feed = {
    pipeline: { plan: 'one', done: [], errors: ['parse'], failure: { parse: 'previous attempt' } },
  }
  const frame = { ts, workflow: { batches: [job], workspace: { feed } } }
  const first = W.normalizeJobs(frame, c).jobs[0]
  assert.equal(first.fault, true)
  Object.assign(job, { active: true, key: 'clean', state: 'running', n: 1, errors: 0 })
  feed.pipeline = { changed: true }
  const mid = W.normalizeJobs(frame, c, [first]).jobs[0]
  assert.ok(mid.uncertain)
  assert.equal(mid.key, 'clean')
  assert.equal(mid.n, 1)
  assert.equal(mid.fault, false)
  assert.deepEqual(mid.errors, [])
  feed.pipeline = { plan: 'one', done: ['parse'], errors: [] }
  const restored = W.normalizeJobs(frame, c, [mid]).jobs[0]
  assert.equal(restored.active, true)
  assert.ok(!restored.fault && !restored.uncertain)
})
console.log('Passed:', passed)
