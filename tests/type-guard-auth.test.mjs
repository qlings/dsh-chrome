// 2026-12-23: authFrom 不再把 TAB_NOT_FOUND 等定位错误吞成“token 为空”；
// type 的 value/text 写错时提前报 BAD_ARGS，避免把输入框清空。
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-chrome-auth-type-'))
const { performAction } = await import('../lib/actions.js')

let fails = 0
const ok = (cond, name, extra) => {
  if (cond) console.log('  ok   ' + name)
  else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' → ' + extra : '')) }
}

console.log('1) authFrom: eval 的 TAB_NOT_FOUND 不能被报成“取不到令牌”')
{
  const bridge = {
    async call(action) {
      if (action === 'eval') {
        const e = new Error('显式指定的 tabId 不存在（多半已关掉）')
        e.errorCode = 'TAB_NOT_FOUND'
        throw e
      }
      throw new Error('unexpected action ' + action)
    },
  }
  const r = await performAction(bridge, 'fetch', { url: '/api', authFrom: { key: 'm5_token' } }, { root })
  ok(r.ok === false, '仍返回失败', JSON.stringify(r).slice(0, 200))
  ok(r.detail && r.detail.errorCode === 'TAB_NOT_FOUND', 'errorCode 保留 TAB_NOT_FOUND', JSON.stringify(r.detail))
  ok(/TAB_NOT_FOUND/.test(r.message) && !/取不到令牌/.test(r.message), '报错不再说成令牌为空', r.message)
}

console.log('2) authFrom: eval 返回 ok:false 时保留原始错误码')
{
  const bridge = {
    async call(action) {
      if (action === 'eval') return { ok: false, errorCode: 'EVAL_CSP_BLOCKED', error: 'CSP 阻挡了 eval' }
      throw new Error('unexpected action ' + action)
    },
  }
  const r = await performAction(bridge, 'fetch', { url: '/api', authFrom: { key: 'm5_token' } }, { root })
  ok(r.ok === false && r.detail && r.detail.errorCode === 'EVAL_CSP_BLOCKED', '保留 EVAL_CSP_BLOCKED', r.message)
}

console.log('3) authFrom: 正常 token 仍然加 authorization 头')
{
  const seen = []
  const bridge = {
    async call(action, params) {
      if (action === 'eval') return { ok: true, value: JSON.stringify({ t: 'TOK', ty: 'Bearer' }) }
      if (action === 'fetch') {
        seen.push(params)
        return { ok: true, url: 'https://x/api', status: 200, statusText: 'OK', length: 2, body: '{}', tab: { id: 7, title: 'x', url: 'https://x/' }, ms: 1 }
      }
      throw new Error('unexpected action ' + action)
    },
  }
  const r = await performAction(bridge, 'fetch', { url: '/api', method: 'POST', authFrom: { key: 'm5_token' } }, { root })
  ok(r.ok === true, '请求成功', r.message)
  ok(seen.length === 1 && seen[0].headers.authorization === 'Bearer TOK', 'authorization 头正常', JSON.stringify(seen[0] && seen[0].headers))
}

console.log('4) type: 传了 text 没传 value 时报 BAD_ARGS，且不调用扩展')
{
  let called = false
  const bridge = { async call() { called = true; throw new Error('should not be called') } }
  const r = await performAction(bridge, 'type', { ref: 'e2', text: 'SA01261217103' }, { root })
  ok(r.ok === false && r.errorCode === 'BAD_ARGS', '返回 BAD_ARGS', JSON.stringify(r))
  ok(/value/.test(r.message) && /不是 text/.test(r.message), '提示 value 不是 text', r.message)
  ok(called === false, '没有把空值发给扩展')
}

console.log('5) type: 正常传 value 时仍走扩展')
{
  let paramsSeen = null
  const bridge = {
    async call(action, params) {
      paramsSeen = { action, params }
      return { ok: true, filled: { tag: 'input' }, value: 'SA', verified: true, tab: { id: 7, title: 'x', url: 'https://x/' } }
    },
  }
  const r = await performAction(bridge, 'type', { ref: 'e2', value: 'SA', verify: true }, { root })
  ok(r.ok === true, '正常返回', r.message)
  ok(paramsSeen && paramsSeen.action === 'type' && paramsSeen.params.value === 'SA', 'value 原样传给扩展')
}

if (fails) {
  console.log('\n' + fails + ' 项失败')
  process.exitCode = 1
} else {
  console.log('\n全部通过')
}
