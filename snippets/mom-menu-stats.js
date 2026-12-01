// 按「菜单编码」批量取数：一个菜单 → 真实列表接口 → 总数 + 最早创建时间
//
// 前置：先跑 {"action":"eval","snippet":"mom-api"}（本片段用它的 __post2 / __probePage / __count2 / __pickListApi）。
//
// 用法 A（单个菜单，先建好函数）：
//   {"action":"eval","snippet":"mom-menu-stats"}
//   {"action":"eval","code":"await __menuData('BSM_orderPlan','订单计划','/bsm/html/product-manage/order-plan.html?ModuleCode=BSM_orderPlan')"}
// 用法 B（批量续跑，长任务别塞进一条命令）：
//   {"action":"eval","code":"localStorage.setItem('__all', JSON.stringify(['A','B','C']))"}   // 待跑菜单编码
//   {"action":"eval","snippet":"mom-menu-stats","vars":{"n":"20"}}      // 每次跑 20 个，cursor 自己往前走
//   {"action":"eval","code":"JSON.parse(localStorage.getItem('__mdc2'))"}  // 结果 {code:{title,ep,total,oldest}}
//
// 为什么分批：单条命令 90 秒看门狗一到就放弃（timeoutMs 写多大都没用），一个菜单约 2~3 秒，
// 20 个一批刚好；每批结果先写 localStorage，超时也不丢，重跑从 cursor 续上。
(async () => {
  // 单个菜单：探测它真实调的接口 → 挑主列表接口 → 取总数/最早时间
  window.__menuData = async (code, title, link) => {
    const pageUrl = location.origin + String(link).split('?')[0] + '?ModuleCode=' + code
    const apis = await __probePage(pageUrl)
    const ep = __pickListApi(apis, code)
    if (!ep) return { code, title, ep: '', total: null, oldest: null, apis: apis.length }
    const r = await __count2(ep, code)
    return { code, title, ep, total: r.err ? null : r.total, oldest: r.err ? null : r.oldest, err: r.err || undefined, apis: apis.length }
  }

  const ALL = JSON.parse(localStorage.getItem('__all') || '[]')
  const rawN = '{{n}}'
  const N = Number(rawN.startsWith('{{') ? 20 : rawN) || 20
  if (!ALL.length) return 'ok: __menuData ready（要批量就先往 localStorage.__all 放菜单编码数组）'

  const tree = await __post2('/api/v1/sm/menutree/menu_role_tree', {})
  const byCode = {}
  for (const x of tree.data.datas) byCode[x.code] = x
  const store = JSON.parse(localStorage.getItem('__mdc2') || '{}')
  const start = parseInt(localStorage.getItem('__cursor') || '0', 10)
  if (start >= ALL.length) {
    return {
      cursor: start,
      total: ALL.length,
      done: Object.keys(store).length,
      hint: '已经是最后一批了。要重跑：localStorage.setItem("__cursor","0")（结果仍在 __mdc2 里）',
    }
  }
  const batch = ALL.slice(start, start + N)
  const bad = []
  for (const c of batch) {
    const nd = byCode[c]
    if (!nd || !nd.link) { bad.push(c + '(无链接)'); continue }
    const r = await window.__menuData(c, nd.title, nd.link)
    store[c] = { title: nd.title, ep: r.ep, total: r.total, oldest: r.oldest || '', err: r.err }
    if (!r.ep) bad.push(c + '(无列表接口)')
  }
  localStorage.setItem('__mdc2', JSON.stringify(store))
  localStorage.setItem('__cursor', String(start + batch.length))
  return { start, done: Object.keys(store).length, total: ALL.length, bad }
})()
