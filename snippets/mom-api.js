// MOM / 通用后台「取数」基础 helper（页面内）
//
// 用法：
//   {"action":"eval","snippet":"mom-api"}                       // 建好 __post2 / __count2 / __probePage
//   {"action":"eval","code":"await __probePage('/bsm/html/x.html?ModuleCode=X')"}   // 看这个页面到底调了哪些接口
//   {"action":"eval","code":"await __count2('/api/v1/bsm/orderPlan/pageQuery','BSM_orderPlan')"}  // 总数 + 最早创建时间
//
// 前置：当前标签必须和业务系统同源且已登录（token 在 localStorage，默认找 m5_token/m5_tokenType，
// 找不到可以用 vars 传 {"tokenKey":"xxx","tokenTypeKey":"yyy"}）。
// 页面 F5 后 window 上的函数会没，重跑本片段即可。
(() => {
  // 占位符没被 vars 替换时还是字面量 `{{...}}`，据此判断走默认键名。
  const rawTokenKey = '{{tokenKey}}'
  const rawTypeKey = '{{tokenTypeKey}}'
  const tokenKey = rawTokenKey.startsWith('{{') ? 'm5_token' : rawTokenKey
  const typeKey = rawTypeKey.startsWith('{{') ? 'm5_tokenType' : rawTypeKey
  const tok = localStorage.getItem(tokenKey)
  const tt = localStorage.getItem(typeKey)
  if (!tok) return '未取到 ' + tokenKey + '：先确认这个标签已登录（同源 localStorage 共享）'

  // MOM 的接口除了 authorization，还要 moduleCode / X-Function-Code 才会过鉴权。
  window.__hdr2 = (moduleCode) => ({
    'Content-Type': 'application/json;charset=utf-8',
    authorization: tt ? tt + ' ' + tok : tok,
    moduleCode: moduleCode || '',
    'X-Function-Code': moduleCode || '',
    'X-Action-Code': 'default',
    language: 'zh-cn',
    platform: 'pc',
  })

  // 只收 POST：很多网关对 GET 直接 401（不是接口不存在）。
  window.__post2 = async (p, body, moduleCode) => {
    const url = p.startsWith('http') ? p : p.startsWith('/') ? p : '/' + p
    const r = await fetch(url, { method: 'POST', headers: __hdr2(moduleCode), body: JSON.stringify(body || {}) })
    const t = await r.text()
    try { return JSON.parse(t) } catch (e) { return { httpStatus: r.status, raw: t.slice(0, 120) } }
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const GENERIC = /v_bd_dict|v_bd_factory_tree|sm\/department|sm\/person|sm_postmanagement|querypageconfig|querybytype_code|weather|menutree|v_bd_tag|v_bd_factory_unit/i
  const isListApi = (a) => /pageQuery|\/query(\?|$)|\/Query(\?|$)|querypower|querydata|queryPage|allquery|all_query|list/i.test(a) && !GENERIC.test(a)

  // 页面「真实调了哪些接口」：把页面装进隐藏 iframe，读 performance 资源——比静态翻 JS 靠谱，
  // 也顺手拿到主表/子表两次列表请求。
  window.__probePage = async (url, waitMs) => {
    const ifr = document.createElement('iframe')
    ifr.style.cssText = 'position:fixed;left:-4000px;top:0;width:1500px;height:1000px;'
    document.body.appendChild(ifr)
    try {
      await new Promise((res) => {
        const to = setTimeout(res, 6000)
        ifr.onload = () => { clearTimeout(to); res() }
        ifr.src = url
      })
      await new Promise((r) => setTimeout(r, waitMs || 1800))
      let names = []
      try {
        names = ifr.contentWindow.performance.getEntriesByType('resource')
          .filter((e) => /xmlhttprequest|fetch|beacon/.test(e.initiatorType))
          .map((e) => e.name.replace(location.origin, ''))
      } catch (e) { names = [] }
      return [...new Set(names.filter((n) => /\/api\/v\d\//.test(n)))]
    } finally { ifr.remove() }
  }

  // 总数 + 最早创建时间。默认排序在多数 MOM 里是 createTime desc，所以「最后一页」就是最早那批，
  // 只翻 2 页就能拿到首条数据时间；orderSort 参数实测被后端忽略，别指望它。
  window.__count2 = async (ep, moduleCode, bodyExtra) => {
    const base = String(ep).split('#')[0]
    const url = base.startsWith('http') ? base : base.startsWith('/') ? base : '/' + base
    let r1
    try {
      r1 = await __post2(url, Object.assign({ pageIndex: 1, pageSize: 1, orderSort: '[]', conditions: '[]' }, bodyExtra || {}), moduleCode)
    } catch (e) { return { err: 'fetchfail' } }
    if (r1.code !== 0 || !r1.data || !Array.isArray(r1.data.datas)) return { err: (r1.msg || r1.raw || 'nodata').slice(0, 60) }
    const total = r1.data.total || 0
    let oldest = null
    if (total > 0) {
      const pageSize = 100
      const lastPage = Math.max(1, Math.ceil(total / pageSize))
      let rows = r1.data.datas
      if (lastPage > 1) {
        const r2 = await __post2(url, Object.assign({ pageIndex: lastPage, pageSize, orderSort: '[]', conditions: '[]' }, bodyExtra || {}), moduleCode)
        if (r2.code === 0 && r2.data && Array.isArray(r2.data.datas)) rows = r2.data.datas
      }
      const times = []
      for (const row of rows) {
        for (const k of ['createTime', 'create_time', 'createtime', 'createdTime', 'createDate']) {
          if (row && row[k]) {
            const v = String(row[k])
            if (/^\d{4}-\d{2}-\d{2}/.test(v) && !/^(0001|1900)/.test(v)) times.push(v)
          }
        }
      }
      times.sort()
      oldest = times[0] || null
    }
    return { total, oldest }
  }

  window.__pickListApi = (apis, code) => {
    const list = (apis || []).filter(isListApi)
    const ccode = norm(String(code || '').replace(/^[A-Za-z]+_/, ''))
    const hit = list.find((a) => ccode && norm(a).includes(ccode))
    return hit || list[list.length - 1] || ''
  }

  return 'ok: __post2 / __count2 / __probePage / __pickListApi ready'
})()
