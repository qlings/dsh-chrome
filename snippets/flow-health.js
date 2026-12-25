/**
 * flow-health.js — Node-RED / ESB 流程体检（只读，不改流程、不保存）
 *
 * 用法（先 frames 找到 Node-RED/ESB 设计器的 frameId）：
 *   {"action":"eval","frame":<flow帧>,"tabId":<tab>,"snippet":"flow-health"}
 *
 * 返回对象：
 *   { ok, summary, tabs, httpIns, findings, functionsTop, versionHits,
 *     daprHttpRequests,
 *     exportCheck:{ok,nodeCount,linkCount,missingWires,nodeWiresStale,exportPayloadChars,exportPayloadBytes,exportError},
 *     viewport, envRefs, unresolvedEnvRefs, sensitiveDebug,
 *     versionCheck:{client,server,ok,error?}, pageVsServer:{checked,...} }
 *
 * 检查：重复 http in、备份/弃用 tab 仍有入口、wires 目标缺失/跨 tab、
 *       createCompleteNodeSet 导出后 wires 是否与视觉连线一致、http in 无出口、
 *       http response 无入口、空函数/多输出无 return、版本相关函数行号、
 *       活动流程全部在视口外、env.get 未在流程 env 声明、debug 接在敏感上游、
 *       http request 带 Dapr 头但 URL 不是 :3500（疑似直连应用端口 → 401 未授权）、
 *       路径式 invoke 又带 dapr-app-id / app-id 与 /api/v1/<模块>/ 不匹配、
 *       RED.nodes.version() 与 GET /flow/flows.rev 不一致（页面 rev 过期）、
 *       node.wires 与 createCompleteNodeSet() 不一致、导出体积、
 *       页面快照比服务端少节点/多节点/字段变化（保存是全量覆盖，少节点可能被删）。
 * 不打印 headers 的值；只统计凭据类头数量。
 */
(async () => {
  if (typeof RED === 'undefined' || !RED.nodes) {
    return { ok: false, error: '未找到 RED：请在 Node-RED/ESB 的 /flow/ 设计器 frame 里执行' };
  }
  const BACKUP = /(弃用|备份|旧版|旧的|已废弃|deprecated|backup|old(?:[_\-\s]|$))/i;
  const VERSION_KEY = /parseVersion|bomVersion|erpVersion/i;
  const SECRET_KEY = /(token|authorization|password|secret|api[-_]?key|cookie)/i;

  const tabs = [];
  try { RED.nodes.eachWorkspace(w => tabs.push(w)); } catch (e) {}
  if (!tabs.length) {
    try { tabs.push(...RED.nodes.filterNodes({ type: 'tab' })); } catch (e) {}
  }
  const all = [];
  try { RED.nodes.eachNode(n => all.push(n)); } catch (e) {}
  if (!all.length) {
    try { all.push(...RED.nodes.filterNodes({})); } catch (e) {}
  }
  const byId = {};
  for (const n of all) if (n.id) byId[n.id] = n;
  const tabLabel = id => {
    const t = tabs.find(x => x.id === id);
    return t ? (t.label || t.id) : (id || '(无 z)');
  };
  const findings = [];
  const add = (level, code, msg) => findings.push({ level, code, msg });

  let exported = null;
  let exportError = null;
  try { exported = RED.nodes.createCompleteNodeSet(); } catch (e) { exportError = String(e && e.message || e); }
  const exp = Array.isArray(exported) ? exported : all;
  const expById = {};
  for (const n of exp) if (n.id) expById[n.id] = n;

  let links = [];
  try { links = RED.nodes.filterLinks({}); } catch (e) {}
  const allIds = new Set(all.map(n => n.id));
  links = links.filter(l => l && l.source && l.target && allIds.has(l.source.id) && allIds.has(l.target.id));

  // ---------- tabs ----------
  const tabRows = [];
  for (const t of tabs) {
    const ns = all.filter(n => n.z === t.id);
    const hins = ns.filter(n => n.type === 'http in');
    const funcs = ns.filter(n => n.type === 'function');
    const backupLike = BACKUP.test(String(t.label || ''));
    const xs = ns.map(n => n.x).filter(isinstanceNum);
    const ys = ns.map(n => n.y).filter(isinstanceNum);
    const coordBounds = xs.length && ys.length
      ? { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
      : null;
    tabRows.push({
      id: t.id, label: t.label || '', type: t.type || 'tab', disabled: !!t.disabled,
      nodes: ns.length, httpIn: hins.length, functions: funcs.length,
      debugs: ns.filter(n => n.type === 'debug').length, backupLike, coordBounds
    });
    if (coordBounds && coordBounds.minX > 2000 && coordBounds.minY > 2000) {
      add('WARN', 'offset_coordinates',
        'tab「' + (t.label || t.id) + '」坐标离群（x=' + coordBounds.minX + '～' + coordBounds.maxX +
        '，y=' + coordBounds.minY + '～' + coordBounds.maxY + '）：可能是整图导入叠加的视口偏移，重开可能显示空白');
    }
    if (backupLike && hins.length) {
      add('WARN', 'backup_http_in',
        'tab「' + (t.label || t.id) + '」像备份/弃用流程，但仍有 http in：' +
        hins.map(n => ((n.method || '?').toUpperCase()) + ' ' + (n.url || '')).join(', '));
    }
  }

  // ---------- http in ----------
  const httpIns = [];
  const groups = new Map();
  for (const n of all) {
    if (n.type !== 'http in') continue;
    const method = String(n.method || '').toUpperCase();
    const url = String(n.url || '');
    const ex = expById[n.id] || n;
    const outs = (ex.wires || []).reduce((a, x) => a + (Array.isArray(x) ? x.length : 0), 0);
    httpIns.push({ tab: tabLabel(n.z), method, url, name: n.name || '', outgoing: outs });
    const k = method + ' ' + url;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(n);
    if (!url) add('WARN', 'http_in_empty_url', 'tab「' + tabLabel(n.z) + '」的 http in「' + (n.name || n.id) + '」url 为空');
    if (outs === 0) add('WARN', 'http_in_no_out', 'tab「' + tabLabel(n.z) + '」的 http in「' + (n.name || n.id) + '」' + method + ' ' + url + ' 没有出口');
  }
  for (const [k, arr] of groups) {
    if (arr.length > 1) {
      add('P0', 'duplicate_http_in', '同一入口 ' + k + ' 出现在 ' + arr.length + ' 个地方：' +
        arr.map(n => '「' + tabLabel(n.z) + '」').join(', '));
    }
  }

  // ---------- Dapr 内部调用入口（2026-12-25）----------
  // 本环境 32 个内部调用走 http://127.0.0.1:3500 + dapr-api-token/dapr-app-id；
  // 唯一那个 http://<host>:9910/... 会回 401 {"code":401,"msg":"未授权"}。
  const daprHttpRequests = [];
  const DAPR_EXPECT_APP = { bsm: 'mom-bsm-svc', inv: 'mom-inventory-svc' };
  for (const n of all) {
    if (n.type !== 'http request') continue;
    const hs = Array.isArray(n.headers) ? n.headers : [];
    const hmap = {};
    for (const h of hs) {
      if (h) hmap[String(h.keyValue || h.key || '').toLowerCase()] = String(h.valueValue != null ? h.valueValue : (h.value || ''));
    }
    const hasToken = !!hmap['dapr-api-token'];
    const appId = hmap['dapr-app-id'] || '';
    if (!hasToken && !appId) continue;
    const url = String(n.url || '');
    const where = 'tab「' + tabLabel(n.z) + '」的「' + (n.name || n.id) + '」';
    const isInvoke = /\/v1\.0\/invoke\//.test(url);
    const hostM = url.match(/^https?:\/\/([^/]+)/i);
    const hostPort = hostM ? hostM[1] : '';
    const portM = hostPort.match(/:(\d+)$/);
    const port = portM ? portM[1] : (hostM ? (/^https:/i.test(url) ? '443' : '80') : '');
    if (hasToken || appId) {
      if (port && port !== '3500') {
        add('WARN', 'dapr_url_non_3500',
          where + '带着 dapr 头却调用 ' + url.slice(0, 120) + '（端口 ' + port + '），不是 :3500 Dapr 入口；' +
          '直连应用端口（如 bsm 的 :9910）会回 401 未授权。改用 http://127.0.0.1:3500 同路径并保留 dapr 头，' +
          '或 /v1.0/invoke/<app-id>/method/<path>');
      }
      if (isInvoke && appId) {
        add('WARN', 'dapr_invoke_with_appid',
          where + '用路径式 /v1.0/invoke/...，又带了 dapr-app-id 头；两种写法叠加实测 404，去掉 dapr-app-id 只留 dapr-api-token');
      }
      const pm = url.match(/\/api\/v1\/([^/]+)\//);
      const expectApp = pm && DAPR_EXPECT_APP[String(pm[1]).toLowerCase()];
      if (expectApp && appId && appId !== expectApp) {
        add('WARN', 'dapr_appid_mismatch',
          where + '的 dapr-app-id=' + appId + '，但路径 /api/v1/' + pm[1] + '/ 预期 ' + expectApp);
      }
    }
    daprHttpRequests.push({
      tab: tabLabel(n.z), node: n.name || n.id, url: url.slice(0, 200), appId,
      hasDaprToken: hasToken, via: isInvoke ? 'path-invoke' : 'header-routing',
    });
  }

  // ---------- exported wires ----------
  const missingWires = [];
  const incoming = {};
  for (const n of exp) {
    if (!n || !n.z) continue;
    const wires = n.wires || [];
    if (isinstanceNum(n.outputs) && Array.isArray(wires) && wires.length !== n.outputs) {
      add('WARN', 'wires_outputs_len', '节点「' + (n.name || n.id) + '」outputs=' + n.outputs + '，但 wires 长度=' + wires.length);
    }
    if (!Array.isArray(wires)) continue;
    for (let p = 0; p < wires.length; p++) {
      const targets = wires[p];
      if (!Array.isArray(targets)) continue;
      for (const tid of targets) {
        incoming[tid] = (incoming[tid] || 0) + 1;
        const tn = byId[tid];
        if (!tn) add('P0', 'wire_target_missing', '节点「' + (n.name || n.id) + '」出口 ' + p + ' 指向不存在的节点 ' + tid);
        else if (tn.z !== n.z) add('WARN', 'wire_cross_tab', '节点「' + (n.name || n.id) + '」→「' + (tn.name || tid) + '」跨 tab');
      }
    }
  }
  for (const n of all) {
    if (n.type === 'http response' && !incoming[n.id]) {
      add('WARN', 'http_response_no_in', 'http response「' + (n.name || n.id) + '」没有入口');
    }
  }

  // 视觉连线是否在导出 wires 里（node-red-flow-edit 的经典坑）
  for (const l of links) {
    const sn = expById[l.source.id];
    const p = l.sourcePort || 0;
    if (!sn || !Array.isArray(sn.wires) || !Array.isArray(sn.wires[p]) || !sn.wires[p].includes(l.target.id)) {
      missingWires.push((l.source && (l.source.name || l.source.id)) + '[' + p + '] -> ' +
        (l.target && (l.target.name || l.target.id)) + ' 不在导出 wires 中');
    }
  }
  if (missingWires.length) add('P0', 'visual_link_not_exported', '有视觉连线不在 createCompleteNodeSet 导出 wires 中：' + missingWires.length + ' 条');
  if (exportError) add('WARN', 'export_error', 'createCompleteNodeSet 失败：' + exportError);

  // createCompleteNodeSet 是从 links 重建的，可能和节点自身的 wires 不一致：
  // 本次删掉 S01 后 S00.wires 仍指向旧 id、新增 PG 节点后 node.wires 为空。
  const nodeWiresStale = [];
  for (const en of exp) {
    const live = byId[en.id];
    if (!live) continue;
    // 本实例 reload 后 RED.nodes.node(id).wires 常态就是 undefined（导出 wires 由链接重建）。
    // 只有肉眼可见已经设过 wires 值的节点才比较，避免把正常加载态全报一遍。
    if (live.wires === undefined || live.wires === null) continue;
    let same = true;
    try { same = JSON.stringify(live.wires || []) === JSON.stringify(en.wires || []); } catch (e) { same = false; }
    if (!same) nodeWiresStale.push({ id: en.id, node: en.name || en.id, tab: tabLabel(en.z) });
  }
  if (nodeWiresStale.length) {
    add('WARN', 'node_wires_stale',
      '有 ' + nodeWiresStale.length + ' 个节点的 node.wires 有值但与 createCompleteNodeSet 导出不一致：' +
      nodeWiresStale.slice(0, 5).map(x => '「' + x.node + '」').join(', ') +
      '。按 node-red-flow-edit §3.4 用导出 wires 回填 node.wires，重新 redraw(true,true) 后再继续');
  }
  let exportPayloadChars = null;
  let exportPayloadBytes = null;
  try {
    const js = JSON.stringify(exported || []);
    exportPayloadChars = js.length;
    if (typeof TextEncoder !== 'undefined') exportPayloadBytes = new TextEncoder().encode(js).length;
  } catch (e) {}

  // ---------- functions ----------
  const funcs = all.filter(n => n.type === 'function');
  const top = [];
  const versionHits = [];
  for (const n of funcs) {
    const code = String(n.func || '');
    const outs = n.outputs || 0;
    top.push({ tab: tabLabel(n.z), name: n.name || '', len: code.length, outputs: outs });
    if (!code.trim()) add('WARN', 'empty_function', 'function「' + (n.name || n.id) + '」是空函数');
    if (outs && code.indexOf('return') < 0) add('WARN', 'function_no_return', 'function「' + (n.name || n.id) + '」outputs=' + outs + ' 但代码里没有 return');
    if (VERSION_KEY.test(code)) {
      const lines = [];
      code.split(/\r?\n/).forEach((line, i) => { if (VERSION_KEY.test(line)) lines.push(i + 1); });
      versionHits.push({ tab: tabLabel(n.z), name: n.name || '', lines: lines.slice(0, 20) });
    }
  }
  top.sort((a, b) => b.len - a.len);

  // ---------- secrets: count only ----------
  let secretCount = 0;
  for (const n of all) {
    if (n.type !== 'http request') continue;
    const hs = Array.isArray(n.headers) ? n.headers : [];
    for (const h of hs) {
      if (h && SECRET_KEY.test(String(h.keyValue || h.key || '')) && (h.valueValue || h.value)) secretCount++;
    }
  }

  let dirty = null;
  try { dirty = RED.nodes.dirty(); } catch (e) {}
  let active = null;
  try { active = RED.workspaces.active(); } catch (e) {}

  // ---------- active flow viewport (read-only DOM measurement) ----------
  const activeNodes = active == null ? [] : all.filter(n => n.z === active);
  const activeTab = active == null ? null : tabs.find(t => t.id === active);
  let scale = null;
  let scroll = null;
  let chartRect = null;
  let renderedCount = 0;
  let visibleCount = 0;
  try { scale = RED.view.scale(); } catch (e) {}
  try { scroll = RED.view.scroll(); } catch (e) {}
  try {
    if (typeof document !== 'undefined') {
      const chartEl = document.querySelector('#red-ui-workspace-chart');
      if (chartEl && chartEl.getBoundingClientRect) {
        const cr = chartEl.getBoundingClientRect();
        if (cr.width > 0 && cr.height > 0) {
          chartRect = { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom };
        }
      }
      if (chartRect) {
        for (const n of activeNodes) {
          const el = document.getElementById(n.id);
          if (!el || !el.getBoundingClientRect) continue;
          renderedCount++;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && r.right > chartRect.left && r.left < chartRect.right &&
              r.bottom > chartRect.top && r.top < chartRect.bottom) visibleCount++;
        }
      }
    }
  } catch (e) {}
  if (activeNodes.length && renderedCount > 0 && visibleCount === 0 && chartRect) {
    add('P0', 'active_flow_offscreen',
      '当前流程有 ' + activeNodes.length + ' 个节点，但没有任何节点落在可见画布内；若重开空白先查坐标而不是重导。' +
      ' scroll=' + JSON.stringify(scroll) + ' scale=' + scale);
  }

  // ---------- active flow env.get references (names only, never values) ----------
  const ENV_REF_RE = /env\.get\(\s*["']([^"']+)["']/g;
  const envRefs = [];
  for (const n of activeNodes) {
    if (n.type !== 'function') continue;
    const vars = [...new Set([...String(n.func || '').matchAll(ENV_REF_RE)].map(m => m[1]))];
    if (vars.length) envRefs.push({ node: n.name || n.id, vars });
  }
  const allEnvRefs = [...new Set(envRefs.flatMap(x => x.vars))].sort();
  let flowEnvNames = [];
  try {
    const env = activeTab && Array.isArray(activeTab.env) ? activeTab.env : [];
    flowEnvNames = env.map(x => x && x.name).filter(Boolean);
  } catch (e) {}
  const unresolvedEnvRefs = allEnvRefs.filter(x => !flowEnvNames.includes(x));
  if (unresolvedEnvRefs.length) {
    add('WARN', 'env_ref_not_in_flow',
      '当前流程函数 env.get 引用了未在流程 env 中声明的变量：' + unresolvedEnvRefs.join(', ') +
      '。若 Node-RED 进程环境也未注入，运行时会取不到值（导入节点不会带环境变量）');
  }

  // ---------- sensitive debug taps (raw auth/token upstream -> debug) ----------
  const SENSITIVE_NAME_RE = /OAuth2|\bLogin\b|GetAuthorizeCode|access[_-]?token|refresh[_-]?token|\btoken\b|secret|password/i;
  const sensitiveDebug = [];
  const seenSensitiveDebug = new Set();
  for (const l of links) {
    if (!l || !l.source || !l.target) continue;
    const t = byId[l.target.id];
    const s = byId[l.source.id];
    if (!t || !s || t.type !== 'debug' || t.z !== active) continue;
    let risky = false;
    if (s.type === 'http request') {
      risky = SENSITIVE_NAME_RE.test(String(s.name || '') + ' ' + String(s.url || ''));
    } else if (s.type === 'function') {
      risky = SENSITIVE_NAME_RE.test(String(s.func || ''));
    }
    if (risky && !seenSensitiveDebug.has(t.id)) {
      seenSensitiveDebug.add(t.id);
      sensitiveDebug.push({ node: t.name || t.id, from: s.name || s.id });
    }
  }
  if (sensitiveDebug.length) {
    add('WARN', 'sensitive_debug',
      '活动 debug 接在认证/Token 等敏感上游：' + sensitiveDebug.map(x => '「' + x.node + '」←「' + x.from + '」').join(', ') +
      '。调试原始响应会显示 Token/密钥，排查后移除或改接脱敏摘要');
  }

  // ---------- 页面 rev 是否过期 + 页面快照/服务端全量差异（只读 GET /flow/flows） ----------
  let versionCheck = null;
  let serverFlowList = null;
  try {
    if (typeof window !== 'undefined' && typeof fetch === 'function' && typeof RED.nodes.version === 'function') {
      const client = RED.nodes.version();
      const res = await fetch('/flow/flows?_=' + Date.now(), { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error('GET /flow/flows HTTP ' + res.status);
      const body = await res.json();
      const server = body && body.rev != null ? String(body.rev) : null;
      if (body && Array.isArray(body.flows)) serverFlowList = body.flows;
      versionCheck = { client: client == null ? null : String(client), server, ok: !!(client && server && String(client) === server) };
      if (client && server && String(client) !== server) {
        add('P0', 'stale_revision',
          '页面 RED.nodes.version() 与服务器 GET /flow/flows 的 rev 不一致（页面 ' + String(client).slice(0, 12) +
          '… / 服务器 ' + server.slice(0, 12) + '…）：先从接口列表重新打开设计器拿新 rev，再保存；别拿旧页面硬点保存');
      }
    } else {
      versionCheck = { skipped: true };
    }
  } catch (e) {
    versionCheck = { skipped: false, error: String(e && e.message || e) };
    add('WARN', 'version_check_failed', '未能读取 GET /flow/flows 校验页面 rev：' + versionCheck.error);
  }

  // 保存会把编辑器的全量快照整体 POST 到 /flow/flows，不是只提交当前 tab。
  // rev 相等也不代表页面节点齐全：本次实卡页面 696 条、服务端 700 条，当前接口
  // 在页面里被清空但 dirty=true，直接保存会删掉服务端那 4 个节点。
  let pageVsServer = null;
  try {
    if (Array.isArray(serverFlowList) && Array.isArray(exported)) {
      const serverById = {};
      for (const sn of serverFlowList) if (sn && sn.id) serverById[sn.id] = sn;
      const missingOnPage = [];
      const changedOnPage = [];
      for (const sn of serverFlowList) {
        if (!sn || !sn.id) continue;
        const pn = expById[sn.id];
        if (!pn) {
          missingOnPage.push({ id: sn.id, type: sn.type || '', name: sn.name || sn.label || '', z: sn.z || null, tab: tabLabel(sn.z) });
        } else {
          let same = false;
          try { same = canonicalValue(pn) === canonicalValue(sn); } catch (e) { same = false; }
          if (!same) changedOnPage.push({ id: sn.id, type: sn.type || '', name: pn.name || sn.name || pn.label || sn.label || '', z: sn.z || null, tab: tabLabel(sn.z) });
        }
      }
      const extraOnPage = [];
      for (const pn of exp) {
        if (!pn || !pn.id) continue;
        if (!serverById[pn.id]) extraOnPage.push({ id: pn.id, type: pn.type || '', name: pn.name || pn.label || '', z: pn.z || null, tab: tabLabel(pn.z) });
      }
      const groupMap = new Map();
      const groupOf = (ws) => {
        const k = ws || '(config)';
        if (!groupMap.has(k)) {
          groupMap.set(k, {
            id: ws || null, label: ws ? tabLabel(ws) : '(全局/配置/页签)',
            serverNodes: 0, pageNodes: 0, missingOnPage: 0, extraOnPage: 0, changed: 0
          });
        }
        return groupMap.get(k);
      };
      for (const sn of serverFlowList) if (sn && sn.id) groupOf(sn.z).serverNodes++;
      for (const pn of exp) if (pn && pn.id) groupOf(pn.z).pageNodes++;
      for (const x of missingOnPage) groupOf(x.z).missingOnPage++;
      for (const x of extraOnPage) groupOf(x.z).extraOnPage++;
      for (const x of changedOnPage) groupOf(x.z).changed++;
      const groups = [...groupMap.values()].filter(g => g.missingOnPage || g.extraOnPage || g.changed);
      const activeGroup = active == null ? null : groupMap.get(active);
      pageVsServer = {
        checked: true,
        serverTotal: serverFlowList.length,
        pageTotal: exp.length,
        missingOnPageCount: missingOnPage.length,
        extraOnPageCount: extraOnPage.length,
        changedCount: changedOnPage.length,
        missingOnPage: missingOnPage.slice(0, 50),
        extraOnPage: extraOnPage.slice(0, 50),
        changed: changedOnPage.slice(0, 50),
        missingOnPageTruncated: missingOnPage.length > 50,
        extraOnPageTruncated: extraOnPage.length > 50,
        changedTruncated: changedOnPage.length > 50,
        activeWorkspace: activeGroup ? {
          id: active, label: activeGroup.label, serverNodes: activeGroup.serverNodes,
          pageNodes: activeGroup.pageNodes, missingOnPage: activeGroup.missingOnPage,
          extraOnPage: activeGroup.extraOnPage, changed: activeGroup.changed
        } : null,
        groups
      };
      if (missingOnPage.length) {
        const names = missingOnPage.slice(0, 5).map(x =>
          '「' + (x.name || x.id) + '」(' + (x.type || '?') + '/' + x.tab + ')').join('、');
        add('P0', 'dangerous_deletions',
          '页面快照比服务端少 ' + missingOnPage.length + ' 条记录（' + names +
          (missingOnPage.length > 5 ? ' 等' : '') + '）。保存提交的是全量 flows，成功保存会从服务端删除缺失的节点；' +
          '当前活动流程「' + ((activeGroup && activeGroup.label) || active || '?') + '」缺 ' +
          ((activeGroup && activeGroup.missingOnPage) || 0) + ' 条。先确认是否有意删除；非有意时不要保存，刷新/重开以恢复服务端版本');
      }
    } else {
      pageVsServer = { checked: false, reason: serverFlowList ? 'createCompleteNodeSet 结果不可用' : 'GET /flow/flows 未返回 flows 数组' };
    }
  } catch (e) {
    pageVsServer = { checked: false, error: String(e && e.message || e) };
    add('WARN', 'page_vs_server_diff_failed', '页面快照与服务端 flows 对比失败：' + pageVsServer.error);
  }

  const levels = {};
  for (const f of findings) levels[f.level] = (levels[f.level] || 0) + 1;

  return {
    ok: true,
    summary: {
      activeWorkspace: active,
      tabs: tabs.length, nodes: all.length, functions: funcs.length,
      httpIn: all.filter(n => n.type === 'http in').length,
      httpRequest: all.filter(n => n.type === 'http request').length,
      httpResponse: all.filter(n => n.type === 'http response').length,
      daprHttpRequests: daprHttpRequests.length,
      findings: levels, secretHeaders: secretCount, envRefs: allEnvRefs.length,
      unresolvedEnvRefs: unresolvedEnvRefs.length, sensitiveDebug: sensitiveDebug.length, dirty,
      versionCheckOk: versionCheck ? versionCheck.ok === true : null
    },
    tabs: tabRows,
    httpIns,
    daprHttpRequests,
    findings,
    functionsTop: top.slice(0, 12),
    versionHits,
    viewport: {
      activeWorkspace: active, nodeCount: activeNodes.length, renderedCount, visibleCount,
      allOffscreen: activeNodes.length > 0 && renderedCount > 0 && visibleCount === 0,
      scale, scroll, chartRect
    },
    envRefs, flowEnvNames, unresolvedEnvRefs,
    sensitiveDebug,
    versionCheck,
    pageVsServer,
    exportCheck: {
      ok: !exportError && missingWires.length === 0,
      nodeCount: Array.isArray(exported) ? exported.length : null,
      linkCount: links.length,
      missingWires: missingWires.slice(0, 20),
      nodeWiresStale: nodeWiresStale.slice(0, 20),
      nodeWiresStaleCount: nodeWiresStale.length,
      exportPayloadChars,
      exportPayloadBytes,
      exportError
    }
  };

  function isinstanceNum(v) { return typeof v === 'number' && isFinite(v); }
  function canonicalValue(v) {
    if (v === undefined) return 'undefined';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(x => x === undefined ? 'null' : canonicalValue(x)).join(',') + ']';
    return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ':' + canonicalValue(v[k])).join(',') + '}';
  }
})()
