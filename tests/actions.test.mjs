// dsh-chrome 1.2.0 改动自测：假桥 + 假页面返回，只看 actions 层渲染与错误语义。
import { performAction } from '../lib/actions.js'

let fails = 0
const ok = (cond, name, extra) => {
  if (cond) console.log('  ok   ' + name)
  else { fails++; console.log('  FAIL ' + name + (extra ? ' → ' + extra : '')) }
}

const tab = { id: 7, title: '测试页', url: 'https://example.com/a' }
const fakeBridge = (handler) => ({ call: async (action, params) => handler(action, params) })

/* 1. read 分页：offset 回显、nextOffset、页头 */
{
  console.log('1) read 分页')
  const text = 'A'.repeat(6000) + '😀' + 'B'.repeat(5000)
  const bridge = fakeBridge((action, p) => {
    if (action !== 'read') throw new Error('unexpected ' + action)
    const offset = p.offset || 0
    let end = Math.min(text.length, offset + (p.maxChars || 20000))
    if (end < text.length && end > 0) {
      const c = text.charCodeAt(end - 1)
      if (c >= 0xD800 && c <= 0xDBFF) end -= 1
    }
    return { ok: true, tab, title: '测试页', textLength: text.length, offset, text: text.slice(offset, end), truncated: end < text.length, nextOffset: end < text.length ? end : null }
  })
  const r1 = await performAction(bridge, 'read', {}, { root: 'C:/tmp/chrome-test' })
  ok(r1.ok, 'read 成功')
  ok(/正文 11002 字 · 本次第 0–6000 字，还有下文/.test(r1.message), '页头带总数与窗口', r1.message.split('\n')[2])
  ok(/offset:6000/.test(r1.message), '给出下一次 offset', r1.message.split('\n').slice(-2).join(' | '))
  ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(r1.message), '没有孤立高位代理')

  const r2 = await performAction(bridge, 'read', { offset: 6000, maxChars: 500 }, { root: 'C:/tmp/chrome-test' })
  ok(/本次第 6000–6500 字/.test(r2.message), '第二页窗口正确', r2.message.split('\n')[2])
}

/* 2. 截断不切半个 emoji（clip 走 safeSlice） */
{
  console.log('2) 截断安全')
  const bridge = fakeBridge(() => ({ ok: true, tab, url: 'https://e.com', title: 't', textLength: 4, offset: 0, text: 'ab😀cd', truncated: false }))
  const r = await performAction(bridge, 'read', { maxChars: 500 }, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'read 成功')
  ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(r.message), '正文里代理对完整')
}

/* 3. outline 渲染 */
{
  console.log('3) outline')
  const bridge = fakeBridge((action) => {
    if (action !== 'outline') throw new Error('unexpected ' + action)
    return {
      ok: true, tab, url: 'https://e.com', title: 't', total: 3, shown: 2, skippedInvisible: 1, truncated: true,
      rows: [
        { ref: 'e1', role: 'button', name: '登录', tag: 'button' },
        { ref: 'e2', role: 'link', name: '帮助', tag: 'a', href: '/help' },
      ],
    }
  })
  const r = await performAction(bridge, 'outline', {}, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'outline 成功')
  ok(/e1 button 登录/.test(r.message), 'ref 行格式（紧凑）', r.message.split('\n')[2])
  ok(/→ \/help/.test(r.message), '链接带 href')
  ok(!/接下来直接用 ref/.test(r.message), '不再带尾巴提示（省 90 字符/次）')
  ok(/可交互元素 3 个，列 2 个（跳过 1 个隐藏/.test(r.message), '计数与隐藏说明', r.message.split('\n')[1])
}

/* 4. ref 失效 → REF_STALE + 下一步 */
{
  console.log('4) ref 失效')
  const bridge = fakeBridge(() => { const e = new Error('ref e9 找不到'); e.errorCode = 'REF_STALE'; throw e })
  const r = await performAction(bridge, 'click', { ref: 'e9' }, { root: 'C:/tmp/chrome-test' })
  ok(!r.ok, 'click 失败')
  ok(/\[REF_STALE\]/.test(r.message), '错误码可见', r.message)
  ok(/重新 action=outline/.test(r.message), '带下一步建议', r.message)
}

/* 5. 写操作超时 → effectState=unknown；只读超时不给这句 */
{
  console.log('5) 超时语义')
  const timeout = () => { const e = new Error('命令超时（30000ms）：扩展连着但没在时限内回话'); e.errorCode = 'COMMAND_TIMEOUT'; throw e }
  const rw = await performAction(fakeBridge(timeout), 'click', { text: '提交' }, { root: 'C:/tmp/chrome-test' })
  ok(/effectState=unknown/.test(rw.message), '写操作提示可能已生效', rw.message)
  ok(rw.detail.effectState === 'unknown', 'detail 里也记了')
  const rr = await performAction(fakeBridge(timeout), 'read', {}, { root: 'C:/tmp/chrome-test' })
  ok(!/effectState=unknown/.test(rr.message), '只读动作不提「可能已生效」', rr.message)
  ok(/\[COMMAND_TIMEOUT\]/.test(rr.message), '只读也报错误码')
}

/* 6. cookies 渲染 */
{
  console.log('6) cookies')
  const bridge = fakeBridge((action, p) => {
    if (action !== 'cookies') throw new Error('unexpected ' + action)
    return { ok: true, tab, url: 'https://e.com', count: 2, cookies: [
      { name: 'sid', domain: '.e.com', path: '/', httpOnly: true, secure: true, expirationDate: 1790000000 },
      { name: 'lang', domain: '.e.com', path: '/', httpOnly: false, secure: false },
    ] }
  })
  const r = await performAction(bridge, 'cookies', {}, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'cookies 成功')
  ok(/· sid @\.e\.com\/ httpOnly secure 到期/.test(r.message), 'cookie 行格式', r.message.split('\n')[2])
  ok(!/值=/.test(r.message), '默认不回值')
}

/* 7. 未知 action 不炸 */
{
  const r = await performAction(fakeBridge(() => ({ ok: true })), 'nope', {}, { root: 'C:/tmp/chrome-test' })
  ok(!r.ok && /不认识的 action/.test(r.message), '未知 action 明确报错')
}

/* 8. 帧已不存在 → FRAME_STALE，别再说成「页面不让注入」 */
{
  console.log('8) 陈旧 frameId')
  const bridge = fakeBridge(() => {
    const e = new Error('frame 176 已经不存在了：No frame with id 176 in tab with id 740032571。')
    e.errorCode = 'FRAME_STALE'
    throw e
  })
  const r = await performAction(bridge, 'outline', { frame: 176 }, { root: 'C:/tmp/chrome-test' })
  ok(!r.ok, '失败')
  ok(/\[FRAME_STALE\]/.test(r.message), '错误码可见', r.message)
  ok(/不是 CSP/.test(r.message), '点破「不是 CSP/不是注入被禁」', r.message)
  ok(/action=frames/.test(r.message), '给出下一步（重拿帧表）', r.message)
}

/* 9. read 自动下沉到子 iframe 时，回执要说清读的是谁 */
{
  console.log('9) read 自动下沉的帧归属')
  const bridge = fakeBridge((action) => {
    if (action !== 'read') throw new Error('unexpected ' + action)
    return {
      ok: true, tab, url: 'https://e.com/detail', title: '任务详情', textLength: 343, offset: 0,
      text: '基本信息…', truncated: false,
      frame: { auto: true, src: 'https://e.com/wf/history-step.html?x=1', title: '审批详情' },
    }
  })
  const r = await performAction(bridge, 'read', { frame: 173 }, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'read 成功')
  ok(/自动下沉到 iframe「审批详情」/.test(r.message), '标出下沉目标', r.message.split('\n').slice(0, 5).join(' | '))
  ok(/你传的是 frame=173/.test(r.message), '提醒传的帧不是读到的帧')
}

/* 10. frames 显式标出可见帧；只剩一个可见帧时直接点名（1.23.0） */
{
  console.log('10) frames 可见帧标记')
  const bridge = fakeBridge((action) => {
    if (action !== 'frames') throw new Error('unexpected ' + action)
    return {
      ok: true, tab, count: 3,
      frames: [
        { frameId: 0, parentFrameId: -1, url: 'http://x/', title: '门户', textLength: 98, visible: false },
        { frameId: 2, parentFrameId: 0, url: 'http://x/a.html', title: '数据模型', textLength: 345, visible: false },
        { frameId: 64, parentFrameId: 0, url: 'http://x/b.html', title: '指标数据', textLength: 2871, visible: true },
      ],
    }
  })
  const r = await performAction(bridge, 'frames', { tabId: 7 }, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'frames 成功')
  ok(/▶可见/.test(r.message), '可见帧显式标注（不再"没后缀=可见"）', r.message)
  ok(/（可见 1）/.test(r.message), '页头给出可见数量', r.message.split('\n')[0])
  ok(/唯一可见帧是 frame=64/.test(r.message), '唯一可见帧直接点名', r.message)
}

/* 11. eval 的 pick 没命中要说话：字符串不能按下标取（1.23.0） */
{
  console.log('11) pick 未命中')
  const bridge = fakeBridge((action) => {
    if (action !== 'eval') throw new Error('unexpected ' + action)
    return {
      ok: true, tab, type: 'string', value: '{"a":1}', world: 'MAIN',
      picked: '0', pickMissed: true, pickKind: 'string',
    }
  })
  const r = await performAction(bridge, 'eval', { code: 'JSON.stringify({a:1})', pick: '0' }, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'eval 本身仍成功')
  ok(/pick「0」没命中/.test(r.message), '明确说 pick 没命中', r.message)
  ok(/字符串不会按下标取/.test(r.message), '点明字符串不能按下标取', r.message)
}

/* 12. wait time:N 的宿主预算按 N 算，不再被 23 秒默认值截断（1.24.0） */
{
  console.log('12) wait time 预算')
  let seen = null
  const bridge = { call: async (action, params, opts) => { seen = opts; return { ok: true, tab, matched: 'time', waited: 30, ms: 30000 } } }
  const r = await performAction(bridge, 'wait', { time: 30 }, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'wait 成功')
  ok(seen && Number(seen.timeoutMs) >= 30000, 'time:30 的宿主预算 ≥30000ms（以前固定 23000）', seen && seen.timeoutMs)
}

/* 13. close 支持批量：closeOthers 关掉除活动标签外的全部（1.24.0） */
{
  console.log('13) close 批量')
  const closed = []
  const bridge = {
    call: async (action, params) => {
      if (action === 'tabs') {
        return { ok: true, tabs: [{ id: 1, active: true, title: '门户' }, { id: 2, title: '探测页' }, { id: 3, title: '临时页' }] }
      }
      if (action === 'close') { closed.push(params.tabId); return { ok: true } }
      return { ok: true }
    },
  }
  const r = await performAction(bridge, 'close', { closeOthers: true }, { root: 'C:/tmp/chrome-test' })
  ok(r.ok, 'close 批量成功')
  ok(closed.length === 2 && !closed.includes(1), '只关非活动标签，活动标签保留', JSON.stringify(closed))
  ok(/成功 2 个/.test(r.message), '回执给出成功数', r.message.split('\n')[0])
}

/* 14. eval saveTo：结果被 2MB 上限裁剪时落 .partial 并标“裁剪版，非全量”（1.33.0） */
{
  console.log('14) eval 大结果落盘口径')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-chrome-eval-'))
  const trimmed = '{"a":"' + 'x'.repeat(100) + '"}'
  const bridge = fakeBridge((action) => {
    if (action !== 'eval') throw new Error('unexpected ' + action)
    return { ok: true, tab, type: 'string', value: trimmed, world: 'MAIN', truncated: true, valueLength: 14385235 }
  })
  const r = await performAction(bridge, 'eval', { code: 'x', saveTo: 'trimmed.json' }, { root })
  ok(r.ok, 'eval 成功')
  ok(/trimmed\.partial\.json$/.test(r.detail.file || ''), '裁剪时落成 .partial.json', r.detail.file)
  ok(/裁剪版，非全量/.test(r.message), '回执写明裁剪版非全量', r.message.split('\n').slice(-2).join(' | '))
  ok(/原始 14385235 字/.test(r.message), '回执带原始字数', r.message)
  const saved = await fs.readFile(r.detail.file, 'utf8').catch(() => '')
  ok(saved === trimmed, '落盘内容就是本次裁剪结果')
  const full = fakeBridge(() => ({ ok: true, tab, type: 'string', value: '{"a":1}', world: 'MAIN', truncated: false, valueLength: 7 }))
  const r2 = await performAction(full, 'eval', { code: 'x', saveTo: 'full.json' }, { root })
  ok(/full\.json$/.test(r2.detail.file || ''), '未裁剪时用原文件名', r2.detail.file)
  ok(!/裁剪版/.test(r2.message) && /已落盘：/.test(r2.message), '未裁剪时回执照旧', r2.message.split('\n').slice(-2).join(' | '))
}

/* 16. screenshot：unit:"css" 在 80% 自动切 100%（1.35.0） */
{
  console.log('16) screenshot · css 自动切 100%')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-chrome-shot-'))
  const calls = []
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII='
  const bridge = fakeBridge(async (action, p) => {
    calls.push({ action, p })
    if (action === 'diag') return { ok: true, viewport: { pageZoom: 0.8 } }
    if (action === 'zoom') return { ok: true, value: p.value }
    if (action === 'screenshot') return { ok: true, dataUrl: png, width: 1, height: 1, cssWidth: 1, cssHeight: 1, pageZoom: 1, dpr: 1 }
    throw new Error('unexpected ' + action)
  })
  const r = await performAction(bridge, 'screenshot', { unit: 'css', saveTo: path.join(dir, 'a.png') }, { root: dir })
  ok(r.ok, 'screenshot 成功')
  ok(calls.some((c) => c.action === 'zoom' && c.p.value === 1), 'css 在 80% 下自动切 100%')
  ok(calls.some((c) => c.action === 'screenshot' && c.p.unit === 'css'), '截图仍用 css 单位')
  ok(/避免 unit:"css"/.test(r.message), '回执说明自动切 100%', r.message.split('\n').find((x) => x.includes('截图时')) || r.message)
  await fs.rm(dir, { recursive: true, force: true })
}

/* 17. eval 截断回执写实际 maxChars（1.41.0） */
{
  console.log('17) eval 截断回执按实际 maxChars')
  const mk = (extra) => fakeBridge(() => Object.assign({
    ok: true, tab, type: 'object', value: { a: 1 }, world: 'MAIN', truncated: true, valueLength: 17240,
  }, extra))
  const r = await performAction(mk({ maxChars: 12000 }), 'eval', { code: 'x' }, { root: 'C:/tmp/chrome-test' })
  ok(/maxChars=12000（eval 默认值）/.test(r.message), '默认阈值写明 12000', r.message)
  ok(!/2MB 上限/.test(r.message), '不再误报 2MB', r.message)
  const r2 = await performAction(mk({ maxChars: 2000000 }), 'eval', { code: 'x' }, { root: 'C:/tmp/chrome-test' })
  ok(/maxChars=2000000（2,000,000 字硬上限）/.test(r2.message), '硬上限文案', r2.message)
  const r3 = await performAction(mk({}), 'eval', { code: 'x' }, { root: 'C:/tmp/chrome-test' })
  ok(/本次 maxChars 上限/.test(r3.message), '旧扩展不带 maxChars 时有兜底文案', r3.message)
}

/* 18. click 回执带 index/上下文/title，force+captureClipboard 透传（1.41.0） */
{
  console.log('18) click 回执与参数透传')
  const calls = []
  const bridge = fakeBridge((action, p) => {
    calls.push({ action, p })
    if (action !== 'click') throw new Error('unexpected ' + action)
    return {
      ok: true, tab, how: 'selector', attempts: 1, matched: 46, url: 'https://example.com',
      clicked: { tag: 'button', text: '', title: '复制值', aria: '', context: '2026/12/25 09:19:40 节点: debug 39 msg.payload : array[1]', href: '' },
    }
  })
  const r = await performAction(bridge, 'click', { selector: 'button', index: 5, force: true, captureClipboard: true }, { root: 'C:/tmp/chrome-test' })
  const c = calls.find(x => x.action === 'click')
  ok(c && c.p.index === 5 && c.p.force === true && c.p.captureClipboard === true, 'index/force/captureClipboard 透传到桥', JSON.stringify(c && c.p))
  ok(/第 6\/46 个匹配/.test(r.message), '回执写第 x/y 个匹配', r.message)
  ok(/「复制值」/.test(r.message), '图标按钮退回 title', r.message)
  ok(/上下文：2026\/12\/25 09:19:40/.test(r.message), '带祖先上下文', r.message)

  const b2 = fakeBridge(() => ({ ok: true, tab, clicked: { tag: 'button', text: '复制', context: '' }, attempts: 1, clipboardCaptured: true, clipboard: '{"code":401}', clipboardFrom: 'main-world-hook' }))
  const r2 = await performAction(b2, 'click', { text: '复制', captureClipboard: true }, { root: 'C:/tmp/chrome-test' })
  ok(/来自 MAIN world hook/.test(r2.message), '标明 clipboard 来自 MAIN world hook', r2.message)
  const b3 = fakeBridge(() => ({ ok: true, tab, clicked: { tag: 'span', text: '仅一个' }, attempts: 1, matched: 3, autoVisible: true }))
  const r3 = await performAction(b3, 'click', { selector: 'span' }, { root: 'C:/tmp/chrome-test' })
  ok(/3 个匹配里只有 1 个可见，自动选中/.test(r3.message), 'autoVisible 说明原因', r3.message)
}

/* 19. AUTH_HINT 补 MOM 直连端口（1.41.0） */
{
  console.log('19) AUTH_HINT 提醒 MOM 直连端口')
  const { AUTH_HINT } = await import('../lib/extra.js')
  ok(/9910/.test(AUTH_HINT) && /3500/.test(AUTH_HINT), 'AUTH_HINT 带 9910/3500 提示')
  ok(/dapr-api-token/.test(AUTH_HINT) && /v1\.0\/invoke/.test(AUTH_HINT), '提到 Dapr 头和 path-invoke')
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过')
process.exit(fails ? 1 : 0)
