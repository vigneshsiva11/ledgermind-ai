import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {fixtures, validate, investigate, validateOutcome, outcomes, quantityChecks, assessMemory} from './ledger.mjs';
import * as hindsight from './hindsight.mjs';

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
const cases = vendorId => db.prepare('SELECT * FROM cases WHERE vendorId=? ORDER BY verifiedAt DESC').all(vendorId);
const invoices = new Map(fixtures.map(invoice => [invoice.id, invoice]));
for (const row of db.prepare('SELECT * FROM imported_invoices').all()) invoices.set(row.id, JSON.parse(row.data));
const synchronizing = new Set();
function send(res, status, payload) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(payload));
}
async function bodyOf(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) throw new Error('Request is too large.');
  }
  return JSON.parse(body);
}
async function syncCase(record) {
  if (!hindsight.configured || record.sync === 'synced' || synchronizing.has(record.caseId)) return;
  synchronizing.add(record.caseId);
  let status = 'synced';
  try { await hindsight.retain(record); }
  catch { status = 'pending'; }
  finally { synchronizing.delete(record.caseId); }
  db.prepare('UPDATE cases SET sync=? WHERE caseId=?').run(status, record.caseId);
  audit(record.invoiceId, 'memory.sync', {caseId:record.caseId,status});
}
async function readMemory(invoice) {
  const candidates = cases(invoice.vendorId).filter(c => c.invoiceId !== invoice.id);
  if (!hindsight.configured) return {mode:'local', records:candidates};
  try {
    const matches = await hindsight.recall(invoice);
    const references = new Set(matches.flatMap(m => [m.document_id, ...((m.tags || []).filter(t => t.startsWith('case:')).map(t => t.slice(5)))]));
    return {mode:'hindsight', records:candidates.filter(c => c.sync === 'synced' && references.has(c.caseId))};
  } catch { return {mode:'unavailable',records:[]}; }
}
const assets = new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/style.css',['style.css','text/css']],['/sample-invoice.json',['sample-invoice.json','application/json']]]);
const server = createServer(async (req,res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  try {
    if (req.method === 'GET' && assets.has(path)) {
      const [file,type] = assets.get(path);
      const data = await readFile(new URL('./public/'+file,import.meta.url));
      res.writeHead(200,{'content-type':type+'; charset=utf-8','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
      return res.end(data);
    }
    if (req.method === 'POST' && path === '/api/invoices') {
      const input = await bodyOf(req);
      const strings = ['id','vendor','vendorId','po','sku','due','shipment'];
      const amounts = ['ordered','received','billed','agreedPaise','billedPaise'];
      if (!input || strings.some(key => typeof input[key] !== 'string' || !input[key].trim() || input[key].length > 80)
        || amounts.some(key => !Number.isSafeInteger(input[key]) || input[key] < 0)
        || !/^INV-[0-9]{1,12}$/.test(input.id) || !/^PO-[0-9]{1,12}$/.test(input.po)
        || !/^[a-z0-9-]{1,24}$/.test(input.vendorId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.due)
        || !['confirmed','pending_confirmation','closed'].includes(input.shipment)) {
        return send(res,400,{error:'Invoice data does not match the sample format.'});
      }
      if (invoices.has(input.id)) {
        audit(input.id,'intake.duplicate',{suppliedVendorId:input.vendorId,suppliedPo:input.po});
        return send(res,409,{error:'This invoice ID already exists. The duplicate submission was recorded in its decision trace.'});
      }
      const invoice = Object.fromEntries([...strings,...amounts].map(key => [key,input[key]]));
      db.prepare('INSERT INTO imported_invoices VALUES (?,?)').run(invoice.id,JSON.stringify(invoice));
      invoices.set(invoice.id,invoice);
      audit(invoice.id,'intake.imported',{flags:validate(invoice).map(f=>f.code)});
      return send(res,201,{invoice:{...invoice,flags:validate(invoice),verified:false}});
    }
    if (req.method === 'GET' && path === '/api/invoices') {
      const lookup = db.prepare('SELECT caseId, sync, reference FROM cases WHERE invoiceId=?');
      const rows = [...invoices.values()].map(invoice => {
        const verification = lookup.get(invoice.id);
        return {...invoice, flags:validate(invoice), verified:Boolean(verification), verification};
      });
      return send(res,200,{invoices:rows,mode:hindsight.configured?'hindsight':'local'});
    }
    const route = path.match(/^\/api\/invoices\/(INV-\d+)\/(investigate|verify|audit|retry)$/);
    const invoice = route && invoices.get(route[1]);
    if (!invoice) return send(res,404,{error:'Route not found.'});
    if (req.method === 'GET' && route[2] === 'audit') {
      return send(res,200,{events:db.prepare('SELECT event,detail,happenedAt FROM audit WHERE invoiceId=? ORDER BY id DESC LIMIT 20').all(invoice.id)});
    }
    if (req.method !== 'POST') return send(res,405,{error:'Method not allowed.'});
    if (route[2] === 'investigate') {
      const baseline = investigate(invoice);
      const memory = await readMemory(invoice);
      const {observations,eligible,override} = assessMemory(invoice,memory.records);
      const enhanced = investigate(invoice,eligible);
      const checks = quantityChecks(invoice,enhanced.used);
      audit(invoice.id,'investigation.complete',{mode:memory.mode, baseline:baseline.cause, enhanced:enhanced.cause, baselineAction:baseline.action, action:enhanced.action, hold:enhanced.hold, override, used:enhanced.used, firstCheck:checks[0]?.check});
      return send(res,200,{baseline,enhanced,mode:memory.mode,records:eligible.filter(c=>enhanced.used.includes(c.caseId)),override,observations,checks});
    }
    if (route[2] === 'retry') {
      const record = db.prepare('SELECT * FROM cases WHERE invoiceId=?').get(invoice.id);
      if (!record) return send(res,404,{error:'Verify an outcome first.'});
      await syncCase(record);
      return send(res,200,{record:db.prepare('SELECT * FROM cases WHERE invoiceId=?').get(invoice.id)});
    }
    if (route[2] !== 'verify') return send(res,405,{error:'Method not allowed.'});
    const body = await bodyOf(req);
    if (!body || typeof body !== 'object') return send(res,400,{error:'Expected an outcome and evidence reference.'});
    validateOutcome(invoice, body.outcome, body.reference);
    if (db.prepare('SELECT 1 FROM cases WHERE invoiceId=?').get(invoice.id)) return send(res,409,{error:'An outcome has already been verified for this case.'});
    const caseId = 'CASE-' + invoice.id.slice(4);
    const now = new Date();
    const expiresAt = new Date(now.getTime()+90*86400000).toISOString();
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO cases VALUES (?,?,?,?,?,?,?,?)').run(caseId,invoice.id,invoice.vendorId,body.outcome,body.reference.trim(),now.toISOString(),expiresAt,hindsight.configured?'pending':'local');
      audit(invoice.id,'outcome.verified',{caseId,outcome:outcomes[body.outcome].label,reference:body.reference.trim()});
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    await syncCase(db.prepare('SELECT * FROM cases WHERE caseId=?').get(caseId));
    return send(res,201,{record:db.prepare('SELECT * FROM cases WHERE caseId=?').get(caseId)});
  } catch(error) {
    const message = error instanceof Error ? error.message : '';
    const publicError = /^(Enter a supporting|The outcome|This invoice|Request is too large)/.test(message) ? message : null;
    if (!publicError && !(error instanceof SyntaxError)) console.error(error);
    return send(res,publicError || error instanceof SyntaxError ? 400 : 500,{error:publicError || (error instanceof SyntaxError?'Invalid JSON.':'The request could not be completed.')});
  }
});
server.listen(Number(process.env.PORT || 3000),process.env.HOST || '127.0.0.1',()=>console.log('LedgerMind listening on port '+server.address().port));
