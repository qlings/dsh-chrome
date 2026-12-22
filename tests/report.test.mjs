import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Bridge } from '../lib/bridge.js'
import { performAction } from '../lib/actions.js'
import { reloadTab } from '../extension/reload.js'
import { checkBiRead } from '../lib/bi-read.js'

test('status keeps connected semantics and avoids disruptive recovery between polls', async () => {
  const b = new Bridge()
  let calls = 0
  b.call = async () => { calls++; return {ok:true} }
  for (const [state,age,wait,busy,ok] of [
    ['never', null,0,0,false], ['stale',70000,0,0,false], ['between',100,0,0,true],
    ['busy',10,0,1,true], ['ready',20,1,0,true]
  ]) {
    b.lastPollAt = age === null ? 0 : Date.now() - age
    b.waiters.length = wait
    b.inflight = busy ? new Map([[1,{}]]) : new Map()
    const status = await performAction(b,'status')
    assert.equal(status.ok,ok)
    assert.equal(status.detail.bridge.pollState,state)
    assert.equal(status.detail.bridge.connected,!!wait)
    if (ok) assert.doesNotMatch(status.message,/未连接|重启/)
  }
  assert.equal(calls,1)
})
function event() {
  const handlers = new Set()
  return {addListener:f=>handlers.add(f),removeListener:f=>handlers.delete(f),
    size:()=>handlers.size,emit:(...args)=>handlers.forEach(f=>f(...args))}
}
for (const scenario of ['ok','slow','closed','failed','old']) {
  test('reload ' + scenario, async () => {
    const onUpdated = event(), onRemoved = event()
    const tabs = {onUpdated,onRemoved,async reload(id,opts) {
      assert.equal(opts.bypassCache,true)
      if (scenario==='failed') throw Error('failed')
      if (scenario==='closed') return onRemoved.emit(id)
      onUpdated.emit(id+1,{status:'loading'},{id:id+1})
      onUpdated.emit(id,{status:'complete'},{id})
      if (scenario==='old') return
      onUpdated.emit(id,{status:'loading'},{id})
      if (scenario==='ok') setTimeout(()=>onUpdated.emit(id,{status:'complete'},{id}),2)
    }}
    const r = await reloadTab(tabs,4,{timeoutMs:80,bypassCache:true})
    assert.equal(r.loaded,scenario==='ok')
    assert.equal(r.ok,r.loaded)
    assert.equal(r.errorCode,({failed:'RELOAD_FAILED',closed:'TAB_CLOSED',slow:'RELOAD_TIMEOUT',old:'RELOAD_TIMEOUT'})[scenario])
    assert.equal(onUpdated.size()+onRemoved.size(),0)
  })
}
test('host allows transport time and separates tab load from report readiness',async () => {
  const b={call:async (a,p,t)=>{
    assert.ok(t.timeoutMs>p.timeoutMs)
    return {ok:true,loaded:true,tab:{id:1}}
  }}
  assert.match((await performAction(b,'reload',{timeoutMs:9200})).message,/目标内容/)
})
test('fr-cells reads selected tab and frame, including missing, invisible, overflow and errors',async()=>{
  const root=mkdtempSync(path.join(tmpdir(),'dsh-fr-'))
  let calls=0
  const bridge={call:async (a,p)=>{
    calls++
    assert.equal(p.tabId,27)
    assert.equal(p.frame,4)
    const document={title:'report',readyState:'complete',querySelectorAll:()=>[{},{}],getElementById:id=>
      id.startsWith('C') ? null : {innerText:id.startsWith('A')?'0':'#REF!',querySelector:()=>({disabled:true}),
        getClientRects:()=>id.startsWith('B')?[]:[{}],getAttribute:()=>null,scrollWidth:300,clientWidth:30}}
    const r=vm.runInNewContext(p.code,{document,getComputedStyle:()=>({visibility:'visible'})})
    assert.equal(r.allFound,false)
    assert.equal(r.missing[0],'C3-0-0')
    if (r.cells.length>1) {
      assert.equal(r.cells[0].text,'0')
      assert.equal(r.cells[0].readOnly,true)
      assert.equal(r.cells[0].possibleOverflow,true)
      assert.equal(r.cells[1].visible,false)
      assert.equal(r.cells[1].possibleError,true)
    }
    return {ok:true,value:JSON.stringify(r),execFrameId:4}
  }}
  const run=ids=>performAction(bridge,'eval',{tabId:27,frame:4,snippet:'fr-cells',vars:{ids}},{root})
  assert.equal((await run(['A1','B2-0-0','C3'])).ok,true)
  assert.equal((await run(['C3'])).ok,true)
  assert.equal((await run(["bad'"])).ok,false)
  assert.equal((await run([])).ok,false)
  assert.equal(calls,2)
})
test('BI helper and host share conservative preflight; no fetch on rejected inputs',async()=>{
  const snippet=readFileSync(new URL('../snippets/mom-db.js',import.meta.url),'utf8')
  assert.ok(snippet.includes(checkBiRead.toString().replace(/\n/g,'\n  ')))
  const window={}
  let attempts=0
  vm.runInNewContext(snippet,{window,console,localStorage:{getItem:()=>''},fetch:async()=>{
    attempts++; return {ok:true,text:async()=>'{"code":0,"data":[1]}'}
  }})
  const requests=[]
  const bridge={call:async(a,p)=>{
    requests.push([a,p])
    return a==='eval'?{ok:true,value:'{"t":"test-only"}'}:{ok:true,status:200,body:'[]'}
  }}
  const run=params=>performAction(bridge,'fetch',{tabId:5,biReadOnly:true,...params})
  for(const query of ['','update example set a=1','select 1;select 2','select * into foo from t',
    'with w as (delete from t returning *) select * from w','select * from t for update',
    "select nextval('s')","select unsafe('x')","select pg_catalog.now()", 'select "custom"(1)', 'select 1 -- comment']) {
    await assert.rejects(window.__db.read(query))
    assert.equal((await run({query})).ok,false)
  }
  for (const key of ['url','body','bodies','method','bodyFromFile','urls','headers','authFrom','sql']) {
    assert.equal((await run({query:'select 1',[key]:'x'})).ok,false)
  }
  assert.equal(requests.length+attempts,0)
  for(const query of ['select current_database(),current_schema(),now()', "with t as (select 'update' as v) select count(*) from t;"]) {
    assert.equal((await window.__db.read(query))[0],1)
    assert.equal((await run({query})).ok,true)
    const [a,p]=requests.at(-1)
    assert.equal(a,'fetch')
    assert.equal(p.url,'/api/v1/bi/querydata')
    assert.equal(JSON.parse(p.body).query,checkBiRead(query))
  }
  assert.equal(typeof window.__db.query,'function')
})
