import {samplePdf} from './sample-pdf.mjs';
import {limit,extract,issueDraft,confirmDraft} from './pdf.mjs';
import {classify,provenanceStore,recalledIds} from './trust.mjs';
import {insightService} from './insights.mjs';
import {createAgent,providerConfig,available} from './agent.mjs';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {reviewers,RequestError} from './reviewer.mjs';
import {receipts} from './evidence.mjs';
import {reviewStore} from './reviews.mjs';
import {fixtures, matchAmounts, invalidMatchFields, validate, investigate, validateOutcome, outcomes, quantityChecks} from './ledger.mjs';
import {lineInput, matchLines, LineError} from './lines.mjs';
import * as hindsight from './hindsight.mjs';

const host=process.env.HOST || '127.0.0.1';
const port=Number(process.env.PORT || 3000);
if (process.env.NODE_ENV==='production' || !['localhost','127.0.0.1'].includes(host) ||
    !Number.isInteger(port) || port<0 || port>65535)
  throw Error('This judging server requires a local loopback host, valid port and non-production mode.');
const auth=reviewers();
const llm=providerConfig();
const agent=createAgent(llm);
const db = new DatabaseSync(process.env.LEDGER_DB || 'ledger.sqlite');
db.exec(`
  CREATE TABLE IF NOT EXISTS imported_invoices (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS cases (
    caseId TEXT PRIMARY KEY, invoiceId TEXT NOT NULL UNIQUE, vendorId TEXT NOT NULL,
    outcome TEXT NOT NULL, reference TEXT NOT NULL, verifiedAt TEXT NOT NULL,
    expiresAt TEXT NOT NULL, sync TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, invoiceId TEXT NOT NULL, event TEXT NOT NULL,
    detail TEXT NOT NULL, happenedAt TEXT NOT NULL
  );
`);
const audit = (id, event, detail) => db.prepare('INSERT INTO audit(invoiceId,event,detail,happenedAt) VALUES (?,?,?,?)').run(id,event,JSON.stringify(detail),new Date().toISOString());
const evidence=receipts(db,audit);
const cases = vendorId => db.prepare('SELECT * FROM cases WHERE vendorId=? ORDER BY verifiedAt DESC').all(vendorId).concat(evidence.candidates(vendorId));
const invoices = new Map(fixtures.map(invoice => [invoice.id, invoice]));
// Reconstruct each import as of its original intake, including after a restart.
const byOrder = new Map();
const orderKey = i => i.vendorId+':'+i.po;
function prepare(input, earlier=byOrder.get(orderKey(input)) || []) {
  if (!input.lines && !earlier.length) return input;
  if (earlier.some(i=>Boolean(i.lines)!==Boolean(input.lines)))
    throw new LineError('INVALID_LINE: Do not mix single-SKU and line-based imports on one PO.');
  if (input.lines) return {...input,...matchLines(input,earlier)};
  // Legacy receipts are cumulative snapshots, not additional deliveries.
  const single = i => ({...i,poLines:[{lineId:i.sku,sku:i.sku,ordered:i.ordered,agreedPaise:i.agreedPaise}],
    lines:[{lineId:i.sku,sku:i.sku,billed:i.billed,billedPaise:i.billedPaise}],
    receipts:i===input ? [{lineId:i.sku,sku:i.sku,received:i.received,receiptId:'GRN-'+i.po.slice(3)}] : []});
  const sameSku = earlier.filter(i=>i.sku===input.sku);
  return sameSku.length ? {...input,...matchLines(single(input),sameSku.map(single))} : input;
}
function register(input,invoice) {
  const key = orderKey(input);
  if (!byOrder.has(key)) byOrder.set(key,[]);
  byOrder.get(key).push(input);
  invoices.set(input.id,invoice);
}
for (const row of db.prepare('SELECT data FROM imported_invoices ORDER BY rowid').all()) {
  const input = JSON.parse(row.data);
  register(input,prepare(input));
}
const reviews=reviewStore(db,id=>{
  // Rebuild the original matching snapshot under the decision write lock.
  const stored=db.prepare('SELECT rowid,data FROM imported_invoices WHERE id=?').get(id);
  let invoice=fixtures.find(i=>i.id===id);
  if (stored) {
    const data=JSON.parse(stored.data);
    const previous=db.prepare('SELECT data FROM imported_invoices WHERE rowid<? ORDER BY rowid')
      .all(stored.rowid).map(row=>JSON.parse(row.data)).filter(i=>orderKey(i)===orderKey(data));
    invoice=prepare(data,previous);
  }
  if (!invoice || invoice.id!==id || JSON.stringify(invoice)!==JSON.stringify(invoices.get(id)))
    throw new RequestError(409,'Invoice data changed. Refresh the server and recheck the records.');
  return invoice;
},evidence);
const insights=insightService(hindsight);
const trust=provenanceStore(db,invoices,reviews);
function send(res, status, payload) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(payload));
}
async function bytesOf(req,max) {
  let bytes=0;
  const chunks=[];
  for await (const chunk of req) {
    bytes+=chunk.length;
    if (bytes>max) throw new RequestError(413,'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function bodyOf(req) {
  const text=(await bytesOf(req,8192)).toString('utf8');
  if (text.includes('\uFFFD')) throw new RequestError(400,'Invalid text encoding.');
  return JSON.parse(text);
}
async function syncCase(record) {
  if (!hindsight.configured || record.sync === 'synced' || !trust.link(record).decision ||
      Date.parse(record.expiresAt)<=Date.now() || db.prepare('SELECT 1 FROM resolution_memory WHERE invoice=?').get(record.invoiceId)) return;
  const claimed=db.prepare(`INSERT INTO memory_leases SELECT caseId,unixepoch()+60 FROM cases WHERE caseId=? AND sync<>'synced'
    ON CONFLICT(document) DO UPDATE SET untilTime=unixepoch()+60 WHERE untilTime<unixepoch()`).run(record.caseId);
  if(!claimed.changes)return;
  let status = 'synced';
  try { await hindsight.retain(record); }
  catch { status = 'pending'; }
  db.prepare('UPDATE cases SET sync=? WHERE caseId=?').run(status, record.caseId);
  db.prepare('DELETE FROM memory_leases WHERE document=?').run(record.caseId);
  audit(record.invoiceId, 'memory.sync', {caseId:record.caseId,status});
}
async function readMemory(invoice) {
  const candidates = ()=>cases(invoice.vendorId).filter(c => c.invoiceId !== invoice.id).map(trust.link);
  if (!hindsight.configured) return {mode:'local', records:candidates()};
  try {
    const matches = await hindsight.recall(invoice);
    const references=recalledIds(matches);
    return {mode:'hindsight', records:candidates(),ids:references};
  } catch { return {mode:'unavailable',records:[]}; }
}
const assets = new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/style.css',['style.css','text/css']],['/sample-lines.json',['sample-lines.json','application/json']],['/sample-invoice.json',['sample-invoice.json','application/json']]]);
let uploads=0;
const server = createServer(async (req,res) => {
  try {
    const actualPort=server.address().port;
    if (!['127.0.0.1:'+actualPort,'localhost:'+actualPort].includes(req.headers.host))
      return send(res,403,{error:'Invalid local host.'});
    if (!req.url.startsWith('/') || req.url.startsWith('//')) return send(res,400,{error:'Invalid path.'});
    const path=req.url.split('?')[0];
    if (req.method==='POST' && req.headers.origin && req.headers.origin!=='http://'+req.headers.host)
      return send(res,403,{error:'Cross-origin request rejected.'});
    if (path==='/favicon.ico') { res.writeHead(204); return res.end(); }
    if (req.method==='GET' && path==='/api/session') return send(res,200,auth.info(req));
    if (req.method==='POST' && path==='/api/login') return send(res,200,await auth.login(req,res,await bodyOf(req)));
    if (req.method==='POST' && path==='/api/logout') return send(res,200,auth.logout(req,res));
    const signedIn=Boolean(auth.info(req).reviewer);
    if(req.method==='GET' && path==='/sample-invoice.pdf'){
      res.writeHead(200,{'content-type':'application/pdf','content-disposition':'attachment; filename="example.pdf"'});
      return res.end(samplePdf());
    }
    if(req.method==='POST' && path==='/api/pdf/preview'){
      const authorize=()=>auth.authorize(req,'application/pdf');
      authorize();
      if(uploads>=2)throw new RequestError(429,'PDF reader busy. Try again shortly.');
      if(Number(req.headers['content-length'])>limit)throw new RequestError(413,'PDF exceeds 2 MiB.');
      uploads++;
      try{
        req.setTimeout(15000,()=>req.destroy());
        const bytes=await bytesOf(req,limit);
        const data=await extract(bytes);
        authorize();
        return send(res,200,{data,draft:issueDraft(bytes,auth.info(req).csrf)});
      }finally{uploads--;}
    }
    if (auth.enabled && req.method==='POST') auth.authorize(req);
    if (req.method === 'GET' && assets.has(path)) {
      const [file,type] = assets.get(path);
      const data = await readFile(new URL('./public/'+file,import.meta.url));
      res.writeHead(200,{'content-type':type+'; charset=utf-8','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
      return res.end(data);
    }
    if (req.method === 'POST' && (path === '/api/invoices'||path==='/api/pdf/confirm')) {
      const fromPdf=path==='/api/pdf/confirm';
      if(fromPdf)auth.authorize(req);
      const body=await bodyOf(req);
      const reviewer=auth.enabled?auth.authorize(req):null;
      const preview=fromPdf?confirmDraft(body,auth.info(req).csrf):null;
      const input=preview?preview.input:body;
      const structured = input && ['lines','poLines','receipts'].some(key=>Object.hasOwn(input,key));
      const strings = ['id','vendor','vendorId','po','due','shipment'];
      if (!structured) strings.push('sku');
      const invalid = structured ? [] : invalidMatchFields(input);
      if (invalid.length) return send(res,400,{error:'Missing or invalid invoice fields: '+invalid.join(', ')+'. Quantities and prices in paise must be non-negative safe integers.'});
      if (strings.some(key => typeof input[key] !== 'string' || !input[key].trim() || input[key].length > 80)
        || !/^INV-[0-9]{1,12}$/.test(input.id) || !/^PO-[0-9]{1,12}$/.test(input.po)
        || !/^[a-z0-9-]{1,24}$/.test(input.vendorId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.due)
        || !['confirmed','pending_confirmation','closed'].includes(input.shipment)) {
        return send(res,400,{error:'Invoice data does not match the sample format.'});
      }
      if (invoices.has(input.id)) {
        audit(input.id,'intake.duplicate',{suppliedVendorId:input.vendorId,suppliedPo:input.po});
        return send(res,409,{error:'This invoice ID already exists. The duplicate submission was recorded in its decision trace.'});
      }
      const keys = structured ? strings : [...strings,...matchAmounts];
      const data = Object.fromEntries(keys.map(key=>[key,input[key]]));
      if (structured) Object.assign(data,lineInput(input));
      if(preview)data.pdf=preview.metadata;
      const invoice = prepare(data);
      db.exec('BEGIN IMMEDIATE');
      try {
        evidence.guardImport(data);
        db.prepare('INSERT INTO imported_invoices VALUES (?,?)').run(invoice.id,JSON.stringify(data));
        if(preview)audit(invoice.id,'pdf.confirmed',{reviewer,sha256:data.pdf.sha256,totalPaise:data.pdf.totalPaise});
        db.exec('COMMIT');
      } catch(error){db.exec('ROLLBACK');throw error;}
      preview?.consume();
      register(data,invoice);
      audit(invoice.id,'intake.imported',{flags:validate(invoice).map(f=>f.code)});
      return send(res,201,{invoice:{...invoice,flags:validate(invoice),verified:false,review:reviews.inspect(invoice,signedIn)}});
    }
    if (req.method === 'GET' && path === '/api/invoices') {
      const lookup = db.prepare('SELECT * FROM cases WHERE invoiceId=?');
      const rows = [...invoices.values()].filter(i=>signedIn || !i.pdf).map(invoice => {
        const record=lookup.get(invoice.id);
        const verification=record && {caseId:record.caseId,sync:record.sync,reference:record.reference};
        return {...invoice, flags:validate(invoice), verified:Boolean(record && trust.link(record).decision), verification,review:reviews.inspect(invoice,signedIn)};
      });
      return send(res,200,{invoices:rows,session:auth.info(req),aiProvider:llm.provider,aiAvailable:available(llm),mode:hindsight.configured?'hindsight':'local'});
    }
    const route = path.match(/^\/api\/invoices\/(INV-\d+)\/(investigate|verify|audit|retry|review|evidence|sync-resolution|ai|insights)$/);
    let invoice = route && invoices.get(route[1]);
    if (!invoice || (invoice.pdf && !signedIn)) return send(res,404,{error:'Route not found.'});
    if(req.method==='POST' && ['evidence','sync-resolution'].includes(route[2])){
      const body=await bodyOf(req);
      const user=auth.authorize(req);
      if(route[2]==='evidence') return send(res,200,{review:reviews.receive(invoice.id,user,body)});
      const resolution=evidence.candidates(invoice.vendorId).find(r=>r.invoiceId===invoice.id);
      if(!resolution || !trust.link(resolution).decision || Date.parse(resolution.expiresAt)<=Date.now())
        throw new RequestError(409,'No current approved resolution to synchronize.');
      await evidence.sync(invoice.id);
      return send(res,200,{review:reviews.inspect(invoice,true)});
    }
    if(req.method==='POST' && route[2]==='insights'){
      const body=await bodyOf(req);
      auth.authorize(req);
      if(!body || Object.keys(body).length!==1 || typeof body.version!=='string')
        throw new RequestError(400,'Only the selected invoice version is accepted.');
      const authorize=()=>{
        auth.authorize(req);
        if(reviews.inspect(invoice).version!==body.version)throw new RequestError(409,'Records changed. Reload before refreshing insights.');
      };
      const result=await insights(invoice,()=>({current:evidence.effective(invoice),
        records:cases(invoice.vendorId).map(trust.link)}),authorize);
      return send(res,200,result);
    }
    if(req.method==='POST' && route[2]==='ai'){
      const body=await bodyOf(req);
      auth.authorize(req);
      if(!body || Object.keys(body).length!==1 || typeof body.version!=='string')
        throw new RequestError(400,'Supply only the current review version.');
      const authorize=()=>{
        auth.authorize(req);
        if(reviews.inspect(invoice).version!==body.version)
          throw new RequestError(409,'Invoice changed. Refresh before investigating.');
      };
      const current=evidence.effective(invoice);
      const result=await agent({invoice:current,review:reviews.inspect(invoice),items:evidence.records(invoice.id),authorize,
        recall:async()=>{
          const memory=await readMemory(current);
          return {mode:memory.mode,eligible:classify(current,memory.records,memory.ids).eligible};
        }});
      return send(res,200,result);
    }
    if (route[2]==='review') {
      if (req.method==='GET') return send(res,200,{review:reviews.inspect(invoice,signedIn)});
      if (req.method!=='POST') return send(res,405,{error:'Method not allowed.'});
      const body=await bodyOf(req);
      const reviewer=auth.authorize(req);
      const review=reviews.decide(invoice.id,reviewer,body);
      if(review.resolution.memory){
        if(review.simulatedEligible && Date.parse(review.history.at(-1).happenedAt)+90*86400000>Date.now())
          await evidence.sync(invoice.id);
        return send(res,200,{review:reviews.inspect(invoice,true)});
      }
      return send(res,200,{review});
    }
    if (req.method === 'GET' && route[2] === 'audit') {
      return send(res,200,{events:db.prepare('SELECT event,detail,happenedAt FROM audit WHERE invoiceId=? AND (? OR (event<>\'review.decision\' AND event NOT LIKE \'receipt.%\')) ORDER BY id DESC LIMIT 20').all(invoice.id,Number(signedIn))});
    }
    if (req.method !== 'POST') return send(res,405,{error:'Method not allowed.'});
    if (route[2] === 'investigate') {
      const original=invoice;
      invoice=evidence.effective(original);
      const baseline = investigate(invoice);
      const memory = await readMemory(invoice);
      if(JSON.stringify(evidence.effective(original))!==JSON.stringify(invoice))throw new RequestError(409,'Evidence changed. Reinvestigate.');
      const {observations,eligible,override}=classify(invoice,memory.records,memory.ids);
      const enhanced = investigate(invoice,eligible);
      for(const o of observations)o.influenced=enhanced.used.includes(o.caseId);
      const checks = quantityChecks(invoice,enhanced.used);
      audit(invoice.id,'investigation.complete',{mode:memory.mode, baseline:baseline.cause, enhanced:enhanced.cause, baselineAction:baseline.action, action:enhanced.action, hold:enhanced.hold, override, used:enhanced.used, firstCheck:checks[0]?.check});
      return send(res,200,{review:reviews.inspect(original,Boolean(auth.info(req).reviewer)),lineResults:invoice.lineResults,matchStatus:invoice.matchStatus,baseline,enhanced,mode:memory.mode,records:eligible.filter(c=>enhanced.used.includes(c.caseId)),override,observations,checks});
    }
    if (route[2] === 'retry') {
      const record = db.prepare('SELECT * FROM cases WHERE invoiceId=?').get(invoice.id);
      if (!record) return send(res,404,{error:'Verify an outcome first.'});
      await syncCase(record);
      return send(res,200,{record:db.prepare('SELECT * FROM cases WHERE invoiceId=?').get(invoice.id)});
    }
    if (route[2] !== 'verify') return send(res,405,{error:'Method not allowed.'});
    const body = await bodyOf(req);
    const attestor=auth.enabled?auth.authorize(req):null;
    if (!body || typeof body !== 'object') return send(res,400,{error:'Expected an outcome and evidence reference.'});
    if(evidence.records(invoice.id).length) throw new RequestError(409,"Receipt investigations use approval-based memory.");
    validateOutcome(invoice, body.outcome, body.reference);
    if(evidence.reservedReference(body.reference)) throw new RequestError(409,'Reference reserved for receipt review.');
    if (db.prepare('SELECT 1 FROM cases WHERE invoiceId=?').get(invoice.id)) return send(res,409,{error:'An outcome has already been verified for this case.'});
    const caseId = 'CASE-' + invoice.id.slice(4);
    const now = new Date();
    const expiresAt = new Date(now.getTime()+90*86400000).toISOString();
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO cases VALUES (?,?,?,?,?,?,?,?)').run(caseId,invoice.id,invoice.vendorId,body.outcome,body.reference.trim(),now.toISOString(),expiresAt,hindsight.configured && attestor?'pending':'local');
      const event=audit(invoice.id,'outcome.verified',{caseId,outcome:outcomes[body.outcome].label,reference:body.reference.trim(),attested:Boolean(attestor)});
      if(attestor)trust.attest(db.prepare('SELECT * FROM cases WHERE caseId=?').get(caseId),event.lastInsertRowid,attestor);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    await syncCase(db.prepare('SELECT * FROM cases WHERE caseId=?').get(caseId));
    return send(res,201,{record:db.prepare('SELECT * FROM cases WHERE caseId=?').get(caseId)});
  } catch(error) {
    if (error?.code==='ERR_SQLITE_ERROR' && error.errcode===5) return send(res,503,{error:'Database busy. Reload and retry.'});
    if (error instanceof RequestError) return send(res,error.status,{error:error.message});
    if (error instanceof LineError) return send(res,400,{error:error.message});
    const message = error instanceof Error ? error.message : '';
    const publicError = /^(Enter a supporting|The outcome|This invoice|Request is too large)/.test(message) ? message : null;
    if (!publicError && !(error instanceof SyntaxError)) console.error('LedgerMind request failed.');
    return send(res,publicError || error instanceof SyntaxError ? 400 : 500,{error:publicError || (error instanceof SyntaxError?'Invalid JSON.':'The request could not be completed.')});
  }
});
server.listen(port,host,()=>console.log('LedgerMind listening on port '+server.address().port));
