/**
 * mom-db.js — MOM BI 查询助手
 *
 * 用法（在已登录 MOM 的页面里跑一次片段）：
 *   await __db.read("select count(*) as c from v_lim_process_cp")
 *   await __db.count('v_lim_process_cp')          // 直接返回数字
 *   await __db.distinct('v_lim_process_cp','insp_source_name')
 *   await __db.one("select * from v_lim_process_cp limit 1")
 *   await __db.tables('%work_order%')             // 表清单（一条语句一个 like，or 会 502）
 *   await __db.tablesFull('%bom%')                // 表清单 + schema（MOM v5 常在 hiamom，不是 public）
 *   await __db.schemas()                          // 有哪些业务 schema
 *   await __db.comments('bsm_work_order_activity') // 字段中文注释：定表最快的一步
 *   await __db.columns('bsm_work_order_activity')  // 列名 + 类型（空表也能列）
 *   await __db.columns('bsm_pm_bom_info','hiamom') // 指定 schema，避免同名表混在一起
 *   await __db.columnsFull('bd_materialclassify','public') // 类型/可空/默认值/注释（pg_catalog 小查询，失败自动重试1次）
 *   await __db.indexes('bd_materialclassify','public')     // 索引/唯一/主键定义
 *   await __db.constraints('bd_materialclassify','public') // PK/UNIQUE/FK/CHECK 约束
 *   await __db.rowCounts('bd_materialclassify','public')   // 用安全引用标识符的 count(*)；返回数字
 *
 * 报表用 __db.read(sql) 做保守查询预检。服务端仍需只读权限。
 * 兼容入口 __db.query(sql) 仅做单语句检查，有业务授权的写入才可使用。
 */
(() => {
  const T = () => localStorage.getItem('m5_token') || ''
  const TY = () => localStorage.getItem('m5_tokenType') || 'Bearer'

  const H = () => ({
    'content-type': 'application/json',
    language: 'zh-CN',
    modulecode: '',
    platform: 'pc',
    authorization: TY() + ' ' + T(),
  })

  const sqlHint = (msg, sql) => {
    const s = String(sql || '')
    if (/42P01/.test(msg)) return msg + '（表/视图不存在：先确认名字，或先 create view）'
    if (/42703/.test(msg)) return msg + '（列不存在：低代码视图要带 delete_flag 等系统列）'
    if (/ERR_CONNECTION_RESET|Failed to fetch|ECONNRESET/.test(msg)) {
      return msg + '（BI 网关重置：拆小语句；避免 information_schema、union all、<> \'\'、create or replace view、6KB+ 长 SQL）'
    }
    if (/400/.test(msg) && /deserial|JSON/i.test(msg)) return msg + '（请求体类型不对：低代码 updateforid 要数组 [row]）'
    if (s.length > 6000) return msg + '（SQL 超过 6KB，建议拆成小视图）'
    return msg
  }

  const guard = (sql) => {
    const s = String(sql == null ? '' : sql).trim()
    if (!s) throw new Error('SQL 为空')
    const body = s.replace(/;\s*$/, '')
    if (body.includes(';')) throw new Error('一次只允许一条语句（检测到分号）')
    if (s.length > 6000) console.warn('[__db] SQL 超过 6KB，BI 网关可能重置；建议拆小')
    if (/information_schema/i.test(s)) console.warn('[__db] information_schema 容易被重置；优先直接查目标视图')
    if (/\bunion\s+all\b/i.test(s)) console.warn('[__db] union all 容易被重置；拆成多条查询')
    if (/<>\s*''/.test(s)) console.warn("[__db] 空串比较 <> '' 容易触发重置；改用 length(col)=0")
    return s
  }

  function checkBiRead(sql) {
    function reject(reason) {
      throw Object.assign(new Error('MOM 查询预检未通过，' + reason), { errorCode: 'BI_READ_ONLY' })
    }
    if (typeof sql !== 'string') reject('需要 SQL 文本')
    const query = sql.trim().replace(/;$/, '').trim()
    if (!/^(select|with)\b/i.test(query) || /[;\\$\x00]|--|\/\*|\*\//.test(query)) {
      reject('只接受单条 SELECT 或 WITH SELECT，省略注释和特殊转义')
    }
    // 仅接受成对引号与标准双写转义。保留占位防止漏掉带引号的函数名。
    const text = query.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, x => x[0] === "'" ? ' ? ' : ' @ ')
    if (/['"]/.test(text) || !/\bselect\b/i.test(text) ||
        /\b(insert|update|delete|merge|into|create|alter|drop|truncate|copy|call|do|grant|revoke|execute|prepare|set|reset|lock|listen|notify|unlisten|vacuum|analyze|refresh|reindex|for|operator|nextval|setval)\b/i.test(text)) {
      reject('语句不完整或包含写入、管理或锁定操作')
    }
    const allowed = new Set(('select as in exists not and or where with distinct on from when then else over filter by having ' +
      'current_database current_schema now clock_timestamp date_trunc extract date_part to_char to_date to_timestamp ' +
      'count sum avg min max coalesce nullif greatest least abs round floor ceil cast trim btrim lower upper length ' +
      'substring replace concat concat_ws string_agg array_agg chr row_number rank dense_rank ntile lag lead ' +
      'numeric decimal varchar timestamp time').split(' '))
    for (const m of text.matchAll(/([^\s(),+\-*/%<>=!|&^~:]+)\s*\(/gu)) {
      if (!allowed.has(m[1].toLowerCase()) || /\.\s*$/.test(text.slice(0, m.index))) {
        reject('只允许常用报表函数，复杂查询请用经过核实的只读数据库连接')
      }
    }
    return query
  }

  const query = async (sql) => {
    const s = guard(sql)
    const r = await fetch('/api/v1/bi/querydata', {
      method: 'POST',
      headers: H(),
      body: JSON.stringify({ query: s, paramter: '' }),
    })
    const text = await r.text()
    let obj = null
    try { obj = JSON.parse(text) } catch (e) { /* 非 JSON */ }
    if (!r.ok || !obj) {
      throw new Error(sqlHint('BI 请求失败：HTTP ' + r.status + ' ' + String(text).slice(0, 300), s))
    }
    if (obj.code !== 0) throw new Error(sqlHint(String(obj.msg || 'BI 查询失败'), s))
    return obj.data || []
  }

  const read = async sql => query(checkBiRead(sql))

  const count = async (rel) => {
    const rows = await query('select count(*) as c from ' + rel)
    return rows && rows[0] ? rows[0].c : null
  }

  const distinct = async (rel, col) => {
    const rows = await query('select distinct ' + col + ' as v from ' + rel)
    return rows.map((x) => x.v)
  }

  const one = async (sql) => {
    const rows = await query(sql)
    return rows && rows.length ? rows[0] : null
  }

  // 标识符/模式的单引号转义。这些 helper 只拼表名/模式，不接受任意 SQL。
  const q = (s) => "'" + String(s == null ? '' : s).replace(/'/g, "''") + "'"

  // 表清单：__db.tables('%work_order%')。
  // 一条语句只放一个 like——where a like .. or b like .. 实测网关直接 502。
  const tables = async (like) => {
    const rows = await query(
      'select tablename from pg_tables where tablename like ' + q(like) + ' order by tablename'
    )
    return rows.map((x) => x.tablename)
  }

  // 1.34.0：表清单 + schema。MOM v5 业务表常在 hiamom，public 里查不到；
  // pg_tables 只有 tablename，同名表跨 schema 会混，所以单独给一个 tablesFull。
  const tablesFull = async (like) =>
    query(
      'select n.nspname as schemaname, c.relname as tablename ' +
        'from pg_class c join pg_namespace n on n.oid = c.relnamespace ' +
        "where c.relkind in ('r','v') and c.relname like " + q(like) +
        " and n.nspname not in ('pg_catalog','information_schema') " +
        'order by 1,2'
    )

  const schemas = async () =>
    query(
      "select nspname from pg_namespace where nspname not in ('pg_catalog','information_schema','pg_toast') order by 1"
    )

  // 字段中文注释：__db.comments('bsm_work_order_activity')。
  // 按 relname 等值 join pg_description 实测可用（pg_class like 全表扫描才容易被重置）；
  // 比 select * limit 1 靠字段名猜语义可靠得多。第二个参数可限定 schema。
  const comments = async (rel, schema) => {
    const schemaFilter = schema ? ' and n.nspname = ' + q(schema) : ''
    return query(
      'select n.nspname as schema, a.attname, d.description from pg_description d ' +
        'join pg_class c on c.oid = d.objoid ' +
        'join pg_namespace n on n.oid = c.relnamespace ' +
        'join pg_attribute a on a.attrelid = c.oid and a.attnum = d.objsubid ' +
        'where c.relname = ' + q(rel) + schemaFilter + ' and d.description is not null ' +
        'order by a.attnum'
    )
  }

  // 列名 + 类型：__db.columns('bsm_work_order_activity')。走 pg_attribute，空表也能列。
  // 第二个参数可限定 schema（hiamom 等）。
  const columns = async (rel, schema) => {
    const schemaFilter = schema ? ' and n.nspname = ' + q(schema) : ''
    return query(
      'select n.nspname as schema, a.attname as name, format_type(a.atttypid, a.atttypmod) as type ' +
        'from pg_attribute a ' +
        'join pg_class c on c.oid = a.attrelid ' +
        'join pg_namespace n on n.oid = c.relnamespace ' +
        'where c.relname = ' + q(rel) + schemaFilter + ' and a.attnum > 0 and not a.attisdropped ' +
        'order by a.attnum'
    )
  }

  // 2026-12-23 实测：information_schema.columns 和部分 pg_class 宽查询会被 BI 网关直接重置。
  // 下列元数据 helper 只走小范围 pg_catalog 等值查询，单表/单 schema；偶发重置自动重试1次。
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const catalogQuery = async (sql, label) => {
    let lastErr
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await query(sql)
      } catch (e) {
        lastErr = e
        if (attempt === 0) await sleep(350)
      }
    }
    const detail = lastErr && lastErr.message ? lastErr.message : String(lastErr)
    throw new Error(label + '失败（已重试1次；使用单表 pg_catalog 等值查询仍被重置时，请确认 BI 只读权限并缩小 schema/表范围）：' + detail)
  }
  // 仅用于 rowCounts 的 SQL 标识符引用；不接受任意 SQL 片段。
  const quoteIdent = s => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"'

  // 列名 + 类型 + 是否可空 + 默认表达式 + 注释。建议传 schema；不传时排除系统 schema 并返回 schema 字段。
  const columnsFull = async (rel, schema) => {
    const schemaFilter = schema
      ? ' and n.nspname = ' + q(schema)
      : " and n.nspname not in ('pg_catalog','information_schema')"
    return catalogQuery(
      'select n.nspname as schema, a.attnum, a.attname as name, ' +
        'format_type(a.atttypid, a.atttypmod) as type, ' +
        '(not a.attnotnull) as nullable, ' +
        'pg_get_expr(ad.adbin, ad.adrelid) as default_value, ' +
        'col_description(a.attrelid, a.attnum) as comment ' +
        'from pg_attribute a ' +
        'join pg_class c on c.oid = a.attrelid ' +
        'join pg_namespace n on n.oid = c.relnamespace ' +
        'left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum ' +
        "where c.relkind in ('r','v','m','p','f') and c.relname = " + q(rel) + schemaFilter +
        ' and a.attnum > 0 and not a.attisdropped order by n.nspname, a.attnum',
      '列元数据查询'
    )
  }

  // 索引/唯一/主键：定义来自 pg_get_indexdef，is_unique/is_primary 直接来自 pg_index。
  const indexes = async (rel, schema) => {
    const schemaFilter = schema
      ? ' and n.nspname = ' + q(schema)
      : " and n.nspname not in ('pg_catalog','information_schema')"
    return catalogQuery(
      'select n.nspname as schema, t.relname as table_name, i.relname as index_name, ' +
        'x.indisunique as is_unique, x.indisprimary as is_primary, ' +
        'x.indisvalid as is_valid, (x.indpred is not null) as is_partial, ' +
        'pg_get_indexdef(x.indexrelid) as definition ' +
        'from pg_index x ' +
        'join pg_class t on t.oid = x.indrelid ' +
        'join pg_class i on i.oid = x.indexrelid ' +
        'join pg_namespace n on n.oid = t.relnamespace ' +
        'where t.relname = ' + q(rel) + schemaFilter + ' order by n.nspname, i.relname',
      '索引查询'
    )
  }

  // PK/UNIQUE/FK/CHECK/EXCLUDE 等约束定义。无约束时返回 []（不等于表可写/业务无校验）。
  const constraints = async (rel, schema) => {
    const schemaFilter = schema
      ? ' and n.nspname = ' + q(schema)
      : " and n.nspname not in ('pg_catalog','information_schema')"
    return catalogQuery(
      'select n.nspname as schema, c.relname as table_name, con.conname as constraint_name, ' +
        'con.contype as constraint_type, pg_get_constraintdef(con.oid) as definition ' +
        'from pg_constraint con ' +
        'join pg_class c on c.oid = con.conrelid ' +
        'join pg_namespace n on n.oid = c.relnamespace ' +
        'where c.relname = ' + q(rel) + schemaFilter + ' order by n.nspname, con.conname',
      '约束查询'
    )
  }

  // 精确 count(*)（非估算）。schema 可选；返回数字，适合探针前后/并发核对时作为辅助指标。
  const rowCounts = async (rel, schema) => {
    const qualified = (schema ? quoteIdent(schema) + '.' : '') + quoteIdent(rel)
    const rows = await catalogQuery('select count(*)::bigint as total from ' + qualified, '行数统计')
    return rows && rows[0] ? Number(rows[0].total) : null
  }

  window.__db = {
    read, query, count, distinct, one, tables, tablesFull, schemas, comments, columns, guard,
    columnsFull, indexes, constraints, rowCounts,
  }
  return {
    ok: true,
    helper: 'window.__db',
    methods: ['read', 'query', 'count', 'distinct', 'one', 'tables', 'tablesFull', 'schemas', 'comments', 'columns', 'guard',
      'columnsFull', 'indexes', 'constraints', 'rowCounts'],
  }
})()
