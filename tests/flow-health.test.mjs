// 2026-12-24: flow-health 增加活动流程离屏、env.get 未声明、敏感 debug 与离群坐标检查。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../snippets/flow-health.js', import.meta.url), 'utf8')
const run = (RED, document) => new Function('RED', 'document', 'return (' + src + ')')(RED, document)

function makeContext({ tabs, nodes, links = [], rects = {}, chart = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }, active = tabs[0].id } = {}) {
  const byId = Object.fromEntries(nodes.map(n => [n.id, n]))
  const RED = {
    nodes: {
      eachWorkspace(fn) { tabs.forEach(fn) },
      eachNode(fn) { nodes.forEach(fn) },
      filterNodes() { return nodes },
      createCompleteNodeSet() { return nodes },
      filterLinks() { return links },
      dirty() { return false },
    },
    workspaces: { active() { return active } },
    view: { scale() { return 1 }, scroll() { return [0, 0] } },
  }
  const document = {
    querySelector(sel) { return sel === '#red-ui-workspace-chart' ? { getBoundingClientRect() { return chart } } : null },
    getElementById(id) {
      const r = rects[id]
      if (!r) return null
      return { getBoundingClientRect() { return r } }
    },
  }
  return { RED, document, byId }
}

test('flow-health: all nodes offscreen is P0 and env/debug/coordinate risks are reported', async () => {
  const tab = { id: 'tabA', label: '订单计划_新增', type: 'tab', disabled: false, env: [] }
  const fn = {
    id: 'f1', type: 'function', z: tab.id, name: '组装授权码请求', x: 4080, y: 4460, outputs: 1, wires: [[]],
    func: 'const secret = env.get("U9C_CLIENT_SECRET"); return msg;',
  }
  const login = {
    id: 'h1', type: 'http request', z: tab.id, name: '06 GET Login', x: 4320, y: 4460, method: 'GET', url: '', outputs: 1,
    wires: [['d1']], headers: [],
  }
  const debug = { id: 'd1', type: 'debug', z: tab.id, name: 'debug 136', x: 4560, y: 4460, outputs: 0, wires: [] }
  const nodes = [fn, login, debug]
  const links = [{ source: login, target: debug, sourcePort: 0, targetPort: 0 }]
  const rects = {
    f1: { left: 4000, top: 4400, right: 4200, bottom: 4430, width: 200, height: 30 },
    h1: { left: 4300, top: 4400, right: 4480, bottom: 4430, width: 180, height: 30 },
    d1: { left: 4500, top: 4400, right: 4660, bottom: 4430, width: 160, height: 30 },
  }
  const { RED, document } = makeContext({ tabs: [tab], nodes, links, rects })
  const r = await run(RED, document)
  const codes = r.findings.map(x => x.code)
  assert.ok(codes.includes('active_flow_offscreen'), codes.join(','))
  assert.ok(codes.includes('env_ref_not_in_flow'), codes.join(','))
  assert.ok(codes.includes('sensitive_debug'), codes.join(','))
  assert.ok(codes.includes('offset_coordinates'), codes.join(','))
  assert.equal(r.summary.findings.P0, 1)
  assert.equal(r.viewport.nodeCount, 3)
  assert.equal(r.viewport.renderedCount, 3)
  assert.equal(r.viewport.visibleCount, 0)
  assert.equal(r.viewport.allOffscreen, true)
  assert.deepEqual(r.unresolvedEnvRefs, ['U9C_CLIENT_SECRET'])
  assert.equal(r.sensitiveDebug.length, 1)
  assert.equal(r.sensitiveDebug[0].node, 'debug 136')
  assert.equal(r.sensitiveDebug[0].from, '06 GET Login')
})

test('flow-health: visible nodes with declared flow env report no new findings', async () => {
  const tab = { id: 'tabB', label: '正常流程', type: 'tab', disabled: false, env: [{ name: 'MY_KEY', value: 'x' }] }
  const fn = {
    id: 'f2', type: 'function', z: tab.id, name: '正常函数', x: 140, y: 110, outputs: 1, wires: [[]],
    func: 'const x = env.get("MY_KEY"); return msg;',
  }
  const rects = { f2: { left: 100, top: 90, right: 300, bottom: 130, width: 200, height: 40 } }
  const { RED, document } = makeContext({ tabs: [tab], nodes: [fn], rects })
  const r = await run(RED, document)
  const codes = r.findings.map(x => x.code)
  assert.ok(!codes.includes('active_flow_offscreen'))
  assert.ok(!codes.includes('env_ref_not_in_flow'))
  assert.ok(!codes.includes('offset_coordinates'))
  assert.ok(!codes.includes('sensitive_debug'))
  assert.equal(r.viewport.visibleCount, 1)
  assert.equal(r.viewport.allOffscreen, false)
  assert.deepEqual(r.unresolvedEnvRefs, [])
  assert.deepEqual(r.flowEnvNames, ['MY_KEY'])
})

test('flow-health: unrelated non-sensitive debug and visual wire regression still behave', async () => {
  const tab = { id: 'tabC', label: '普通流程', type: 'tab', disabled: false, env: [] }
  const a = { id: 'a', type: 'function', z: tab.id, name: '普通函数', x: 100, y: 100, outputs: 1, wires: [[]], func: 'return msg;' }
  const d = { id: 'd', type: 'debug', z: tab.id, name: 'debug 普通', x: 300, y: 100, outputs: 0, wires: [] }
  const links = [{ source: a, target: d, sourcePort: 0, targetPort: 0 }]
  const rects = {
    a: { left: 40, top: 80, right: 240, bottom: 120, width: 200, height: 40 },
    d: { left: 300, top: 80, right: 460, bottom: 120, width: 160, height: 40 },
  }
  const { RED, document } = makeContext({ tabs: [tab], nodes: [a, d], links, rects })
  const r = await run(RED, document)
  assert.ok(r.findings.some(x => x.code === 'visual_link_not_exported' && x.level === 'P0'))
  assert.ok(!r.findings.some(x => x.code === 'sensitive_debug'))
})

test('flow-health: stale page rev is P0 and node.wires drift is a warning', async () => {
  const tab = { id: 'tabD', label: '订单计划_新增', type: 'tab', disabled: false, env: [] }
  const live = { id: 'n1', type: 'function', z: tab.id, name: '节点1', x: 100, y: 100, outputs: 1, wires: [['old']], func: 'return msg;' }
  const exported = { ...live, wires: [['new']] }
  // reload 后内部节点的 wires 常态是 undefined；不应该报 stale。
  const liveNoWires = { id: 'n2', type: 'function', z: tab.id, name: '节点2', x: 200, y: 100, outputs: 1, func: 'return msg;' }
  const exportedNoWires = { ...liveNoWires, wires: [[]] }
  const nodes = [live, liveNoWires]
  const RED = {
    nodes: {
      eachWorkspace(fn) { fn(tab) },
      eachNode(fn) { nodes.forEach(fn) },
      filterNodes() { return nodes },
      createCompleteNodeSet() { return [exported, exportedNoWires] },
      filterLinks() { return [] },
      dirty() { return true },
      version() { return 'client-rev' },
    },
    workspaces: { active() { return tab.id } },
    view: { scale() { return 1 }, scroll() { return [0, 0] } },
  }
  const document = {
    querySelector() { return null },
    getElementById() { return null },
  }
  const origFetch = globalThis.fetch
  const origWindow = globalThis.window
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^\/flow\/flows\?_=/)
    return { ok: true, status: 200, json: async () => ({ rev: 'server-rev' }) }
  }
  globalThis.window = {}
  try {
    const r = await run(RED, document)
    assert.ok(r.findings.some(x => x.code === 'stale_revision' && x.level === 'P0'))
    assert.equal(r.versionCheck.ok, false)
    assert.equal(r.versionCheck.server, 'server-rev')
    assert.equal(r.exportCheck.nodeWiresStaleCount, 1)
    assert.deepEqual(r.exportCheck.nodeWiresStale.map(x => x.id), ['n1'])
    assert.ok(r.findings.some(x => x.code === 'node_wires_stale' && x.level === 'WARN'))
    assert.ok(r.exportCheck.exportPayloadChars > 0)
    assert.ok(r.exportCheck.exportPayloadBytes > 0)
  } finally {
    globalThis.fetch = origFetch
    if (origWindow === undefined) delete globalThis.window
    else globalThis.window = origWindow
  }
})
