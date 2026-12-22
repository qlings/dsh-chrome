/**
 * probe-ids.js —— 页面探针行的外部定位符与选取逻辑。
 *
 * 为什么还要文档标识：probe.js 的 pN 只在单份 document 内自增；顶层 frame 重载后
 * frameId 还是 f0，而 pN 又从 p1 开始。2026-12-22 排查 MOM 时实际踩到：先看到的
 * `#f0:p27` 是菜单接口，过一会儿再查同一个 `f0:p27` 就静默变成了后来我自己 fetch 的
 * 另一条请求。现在每份文档给记录带 `probeDoc`（probe.js startedAt 的 base36），对外
 * rid 是 `f<frameId>:p<序号>@<probeDoc>`；带 @ 的 id 只匹配同一份文档，对不上就报
 * PROBE_STALE，不再拿新文档里的同号请求顶替。
 *
 * 不带 @ 的旧写法（f0:p27 / p27）继续按当前文档解析，兼容旧回执和还没 F5 的页面。
 */

/** 跨帧、跨文档的定位符；旧探针没有 probeDoc 时退回 1.25 的 f<frameId>:p<n>。 */
export const probeRid = (row) => {
  if (!row || !row.id) return ''
  const fid = Number(row.frameId || 0)
  return `f${fid}:${row.id}${row.probeDoc ? '@' + row.probeDoc : ''}`
}

/** 解析 requestId：f101:p34@doc / f101:p34 / p34@doc / p34。没带帧前缀时 frameId=null。 */
export const parseProbeRid = (raw) => {
  const s = String(raw == null ? '' : raw).trim()
  const m = /^(?:(?:f|frame)?(\d+):)?(p\d+)(?:@([a-z0-9]+))?$/i.exec(s)
  if (m) {
    return {
      frameId: m[1] == null ? null : Number(m[1]),
      id: m[2],
      doc: m[3] ? m[3].toLowerCase() : null,
    }
  }
  return { frameId: null, id: s, doc: null }
}

/** 这个 requestId 是不是页面探针的（pN / f101:pN，可带 @文档标识）。 */
export const isProbeRid = (raw) => /^(?:(?:f|frame)?\d+:)?p\d+(?:@[a-z0-9]+)?$/i.test(String(raw == null ? '' : raw).trim())

/**
 * 在探针行里定位一条。调用方已经把 filter / frame 过滤过了。
 * 同名 id 落在多个帧里时不猜，抛 MULTI_MATCH 并把候选摆出来。
 * id 带了 @文档标识但对不上当前记录时，抛 PROBE_STALE（绝不退回“同号最新那条”）。
 */
export function pickProbeRow(rows, p) {
  const list = Array.isArray(rows) ? rows : []
  let row = null
  let ambiguous = []
  const wantId = p.requestId ? parseProbeRid(p.requestId) : null
  if (wantId && wantId.id) {
    const wantDoc = wantId.doc
    const hits = list.filter((r) => String(r.id || '') === wantId.id
      && (wantId.frameId == null || Number(r.frameId || 0) === wantId.frameId)
      && (!wantDoc || String(r.probeDoc || '').toLowerCase() === wantDoc))
    if (hits.length > 1) {
      const frames = new Set(hits.map((r) => Number(r.frameId || 0)))
      if (frames.size > 1) {
        ambiguous = hits
      } else {
        row = hits[hits.length - 1]
      }
    } else {
      row = hits[0] || null
    }
    if (!row && wantDoc) {
      // 旧文档的 id 不能再落到新文档的同号请求上；把当前同号记录列出来供重新定位。
      const stale = list.filter((r) => String(r.id || '') === wantId.id
        && (wantId.frameId == null || Number(r.frameId || 0) === wantId.frameId)
        && r.probeDoc && String(r.probeDoc).toLowerCase() !== wantDoc)
      if (stale.length) {
        const cands = stale.slice(0, 6).map((r) => `${probeRid(r)} ${r.method || ''} ${r.status == null ? '?' : r.status} ${String(r.url || '').slice(0, 120)}`)
        throw Object.assign(
          new Error(`requestId "${p.requestId}" 的页面探针记录已过期：页面在这条记录之后重新加载过，旧记录不在当前探针里；同号 p 号现在属于另一次请求，不会拿它顶替：\n  ${cands.join('\n  ')}\n请重新 networkLog，整段照抄新的 rid（p 号＋@后面的文档标识）。`),
          { errorCode: 'PROBE_STALE', candidates: cands },
        )
      }
    }
  }
  if (ambiguous.length) {
    const cands = ambiguous.slice(0, 6).map((r) => `${probeRid(r)} ${r.method || ''} ${r.status == null ? '?' : r.status} ${String(r.url || '').slice(0, 120)}`)
    throw Object.assign(
      new Error(`requestId "${p.requestId}" 在多个帧里各有一条，不知道该取哪条：\n  ${cands.join('\n  ')}\n用 f<frameId>:${parseProbeRid(p.requestId).id} 指明帧，或加 frame 参数。`),
      { errorCode: 'MULTI_MATCH', candidates: cands },
    )
  }
  // 1.25.0：带了帧前缀、但同号探针在别的帧也有 —— 记下来，回执里提醒「别抄错帧」。
  // 这次的坑就是照 `#p4`（顶层）去查，却写成 `f4:p4`，静默拿到 f4 的天气接口。
  if (row && wantId && wantId.frameId != null) {
    const others = list.filter((r) => r && String(r.id || '') === wantId.id && Number(r.frameId || 0) !== wantId.frameId)
    if (others.length) {
      row.sameIdElsewhere = others.slice(0, 4).map((r) => `${probeRid(r)} ${r.method || ''} ${r.status == null ? '?' : r.status} ${String(r.url || '').slice(0, 120)}`)
    }
  }
  if (!row && p.index != null) row = list[list.length - 1 - Math.max(0, Number(p.index) || 0)] || null
  // 只在没指定 requestId 时才允许「最后一条」兜底：指定了 id 还兜底等于又指错。
  if (!row && !p.requestId && list.length) row = list[list.length - 1]
  return row
}
