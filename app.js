'use strict';
/* Landfill Waste Weighing v1.2.13 — role-based Firebase Auth, offline-first audited weighings. */
const VERSION = '1.2.13';
const DB_NAME = 'landfill-waste-weighing-v1';
const STORES = ['entries', 'trucks', 'drivers', 'outbox', 'requests', 'monthlyReports'];
const state = {entries:[],trucks:[],drivers:[],outbox:[],requests:[],monthlyReports:[],enroSelection:'draft',enroReportError:'',editId:null,tab:'overview',logPage:0,auditPage:0,duplicateReview:null,latestSavedEntry:null};
const cloud = {configured:false,ready:false,connecting:false,db:null,fs:null,auth:null,authFns:null,user:null,role:null,unsubs:[],membershipUnsub:null,busy:false,error:'',members:[],firebaseApp:null,appFns:null,userCreateBusy:false};
const ROLES = ['admin','viewer','encoder'];
const hasRole = (...roles) => !!cloud.user && roles.includes(cloud.role);
const isAdmin = () => hasRole('admin');
const canWrite = () => hasRole('admin','encoder');
const canCorrect = e => isAdmin() || (hasRole('encoder') && e.createdBy===cloud.user.uid);
const allowedStore = store => store==='entries' ? canWrite() : store==='requests' ? canWrite() : isAdmin();
function requireRole(...roles){ if(!hasRole(...roles)){toast('Your account cannot perform this action.',true);return false;}return true; }
const $ = id => document.getElementById(id);
const fmt = n => new Intl.NumberFormat('en-PH',{maximumFractionDigits:2}).format(Number(n)||0);
const kg = n => `${fmt(n)} kg`;
const escapeHTML = v => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => globalThis.crypto?.randomUUID?.() || ('id-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
const num = v => Number(v);
const isNum = v => typeof v==='number' && Number.isFinite(v);
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d+'T00:00:00Z')) && new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const byDateDesc = (a,b) => (b.date+'T'+b.time).localeCompare(a.date+'T'+a.time) || b.createdAt-a.createdAt || b.id.localeCompare(a.id);
function phNow(){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));return {date:`${parts.year}-${parts.month}-${parts.day}`,time:`${parts.hour}:${parts.minute}`};}
function shift(d,days){const t=new Date(d+'T00:00:00Z');t.setUTCDate(t.getUTCDate()+days);return t.toISOString().slice(0,10);}
function weekStart(d){const dow=new Date(d+'T00:00:00Z').getUTCDay();return shift(d,-((dow+6)%7));}
function thisMonthEnd(){const first=phNow().date.slice(0,7)+'-01';return shift(shift(first,35).slice(0,7)+'-01',-1);}
function bounds(p){const today=phNow().date;if(p==='today')return [today,today];if(p==='week')return [weekStart(today),shift(weekStart(today),6)];if(p==='month')return [today.slice(0,7)+'-01',thisMonthEnd()];if(p==='custom')return [ $('dashFrom').value,$('dashTo').value];return ['', ''];}
function inRange(e,from,to){return (!from||e.date>=from)&&(!to||e.date<=to);}
/* DASHBOARD_RANGE_HELPERS_START: extracted by CI regression tests. */
function selectedWeighingRange(period,from,to,entries,today=phNow().date){
  if(period==='all'){
    const dates=entries.map(e=>e.date).filter(validDate).sort();
    if(!dates.length)return {from:'',to:'',today,elapsedTo:'',fullDays:0,elapsedDays:0};
    from=dates[0];
    to=dates[dates.length-1];
  }
  if(!validDate(from)||!validDate(to)||from>to){
    return {from,to,today,elapsedTo:'',fullDays:0,elapsedDays:0};
  }
  const fullDays=Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000)+1;
  const elapsedTo=to>today?today:to;
  const elapsedDays=elapsedTo>=from?Math.round((Date.parse(elapsedTo+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000)+1:0;
  return {from,to,today,elapsedTo,fullDays,elapsedDays};
}
function chartBuckets(range){
  if(!range.fullDays)return {mode:'day',buckets:[]};
  const mode=range.fullDays>366?'month':range.fullDays>93?'week':'day';
  const buckets=[];
  for(let from=range.from;from<=range.to;){
    let to=from;
    if(mode==='week')to=shift(weekStart(from),6);
    if(mode==='month'){
      const monthFirst=from.slice(0,7)+'-01';
      to=shift(shift(monthFirst,35).slice(0,7)+'-01',-1);
    }
    if(to>range.to)to=range.to;
    buckets.push({from,to,bio:0,nonbio:0,upcoming:from>range.today});
    from=shift(to,1);
  }
  return {mode,buckets};
}
/* DASHBOARD_RANGE_HELPERS_END */
function toast(message,isError=false){const el=$('toast');el.textContent=message;el.classList.toggle('error',!!isError);el.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('show'),4300);}
function safeError(err){return (err&&err.message)||String(err);}
let database;
function openDatabase(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,3);req.onupgradeneeded=()=>{for(const name of STORES)if(!req.result.objectStoreNames.contains(name))req.result.createObjectStore(name,{keyPath:'id'});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
function dbOp(store,mode,work){return new Promise((resolve,reject)=>{const tx=database.transaction(store,mode),object=tx.objectStore(store);let req,result;tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Storage transaction aborted'));try{req=work(object);}catch(e){tx.abort();reject(e);return;}if(req){req.onsuccess=()=>{result=req.result;};req.onerror=()=>reject(req.error);}});}
const localAll=store=>dbOp(store,'readonly',o=>o.getAll());
const localGet=(store,id)=>dbOp(store,'readonly',o=>o.get(id));
const localPut=(store,data)=>dbOp(store,'readwrite',o=>o.put(data));
const localDelete=(store,id)=>dbOp(store,'readwrite',o=>o.delete(id));
async function reload(){const [entries,trucks,drivers,outbox,requests,monthlyReports]=await Promise.all(STORES.map(localAll));Object.assign(state,{entries,trucks,drivers,outbox,requests,monthlyReports});renderAll();}
async function enqueue(store,record){const task={id:store+':'+record.id,store,recordId:record.id,at:Date.now()};await localPut('outbox',task);}
async function saveRecord(store,record,send=true){if(!allowedStore(store))throw Error('Role not permitted to edit '+store);await localPut(store,record);if(send)await enqueue(store,record);await reload();if(send)void flushOutbox();}
function headsAndConflicts(){return activeFromEvents(state.entries);}
/* ENRO_MONTHLY_HELPERS_START */
function monthBounds(month){
  if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return null;
  const from=month+'-01';
  const next=shift(shift(from,35).slice(0,7)+'-01',0);
  return {from,to:shift(next,-1)};
}
function priorMonth(month){
  const dates=monthBounds(month);
  return dates?shift(dates.from,-1).slice(0,7):'';
}
function activeFromEvents(events){
  const groups=new Map();
  for(const e of events){
    const root=e.rootId||e.id;
    if(!groups.has(root))groups.set(root,[]);
    groups.get(root).push(e);
  }
  const active=[],conflicts=[];
  for(const [root,history] of groups){
    const superseded=new Set(history.map(e=>e.supersedesId).filter(Boolean));
    const leaves=history.filter(e=>!superseded.has(e.id));
    if(leaves.length>1)conflicts.push(root);
    const top=[...leaves].sort((a,b)=>b.createdAt-a.createdAt||b.id.localeCompare(a.id))[0];
    if(top?.kind==='measurement')active.push(top);
  }
  return {active:active.sort(byDateDesc),conflicts};
}
function monthlyFigures(month,allActive){
  const dates=monthBounds(month);
  if(!dates)return null;
  const list=allActive.filter(e=>validDate(e.date)&&e.date>=dates.from&&e.date<=dates.to);
  const dailyMap=new Map();
  let bioKg=0,nonbioKg=0;
  for(const e of list){
    const amt=Number(e.netKg)||0;
    if(e.category==='bio')bioKg+=amt;
    else if(e.category==='nonbio')nonbioKg+=amt;
    let day=dailyMap.get(e.date);
    if(!day){day={date:e.date,bioKg:0,nonbioKg:0,trips:0};dailyMap.set(e.date,day);}
    if(e.category==='bio')day.bioKg+=amt;else if(e.category==='nonbio')day.nonbioKg+=amt;
    day.trips++;
  }
  const daily=[...dailyMap.values()].sort((a,b)=>a.date.localeCompare(b.date));
  const busiest=[...daily].sort((a,b)=>(b.bioKg+b.nonbioKg)-(a.bioKg+a.nonbioKg)||b.trips-a.trips||a.date.localeCompare(b.date)).slice(0,3);
  return {month,from:dates.from,to:dates.to,bioKg,nonbioKg,totalKg:bioKg+nonbioKg,trips:list.length,activeDays:daily.length,daily,busiest,sourceIds:list.map(e=>e.id).sort()};
}
function comparisonForMonth(month,active){
  const prev=monthlyFigures(priorMonth(month),active);
  return prev&&prev.trips?{month:prev.month,available:true,totalKg:prev.totalKg,bioKg:prev.bioKg,nonbioKg:prev.nonbioKg,trips:prev.trips}:{month:priorMonth(month),available:false,totalKg:null,bioKg:null,nonbioKg:null,trips:null};
}
function signedMonthlySnapshot(month,events,revision,user,createdAt){
  const {active,conflicts}=activeFromEvents(events);
  const current=monthlyFigures(month,active);
  if(!current||!current.trips)throw Error('No synced weighings were found for this month; missing records are not zero waste.');
  const conflictsInMonth=conflicts.filter(root=>events.some(e=>(e.rootId||e.id)===root&&e.date>=current.from&&e.date<=current.to));
  if(conflictsInMonth.length)throw Error('Conflicting correction histories exist this month. Resolve them before finalizing.');
  const previous=comparisonForMonth(month,active);
  const id=month+'-v'+String(revision).padStart(3,'0');
  return {id,month,revision,kind:'facility_received_monthly',status:'finalized',createdAt,createdBy:user.uid,createdByEmail:user.email||'',from:current.from,to:current.to,
    totalKg:current.totalKg,bioKg:current.bioKg,nonbioKg:current.nonbioKg,trips:current.trips,activeDays:current.activeDays,
    daily:current.daily,busiest:current.busiest,sourceIds:current.sourceIds,previous};
}
/* ENRO_MONTHLY_HELPERS_END */
const currentEntries=()=>headsAndConflicts().active;
const total=arr=>arr.reduce((sum,x)=>sum+x.netKg,0);
const split=arr=>({bio:total(arr.filter(e=>e.category==='bio')),nonbio:total(arr.filter(e=>e.category==='nonbio'))});
function sortName(a,b,key){return String(a[key]).localeCompare(String(b[key]));}
function activeTrucks(){return [...state.trucks].filter(t=>t.active).sort((a,b)=>sortName(a,b,'code'));}
function activeDrivers(){return [...state.drivers].filter(d=>d.active).sort((a,b)=>sortName(a,b,'name'));}
function selectOptions(select,items,label,anyLabel,selected){select.innerHTML=`<option value="${anyLabel==='All trucks'?'all':''}">${escapeHTML(anyLabel)}</option>`+items.map(it=>`<option value="${escapeHTML(it.id)}">${escapeHTML(it[label])}</option>`).join('');if(selected!=null)select.value=selected;}
function refreshSelectors(){const values={truck:$('entryTruck').value,driver:$('entryDriver').value,log:$('logTruck').value,report:$('reportTruck').value};selectOptions($('entryTruck'),activeTrucks(),'code','Choose truck',values.truck);selectOptions($('entryDriver'),activeDrivers(),'name','Choose driver',values.driver);selectOptions($('logTruck'),[...state.trucks].sort((a,b)=>sortName(a,b,'code')),'code','All trucks',values.log);selectOptions($('reportTruck'),[...state.trucks].sort((a,b)=>sortName(a,b,'code')),'code','All trucks',values.report);}
/* MOBILE_NAV_HELPERS_START */
const MOBILE_PRIMARY_TABS=['overview','entry','logbook','reports'];
const MOBILE_ADMIN_TABS=['fleet','users','requests'];
function closeMobileMore(){
  const menu=$('mobileMoreMenu');
  menu.hidden=true;
  $('mobileMoreToggle').setAttribute('aria-expanded','false');
}
function toggleMobileMore(){
  const menu=$('mobileMoreMenu');
  const open=menu.hidden;
  menu.hidden=!open;
  $('mobileMoreToggle').setAttribute('aria-expanded',String(open));
}
function syncMobileNav(){
  const entry=$('mobileEntryTab');
  entry.disabled=!canWrite();
  entry.setAttribute('aria-disabled',String(!canWrite()));
  entry.title=canWrite()?'Record a truck load':'Entry requires Admin or Encoder access';
  const moreActive=!MOBILE_PRIMARY_TABS.includes(state.tab);
  $('mobileMoreToggle').classList.toggle('active',moreActive);
  $('mobileMoreToggle').setAttribute('aria-current',moreActive?'page':'false');
}
/* MOBILE_NAV_HELPERS_END */
function showTab(tab){if(!cloud.role)return; if(!['overview','entry','logbook','audit','reports','analytics','fleet','settings','users','requests'].includes(tab))return;if(['fleet','users','requests'].includes(tab)&&!isAdmin())return toast('Admin access required.',true);if(tab==='entry'&&!canWrite())return toast('Read-only access for Viewer.',true);state.tab=tab;closeMobileMore();$('quickAdd').hidden=!canWrite()||tab==='entry';document.querySelectorAll('.tab-page').forEach(el=>el.classList.toggle('active',el.id==='page-'+tab));document.querySelectorAll('[data-tab]').forEach(el=>el.classList.toggle('active',el.dataset.tab===tab));syncMobileNav();const titles={overview:'Dashboard Overview',entry:'New Weighing Entry',logbook:'Delivery Logbook',audit:'Audit Trail',reports:'Reports & Exports',analytics:'AI Analytics',fleet:'Fleet & Drivers',settings:'Settings & Sync',users:'User & Role Management',requests:'Void Requests'};$('pageTitle').textContent=titles[tab];window.scrollTo({top:0,behavior:'instant'});if(tab==='audit')renderAudit();if(tab==='reports')renderReport();if(tab==='analytics')renderAnalytics();if(tab==='users')renderUsers();if(tab==='requests')renderRequests();}
function renderAll(){refreshSelectors();renderOverview();renderLogbook();renderAudit();renderReport();renderAnalytics();renderFleet();renderStorage();renderUsers();renderRequests();renderPermissions();updateStatuses();renderEntrySaveStatus();}
function renderOverview(){let period=$('period').value,[from,to]=bounds(period);$('dashboardCustom').hidden=period!=='custom';let list=currentEntries().filter(e=>inRange(e,from,to));let sums=split(list);renderAttention(list,from,to,period);$('kTotal').textContent=kg(sums.bio+sums.nonbio);$('kBio').textContent=kg(sums.bio);$('kNonbio').textContent=kg(sums.nonbio);$('kLoads').textContent=fmt(list.length);$('kPeriod').textContent=from?`${from} to ${to}`:'All recorded loads';$('kBioShare').textContent=(total(list)?Math.round(sums.bio/total(list)*100):0)+'% of waste';$('kNonShare').textContent=(total(list)?Math.round(sums.nonbio/total(list)*100):0)+'% of waste';$('kAvg').textContent=kg(list.length?total(list)/list.length:0)+' average/load';
const range=selectedWeighingRange(period,from,to,list);
$('weighingDateRange').textContent=range.fullDays?range.from+' to '+range.to:period==='all'?'No recorded weighing dates':'Choose a valid weighing date range';
const dayCount=range.elapsedDays;
const completedEntries=dayCount?list.filter(e=>validDate(e.date)&&e.date>=range.from&&e.date<=range.elapsedTo):[];
const completedSums=split(completedEntries);
const completedTotal=total(completedEntries);
const basisLines=[
  ['kDailyTotal',completedTotal,'kg'],
  ['kDailyBio',completedSums.bio,'kg'],
  ['kDailyNonbio',completedSums.nonbio,'kg'],
  ['kDailyLoads',completedEntries.length,'loads']
];
for(const [id,amount,unit] of basisLines){
  const value=$(id);
  value.textContent=dayCount?fmt(amount/dayCount)+(unit==='loads'?' loads/day':' kg/day'):'—';
  const basis=value.closest('.kpi-daily').querySelector('[data-average-days]');
  basis.textContent=dayCount
    ? fmt(amount)+' '+unit+' ÷ '+fmt(dayCount)+' '+(range.elapsedDays<range.fullDays?'elapsed':'calendar')+' day'+(dayCount===1?'':'s')
    : 'No elapsed weighing dates in this selection';
}
const groups=new Map();for(const e of list){const g=groups.get(e.truckCode)||{code:e.truckCode,count:0,net:0};g.count++;g.net+=e.netKg;groups.set(e.truckCode,g);}let trucks=[...groups.values()].sort((a,b)=>b.net-a.net);$('truckBreakdown').innerHTML=trucks.length?trucks.map(g=>`<tr><td>${escapeHTML(g.code)}</td><td class="number">${fmt(g.count)}</td><td class="number"><strong>${fmt(g.net)}</strong></td></tr>`).join(''):'<tr><td colspan="3" class="empty-row">No deliveries for this period.</td></tr>';$('recentRows').innerHTML=list.length?list.slice(0,6).map(e=>`<tr><td>${escapeHTML(e.date)} ${escapeHTML(e.time)}</td><td>${escapeHTML(e.truckCode)}</td><td>${escapeHTML(e.driverName)}</td><td><span class="pill ${e.category}">${e.category==='bio'?'Bio':'Non-Bio'}</span></td><td class="number"><strong>${fmt(e.netKg)} kg</strong></td></tr>`).join(''):'<tr><td colspan="5" class="empty-row">No deliveries yet. Record your first load.</td></tr>';drawChart(list,period,from,to);
if(!list.length){
  for(const id of ['kTotal','kBio','kNonbio','kLoads','kAvg','kBioShare','kNonShare','kDailyTotal','kDailyBio','kDailyNonbio','kDailyLoads'])$(id).textContent='—';
  $('kPeriod').textContent=(from?from+' to '+to:'Selected dates')+' • No weighings recorded; waste amount unknown';
  document.querySelectorAll('[data-average-days]').forEach(el=>el.textContent='No recorded loads; not proof of zero waste');
}}
function drawChart(entries,period,from,to){
  const svg=$('dailyChart');
  const range=selectedWeighingRange(period,from,to,entries);
  const {mode,buckets}=chartBuckets(range);
  const coverage=$('chartCoverage');
  const subtitle=$('trendSubtitle');
  if(!buckets.length){
    svg.style.width='100%';
    svg.style.minWidth='0';
    svg.setAttribute('viewBox','0 0 720 260');
    svg.innerHTML='<title>No valid weighing date range</title><text x="360" y="130" text-anchor="middle" fill="#8a9ba7" font-size="15">Choose a valid weighing date range to see the trend</text>';
    subtitle.textContent='Kilograms by weighing date';
    coverage.textContent=period==='all'?'No recorded weighing dates yet.':'Select a valid beginning and ending weighing date.';
    return;
  }
  const dateBuckets=new Map();
  for(const b of buckets){
    for(let date=b.from;date<=b.to;date=shift(date,1))dateBuckets.set(date,b);
  }
  for(const e of entries){
    const bucket=dateBuckets.get(e.date);
    if(bucket&&(e.category==='bio'||e.category==='nonbio'))bucket[e.category]+=Number(e.netKg)||0;
  }
  const barWidth=mode==='day'?30:mode==='week'?50:68;
  const left=58,right=20,base=218,height=184;
  const width=Math.max(720,left+right+buckets.length*barWidth);
  const high=Math.max(1,...buckets.map(b=>b.bio+b.nonbio))*1.15;
  const step=(width-left-right)/buckets.length;
  const parts=['<title>Waste weighed during '+range.from+' to '+range.to+'; all dates included; missing weighings are unknown, not confirmed zero waste</title>'];
  for(let i=0;i<=4;i++){
    const y=base-height*i/4;
    parts.push('<line x1="'+left+'" x2="'+(width-right)+'" y1="'+y+'" y2="'+y+'" stroke="#e6edf2"/>');
    parts.push('<text x="'+(left-8)+'" y="'+(y+4)+'" text-anchor="end" fill="#8293a2" font-size="11">'+fmt(Math.round(high*i/4))+'</text>');
  }
  const labelEvery=Math.max(1,Math.ceil(buckets.length/20));
  buckets.forEach((b,i)=>{
    const x=left+i*step+step*.15, bw=step*.70;
    const blue=b.nonbio/high*height, green=b.bio/high*height;
    const zero=b.bio+b.nonbio===0;
    if(b.upcoming){
      parts.push('<rect x="'+x+'" y="'+(base-height)+'" width="'+bw+'" height="'+height+'" fill="#f1f5f8" opacity=".8"><title>Upcoming weighing date: '+b.from+(b.from===b.to?'':' to '+b.to)+'</title></rect>');
    }
    if(zero)parts.push('<rect x="'+x+'" y="'+(base-3)+'" width="'+bw+'" height="3" fill="'+(b.upcoming?'#cbd5dc':'#9bb3c4')+'"><title>'+b.from+(b.from===b.to?'':' to '+b.to)+': No weighing recorded; waste quantity unknown'+(b.upcoming?' (upcoming)':'')+'</title></rect>');
    if(blue>0)parts.push('<rect x="'+x+'" y="'+(base-blue)+'" width="'+bw+'" height="'+blue+'" rx="2" fill="#367fc5"><title>'+b.from+(b.from===b.to?'':' to '+b.to)+': Non-Bio '+fmt(b.nonbio)+' kg</title></rect>');
    if(green>0)parts.push('<rect x="'+x+'" y="'+(base-blue-green)+'" width="'+bw+'" height="'+green+'" rx="2" fill="#249982"><title>'+b.from+(b.from===b.to?'':' to '+b.to)+': Bio '+fmt(b.bio)+' kg</title></rect>');
    if(i%labelEvery===0||i===buckets.length-1){
      const text=mode==='month'?b.from.slice(0,7):b.from.slice(5);
      parts.push('<text x="'+(x+bw/2)+'" y="'+(base+20)+'" text-anchor="middle" fill="#718596" font-size="10">'+text+'</text>');
    }
  });
  svg.setAttribute('viewBox','0 0 '+width+' 260');
  svg.style.width=width+'px';
  svg.style.minWidth=width+'px';
  svg.innerHTML=parts.join('');
  const unit=mode==='day'?'daily totals':mode==='week'?'weekly totals':'monthly totals';
  subtitle.textContent='Kilograms • '+unit;
  coverage.textContent='Weighing dates '+range.from+' to '+range.to+' • '+fmt(range.fullDays)+' calendar days covered • '+buckets.length+' '+(mode==='day'?'daily':mode==='week'?'weekly':'monthly')+' bars'+(range.elapsedDays<range.fullDays?' • pale sections mark upcoming dates':'')+'. Scroll sideways to see the full period.';
}
function entryNet(){const tare=$('entryTare').value,gross=$('entryGross').value;const valid=tare!==''&&gross!==''&&Number(tare)>=0&&Number(gross)>=0;const net=valid?Number(gross)-Number(tare):0;$('entryNet').textContent=valid&&net>=0?kg(net):'—';$('weightError').textContent=valid&&net<0?'Gross weight cannot be lower than empty truck weight.':'';return valid&&net>=0?net:null;}
/* QUICK_ENTRY_HELPERS_START */
function setEntryCategory(category){
  const value=['bio','nonbio'].includes(category)?category:'';
  $('entryType').value=value;
  document.querySelectorAll('[data-entry-category]').forEach(button=>{
    const selected=button.dataset.entryCategory===value;
    button.setAttribute('aria-pressed',String(selected));
    button.classList.toggle('selected',selected);
  });
  $('entryCategoryError').textContent=value?'':'';
}
function updateStandardTareHint(){
  const truck=state.trucks.find(t=>t.id===$('entryTruck').value);
  $('standardTareHint').textContent=truck
    ? 'Fleet standard: '+fmt(truck.tareKg)+' kg. Replace with actual scale ticket tare when different.'
    : 'Auto-filled when you select a truck. Replace with actual scale ticket tare when different.';
}
/* QUICK_ENTRY_HELPERS_END */
function resetEntry(){state.latestSavedEntry=null;$('entrySaveResult').hidden=true;$('entryInputArea').hidden=false;state.editId=null;$('entryForm').reset();const now=phNow();$('entryDate').value=now.date;$('entryTime').value=now.time;$('entryHeading').textContent='Record a truck weighing';$('editIndicator').textContent='New weighing record';$('saveEntry').textContent='Save load';setEntryCategory('');updateStandardTareHint();entryNet();}
function editEntry(id){state.latestSavedEntry=null;$('entrySaveResult').hidden=true;$('entryInputArea').hidden=false;const entry=currentEntries().find(e=>e.id===id);if(!entry)return toast('Entry not found.',true);if(!canCorrect(entry))return toast('You may correct only your own weighings; Admin can correct any.',true);state.editId=id;showTab('entry');const truck=state.trucks.find(t=>t.id===entry.truckId),driver=state.drivers.find(d=>d.id===entry.driverId);if(truck&&!truck.active){$('entryTruck').insertAdjacentHTML('beforeend',`<option value="${escapeHTML(truck.id)}">${escapeHTML(truck.code)} (inactive)</option>`);}if(driver&&!driver.active){$('entryDriver').insertAdjacentHTML('beforeend',`<option value="${escapeHTML(driver.id)}">${escapeHTML(driver.name)} (inactive)</option>`);}Object.entries({entryDate:entry.date,entryTime:entry.time,entryTruck:entry.truckId,entryDriver:entry.driverId,entryType:entry.category,entryTare:entry.tareKg,entryGross:entry.grossKg,entryNotes:entry.notes||''}).forEach(([k,v])=>$(k).value=v);$('entryHeading').textContent='Correct a weighing record';$('editIndicator').textContent='Correction: original preserved';$('saveEntry').textContent='Save correction';setEntryCategory(entry.category);updateStandardTareHint();entryNet();}
/* SAVE_CONFIRMATION_HELPERS_START */
function entrySyncReceipt(entryId,outbox){
  if(!entryId)return null;
  return outbox.some(task=>task.store==='entries'&&task.recordId===entryId)
    ? 'Saved on this device · waiting to sync'
    : 'Synced';
}
/* SAVE_CONFIRMATION_HELPERS_END */
function renderEntrySaveStatus(){
  const saved=state.latestSavedEntry;
  if(!saved)return;
  const message=entrySyncReceipt(saved.id,state.outbox);
  const pending=message!=='Synced';
  const label=$('entrySaveSyncStatus');
  label.textContent=message;
  label.className='entry-save-sync-status '+(pending?'pending':'synced');
  $('entrySaveSyncNote').textContent=pending
    ? (cloud.error?'Your record is saved on this device, but synchronization needs attention. Check the pending-sync indicator.':'Cloud sync is still pending. The record remains stored on this device.')
    : 'Firebase has acknowledged this record. It is safely synchronized.';
}
function showEntrySaveResult(record,corrected){
  state.latestSavedEntry={id:record.id,record,corrected};
  $('entrySaveTitle').textContent=corrected?'Correction recorded':'Weighing recorded';
  $('entrySaveDetails').textContent=record.date+' '+record.time+' • '+record.truckCode+' • '+kg(record.netKg)+' • '+(record.category==='bio'?'Biodegradable':'Non-biodegradable');
  $('entryInputArea').hidden=true;
  $('entrySaveResult').hidden=false;
  renderEntrySaveStatus();
}
async function submitEntry(event){event.preventDefault();if(!requireRole('admin','encoder'))return;const truck=state.trucks.find(t=>t.id===$('entryTruck').value),driver=state.drivers.find(d=>d.id===$('entryDriver').value),net=entryNet(),date=$('entryDate').value,time=$('entryTime').value,tare=num($('entryTare').value),gross=num($('entryGross').value);if(!truck||!driver)return toast('Choose a registered truck and driver.',true);if(!['bio','nonbio'].includes($('entryType').value)){$('entryCategoryError').textContent='Select Bio or Non-Bio before saving.';$('entryCategoryBio').focus();return toast('Choose Bio or Non-Bio.',true);}if(!validDate(date)||!validTime(time)||net===null||!isNum(tare)||!isNum(gross))return toast('Check the date, time and scale readings.',true);if(net===0&&!confirm('The calculated waste weight is 0 kg. Save anyway?'))return;const prev=state.editId?currentEntries().find(e=>e.id===state.editId):null;if(state.editId&&!prev)return toast('The original record has changed. Reopen it from Logbook.',true);if(prev&&!canCorrect(prev))return toast('You cannot correct this record.',true);const id=uid();const rec={id,kind:'measurement',rootId:prev?(prev.rootId||prev.id):id,supersedesId:prev?.id||'',truckId:truck.id,truckCode:truck.code,driverId:driver.id,driverName:driver.name,date,time,category:$('entryType').value,tareKg:tare,grossKg:gross,netKg:net,notes:$('entryNotes').value.trim(),createdAt:Date.now(),createdBy:cloud.user.uid,deviceId:deviceId()};try{
  $('saveEntry').disabled=true;
  await saveRecord('entries',rec);
  resetEntry();
  showEntrySaveResult(rec,!!prev);
}catch(e){
  toast('Could not save entry: '+safeError(e),true);
}finally{$('saveEntry').disabled=false;}}
async function voidEntry(id){
  const entry=currentEntries().find(e=>e.id===id);
  if(!entry||!requireRole('admin','encoder'))return;
  const reason=prompt(`Reason for voiding ${entry.truckCode} on ${entry.date} at ${entry.time}?\nOriginal record remains in the audit trail.`);
  if(reason===null)return;if(!reason.trim())return toast('A reason is required.',true);
  if(!isAdmin()){
    if(state.requests.some(r=>r.entryId===entry.id&&r.status==='pending'))return toast('A void request for this weighing is already pending.',true);
    const request={id:uid(),entryId:entry.id,rootId:entry.rootId||entry.id,reason:reason.trim().slice(0,900),createdBy:cloud.user.uid,createdAt:Date.now(),status:'pending',reviewedBy:'',reviewedAt:0,decisionNote:'',resolutionEventId:''};
    try{await saveRecord('requests',request);toast('Void request submitted for Admin review. The weighing remains active.');}catch(e){toast(safeError(e),true);}
    return;
  }
  const rec={...entry,id:uid(),rootId:entry.rootId||entry.id,supersedesId:entry.id,kind:'void',notes:'VOID REASON: '+reason.trim().slice(0,900),createdAt:Date.now(),createdBy:cloud.user.uid,deviceId:deviceId()};
  try{await saveRecord('entries',rec);toast('Entry voided. Original audit event preserved.');}catch(e){toast(safeError(e),true);}
}
function findPossibleDuplicates(entries){
  const buckets=new Map();
  for(const e of entries){
    const key=JSON.stringify([e.date,e.time,e.truckId,e.category,e.netKg]);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(e);
  }
  const groups=[...buckets.values()].filter(group=>group.length>1)
    .sort((a,b)=>byDateDesc(a[0],b[0]));
  const ids=new Set(),labels=new Map();
  groups.forEach((group,i)=>group.forEach(e=>{ids.add(e.id);labels.set(e.id,i+1);}));
  return {groups,ids,labels,count:groups.reduce((n,g)=>n+g.length-1,0)};
}
/* NEEDS_ATTENTION_HELPERS_START */
function attentionChecks(entries,trucks){
  const duplicates=findPossibleDuplicates(entries);
  const tare=entries.filter(e=>{
    const truck=trucks.find(t=>t.id===e.truckId);
    return truck&&truck.tareKg>0&&Math.abs(truck.tareKg-e.tareKg)/truck.tareKg>.1;
  });
  const average=entries.length?total(entries)/entries.length:0;
  const heavy=entries.length>4&&average>0?entries.filter(e=>e.netKg>average*2.5):[];
  return {duplicates,tare,heavy,average};
}
function attentionMatchedIds(kind,entries,trucks){
  const checks=attentionChecks(entries,trucks);
  const selected=kind==='duplicates'?checks.duplicates.ids:kind==='tare'?new Set(checks.tare.map(e=>e.id)):kind==='heavy'?new Set(checks.heavy.map(e=>e.id)):new Set();
  return {checks,ids:selected};
}
/* NEEDS_ATTENTION_HELPERS_END */
function renderAttention(list,from,to,period){
  const results=attentionChecks(list,state.trucks);
  const counts={
    duplicates:results.duplicates.count,
    tare:results.tare.length,
    heavy:results.heavy.length,
    sync:state.outbox.length
  };
  for(const [kind,value] of Object.entries(counts)){
    const field=$('attention-'+kind);
    field.textContent=kind!=='sync'&&!list.length?'—':fmt(value);
    const btn=field.closest('button');
    btn.classList.toggle('attention-has-flags',value>0);
    btn.setAttribute('aria-label',btn.dataset.attention+' — '+(kind!=='sync'&&!list.length?'no weighings available to check':fmt(value)+' flagged or queued'));
  }
  $('attentionPeriod').textContent=period==='all'?'Weight checks: all loaded weighing dates':`Weight checks: weighing dates ${from||'unspecified'} to ${to||'unspecified'}`;
  $('attentionContext').textContent=list.length
    ? 'Review flags only. They are not deletions and do not prove a weighing is wrong. Sync count is for this device across all dates.'
    : 'No recorded weighings in this range on this device. This is missing information, not confirmation of zero waste. Sync count covers all dates on this device.';
  $('attentionSyncDetails').textContent=state.outbox.some(item=>!['entries','requests','trucks','drivers'].includes(item.store)||!state[item.store]?.some(r=>r.id===item.recordId))
    ? 'At least one queued source is missing — investigate; not zero waste.'
    : 'Queued locally; use Sync now when online.';
}
function reviewAttention(kind,source='overview'){
  const allowed=['duplicates','tare','heavy','sync'];
  if(!allowed.includes(kind))return;
  let period='',from='',to='',list=[];
  if(kind!=='sync'){
    const p=source==='analytics'?$('aiPeriod').value:$('period').value;
    [from,to]=p==='all'?['','']:bounds(p);
    period=p==='all'?'All recorded weighing dates':(source==='analytics'?$('aiPeriod'):$('period')).selectedOptions[0]?.textContent.trim()||'Selected weighing dates';
    list=currentEntries().filter(e=>inRange(e,from,to));
    const {ids}=attentionMatchedIds(kind,list,state.trucks);
    if(!ids.size){toast(list.length?'No records currently match this flag.':'No weighing records available to review for this range. Missing data is not zero waste.');return;}
  }else if(!state.outbox.length){toast('No local records are currently waiting to synchronize on this device.');return;}
  state.duplicateReview={kind,from,to,period};
  $('logSearch').value='';$('logType').value='all';$('logTruck').value='all';
  state.logPage=0;showTab('logbook');renderLogbook();
}

function reviewDuplicates(){reviewAttention('duplicates','analytics');}
function clearDuplicateReview(){state.duplicateReview=null;state.logPage=0;renderLogbook();}
function filteredLog(reviewIds=null){
  const q=$('logSearch').value.trim().toLowerCase(),type=$('logType').value,truckId=$('logTruck').value;
  return currentEntries().filter(e=>(!reviewIds||reviewIds.has(e.id))&&(type==='all'||e.category===type)&&(truckId==='all'||e.truckId===truckId)&&(!q||[e.date,e.time,e.truckCode,e.driverName,e.notes].some(s=>String(s).toLowerCase().includes(q))));
}
/* MOBILE_LOGBOOK_HELPERS_START */
function loadTicketRemarks(entry){
  const pieces=[];
  if(entry.ticketNo)pieces.push('Ticket: '+entry.ticketNo);
  if(entry.notes)pieces.push(entry.notes);
  return pieces.join(' • ')||'Not recorded';
}
function logbookCardHTML(entry,review,matches,opened=false){
  const bio=entry.category==='bio';
  const category=bio?'Bio':'Non-Bio';
  const group=review?.kind==='duplicates'&&matches?.checks.duplicates.labels.has(entry.id)
    ? '<span class="log-card-match">Match group '+fmt(matches.checks.duplicates.labels.get(entry.id))+'</span>'
    : '';
  const actions=[
    canCorrect(entry)?'<button type="button" class="btn btn-secondary btn-small" data-edit="'+escapeHTML(entry.id)+'">Correct</button>':'',
    canWrite()?'<button type="button" class="btn btn-secondary btn-small" data-void="'+escapeHTML(entry.id)+'">'+(isAdmin()?'Void':'Request void')+'</button>':''
  ].filter(Boolean).join('');
  return '<details class="log-load-card" data-load-id="'+escapeHTML(entry.id)+'"'+(opened?' open':'')+'>'+
    '<summary class="log-load-summary">'+
      '<span class="log-card-datetime"><span class="log-card-date">'+escapeHTML(entry.date)+'</span><strong>'+escapeHTML(entry.time)+'</strong></span>'+
      '<span class="log-card-truck"><strong>'+escapeHTML(entry.truckCode||'Unknown truck')+'</strong><span class="pill '+(bio?'bio':'nonbio')+'">'+category+'</span>'+group+'</span>'+
      '<span class="log-card-net"><strong>'+fmt(entry.netKg)+' kg</strong><span class="log-card-detail-cue">Details <span aria-hidden="true">⌄</span></span></span>'+
    '</summary>'+
    '<div class="log-load-details"><dl class="log-load-facts">'+
      '<div><dt>Driver</dt><dd>'+escapeHTML(entry.driverName||'Not recorded')+'</dd></div>'+
      '<div><dt>Tare</dt><dd>'+fmt(entry.tareKg)+' kg</dd></div>'+
      '<div><dt>Gross</dt><dd>'+fmt(entry.grossKg)+' kg</dd></div>'+
      '<div class="log-load-remarks"><dt>Ticket / remarks</dt><dd>'+escapeHTML(loadTicketRemarks(entry))+'</dd></div>'+
      '</dl><div class="log-card-actions">'+(actions||'<span class="muted small">Read-only access</span>')+'</div></div>'+
    '</details>';
}
function syncQueueCardHTML(item,record,opened=false){
  const isEntry=item.store==='entries';
  const label=isEntry?'Weighing event':item.store==='requests'?'Void request':item.store==='trucks'?'Truck setup':item.store==='drivers'?'Driver setup':'Unknown source';
  const missing=!record;
  const truck=isEntry?(record?.truckCode||'Unknown truck'):item.store==='requests'?(state.entries.find(e=>e.id===record?.entryId)?.truckCode||'Void request'):(record?.code||record?.name||'Unknown source');
  const amount=isEntry&&record?.netKg!=null?fmt(record.netKg)+' kg':'Weight unknown';
  const details=isEntry&&record?(record.date+' '+record.time+' • '+(record.driverName||'Unknown driver')):label;
  const key=isEntry?'entry:'+item.recordId:item.store==='requests'?'request:'+item.recordId+':created':'';
  return '<details class="log-load-card'+(missing?' log-load-missing':'')+'" data-queue-id="'+escapeHTML(item.id)+'"'+(opened?' open':'')+'>'+
    '<summary class="log-load-summary">'+
      '<span class="log-card-datetime"><strong>'+escapeHTML(auditDateTime(item.at))+'</strong></span>'+
      '<span class="log-card-truck"><strong>'+escapeHTML(truck)+'</strong><span class="small muted">'+escapeHTML(label)+'</span></span>'+
      '<span class="log-card-net"><strong>'+escapeHTML(amount)+'</strong><span class="log-card-detail-cue">Details ⌄</span></span>'+
    '</summary><div class="log-load-details"><dl class="log-load-facts">'+
      '<div><dt>Status</dt><dd>'+(missing?'Source missing — investigate':'Waiting to sync')+'</dd></div>'+
      '<div><dt>Details</dt><dd>'+escapeHTML(details)+'</dd></div>'+
      '<div class="log-load-remarks"><dt>Record ID</dt><dd>'+escapeHTML(item.recordId)+'</dd></div>'+
      '</dl><div class="log-card-actions">'+(!missing&&key?'<button type="button" class="btn btn-secondary btn-small" data-pending-audit="'+escapeHTML(key)+'">View audit</button>':'<span class="muted small">No automatic deletion</span>')+'</div></div></details>';
}
function logbookPrintHTML(entries){
  return entries.map(e=>'<tr>'+
    '<td>'+escapeHTML(e.date)+' '+escapeHTML(e.time)+'</td>'+
    '<td>'+escapeHTML(e.truckCode||'')+'</td>'+
    '<td>'+escapeHTML(e.driverName||'')+'</td>'+
    '<td>'+(e.category==='bio'?'Bio':'Non-Bio')+'</td>'+
    '<td class="number">'+fmt(e.tareKg)+'</td>'+
    '<td class="number">'+fmt(e.grossKg)+'</td>'+
    '<td class="number"><strong>'+fmt(e.netKg)+'</strong></td>'+
    '<td class="log-print-remarks">'+escapeHTML(loadTicketRemarks(e))+'</td></tr>').join('');
}
function printLogbook(){
  if(state.duplicateReview?.kind==='sync')return toast('Select weighing records to print, not the local sync queue.',true);
  const review=state.duplicateReview;
  const matched=review?attentionMatchedIds(review.kind||'duplicates',currentEntries().filter(e=>inRange(e,review.from,review.to)),state.trucks):null;
  const entries=filteredLog(matched?.ids||null);
  $('logPrintRows').innerHTML=entries.length?logbookPrintHTML(entries):'<tr><td colspan="8">No matching weighings recorded. Missing records are not zero waste.</td></tr>';
  $('logPrintBasis').textContent=fmt(entries.length)+' active weighing records • '+(review?'Flagged review: '+review.period:'Current Logbook filters')+' • Printed '+auditDateTime(Date.now());
  document.body.classList.remove('print-ledger','print-enro');
  document.body.classList.add('print-logbook');
  window.print();
}
/* MOBILE_LOGBOOK_HELPERS_END */

function renderLogbook(){
  const review=state.duplicateReview;
  const isSync=review?.kind==='sync';
  $('logDuplicateReview').hidden=!review;
  $('syncReviewPanel').hidden=!isSync;
  $('standardLogbook').hidden=!!isSync;
  if(isSync){
    $('logReviewTitle').textContent='Device records waiting to sync';
    const pending=state.outbox.slice().sort((a,b)=>a.at-b.at);
    const rows=pending.map(item=>{
      const record=state[item.store]?.find(r=>r.id===item.recordId);
      const missing=!record;
      const isEntry=item.store==='entries';
      const label=item.store==='entries'?'Weighing event':item.store==='requests'?'Void request':item.store==='trucks'?'Truck setup':item.store==='drivers'?'Driver setup':'Unknown source';
      const name=missing?'Source record missing':isEntry?(record.truckCode||'Truck code unavailable'):item.store==='requests'?(state.entries.find(e=>e.id===record.entryId)?.truckCode||'Void request'):record.code||record.name||'—';
      const weight=isEntry&&!missing&&record.netKg!=null?fmt(record.netKg)+' kg':'Unknown — not zero waste';
      const detail=missing?'No local source record; queue retained for manual recovery':isEntry?(record.date+' '+record.time+' • '+(record.driverName||'Unknown driver')+' • '+(record.kind==='void'?'Void event':'Weighing event')):item.store==='requests'?'Request pending synchronization': 'Master record change pending sync';
      const key=isEntry?'entry:'+item.recordId:item.store==='requests'?'request:'+item.recordId+':created':'';
      return `<tr class="${missing?'attention-missing-row':''}"><td>${escapeHTML(auditDateTime(item.at))}</td><td>${escapeHTML(label)}</td><td><strong>${escapeHTML(name)}</strong><div class="small muted">${escapeHTML(detail)}</div></td><td class="number">${escapeHTML(weight)}</td><td><code>${escapeHTML(item.recordId)}</code></td><td>${missing?'<span class="pill attention-missing">Missing source — investigate</span>':key?`<button type="button" class="action-link" data-pending-audit="${escapeHTML(key)}">View audit</button>`:'Awaiting sync'}</td></tr>`;
    });
    $('syncReviewRows').innerHTML=rows.length?rows.join(''):'<tr><td class="empty-row" colspan="6">No queued operations on this device.</td></tr>';
    const syncCards=$('syncMobileCards');
    const expanded=new Set([...syncCards.querySelectorAll('details[open][data-queue-id]')].map(x=>x.dataset.queueId));
    syncCards.innerHTML=pending.length?pending.map(item=>syncQueueCardHTML(item,state[item.store]?.find(r=>r.id===item.recordId),expanded.has(item.id))).join(''):'<p class="log-mobile-empty">No records waiting to synchronize on this device.</p>';
    $('syncReviewSummary').textContent=`${fmt(pending.length)} queued operation(s) on this device across all weighing dates. A missing local source is unknown—not a zero-weight load. Do not clear browser data until all pending records are investigated and synchronized.`;
    $('logDuplicateSummary').textContent='Each queued source is listed below. Nothing is deleted by this review. If a local record is missing, synchronization stops and the queue item remains for investigation.';
    return;
  }
  const matches=review?attentionMatchedIds(review.kind||'duplicates',currentEntries().filter(e=>inRange(e,review.from,review.to)),state.trucks):null;
  const labels={duplicates:'Possible duplicates',tare:'Tare-weight deviations',heavy:'Unusually heavy loads'};
  if(review){
    $('logReviewTitle').textContent=labels[review.kind]||labels.duplicates;
    $('logDuplicateSummary').textContent=review.kind==='duplicates'
      ? `${fmt(matches.checks.duplicates.count)} possible extra weighings in ${fmt(matches.checks.duplicates.groups.length)} group(s). Showing ${fmt(matches.ids.size)} exact matched loads for ${review.period}. Legitimate deliveries can match — verify original tickets before correcting or voiding.`
      : `${fmt(matches.ids.size)} exact flagged load(s) for ${review.period}. ${review.kind==='tare'?'Measured tare differs by over 10% from registered truck tare.':'Net load exceeds 2.5× the selected period mean (evaluated when at least 5 loads exist).'} Review original tickets; no records are automatically modified.`;
  }
  const entries=filteredLog(matches?.ids||null),per=25;
  state.logPage=Math.min(state.logPage,Math.max(0,Math.ceil(entries.length/per)-1));
  const page=entries.slice(state.logPage*per,(state.logPage+1)*per);
  $('logCount').textContent=review
    ? `${fmt(entries.length)} flagged records displayed • ${fmt(state.entries.length)} total audit events`
    : `${fmt(entries.length)} active weighing entries • ${fmt(state.entries.length)} total audit events`;
  $('logRows').innerHTML=page.length?page.map(e=>`<tr class="${review?'duplicate-row':''}"><td>${escapeHTML(e.date)} ${escapeHTML(e.time)}</td><td><strong>${escapeHTML(e.truckCode)}</strong>${review?.kind==='duplicates'&&matches.checks.duplicates.labels.has(e.id)?`<span class="duplicate-group">Match group ${matches.checks.duplicates.labels.get(e.id)}</span>`:''}</td><td>${escapeHTML(e.driverName)}</td><td><span class="pill ${e.category}">${e.category==='bio'?'Bio':'Non-Bio'}</span></td><td class="number">${fmt(e.tareKg)}</td><td class="number">${fmt(e.grossKg)}</td><td class="number"><strong>${fmt(e.netKg)}</strong></td><td><div class="row-actions">${canCorrect(e)?`<button class="action-link" data-edit="${escapeHTML(e.id)}">Correct</button>`:''}${canWrite()?`<button class="action-link warn" data-void="${escapeHTML(e.id)}">${isAdmin()?'Void':'Request void'}</button>`:'Read only'}</div></td></tr>`).join(''):'<tr><td colspan="8" class="empty-row">No flagged loads currently match. Missing weighings are not treated as zero waste.</td></tr>';
  const cards=$('logMobileCards');
  const expanded=new Set([...cards.querySelectorAll('details[open][data-load-id]')].map(x=>x.dataset.loadId));
  cards.innerHTML=page.length?page.map(e=>logbookCardHTML(e,review,matches,expanded.has(e.id))).join(''):'<p class="log-mobile-empty">No matching loads recorded. Missing weighings are not confirmed zero waste.</p>';
  $('logPageLabel').textContent=`Page ${state.logPage+1} of ${Math.max(1,Math.ceil(entries.length/per))}`;
  $('logPrev').disabled=state.logPage===0;
  $('logNext').disabled=(state.logPage+1)*per>=entries.length;
}

// v1.2.13 Audit Trail: derived from the existing append-only weighing events and retained void requests.
// Never synthesize a historical fleet/user modification that was not recorded by the prior app.
const AUDIT_PER_PAGE = 25;
const AUDIT_TYPES = {created:'New weighing',corrected:'Correction',voided:'Voided',requested:'Void requested',approved:'Void approved',rejected:'Void rejected'};
const auditDateTime = timestamp => Number.isFinite(Number(timestamp)) && Number(timestamp)>0
  ? new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',year:'numeric',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:true}).format(new Date(Number(timestamp))) : 'Unknown time';
const auditDateKey = timestamp => {
  if(!Number.isFinite(Number(timestamp))||Number(timestamp)<=0)return '';
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(Number(timestamp))).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
function auditActorName(id){
  if(!id)return 'Unknown';
  const profile=cloud.members.find(m=>m.uid===id);
  if(profile)return profile.name||profile.email||id;
  if(cloud.user?.uid===id)return cloud.user.email||id;
  return id;
}
function allAuditEvents(){
  const byId=new Map(state.entries.map(e=>[e.id,e]));
  const events=[];
  for(const e of state.entries){
    const action=e.kind==='void'?'voided':e.supersedesId?'corrected':'created';
    events.push({key:'entry:'+e.id,action,timestamp:e.createdAt||0,actorId:e.createdBy||'',entry:e,previous:byId.get(e.supersedesId)||null,request:null,sourceId:e.id});
  }
  for(const r of state.requests){
    const entry=byId.get(r.entryId)||byId.get(r.rootId)||null;
    events.push({key:'request:'+r.id+':created',action:'requested',timestamp:r.createdAt||0,actorId:r.createdBy||'',entry,previous:null,request:r,sourceId:r.id});
    if((r.status==='approved'||r.status==='rejected')&&Number(r.reviewedAt)>0){
      events.push({key:'request:'+r.id+':decision',action:r.status,timestamp:r.reviewedAt,actorId:r.reviewedBy||'',entry,previous:null,request:r,sourceId:r.id});
    }
  }
  return events.filter(x=>isAdmin()||hasRole('viewer')||(hasRole('encoder')&&x.actorId===cloud.user.uid))
    .sort((a,b)=>Number(b.timestamp)-Number(a.timestamp)||a.key.localeCompare(b.key));
}
function filteredAuditEvents(){
  const type=$('auditType').value,from=$('auditFrom').value,to=$('auditTo').value,q=$('auditSearch').value.trim().toLowerCase();
  return allAuditEvents().filter(x=>{
    if(type!=='all'&&x.action!==type)return false;
    const day=auditDateKey(x.timestamp);
    if(from&&(!day||day<from))return false;
    if(to&&(!day||day>to))return false;
    if(!q)return true;
    const e=x.entry||{},r=x.request||{};
    return [x.action,AUDIT_TYPES[x.action],x.actorId,auditActorName(x.actorId),x.sourceId,
      e.id,e.rootId,e.truckCode,e.driverName,e.date,e.time,e.notes,r.reason,r.decisionNote,r.entryId]
      .some(v=>String(v??'').toLowerCase().includes(q));
  });
}
function auditWeighingLabel(x){return x.entry?.date?x.entry.date+' '+(x.entry.time||''):'—';}
function renderAudit(){
  const list=filteredAuditEvents(), pages=Math.max(1,Math.ceil(list.length/AUDIT_PER_PAGE));
  state.auditPage=Math.min(Math.max(0,state.auditPage),pages-1);
  const page=list.slice(state.auditPage*AUDIT_PER_PAGE,(state.auditPage+1)*AUDIT_PER_PAGE);
  $('auditCount').textContent=`${fmt(list.length)} matching event(s) • ${fmt(allAuditEvents().length)} available events`;
  $('auditRows').innerHTML=page.length?page.map(x=>{
    const e=x.entry||{}, actor=auditActorName(x.actorId),pending=state.outbox.some(o=>o.id===(x.key.startsWith('entry:')?'entries:':'requests:')+x.sourceId);
    return `<tr><td>${escapeHTML(auditDateTime(x.timestamp))}${pending?'<span class="audit-pending">Pending sync</span>':''}</td>
    <td><span class="audit-action audit-${x.action}">${escapeHTML(AUDIT_TYPES[x.action])}</span></td>
    <td>${escapeHTML(auditWeighingLabel(x))}</td><td>${escapeHTML(e.truckCode||'—')}</td><td>${escapeHTML(e.driverName||'—')}</td>
    <td class="audit-actor" title="${escapeHTML(x.actorId)}">${escapeHTML(actor)}</td><td class="number">${e.netKg==null?'—':fmt(e.netKg)}</td>
    <td><button type="button" class="action-link" data-audit-detail="${escapeHTML(x.key)}">View</button></td></tr>`;
  }).join(''):'<tr><td colspan="8" class="empty-row">No audit events match these filters.</td></tr>';
  $('auditPageLabel').textContent=`Page ${state.auditPage+1} of ${pages}`;
  $('auditPrev').disabled=state.auditPage===0;
  $('auditNext').disabled=(state.auditPage+1)>=pages;
}
function auditDetailsRow(label,value){return `<div class="audit-detail-row"><span>${escapeHTML(label)}</span><strong>${escapeHTML(value??'—')}</strong></div>`;}
function showAuditDetails(key){
  const item=allAuditEvents().find(x=>x.key===key);if(!item)return toast('This audit event is no longer available.',true);
  const e=item.entry,r=item.request,prev=item.previous;
  let details=auditDetailsRow('Action',AUDIT_TYPES[item.action])+auditDetailsRow('Activity timestamp (Asia/Manila)',auditDateTime(item.timestamp))
    +auditDetailsRow('Performed by',auditActorName(item.actorId))+auditDetailsRow('User UID / legacy device ID',item.actorId||'Unknown')
    +auditDetailsRow('Source record ID',item.sourceId);
  if(e){
    details+=auditDetailsRow('Weighing date and time',auditWeighingLabel(item))+auditDetailsRow('Truck code',e.truckCode)
      +auditDetailsRow('Driver',e.driverName)+auditDetailsRow('Classification',e.category==='bio'?'Bio':'Non-Bio')
      +auditDetailsRow('Tare (kg)',fmt(e.tareKg))+auditDetailsRow('Gross (kg)',fmt(e.grossKg))
      +auditDetailsRow('Net waste (kg)',fmt(e.netKg))+auditDetailsRow('Remarks / reason',e.notes||'—')
      +auditDetailsRow('Root / ticket series ID',e.rootId||e.id)
      +auditDetailsRow('Supersedes event ID',e.supersedesId||'None');
  }else if(r){details+=auditDetailsRow('Related weighing ID',r.entryId||'Unknown / not cached');}
  if(item.action==='corrected'){
    if(prev){
      details+='<h3>Previous vs corrected values</h3><div class="table-scroll"><table class="audit-compare"><thead><tr><th>Field</th><th>Previous event</th><th>Correction</th></tr></thead><tbody>';
      for(const [label,prop] of [['Date','date'],['Time','time'],['Truck','truckCode'],['Driver','driverName'],['Classification','category'],['Tare kg','tareKg'],['Gross kg','grossKg'],['Net kg','netKg'],['Remarks','notes']]){
        const older=prev[prop]??'',newer=e[prop]??'';
        details+=`<tr class="${String(older)!==String(newer)?'audit-changed':''}"><td>${escapeHTML(label)}</td><td>${escapeHTML(older)}</td><td>${escapeHTML(newer)}</td></tr>`;
      }
      details+='</tbody></table></div>';
    }else details+='<p class="muted">The superseded event is not currently cached; the prior value comparison is unavailable on this device.</p>';
  }
  if(r){
    details+=auditDetailsRow('Void request ID',r.id)+auditDetailsRow('Reason supplied',r.reason)+auditDetailsRow('Request status',r.status)
      +auditDetailsRow('Requested by UID',r.createdBy)+auditDetailsRow('Requested on',auditDateTime(r.createdAt));
    if(r.status!=='pending')details+=auditDetailsRow('Reviewed by UID',r.reviewedBy||'Unknown')
      +auditDetailsRow('Decision time',auditDateTime(r.reviewedAt))+auditDetailsRow('Decision explanation',r.decisionNote||'—')
      +auditDetailsRow('Resulting void event ID',r.resolutionEventId||'None');
    if(item.action==='requested'&&r.status!=='pending')details+='<p class="muted">This request has since been reviewed. The separate decision event shows when and by whom.</p>';
  }
  $('auditDetails').innerHTML=details;
  const dialog=$('auditDialog');if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
}
function exportAudit(){
  const rows=[['Activity timestamp (Asia/Manila)','Action','User','User UID / device ID','Waste date','Waste time','Truck','Driver','Category','Tare kg','Gross kg','Net kg','Remarks','Source ID','Root ID','Previous event ID','Request status','Request reason','Reviewing UID','Decision note']];
  for(const x of filteredAuditEvents()){
    const e=x.entry||{},r=x.request||{};
    rows.push([auditDateTime(x.timestamp),AUDIT_TYPES[x.action],auditActorName(x.actorId),x.actorId,e.date,e.time,e.truckCode,e.driverName,e.category,e.tareKg,e.grossKg,e.netKg,e.notes,x.sourceId,e.rootId,e.supersedesId,r.status,r.reason,r.reviewedBy,r.decisionNote]);
  }
  downloadText(`landfill-audit-trail-${phNow().date}.csv`,makeCSV(rows),'text/csv;charset=utf-8');
  toast('Filtered audit trail exported to CSV.');
}

function enroTonnes(n){return fmt(Number(n)/1000)+' t';}
function enroMonthName(month){const r=monthBounds(month);return r?new Intl.DateTimeFormat('en-PH',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(r.from+'T00:00:00Z')):month;}
function enroComparison(current,previous,unit){
  if(!previous.available)return 'Not available — no previous-month records';
  const base=unit==='trips'?previous.trips:previous.totalKg,now=unit==='trips'?current.trips:current.totalKg;
  if(!base)return 'Not comparable (no positive previous total)';
  const delta=now-base,percent=delta/base*100;
  return (delta>0?'+':'')+(unit==='trips'?fmt(delta)+' trips':enroTonnes(delta))+' ('+(percent>0?'+':'')+percent.toFixed(1)+'%)';
}
function enroArchiveFor(month){return [...state.monthlyReports].filter(r=>r.month===month&&r.kind==='facility_received_monthly'&&r.status==='finalized').sort((a,b)=>b.revision-a.revision);}
function renderEnro(){
  const month=$('enroMonth').value,archive=enroArchiveFor(month);
  const select=$('enroArchiveSelect'),selection=state.enroSelection;
  select.innerHTML='<option value="draft">Live draft — current weighing records</option>'+archive.map(r=>'<option value="'+escapeHTML(r.id)+'">Finalized v'+fmt(r.revision)+' • '+escapeHTML(auditDateTime(r.createdAt))+'</option>').join('');
  if(selection!=='draft'&&archive.some(r=>r.id===selection))select.value=selection;
  else {select.value='draft';state.enroSelection='draft';}
  const fixed=archive.find(r=>r.id===state.enroSelection);
  const all=currentEntries();
  const current=monthlyFigures(month,all);
  const preview=current?{...current,previous:comparisonForMonth(month,all)}:null;
  const data=fixed||preview;
  const hasData=!!(data&&data.trips>0);
  const liveUnrecorded=state.enroSelection==='draft'&&!hasData;
  $('enroMonthLabel').textContent=enroMonthName(month);
  $('enroReportStatus').textContent=fixed?'FINALIZED • Revision '+fixed.revision:'LIVE DRAFT • Not finalized';
  $('enroReportStatus').className='enro-status '+(fixed?'final':'draft');
  $('enroMetadata').textContent=fixed?'Finalized '+auditDateTime(fixed.createdAt)+' (Asia/Manila) • By '+(fixed.createdByEmail||fixed.createdBy)+' • Immutable archive '+fixed.id:
    'Live figures from records available on this device. Draft only; not an official finalized report.';
  const previous=data?.previous||{month:priorMonth(month),available:false};
  const value=key=>hasData?data[key]:null;
  $('enroTotalTonnes').textContent=hasData?enroTonnes(value('totalKg')):'Not available';
  $('enroBioTonnes').textContent=hasData?enroTonnes(value('bioKg')):'—';
  $('enroNonbioTonnes').textContent=hasData?enroTonnes(value('nonbioKg')):'—';
  $('enroBioShare').textContent=hasData&&data.totalKg>0?(data.bioKg/data.totalKg*100).toFixed(1)+'%':'—';
  $('enroNonbioShare').textContent=hasData&&data.totalKg>0?(data.nonbioKg/data.totalKg*100).toFixed(1)+'%':'—';
  $('enroTrips').textContent=hasData?fmt(data.trips):'Not available';
  $('enroActiveDays').textContent=hasData?fmt(data.activeDays)+' recorded delivery day(s)':'No recorded weighings';
  $('enroPreviousLabel').textContent='Previous month: '+enroMonthName(previous.month);
  $('enroPreviousTotal').textContent=hasData?(previous.available?enroTonnes(previous.totalKg):'Not available'):'Not available';
  $('enroPreviousTrips').textContent=hasData?(previous.available?fmt(previous.trips):'Not available'):'Not available';
  $('enroChangeTotal').textContent=hasData?enroComparison(data,previous,'tonnes'):'Not comparable';
  $('enroChangeTrips').textContent=hasData?enroComparison(data,previous,'trips'):'Not comparable';
  $('enroTopDays').innerHTML=hasData?data.busiest.map((d,i)=>'<tr><td>'+fmt(i+1)+'</td><td>'+escapeHTML(d.date)+'</td><td class="number">'+fmt(d.trips)+'</td><td class="number">'+enroTonnes(d.bioKg+d.nonbioKg)+'</td></tr>').join(''):'<tr><td colspan="4">No recorded weighing dates — no volume inferred.</td></tr>';
  $('enroCoverageNote').textContent=hasData?fmt(data.activeDays)+' day(s) with recorded deliveries • '+fmt(data.trips)+' recorded trips. Days without records are not proof that no waste was received.':'No recorded loads for this month in the available data. The received volume is unknown, not zero.';
  $('enroArchiveInfo').textContent=state.enroReportError|| (archive.length?fmt(archive.length)+' finalized version(s) saved. Older versions remain unchanged after a new correction or amendment.':'No finalized version for this month yet. If a previous version exists on another device, it will appear after cloud synchronization.');
  const latest=archive[0];
  const save=$('enroFinalize');
  save.hidden=!isAdmin();
  save.textContent=latest?'Finalize amendment (v'+(latest.revision+1)+')':'Finalize monthly report';
  const closed=month<phNow().date.slice(0,7);
  save.disabled=!isAdmin()||!closed||!hasData||!!fixed||state.outbox.length>0;
  $('enroFinalizeHint').textContent=!isAdmin()?'Admin finalizes; all approved users can view and print archived reports.':!closed?'Only a completed month can be finalized. Current-month figures remain a live draft.':state.outbox.length?'This device has '+fmt(state.outbox.length)+' unsynced operation(s). Synchronize before finalizing.':!hasData?'Missing entries cannot be finalized as a zero-waste report.':fixed?'Viewing an archived version. Choose Live draft to create an amendment.':'Finalize after reconciling your records and checking that other encoders have synced their devices.';
  $('enroReviewedLabel').hidden=!isAdmin()||!!fixed||!closed;
  $('enroPrint').disabled=!hasData;
  $('enroDownload').disabled=!fixed;
  if(fixed){
    const liveTotal=preview?.totalKg;
    $('enroCorrectionNote').textContent=preview?.trips&& (liveTotal!==fixed.totalKg||preview.trips!==fixed.trips||preview.bioKg!==fixed.bioKg)
      ?'Current live entries differ from this finalized version. The archived report has not changed. Select Live draft to review the corrected figures or finalize an explicit amendment.'
      :'Finalized values are preserved as originally submitted, independent of subsequent weighing corrections.';
  }else{
    $('enroCorrectionNote').textContent='This preview is recalculated from the currently available active entries. A finalized archive becomes a separate, permanent snapshot; later corrections require an explicitly labeled amendment.';
  }
}
async function finalizeEnro(){
  if(!requireRole('admin'))return;
  const month=$('enroMonth').value;
  if(!monthBounds(month)||month>=phNow().date.slice(0,7))return toast('Select a completed month, not the current or a future month.',true);
  if(state.enroSelection!=='draft')return toast('Choose Live draft before making a new finalized revision.',true);
  if(!navigator.onLine||!cloud.ready||!cloud.db||!cloud.fs)return toast('Connect to Firebase while online before finalizing.',true);
  if(state.outbox.length)return toast('This device still has unsynced records. Sync those first.',true);
  if(!$('enroReviewed').checked)return toast('Please confirm that the reporting data and all device sync statuses were reviewed.',true);
  const btn=$('enroFinalize');
  btn.disabled=true;
  try{
    const entrySnapshot=await cloud.fs.getDocsFromServer(cloud.fs.collection(cloud.db,'entries'));
    const reportSnapshot=await cloud.fs.getDocsFromServer(cloud.fs.collection(cloud.db,'monthly_reports'));
    const events=entrySnapshot.docs.map(d=>d.data()).filter(e=>e&&e.id);
    const versions=reportSnapshot.docs.map(d=>d.data()).filter(d=>d.month===month&&Number.isInteger(d.revision)&&d.status==='finalized');
    const revision=Math.max(0,...versions.map(r=>r.revision))+1;
    if(revision>999)throw Error('Maximum archive revision number reached.');
    const record=signedMonthlySnapshot(month,events,revision,cloud.user,Date.now());
    const question='Finalize '+enroMonthName(month)+' revision '+revision+' using '+fmt(record.trips)+' server-synced trips and '+enroTonnes(record.totalKg)+'?\\n\\nThis creates an immutable copy. Previous reports are never overwritten. You are responsible for confirming all devices have synchronized.';
    if(!confirm(question))return;
    const ref=cloud.fs.doc(cloud.db,'monthly_reports',record.id);
    await cloud.fs.setDoc(ref,record);
    await localPut('monthlyReports',record);
    state.enroReportError='';
    state.enroSelection=record.id;
    $('enroReviewed').checked=false;
    await reload();
    toast('Monthly ENRO report finalized and saved to Firebase as '+record.id+'.');
  }catch(e){
    state.enroReportError='Finalization unavailable: '+safeError(e)+'. The updated monthly_reports Firestore rules must be published in Firebase Console.';
    toast(state.enroReportError,true);
    renderEnro();
  }finally{btn.disabled=false;renderEnro();}
}
function printEnro(){
  if(!$('enroMonth').value||$('enroPrint').disabled)return;
  document.body.classList.add('print-enro');
  document.body.classList.remove('print-ledger');
  window.print();
}
function downloadFinalEnro(){
  const fixed=state.monthlyReports.find(r=>r.id===state.enroSelection);
  if(!fixed)return toast('Choose a finalized archive version before downloading JSON.',true);
  downloadText('ENRO-'+fixed.id+'.json',JSON.stringify(fixed,null,2),'application/json;charset=utf-8');
}
function startLedgerPrint(){
  renderReport();document.body.classList.remove('print-enro');document.body.classList.add('print-ledger');window.print();
}

function reportData(){const from=$('reportFrom').value,to=$('reportTo').value,truck=$('reportTruck').value,type=$('reportType').value;return currentEntries().filter(e=>inRange(e,from,to)&&(truck==='all'||e.truckId===truck)&&(type==='all'||e.category===type)).sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time));}
function renderReport(){const entries=reportData(),sums=split(entries),bioGross=entries.filter(e=>e.category==='bio').reduce((n,e)=>n+e.grossKg,0),nonGross=entries.filter(e=>e.category==='nonbio').reduce((n,e)=>n+e.grossKg,0);const truck=$('reportTruck').value,truckName=truck==='all'?'ALL GARBAGE TRUCKS':(state.trucks.find(t=>t.id===truck)?.code||'SELECTED TRUCK');$('reportSubtitle').textContent=`${truckName} • ${$('reportFrom').value||'Beginning'} to ${$('reportTo').value||'Present'}`;$('reportRows').innerHTML=entries.length?entries.map(e=>`<tr><td>${escapeHTML(e.date)}</td><td>${escapeHTML(e.time)}</td><td>${escapeHTML(e.truckCode)}</td><td class="number">${fmt(e.tareKg)}</td><td class="number">${e.category==='nonbio'?fmt(e.grossKg):''}</td><td class="number">${e.category==='bio'?fmt(e.grossKg):''}</td><td class="number">${e.category==='nonbio'?fmt(e.netKg):''}</td><td class="number">${e.category==='bio'?fmt(e.netKg):''}</td><td>${escapeHTML(e.driverName)}</td></tr>`).join(''):'<tr><td colspan="9" class="empty-row">No weighings match this report.</td></tr>';$('reportFooter').innerHTML=entries.length?`<tr><td colspan="4">TOTAL • ${fmt(entries.length)} LOADS</td><td class="number">${fmt(nonGross)}</td><td class="number">${fmt(bioGross)}</td><td class="number">${fmt(sums.nonbio)}</td><td class="number">${fmt(sums.bio)}</td><td></td></tr>`:'<tr><td colspan="9">No recorded loads for selected dates — waste amount unknown.</td></tr>';$('reportSummary').textContent=entries.length?`TOTAL WASTE RECEIVED AT FACILITY: ${kg(sums.bio+sums.nonbio)}  |  Bio: ${kg(sums.bio)}  |  Non-Bio: ${kg(sums.nonbio)}`:'NO WEIGHINGS RECORDED — RECEIVED QUANTITY UNKNOWN';renderEnro();}
function csvCell(v){let s=String(v??'');if(/^[\s]*[=+@-]/.test(s)&&!/^\d{4}-\d{2}-\d{2}$/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function makeCSV(rows){return '\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n');}
function downloadText(filename,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
function exportCSV(entries,filename){const rows=[['Date','Time','Truck code','Driver name','Classification','Empty truck kg','Truck and waste kg','Net waste kg','Remarks','Audit root ID'],...entries.map(e=>[e.date,e.time,e.truckCode,e.driverName,e.category==='bio'?'Bio':'Non-Bio',e.tareKg,e.grossKg,e.netKg,e.notes,e.rootId])];downloadText(filename,makeCSV(rows),'text/csv;charset=utf-8');}
function renderAnalytics(){const p=$('aiPeriod').value,all=currentEntries(),[from,to]=p==='all'?['','']:bounds(p);const list=all.filter(e=>inRange(e,from,to)),s=split(list),dates=[...new Set(list.map(e=>e.date))],avg=list.length?total(list)/list.length:0;const stats=[['Delivered loads',list.length?fmt(list.length):'No records'],['Total net waste',list.length?kg(total(list)):'Unknown — no weighing recorded'],['Average load weight',list.length?kg(avg):'—'],['Active delivery dates',list.length?fmt(dates.length):'No records'],['Bio proportion',list.length&&total(list)?(s.bio/total(list)*100).toFixed(1)+'%':'—'],['Non-Bio proportion',list.length&&total(list)?(s.nonbio/total(list)*100).toFixed(1)+'%':'—']];$('analysisStats').innerHTML=stats.map(([name,val])=>`<div class="stat-line"><span>${name}</span><strong>${val}</strong></div>`).join('');const quality=[],alerts=[];const {conflicts}=headsAndConflicts();if(conflicts.length)quality.push(`${conflicts.length} record series have simultaneous correction branches and require manual reconciliation. Dashboard uses the most recent branch by local timestamp.`);const attention=attentionChecks(list,state.trucks),tareVariation=attention.tare;if(tareVariation.length)quality.push(`${tareVariation.length} load(s) have measured tare weights differing by over 10% from the truck's standard tare. Verify the weighbridge tickets.`);const duplicateReport=attention.duplicates,duplicates=duplicateReport.count;const duplicateWarning=duplicates?`${duplicates} possible duplicate weighings have identical truck, time, category and net weight.`:'';if(duplicates)quality.push(duplicateWarning);const extreme=attention.heavy;if(extreme.length)quality.push(`${extreme.length} delivery load(s) exceed 2.5× the period average. Check for transcription issues or heavy consignments.`);const voids=state.entries.filter(e=>e.kind==='void'&&(!from||e.date>=from)&&(!to||e.date<=to));if(voids.length)quality.push(`${voids.length} void action(s) are retained in the immutable weighing audit history.`);if(!quality.length)quality.push('No issues detected by basic weight, duplicate or correction-conflict checks for this period.');$('analysisQuality').innerHTML=quality.map(msg=>msg===duplicateWarning?`<div class="stat-line quality-flag"><button type="button" class="quality-review-button" data-review-duplicates aria-label="Review ${duplicates} possible duplicate weighing records in Logbook"><span>${escapeHTML(msg)}</span><strong class="quality-review-action">Review ${fmt(duplicateReport.ids.size)} matching records →</strong></button></div>`:`<div class="stat-line"><span>${escapeHTML(msg)}</span></div>`).join('');if(!list.length){alerts.push(['No records in range','No weighing records for this date range. Waste volume is unknown, not confirmed zero. Check sync and select the correct weighing dates.','important']);}else{alerts.push(['Total net waste',`${kg(total(list))} across ${fmt(list.length)} deliveries over ${fmt(dates.length)} active day(s).`,'good']);const truckCounts=new Map();for(const e of list){const v=truckCounts.get(e.truckCode)||{kg:0,loads:0};v.kg+=e.netKg;v.loads++;truckCounts.set(e.truckCode,v);}const top=[...truckCounts.entries()].sort((a,b)=>b[1].kg-a[1].kg)[0];if(top)alerts.push(['Highest-volume truck',`${top[0]} accounts for ${kg(top[1].kg)} over ${top[1].loads} deliveries (${(top[1].kg/total(list)*100).toFixed(1)}% of waste).`,'good']);const bioRate=s.bio/total(list)*100;alerts.push(['Waste composition',`${bioRate.toFixed(1)}% biodegradable and ${(100-bioRate).toFixed(1)}% non-biodegradable by recorded net weight.`,'good']);const byDay=new Map();for(const e of list)byDay.set(e.date,(byDay.get(e.date)||0)+e.netKg);const peak=[...byDay.entries()].sort((a,b)=>b[1]-a[1])[0];if(peak)alerts.push(['Peak delivery day',`${peak[0]} recorded ${kg(peak[1])}; review staffing and disposal traffic if this was unusually busy.`,'good']);if(quality.length&&quality[0]&&!quality[0].startsWith('No issues'))alerts.push(['Check flagged tickets','Review the Data quality checks below before finalizing official monthly totals.','important']);else alerts.push(['Data checks', 'No basic data-quality flags detected for the selected period.','good']);}const icons=['◈','▣','♻','◫','⚠'];$('insights').innerHTML=alerts.map(([heading,body,kind],i)=>`<div class="insight ${kind}"><div class="insight-heading"><span>${icons[i%icons.length]}</span>${escapeHTML(heading)}</div><p>${escapeHTML(body)}</p></div>`).join('');}
function renderFleet(){$('trucksCount').textContent=state.trucks.length+' registered';$('driversCount').textContent=state.drivers.length+' registered';$('truckRows').innerHTML=state.trucks.length?[...state.trucks].sort((a,b)=>sortName(a,b,'code')).map(t=>`<tr><td><strong>${escapeHTML(t.code)}</strong></td><td class="number">${fmt(t.tareKg)}</td><td><button class="action-link" data-truck-edit="${escapeHTML(t.id)}">Edit</button><button class="action-link ${t.active?'warn':''}" data-truck-toggle="${escapeHTML(t.id)}">${t.active?'Deactivate':'Activate'}</button></td></tr>`).join(''):'<tr><td colspan="3" class="empty-row">Add your first truck code.</td></tr>';$('driverRows').innerHTML=state.drivers.length?[...state.drivers].sort((a,b)=>sortName(a,b,'name')).map(d=>`<tr><td><strong>${escapeHTML(d.name)}</strong></td><td><button class="action-link" data-driver-edit="${escapeHTML(d.id)}">Edit</button><button class="action-link ${d.active?'warn':''}" data-driver-toggle="${escapeHTML(d.id)}">${d.active?'Deactivate':'Activate'}</button></td></tr>`).join(''):'<tr><td colspan="2" class="empty-row">Add your first driver.</td></tr>';}
async function addTruck(ev){ev.preventDefault();if(!requireRole('admin'))return;const code=$('truckCode').value.trim().toUpperCase(),tare=Number($('truckTare').value);if(!code||!isNum(tare)||tare<0)return toast('Provide a valid truck code and nonnegative standard tare.',true);if(state.trucks.some(t=>t.code.toUpperCase()===code))return toast('This truck code already exists. Edit it instead.',true);await saveRecord('trucks',{id:uid(),code,tareKg:tare,active:true,updatedAt:Date.now()});$('truckForm').reset();toast('Truck registered.');}
async function addDriver(ev){ev.preventDefault();if(!requireRole('admin'))return;const name=$('driverName').value.trim();if(!name)return;if(state.drivers.some(d=>d.name.toLowerCase()===name.toLowerCase()))return toast('Driver already exists.',true);await saveRecord('drivers',{id:uid(),name,active:true,updatedAt:Date.now()});$('driverForm').reset();toast('Driver registered.');}
async function fleetAction(kind,id,action){if(!requireRole('admin'))return;const store=kind==='truck'?'trucks':'drivers',obj=state[store].find(x=>x.id===id);if(!obj)return;if(action==='toggle'){const label=obj.active?'deactivate':'reactivate';if(!confirm(`Do you want to ${label} ${kind==='truck'?obj.code:obj.name}?`))return;await saveRecord(store,{...obj,active:!obj.active,updatedAt:Date.now()});return;}if(kind==='truck'){const code=prompt('Truck code:',obj.code);if(code===null)return;const val=code.trim().toUpperCase();if(!val)return toast('Truck code cannot be blank.',true);if(state.trucks.some(t=>t.id!==id&&t.code.toUpperCase()===val))return toast('Truck code is already used.',true);const answer=prompt('Standard empty truck weight (kg):',String(obj.tareKg));if(answer===null)return;const tare=Number(answer);if(!answer.trim()||!isNum(tare)||tare<0)return toast('Invalid weight.',true);await saveRecord(store,{...obj,code:val,tareKg:tare,updatedAt:Date.now()});}else{const name=prompt("Driver's full name:",obj.name);if(name===null)return;const val=name.trim();if(!val)return toast('Driver name cannot be blank.',true);await saveRecord(store,{...obj,name:val,updatedAt:Date.now()});}toast('Directory updated. Existing load history remains unchanged.');}
function deviceId(){let id=localStorage.getItem('landfill-device-id');if(!id){id=uid();localStorage.setItem('landfill-device-id',id);}return id;}
function renderStorage(){$('localCounts').textContent=`${fmt(currentEntries().length)} active loads, ${fmt(state.entries.length)} audit events, ${fmt(state.trucks.length)} trucks, ${fmt(state.drivers.length)} drivers. ${fmt(state.outbox.length)} operations awaiting cloud sync.`;}
async function exportBackup(){if(!requireRole('admin'))return;const data={format:'landfill-weighing-backup',schema:1,appVersion:VERSION,exportedAt:new Date().toISOString(),timezone:'Asia/Manila',entries:state.entries,trucks:state.trucks,drivers:state.drivers,finalizedReports:state.monthlyReports};downloadText(`landfill-weighing-backup-${phNow().date}.json`,JSON.stringify(data,null,2),'application/json;charset=utf-8');toast('JSON backup downloaded.');}
function validateImportEntry(e){return e&&typeof e.id==='string'&&e.id.length<150&&['measurement','void'].includes(e.kind)&&typeof e.rootId==='string'&&typeof e.supersedesId==='string'&&['bio','nonbio'].includes(e.category)&&validDate(e.date)&&validTime(e.time)&&isNum(e.tareKg)&&isNum(e.grossKg)&&isNum(e.netKg)&&e.tareKg>=0&&e.grossKg>=e.tareKg&&Math.abs(e.netKg-(e.grossKg-e.tareKg))<.00001&&isNum(e.createdAt)&&typeof e.truckId==='string'&&typeof e.truckCode==='string'&&typeof e.driverId==='string'&&typeof e.driverName==='string';}
async function importBackup(ev){if(!requireRole('admin'))return;const file=ev.target.files?.[0];ev.target.value='';if(!file)return;try{if(file.size>25*1024*1024)throw Error('Backup file exceeds 25 MB.');const data=JSON.parse(await file.text());if(data.format!=='landfill-weighing-backup'||data.schema!==1||!Array.isArray(data.entries)||!Array.isArray(data.trucks)||!Array.isArray(data.drivers))throw Error('Not a compatible backup format.');if(!data.entries.every(validateImportEntry))throw Error('Some weighing events are invalid or have inconsistent net weights.');if(!data.trucks.every(t=>typeof t.id==='string'&&typeof t.code==='string'&&isNum(t.tareKg)&&t.tareKg>=0&&typeof t.active==='boolean')||!data.drivers.every(d=>typeof d.id==='string'&&typeof d.name==='string'&&typeof d.active==='boolean'))throw Error('Invalid truck or driver records.');if(!confirm(`Import ${data.entries.length} audit events, ${data.trucks.length} trucks and ${data.drivers.length} drivers? Existing records are never overwritten; new entries queue for cloud sync.`))return;let count=0;for(const store of ['trucks','drivers','entries']){for(const incoming of data[store]){if(await localGet(store,incoming.id))continue;const clean=store==='entries'?{id:incoming.id,kind:incoming.kind,rootId:incoming.rootId,supersedesId:incoming.supersedesId,truckId:incoming.truckId,truckCode:incoming.truckCode,driverId:incoming.driverId,driverName:incoming.driverName,date:incoming.date,time:incoming.time,category:incoming.category,tareKg:incoming.tareKg,grossKg:incoming.grossKg,netKg:incoming.netKg,notes:String(incoming.notes||'').slice(0,1000),createdAt:incoming.createdAt,createdBy:String(incoming.createdBy||''),deviceId:String(incoming.deviceId||'')}:store==='trucks'?{id:incoming.id,code:incoming.code,tareKg:incoming.tareKg,active:incoming.active,updatedAt:incoming.updatedAt||Date.now()}:{id:incoming.id,name:incoming.name,active:incoming.active,updatedAt:incoming.updatedAt||Date.now()};await localPut(store,clean);await enqueue(store,clean);count++;}}await reload();toast(`Imported ${count} new records. ${count?'Sync queued when online.':'Everything was already present.'}`);void flushOutbox();}catch(e){toast('Import failed: '+safeError(e),true);}}
function configReady(){const c=window.LANDFILL_FIREBASE_CONFIG||{};return !!(c.apiKey&&c.projectId&&c.appId&&!String(c.apiKey).includes('PASTE')&&!String(c.projectId).includes('YOUR_')&&!String(c.appId).includes('PASTE'));}
function updateStatuses(){
  const online=navigator.onLine;
  $('connectionStatus').textContent=online?'● Device online':'● Offline • local storage';
  $('connectionStatus').className='status-chip'+(online?'':' offline');
  const label=cloud.error?'Sync issue':!online?`${state.outbox.length} pending • offline`:!configReady()?'Firebase needs setup':cloud.connecting?'Connecting…':!cloud.user?'Sign in required':!cloud.role?'Awaiting approval':cloud.busy?'Syncing…':`${state.outbox.length} pending • ${roleLabel(cloud.role)}`;
  $('syncStatus').textContent=label;
  $('syncStatus').title=cloud.error;
  $('syncStatus').className='status-chip secondary'+(cloud.error?' error':'');
}
const roleLabel=r=>({admin:'Admin',viewer:'Viewer',encoder:'Encoder'}[r]||'Not approved');
function showGate(message){$('authGate').hidden=false;$('appShell').hidden=true;$('authMessage').textContent=message;$('authLoginFields').hidden=!!cloud.user;$('waitingAccount').hidden=!cloud.user;if(cloud.user)$('waitingEmail').textContent=cloud.user.email||cloud.user.uid;}
function grantAccess(role,offline=false){
  if(cloud.role!==role){for(const fn of cloud.unsubs.splice(0)){try{fn();}catch{}}cloud.members=[];}
  cloud.role=role;cloud.ready=true;
  $('authGate').hidden=true;$('appShell').hidden=false;
  $('accountLabel').textContent=`${cloud.user.email||'User'} • ${roleLabel(role)}${offline?' (offline)':''}`;
  $('firebaseMessage').textContent=offline?'Offline authenticated session: local data available, sync deferred until internet returns.':'Role-secured Firebase connection. All cloud requests are checked by Firestore Security Rules.';
  renderPermissions();renderAll();showTab(['users','requests','fleet','entry'].includes(state.tab)&&!isAdmin()?(state.tab==='entry'&&canWrite()?'entry':'overview'):state.tab);
  if(navigator.onLine){if(!cloud.unsubs.length)listenToCloud();void flushOutbox();}
}
function lockAccess(message){
  for(const fn of cloud.unsubs.splice(0)){try{fn();}catch{}}
  cloud.role=null;cloud.ready=false;
  showGate(message);updateStatuses();
}
function renderPermissions(){
  document.querySelectorAll('[data-role-nav="admin"]').forEach(x=>x.hidden=!isAdmin());
  document.querySelectorAll('[data-role-nav="write"]').forEach(x=>x.hidden=!canWrite());
  document.querySelectorAll('[data-role-admin]').forEach(x=>x.hidden=!isAdmin());
  $('quickAdd').hidden=!canWrite()||state.tab==='entry';
  syncMobileNav();
  $('roleDescription').textContent=isAdmin()?'Admin: full operations, fleet, user roles and approvals.':hasRole('encoder')?'Encoder: create loads, correct your own loads, request voids.':'Viewer: read-only dashboard, audit, analytics and reports.';
  if(!isAdmin()&&['fleet','users','requests'].includes(state.tab))state.tab='overview';
}
function roleCacheKey(uid){return 'landfill-rbac-role:'+uid;}
function offlineRole(user){try{const v=JSON.parse(localStorage.getItem(roleCacheKey(user.uid))||'null');return v&&v.role&&ROLES.includes(v.role)&&v.active===true&&Date.now()-v.verifiedAt<7*86400000?v.role:null;}catch{return null;}}
async function authorizeUser(user){
  if(cloud.membershipUnsub){cloud.membershipUnsub();cloud.membershipUnsub=null;}
  if(!user){cloud.user=null;lockAccess('Sign in using your authorized Firebase account.');return;}
  cloud.user=user;
  showGate('Checking account approval and role…');
  try{
    let doc;
    if(navigator.onLine){doc=await cloud.fs.getDocFromServer(cloud.fs.doc(cloud.db,'members',user.uid));}
    else {const cached=offlineRole(user);if(cached){grantAccess(cached,true);return;}lockAccess('Offline access requires a previously approved session on this device (within 7 days). Connect to the internet.');return;}
    if(cloud.user!==user)return;
    const m=doc.exists()?doc.data():null;
    if(!m||m.active!==true||!ROLES.includes(m.role)){
      localStorage.removeItem(roleCacheKey(user.uid));lockAccess('Account not approved or has been disabled. Contact your system Admin.');return;
    }
    localStorage.setItem(roleCacheKey(user.uid),JSON.stringify({role:m.role,active:true,verifiedAt:Date.now()}));
    grantAccess(m.role);
    if(cloud.membershipUnsub){cloud.membershipUnsub();cloud.membershipUnsub=null;}
    cloud.membershipUnsub=cloud.fs.onSnapshot(cloud.fs.doc(cloud.db,'members',user.uid),snap=>{
      if(!snap.metadata.fromCache){const v=snap.exists()?snap.data():null;
        if(!v||v.active!==true||!ROLES.includes(v.role)){localStorage.removeItem(roleCacheKey(user.uid));lockAccess('Your account is no longer approved. Contact the Admin.');return;}
        localStorage.setItem(roleCacheKey(user.uid),JSON.stringify({role:v.role,active:true,verifiedAt:Date.now()}));
        if(v.role!==cloud.role)grantAccess(v.role);
      }
    },e=>{cloud.error='Role authorization: '+safeError(e);lockAccess('Unable to verify your role. '+safeError(e));});
  }catch(e){
    if(!navigator.onLine){const cached=offlineRole(user);if(cached){grantAccess(cached,true);return;}}
    cloud.error=safeError(e);lockAccess('Could not verify permission. Check Firebase Rules and internet connection. '+safeError(e));
  }
}
async function connectFirebase(){
  if(cloud.connecting||cloud.auth)return;
  if(!configReady()){showGate('Firebase configuration missing. The included project configuration must be deployed.');updateStatuses();return;}
  cloud.connecting=true;cloud.error='';updateStatuses();
  try{
    const base='https://www.gstatic.com/firebasejs/12.19.0/';
    const [am,fm,au]=await Promise.all([import(base+'firebase-app.js'),import(base+'firebase-firestore.js'),import(base+'firebase-auth.js')]);
    const app=am.initializeApp(window.LANDFILL_FIREBASE_CONFIG);
    cloud.firebaseApp=app;cloud.appFns=am;cloud.fs=fm;cloud.authFns=au;cloud.auth=au.getAuth(app);
    try{cloud.db=fm.initializeFirestore(app,{localCache:fm.memoryLocalCache()});}catch{cloud.db=fm.getFirestore(app);}
    au.onAuthStateChanged(cloud.auth,user=>{void authorizeUser(user);},e=>{cloud.error=safeError(e);lockAccess('Authentication error: '+safeError(e));});
  }catch(e){cloud.error=safeError(e);showGate('Could not load Firebase authentication. Connect online once to cache the app and Firebase modules. '+cloud.error);}
  finally{cloud.connecting=false;updateStatuses();}
}
async function submitLogin(ev){ev.preventDefault();if(!cloud.auth)return toast('Firebase not initialized. Connect to the internet.',true);if(!navigator.onLine)return toast('First sign-in requires internet.',true);
  $('loginSubmit').disabled=true;$('authMessage').textContent='Signing in…';
  try{await cloud.authFns.setPersistence(cloud.auth,cloud.authFns.browserLocalPersistence);await cloud.authFns.signInWithEmailAndPassword(cloud.auth,$('loginEmail').value.trim(),$('loginPassword').value);$('loginPassword').value='';}
  catch(e){$('authMessage').textContent='Sign-in failed: '+safeError(e);}
  finally{$('loginSubmit').disabled=false;}
}
async function signOut(){
  if(state.outbox.length&&!confirm(`${state.outbox.length} local changes are awaiting sync. Sign out anyway? Data stays on this device but cannot sync until an authorized account returns.`))return;
  if(cloud.membershipUnsub){cloud.membershipUnsub();cloud.membershipUnsub=null;}
  if(cloud.auth){await cloud.authFns.signOut(cloud.auth);}
  cloud.user=null;lockAccess('Signed out. Sign in with an approved account.');
}
function listenToCloud(){
  if(!cloud.user||!cloud.role||cloud.unsubs.length)return;
  for(const store of ['entries','trucks','drivers','requests']){
    const unsub=cloud.fs.onSnapshot(cloud.fs.collection(cloud.db,store),snapshot=>{void (async()=>{
      const pending=new Set((await localAll('outbox')).filter(x=>x.store===store).map(x=>x.recordId));let changed=false;
      for(const docSnap of snapshot.docs){const record=docSnap.data();if(!record||record.id!==docSnap.id||pending.has(docSnap.id))continue;
        const existing=await localGet(store,docSnap.id);
        if(store==='entries'&&existing)continue;
        if(!existing||JSON.stringify(existing)!==JSON.stringify(record)){await localPut(store,record);changed=true;}
      }
      if(changed)await reload();
    })().catch(e=>{cloud.error='Cloud download: '+safeError(e);updateStatuses();});},e=>{
      cloud.error='Firestore '+store+': '+safeError(e);updateStatuses();
      if(e.code==='permission-denied')void authorizeUser(cloud.user);
    });cloud.unsubs.push(unsub);
  }
  // Monthly report archives are immutable documents; cache for offline view/printing.
  // Failure to read the new collection must not lock users out of weighing operations.
  cloud.unsubs.push(cloud.fs.onSnapshot(cloud.fs.collection(cloud.db,'monthly_reports'),snapshot=>{
    void (async()=>{
      let changed=false;
      for(const doc of snapshot.docs){
        const record=doc.data();
        if(!record||record.id!==doc.id||record.kind!=='facility_received_monthly'||record.status!=='finalized')continue;
        const existing=await localGet('monthlyReports',doc.id);
        if(!existing){await localPut('monthlyReports',record);changed=true;}
      }
      state.enroReportError='';
      if(changed)await reload();
      else if(state.tab==='reports')renderEnro();
    })().catch(e=>{state.enroReportError='Cannot cache finalized ENRO reports: '+safeError(e);if(state.tab==='reports')renderEnro();});
  },e=>{
    state.enroReportError='Finalized reports not available from Firebase: '+safeError(e)+'. Publish the updated Firestore rules to enable the shared archive.';
    if(state.tab==='reports')renderEnro();
  }));
  if(isAdmin()){
    cloud.unsubs.push(cloud.fs.onSnapshot(cloud.fs.collection(cloud.db,'members'),snapshot=>{
      cloud.members=snapshot.docs.map(d=>({uid:d.id,...d.data()}));renderUsers();renderAudit();
    },e=>{cloud.error='Members: '+safeError(e);updateStatuses();}));
  }
}
async function flushOutbox(){
  if(cloud.busy||!cloud.ready||!cloud.user||!cloud.role||!navigator.onLine)return;
  cloud.busy=true;cloud.error='';updateStatuses();
  try{
    const tasks=(await localAll('outbox')).sort((a,b)=>a.at-b.at);
    for(const item of tasks){
      if(!navigator.onLine)break;
      const record=await localGet(item.store,item.recordId);
      if(!record){cloud.error='Queued '+item.store+' record '+item.recordId+' is missing from local storage. Pending item retained for manual investigation; missing weight is unknown, not zero.';break;}
      // No write attempt from a Viewer. Historic pre-RBAC events may be uploaded by Admin only.
      if(!allowedStore(item.store)||(!isAdmin()&&item.store==='entries'&&record.createdBy!==cloud.user.uid)){
        cloud.error='Pending records need an Admin or original Encoder account. Export a JSON backup before migrating.';break;
      }
      if(!isAdmin()&&item.store==='requests'&&record.createdBy!==cloud.user.uid){cloud.error='Request belongs to another Encoder; Admin must resolve.';break;}
      const ref=cloud.fs.doc(cloud.db,item.store,record.id);
      try{
        if(item.store==='entries'||item.store==='requests'){
          const snap=await cloud.fs.getDocFromServer(ref);
          if(snap.exists()){
            if(JSON.stringify(snap.data())===JSON.stringify(record)||Object.keys(record).every(k=>JSON.stringify(snap.data()[k])===JSON.stringify(record[k]))&&Object.keys(snap.data()).length===Object.keys(record).length){await localDelete('outbox',item.id);continue;}
            cloud.error='Cloud ID already exists with different data: '+record.id+'. Review backup.';break;
          }
        }
        await cloud.fs.setDoc(ref,record);
        await localDelete('outbox',item.id);
      }catch(e){cloud.error=`${item.store}: ${safeError(e)}`;break;}
    }
  }catch(e){cloud.error=safeError(e);}
  finally{cloud.busy=false;await reload();}
}
function renderUsers(){
  if(!isAdmin())return;
  $('userRows').innerHTML=cloud.members.length?[...cloud.members].sort((a,b)=>(a.email||'').localeCompare(b.email||'')).map(m=>`<tr><td>${escapeHTML(m.email||'')}</td><td>${escapeHTML(m.name||'')}</td><td><code>${escapeHTML(m.uid)}</code></td><td>${escapeHTML(roleLabel(m.role))}</td><td>${m.active?'Active':'Disabled'}</td><td>${m.uid===cloud.user.uid?'Current admin':`<div class="row-actions"><button type="button" class="action-link" data-user-edit="${escapeHTML(m.uid)}">Edit</button><button type="button" class="action-link" data-user-reset="${escapeHTML(m.uid)}">Reset password</button></div>`}</td></tr>`).join(''):'<tr><td colspan="6">No user profiles yet. Create the first Admin in Firebase Console, then add other users here.</td></tr>';
}
function generateTemporaryPassword(){
  if(!crypto?.getRandomValues)return toast('Secure password generation unavailable. Use HTTPS.',true);
  const chars='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  const random=new Uint32Array(20);crypto.getRandomValues(random);
  $('memberPassword').value=Array.from(random,n=>chars[n%chars.length]).join('');
  $('memberPassword').type='text';$('showMemberPassword').checked=true;
}
async function addMember(ev){
  ev.preventDefault();
  if(!requireRole('admin')||!navigator.onLine)return toast('Admin must be online to create accounts.',true);
  if(!cloud.appFns||!cloud.authFns||!cloud.firebaseApp)return toast('Firebase authentication is not ready.',true);
  if(cloud.userCreateBusy)return;
  const email=$('memberEmail').value.trim().toLowerCase(),name=$('memberName').value.trim(),role=$('memberRole').value,password=$('memberPassword').value;
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!name||name.length>100||!ROLES.includes(role)||password.length<12||password.length>128)
    return toast('Enter a valid email and name, one of the three roles, and a 12–128 character password.',true);
  if(cloud.members.some(m=>m.email?.toLowerCase()===email))return toast('This email already has a user profile. Use Edit.',true);
  if(!confirm(`Create a NEW ${roleLabel(role)} login for ${email}? The temporary password must be shared privately.`))return;
  const submit=$('createMemberSubmit'),status=$('memberCreateStatus');cloud.userCreateBusy=true;submit.disabled=true;submit.textContent='Creating account…';status.textContent='Creating Firebase login and role…';
  let secondaryApp=null,secondaryAuth=null,created=null,memberSaved=false;
  try{
    // A named secondary Firebase app prevents sign-up from replacing the logged-in Admin session.
    secondaryApp=cloud.appFns.initializeApp(window.LANDFILL_FIREBASE_CONFIG,'landfill-provision-'+uid());
    secondaryAuth=cloud.authFns.getAuth(secondaryApp);
    await cloud.authFns.setPersistence(secondaryAuth,cloud.authFns.inMemoryPersistence);
    const credential=await cloud.authFns.createUserWithEmailAndPassword(secondaryAuth,email,password);
    created=credential.user;
    if(cloud.auth.currentUser?.uid!==cloud.user?.uid||!isAdmin())throw Error('Administrator session changed during creation; user registration cancelled.');
    await cloud.fs.setDoc(cloud.fs.doc(cloud.db,'members',created.uid),{
      uid:created.uid,email,name,role,active:true,createdAt:Date.now(),updatedAt:Date.now()
    });
    memberSaved=true;
    $('memberForm').reset();$('memberRole').value='encoder';$('memberPassword').type='password';$('showMemberPassword').checked=false;
    status.textContent=`Created ${email} as ${roleLabel(role)}. Share the temporary password privately and have the user reset it after first sign-in.`;
    toast('Login and role created. Admin session retained.');
  }catch(e){
    let rollbackNote='';
    if(created&&!memberSaved){
      try{await cloud.authFns.deleteUser(created);rollbackNote=' The incomplete new login was removed.';}
      catch(rollbackError){rollbackNote=` The Auth login may still exist (UID ${created.uid}), but it has no granted role. Contact the system owner to reconcile it securely.`;}
    }
    status.textContent='Account creation failed: '+safeError(e)+rollbackNote;
    toast('Could not create account. See the message under the form.',true);
  }finally{
    if(secondaryAuth){try{await cloud.authFns.signOut(secondaryAuth);}catch{}}
    if(secondaryApp){try{await cloud.appFns.deleteApp(secondaryApp);}catch{}}
    cloud.userCreateBusy=false;submit.disabled=false;submit.textContent='Create user & assign role';
  }
}
function editMember(uidValue){
  if(!requireRole('admin')||!navigator.onLine)return toast('Admin online access required.',true);
  const m=cloud.members.find(x=>x.uid===uidValue);if(!m||m.uid===cloud.user.uid)return toast('Your own Admin access cannot be changed here.',true);
  $('editMemberUid').value=m.uid;$('editMemberDescription').textContent=m.email+' — '+m.name;
  $('editMemberRole').value=ROLES.includes(m.role)?m.role:'viewer';$('editMemberActive').checked=m.active===true;
  const dlg=$('editUserDialog');dlg.hidden=false;if(dlg.showModal)dlg.showModal();
}
async function saveMemberEdit(ev){
  ev.preventDefault();if(!requireRole('admin')||!navigator.onLine)return toast('Online Admin access is required.',true);
  const uidValue=$('editMemberUid').value,role=$('editMemberRole').value,active=$('editMemberActive').checked;
  const m=cloud.members.find(x=>x.uid===uidValue);
  if(!m||m.uid===cloud.user.uid||!ROLES.includes(role))return toast('Invalid user or role.',true);
  const btn=$('saveMemberEdit');btn.disabled=true;
  try{
    await cloud.fs.updateDoc(cloud.fs.doc(cloud.db,'members',uidValue),{role,active,updatedAt:Date.now()});
    $('editUserDialog').close?.();$('editUserDialog').hidden=true;
    toast('Role/status updated. Access rules take effect for cloud operations.');
  }catch(e){toast('Could not update user: '+safeError(e),true);}
  finally{btn.disabled=false;}
}
async function sendMemberReset(uidValue){
  if(!requireRole('admin')||!navigator.onLine)return toast('Online Admin access is required.',true);
  const m=cloud.members.find(x=>x.uid===uidValue);if(!m||!m.email)return toast('User not found.',true);
  if(!confirm(`Send a Firebase password reset email to ${m.email}?`))return;
  try{await cloud.authFns.sendPasswordResetEmail(cloud.auth,m.email);toast('Password-reset email requested. Ask user to check their inbox/spam.');}
  catch(e){toast('Reset email failed: '+safeError(e),true);}
}
function renderRequests(){
  if(!isAdmin())return;
  const rows=[...state.requests].sort((a,b)=>b.createdAt-a.createdAt);
  $('requestRows').innerHTML=rows.length?rows.map(r=>{const e=state.entries.find(x=>x.id===r.entryId);return `<tr><td>${escapeHTML(new Date(r.createdAt).toLocaleString('en-PH'))}</td><td>${escapeHTML(e?.truckCode||r.entryId)}</td><td>${escapeHTML(r.reason)}</td><td>${escapeHTML(r.createdBy)}</td><td>${escapeHTML(r.status)}</td><td>${r.status==='pending'?`<button class="action-link" data-request-approve="${escapeHTML(r.id)}">Approve void</button> <button class="action-link warn" data-request-reject="${escapeHTML(r.id)}">Reject</button>`:escapeHTML(r.decisionNote||'—')}</td></tr>`;}).join(''):'<tr><td colspan="6">No void requests yet.</td></tr>';
}
async function decideRequest(id,approve){
  if(!requireRole('admin')||!navigator.onLine||!cloud.ready)return toast('Online Admin access is required to decide requests.',true);
  const request=state.requests.find(r=>r.id===id);if(!request||request.status!=='pending')return toast('Request is no longer pending.',true);
  const reason=prompt(approve?'Admin approval note (optional):':'Reason for rejecting this request (required):','');if(reason===null)return;
  if(!approve&&!reason.trim())return toast('A rejection reason is required.',true);
  const entry=currentEntries().find(e=>e.id===request.entryId);if(approve&&!entry)return toast('The referenced entry is no longer active. Reject or investigate.',true);
  const resolution=approve?{...entry,id:uid(),rootId:entry.rootId||entry.id,supersedesId:entry.id,kind:'void',notes:('VOID REASON: '+request.reason+' | ADMIN: '+reason).slice(0,1000),createdAt:Date.now(),createdBy:cloud.user.uid,deviceId:deviceId()}:null;
  const updated={...request,status:approve?'approved':'rejected',reviewedBy:cloud.user.uid,reviewedAt:Date.now(),decisionNote:reason.trim().slice(0,600),resolutionEventId:resolution?.id||''};
  try{
    const batch=cloud.fs.writeBatch(cloud.db);
    if(resolution)batch.set(cloud.fs.doc(cloud.db,'entries',resolution.id),resolution);
    batch.update(cloud.fs.doc(cloud.db,'requests',id),updated);
    await batch.commit();
    if(resolution)await localPut('entries',resolution);
    await localPut('requests',updated);await reload();toast(approve?'Void approved and applied.':'Request rejected.');
  }catch(e){toast('Decision not saved: '+safeError(e),true);}
}

async function checkUpdates(){if(!navigator.onLine)return toast('Internet is required to check for updates.',true);try{const resp=await fetch('./version.json?check='+Date.now(),{cache:'no-store'});if(!resp.ok)throw Error('Version file is not available');const data=await resp.json();if(data.version&&data.version!==VERSION){if(confirm(`Published version ${data.version} differs from installed ${VERSION}. Reload to get the latest app? Ensure local data is backed up first.`)){const reg=await navigator.serviceWorker?.getRegistration();if(reg){await reg.update();reg.waiting?.postMessage('SKIP_WAITING');}const url=new URL(location.href);url.searchParams.set('app-update',data.version);location.replace(url.href);}}else toast('You are using the latest published version ('+VERSION+').');}catch(e){toast('Unable to check updates: '+safeError(e),true);}}
function bindUI(){$('attentionActions').addEventListener('click',ev=>{const b=ev.target.closest('[data-attention]');if(b)reviewAttention(b.dataset.attention);});const openPendingAudit=ev=>{const b=ev.target.closest('[data-pending-audit]');if(!b)return;showTab('audit');showAuditDetails(b.dataset.pendingAudit);};$('syncReviewRows').addEventListener('click',openPendingAudit);$('syncMobileCards').addEventListener('click',openPendingAudit);document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>showTab(b.dataset.tab)));$('mobileMoreToggle').addEventListener('click',toggleMobileMore);document.addEventListener('click',ev=>{if(!ev.target.closest('.mobile-more-wrap'))closeMobileMore();});document.addEventListener('keydown',ev=>{if(ev.key==='Escape')closeMobileMore();});document.querySelectorAll('[data-go]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.go==='entry')resetEntry();showTab(b.dataset.go);}));$('quickAdd').addEventListener('click',()=>{resetEntry();showTab('entry');});for(const id of ['period','dashFrom','dashTo'])$(id).addEventListener('change',renderOverview);for(const id of ['logSearch','logType','logTruck'])$(id).addEventListener(id==='logSearch'?'input':'change',()=>{state.logPage=0;renderLogbook();});$('logPrev').onclick=()=>{state.logPage--;renderLogbook();};$('logNext').onclick=()=>{state.logPage++;renderLogbook();};for(const id of ['auditType','auditFrom','auditTo','auditSearch'])$(id).addEventListener(id==='auditSearch'?'input':'change',()=>{state.auditPage=0;renderAudit();});$('auditClear').onclick=()=>{$('auditType').value='all';$('auditFrom').value='';$('auditTo').value='';$('auditSearch').value='';state.auditPage=0;renderAudit();};$('auditExport').onclick=exportAudit;$('auditPrev').onclick=()=>{state.auditPage--;renderAudit();};$('auditNext').onclick=()=>{state.auditPage++;renderAudit();};$('auditRows').addEventListener('click',ev=>{const b=ev.target.closest('[data-audit-detail]');if(b)showAuditDetails(b.dataset.auditDetail);});$('auditClose').onclick=()=>{$('auditDialog').close?.();$('auditDialog').removeAttribute('open');};$('entryTruck').onchange=()=>{const t=state.trucks.find(x=>x.id===$('entryTruck').value);if(t&&!state.editId)$('entryTare').value=t.tareKg;updateStandardTareHint();entryNet();};document.querySelectorAll('[data-entry-category]').forEach(button=>button.addEventListener('click',()=>setEntryCategory(button.dataset.entryCategory)));for(const id of ['entryTare','entryGross'])$(id).addEventListener('input',entryNet);$('entryForm').addEventListener('submit',ev=>void submitEntry(ev));$('resetEntry').addEventListener('click',resetEntry);$('recordAnotherLoad').onclick=()=>{resetEntry();$('entryTruck').focus();};$('viewSavedLogbook').onclick=()=>{state.duplicateReview=null;state.logPage=0;showTab('logbook');};$('addFromEntry').onclick=()=>isAdmin()?showTab('fleet'):toast('Ask the Admin to register trucks or drivers.',true);$('analysisQuality').addEventListener('click',ev=>{if(ev.target.closest('[data-review-duplicates]'))reviewDuplicates();});$('clearDuplicateReview').addEventListener('click',clearDuplicateReview);const handleLoadAction=ev=>{const b=ev.target.closest('button');if(b?.dataset.edit)editEntry(b.dataset.edit);if(b?.dataset.void)void voidEntry(b.dataset.void);};$('logRows').addEventListener('click',handleLoadAction);$('logMobileCards').addEventListener('click',handleLoadAction);$('printLogbook').onclick=printLogbook;for(const id of ['reportFrom','reportTo','reportTruck','reportType'])$(id).addEventListener('change',renderReport);$('enroMonth').onchange=()=>{state.enroSelection='draft';$('enroReviewed').checked=false;renderEnro();};
$('enroArchiveSelect').onchange=ev=>{state.enroSelection=ev.target.value;renderEnro();};
$('enroPreview').onclick=()=>{state.enroSelection='draft';renderEnro();};
$('enroFinalize').onclick=()=>void finalizeEnro();
$('enroPrint').onclick=printEnro;
$('enroDownload').onclick=downloadFinalEnro;
window.addEventListener('afterprint',()=>{document.body.classList.remove('print-enro','print-ledger','print-logbook');});
$('buildReport').onclick=renderReport;$('printReport').onclick=startLedgerPrint;$('exportReport').onclick=()=>exportCSV(reportData(),`landfill-report-${$('reportFrom').value||'all'}-${$('reportTo').value||'all'}.csv`);$('aiPeriod').onchange=renderAnalytics;$('refreshAI').onclick=renderAnalytics;$('truckForm').addEventListener('submit',ev=>void addTruck(ev));$('driverForm').addEventListener('submit',ev=>void addDriver(ev));$('truckRows').onclick=ev=>{const b=ev.target.closest('button');if(b?.dataset.truckEdit)void fleetAction('truck',b.dataset.truckEdit,'edit');if(b?.dataset.truckToggle)void fleetAction('truck',b.dataset.truckToggle,'toggle');};$('driverRows').onclick=ev=>{const b=ev.target.closest('button');if(b?.dataset.driverEdit)void fleetAction('driver',b.dataset.driverEdit,'edit');if(b?.dataset.driverToggle)void fleetAction('driver',b.dataset.driverToggle,'toggle');};$('exportBackup').onclick=()=>void exportBackup();$('importBackup').addEventListener('change',ev=>void importBackup(ev));$('exportAllCSV').onclick=()=>exportCSV(currentEntries().sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time)),`landfill-all-records-${phNow().date}.csv`);$('checkUpdates').onclick=()=>void checkUpdates();$('syncNow').onclick=()=>{if(!cloud.user||!cloud.role)return toast('Sign in first.',true);if(!cloud.ready)void connectFirebase();else void flushOutbox();};window.addEventListener('online',()=>{updateStatuses();if(cloud.auth&&cloud.user)void authorizeUser(cloud.user);else if(!cloud.auth)void connectFirebase();});window.addEventListener('offline',updateStatuses);$('loginForm').addEventListener('submit',ev=>void submitLogin(ev));$('signOutTop').onclick=()=>void signOut();$('signOutSettings').onclick=()=>void signOut();$('signOutGate').onclick=()=>void signOut();$('memberForm').addEventListener('submit',ev=>void addMember(ev));$('generateMemberPassword').onclick=generateTemporaryPassword;$('showMemberPassword').onchange=ev=>{$('memberPassword').type=ev.target.checked?'text':'password';};$('editMemberForm').addEventListener('submit',ev=>void saveMemberEdit(ev));$('cancelMemberEdit').onclick=()=>{$('editUserDialog').close?.();$('editUserDialog').hidden=true;};$('userRows').addEventListener('click',ev=>{const e=ev.target.closest('[data-user-edit]'),r=ev.target.closest('[data-user-reset]');if(e)editMember(e.dataset.userEdit);if(r)void sendMemberReset(r.dataset.userReset);});$('requestRows').addEventListener('click',ev=>{const a=ev.target.closest('[data-request-approve]'),r=ev.target.closest('[data-request-reject]');if(a)void decideRequest(a.dataset.requestApprove,true);if(r)void decideRequest(r.dataset.requestReject,false);});}
async function initialize(){try{document.querySelectorAll('[data-app-version]').forEach(el=>el.textContent=VERSION);database=await openDatabase();const now=phNow();for(const id of ['entryDate','reportTo','dashTo'])$(id).value=now.date;for(const id of ['reportFrom','dashFrom'])$(id).value=now.date.slice(0,7)+'-01';$('entryTime').value=now.time;$('enroMonth').value=priorMonth(now.date.slice(0,7));bindUI();await reload();showGate('Checking Firebase authentication…');if('serviceWorker' in navigator&&location.protocol.startsWith('http')){navigator.serviceWorker.register('./sw.js').catch(e=>console.warn('Offline worker registration failed:',e));}void connectFirebase();}catch(e){$('authMessage').textContent='App startup failed before login: '+safeError(e);document.querySelector('.content').innerHTML=`<div class="panel"><h2>App startup issue</h2><p>The app could not finish starting. Your saved weighing records have not been intentionally changed or cleared. Reopen while online after installing the fixed release.</p><p class="danger-text">${escapeHTML(safeError(e))}</p></div>`;}}
initialize();
