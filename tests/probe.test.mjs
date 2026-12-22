/**
 * probe.js 自测（1.11.1）：假 window / fetch / XHR，验三件事——
 *   1. fetch 和 XHR 的请求头都记下来了；
 *   2. authorization / cookie 这类凭据**一个字都不落**（名字和值都不留）；
 *   3. Bearer / JWT 形状的值，就算挂了个无害的头名，也打成 ***。
 *
 * 为什么值得单独测：探针是常驻页面世界的黑匣子，写坏了会一直毒化后面所有请求记录，
 * 而它又不在任何一条正常路径上，跑测试最难覆盖。
 */
const okdb = []
let fails = 0
const ok = (cond, name, extra) => {
  if (cond) console.log('  ok   ' + name)
  else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' → ' + extra : '')) }
}

/* ---------------- 假环境（必须在 import probe.js 之前装好） ---------------- */
class FakeXHR {
  constructor() { this.headers = {}; this.listeners = {}; this.status = 200 }
  open(method, url) { this.method = method; this.url = url }
  setRequestHeader(k, v) { this.headers[k] = v }
  send(body) { this.sentBody = body; this.done = true }
  addEventListener(name, fn) { this.listeners[name] = fn }
  getResponseHeader(k) {
    return { 'content-type': 'application/json', 'content-length': '77' }[String(k).toLowerCase()] || null
  }
}
globalThis.XMLHttpRequest = FakeXHR
globalThis.location = { href: 'https://example.com/page' }
globalThis.URL = URL
const fakeWindow = {
  addEventListener() {},
  // 1.21.0：按 URL 区分成功/失败，才能测「4xx 自动记响应体」
  fetch: async (url) => {
    if (String(url).includes('/api/bad')) {
      return {
        status: 400,
        headers: { get: (k) => (k === 'content-type' ? 'text/html' : null) },
        clone() { return { text: async () => '<html>Invalid JSON data: {&quot;origin_code&quot;</html>' } },
      }
    }
    return {
      status: 200,
      headers: { get: (k) => (k === 'content-type' ? 'application/json' : k === 'content-length' ? '120' : null) },
      // 1.19.0：探针可选记响应体，靠 clone().text() 读，不消费页面自己的 body
      clone() { return { text: async () => '{"code":1,"msg":"缺少必要的参数，请检查：origin_code","token":"eyJhbGciOiJIUzI1NiJ9.x.y"}' } },
    }
  },
}
globalThis.window = fakeWindow

await import('../extension/probe.js')

/* ------------------------------ 1. fetch 请求头 ------------------------------ */
console.log('1) fetch：头记下来了，凭据不落地')
{
  await fakeWindow.fetch('https://example.com/api/query', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json;charset=UTF-8',
      moduleCode: 'LIM_InspReportQuery',
      'X-Function-Code': 'LIM_InspReportQuery',
      Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
      Cookie: 'session=abc',
    },
    body: '{"pageIndex":1}',
  })
  const rows = fakeWindow.__dshProbe.net
  const row = rows[rows.length - 1]
  ok(rows.length === 1, '记到一条', rows.length)
  ok(row.method === 'POST' && /query$/.test(row.url), '方法/URL 对', row.method + ' ' + row.url)
  ok(row.headers && row.headers.moduleCode === 'LIM_InspReportQuery', 'moduleCode 记到了', JSON.stringify(row.headers))
  ok(row.headers['X-Function-Code'] === 'LIM_InspReportQuery', 'X-Function-Code 记到了')
  ok(!('Authorization' in row.headers) && !('Cookie' in row.headers), '凭据头整条丢掉', JSON.stringify(row.headers))
  ok(!JSON.stringify(row).includes('eyJhbGci'), 'JWT 没留在任何字段里')
  ok(row.body === '{"pageIndex":1}', '请求体照旧记着')
  ok(/^p\d+$/.test(row.id || ''), '网络行有稳定 id（pN），networkDetail 能精确指到', row.id)
  ok(!row.resp, '默认不记响应体', JSON.stringify(row.resp))
}

/* ------------------------------ 2. XHR 请求头 ------------------------------ */
console.log('2) XHR：setRequestHeader 攒下来的头也记')
{
  const xhr = new FakeXHR()
  xhr.open('POST', '/api/v1/lim/v_lim_inspreportdtl/querypower')
  xhr.setRequestHeader('Content-Type', 'application/json')
  xhr.setRequestHeader('X-Operator', '%E9%A9%AC%E7%90%B3')
  xhr.setRequestHeader('authorization', 'Bearer abc.def.ghi')
  xhr.send('{"pageIndex":1,"pageSize":20}')
  xhr.listeners.loadend()
  const rows = fakeWindow.__dshProbe.net
  const row = rows[rows.length - 1]
  ok(row.type === 'xhr' && row.status === 200, 'XHR 行记下来了', JSON.stringify(row).slice(0, 120))
  ok(row.headers['X-Operator'] === '%E9%A9%AC%E7%90%B3', 'X-Operator 记到了')
  ok(!row.headers.authorization && !row.headers.Authorization, '小写 authorization 也丢掉')
  ok(row.body === '{"pageIndex":1,"pageSize":20}', 'XHR 请求体记着')
}

/* ------------------------------ 3. 隐蔽凭据 ------------------------------ */
console.log('3) 值像凭据的，不管头名一律 ***')
{
  const xhr = new FakeXHR()
  xhr.open('GET', '/api/other')
  xhr.setRequestHeader('X-Trace-Token', 'Bearer 8f3a9c')
  xhr.send()
  xhr.listeners.loadend()
  const rows = fakeWindow.__dshProbe.net
  const row = rows[rows.length - 1]
  ok(row.headers['X-Trace-Token'] === '***（凭据，已脱敏）', 'Bearer 值被打码', row.headers['X-Trace-Token'])
}

/* ------------------------------ 4. 开关 ------------------------------ */
console.log('4) window.__dshProbeHeaderLimit = 0 时不记头')
{
  fakeWindow.__dshProbeHeaderLimit = 0
  const xhr = new FakeXHR()
  xhr.open('GET', '/api/no-headers')
  xhr.setRequestHeader('X-Foo', 'bar')
  xhr.send()
  xhr.listeners.loadend()
  const rows = fakeWindow.__dshProbe.net
  const row = rows[rows.length - 1]
  ok(!row.headers, '关掉后没有 headers 字段', JSON.stringify(row.headers))
}

/* ------------------------------ 5. 响应体预览（默认关） ------------------------------ */
console.log('5) 响应体：默认不记，__dshProbeRespLimit 打开才记前 N 字')
{
  fakeWindow.__dshProbeRespLimit = 40
  await fakeWindow.fetch('/api/with-resp', { method: 'POST', body: '{}' })
  await new Promise((r) => setTimeout(r, 10))
  const rows = fakeWindow.__dshProbe.net
  const row = rows[rows.length - 1]
  ok(typeof row.resp === 'string' && /缺少必要的参数/.test(row.resp), '打开后记了响应体前 40 字', row.resp)
  ok(row.resp.length <= 60, '按 limit 截断（算上省略号）', String(row.resp && row.resp.length))
  ok(row.respLen > 40 && row.respTruncated === true, '原始长度与截断标记都在', row.respLen + ' ' + row.respTruncated)
  fakeWindow.__dshProbeRespLimit = 0
}

/* ------------------------------ 6. 错误响应自动记正文（1.21.0） ------------------------------ */
console.log('6) 4xx/5xx：没开 __dshProbeRespLimit 也自动记前 2000 字')
{
  // 2026-11-30 排查退库接口：最关键的证据是 nginx 的 400 正文，
  // 但探针默认不记，而"设了开关再复现一次"在生产环境不敢做。
  await fakeWindow.fetch('/api/bad', { method: 'POST', body: '{"a":1}' })
  await new Promise((r) => setTimeout(r, 10))
  const rows = fakeWindow.__dshProbe.net
  const row = rows[rows.length - 1]
  ok(row.status === 400, '状态记下来了', row.status)
  ok(typeof row.resp === 'string' && /Invalid JSON data/.test(row.resp), '错误响应正文自动记了', row.resp)
  ok(row.respAuto === true, '标了 respAuto，回执能说清是自动记的')
}

console.log('7) 文档标识：每份页面文档一个 probeDoc，重载后换新')
{
  const p1 = fakeWindow.__dshProbe
  ok(typeof p1.probeDoc === 'string' && p1.probeDoc.length > 0, '探针对象带 probeDoc', p1.probeDoc)
  ok(p1.net.every((r) => r.probeDoc === p1.probeDoc), '每条网络行都带同一份文档标识')
  ok(p1.probeDoc === p1.startedAt.toString(36), 'probeDoc 由 startedAt 派生')
  const oldDoc = p1.probeDoc
  delete fakeWindow.__dshProbe
  await new Promise((r) => setTimeout(r, 5))
  await import('../extension/probe.js?document=2')
  const p2 = fakeWindow.__dshProbe
  ok(p2 && p2.probeDoc !== oldDoc, '重新加载后 probeDoc 变了（旧 id 不会撞上新请求）', oldDoc + ' / ' + (p2 && p2.probeDoc))
  ok(p2 && p2.startedAt !== p1.startedAt, 'startedAt 也跟着更新')
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过')
process.exit(fails ? 1 : 0)
