// PostgreSQL 报表查询的保守预检。权限边界由服务端只读角色与事务提供。
// 保持与 snippets/mom-db.js 的独立浏览器副本一致，测试比对两份实现。
export function checkBiRead(sql) {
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
