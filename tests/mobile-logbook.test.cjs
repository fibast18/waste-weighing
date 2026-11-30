'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const app=fs.readFileSync('app.js','utf8');
const html=fs.readFileSync('index.html','utf8');
const css=fs.readFileSync('styles.css','utf8');
const begin=app.indexOf('/* MOBILE_LOGBOOK_HELPERS_START */');
const end=app.indexOf('/* MOBILE_LOGBOOK_HELPERS_END */',begin);
assert.ok(begin>=0&&end>begin,'Mobile Logbook renderers must be present');
const js=app.slice(begin,end+'/* MOBILE_LOGBOOK_HELPERS_END */'.length);
const escapeHTML=str=>String(str).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let role='viewer';
const entries=[
  {id:'event-1',date:'2026-10-01',time:'11:54',truckCode:'GT-10',driverName:'Test Driver',category:'nonbio',tareKg:5200,grossKg:7400,netKg:2200,notes:'Ticket note <unsafe>'},
  {id:'event-2',date:'2026-10-01',time:'12:25',truckCode:'GT-11',driverName:'Second Driver',category:'bio',tareKg:5200,grossKg:7500,netKg:2300,notes:''}
];
const render=new Function('fmt','escapeHTML','canCorrect','canWrite','isAdmin','state','auditDateTime','$','toast','currentEntries','inRange','attentionMatchedIds','filteredLog','document','window',
 js+'; return {loadTicketRemarks,logbookCardHTML,syncQueueCardHTML,logbookPrintHTML};')(
 n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:2}),
 escapeHTML,
 ()=>role!=='viewer',
 ()=>role!=='viewer',
 ()=>role==='admin',
 {entries},
 n=>new Date(Number(n)).toISOString(),
 ()=>({}),
 ()=>{},
 ()=>entries,
 ()=>true,
 ()=>({ids:new Set(['event-1'])}),
 ()=>entries,
 {body:{classList:{}}},
 {print(){}}
);
test('closed card shows date and weighing time, truck, Bio/Non-Bio and net kg',()=>{
 const out=render.logbookCardHTML(entries[0],null,null);
 assert.match(out,/<details class="log-load-card"/);
 assert.match(out,/<summary class="log-load-summary">/);
 const summary=out.split('</summary>')[0];
 for(const part of ['2026-10-01','11:54','GT-10','Non-Bio','2,200 kg'])assert.ok(summary.includes(part),part);
 assert.ok(!summary.includes('Test Driver'));
 assert.ok(!summary.includes('Ticket note'));
});
test('tap opens native accessible details: driver, tare, gross, ticket/remarks',()=>{
 const out=render.logbookCardHTML(entries[0],null,null,true);
 assert.match(out,/data-load-id="event-1" open/);
 for(const part of ['Driver','Test Driver','Tare','5,200 kg','Gross','7,400 kg','Ticket / remarks','Ticket note &lt;unsafe&gt;'])assert.ok(out.includes(part),part);
 assert.ok(!out.includes('<unsafe>'));
 assert.ok(!out.includes('<script>'));
});
test('viewers see read-only detail and no action buttons',()=>{
 role='viewer';
 const out=render.logbookCardHTML(entries[0],null,null);
 assert.ok(out.includes('Read-only access'));
 assert.ok(!out.includes('data-edit='));
 assert.ok(!out.includes('data-void='));
});
test('Encoders see permitted correction and void-request actions, not direct void',()=>{
 role='encoder';
 const out=render.logbookCardHTML(entries[0],null,null);
 assert.ok(out.includes('data-edit="event-1"'));
 assert.ok(out.includes('Request void'));
 assert.ok(!out.includes('>Void</button>'));
});
test('Admins can correct or void with existing delegated actions',()=>{
 role='admin';
 const out=render.logbookCardHTML(entries[0],null,null);
 assert.ok(out.includes('data-edit="event-1"'));
 assert.ok(out.includes('data-void="event-1"'));
 assert.ok(out.includes('>Void</button>'));
 assert.ok(app.includes("$('logMobileCards').addEventListener('click',handleLoadAction)"));
});
test('Bio card and missing ticket/remarks stay readable without invented ticket numbers',()=>{
 const out=render.logbookCardHTML(entries[1],null,null);
 assert.ok(out.includes('<span class="pill bio">Bio</span>'));
 assert.ok(out.includes('2,300 kg'));
 assert.ok(out.includes('Not recorded'));
});
test('sync review uses mobile cards and preserves missing-source warnings',()=>{
 const queued={id:'entries:event-1',store:'entries',recordId:'event-1',at:1700000000000};
 const card=render.syncQueueCardHTML(queued,null);
 assert.match(card,/log-load-missing/);
 assert.ok(card.includes('Source missing — investigate'));
 assert.ok(card.includes('Weight unknown'));
 assert.ok(!card.includes('data-pending-audit'));
 assert.ok(html.includes('id="syncMobileCards"'));
});
test('desktop full table, printed filtered full table and separate mobile cards coexist',()=>{
 for(const needle of ['id="logRows"','id="logMobileCards"','id="logPrintRows"','id="printLogbook"'])assert.ok(html.includes(needle));
 assert.ok(app.includes("const page=entries.slice(state.logPage*per"));
 assert.ok(app.includes('logbookPrintHTML(entries)'));
 assert.ok(css.includes('@media(max-width:760px)'));
 assert.ok(css.includes('#page-logbook #standardLogbook .log-table-scroll'));
 assert.ok(css.includes('body.print-logbook #page-logbook .log-print-sheet{display:block!important'));
 const printed=render.logbookPrintHTML(entries);
 assert.equal((printed.match(/<tr>/g)||[]).length,2);
 assert.ok(printed.includes('Ticket note &lt;unsafe&gt;'));
});
test('existing audit and weighing system unaffected',()=>{
 assert.ok(app.includes("const DB_NAME = 'landfill-waste-weighing-v1'"));
 assert.ok(app.includes("const ROLES = ['admin','viewer','encoder']"));
 assert.ok(app.includes('function renderAudit(){'));
 assert.ok(app.includes('function renderEnro(){'));
 const version=JSON.parse(fs.readFileSync('version.json','utf8')).version;
 assert.match(version,/^\d+\.\d+\.\d+$/);
 assert.ok(app.includes("const VERSION = '"+version+"'"));
});
