'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const app=fs.readFileSync('app.js','utf8');
const html=fs.readFileSync('index.html','utf8');
const css=fs.readFileSync('styles.css','utf8');
const begin=app.indexOf('/* SAVE_CONFIRMATION_HELPERS_START */');
const end=app.indexOf('/* SAVE_CONFIRMATION_HELPERS_END */',begin);
assert.ok(begin>=0&&end>begin,'Save receipt status helper exists');
const helper=app.slice(begin,end+'/* SAVE_CONFIRMATION_HELPERS_END */'.length);
const status=new Function(helper+';return entrySyncReceipt;')();
test('new weighing remains waiting while its entry is queued, even when connected',()=>{
  assert.equal(status('new-entry',[{id:'entries:new-entry',store:'entries',recordId:'new-entry'}]),
    'Saved on this device · waiting to sync');
});
test('a different pending record does not imply the saved entry is unsynced',()=>{
  assert.equal(status('new-entry',[{store:'entries',recordId:'other'},{store:'trucks',recordId:'truck'}]),'Synced');
});
test('after confirmed upload removes queue entry, status changes to Synced',()=>{
  const queue=[{store:'entries',recordId:'new-entry'}];
  assert.equal(status('new-entry',queue),'Saved on this device · waiting to sync');
  queue.splice(0,1);
  assert.equal(status('new-entry',queue),'Synced');
});
test('no confirmation without a newly saved ID',()=>{
  assert.equal(status('',[]),null);
});
test('entry queue is persisted before sync and only acknowledged or equal uploads are dequeued',()=>{
  assert.match(app,/async function saveRecord\(store,record,send=true\)\{[^}]*await localPut\(store,record\);if\(send\)await enqueue\(store,record\)/);
  assert.ok(app.includes('await cloud.fs.setDoc(ref,record);'));
  assert.ok(app.includes("await localDelete('outbox',item.id);"));
  assert.ok(!app.includes("if(!record){await localDelete('outbox'"));
});
test('successful save remains on the form as receipt and offers a next-load action',()=>{
  assert.ok(app.includes("showEntrySaveResult(rec,!!prev)"));
  assert.ok(app.includes("$('entryInputArea').hidden=true"));
  assert.ok(app.includes("$('entrySaveResult').hidden=false"));
  assert.ok(app.includes("$('recordAnotherLoad').onclick"));
  assert.ok(html.includes('id="recordAnotherLoad"'));
  assert.ok(html.includes('id="entrySaveSyncStatus"'));
  assert.ok(html.includes('id="entrySaveResult"'));
});
test('clear/new-entry and edit restore input form',()=>{
  assert.match(app,/function resetEntry\(\)\{[^}]*\$\('entrySaveResult'\)\.hidden=true;\$\('entryInputArea'\)\.hidden=false/);
  assert.match(app,/function editEntry\(id\)\{[^}]*\$\('entrySaveResult'\)\.hidden=true;\$\('entryInputArea'\)\.hidden=false/);
});
test('first sign-in message is accurate and mobile layout is supported',()=>{
  assert.ok(!html.toLowerCase().includes('no login is required'));
  assert.ok(html.includes('First sign-in requires internet access and an approved account.'));
  assert.ok(css.includes('.entry-save-actions'));
  assert.ok(css.includes('@media(max-width:570px)'));
  const version=JSON.parse(fs.readFileSync('version.json','utf8')).version;
  assert.match(version,/^\d+\.\d+\.\d+$/);
  assert.ok(app.includes("const VERSION = '"+version+"'"));
});
