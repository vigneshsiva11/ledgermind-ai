import {credentials,authenticate} from '../reviewer-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sample from '../public/sample-lines.json' with {type:'json'};
import {lineInput,matchLines,LineError} from '../lines.mjs';
import {investigate,fixtures,assessMemory,quantityChecks} from '../ledger.mjs';

function exact() {
  const invoice=structuredClone(sample);
  invoice.receipts[1].received=10;
  invoice.lines[2].billed=30;
  return invoice;
}
const item={lineId:'A',sku:'Cable'};
function single(billed=100,deliveries=[100],id='INV-3001') {
  return {...sample,id,po:'PO-3000',poLines:[{...item,ordered:100,agreedPaise:150}],
    lines:[{...item,billed,billedPaise:150}],
    receipts:deliveries.map((received,i)=>({...item,received,receiptId:'R'+i}))};
}
function match(input,earlier=[]) {
  const invoice={...input,...lineInput(input)};
  return {...invoice,...matchLines(invoice,earlier)};
}
const history=[{caseId:'CASE-1041',outcome:'partial_delivery',expiresAt:'2099-01-01'}];
function check(invoice,expected) {
  assert.deepEqual(invoice.lineResults.map(l=>l.classification),expected);
  const hold=expected.some(c=>c!=='EXACT_MATCH');
  assert.equal(invoice.matchStatus,hold?'REVIEW_REQUIRED':'EXACT_MATCH');
  for(const cases of [[],history]) assert.equal(investigate(invoice,cases).hold,hold);
  return invoice.lineResults[0];
}

test('three exact lines match by identifier regardless of invoice order',()=>{
  const i=exact();
  i.lines.reverse();
  check(match(i),['EXACT_MATCH','EXACT_MATCH','EXACT_MATCH']);
});
test('one short receipt holds all three lines for review',()=>{
  const i=exact();
  i.receipts[1].received=5;
  check(match(i),['EXACT_MATCH','QUANTITY_MISMATCH','EXACT_MATCH']);
});
test('three different discrepancies on one invoice',()=>{
  const i=structuredClone(sample);
  i.lines[0].billedPaise++;
  check(match(i),['PRICE_MISMATCH','QUANTITY_MISMATCH','PARTIAL_INVOICE']);
});
test('out-of-order deliveries reach exactly 100',()=>{
  const i=single(100,[40,30,30]);
  i.receipts.reverse();
  assert.equal(check(match(i),['EXACT_MATCH']).received,100);
});
test('40 plus 30 leaves 30 unreceived, never inferred as confirmed',()=>{
  const i=match(single(100,[40,30]));
  const l=check(i,['QUANTITY_MISMATCH']);
  assert.equal(l.received,70);
  assert.equal(l.outstandingDelivery,30);
  assert.ok(l.codes.includes('PARTIAL_RECEIPT'));
  assert.match(l.explanation,/needs verification/);
  assert.deepEqual(investigate(i,history).used,['CASE-1041']);
  assert.equal(quantityChecks(i,['CASE-1041'])[0].finding,'Needs verification');
});
test('duplicate receipt counted once and conflicting quantity requires review',()=>{
  const i=single(100,[40,30]);
  i.receipts.push({...i.receipts[1]});
  const l=check(match(i),['QUANTITY_MISMATCH']);
  assert.equal(l.received,70);
  assert.deepEqual(l.repeatedReceiptIds,['R1']);
  i.receipts[2].received=60;
  const disputed=check(match(i),['INVALID_LINE']);
  assert.equal(disputed.received,null);
  assert.equal(disputed.outstandingDelivery,null);
  i.receipts.reverse();
  assert.deepEqual(match(i).lineResults[0],disputed);
});
test('partial receipt distinct from partial billing when invoiced equals received',()=>{
  const l=check(match(single(80,[80])),['PARTIAL_RECEIPT']);
  assert.equal(l.outstandingDelivery,20);
  assert.equal(l.remainingUninvoiced,20);
});
test('partial invoice retains 60 unbilled and a hold',()=>{
  const l=check(match(single(40)),['PARTIAL_INVOICE']);
  assert.equal(l.remainingUninvoiced,60);
  assert.equal(l.outstandingDelivery,0);
});
test('two partial invoices cover the order without implying approval',()=>{
  const a=single(40),b=single(60,[100],'INV-3002');
  const l=check(match(b,[a,a,b]),['PARTIAL_INVOICE']);
  assert.equal(l.previouslyInvoiced,40);
  assert.equal(l.cumulativeBilled,100);
  assert.equal(l.remainingUninvoiced,0);
  assert.equal(l.received,100);
});
test('cumulative overbilling uses scoped earlier invoices exactly once',()=>{
  const a=single(40),b=single(61,[100],'INV-3002');
  const l=check(match(b,[a,{...a,id:'INV-4001',vendorId:'other'},{...a,id:'INV-4002',po:'PO-40'}]),['OVERBILLING']);
  assert.equal(l.cumulativeBilled,101);
});
test('missing PO line and omitted invoice line are separate discrepancies',()=>{
  const i=single();
  i.lines[0].lineId='B';
  check(match(i),['MISSING_INVOICE_LINE','MISSING_PO_LINE']);
});
test('same SKU on separate PO lines never offsets quantities',()=>{
  const i=exact();
  for (const row of [...i.poLines,...i.lines,...i.receipts]) row.sku='Cable';
  i.lines[0].billed=5;
  i.lines[1].billed=25;
  check(match(i),['PARTIAL_INVOICE','OVERBILLING','EXACT_MATCH']);
});
test('price mismatch has exact signed amount even past safe integer range',()=>{
  const i=single();
  i.lines[0].billedPaise=Number.MAX_SAFE_INTEGER;
  const l=check(match(i),['PRICE_MISMATCH']);
  assert.equal(l.amountDeltaPaise,'900719925474084100');
  i.lines[0].billedPaise=149;
  assert.equal(match(i).lineResults[0].amountDeltaPaise,'-100');
});
test('invalid quantities, prices, empty or repeated lines are rejected',()=>{
  for (const [list,field] of [['lines','billed'],['poLines','ordered'],['receipts','received'],['lines','billedPaise'],['poLines','agreedPaise']]) {
    for (const invalid of [-1,0.5,null,'5',undefined,Number.MAX_SAFE_INTEGER+1]) {
      const i=single();
      i[list][0][field]=invalid;
      assert.throws(()=>match(i),LineError);
    }
  }
  for (const key of ['lines','poLines']) {
    const i=single();
    i[key].push({...i[key][0]});
    assert.throws(()=>match(i),LineError);
  }
  assert.throws(()=>match({...single(),lines:[]}),LineError);
  assert.throws(()=>match(single(100,[Number.MAX_SAFE_INTEGER,1])),LineError);
});
test('missing, excess and unmatched receipts cannot establish an exact match',()=>{
  assert.equal(check(match(single(100,[])),['MISSING_RECEIPT']).received,null);
  assert.ok(match(single(100,[101])).lineResults[0].codes.includes('EXCESS_RECEIPT'));
  const i=single();
  i.receipts.push({...i.receipts[0],lineId:'unknown'});
  check(match(i),['EXACT_MATCH','INVALID_LINE']);
  const wrong=single();
  wrong.receipts[0].sku='Other';
  assert.equal(check(match(wrong),['INVALID_LINE']).received,null);
  const bad=single();
  bad.lines[0].sku='Other';
  check(match(bad),['INVALID_LINE']);
});
test('closed short shipment overrides past split delivery without changing quantities',()=>{
  const i=match({...single(100,[40,30]),shipment:'closed'});
  const memory=assessMemory(i,history);
  assert.equal(memory.override,true);
  const r=investigate(i,memory.eligible);
  assert.equal(r.hold,true);
  assert.deepEqual(r.used,[]);
  assert.match(r.action,/corrected invoice/);
  assert.equal(i.lineResults[0].received,70);
});

async function app(t,db=':memory:',options={}) {
  const proc=spawn(process.execPath,['server.mjs'],{env:{...process.env,...credentials,NODE_ENV:'development',PORT:'0',HOST:'127.0.0.1',LEDGER_DB:db,HINDSIGHT_API_KEY:'',...options}});
  const stop=async()=>{if(proc.exitCode===null && !proc.signalCode){const done=once(proc,'exit');proc.kill();await done;}};
  t.after(stop);
  const [chunk]=await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw Error('Server stopped');})]);
  const base='http://127.0.0.1:'+chunk.toString().match(/port (\d+)/)[1]+'/api/invoices';
  const headers=await authenticate(base);
  return {stop,request:async(path,body,status=200)=>{
    const r=await fetch(base+path,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,data.error);
    return data;
  }};
}
test('API: sample invoice, evidence and safe holds before and after local recall',async t=>{
  const {request}=await app(t);
  const {invoice}=await request('',sample,201);
  check(invoice,['EXACT_MATCH','QUANTITY_MISMATCH','PARTIAL_INVOICE']);
  const path='/'+sample.id+'/';
  const first=await request(path+'investigate',{});
  assert.equal(first.baseline.hold,true);
  assert.equal(first.checks.length,3);
  await request('/INV-1041/verify',{outcome:'partial_delivery',reference:'SHIP-2180'},201);
  const after=await request(path+'investigate',{});
  assert.deepEqual(after.lineResults,first.lineResults);
  assert.deepEqual(after.enhanced.used,['CASE-1041']);
  assert.equal(after.enhanced.hold,true);
  assert.equal(after.checks[0].check,'Check shipment status');
  await request(path+'verify',{outcome:'receipt_error',reference:'GRN-999'},400);
});
test('API: malformed input rejected and duplicate ID traced without inflating cumulative billing',async t=>{
  const {request}=await app(t);
  await request('',{...single(),lines:[]},400);
  await request('',single(100,[-1]),400);
  await request('',single(40),201);
  await request('',single(80),409);
  const events=(await request('/INV-3001/audit')).events;
  assert.equal(events[0].event,'intake.duplicate');
  const second=single(60,[100],'INV-3002');
  second.previouslyInvoiced=0;
  const {invoice}=await request('',second,201);
  assert.equal(invoice.lineResults[0].cumulativeBilled,100);
  const third=await request('',single(1,[100],'INV-3003'),201);
  check(third.invoice,['OVERBILLING']);
});
test('API: earlier receipts and bill history survive SQLite restart without counting future bills',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-lines-'));
  const db=join(dir,'demo.sqlite');
  try {
    const a=await app(t,db);
    await a.request('',single(40,[40]),201);
    const second=single(60,[60],'INV-3002');
    second.receipts[0].receiptId='R1';
    await a.request('',second,201);
    await a.stop();
    const b=await app(t,db);
    const rows=(await b.request('')).invoices.slice(-2);
    assert.deepEqual(rows.map(i=>i.lineResults[0].cumulativeBilled),[40,100]);
    assert.deepEqual(rows.map(i=>i.lineResults[0].received),[40,100]);
    assert.equal((await b.request('/INV-3002/investigate',{})).baseline.hold,true);
    await b.stop();
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('API: repeated legacy invoices use a single cumulative receipt snapshot',async t=>{
  const {request}=await app(t);
  const invoice={...fixtures[0],id:'INV-4010',po:'PO-4010',received:100,billed:40};
  await request('',invoice,201);
  const {invoice:second}=await request('',{...invoice,id:'INV-4011',billed:60},201);
  const l=check(second,['PARTIAL_INVOICE']);
  assert.equal(l.received,100);
  assert.equal(l.cumulativeBilled,100);
});

test('API: one simulated Hindsight recall per invoice, unchanged line quantities and closed override',async t=>{
  const calls=[];
  const mock=createServer(async(req,res)=>{
    let raw='';
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    const recall=req.url.endsWith('/recall');
    calls.push(recall ? body.tags[0] : body.items[0].document_id);
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify(recall ? {results:[{document_id:'CASE-1041'}]} : {}));
  });
  mock.listen(0,'127.0.0.1');
  await once(mock,'listening');
  t.after(()=>mock.close());
  const {request}=await app(t,':memory:',{HINDSIGHT_API_KEY:'test-only',HINDSIGHT_BANK_ID:'local',
    HINDSIGHT_BASE_URL:'http://127.0.0.1:'+mock.address().port});
  const saved=await request('/INV-1041/verify',{outcome:'partial_delivery',reference:'SHIP-2180'},201);
  assert.equal(saved.record.sync,'synced');
  for (const i of [sample,{...sample,id:'INV-2202',po:'PO-5202',shipment:'closed'}]) {
    const {invoice}=await request('',i,201);
    const data=await request('/'+i.id+'/investigate',{});
    const closed=i.shipment==='closed';
    assert.equal(data.mode,'hindsight');
    assert.deepEqual(data.lineResults,invoice.lineResults);
    assert.equal(data.override,closed);
    assert.deepEqual(data.enhanced.used,closed?[]:['CASE-1041']);
    assert.equal(data.baseline.hold,true);
    assert.equal(data.enhanced.hold,true);
  }
  assert.deepEqual(calls,['CASE-1041','vendor:orion','vendor:orion']);
});
