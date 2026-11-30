'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync('app.js','utf8');
const begin='/* DASHBOARD_RANGE_HELPERS_START: extracted by CI regression tests. */';
const end='/* DASHBOARD_RANGE_HELPERS_END */';
const start=app.indexOf(begin), stop=app.indexOf(end,start);
assert.ok(start>=0&&stop>start,'Date math is present in app.js');
const helperSource=app.slice(start,stop+end.length);
const shift=(d,n)=>{const dt=new Date(d+'T00:00:00Z');dt.setUTCDate(dt.getUTCDate()+n);return dt.toISOString().slice(0,10);};
const weekStart=d=>shift(d,-((new Date(d+'T00:00:00Z').getUTCDay()+6)%7));
const validDate=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&!Number.isNaN(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const context={Date,Math,Number,validDate,shift,weekStart,phNow:()=>({date:'2026-11-18'})};
vm.createContext(context);
vm.runInContext(helperSource,context);
const range=(period,from,to,entries=[],today='2026-11-18')=>context.selectedWeighingRange(period,from,to,entries,today);
test('current week uses Mon-Wed, not future Thu-Sun',()=>{
  const r=range('week','2026-11-16','2026-11-22');
  assert.equal(r.elapsedDays,3);assert.equal(r.fullDays,7);assert.equal(r.elapsedTo,'2026-11-18');
});
test('current month uses only elapsed November days',()=>{
  const r=range('month','2026-11-01','2026-11-30');
  assert.equal(r.elapsedDays,18);assert.equal(r.fullDays,30);
});
test('completed October includes all 31 days, including zero-delivery days',()=>{
  const r=range('custom','2026-10-01','2026-10-31');
  assert.equal(r.elapsedDays,31);assert.equal(r.fullDays,31);
  const series=context.chartBuckets(r);assert.equal(series.mode,'day');assert.equal(series.buckets.length,31);
  assert.equal(series.buckets[0].from,'2026-10-01');assert.equal(series.buckets.at(-1).to,'2026-10-31');
});
test('custom ranges reaching into future stop averages at today',()=>{
  const r=range('custom','2026-11-15','2026-12-05');
  assert.equal(r.elapsedDays,4);assert.equal(r.elapsedTo,'2026-11-18');
  assert.equal(context.chartBuckets(r).buckets.length,r.fullDays);
});
test('entirely future range has no completed days',()=>{
  assert.equal(range('custom','2026-11-20','2026-11-25').elapsedDays,0);
});
test('all-records range derives from actual weighing dates',()=>{
  const r=range('all','','',[{date:'2026-10-01'},{date:'2026-10-31'}]);
  assert.equal(r.elapsedDays,31);
  assert.equal(r.from,'2026-10-01');assert.equal(r.to,'2026-10-31');
});
test('wide period groups every date, not last 15 delivery dates',()=>{
  const r=range('custom','2026-01-15','2026-07-31');
  const c=context.chartBuckets(r);assert.equal(c.mode,'week');
  assert.equal(c.buckets[0].from,r.from);assert.equal(c.buckets.at(-1).to,r.to);
  for(let i=1;i<c.buckets.length;i++) assert.equal(c.buckets[i].from,shift(c.buckets[i-1].to,1));
});
test('multiple years aggregate all days into consecutive calendar months',()=>{
  const r=range('custom','2025-01-15','2026-11-30');
  const c=context.chartBuckets(r);assert.equal(c.mode,'month');
  assert.equal(c.buckets[0].from,r.from);assert.equal(c.buckets.at(-1).to,r.to);
  for(let i=1;i<c.buckets.length;i++)assert.equal(c.buckets[i].from,shift(c.buckets[i-1].to,1));
});
test('dashboard labels and chart coverage are in the UI',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.ok(html.includes('for="period">Weighing date</label>'));
  assert.ok(html.includes('id="chartCoverage"'));
  for(const id of ['kDailyTotal','kDailyBio','kDailyNonbio','kDailyLoads'])assert.ok(html.includes('id="'+id+'"'));
  assert.ok(app.includes('const completedEntries=dayCount?list.filter'));
});
