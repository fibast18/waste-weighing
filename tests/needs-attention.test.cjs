'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync('app.js','utf8'),html=fs.readFileSync('index.html','utf8');
const from=app.indexOf('/* NEEDS_ATTENTION_HELPERS_START */'),to=app.indexOf('/* NEEDS_ATTENTION_HELPERS_END */',from);
assert.ok(from>=0&&to>from,'Review helpers should exist in app.js');
const source=app.slice(from,to+'/* NEEDS_ATTENTION_HELPERS_END */'.length);
const entries=[
  {id:'a',date:'2026-10-01',time:'09:00',truckId:'truck1',category:'bio',tareKg:5200,netKg:100},
  {id:'b',date:'2026-10-01',time:'09:00',truckId:'truck1',category:'bio',tareKg:5200,netKg:100},
  {id:'c',date:'2026-10-02',time:'10:00',truckId:'truck1',category:'nonbio',tareKg:5900,netKg:100},
  {id:'d',date:'2026-10-03',time:'10:00',truckId:'truck1',category:'nonbio',tareKg:5200,netKg:100},
  {id:'e',date:'2026-10-04',time:'10:00',truckId:'truck1',category:'nonbio',tareKg:5200,netKg:2000}
];
const duplicate=(data)=>{
  const groups=new Map();
  for(const e of data){const k=JSON.stringify([e.date,e.time,e.truckId,e.category,e.netKg]);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(e);}
  const repeated=[...groups.values()].filter(g=>g.length>1);
  return {ids:new Set(repeated.flat().map(e=>e.id)),count:repeated.reduce((n,g)=>n+g.length-1,0)};
};
const ctx={findPossibleDuplicates:duplicate,total:items=>items.reduce((n,e)=>n+e.netKg,0),Set,Math};
vm.createContext(ctx);vm.runInContext(source,ctx);
const summary=ctx.attentionChecks(entries,[{id:'truck1',tareKg:5200}]);
test('duplicate excess count links both exact loads',()=>{
  assert.equal(summary.duplicates.count,1);
  assert.deepEqual([...summary.duplicates.ids].sort(),['a','b']);
  assert.deepEqual([...ctx.attentionMatchedIds('duplicates',entries,[{id:'truck1',tareKg:5200}]).ids].sort(),['a','b']);
});
test('unusual tare links exact record',()=>{
  assert.deepEqual(summary.tare.map(e=>e.id),['c']);
  assert.deepEqual([...ctx.attentionMatchedIds('tare',entries,[{id:'truck1',tareKg:5200}]).ids],['c']);
});
test('heavy check links exact record using same 2.5x period mean rule',()=>{
  assert.deepEqual(summary.heavy.map(e=>e.id),['e']);
  assert.deepEqual([...ctx.attentionMatchedIds('heavy',entries,[{id:'truck1',tareKg:5200}]).ids],['e']);
});
test('less than 5 loads does not generate heavy flags',()=>{
  assert.equal(ctx.attentionChecks(entries.slice(0,4),[{id:'truck1',tareKg:5200}]).heavy.length,0);
});
test('all flagged checks are nonmutating',()=>{
  const old=JSON.stringify(entries);ctx.attentionChecks(entries,[{id:'truck1',tareKg:5200}]);assert.equal(JSON.stringify(entries),old);
});
test('missing pending queue source is retained, never silently deleted',()=>{
  assert.ok(app.includes("if(!record){cloud.error='Queued "));
  assert.ok(app.includes('Pending item retained for manual investigation'));
  assert.ok(!app.includes("if(!record){await localDelete('outbox'"));
  assert.ok(app.includes('No weighings recorded; waste amount unknown'));
});
test('dashboard cards, logbook drilldown and queue detail rows exist',()=>{
  for(const id of ['attentionActions','attention-duplicates','attention-tare','attention-heavy','attention-sync','syncReviewRows','syncReviewPanel','logReviewTitle'])assert.ok(html.includes('id="'+id+'"'));
  for(const kind of ['duplicates','tare','heavy','sync'])assert.ok(html.includes('data-attention="'+kind+'"'));
  assert.ok(app.includes("reviewAttention(b.dataset.attention)"));
});
