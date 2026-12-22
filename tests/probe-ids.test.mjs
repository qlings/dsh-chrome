/**
 * 1.36.0 的自测：探针 id 带页面文档标识，重载后旧 id 不静默命中新请求。
 * 纯函数测试，不连 Chrome；情景来自 2026-12-22 查 MOM 时 f0:p27 过一会儿变成另一条请求。
 */
import { probeRid, parseProbeRid, isProbeRid, pickProbeRow } from '../extension/probe-ids.js'

let fails = 0
const ok = (cond, name, extra) => {
  if (cond) console.log('  ok   ' + name)
  else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')) }
}
const throwsCode = (fn) => {
  try { fn(); return null } catch (e) { return e }
}

console.log('1) rid 组装 / 解析 / 识别')
{
  const oldRow = { frameId: 0, id: 'p27' }
  const newRow = { frameId: 0, id: 'p27', probeDoc: 'k2x9ab12' }
  ok(probeRid(oldRow) === 'f0:p27', '没 probeDoc 时退回旧格式', probeRid(oldRow))
  ok(probeRid(newRow) === 'f0:p27@k2x9ab12', '有 probeDoc 时带 @文档标识', probeRid(newRow))
  ok(probeRid({ frameId: 101, id: 'p34', probeDoc: 'abc' }) === 'f101:p34@abc', '帧号 + 序号 + 文档标识')
  ok(probeRid(null) === '' && probeRid({ id: '' }) === '', '空行不炸')

  const a = parseProbeRid('f12:p35@abc123')
  ok(a.frameId === 12 && a.id === 'p35' && a.doc === 'abc123', '完整 rid 三段都解析', a)
  const b = parseProbeRid('f12:p35')
  ok(b.frameId === 12 && b.id === 'p35' && b.doc === null, '旧格式不带 doc', b)
  const c = parseProbeRid('p35@abc')
  ok(c.frameId === null && c.id === 'p35' && c.doc === 'abc', '无帧前缀也可带 doc', c)
  const d = parseProbeRid('p35')
  ok(d.frameId === null && d.id === 'p35' && d.doc === null, '无帧前缀旧写法', d)

  ok(isProbeRid('f101:p34@abc') === true, '识别带 doc 的探针 id')
  ok(isProbeRid('p34@abc') === true, '识别裸行带 doc 的探针 id')
  ok(isProbeRid('f101:p34') === true, '旧探针 id 仍识别')
  ok(isProbeRid('1234.56') === false && isProbeRid('r1') === false, 'CDP 的 requestId 不当探针 id')
}

console.log('2) 同一 frame 重载后同号：带旧 doc 的 id 报 PROBE_STALE，不静默顶替')
{
  // 重载后当前页面只剩新文档的记录；旧文档的 p27 原本是 /api/menu，现在 p27 属于另一条请求。
  const rows = [
    { frameId: 0, id: 'p27', probeDoc: 'newdoc', method: 'POST', url: 'http://x/api/bi/querydata', status: 200 },
  ]
  const stale = throwsCode(() => pickProbeRow(rows, { requestId: 'f0:p27@olddoc' }))
  ok(stale && stale.errorCode === 'PROBE_STALE', '报错码 PROBE_STALE', stale && stale.errorCode)
  ok(/过期/.test(stale && stale.message) && /重新 networkLog/.test(stale.message), '错误里说明重载与处理方式', stale && stale.message)
  ok(Array.isArray(stale.candidates) && stale.candidates[0].includes('f0:p27@newdoc'), '把当前同号记录作为候选列出来', stale.candidates)
  ok(/api\/bi\/querydata/.test(stale.candidates[0]) && !/api\/menu/.test(stale.candidates[0]), '候选指向当前新文档的记录，不指旧请求')

  const hit = pickProbeRow(rows, { requestId: 'f0:p27@newdoc' })
  ok(hit && /api\/bi\/querydata/.test(hit.url), '带新 doc 的 id 正常命中当前记录', hit && hit.url)
  const legacy = pickProbeRow(rows, { requestId: 'f0:p27' })
  ok(legacy && /api\/bi\/querydata/.test(legacy.url), '不带 @ 的旧写法按当前文档解析（同号取最新）', legacy && legacy.url)
}

console.log('3) 重载后新文档还没有同号时：返回 null（上层 NOT_FOUND），不报假匹配')
{
  const rows = [{ frameId: 0, id: 'p3', probeDoc: 'newdoc', method: 'GET', url: 'http://x/other', status: 200 }]
  ok(pickProbeRow(rows, { requestId: 'f0:p27@olddoc' }) === null, '同号不存在就找不到')
  const staleSame = throwsCode(() => pickProbeRow(rows, { requestId: 'f0:p3@olddoc' }))
  ok(staleSame && staleSame.errorCode === 'PROBE_STALE', '同号存在但 doc 不同仍报过期')
}

console.log('4) 跨帧同号仍报 MULTI_MATCH，带 doc 时也不猜')
{
  const rows = [
    { frameId: 0, id: 'p5', probeDoc: 'doc1', method: 'GET', url: 'http://x/main', status: 200 },
    { frameId: 150, id: 'p5', probeDoc: 'doc1', method: 'GET', url: 'http://x/frame', status: 200 },
  ]
  const e = throwsCode(() => pickProbeRow(rows, { requestId: 'p5@doc1' }))
  ok(e && e.errorCode === 'MULTI_MATCH', '多帧同号报 MULTI_MATCH', e && e.errorCode)
  ok(e && e.candidates.length === 2 && e.candidates[0].includes('@doc1'), '候选保留文档标识')
  const hit = pickProbeRow(rows, { requestId: 'f150:p5@doc1' })
  ok(hit && hit.url === 'http://x/frame', '加帧前缀才命中对应帧')
  ok(Array.isArray(hit.sameIdElsewhere) && hit.sameIdElsewhere[0].includes('f0:p5@doc1'), '同号在别帧的提醒带 doc')
}

console.log('5) 只有旧式无 @ 的 id 时保持原有行为')
{
  const rows = [
    { frameId: 0, id: 'p1', method: 'GET', url: 'http://x/a', status: 200 },
    { frameId: 150, id: 'p1', method: 'GET', url: 'http://x/b', status: 200 },
  ]
  const e = throwsCode(() => pickProbeRow(rows, { requestId: 'p1' }))
  ok(e && e.errorCode === 'MULTI_MATCH', '旧式无帧前缀仍报 MULTI_MATCH')
  ok(pickProbeRow(rows, { requestId: 'f0:p1' }).url === 'http://x/a', '旧式带帧前缀仍可命中')
  ok(pickProbeRow(rows, {}).url === 'http://x/b', '不指定 requestId 时仍取最后一条兜底')
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过')
process.exit(fails ? 1 : 0)
