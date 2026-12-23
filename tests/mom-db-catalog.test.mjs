import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const snippet = readFileSync(new URL('../snippets/mom-db.js', import.meta.url), 'utf8')
const okFetch = (data, capture) => async (url, opts) => {
  const body = JSON.parse(opts.body)
  if (capture) capture.push(body.query)
  return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data, msg: 'Success' }) }
}
const load = fetch => {
  const window = {}
  vm.runInNewContext(snippet, {
    window,
    console,
    localStorage: { getItem: () => '' },
    fetch,
    setTimeout,
  })
  return window.__db
}

test('mom-db catalogs: columnsFull/indexes/constraints/rowCounts exposed', async () => {
  const db = load(okFetch([]))
  for (const name of ['columnsFull', 'indexes', 'constraints', 'rowCounts']) {
    assert.equal(typeof db[name], 'function', name)
  }
  assert.equal(typeof db.read, 'function')
})

test('mom-db columnsFull uses small pg_catalog query and returns nullable/default/comment', async () => {
  const cases = []
  const rows = [{ schema: 'public', name: 'id', type: 'character varying(32)', nullable: false, default_value: null, comment: '编号' }]
  const db = load(okFetch(rows, cases))
  const got = await db.columnsFull('bd_materialclassify', 'public')
  assert.equal(cases.length, 1)
  assert.deepEqual(Array.from(got, x => ({ ...x })), rows)
  assert.match(cases[0], /from pg_attribute a/i)
  assert.match(cases[0], /left join pg_attrdef ad/i)
  assert.match(cases[0], /\(not a\.attnotnull\) as nullable/i)
  assert.match(cases[0], /n\.nspname = 'public'/)
  assert.ok(!/information_schema/i.test(cases[0]))
})

test('mom-db indexes and constraints use pg_index / pg_constraint and escape literal values', async () => {
  const cases = []
  const db = load(okFetch([], cases))
  assert.deepEqual(Array.from(await db.indexes("t'x", 'public')), [])
  assert.deepEqual(Array.from(await db.constraints('t', 'public')), [])
  assert.equal(cases.length, 2)
  assert.match(cases[0], /from pg_index x/i)
  assert.match(cases[0], /pg_get_indexdef\(x\.indexrelid\) as definition/)
  assert.match(cases[0], /t\.relname = 't''x'/)
  assert.match(cases[1], /from pg_constraint con/i)
  assert.match(cases[1], /pg_get_constraintdef\(con\.oid\) as definition/)
})

test('mom-db catalog retries one transient failure then succeeds', async () => {
  let calls = 0
  const db = load(async () => {
    calls++
    if (calls === 1) throw new Error('simulated reset')
    return { ok: true, status: 200, text: async () => '{"code":0,"data":[{"index_name":"pk_t"}],"msg":"Success"}' }
  })
  const rows = await db.indexes('t', 'public')
  assert.equal(calls, 2)
  assert.equal(rows[0].index_name, 'pk_t')
})

test('mom-db catalog reports retry exhaustion with diagnostics', async () => {
  let calls = 0
  const db = load(async () => { calls++; throw new Error('simulated reset') })
  await assert.rejects(db.constraints('t', 'public'), /已重试1次.*pg_catalog.*simulated reset/)
  assert.equal(calls, 2)
})

test('mom-db rowCounts quotes schema/table identifiers and returns a number', async () => {
  const cases = []
  const db = load(okFetch([{ total: '42' }], cases))
  const n = await db.rowCounts('weird"table', 'pub"lic')
  assert.equal(n, 42)
  assert.equal(typeof n, 'number')
  assert.equal(cases.length, 1)
  assert.match(cases[0], /from "pub""lic"\."weird""table"/)
})
