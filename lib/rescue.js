/**
 * rescue.js —— 扩展假死时的自救（1.28.0）。
 *
 * 为什么需要：2026-12-02 排查「数据转储点编辑页面卡死」时，真正拖垮工具的不是页面本身，
 * 而是「一条发往页面的命令把扩展 SW 卡住 → 桥侧显示扩展未连接 → 之后连 status 都查不了」。
 * 当时是靠人工两步救回来的，这里把这两步做成 `action=rescue`：
 *
 *   ① 叫醒：让 Chrome 打开一次 `chrome-extension://<id>/popup.html`（扩展页加载 = 扩展事件，
 *      SW 被回收时这一步就能拉起来）。
 *   ② 硬救（hard=true）：结束 Chrome 的 `--extension-process` 渲染进程。扩展的 service worker
 *      和扩展页都在这个进程里，Chrome 会自动重建；卡在同步等待里的 SW 也就跟着换新的。
 *
 * 只做「把扩展叫醒/重启」这一件事：不碰页面数据、不改任何站点内容。唯一副作用是可能多出
 * 一个扩展弹窗标签页，以及（hard 时）扩展页会重开一次。
 */

import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)))

/** 找本机 Chrome 可执行文件；找不到返回 ''（不抛错）。 */
export function findChromeExe() {
  const candidates = []
  if (process.platform === 'win32') {
    for (const env of ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA']) {
      const root = process.env[env]
      if (root) candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser')
  }
  for (const exe of candidates) {
    try {
      if (fs.existsSync(exe)) return exe
    } catch { /* 权限/路径怪癖：试下一个 */ }
  }
  return ''
}

/** 让 Chrome 打开一个地址（已有实例时只是把地址交给它）。 */
function openInChrome(exe, url) {
  return new Promise((resolve) => {
    try {
      const child = spawn(exe, [url], { detached: true, stdio: 'ignore', windowsHide: true })
      let settled = false
      const done = (value) => { if (!settled) { settled = true; resolve(value) } }
      child.once('error', (error) => done({ ok: false, error: String((error && error.message) || error) }))
      child.once('spawn', () => { try { child.unref() } catch { /* 忽略 */ } done({ ok: true, pid: child.pid }) })
      // 兜底：某些平台 spawn 事件来得慢，别把救援卡在这里
      setTimeout(() => done({ ok: true, note: '已投递（未等到 spawn 回执）' }), 3000)
    } catch (error) {
      resolve({ ok: false, error: String((error && error.message) || error) })
    }
  })
}

/** 列出承载扩展（service worker / 扩展页）的 Chrome 渲染进程。仅 Windows 实现了硬救。 */
async function listExtensionPids() {
  if (process.platform !== 'win32') {
    return { ok: false, pids: [], error: `硬救只实现了 Windows（当前 ${process.platform}）` }
  }
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\'" '
    + '| Where-Object { $_.CommandLine -match \'--extension-process\' } '
    + '| Select-Object -ExpandProperty ProcessId'
  return await new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true }, (error, stdout) => {
      if (error) return resolve({ ok: false, pids: [], error: String((error && error.message) || error) })
      const pids = String(stdout || '')
        .split(/\r?\n/)
        .map((line) => Number(String(line).trim()))
        .filter((pid) => Number.isInteger(pid) && pid > 0)
      resolve({ ok: true, pids })
    })
  })
}

async function killPid(pid) {
  if (process.platform === 'win32') {
    return await new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/F'], { timeout: 5000, windowsHide: true }, (error) => {
        resolve(error ? String((error && error.message) || error) : 'ok')
      })
    })
  }
  return await new Promise((resolve) => {
    execFile('kill', ['-9', String(pid)], { timeout: 5000 }, (error) => {
      resolve(error ? String((error && error.message) || error) : 'ok')
    })
  })
}

/** 等扩展重新开始轮询；返回是否恢复。 */
async function waitConnected(bridge, timeoutMs) {
  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 0)
  while (Date.now() < deadline) {
    try {
      const info = bridge.info()
      if (info && info.connected) return true
    } catch { /* 桥信息拿不到就继续等 */ }
    await sleep(500)
  }
  try { return Boolean(bridge.info()?.connected) } catch { return false }
}

/**
 * 扩展假死自救。
 * @param {object} bridge lib/bridge.js 的实例
 * @param {{hard?: boolean, waitMs?: number}} [opts] hard=false 只叫醒、不杀进程
 */
export async function rescueExtension(bridge, opts = {}) {
  const hard = opts.hard !== false
  const startedAt = Date.now()
  const steps = []
  let info = {}
  try { info = bridge.info() || {} } catch { info = {} }
  const extId = (info.ext && info.ext.id) || ''

  const mark = (step, ok, note, extra) => {
    steps.push({ step, ok, note, ...(extra || {}) })
  }

  if (['busy', 'between'].includes(info.pollState)) {
    mark('check', true, info.hint)
    return { ok: true, needed: false, extId, steps, info, ms: Date.now() - startedAt }
  }
  if (info.connected && !info.inflight) {
    mark('check', true, `扩展在线（最后轮询 ${info.idleFor == null ? '?' : Math.round(info.idleFor / 1000) + 's 前'}、无在途命令），不需要救援`)
    return { ok: true, needed: false, extId, steps, info, ms: Date.now() - startedAt }
  }

  mark('check', false,
    `扩展不在正常状态：connected=${info.connected} inflight=${info.inflight} `
    + `idleFor=${info.idleFor == null ? '从未轮询' : Math.round(info.idleFor / 1000) + 's'}`)

  // ① 叫醒：打开扩展页（扩展页加载本身就是一次扩展事件）
  const exe = findChromeExe()
  const wakeUrl = extId ? `chrome-extension://${extId}/popup.html` : 'about:blank'
  if (!exe) {
    mark('wake', false, '没找到 Chrome 可执行文件，跳过叫醒（可直接用 hard 选项杀扩展进程）')
  } else {
    const opened = await openInChrome(exe, wakeUrl)
    mark('wake', opened.ok, opened.ok
      ? `已让 Chrome 打开 ${wakeUrl}（唤醒扩展；可能多出一个标签页，用完关掉即可）`
      : `调起 Chrome 失败：${opened.error}`)
    if (await waitConnected(bridge, 8000)) {
      mark('wait', true, '扩展已重新开始轮询')
      return { ok: true, needed: true, recoveredBy: 'wake', extId, steps, info: bridge.info(), ms: Date.now() - startedAt }
    }
    mark('wait', false, '叫醒后 8 秒还没恢复轮询')
  }

  // ② 硬救：结束 --extension-process（SW 卡在同步等待里时，这一步才是真解）
  if (!hard) {
    mark('kill', false, 'hard=false，跳过杀扩展进程。要硬救请传 hard:true')
    return { ok: false, needed: true, extId, steps, info: bridge.info(), ms: Date.now() - startedAt }
  }
  const listed = await listExtensionPids()
  if (!listed.ok) {
    mark('kill', false, `查不到扩展进程：${listed.error}`)
  } else if (!listed.pids.length) {
    mark('kill', false, '没有找到 --extension-process 进程：Chrome 可能已经关掉，或者扩展被禁用')
  } else {
    const results = []
    for (const pid of listed.pids) results.push({ pid, result: await killPid(pid) })
    const killed = results.filter((r) => r.result === 'ok').map((r) => r.pid)
    mark('kill', killed.length > 0,
      killed.length
        ? `已结束扩展进程 ${killed.join(', ')}（Chrome 会自动重建；扩展页/弹窗会重开一次）`
        : `结束进程失败：${results.map((r) => `${r.pid}:${r.result}`).join('；')}`,
      { killed, results })
    // 杀完再叫一次，确保重建后有事件把 SW 拉起来
    if (killed.length && exe) await openInChrome(exe, wakeUrl)
    if (await waitConnected(bridge, 15000)) {
      mark('wait', true, '扩展已重新开始轮询')
      return { ok: true, needed: true, recoveredBy: 'kill', extId, steps, info: bridge.info(), ms: Date.now() - startedAt }
    }
    mark('wait', false, '硬救后 15 秒仍未恢复轮询')
  }

  return { ok: false, needed: true, extId, steps, info: bridge.info(), ms: Date.now() - startedAt }
}
