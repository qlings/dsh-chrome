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

test('flow-health: equal rev but missing server nodes is P0 dangerous_deletions', async () => {
  const tabA = { id: '5aab6cdf1b2e6294', label: '订单计划_定时推送', type: 'tab', disabled: false, env: [] }
  const tabB = { id: 'tabB', label: '其他接口', type: 'tab', disabled: false, env: [] }
  const other = { id: 'other1', type: 'function', z: tabB.id, name: '其他节点', x: 100, y: 100, outputs: 1, wires: [[]], func: 'return msg;' }
  // 页面导出有 tab 和 1 个其他接口节点；当前活动流程在页面里是空的。
  const pageExport = [tabA, tabB, other]
  const serverMissing = [
    { id: 'm1', type: 'http in', z: tabA.id, name: '接收', method: 'post', url: 'orderPlan/planAdjust', wires: [['m2']], x: 290, y: 340 },
    { id: 'm2', type: 'function', z: tabA.id, name: 'function 24', func: 'return msg;', outputs: 1, wires: [['m4']], x: 490, y: 340 },
    { id: 'm3', type: 'debug', z: tabA.id, name: 'debug 88', active: true, wires: [], x: 380, y: 260 },
    { id: 'm4', type: 'http response', z: tabA.id, name: '', wires: [], x: 750, y: 340 },
  ]
  const serverFlows = [tabA, tabB, other, ...serverMissing]
  const live = [other]
  const RED = {
    nodes: {
      eachWorkspace(fn) { [tabA, tabB].forEach(fn) },
      eachNode(fn) { live.forEach(fn) },
      filterNodes() { return live },
      createCompleteNodeSet() { return pageExport.map(n => JSON.parse(JSON.stringify(n))) },
      filterLinks() { return [] },
      dirty() { return true },
      version() { return 'same-rev' },
    },
    workspaces: { active() { return tabA.id } },
    view: { scale() { return 1 }, scroll() { return [0, 0] } },
  }
  const document = { querySelector() { return null }, getElementById() { return null } }
  const origFetch = globalThis.fetch
  const origWindow = globalThis.window
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^\/flow\/flows\?_=/)
    return { ok: true, status: 200, json: async () => ({ rev: 'same-rev', flows: serverFlows }) }
  }
  globalThis.window = {}
  try {
    const r = await run(RED, document)
    assert.equal(r.versionCheck.ok, true)
    assert.ok(!r.findings.some(x => x.code === 'stale_revision'))
    assert.equal(r.pageVsServer.checked, true)
    assert.equal(r.pageVsServer.serverTotal, 7)
    assert.equal(r.pageVsServer.pageTotal, 3)
    assert.equal(r.pageVsServer.missingOnPageCount, 4)
    assert.equal(r.pageVsServer.extraOnPageCount, 0)
    assert.equal(r.pageVsServer.changedCount, 0)
    assert.equal(r.pageVsServer.activeWorkspace.id, tabA.id)
    assert.equal(r.pageVsServer.activeWorkspace.serverNodes, 4)
    assert.equal(r.pageVsServer.activeWorkspace.pageNodes, 0)
    assert.equal(r.pageVsServer.activeWorkspace.missingOnPage, 4)
    assert.deepEqual(r.pageVsServer.missingOnPage.map(x => x.id).sort(), ['m1', 'm2', 'm3', 'm4'])
    const f = r.findings.find(x => x.code === 'dangerous_deletions')
    assert.ok(f, r.findings.map(x => x.code).join(','))
    assert.equal(f.level, 'P0')
    assert.match(f.msg, /少 4 条记录/)
    assert.match(f.msg, /接收/)
    assert.match(f.msg, /不要保存/)
  } finally {
    globalThis.fetch = origFetch
    if (origWindow === undefined) delete globalThis.window
    else globalThis.window = origWindow
  }
})

test('flow-health: pageVsServer classifies changed/extra nodes by value and ignores key order', async () => {
  const tab = { id: 'tabE', label: '普通流程', type: 'tab', disabled: false, env: [] }
  const changed = { id: 'n1', type: 'function', z: tab.id, name: '被改节点', func: 'return msg;', outputs: 1, wires: [[]], x: 200, y: 100 }
  const serverChanged = { ...changed, x: 100 }
  // 同样的值、不同的属性插入顺序，不能误报为“字段变化”。
  const stable = { id: 'n2', type: 'function', z: tab.id, name: '稳定节点', func: 'return msg;', outputs: 1, wires: [[]], x: 300, y: 100 }
  const serverStable = { x: 300, y: 100, wires: [[]], outputs: 1, func: 'return msg;', name: '稳定节点', z: tab.id, type: 'function', id: 'n2' }
  const extra = { id: 'n3', type: 'debug', z: tab.id, name: '新增 debug', wires: [], x: 500, y: 100 }
  const pageExport = [tab, changed, stable, extra]
  const serverFlows = [tab, serverChanged, serverStable]
  const live = [changed, stable, extra]
  const RED = {
    nodes: {
      eachWorkspace(fn) { fn(tab) },
      eachNode(fn) { live.forEach(fn) },
      filterNodes() { return live },
      createCompleteNodeSet() { return pageExport.map(n => JSON.parse(JSON.stringify(n))) },
      filterLinks() { return [] },
      dirty() { return true },
      version() { return 'rev-e' },
    },
    workspaces: { active() { return tab.id } },
    view: { scale() { return 1 }, scroll() { return [0, 0] } },
  }
  const document = { querySelector() { return null }, getElementById() { return null } }
  const origFetch = globalThis.fetch
  const origWindow = globalThis.window
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ rev: 'rev-e', flows: serverFlows }) })
  globalThis.window = {}
  try {
    const r = await run(RED, document)
    assert.equal(r.pageVsServer.checked, true)
    assert.equal(r.pageVsServer.missingOnPageCount, 0)
    assert.equal(r.pageVsServer.extraOnPageCount, 1)
    assert.equal(r.pageVsServer.changedCount, 1)
    assert.deepEqual(r.pageVsServer.extraOnPage.map(x => x.id), ['n3'])
    assert.deepEqual(r.pageVsServer.changed.map(x => x.id), ['n1'])
    assert.ok(!r.findings.some(x => x.code === 'dangerous_deletions'))
  } finally {
    globalThis.fetch = origFetch
    if (origWindow === undefined) delete globalThis.window
    else globalThis.window = origWindow
  }
})

test('flow-health: Dapr header calls outside :3500 and path-invoke + app-id are flagged', async () => {
  const tab = { id: 'tabDapr', label: '领料接口', type: 'tab', disabled: false, env: [] }
  const headers = (appId) => [
    { keyType: 'other', keyValue: 'dapr-api-token', valueValue: 'x' },
    { keyType: 'other', keyValue: 'dapr-app-id', valueValue: appId || 'mom-bsm-svc' },
  ]
  const direct = {
    id: 'd1', type: 'http request', z: tab.id, name: '直连 9910', x: 100, y: 100,
    url: 'http://192.168.0.3:9910/api/v1/bsm/prepareMaterialOrder/finished', headers: headers(),
  }
  const good = {
    id: 'g1', type: 'http request', z: tab.id, name: '走 Dapr 3500', x: 200, y: 100,
    url: 'http://127.0.0.1:3500/api/v1/bsm/prepareMaterialOrder/finished', headers: headers(),
  }
  const mixed = {
    id: 'm1', type: 'http request', z: tab.id, name: '路径式还带 app-id', x: 300, y: 100,
    url: 'http://127.0.0.1:3500/v1.0/invoke/mom-bsm-svc/method/api/v1/bsm/prepareMaterialOrder/query', headers: headers(),
  }
  const wrongApp = {
    id: 'w1', type: 'http request', z: tab.id, name: 'app-id 配错', x: 400, y: 100,
    url: 'http://127.0.0.1:3500/api/v1/bsm/prepareMaterialOrder/query', headers: headers('mom-mes-svc'),
  }
  const nodes = [direct, good, mixed, wrongApp]
  const { RED, document } = makeContext({ tabs: [tab], nodes })
  const r = await run(RED, document)
  const byCode = (code) => r.findings.filter(x => x.code === code)
  assert.equal(byCode('dapr_url_non_3500').length, 1)
  assert.match(byCode('dapr_url_non_3500')[0].msg, /直连 9910/)
  assert.match(byCode('dapr_url_non_3500')[0].msg, /3500/)
  assert.equal(byCode('dapr_invoke_with_appid').length, 1)
  assert.match(byCode('dapr_invoke_with_appid')[0].msg, /路径式还带 app-id/)
  assert.equal(byCode('dapr_appid_mismatch').length, 1)
  assert.match(byCode('dapr_appid_mismatch')[0].msg, /mom-mes-svc/)
  assert.equal(r.daprHttpRequests.length, 4)
  assert.equal(r.daprHttpRequests.find(x => x.node === '走 Dapr 3500').hasDaprToken, true)
  assert.ok(!r.findings.some(x => x.code === 'dapr_url_non_3500' && x.msg.includes('走 Dapr 3500')))
})
