import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVerifier, reviewers} from '../reviewer.mjs';
import {fixtures} from '../ledger.mjs';
import sample from '../public/sample-lines.json' with {type:'json'};

const password=randomBytes(32).toString('hex');
const reviewer='review-'+randomBytes(5).toString('hex');
const hash=await createVerifier(password);
const options={...process.env,HOST:'127.0.0.1',PORT:'0',NODE_ENV:'development',
  LEDGER_DB:':memory:',LEDGER_LLM_PROVIDER:'openai',OPENAI_API_KEY:'',GEMINI_API_KEY:'',HINDSIGHT_API_KEY:'',LEDGER_REVIEWER_ID:reviewer,LEDGER_REVIEWER_HASH:hash};
const endpoint=id=>'/api/invoices/'+id+'/review';
const exact=(id,changes={})=>({...fixtures[4],id:'INV-'+id,po:'PO-'+id,...changes});

async function start(env={}) {
  const child=spawn(process.execPath,['server.mjs'],{env:{...options,...env}});
  const msg=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('startup failed');})]);
  const origin='http://127.0.0.1:'+msg[0].toString().match(/port (\d+)/)[1];
  async function request(path,body,session={},headers={}) {
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',
      headers:{origin,'content-type':'application/json',...session,...headers},
      body:body===undefined?undefined:Buffer.isBuffer(body)||typeof body==='string'?body:JSON.stringify(body)});
    const data=await response.json();
    return {data,status:response.status,cookie:response.headers.get('set-cookie')};
  }
  async function login() {
    const result=await request('/api/login',{id:reviewer,password});
    assert.equal(result.status,200);
    assert.ok(/HttpOnly/i.test(result.cookie) && /Secure/i.test(result.cookie) && /SameSite=Strict/i.test(result.cookie));
    return {cookie:result.cookie.split(';')[0],'x-csrf-token':result.data.csrf};
  }
  const stop=async()=>{if(child.exitCode===null && !child.signalCode){const done=once(child,'exit');child.kill();await done;}};
  return {request,login,stop};
}
let api,session;
before(async()=>{api=await start();session=await api.login();});
after(async()=>{await api?.stop();});
async function review(id,client=api,identity=session) {
  const result=await client.request(endpoint(id),undefined,identity);
  assert.equal(result.status,200);
  return result.data.review;
}
async function add(input) {
  const r=await api.request('/api/invoices',input,session);
  assert.equal(r.status,201);
  return r.data.invoice.review;
}
async function act(id,action,reason,version) {
  return api.request(endpoint(id),{action,reason,version:version ?? (await review(id)).version},session);
}
function blocked(r) {
  assert.equal(r.paymentHold,true);
  assert.equal(r.simulatedEligible,false);
  assert.equal(r.execution,'NOT_EXECUTED');
}

test('exact match starts pending, without simulated eligibility',async()=>{
  const r=await review('INV-1125');
  assert.equal(r.match,'EXACT_MATCH');
  assert.equal(r.state,'PENDING_REVIEW');
  assert.ok(r.actions.includes('approve'));
  blocked(r);
});
test('authorized approval changes only simulated eligibility',async()=>{
  await add(exact(7000));
  const r=await act('INV-7000','approve');
  assert.equal(r.status,200);
  assert.equal(r.data.review.state,'APPROVED');
  assert.equal(r.data.review.simulatedEligible,true);
  assert.equal(r.data.review.paymentHold,false);
  assert.equal(r.data.review.execution,'NOT_EXECUTED');
  assert.equal(r.data.review.history[0].reviewer,reviewer);
});
test('no reviewer configuration disables decisions and login',async t=>{
  const client=await start({LEDGER_REVIEWER_ID:'',LEDGER_REVIEWER_HASH:''});
  t.after(client.stop);
  assert.equal((await client.request('/api/login',{id:reviewer,password})).status,403);
  assert.equal((await client.request(endpoint('INV-1125'),{action:'approve'},session)).status,403);
});
test('forged user, role, approval and payment fields are rejected',async()=>{
  const path=endpoint('INV-1125');
  const body={action:'approve',version:(await review('INV-1125')).version,role:'reviewer',userId:reviewer,approved:true,paid:true};
  assert.equal((await api.request(path,body)).status,401);
  assert.equal((await api.request(path,body,session)).status,400);
  const forged=await add(exact(7001,{review:{state:'APPROVED'},paid:true,hold:false}));
  blocked(forged);
});
test('unauthenticated or forged sessions cannot approve or write evidence',async()=>{
  for (const path of [endpoint('INV-1125'),'/api/invoices/INV-1041/verify','/api/invoices','/api/invoices/INV-1041/retry']) {
    assert.equal((await api.request(path,{})).status,401);
    assert.equal((await api.request(path,{}, {cookie:'__Host-LedgerMind='+randomBytes(32).toString('hex')})).status,401);
  }
  blocked(await review('INV-1125'));
});
for (const [name,invoice] of [
  ['quantity mismatch',exact(7010,{received:20})],['unit price',exact(7011,{billedPaise:1})],
  ['partial receipt',exact(7012,{received:20,billed:20})],['partial invoice',exact(7013,{billed:20})],
  ['overbilling',exact(7014,{billed:26})],['missing GRNs',{...sample,id:'INV-7015',po:'PO-7015',receipts:[]}],
  ['conflicting GRNs',{...sample,id:'INV-7016',po:'PO-7016',receipts:[...sample.receipts,{...sample.receipts[0],received:6}]}],
  ['multi-line shortage',{...sample,id:'INV-7017',po:'PO-7017',lines:sample.poLines.map(l=>({...l,billed:l.ordered,billedPaise:l.agreedPaise}))}]
]) {
  test(name+' blocks direct approval',async()=>{
    const initial=await add(invoice);
    assert.equal(initial.state,'ON_HOLD');
    const response=await act(invoice.id,'approve');
    assert.equal(response.status,409);
    const current=await review(invoice.id);
    assert.deepEqual(current,initial);blocked(current);
  });
}
test('reject with reason preserves the invoice and records a final decision',async()=>{
  await add(exact(7020));
  const r=await act('INV-7020','reject','Incorrect supplier');
  assert.equal(r.data.review.state,'REJECTED');blocked(r.data.review);
  assert.equal(r.data.review.history[0].reason,'Incorrect supplier');
  assert.ok((await api.request('/api/invoices')).data.invoices.some(i=>i.id==='INV-7020'));
});
test('reject and evidence request require a substantive reason',async()=>{
  for (const action of ['reject','request_evidence']) for (const reason of [undefined,' ','a'.repeat(501),false,'bad\nline'])
    assert.equal((await act('INV-1125',action,reason)).status,400);
  assert.equal((await review('INV-1125')).revision,0);
});
test('requesting evidence blocks approval even on a match and allows rejection',async()=>{
  await add(exact(7021));
  const r=await act('INV-7021','request_evidence','Need the receiving log');
  assert.equal(r.data.review.state,'NEEDS_EVIDENCE');blocked(r.data.review);
  assert.equal((await act('INV-7021','approve')).status,409);
  assert.equal((await act('INV-7021','reject','Missing receipt')).status,200);
});
test('terminal states reject conflicting actions',async()=>{
  for (const [n,action,next] of [[7022,'approve','reject'],[7023,'reject','approve']]) {
    await add(exact(n));
    const id='INV-'+n;
    const accepted=await act(id,action,'Checked');
    assert.equal(accepted.status,200);
    assert.equal((await act(id,next,'Different')).status,409);
    assert.deepEqual(await review(id),accepted.data.review);
  }
});
test('idempotent retry and duplicate invoice cannot create a second approval',async()=>{
  const initial=await add(exact(7024));
  for (let i=0;i<2;i++) assert.equal((await act('INV-7024','approve','',initial.version)).status,200);
  assert.equal((await api.request('/api/invoices',exact(7024,{billed:99}),session)).status,409);
  assert.equal((await review('INV-7024')).history.length,1);
});
test('concurrent approval and rejection commit one decision',async()=>{
  const initial=await add(exact(7025));
  const results=await Promise.all(['approve','reject','approve'].map(action=>act('INV-7025',action,'Checked',initial.version)));
  assert.deepEqual([...new Set(results.map(r=>r.status))].sort(),[200,409]);
  assert.equal((await review('INV-7025')).history.length,1);
});
test('stale version cannot approve after evidence is requested',async()=>{
  const initial=await add(exact(7026));
  await act('INV-7026','request_evidence','Missing reference');
  assert.equal((await act('INV-7026','approve','',initial.version)).status,409);
  blocked(await review('INV-7026'));
});
test('audit has identity, action, transitions, reason, timestamp and snapshot without session secrets',async()=>{
  const initial=await add(exact(7027));
  await act('INV-7027','request_evidence','Check shipment');
  await act('INV-7027','reject','Supplier confirmed');
  const r=await review('INV-7027');
  assert.deepEqual(r.history.map(h=>h.previousState),['PENDING_REVIEW','NEEDS_EVIDENCE']);
  assert.deepEqual(r.history.map(h=>h.newState),['NEEDS_EVIDENCE','REJECTED']);
  const path='/api/invoices/INV-7027/audit';
  const trace=(await api.request(path,undefined,session)).data.events.filter(e=>e.event==='review.decision');
  assert.equal(trace.length,2);
  const first=JSON.parse(trace[1].detail);
  assert.equal(first.invoiceId,'INV-7027');assert.equal(first.reviewer,reviewer);
  assert.equal(first.action,'request_evidence');assert.equal(first.reason,'Check shipment');
  assert.equal(first.snapshot,initial.snapshot);assert.equal(first.happenedAt,trace[1].happenedAt);
  assert.ok(Number.isFinite(Date.parse(first.happenedAt)));
  for(const secret of [password,hash,...Object.values(session)]) assert.ok(!JSON.stringify(trace).includes(secret));
  assert.equal((await api.request(path)).data.events.some(e=>e.event==='review.decision'),false);
  assert.equal((await api.request(endpoint('INV-7027'))).data.review.history,undefined);
});
test('memory and verification never change approval state or release a hold',async()=>{
  const path='/api/invoices/';
  await api.request(path+'INV-1041/verify',{outcome:'partial_delivery',reference:'SHIP-2180'},session);
  for (const id of ['INV-1041','INV-1082','INV-1120']) {
    const before=await review(id);
    const result=await api.request(path+id+'/investigate',{},session);
    assert.equal(result.data.enhanced.hold,true);
    assert.equal((await act(id,'approve')).status,409);
    assert.deepEqual(await review(id),before);
    blocked(before);
  }
});
test('malformed, missing, oversized and invalid requests fail without changes',async()=>{
  const path=endpoint('INV-1125');
  const initial=await review('INV-1125');
  for (const body of ['', '{', null, [],{}, {action:'pay',version:initial.version},{action:'approve',version:0}])
    assert.equal((await api.request(path,body,session)).status,400);
  assert.equal((await api.request(path,'a'.repeat(8500),session)).status,413);
  assert.equal((await api.request(path,{},session,{'content-type':'text/plain'})).status,415);
  assert.deepEqual(await review('INV-1125'),initial);
});
test('same-origin and session-specific CSRF checks apply to writes and login',async()=>{
  const path=endpoint('INV-1125');
  const other=await api.login();
  for (const headers of [{origin:'https://example.invalid'},{'x-csrf-token':''},{'x-csrf-token':other['x-csrf-token']},{'sec-fetch-site':'cross-site'}])
    assert.equal((await api.request(path,{},session,headers)).status,403);
  assert.equal((await api.request('/api/login',{id:reviewer,password},{},{origin:'null'})).status,403);
  assert.equal((await api.request('/api/logout',{},other)).status,200);
  assert.equal((await api.request(path,{},other)).status,401);
});
test('bad credentials and throttling fail closed',async t=>{
  const c=await start();t.after(c.stop);
  for (let i=0;i<6;i++) assert.equal((await c.request('/api/login',{id:reviewer,password:'incorrect'})).status,401);
  assert.equal((await c.request('/api/login',{id:reviewer,password})).status,429);
});
test('sessions expire server-side after 30 minutes even with a valid cookie and CSRF token',async t=>{
  const old=[process.env.LEDGER_REVIEWER_ID,process.env.LEDGER_REVIEWER_HASH];
  process.env.LEDGER_REVIEWER_ID=reviewer;
  process.env.LEDGER_REVIEWER_HASH=hash;
  const auth=reviewers();
  ['LEDGER_REVIEWER_ID','LEDGER_REVIEWER_HASH'].forEach((key,i)=>{
    if (old[i]===undefined) delete process.env[key]; else process.env[key]=old[i];
  });
  const req={headers:{origin:'http://127.0.0.1:3002',host:'127.0.0.1:3002','content-type':'application/json'}};
  const result=await auth.login(req,{setHeader:(key,value)=>{req.headers.cookie=value.split(';')[0];}},{id:reviewer,password});
  req.headers['x-csrf-token']=result.csrf;
  assert.equal(auth.authorize(req),reviewer);
  const later=Date.now()+31*60*1000;
  t.mock.method(Date,'now',()=>later);
  assert.throws(()=>auth.authorize(req),e=>e.status===401);
  assert.equal(auth.info(req).reviewer,null);
});

test('unsafe binding, malformed reviewer setup and production refuse startup',async()=>{
  for (const bad of [{HOST:'0.0.0.0'},{LEDGER_REVIEWER_HASH:''},{NODE_ENV:'production'}]) {
    const child=spawn(process.execPath,['server.mjs'],{env:{...options,...bad}});
    const [status]=await once(child,'exit');
    assert.notEqual(status,0);
  }
});

test('repeatable migration, restart, stale data, rollback and append-only decision history',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-review-'));
  const LEDGER_DB=join(dir,'review.sqlite');
  let a,b,db;
  try {
    db=new DatabaseSync(LEDGER_DB);
    db.exec('CREATE TABLE imported_invoices(id TEXT PRIMARY KEY,data TEXT NOT NULL)');
    const save=db.prepare('INSERT INTO imported_invoices VALUES (?,?)');
    for (const n of [8000,8001]) save.run('INV-'+n,JSON.stringify(exact(n)));
    a=await start({LEDGER_DB});
    const who=await a.login();
    const initial=await review('INV-8000',a,who);
    const body={action:'approve',version:initial.version};
    db.exec("CREATE TRIGGER break_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'fault'); END;");
    assert.equal((await a.request(endpoint('INV-8000'),body,who)).status,500);
    assert.equal(db.prepare('SELECT count(*) n FROM review_decisions').get().n,0);
    db.exec('DROP TRIGGER break_audit');
    assert.equal((await a.request(endpoint('INV-8000'),body,who)).status,200);
    assert.throws(()=>db.exec("UPDATE review_decisions SET reviewer='changed'"),/append-only/);
    assert.throws(()=>db.exec('DELETE FROM audit'),/append-only/);
    const stale=await review('INV-8001',a,who);
    db.prepare('UPDATE imported_invoices SET data=? WHERE id=?').run(JSON.stringify(exact(8001,{received:20})),'INV-8001');
    assert.equal((await a.request(endpoint('INV-8001'),{action:'approve',version:stale.version},who)).status,409);
    await a.stop();
    b=await start({LEDGER_DB});
    assert.equal((await b.request(endpoint('INV-8000'),body,who)).status,401);
    const newer=await b.login();
    const persisted=await review('INV-8000',b,newer);
    assert.equal(persisted.state,'APPROVED');
    assert.equal(persisted.history.length,1);
    assert.equal(persisted.execution,'NOT_EXECUTED');
    blocked(await review('INV-8001',b,newer));
    assert.equal(db.prepare('SELECT count(*) n FROM imported_invoices').get().n,2);
  } finally {
    await a?.stop();await b?.stop();db?.close();
    await rm(dir,{recursive:true,force:true});
  }
});
test('independent server processes serialize decisions against the same database',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-race-'));
  const LEDGER_DB=join(dir,'review.sqlite');
  let a,b;
  try {
    a=await start({LEDGER_DB});
    b=await start({LEDGER_DB});
    const who=await a.login(), other=await b.login();
    const id='INV-1125',path=endpoint(id);
    const {version}=await review(id,a,who);
    const results=await Promise.all([
      a.request(path,{action:'approve',version},who),
      b.request(path,{action:'reject',reason:'Disputed',version},other)
    ]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const winner=await review(id,a,who);
    assert.equal(winner.history.length,1);
    assert.deepEqual(await review(id,b,other),winner);
    assert.equal(winner.execution,'NOT_EXECUTED');
  } finally {
    await a?.stop();await b?.stop();
    await rm(dir,{recursive:true,force:true});
  }
});

test('new verification evidence invalidates outstanding decision forms',async()=>{
  const id='INV-7040';
  const initial=await add(exact(7040,{received:15,shipment:'confirmed'}));
  const verification=await api.request('/api/invoices/'+id+'/verify',{outcome:'partial_delivery',reference:'GRN-7040'},session);
  assert.equal(verification.status,201);
  const response=await act(id,'reject','Based on older evidence',initial.version);
  assert.equal(response.status,409);
  const current=await review(id);
  assert.notEqual(current.version,initial.version);
  assert.equal(current.revision,0);
  blocked(current);
});

const evidencePath=id=>'/api/invoices/'+id+'/evidence';
const receipt=(reference='GRN-NEW8900',quantity=15,lineId='LAP-14')=>({action:'submit',description:'Receiving log checked',reference,quantity,lineId});
const verifyReceipt=id=>({action:'verify',id,confirm:true,reason:'Compared receiving log to PO'});
async function receive(id,body,client=api,identity=session){
  const {version}=await review(id,client,identity);
  return client.request(evidencePath(id),{version,...body},identity);
}
const shortage=n=>({...fixtures[1],id:'INV-'+n,po:'PO-'+n});
test('receipt permissions, CSRF, unknown invoice, forged fields and invalid input',async()=>{
  const id='INV-8900';
  await add(shortage(8900));
  assert.equal((await api.request(evidencePath(id),receipt())).status,401);
  assert.equal((await api.request(evidencePath(id),receipt(),{cookie:session.cookie})).status,403);
  assert.equal((await api.request(evidencePath('INV-999999'),receipt(),session)).status,404);
  for(const change of [{quantity:-1},{quantity:0},{quantity:1.5},{lineId:'wrong'},{submittedBy:'fake'},{status:'VERIFIED'},{reference:'../x'}])
    assert.equal((await receive(id,{...receipt(),...change})).status,400);
  assert.equal((await receive(id,receipt('SHIP-X',16))).status,409);
});
test('receipt submission and rejection preserve quantities, invalidate forms and prevent duplicates',async()=>{
  const id='INV-8901',original=await add(shortage(8901));
  const r=(await receive(id,receipt())).data.review;
  blocked(r);
  assert.equal(r.resolution.balances[0].effective,45);
  assert.equal((await act(id,'reject','old',original.version)).status,409);
  assert.equal((await receive(id,receipt())).status,409);
  const evidence=r.resolution.items[0];
  assert.equal(evidence.submittedBy,reviewer);
  assert.equal((await receive(id,{...verifyReceipt(evidence.id),confirm:false})).status,400);
  const rejected=(await receive(id,{...verifyReceipt(evidence.id),action:'reject'})).data.review;
  assert.equal(rejected.resolution.items[0].status,'REJECTED');
  assert.equal(rejected.resolution.balances[0].effective,45);
  blocked(rejected);
  await act(id,'reject','invalid');
  assert.equal((await receive(id,receipt('SHIP-R'))).status,409);
});
test('receipt aggregation, race, reconciliation, approval, terminal lock and memory provenance',async()=>{
  const id='INV-8902';
  await add(shortage(8902));
  await act(id,'request_evidence','Outstanding delivery');
  for(const n of [5,10]){
    const r=(await receive(id,receipt('GRN-R'+n,n))).data.review;
    const body={...verifyReceipt(r.resolution.items.at(-1).id),version:r.version};
    const results=await Promise.all([1,2].map(()=>api.request(evidencePath(id),body,session)));
    assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
    const current=await review(id);
    blocked(current);
    assert.equal(current.state,n===5?'NEEDS_EVIDENCE':'PENDING_REVIEW');
    assert.equal(current.resolution.memory,undefined);
  }
  const result=(await api.request('/api/invoices/'+id+'/investigate',{},session)).data;
  assert.equal(result.enhanced.hold,false);
  assert.equal(result.review.paymentHold,true);
  const approved=(await act(id,'approve')).data.review;
  assert.equal(approved.execution,'NOT_EXECUTED');
  assert.equal(approved.resolution.memory.sync,'local');
  assert.equal((await receive(id,receipt('SHIP-A'))).status,409);
  const recalled=(await api.request('/api/invoices/INV-1082/investigate',{},session)).data;
  assert.ok(recalled.enhanced.used.includes(approved.resolution.memory.document));
  assert.equal(recalled.review.resolution.balances[0].effective,45);
  blocked(recalled.review);
});
test('receipt on repeated SKU stays on its PO line, original GRN and residual price conflict protected',async()=>{
  const id='INV-8903',input={...shortage(8903),poLines:[],lines:[],receipts:[]};
  for(const lineId of ['10','20']){
    const key={lineId,sku:'same'};
    input.poLines.push({...key,ordered:10,agreedPaise:55});
    input.lines.push({...key,billed:10,billedPaise:lineId==='10'?56:55});
    input.receipts.push({...key,receiptId:'GRN-OLD',received:6});
  }
  await add(input);
  assert.equal((await receive(id,receipt('GRN-OLD',4,'10'))).status,409);
  const r=(await receive(id,receipt('GRN-NEW',4,'10'))).data.review;
  const current=(await receive(id,verifyReceipt(r.resolution.items[0].id))).data.review;
  assert.deepEqual(current.resolution.balances.map(l=>l.effective),[10,6]);
  const data=(await api.request('/api/invoices/'+id+'/investigate',{},session)).data;
  assert.ok(data.lineResults[0].codes.includes('PRICE_MISMATCH'));
  blocked(current);
  assert.equal((await act(id,'approve')).status,409);
});
test('receipt restart, immutable audit and failed sync with idempotent retry',async()=>{
  const {createServer}=await import('node:http');
  const calls=[];
  const server=createServer(async(req,res)=>{
    let data='';for await(const chunk of req)data+=chunk;
    calls.push(JSON.parse(data).items[0]);
    res.writeHead(calls.length===1?503:200);res.end('{}');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const dir=await mkdtemp(join(tmpdir(),'receipt-'));
  const env={LEDGER_DB:join(dir,'test.sqlite'),HINDSIGHT_API_KEY:randomBytes(12).toString('hex'),HINDSIGHT_BANK_ID:'test',HINDSIGHT_BASE_URL:'http://127.0.0.1:'+server.address().port};
  let client=await start(env);
  try{
    const id='INV-1082',s=await client.login();
    const r=(await receive(id,receipt('SHIP-TEST'),client,s)).data.review;
    const current=(await receive(id,verifyReceipt(r.resolution.items[0].id),client,s)).data.review;
    assert.equal(calls.length,0);
    await client.stop();
    client=await start(env);
    const auth=await client.login();
    assert.deepEqual(await review(id,client,auth),current);
    const approved=(await client.request(endpoint(id),{action:'approve',version:current.version},auth)).data.review;
    assert.equal(approved.resolution.memory.sync,'pending');
    assert.equal(approved.state,'APPROVED');
    for(let i=0;i<2;i++)await client.request('/api/invoices/'+id+'/sync-resolution',{},auth);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[0],calls[1]);
    assert.match(calls[0].content,/SHIP-TEST/);
    assert.equal((await review(id,client,auth)).resolution.memory.sync,'synced');
    const db=new DatabaseSync(env.LEDGER_DB);
    assert.throws(()=>db.exec("DELETE FROM receipt_events"),/Immutable/);
    assert.throws(()=>db.exec("UPDATE audit SET detail='' WHERE event LIKE 'receipt.%'"),/Immutable/);
    db.close();
  }finally{await client.stop();server.close();await rm(dir,{recursive:true,force:true});}
});
test('receipt verification cannot satisfy a later evidence request',async()=>{
  const id='INV-8904';
  await add(shortage(8904));
  const r=(await receive(id,receipt('SHIP-LATE'))).data.review;
  await receive(id,verifyReceipt(r.resolution.items[0].id));
  const next=(await act(id,'request_evidence','Need independent proof')).data.review;
  assert.equal(next.state,'NEEDS_EVIDENCE');
  assert.equal((await act(id,'approve')).status,409);
});
test('receipt verification authorization, immutable intake and separate approval',async()=>{
  const id='INV-8905', input=shortage(8905);
  await add(input);
  const pending=(await receive(id,receipt('GRN-EXTRA'))).data.review;
  const body={...verifyReceipt(pending.resolution.items[0].id),version:pending.version};
  assert.equal((await api.request(evidencePath(id),body)).status,401);
  assert.equal((await review(id)).resolution.balances[0].effective,45);
  const checked=(await receive(id,body)).data.review;
  assert.equal(checked.state,'PENDING_REVIEW');
  blocked(checked);
  assert.equal(checked.resolution.balances[0].effective,60);
  const original=(await api.request('/api/invoices',undefined,session)).data.invoices.find(i=>i.id===id);
  assert.equal(original.received,input.received);
  assert.equal(original.review.resolution.balances[0].original,45);
  assert.equal((await act(id,'approve',undefined,pending.version)).status,409);
  const approved=(await act(id,'approve')).data.review;
  assert.equal(approved.simulatedEligible,true);
  assert.equal(approved.execution,'NOT_EXECUTED');
});
test('memory provenance survives restart, approved receipt supersedes observation, legacy rows fail closed',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'trust-'));
  const env={LEDGER_DB:join(dir,'isolated.sqlite')};
  let c=await start(env);
  try{
    let s=await c.login();
    const call=async(path,body)=>(await c.request('/api/invoices/'+path,body,s)).data;
    const id='INV-1041';
    await call(id+'/verify',{outcome:'partial_delivery',reference:'SHIP-2180'});
    const inspect=()=>call('INV-1082/investigate',{});
    const initial=(await inspect()).observations[0];
    assert.equal(initial.trust,'VERIFIED');
    assert.equal(initial.influenced,true);
    await c.stop();c=await start(env);s=await c.login();
    assert.deepEqual((await inspect()).observations[0],initial);
    const r=(await receive(id,receipt('GRN-TRUST',20),c,s)).data.review;
    const ready=(await receive(id,verifyReceipt(r.resolution.items[0].id),c,s)).data.review;
    const approved=await call(id+'/review',{action:'approve',version:ready.version});
    const next=await inspect();
    assert.equal(next.observations[0].trust,'SUPERSEDED');
    assert.deepEqual(next.enhanced.used,[approved.review.resolution.memory.document]);
    assert.equal(next.observations[1].reference,'GRN-TRUST');
    blocked(next.review);
    const db=new DatabaseSync(env.LEDGER_DB);
    db.prepare('INSERT INTO cases VALUES(?,?,?,?,?,?,?,?)').run('CASE-1120','INV-1120','orion','billing_error','LEGACY',new Date().toISOString(),'2099-01-01','local');
    db.close();
    const legacy=(await inspect()).observations.find(o=>o.caseId==='CASE-1120');
    assert.equal(legacy.trust,'UNVERIFIED');
    assert.equal(legacy.influenced,false);
  }finally{await c.stop();await rm(dir,{recursive:true,force:true});}
});
test('anonymous demo observations remain local context only',async()=>{
  const c=await start({LEDGER_REVIEWER_ID:'',LEDGER_REVIEWER_HASH:''});
  try{
    const record=await c.request('/api/invoices/INV-1041/verify',{outcome:'partial_delivery',reference:'SHIP-DEMO'});
    assert.equal(record.status,201);
    const data=(await c.request('/api/invoices/INV-1082/investigate',{})).data;
    assert.equal(data.observations[0].trust,'UNVERIFIED');
    assert.deepEqual(data.enhanced,data.baseline);
    blocked(data.review);
  }finally{await c.stop();}
});
test('AI route checks identity, CSRF, origin, version and provider without writes',async()=>{
  const id='INV-1082', path='/api/invoices/'+id+'/ai';
  const before=await review(id), body={version:before.version};
  assert.equal((await api.request(path,body)).status,401);
  assert.equal((await api.request(path,body,{cookie:session.cookie})).status,403);
  assert.equal((await api.request(path,body,session,{origin:'https://invalid.example'})).status,403);
  assert.equal((await api.request(path,{...body,action:'approve'},session)).status,400);
  assert.equal((await api.request(path,{version:'stale'},session)).status,409);
  assert.equal((await api.request(path,body,session)).status,503);
  assert.deepEqual(await review(id),before);
});
test('insights API enforces reviewer, origin, CSRF, version, scope and immutable state',async()=>{
  const id='INV-1082',path='/api/invoices/'+id+'/insights',before=await review(id);
  const body={version:before.version};
  assert.equal((await api.request(path,body)).status,401);
  assert.equal((await api.request(path,body,{cookie:session.cookie})).status,403);
  assert.equal((await api.request(path,body,session,{origin:'https://other.invalid'})).status,403);
  assert.equal((await api.request(path,{...body,vendorId:'other'},session)).status,400);
  assert.equal((await api.request(path,{version:'stale'},session)).status,409);
  assert.equal((await api.request(path,body,session)).status,200);
  assert.deepEqual(await review(id),before);
  blocked(before);
});
test('insights persist through SQLite restart and do not change records or decision audit',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'insights-'));
  const env={LEDGER_DB:join(dir,'test.sqlite')};
  let c=await start(env);
  try{
    let user=await c.login();
    const post=async(path,body)=>c.request('/api/invoices'+path,body,user);
    const source={...fixtures[0],id:'INV-7101',po:'PO-7101'};
    assert.equal((await post('',source)).status,201);
    for(const i of [fixtures[0],source]){
      assert.equal((await post('/'+i.id+'/verify',{outcome:'partial_delivery',reference:'SHIP-'+i.id.slice(4)})).status,201);
    }
    const before=await review('INV-1082',c,user);
    const inspect=async()=> (await post('/INV-1082/insights',{version:before.version})).data;
    const first=await inspect();
    assert.equal(first.status,'unavailable');
    assert.equal(first.patterns[0].count,2);
    await c.stop();c=await start(env);user=await c.login();
    const next=await inspect();
    assert.equal(first.patterns[0].id,next.patterns[0].id);
    assert.deepEqual(first.patterns[0].sources,next.patterns[0].sources);
    assert.deepEqual(await review('INV-1082',c,user),before);
    assert.equal((await c.request('/api/invoices/INV-1082/audit',undefined,user)).data.events.length,0);
  }finally{await c.stop();await rm(dir,{recursive:true,force:true});}
});

test('PDF upload and confirmation enforce auth, CSRF, origin, MIME and size',async()=>{
  const {samplePdf}=await import('../sample-pdf.mjs');
  const path='/api/pdf/preview',bytes=samplePdf(),mime={'content-type':'application/pdf'};
  assert.equal((await api.request(path,bytes,{},mime)).status,401);
  assert.equal((await api.request(path,bytes,{cookie:session.cookie},mime)).status,403);
  assert.equal((await api.request(path,bytes,session,{...mime,origin:'https://other.invalid'})).status,403);
  assert.equal((await api.request(path,bytes,session)).status,415);
  assert.equal((await api.request(path,Buffer.from('not a PDF'),session,mime)).status,400);
  assert.equal((await api.request(path,Buffer.alloc(2097153),session,mime)).status,413);
  assert.equal((await api.request('/api/pdf/confirm',{})).status,401);
});

test('PDF correction, explicit confirmation, matching, duplicates and SQLite restart',async()=>{
  const {example,samplePdf}=await import('../sample-pdf.mjs');
  const dir=await mkdtemp(join(tmpdir(),'pdf-'));
  const env={LEDGER_DB:join(dir,'test.sqlite')};
  let c=await start(env);
  try{
    const user=await c.login();
    const preview=()=>c.request('/api/pdf/preview',samplePdf(example.slice(1)),user,{'content-type':'application/pdf'});
    const first=await preview();
    assert.equal(first.status,200);
    const body=first.data;
    const confirm=()=>c.request('/api/pdf/confirm',body,user);
    assert.equal((await confirm()).status,400);
    body.confirmed=true;
    assert.equal((await confirm()).status,400);
    body.data.id='INV-8201';
    body.data.total='1';
    assert.equal((await confirm()).status,400);
    assert.equal((await c.request(endpoint('INV-8201'))).status,404);
    body.data.total='537500.00';
    const result=await confirm();
    assert.equal(result.status,201);
    const i=result.data.invoice;
    assert.equal(i.lineResults[1].received,15);
    assert.equal(i.lineResults[1].classification,'QUANTITY_MISMATCH');
    assert.equal(i.review.state,'ON_HOLD');blocked(i.review);
    assert.equal((await confirm()).status,409);
    body.draft=(await preview()).data.draft;
    assert.equal((await confirm()).status,409);
    await c.stop();c=await start(env);
    const auth=await c.login();
    const loaded=(await c.request('/api/invoices',undefined,auth)).data.invoices.find(x=>x.id===i.id);
    assert.equal((await c.request('/api/invoices')).data.invoices.some(x=>x.id===i.id),false);
    assert.equal((await c.request(endpoint(i.id))).status,404);
    assert.deepEqual(loaded.pdf,i.pdf);assert.deepEqual(loaded.lineResults,i.lineResults);
    blocked(loaded.review);
    const trace=(await c.request('/api/invoices/'+i.id+'/audit',undefined,auth)).data.events;
    for(const event of ['pdf.confirmed','intake.duplicate','intake.imported'])assert.ok(trace.some(e=>e.event===event));
  }finally{await c.stop();await rm(dir,{recursive:true,force:true});}
});
