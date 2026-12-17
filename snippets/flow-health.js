/**
 * flow-health.js — Node-RED / ESB 流程体检（只读，不改流程、不保存）
 *
 * 用法（先 frames 找到 Node-RED/ESB 设计器的 frameId）：
 *   {"action":"eval","frame":<flow帧>,"tabId":<tab>,"snippet":"flow-health"}
 *
 * 返回对象：
 *   { ok, summary, tabs, httpIns, findings, functionsTop, versionHits,
 *     exportCheck:{ok,nodeCount,linkCount,missingWires,exportError,dirty} }
 *
 * 检查：重复 http in、备份/弃用 tab 仍有入口、wires 目标缺失/跨 tab、
 *       createCompleteNodeSet 导出后 wires 是否与视觉连线一致、http in 无出口、
 *       http response 无入口、空函数/多输出无 return、版本相关函数行号。
 * 不打印 headers 的值；只统计凭据类头数量。
 */
(() => {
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
    tabRows.push({
      id: t.id, label: t.label || '', type: t.type || 'tab', disabled: !!t.disabled,
      nodes: ns.length, httpIn: hins.length, functions: funcs.length,
      debugs: ns.filter(n => n.type === 'debug').length, backupLike
    });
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

  const levels = {};
  for (const f of findings) levels[f.level] = (levels[f.level] || 0) + 1;

  let dirty = null;
  try { dirty = RED.nodes.dirty(); } catch (e) {}
  let active = null;
  try { active = RED.workspaces.active(); } catch (e) {}

  return {
    ok: true,
    summary: {
      activeWorkspace: active,
      tabs: tabs.length, nodes: all.length, functions: funcs.length,
      httpIn: all.filter(n => n.type === 'http in').length,
      httpRequest: all.filter(n => n.type === 'http request').length,
      httpResponse: all.filter(n => n.type === 'http response').length,
      findings: levels, secretHeaders: secretCount, dirty
    },
    tabs: tabRows,
    httpIns,
    findings,
    functionsTop: top.slice(0, 12),
    versionHits,
    exportCheck: {
      ok: !exportError && missingWires.length === 0,
      nodeCount: Array.isArray(exported) ? exported.length : null,
      linkCount: links.length,
      missingWires: missingWires.slice(0, 20),
      exportError
    }
  };

  function isinstanceNum(v) { return typeof v === 'number' && isFinite(v); }
})()
