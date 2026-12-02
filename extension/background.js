/**
 * background.js —— service worker：长轮询桥、执行命令、记本地流水。
 *
 * 为什么不用 WebSocket：见 lib/bridge.js 顶部注释。这里只负责「桥上有活就干，
 * 干完回话，然后继续蹲着」。SW 被回收后由 alarms / 标签页事件重新拉起来。
 *
 * 端口探测：插件热重载时旧桥可能还占着 18765（僵尸实例），新桥会往后挪到
 * 18766。扩展按 /status 里的 version 认桥，认不到就试下一个，不靠人工配端口。
 */

import { runCommand } from './executor.js'
import { initTabEvents } from './tabevents.js'
import * as cdp from './cdp.js'

const DEFAULT_PORT = 18765
const PROBE_PORTS = [18765, 18766, 18767, 18768, 18769]
// 25 秒的长轮询会把 MV3 的 service worker 挂死：Chrome 认为空闲就回收，
// fetch 悬着不返回、循环也不会再发新请求（2026-11-17 实测：桥侧最后轮询时间
// 停在原地）。改成 10 秒一轮，让 SW 每 10 秒都有一次扩展活动。
const POLL_WAIT_MS = 10000
const FETCH_TIMEOUT_MS = 15000
const MAX_LOCAL_LOG = 120

let polling = false
let lastStatus = { connected: false, at: 0, error: '', port: 0, version: '' }

async function fetchJson(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...options, signal: controller.signal })
    const text = await res.text()
    return text ? JSON.parse(text) : {}
  } finally {
    clearTimeout(timer)
  }
}

/** 找一个正在运行、且版本对得上的桥。探测失败的原因要留下来，不然只能瞎猜。 */
async function probeBridge() {
  const fails = []
  let ports = PROBE_PORTS.slice()
  let pinned = 0
  try {
    const { dshChromePort } = await chrome.storage.local.get('dshChromePort')
    if (dshChromePort) {
      pinned = Number(dshChromePort)
      // 历史配置只是"优先试试"，不能钉死：以前"重连"按钮会把当时的端口存下来，
      // 桥后来挪回 18765 或换了端口，扩展就一直 Failed to fetch 连到天荒地老。
      ports = [pinned, ...PROBE_PORTS.filter((p) => p !== pinned)]
    }
  } catch (e) {
    fails.push('读 storage 失败: ' + String((e && e.message) || e))
  }
  for (const port of ports) {
    try {
      const info = await fetchJson(`http://127.0.0.1:${port}/status`, {}, 1500)
      if (info && info.running && info.bridge === 'dsh-chrome' && info.version) {
        // 找到了和钉死的端口不一样：顺手把 storage 纠正过来，省得下次又白试
        if (pinned && pinned !== port) {
          chrome.storage.local.set({ dshChromePort: port }).catch(() => {})
        }
        return { base: `http://127.0.0.1:${port}`, port, version: info.version }
      }
      fails.push(`${port}: 有应答但不像桥 → ${JSON.stringify(info).slice(0, 100)}`)
    } catch (e) {
      fails.push(`${port}: ${String((e && e.name) || 'Error')} ${String((e && e.message) || e).slice(0, 120)}`)
    }
  }
  // 把失败明细落盘：下次直接从 storage 里看为什么连不上
  try {
    await chrome.storage.local.set({ dshProbeFail: { at: new Date().toISOString(), ports, fails: fails.slice(0, 8) } })
  } catch { /* 写不了就算了 */ }
  return null
}

async function pushLocalLog(entry) {
  try {
    const { dshChromeLog = [] } = await chrome.storage.local.get('dshChromeLog')
    const next = [{ ...entry, ts: new Date().toISOString() }, ...dshChromeLog].slice(0, MAX_LOCAL_LOG)
    await chrome.storage.local.set({ dshChromeLog: next })
  } catch { /* 存不下就算了，不连坐 */ }
}

const seen = new Map()   // cmdId -> { ts, payload }：桥没收到回音会重发，这里去重
const SEEN_TTL = 60000

/**
 * 命令看门狗的预算（1.28.0 按动作分级）。
 *
 * 1.11.1 就有看门狗，但默认 90 秒：页面里同步死循环时，一条 eval 会把**串行的轮询循环**
 * 按死一分半——桥侧显示扩展掉线，之后 status / logs / networkLog 全部排队超时。
 * 2026-12-02 排查「点编辑后页面卡死」时，10 分钟里这样掉了 10 次，只能人工杀扩展进程。
 *
 * 现在的原则：页面类动作 20 秒就放弃（反正注入本身也有 15 秒上限），长动作按自己的
 * 预算来，卡住立刻回错、让轮询复活。
 */
const WATCHDOG_DEFAULT_MS = 20000
const WATCHDOG_MAX_MS = 90000
const WATCHDOG_BUDGET_MS = {
  // CDP 导出/截图这类本来就慢
  pdf: 60000, mhtml: 45000, screenshot: 30000, download: 30000, downloads: 20000,
  // 整页导航
  navigate: 30000, open: 25000, reload: 25000, back: 20000, forward: 20000,
  // 批量流程一步可能就十几秒
  flow: 120000, login: 45000,
  // 取证类：只读 CDP 缓冲 + 探针，页面卡住时应该几秒内降级返回
  networkLog: 18000, networkDetail: 18000, logs: 15000, tabEvents: 15000, replay: 30000,
}

function watchdogBudgetMs(cmd) {
  const action = String((cmd && cmd.action) || '')
  const p = (cmd && cmd.params) || {}
  const asked = Number(p.timeoutMs)
  // wait 是「纯等」：预算必须覆盖它自己要求的时间，否则 25 秒的等待会被看门狗砍掉
  if (action === 'wait') {
    const seconds = Number(p.time)
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(45000, Math.max(10000, seconds * 1000 + 8000))
    }
    if (Number.isFinite(asked) && asked > 0) return Math.min(60000, asked + 8000)
    return WATCHDOG_DEFAULT_MS
  }
  const base = WATCHDOG_BUDGET_MS[action] || WATCHDOG_DEFAULT_MS
  // 调用方自己给了预算（eval/flow/上传…）就按它的来，但别超过总上限
  const merged = Number.isFinite(asked) && asked > 0 ? Math.max(base, asked + 8000) : base
  return Math.min(WATCHDOG_MAX_MS, Math.max(8000, merged))
}

async function postResult(base, cmdId, payload) {
  await fetchJson(`${base}/result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmdId, ...payload }),
  }, 10000)
}

/**
 * 1.22.0：告诉桥「这条命令已经收到了」。
 * 桥据此停止重投：已投递的命令不再每隔 6 秒重发一次（长命令会堆一串副本，
 * SW 重启后去重表丢了还可能把写操作再执行一遍）。收不到 ack 也不影响执行。
 */
async function postAck(base, cmdId) {
  await fetchJson(`${base}/ack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmdId }),
  }, 3000)
}

async function handleCommand(base, cmd) {
  // 探针：不 await，不拖慢执行；桥那边用 /status 的 traces 看断点
  fetchJson(`${base}/trace`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stage: 'recv', id: cmd.id, action: cmd.action }),
  }, 3000).catch(() => {})
  const cached = seen.get(cmd.id)
  if (cached && Date.now() - cached.ts < SEEN_TTL) {
    // 重发：直接回上次的结果。写操作绝不执行第二遍。
    await postResult(base, cmd.id, cached.payload).catch(() => {})
    return
  }
  // 先确认收到再执行：不 await，避免 ack 慢拖住命令本身；失败也不影响执行。
  postAck(base, cmd.id).catch(() => {})
  const started = Date.now()
  let result
  // 长命令（CDP 截图/导出/等页面）执行期间也要让 SW 有 chrome.* 活动：
  // 否则空闲计时器 30 秒一到，SW 被回收，命令和轮询一起没了。
  const heartbeat = setInterval(() => { keepAlive() }, 15000)
  // 看门狗：任何命令都不许无限等待。卡住就报「结果未知」，回去继续轮询。
  //
  // 1.11.1 实测记录（别再往回改）：轮询循环是 `await handleCommand(...)` 串行的，页面里
  // 要是有同步死循环，命令永远回不来 → 循环停转 → 之后**连 abort 都进不来**，只能等看门狗。
  // 试过在看门狗里用 CDP `Runtime.terminateExecution` 救，实测不行：渲染进程彻底卡死时
  // 这条 CDP 命令本身也返回不了（debugger 通道等渲染线程回话），所以这里不再调它。
  // 真正的逃生口是 `chrome.tabs.reload`（浏览器层导航，不依赖渲染进程）——因此看门狗
  // 一到点就立刻放弃等待、让轮询复活，让模型/用户能接着发 reload。
  let watchdogTimer = null
  // 预算按动作分级（见 watchdogBudgetMs）：页面类 20 秒，长动作按自己的预算。
  const watchdogMs = watchdogBudgetMs(cmd)
  const watchdog = new Promise((resolve) => {
    watchdogTimer = setTimeout(() => {
      const stuckTabId = Number(cmd && cmd.params && cmd.params.tabId) || null
      if (stuckTabId) {
        // 卡住的命令多半在等渲染线程回话（注入 / CDP）。会话留着只会让下一条命令继续
        // 排在它后面（1.28.0），所以顺手摘掉：detach 是浏览器层操作，渲染进程卡死也能完成。
        Promise.race([
          cdp.detach(stuckTabId).catch(() => {}),
          new Promise((r) => setTimeout(r, 2000)),
        ]).catch(() => {})
      }
      resolve({
        ok: false,
        errorCode: 'COMMAND_WATCHDOG',
        error: '这条命令超过 ' + Math.round(watchdogMs / 1000) + ' 秒没有结束（页面或 CDP 协议卡住）。扩展已放弃等待并回去轮询。'
          + '页面若真死循环（同步 while / 裸递归），注入和 CDP 都进不去——用 action=reload 刷新该标签（浏览器层导航，会杀掉渲染进程，现场丢失），'
          + '或者 action=close 直接关掉它；扩展本身假死（status 显示「扩展未连接」）就用 action=rescue。'
          + '写操作**可能已经生效**，恢复后先 read / screenshot 看当前状态，别直接重放。',
        ms: Date.now() - started,
        watchdogMs,
        detached: Boolean(stuckTabId && stuckTabId > 0),
      })
    }, watchdogMs)
  })
  try {
    result = await Promise.race([runCommand(cmd), watchdog])
  } catch (error) {
    result = { ok: false, error: String(error && error.message || error), ms: Date.now() - started }
  } finally {
    clearInterval(heartbeat)
    clearTimeout(watchdogTimer)
  }
  const tab = result?.data?.tab
  await pushLocalLog({
    action: cmd.action,
    ok: result.ok !== false,
    ms: result.ms,
    error: result.error || '',
    tab: tab ? { id: tab.id, title: tab.title, url: tab.url } : null,
  })
  const payload = { ok: result.ok !== false, data: result.data, error: result.error, errorCode: result.errorCode, ms: result.ms }
  seen.set(cmd.id, { ts: Date.now(), payload })
  if (seen.size > 200) {
    for (const [key, value] of seen) if (Date.now() - value.ts > SEEN_TTL) seen.delete(key)
  }
  fetchJson(`${base}/trace`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stage: 'done', id: cmd.id, action: cmd.action, ok: result.ok !== false, ms: result.ms, error: result.error || '' }),
  }, 3000).catch(() => {})
  try {
    await postResult(base, cmd.id, payload)
  } catch (error) {
    // 桥上没人接（DSH 重启了）：记一笔，下轮重连
    lastStatus = { ...lastStatus, connected: false, at: Date.now(), error: '回传失败: ' + String(error && error.message || error) }
    fetchJson(`${base}/trace`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: 'result-failed', id: cmd.id, error: String(error && error.message || error) }),
    }, 3000).catch(() => {})
  }
}

/**
 * 保活戳：MV3 的空闲计时器只认 chrome.* 调用，挂起的 fetch 不算。
 * 循环里任何一条 "等一会儿" 的路径都必须戳一下，否则 SW 三十秒就被收走，
 * 而它一旦被收走、alarm 又没建成，就再也没人叫得醒它了（2026-11-17 实测：
 * 桥重启那一下正好赶上收走，扩展从此彻底躺平，桥那边 lastPollAt 永远是 0）。
 */
async function keepAlive() {
  try { await chrome.runtime.getPlatformInfo() } catch { /* 拿不到就算了，别连坐 */ }
}

async function loop() {
  let target = null
  while (true) {
    try {
      if (!target) {
        target = await probeBridge()
        if (!target) {
          lastStatus = { connected: false, at: Date.now(), error: '没找到 DSH 桥（18765-18769 都没应答）', port: 0, version: '' }
          await keepAlive()
          await new Promise((r) => setTimeout(r, 2500))
          continue
        }
        await fetchJson(`${target.base}/hello`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ extId: chrome.runtime.id, version: chrome.runtime.getManifest().version }),
        }, 4000).catch(() => {})
      }
      await keepAlive()
      const res = await fetchJson(`${target.base}/poll?ext=${encodeURIComponent(chrome.runtime.id)}&wait=${POLL_WAIT_MS}`, {}, FETCH_TIMEOUT_MS + 5000)
      lastStatus = { connected: true, at: Date.now(), error: '', port: target.port, version: target.version }
      if (res && res.cmd) await handleCommand(target.base, res.cmd)
      else await new Promise((r) => setTimeout(r, 200))
    } catch (error) {
      lastStatus = { connected: false, at: Date.now(), error: String((error && error.message) || error), port: target?.port || 0, version: target?.version || '' }
      target = null
      await keepAlive()
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
}

export function ensurePoll() {
  if (polling) return
  polling = true
  loop().finally(() => { polling = false })
}

async function installAlarms() {
  try {
    await chrome.alarms.create('dsh-chrome-keepalive', { periodInMinutes: 0.5 })
  } catch {
    try { await chrome.alarms.create('dsh-chrome-keepalive', { periodInMinutes: 1 }) } catch { /* 老版本不支持就算了 */ }
  }
}

/**
 * 启动自检：把"SW 什么时候起来、什么版本、连的哪个端口"写进 storage。
 * 出问题时打开 Local Extension Settings/*.log 就能一眼看出：
 * 有 dshBootAt 说明模块加载成功；连它都没有，就是 import 阶段就挂了。
 */
async function bootTrace(extra = {}) {
  try {
    await chrome.storage.local.set({
      dshBoot: {
        at: new Date().toISOString(),
        version: chrome.runtime.getManifest().version,
        pageVersion: (globalThis.__dshPage && globalThis.__dshPage.VERSION) || 'missing',
        port: lastStatus.port || DEFAULT_PORT,
        ...extra,
      },
    })
  } catch { /* 写不了就算了，不连坐 */ }
}

chrome.runtime.onInstalled.addListener(() => { installAlarms(); ensurePoll() })
chrome.runtime.onStartup.addListener(() => { installAlarms(); ensurePoll() })
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'dsh-chrome-keepalive') ensurePoll() })
chrome.tabs.onActivated.addListener(() => ensurePoll())
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.status === 'complete') ensurePoll() })
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'status') {
    sendResponse({ ...lastStatus, runtimeId: chrome.runtime.id, defaultPort: DEFAULT_PORT, pageVersion: (globalThis.__dshPage && globalThis.__dshPage.VERSION) || '' })
    return true
  }
  if (msg && msg.type === 'poke') { ensurePoll(); sendResponse({ ok: true }) }
  return false
})

// 冷启动：模块一加载就建 alarm + 蹲上。
// alarm 不能只放在 onInstalled/onStartup 里——reload 之后那两个事件不保证来。
installAlarms()
// 标签页开/关留证（1.12.0）：必须尽早注册，否则「点一下就开、开完就关」的标签
// 一个事件都收不到。
initTabEvents()
bootTrace()
ensurePoll()
