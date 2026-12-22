/**
 * 1.36.0 的自测：vue 的 pick 没命中时说明「只能读公开绑定」；call 返回 undefined/null 时
 * 明确「方法已执行，空返回 ≠ 失败」。情景来自 2026-12-22 查 MOM 工艺设定：setup() 里的
 * curNodeInfo 没 return，pick 读不到；editActivities() 没返回值，但弹窗其实已经打开。
 */
import os from 'node:os'
import { performAction } from '../lib/actions.js'
import { vueInspectPageFn } from '../lib/extra.js'

let fails = 0
const ok = (cond, name, extra) => {
  if (cond) console.log('  ok   ' + name)
  else { fails++; console.log('  FAIL ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')) }
}

const tab = { id: 7, title: '工艺设定', url: 'http://x/setting' }

console.log('1) 页面内函数：pick 未命中（setup 内部未 return 的闭包变量）')
const el = { tagName: 'DIV', id: 'app', className: 'app', offsetParent: {}, getClientRects: () => [{}] }
const inst = {
  uid: 2,
  type: { name: 'App', props: [], methods: {} },
  parent: null,
  subTree: null,
  exposed: {},
  proxy: { $data: {} },
  setupState: {
    activeTab: 'processIndicators',
    editActivities: async function () { return undefined },
    returnsNull: async function () { return null },
    returnsValue: async function () { return { opened: true } },
  },
}
el.__vueParentComponent = inst
el.__vue_app__ = { _instance: inst, _container: el }
globalThis.document = {
  querySelector(sel) { return sel === '#app' ? el : null },
  querySelectorAll() { return [] },
}

const pickResult = await vueInspectPageFn({ selector: '#app', pick: 'curNodeInfo' })
ok(pickResult.found === true && pickResult.name === 'App', '定位到 App 组件')
ok(pickResult.pickMissed === true && pickResult.pick === 'curNodeInfo', 'pick 确实未命中')
ok(pickResult.dataKeys.includes('activeTab') && !pickResult.dataKeys.includes('curNodeInfo'), 'dataKeys 不含闭包变量 curNodeInfo')
ok(!pickResult.picked, '没有把未公开的内部变量带出来')

console.log('2) 页面内函数：call 的 undefined / null / 有值 能区分')
const callUndef = await vueInspectPageFn({ selector: '#app', call: 'editActivities', args: [] })
ok(callUndef.callError === undefined && callUndef.callReturnedUndefined === true && callUndef.callReturnedNull === false, 'undefined 返回值标 callReturnedUndefined', callUndef)
const callNull = await vueInspectPageFn({ selector: '#app', call: 'returnsNull', args: [] })
ok(callNull.callReturnedUndefined === false && callNull.callReturnedNull === true, 'null 返回值标 callReturnedNull', callNull)
const callVal = await vueInspectPageFn({ selector: '#app', call: 'returnsValue', args: [] })
ok(callVal.callReturnedUndefined === false && callVal.callReturnedNull === false && callVal.callResult && callVal.callResult.opened === true, '有返回值时原样带回 callResult', callVal)
const callFail = await vueInspectPageFn({ selector: '#app', call: 'noSuchMethod', args: [] })
ok(/找不到方法/.test(callFail.callError || ''), '方法不存在时仍有 callError')

let vueValue = null
const bridge = {
  async call(action, params = {}) {
    if (action !== 'eval') throw Object.assign(new Error('unexpected action ' + action), { errorCode: 'TEST' })
    return { ok: true, tab, type: 'object', value: vueValue }
  },
}
const show = async (params = {}) => performAction(bridge, 'vue', { tabId: 7, ...params }, { root: os.tmpdir() })

console.log('3) 回执文案：pick 没命中讲清公开绑定与闭包变量')
{
  vueValue = pickResult
  const r = await show({ selector: '#app', pick: 'curNodeInfo' })
  ok(r.ok === true, 'vue 本身 ok')
  ok(/pick「curNodeInfo」没命中/.test(r.message), '仍明确说 pick 没命中')
  ok(/只能读取组件公开的 \$data \/ setupState \/ ctx 绑定/.test(r.message), '说明只读公开绑定', r.message)
  ok(/没有 return 的局部变量/.test(r.message) && /findKey/.test(r.message), '点明没有 return 的局部变量读不到，findKey 也一样', r.message)
  ok(!/字符串不会按下标取/.test(r.message), '不再出现与当前场景无关的旧提示')
}

console.log('4) 回执文案：call → undefined 标明已执行、无返回值 ≠ 失败')
{
  vueValue = callUndef
  const r = await show({ selector: '#app', call: 'editActivities' })
  ok(/→ undefined/.test(r.message), '打印 → undefined（不是 → null）', r.message.split('\n').find((l) => l.includes('call=')))
  ok(/方法已执行完/.test(r.message) && /无返回值 ≠ 失败/.test(r.message), '说明已执行、无返回值不等于失败', r.message)
  ok(/DOM \/ networkLog \/ dialog/.test(r.message), '告诉用页面状态验证副作用')
  ok(r.detail && r.detail.callReturnedUndefined === true, 'detail 保留 callReturnedUndefined')
}

console.log('5) 回执文案：call → null 与旧扩展兼容')
{
  vueValue = callNull
  let r = await show({ selector: '#app', call: 'returnsNull' })
  ok(/→ null（方法已执行；返回 null 不代表失败/.test(r.message), '真实 null 返回值标明「已执行、不代表失败」', r.message.split('\n').find((l) => l.includes('call=')))

  vueValue = { ...callNull }
  delete vueValue.callReturnedUndefined
  delete vueValue.callReturnedNull
  r = await show({ selector: '#app', call: 'returnsNull' })
  ok(/→ null/.test(r.message) && /旧扩展没标 undefined\/null/.test(r.message), '旧扩展无标记时也提示 null 不一定代表失败', r.message.split('\n').find((l) => l.includes('call=')))

  vueValue = callVal
  r = await show({ selector: '#app', call: 'returnsValue' })
  ok(/"opened": true/.test(r.message), '有返回值的 call 文案保持原样')
  ok(!/方法已执行；返回 null/.test(r.message), '有返回值时不加空返回说明')
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过')
process.exit(fails ? 1 : 0)
