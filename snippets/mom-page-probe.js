// MOM 业务页「现状体检」：一次调用回答四个问题
//   1) 这个页面现在带哪些 URL 参数、框架认哪个（window.PAGECODE = GetQueryString('ModuleCode')）
//   2) 它实际调了哪些业务接口（/api/v1/...，来自 performance，不需要等 networkLog）
//   3) 它的 page.js 到底读不读 URL 参数（GetQueryString / URLSearchParams / location.search）
//   4) 它是不是 Vue 应用、根组件叫什么
//
// 用法：
//   {"action":"eval","snippet":"mom-page-probe"}
//   {"action":"eval","snippet":"mom-page-probe","vars":{"maxModule":3}}   // 最多追几个子模块，默认 3
//
// 只读：只发同源 GET 取静态 JS，不碰任何业务接口。
// 页面 F5 后重跑一次即可。判读方法见 references/mom-backend.md §5.2。
(async () => {
  const rawMax = '{{maxModule}}'
  const maxModule = rawMax.startsWith('{{') ? 3 : Math.max(1, Math.min(8, Number(rawMax) || 3))

  const params = {}
  new URLSearchParams(location.search).forEach((v, k) => { params[k] = v })

  // 根组件名：只在能拿到 __vue_app__ 时取，别做 vnode 深挖（那是 vue 动作的活）
  let app = null
  try {
    const host = document.querySelector('#app') || document.body
    const inst = host && host.__vue_app__ && (host.__vue_app__._instance || (host.__vue_app__._container && host.__vue_app__._container._vnode && host.__vue_app__._container._vnode.component))
    const t = (inst && inst.type) || {}
    app = inst ? { found: true, name: t.name || t.__name || '(匿名)' } : { found: false }
  } catch (e) { app = { found: false, error: String((e && e.message) || e) } }

  // 页面自身调过的接口（去重 + 记次数）；performance 只给 URL，没有 method
  const apis = []
  try {
    const seen = new Map()
    for (const e of performance.getEntriesByType('resource')) {
      const u = String(e.name || '')
      if (!/\/api\/v\d+\//.test(u)) continue
      const hit = seen.get(u) || { url: u, n: 0, ms: 0 }
      hit.n++
      hit.ms = Math.round(e.duration || 0)
      seen.set(u, hit)
    }
    seen.forEach((v) => apis.push(v))
    apis.sort((a, b) => b.n - a.n)
  } catch (e) { /* 忽略 */ }

  // 找 main.js（页面入口），再顺着它的相对 import 追 page.js 一类子模块，搜 URL 参数读取
  const abs = (u) => new URL(u, location.href).href
  const scripts = [...document.scripts].map((s) => s.src).filter(Boolean)
  const mainUrl = scripts.find((s) => /\/main\.js(\?|$)/.test(s)) || ''
  const urlParamReaders = { scanned: [], hits: [] }
  const fetchText = async (u) => {
    try {
      const r = await fetch(u, { credentials: 'same-origin' })
      if (!r.ok) return ''
      return await r.text()
    } catch (e) { return '' }
  }
  if (mainUrl) {
    const mainText = await fetchText(mainUrl)
    urlParamReaders.scanned.push(mainUrl)
    const scan = (file, text) => {
      const re = /(GetQueryString\s*\(|URLSearchParams|location\.search|window\.location\.href)/g
      let m
      while ((m = re.exec(text))) {
        const at = m.index
        urlParamReaders.hits.push({
          file,
          at,
          key: m[1],
          ctx: String(text).slice(Math.max(0, at - 120), Math.min(text.length, at + 160)).replace(/\s+/g, ' '),
        })
      }
    }
    scan(mainUrl, mainText)
    // main.js 里的相对 import：'./page.js' / './components/x.js'
    const rels = []
    const reImp = /from\s+['"](\.[^'"]+)['"]/g
    let mm
    while ((mm = reImp.exec(mainText))) {
      const u = abs(new URL(mm[1], mainUrl).href)
      if (!rels.includes(u)) rels.push(u)
    }
    for (const u of rels.slice(0, maxModule)) {
      const t = await fetchText(u)
      if (!t) continue
      urlParamReaders.scanned.push(u)
      scan(u, t)
    }
  }

  return {
    href: location.href,
    title: document.title,
    pageCode: (typeof window.PAGECODE !== 'undefined' ? window.PAGECODE : null),
    params,
    moduleCode: params.ModuleCode || null,
    app,
    mainJs: mainUrl || '(没找到 /main.js，可能不是这套前端)',
    scripts: scripts.slice(0, 15),
    apis: apis.slice(0, 40),
    urlParams: urlParamReaders,
  }
})()
