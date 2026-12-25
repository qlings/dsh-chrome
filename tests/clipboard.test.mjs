// 2026-12-25: captureClipboard 的 MAIN world hook（1.41.0）。
// 页面自己（Node-RED 调试窗口）走的是 MAIN 的 navigator.clipboard.writeText，隔离世界的
// monkeypatch 看不到；这里直接测临时注入 MAIN 的 start/stop 两个函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

if (!globalThis.chrome) globalThis.chrome = { debugger: {} }
const { clipboardCaptureStart, clipboardCaptureStop } = await import('../extension/executor.js')

test('clipboard MAIN-world hook captures navigator.clipboard.writeText and restores it', async () => {
  const calls = []
  const origWrite = function (t) { calls.push(t); return Promise.resolve() }
  const win = { navigator: { clipboard: { writeText: origWrite } } }
  const doc = { execCommand: () => true, activeElement: null }
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.window = win
  globalThis.document = doc
  try {
    clipboardCaptureStart()
    assert.notEqual(win.navigator.clipboard.writeText, origWrite, 'writeText 已被临时 hook')
    await win.navigator.clipboard.writeText('{"code":401,"msg":"未授权"}')
    assert.deepEqual(calls, ['{"code":401,"msg":"未授权"}'], '原 writeText 仍被调用（不吞掉复制行为）')
    assert.equal(clipboardCaptureStop(), '{"code":401,"msg":"未授权"}')
    assert.equal(win.navigator.clipboard.writeText, origWrite, 'stop 后还原原函数')
    assert.equal(win.__dshClipboardCapture, undefined, 'stop 后清掉临时的 state')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
})

test('clipboard MAIN-world hook captures document.execCommand(copy) activeElement value', () => {
  const win = { navigator: { clipboard: { writeText: () => Promise.resolve() } } }
  const origExec = function () { return true }
  const doc = { execCommand: origExec, activeElement: { value: 'debug-json' } }
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.window = win
  globalThis.document = doc
  try {
    clipboardCaptureStart()
    doc.execCommand('copy')
    assert.equal(clipboardCaptureStop(), 'debug-json')
    assert.equal(doc.execCommand, origExec, 'stop 后还原 execCommand')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
})

test('executor click case forwards captureClipboard/force to inPageClick and installs the MAIN-world hook', () => {
  const src = readFileSync(new URL('../extension/executor.js', import.meta.url), 'utf8')
  assert.match(src, /captureClipboard: wantClip/, 'executor → inPageClick 要传 captureClipboard')
  assert.match(src, /force: p\.force === true/, '上次漏传的 force 也要透传')
  assert.match(src, /clipboardCaptureInject\(tab\.id, clipboardCaptureStart\)/, '点击前 install MAIN world hook')
  assert.match(src, /clipboardCaptureStopAll\(tab\.id\)/, '点完读取并还原')
  assert.match(src, /world: 'MAIN'/, 'hook 必须注入 MAIN world')
})

test('clipboard hooks survive function.toString() serialization (self-contained)', async () => {
  // executeScript 是把函数源码序列化进页面；任何对模块作用域变量的引用都会 ReferenceError。
  const start = new Function('return (' + clipboardCaptureStart.toString() + ')')()
  const stop = new Function('return (' + clipboardCaptureStop.toString() + ')')()
  const win = { navigator: { clipboard: { writeText: () => Promise.resolve() } } }
  const doc = { execCommand: () => true, activeElement: null }
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.window = win
  globalThis.document = doc
  try {
    assert.equal(start().ok, true)
    await win.navigator.clipboard.writeText('serialized-ok')
    assert.equal(stop(), 'serialized-ok')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
})
