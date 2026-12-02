/**
 * 插件侧（actions/extra）渲染自测：假桥，只看「模型会看到什么」。
 * 覆盖导航到达的三种说法、press/dialog/logs/network/导出/模拟/metrics 的回执。
 */
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-chrome-test-'))

const { performAction } = await import('../lib/actions.js')

let fails = 0
const ok = (cond, name, extra) => {
  if (cond) console.log('  ok   ' + name)
  else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' → ' + extra : '')) }
}

const tab = { id: 7, title: '测试页', url: 'https://example.com/a' }
const bridgeOf = (table) => ({
  async call(action, params) {
    const fn = table[action]
    if (!fn) { const e = new Error('unexpected action ' + action); e.errorCode = 'TEST'; throw e }
    return fn(params || {})
  },
})
const act = (bridge, action, params = {}) => performAction(bridge, action, params, { root })

/* ------------------------------ 1. navigate 三种说法 ------------------------------ */
console.log('1) navigate · 到达 / 没等到 / 兜底')
{
  const landed = await act(bridgeOf({
    navigate: () => ({
      ok: true, landed: true, waitUntil: 'load', waitedMs: 812, commit: true, dcl: true, load: true,
      url: 'https://example.com/b', loadPending: false, tab,
    }),
  }), 'navigate', { url: 'https://example.com/b' })
  ok(/已到达/.test(landed.message), '到达写「已到达」', landed.message.split('\n')[0])
  ok(/事件判定/.test(landed.message) && /812ms/.test(landed.message), '标明事件判定与耗时')

  const pending = await act(bridgeOf({
    navigate: () => ({
      ok: true, landed: false, waitUntil: 'load', waitedMs: 15000, commit: true, dcl: true, load: false,
      loadPending: true, pendingUrl: 'https://example.com/slow', tab,
    }),
  }), 'navigate', { url: 'https://example.com/slow' })
  ok(/没等到 load/.test(pending.message), '没等到就说没等到', pending.message.split('\n')[0])
  ok(/可能还在加载/.test(pending.message), '提醒别当成功')
  ok(/action=wait/.test(pending.message), '给了下一步')

  const fallback = await act(bridgeOf({
    navigate: () => ({
      ok: true, landed: true, waitUntil: 'load', via: 'poll', waitedMs: 900, loadPending: false,
      cdpFallback: 'Cannot attach to this target', tab,
    }),
  }), 'navigate', { url: 'https://example.com/c' })
  ok(/轮询兜底/.test(fallback.message), '说明这次是兜底')
  ok(/CDP 没挂上/.test(fallback.message), '把失败原因带出来')

  const same = await act(bridgeOf({
    navigate: () => ({ ok: true, landed: true, sameDocument: true, waitUntil: 'load', waitedMs: 40, tab }),
  }), 'navigate', { url: 'https://example.com/a#x' })
  ok(/同文档跳转/.test(same.message), '同文档单独说明')

  const err = await act(bridgeOf({
    navigate: () => ({ ok: true, landed: true, siteUnreachable: { reason: 'unreachable' }, waitUntil: 'load', waitedMs: 300, tab }),
  }), 'navigate', { url: 'https://no.invalid/' })
  ok(/站点打不开/.test(err.message), '错误页单独说明')
}

console.log('2) open · 到达判定挂在 arrival 里')
{
  const r = await act(bridgeOf({
    open: () => ({ ok: true, tab, arrival: { landed: true, waitUntil: 'load', waitedMs: 500 } }),
  }), 'open', { url: 'https://example.com/d' })
  ok(/新标签已打开/.test(r.message), '开标签')
  ok(/到达判定：load · 500ms/.test(r.message), '带到达判定')
}

/* ------------------------------ 3. press ------------------------------ */
console.log('3) press · 回执说清插没插字符')
{
  const r = await act(bridgeOf({
    press: () => ({ ok: true, tab, pressed: { key: 'Enter', inserted: true, modifiers: [] }, focused: { tag: 'input', name: 'q', active: true } }),
  }), 'press', { key: 'Enter', selector: '#q' })
  ok(/按了 Enter/.test(r.message), '报告按了什么')
  ok(/已经插进去了|按键本身就把字符插进去了/.test(r.message), '说清带字符')
  ok(/已聚焦：input name=q/.test(r.message), '说清聚焦到谁')

  const combo = await act(bridgeOf({
    press: () => ({ ok: true, tab, pressed: { key: 'ctrl+a', inserted: false, modifiers: ['ctrl'] } }),
  }), 'press', { key: 'Ctrl+A' })
  ok(/纯按键/.test(combo.message), '组合键说「不插字符」')
}

/* ------------------------------ 4. dialog ------------------------------ */
console.log('4) dialog')
{
  const r = await act(bridgeOf({
    dialog: () => ({
      ok: true, tab, policy: { mode: 'accept' },
      rows: [{ ts: Date.now(), type: 'confirm', message: '确定删除？', answered: 'accept' }],
    }),
  }), 'dialog', {})
  ok(/策略 accept/.test(r.message) && /弹窗自动按 OK/.test(r.message), '策略翻成人话')
  ok(/confirm「确定删除？」→ accept/.test(r.message), '弹窗记录逐条列')

  // mode 直接传就该生效（工具层的 action 被 'dialog' 占了，子操作走 op）
  let seen = null
  const setMode = await act(bridgeOf({
    dialog: (p) => { seen = p; return { ok: true, tab, policy: { mode: p.mode }, rows: [] } },
  }), 'dialog', { mode: 'dismiss' })
  ok(seen && seen.mode === 'dismiss', 'mode 原样传到扩展', JSON.stringify(seen))
  ok(seen && seen.op === 'get', '没写 op 时按 get 走（不会误改）', JSON.stringify(seen && seen.op))
  ok(/策略 dismiss（弹窗自动按取消）/.test(setMode.message), '策略改成功后的回执')
}

/* ------------------------------ 5. logs / network ------------------------------ */
console.log('5) logs / networkLog')
{
  const r = await act(bridgeOf({
    logs: () => ({ ok: true, tab, total: 5, returned: 2, level: '', rows: [
      { ts: Date.now(), level: 'error', text: '接口 500 /api/x' },
      { ts: Date.now(), level: 'log', text: 'ok' },
    ] }),
  }), 'logs', { limit: 10 })
  ok(/缓冲 5 条/.test(r.message), '说清缓冲总量')
  ok(/只抓 CDP 挂上之后的日志/.test(r.message), '诚实说明抓取范围')
  ok(/error 接口 500/.test(r.message), '逐条列内容')

  const net = await act(bridgeOf({
    networkLog: () => ({ ok: true, tab, total: 2, returned: 1, filter: 'api', rows: [
      { ts: Date.now(), method: 'POST', status: 500, type: 'XHR', url: 'https://example.com/api/x' },
    ] }),
  }), 'networkLog', { filter: 'api' })
  ok(/POST 500 XHR/.test(net.message), '方法/状态/类型都在')
  ok(/filter=api/.test(net.message), '说明过滤条件')
}

/* ------------------------------ 6. 导出落盘 ------------------------------ */
console.log('6) pdf / mhtml · 落盘不塞进上下文')
{
  const pdfData = Buffer.from('%PDF-1.4 hello').toString('base64')
  const pdf = await act(bridgeOf({ pdf: () => ({ ok: true, tab, data: pdfData, format: 'pdf' }) }), 'pdf', { saveTo: 'unit.pdf' })
  ok(pdf.ok === true, 'pdf 成功')
  ok(/unit\.pdf/.test(pdf.message), '回执带路径')
  const files = await readdir(path.join(root, 'out'))
  ok(files.includes('unit.pdf'), '文件真的写出来了', files.join(','))
  const bytes = await readFile(path.join(root, 'out', 'unit.pdf'))
  ok(bytes.length === 14, '字节数对', String(bytes.length))

  const mhtml = await act(bridgeOf({ mhtml: () => ({ ok: true, tab, data: 'From: <Saved by Blink>\\r\\nbody' }) }), 'mhtml', { saveTo: 'unit.mhtml' })
  ok(/unit\.mhtml/.test(mhtml.message), 'mhtml 落盘')
  ok(/快照/.test(mhtml.message), '说明它是快照')
  const mhtmlText = await readFile(path.join(root, 'out', 'unit.mhtml'), 'utf8')
  ok(mhtmlText.startsWith('From: <Saved by Blink>'), 'MHTML 按文本写（不是 base64 解码的乱码）', JSON.stringify(mhtmlText.slice(0, 20)))
}

console.log('6b) screenshot · 文件名跟着实际格式走')
{
  const jpg = await act(bridgeOf({
    screenshot: () => ({ ok: true, tab, dataUrl: 'data:image/jpeg;base64,/9j/4AAQ', width: 100, height: 20, via: 'cdp' }),
  }), 'screenshot', { format: 'jpeg' })
  ok(jpg.ok === true, '截图成功')
  ok(/\.jpg$/.test(jpg.detail.file), 'jpeg 写成 .jpg（不是 .png）', jpg.detail.file)
  ok(jpg.message.includes('shots'), '落在 shots 目录')
}
/* ------------------------------ 7. upload 参数校验 ------------------------------ */
console.log('7) upload · 本机文件先验，别把路径直接丢给页面')
{
  const missing = await act(bridgeOf({ upload: () => { throw new Error('不该调到这里') } }), 'upload', { selector: 'input[type=file]', files: [path.join(root, 'nope.bin')] })
  ok(missing.ok === false, '不存在的文件直接失败')
  ok(/文件不可用/.test(missing.message), '说清是哪个文件不行', missing.message)

  const good = await act(bridgeOf({
    upload: (p) => ({ ok: true, tab, files: p.files, nodeId: 42 }),
  }), 'upload', { selector: 'input[type=file]', files: [process.execPath] })
  ok(good.ok === true, '存在的文件能传')
  ok(/把 1 个文件设到 input\[type=file\]/.test(good.message), '回执说清设了几个')
  ok(/没弹系统选择器/.test(good.message), '说明走的 CDP')
}

/* ------------------------------ 8. metrics / emulate ------------------------------ */
console.log('8) metrics / emulate')
{
  const m = await act(bridgeOf({
    metrics: () => ({ ok: true, tab, nodes: 1200, documents: 1, frames: 2, listeners: 340, layouts: 12, layoutMs: 43, recalcStyles: 30, scriptMs: 1234, taskMs: 2500, heapMB: 12 }),
  }), 'metrics', {})
  ok(/DOM 节点 1200/.test(m.message), '节点数')
  ok(/JS 堆 12MB/.test(m.message), '堆大小')

  const e = await act(bridgeOf({
    emulate: () => ({
      ok: true, tab,
      applied: {
        device: { name: 'mobile', width: 390, height: 844, deviceScaleFactor: 3 },
        actual: { innerWidth: 2560, innerHeight: 1440, dpr: 1.5 },
        pageZoom: 0.75, retry: 1,
        network: { name: 'slow3g', latency: 400 }, cpuThrottlingRate: 4,
      },
    }),
  }), 'emulate', { device: 'mobile', network: 'slow3g', cpuThrottlingRate: 4 })
  ok(/视口：mobile 请求 390×844 @3x/.test(e.message), '视口请求值')
  ok(/实际：2560×1440 CSS · DPR 1\.5 · 页面缩放 75%/.test(e.message), '回读实际视口')
  ok(/⚠ 请求尺寸与实际不一致/.test(e.message), '尺寸不一致要警告')
  ok(/网络：slow3g（延迟 400ms）/.test(e.message), '网络生效值')
  ok(/CPU：4x/.test(e.message), 'CPU 生效值')

  const z = await act(bridgeOf({
    zoom: () => ({ ok: true, tab, zoom: 0.75, requested: 0.75 }),
  }), 'zoom', { value: 0.75 })
  ok(/页面缩放：75%/.test(z.message), 'zoom 回执给实际缩放')
}

/* ------------------------------ 9. cdp 透传 / 未知动作 ------------------------------ */
console.log('9) cdp 透传 / 未知动作')
{
  const r = await act(bridgeOf({
    cdp: () => ({ ok: true, tab, method: 'Page.getNavigationHistory', result: { currentIndex: 0, entries: [{ url: 'https://example.com/a' }] } }),
  }), 'cdp', { method: 'Page.getNavigationHistory' })
  ok(/Page\.getNavigationHistory/.test(r.message), '回执带方法名')
  ok(/"currentIndex": 0/.test(r.message), '结果 JSON 进来了')

  const unknown = await act(bridgeOf({}), 'nonsense', {})
  ok(unknown.ok === false && /不认识的 action/.test(unknown.message), '未知动作明确报错')
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过')
/* ------------------------------ 10. hover / storage / highlight / networkDetail ------------------------------ */
console.log('10) hover / storage / highlight / networkDetail')
{
  const h = await act(bridgeOf({ hover: () => ({ ok: true, tab, x: 120, y: 80 }) }), 'hover', { ref: 'e3' })
  ok(/鼠标移到 \(120,80\)/.test(h.message), 'hover 回执带坐标', h.message.split('\n')[0])
  ok(/不点击/.test(h.message), '说明没有点击')

  const st = await act(bridgeOf({ storage: () => ({ ok: true, kind: 'local', op: 'list', count: 2, rows: [
    { key: 'token', value: 'abc123', valueLength: 6 },
    { key: 'user', value: 'nono', valueLength: 4 },
  ] }) }), 'storage', {})
  ok(/localStorage\.list/.test(st.message), 'storage 回执说清哪份存储')
  ok(/token = \*\*\*（6 字/.test(st.message), '默认打码并给长度', st.message.split(String.fromCharCode(10))[1])
  ok(!/abc123/.test(st.message), '值没漏进上下文')
  ok(!/abc123/.test(JSON.stringify(st.detail)), 'detail 里也没漏')

  const stv = await act(bridgeOf({ storage: () => ({ ok: true, kind: 'local', op: 'get', key: 'token', found: true, value: 'abc123', valueLength: 6 }) }), 'storage', { op: 'get', key: 'token', showValues: true })
  ok(/token = abc123/.test(stv.message), 'showValues 才回真值')

  const hi = await act(bridgeOf({ highlight: () => ({ ok: true, tab, tag: 'button', text: '保存' }) }), 'highlight', { ref: 'e3' })
  ok(/已高亮 <button>「保存」/.test(hi.message), 'highlight 回执')

  const nd = await act(bridgeOf({ networkDetail: () => ({ ok: true, tab, requestId: 'r1', method: 'POST', url: 'https://example.com/api/save', status: 200, statusText: 'OK', requestHeaders: { 'Content-Type': 'application/json' }, postData: '{"id":7}', responseHeaders: { 'Content-Type': 'application/json' }, body: '{"ok":true}', bodyLength: 11 }) }), 'networkDetail', { filter: 'api' })
  ok(/POST 200 OK/.test(nd.message), 'networkDetail 带状态')
  ok(/请求体/.test(nd.message) && /响应体/.test(nd.message), '请求体/响应体都列了')
}

/* ------------------------------ 11. replay（1.11.1） ------------------------------ */
console.log('11) replay · 原样重放 / dryRun / 鉴权脱敏')
{
  const rep = await act(bridgeOf({
    replay: () => ({
      ok: true, sent: true, source: 'cdp', method: 'POST', url: 'https://example.com/api/v1/lim/x/querypower',
      status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' },
      body: '{"code":0,"data":{"total":0}}', jsonHead: '{"code":0,"data":{"total":0}}',
      bodyLength: 33, bodyTruncated: false, ms: 12,
    }),
  }), 'replay', { filter: 'querypower' })
  ok(/POST → 200 OK/.test(rep.message), '重放回执带状态', rep.message.split('\n')[0])
  ok(/total":0/.test(rep.message), '响应体进回执')
  ok(/真实请求/.test(rep.message), '明确提示这是真发')

  const dry = await act(bridgeOf({
    replay: () => ({
      ok: true, dryRun: true, source: 'probe', method: 'POST', url: 'https://example.com/api/v1/lim/x/querypower',
      headers: { authorization: '***', moduleCode: 'LIM_InspReportQuery' }, body: '{"pageIndex":1}', bodyLength: 14,
    }),
  }), 'replay', { filter: 'querypower', dryRun: true })
  ok(/没有真的发/.test(dry.message), 'dryRun 说清没发')
  ok(/moduleCode/.test(dry.message), 'dryRun 列出将带的头')
  ok(!/Bearer /.test(dry.message), '鉴权头不外泄')

  const failed = await act(bridgeOf({
    replay: () => ({ ok: true, sent: false, source: 'cdp', method: 'GET', url: 'https://example.com/x', error: 'Failed to fetch' }),
  }), 'replay', { filter: 'x' })
  ok(/没发出去/.test(failed.message) && /Failed to fetch/.test(failed.message), '发不出去时给原因')
}
/* ------------------------------ 12. replay 的 authFrom（1.20.0 补实现） ------------------------------ */
console.log('12) replay · authFrom 真合并进请求头')
{
  const seen = []
  const r = await act(bridgeOf({
    eval: () => ({ ok: true, value: '{"t":"T-123","ty":"Bearer"}', world: 'MAIN' }),
    replay: (p) => {
      seen.push(p)
      return {
        ok: true, sent: true, source: 'probe', method: 'POST', url: 'http://h/api/v1/wf/query_template',
        status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' },
        body: '{"code":0}', jsonHead: '{"code":0}', bodyLength: 10, bodyTruncated: false,
        tab: { id: 1, title: 't', url: 'http://h/' },
      }
    },
  }), 'replay', { filter: 'query_template', match: 'path', authFrom: { key: 'm5_token', typeKey: 'm5_tokenType' } })

  ok(seen.length === 1, 'replay 发了一次')
  ok(seen[0].headers && seen[0].headers.authorization === 'Bearer T-123', 'authorization 合并进 headers', JSON.stringify(seen[0].headers))
  ok(/已按 authFrom/.test(r.message), '回执说明令牌来源')
  ok(!/T-123/.test(r.message), '回执不回显令牌')

  const missing = await act(bridgeOf({
    eval: () => ({ ok: true, value: '{}', world: 'MAIN' }),
    replay: () => { throw new Error('不该发出去') },
  }), 'replay', { filter: 'x', authFrom: 'm5_token' })
  ok(missing.ok === false && /取不到令牌/.test(missing.message), '令牌为空时直接报错，不发请求', missing.message)
}

/* ------------------------------ 13. 截断说明分两种（1.20.2） ------------------------------ */
console.log('13) replay · 截断说明不再一律说「超过 2MB」')
{
  const big = await act(bridgeOf({
    replay: () => ({
      ok: true, sent: true, source: 'probe', method: 'POST', url: 'http://h/api/v1/wf/query_template',
      status: 200, statusText: 'OK', headers: {},
      body: 'x'.repeat(4000), bodyLength: 15491, bodyTruncated: true, source: 'probe',
      tab: { id: 1, title: 't', url: 'http://h/' },
    }),
  }), 'replay', { filter: 'query_template' })
  ok(!/超过 2MB/.test(big.message), '15KB 的响应不说 2MB', big.message.split('\n').find((l) => l.includes('响应体')))
  ok(/回执只给前 2000 字/.test(big.message), '说明是回执预览截断', big.message)

  const huge = await act(bridgeOf({
    replay: () => ({
      ok: true, sent: true, source: 'cdp', method: 'POST', url: 'http://h/api/v1/big',
      status: 200, statusText: 'OK', headers: {},
      body: 'x', bodyLength: 3 * 1024 * 1024, bodyTruncated: true,
      tab: { id: 1, title: 't', url: 'http://h/' },
    }),
  }), 'replay', { filter: 'big' })
  ok(/超过 2MB/.test(huge.message), '真超过 2MB 才说 2MB', huge.message)
}

/* ------------------------------ 14. 探针 id 跨帧（1.25.0） ------------------------------ */
console.log('14) 探针 id：顶层标 f0，同号在别帧要提示')
{
  const top = await act(bridgeOf({
    networkDetail: () => ({
      ok: true, tab, source: 'probe', requestId: 'p4', rid: 'f0:p4', frameId: 0, frameUrl: '',
      method: 'POST', url: 'http://h/api/v1/sm/menutree/menu_role_tree', status: 200,
      requestHeaders: {}, responseHeaders: {}, postData: '{}', body: '', bodyLength: 0,
    }),
  }), 'networkDetail', { requestId: 'f0:p4' })
  ok(/帧：f0（顶层）/.test(top.message), '顶层帧显式写 f0（不是空白）', top.message.split('\n').find((l) => l.includes('帧：')))
  ok(/探针 id f0:p4/.test(top.message), '回执写明这条的探针 id')

  const mixed = await act(bridgeOf({
    networkDetail: () => ({
      ok: true, tab, source: 'probe', requestId: 'p4', rid: 'f4:p4', frameId: 4, frameUrl: 'http://h/portal/html/home.html',
      method: 'GET', url: 'http://h/api/v1/bi/weather', status: 200,
      requestHeaders: {}, responseHeaders: {}, postData: '', body: '', bodyLength: 0,
      sameIdElsewhere: ['f0:p4 POST 200 http://h/api/v1/sm/menutree/menu_role_tree'],
    }),
  }), 'networkDetail', { requestId: 'f4:p4' })
  ok(/同一个探针号在别的帧也有/.test(mixed.message), '同号跨帧给警告')
  ok(/f0:p4 POST 200/.test(mixed.message), '把别帧那条摆出来', mixed.message)
  ok(/f<帧号>:p<n>/.test(mixed.message), '告诉怎么改查')
}

/* ------------------------------ 15. vue findKey（1.25.0） ------------------------------ */
console.log('15) vue findKey：按键名定位组件')
{
  const v = await act(bridgeOf({
    eval: () => ({
      ok: true, tab, type: 'object',
      value: {
        found: true, version: 3, name: 'App', uid: 3, tag: 'div', path: ['HLocaleComp', 'App'],
        dataKeys: ['searchForm', 'defaultFilter'], methods: ['doSearch'], props: [],
        findKey: 'searchForm', findKeyOwner: 'App', findKeyValue: '{"status":"","code":"2127742518669271042"}',
      },
    }),
  }), 'vue', { findKey: 'searchForm' })
  ok(/findKey=searchForm → 在组件「App」上/.test(v.message), 'findKey 命中并点名组件', v.message)
  ok(/2127742518669271042/.test(v.message), '把该键的值给出来')

  const miss = await act(bridgeOf({
    eval: () => ({ ok: true, tab, type: 'object', value: { found: true, version: 3, name: 'App', dataKeys: [], methods: [], props: [], findKey: 'nope', findKeyMissed: true } }),
  }), 'vue', { findKey: 'nope' })
  ok(/没找到任何组件的 setupState\/\$data 里带键「nope」/.test(miss.message), '没命中时说清怎么换打法', miss.message)

  // 1.25.1：vue 必须把 frame 传下去。门户的业务页都在 iframe 里，不传就只在壳页上找组件
  // （2026-12-02 实测：回执给的是 shell 的 ElConfigProvider > App，业务页的 searchForm 永远找不到）。
  let seen = null
  const capturing = {
    async call(action, p) {
      if (action !== 'eval') throw new Error('unexpected action ' + action)
      seen = p
      return { ok: true, tab, type: 'object', value: { found: true, version: 3, name: 'App', dataKeys: [], methods: [], props: [], findKey: 'searchForm', findKeyOwner: 'App', findKeyValue: '{}' } }
    },
  }
  await act(capturing, 'vue', { frame: 10, findKey: 'searchForm' })
  ok(seen && seen.frame === 10, 'vue 把 frame 传给了 eval（门户 iframe 里才找得到业务组件）', JSON.stringify(seen && { frame: seen.frame }))
}

/* --------------------- 16. vue 多应用 + 帧 + 遍历规模（1.26.0） --------------------- */
console.log('16) vue：多应用/帧/遍历上限都要写在回执里')
{
  // 2026-12-02：h-dialog-select 用 createApp 把弹窗挂成第二个 Vue 应用，
  // 以前 vue 只认 #app，弹窗里的表直接报「没找到 Vue 组件」。
  const multi = await act(bridgeOf({
    eval: () => ({
      ok: true, tab, type: 'object', execFrameId: 15,
      value: {
        found: true, version: 3, name: 'HSingleTable', uid: 13, tag: 'div', path: ['App', 'HSingleTable'],
        dataKeys: ['clickRow'], methods: [], props: [],
        apps: [{ index: 0, name: 'App', uid: 2, host: 'div#app' }, { index: 1, name: 'selectDialogComp', uid: 0, host: 'div' }],
        appIndex: 1, appsCount: 2, scanned: 806, truncated: true,
      },
    }),
  }), 'vue', { frame: 15, findKey: 'clickRow' })
  ok(/页面有 2 个 Vue 应用/.test(multi.message), '写出页面有几个 Vue 应用', multi.message.split('\n')[0])
  ok(/这次看的是 #1/.test(multi.message), '点名这次看的是哪个应用')
  ok(/frame=15/.test(multi.message), '回执写帧号（查错帧时能看出来）')
  ok(/遍历了 806 个组件实例/.test(multi.message) && /已到上限/.test(multi.message), '遍历规模与上限提示')

  const notFound = await act(bridgeOf({
    eval: () => ({
      ok: true, tab, type: 'object',
      value: { found: false, note: '这个节点往上没有 Vue 实例', apps: [{ index: 0, name: 'App', uid: 2, host: 'div#app' }, { index: 1, name: 'selectDialogComp', uid: 0, host: 'div' }] },
    }),
  }), 'vue', { selector: '.el-dialog .el-table' })
  ok(/页面有 2 个 Vue 应用/.test(notFound.message) && /独立挂载|createApp|一起搜/.test(notFound.message), '找不到时提示多应用打法', notFound.message)
}

process.exit(fails ? 1 : 0)
