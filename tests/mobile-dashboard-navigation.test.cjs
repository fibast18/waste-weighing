'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const app=fs.readFileSync('app.js','utf8');
const html=fs.readFileSync('index.html','utf8');
const css=fs.readFileSync('styles.css','utf8');
const start=app.indexOf('/* MOBILE_NAV_HELPERS_START */');
const end=app.indexOf('/* MOBILE_NAV_HELPERS_END */',start);
assert.ok(start>=0&&end>start,'Role-aware navigation helpers are installed');
const source=app.slice(start,end+'/* MOBILE_NAV_HELPERS_END */'.length);
const node=(options={})=>({hidden:false,disabled:false,title:'',attributes:{},classes:new Set(),setAttribute(k,v){this.attributes[k]=v;},classList:{toggle(k,yes){if(yes)options.classes.add(k);else options.classes.delete(k)}}});
function createUi(role,tab){
 const buttons={
  mobileEntryTab:{disabled:false,title:'',attributes:{},setAttribute(k,v){this.attributes[k]=v;}},
  mobileMoreMenu:{hidden:true},
  mobileMoreToggle:{attributes:{},classes:new Set(),setAttribute(k,v){this.attributes[k]=v;},classList:{toggle(k,yes){if(yes)buttons.mobileMoreToggle.classes.add(k);else buttons.mobileMoreToggle.classes.delete(k)}}}
 };
 const state={tab};
 const methods=new Function('$','state','canWrite',source+';return {syncMobileNav,toggleMobileMore,closeMobileMore,MOBILE_PRIMARY_TABS,MOBILE_ADMIN_TABS};')(
  id=>buttons[id],state,()=>role==='admin'||role==='encoder'
 );
 return {buttons,state,methods};
}
test('five fixed navigation items and role-aware More menu exist',()=>{
 const nav=html.slice(html.indexOf('<nav class="mobile-nav"'),html.indexOf('</nav>',html.indexOf('<nav class="mobile-nav"')));
 for(const name of ['overview','entry','logbook','reports'])assert.ok(nav.includes('data-tab="'+name+'"'));
 assert.equal((nav.match(/class="mobile-tab/g)||[]).length,5);
 assert.ok(nav.includes('id="mobileMoreToggle"'));
 assert.ok(nav.includes('id="mobileMoreMenu"'));
 for(const name of ['audit','analytics','settings','fleet','users','requests'])assert.ok(nav.includes('data-tab="'+name+'"'));
 for(const name of ['fleet','users','requests'])assert.match(nav,new RegExp('data-tab="'+name+'" data-role-nav="admin"'));
 assert.ok(app.includes("document.querySelectorAll('[data-role-nav=\"admin\"]').forEach(x=>x.hidden=!isAdmin())"));
});
test('Viewer sees Entry disabled while Admin and Encoder can open it',()=>{
 for(const role of ['viewer','encoder','admin']){
  const {buttons,methods}=createUi(role,'overview');methods.syncMobileNav();
  assert.equal(buttons.mobileEntryTab.disabled,role==='viewer');
  assert.equal(buttons.mobileEntryTab.attributes['aria-disabled'],String(role==='viewer'));
 }
 assert.ok(app.includes("if(tab==='entry'&&!canWrite())return toast"));
});
test('More is active for nested tabs and closes on navigation',()=>{
 const {buttons,state,methods}=createUi('admin','audit');
 methods.syncMobileNav();
 assert.ok(buttons.mobileMoreToggle.classes.has('active'));
 methods.toggleMobileMore();
 assert.equal(buttons.mobileMoreMenu.hidden,false);
 assert.equal(buttons.mobileMoreToggle.attributes['aria-expanded'],'true');
 methods.closeMobileMore();
 assert.equal(buttons.mobileMoreMenu.hidden,true);
 assert.equal(buttons.mobileMoreToggle.attributes['aria-expanded'],'false');
 state.tab='reports';methods.syncMobileNav();
 assert.ok(!buttons.mobileMoreToggle.classes.has('active'));
 assert.ok(app.includes('state.tab=tab;closeMobileMore()'));
});
test('dashboard date range appears above paired KPIs and updates from selected weighing dates',()=>{
 assert.ok(html.indexOf('id="weighingDateRange"')<html.indexOf('id="kTotal"'));
 assert.ok(app.includes("$('weighingDateRange').textContent=range.fullDays?"));
 assert.ok(app.includes('const range=selectedWeighingRange(period,from,to,list);'));
 assert.equal((html.match(/class="kpi-pair"/g)||[]).length,4);
 assert.equal((html.match(/class="kpi-label-phone"/g)||[]).length,8);
 assert.ok(css.includes('.kpi-pair>.kpi:not(.kpi-daily) h3{font-size:clamp'));
 assert.ok(css.includes('grid-template-columns:repeat(2,minmax(0,1fr))'));
});
test('Existing weighting, period averages and safety logic remain unchanged',()=>{
 assert.ok(app.includes('const completedEntries=dayCount?list.filter'));
 assert.ok(app.includes("const ROLES = ['admin','viewer','encoder']"));
 assert.ok(app.includes("const DB_NAME = 'landfill-waste-weighing-v1'"));
 assert.ok(app.includes('function renderEnro(){'));
 assert.ok(app.includes('function renderAudit(){'));
 assert.ok(app.includes('function renderAttention('));
 assert.ok(app.includes("basis.textContent=dayCount"));
 const version=JSON.parse(fs.readFileSync('version.json','utf8')).version;
 assert.equal(version,'1.2.13');
 assert.ok(app.includes("const VERSION = '"+version+"'"));
});
test('Print view and desktop sidebar are preserved while mobile navigation is streamlined',()=>{
 assert.ok(html.includes('<aside class="sidebar">'));
 assert.ok(html.includes('id="logPrintSheet"'));
 assert.ok(css.includes('body.print-logbook #page-logbook .log-print-sheet'));
 assert.ok(css.includes('@media(max-width:900px)'));
 assert.ok(css.includes('.mobile-nav{display:grid;grid-template-columns:repeat(5,minmax(0,1fr))'));
 assert.ok(css.includes('.mobile-more-item[hidden]{display:none!important}'));
});
