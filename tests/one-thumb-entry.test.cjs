'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const app=fs.readFileSync('app.js','utf8');
const html=fs.readFileSync('index.html','utf8');
const css=fs.readFileSync('styles.css','utf8');
const entryMarkup=html.slice(html.indexOf('id="page-entry"'),html.indexOf('id="page-logbook"'));
const helperStart=app.indexOf('/* QUICK_ENTRY_HELPERS_START */');
const helperEnd=app.indexOf('/* QUICK_ENTRY_HELPERS_END */',helperStart);
assert.ok(helperStart>=0&&helperEnd>helperStart,'Quick entry helpers included');
const helper=app.slice(helperStart,helperEnd+'/* QUICK_ENTRY_HELPERS_END */'.length);
test('single prominent Entry action per layout: desktop New Load, mobile Entry tab',()=>{
  assert.equal((html.match(/id="quickAdd"/g)||[]).length,1);
  assert.equal((html.match(/data-tab="entry"/g)||[]).length,1);
  assert.ok(html.includes('id="mobileEntryTab" data-tab="entry"'));
  assert.ok(css.includes('#quickAdd{display:none!important}'));
  assert.ok(css.includes('.top-actions #quickAdd{display:inline-flex'));
  assert.ok(css.includes('#quickAdd[hidden]{display:none!important}'));
  assert.ok(app.includes("'quickAdd').hidden=!canWrite()||tab==='entry'"));
});
test('truck and driver are first; category is required without a default',()=>{
  const truck=entryMarkup.indexOf('id="entryTruck"'),driver=entryMarkup.indexOf('id="entryDriver"');
  const bio=entryMarkup.indexOf('id="entryCategoryBio"'),date=entryMarkup.indexOf('id="entryDate"');
  assert.ok(truck>=0&&driver>truck&&bio>driver&&date>bio);
  assert.ok(entryMarkup.includes('id="entryType" type="hidden" value=""'));
  assert.ok(entryMarkup.includes('data-entry-category="bio" aria-pressed="false"'));
  assert.ok(entryMarkup.includes('data-entry-category="nonbio" aria-pressed="false"'));
  assert.ok(app.includes("if(!['bio','nonbio'].includes($('entryType').value))"));
});
test('category buttons start unselected, toggle selection, and editing can prepopulate',()=>{
  const elements={entryType:{value:''},entryCategoryError:{textContent:''}};
  const buttons=['bio','nonbio'].map(value=>({
    dataset:{entryCategory:value},attributes:{'aria-pressed':'false'},classes:[],
    setAttribute(k,v){this.attributes[k]=v;},
    classList:{toggle(k,b){this.owner.classes=b?[k]:[]},owner:null}
  }));
  for(const b of buttons)b.classList.owner=b;
  const doc={querySelectorAll(selector){assert.equal(selector,'[data-entry-category]');return buttons;}};
  const f=new Function('$','document','state','fmt',helper+';return {setEntryCategory};')(
    id=>elements[id],doc,{trucks:[]},String
  );
  f.setEntryCategory('');
  assert.equal(elements.entryType.value,'');
  assert.deepEqual(buttons.map(b=>b.attributes['aria-pressed']),['false','false']);
  f.setEntryCategory('bio');
  assert.equal(elements.entryType.value,'bio');
  assert.deepEqual(buttons.map(b=>b.attributes['aria-pressed']),['true','false']);
  f.setEntryCategory('nonbio');
  assert.deepEqual(buttons.map(b=>b.attributes['aria-pressed']),['false','true']);
  f.setEntryCategory('');
  assert.deepEqual(buttons.map(b=>b.attributes['aria-pressed']),['false','false']);
  assert.ok(app.includes("setEntryCategory(entry.category)"));
});
test('auto-filled standard tare remains editable and cannot override edit history',()=>{
  assert.ok(entryMarkup.includes('Standard tare (kg)'));
  assert.ok(entryMarkup.includes('Replace with the actual scale ticket tare when different'));
  assert.ok(entryMarkup.includes('id="entryTare" type="number"'));
  assert.ok(app.includes("if(t&&!state.editId)$('entryTare').value=t.tareKg"));
  assert.ok(app.includes('updateStandardTareHint()'));
});
test('Net Weight and Save stay within the one-thumb action bar',()=>{
  const dock=entryMarkup.indexOf('class="entry-save-dock"');
  assert.ok(dock>=0);
  const net=entryMarkup.indexOf('id="entryNet"',dock);
  const save=entryMarkup.indexOf('id="saveEntry"',dock);
  assert.ok(net>dock&&save>net);
  assert.ok(css.includes('position:fixed;bottom:0;left:0;right:0'));
  assert.ok(css.includes('env(safe-area-inset-bottom)'));
  assert.equal((entryMarkup.match(/id="saveEntry"/g)||[]).length,1);
});
test('save confirmation, correction flow and role security remain intact',()=>{
  assert.ok(app.includes('showEntrySaveResult(rec,!!prev)'));
  assert.ok(app.includes("setEntryCategory(entry.category)"));
  assert.ok(app.includes("setEntryCategory('')"));
  assert.ok(app.includes("if(b.dataset.go==='entry')resetEntry()"));
  assert.ok(app.includes("const ROLES = ['admin','viewer','encoder']"));
  assert.ok(app.includes("const DB_NAME = 'landfill-waste-weighing-v1'"));
  assert.ok(!html.includes('no login is required'));
});
