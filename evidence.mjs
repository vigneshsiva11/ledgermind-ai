import {randomUUID,createHash} from 'node:crypto';
import {RequestError} from './reviewer.mjs';
import {matchLines} from './lines.mjs';
import {fixtures} from './ledger.mjs';
import * as memory from './hindsight.mjs';

function check(ok,message,status=409){if(!ok) throw new RequestError(status,message);}
const validText=s=>typeof s==='string' && s.trim() && s.length<=500 && !/[\x00-\x1f]/.test(s);
const lines=i=>i.lineResults || [{...i,lineId:i.sku}];
export function receipts(db,audit){
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS receipt_events(
      invoice TEXT, id TEXT, step INTEGER, payload TEXT, PRIMARY KEY(id,step));
    CREATE INDEX IF NOT EXISTS receipt_invoice ON receipt_events(invoice);
    CREATE TABLE IF NOT EXISTS resolution_memory(
      invoice TEXT PRIMARY KEY, document TEXT UNIQUE, payload TEXT, sync TEXT, lease INTEGER DEFAULT 0);
    CREATE TRIGGER IF NOT EXISTS receipt_update BEFORE UPDATE ON receipt_events BEGIN SELECT RAISE(ABORT,'Immutable'); END;
    CREATE TRIGGER IF NOT EXISTS receipt_delete BEFORE DELETE ON receipt_events BEGIN SELECT RAISE(ABORT,'Immutable'); END;
    CREATE TRIGGER IF NOT EXISTS evidence_update BEFORE UPDATE ON audit WHEN OLD.event LIKE 'receipt.%' BEGIN SELECT RAISE(ABORT,'Immutable'); END;
    CREATE TRIGGER IF NOT EXISTS evidence_delete BEFORE DELETE ON audit WHEN OLD.event LIKE 'receipt.%' BEGIN SELECT RAISE(ABORT,'Immutable'); END;
    COMMIT;`);
  function records(id){
    const map=new Map();
    for(const row of db.prepare('SELECT * FROM receipt_events WHERE invoice=? ORDER BY rowid').all(id))
      map.set(row.id,{...map.get(row.id),...JSON.parse(row.payload)});
    return [...map.values()];
  }
  function effective(i,items=records(i.id)){
    const verified=items.filter(e=>e.status==='VERIFIED');
    if(!verified.length)return i;
    if(!i.lines)return {...i,received:verified.reduce((n,e)=>n+e.quantity,i.received)};
    const input={...i,receipts:[...i.receipts,...verified.map(e=>({lineId:e.lineId,sku:e.sku,receiptId:e.reference,received:e.quantity}))]};
    return {...input,...matchLines(input,[])};
  }
  function summary(i,items){
    const current=effective(i,items);
    return {items,balances:lines(i).map((l,k)=>({lineId:l.lineId,original:l.received,
      effective:lines(current)[k].received,ordered:l.ordered})),
      memory:db.prepare('SELECT document,sync FROM resolution_memory WHERE invoice=?').get(i.id)};
  }
  function reservedReference(reference){
    return db.prepare("SELECT 1 FROM receipt_events WHERE step=0 AND json_extract(payload,'$.reference')=?").get(reference.trim().toUpperCase());
  }
  function guardImport(i){
    const active=db.prepare("SELECT payload FROM receipt_events WHERE step=0 AND id NOT IN (SELECT id FROM receipt_events WHERE json_extract(payload,'$.status')='REJECTED')").all().map(r=>JSON.parse(r.payload));
    check(!active.some(e=>e.po===i.po || i.receipts?.some(r=>r.receiptId.toUpperCase()===e.reference)),
      'Existing receipt investigation. Reconcile this PO or receipt separately.');
  }
  function append(i,b,user,review){
    check(b && ['submit','verify','reject'].includes(b.action) && Object.keys(b).every(k=>
      (b.action==='submit'?['action','version','lineId','quantity','description','reference']:['action','version','id','confirm','reason']).includes(k)),
      'Invalid receipt request.',400);
    check(b.version===review.version,'Evidence changed. Reload.');
    check(['NEEDS_EVIDENCE','ON_HOLD'].includes(review.state),'Review is closed or already matched.');
    const items=records(i.id);
    const submit=b.action==='submit';
    const prior=items.find(e=>e.id===b.id);
    if(!submit){
      check(prior?.status==='SUBMITTED','Select a pending receipt.');
      check(validText(b.reason) && (b.action==='reject'||b.confirm===true),'Confirm checks and enter a reason.',400);
    }
    const now=new Date().toISOString();
    const e=submit?{id:randomUUID(),type:'ADDITIONAL_GRN',invoice:i.id,po:i.po,lineId:b.lineId,
      quantity:b.quantity,reference:b.reference,description:b.description,submittedBy:user,submittedAt:now,status:'SUBMITTED'}:prior;
    if(b.action!=='reject'){
      check(validText(e.description) && Number.isSafeInteger(e.quantity) && e.quantity>0 &&
        typeof e.reference==='string' && /^(SHIP|GRN)-[A-Z0-9-]{1,48}$/.test(e.reference),'Supply a positive quantity, description and uppercase GRN- or SHIP- reference.',400);
      const line=lines(effective(i)).find(l=>l.lineId===e.lineId);
      check(line && !line.codes?.includes('INVALID_LINE') && Number.isSafeInteger(line.ordered) && Number.isSafeInteger(line.received) &&
        Number.isSafeInteger(line.agreedPaise) && Number.isSafeInteger(line.billedPaise),'Invalid PO or invoice line.',400);
      const all=[...fixtures,...db.prepare('SELECT data FROM imported_invoices').all().map(r=>JSON.parse(r.data))];
      check(!all.some(x=>x.po===i.po && x.id!==i.id) && i.shipment!=='closed','Closed shipment or shared PO requires separate reconciliation.');
      check(!db.prepare('SELECT 1 FROM cases WHERE upper(reference)=?').get(e.reference),'Reference already used as a historical outcome.');
      check(!all.some(x=>x.receipts?.some(r=>r.receiptId.toUpperCase()===e.reference) ||
        (!x.lines && 'GRN-'+x.po.slice(3)===e.reference)) &&
        !db.prepare("SELECT 1 FROM receipt_events WHERE step=0 AND id<>? AND json_extract(payload,'$.reference')=?").get(e.id,e.reference),
        'Duplicate receipt reference.');
      const reserved=items.filter(x=>x.status==='SUBMITTED' && x.id!==e.id && x.lineId===line.lineId).reduce((n,x)=>n+x.quantity,0);
      check(e.quantity<=line.ordered-line.received-reserved,'Conflicting quantity exceeds outstanding PO balance.');
      if(submit){
        e.sku=line.sku;
        e.hash=createHash('sha256').update(JSON.stringify(e)).digest('hex');
      }
    }
    const event=submit?e:{status:b.action==='verify'?'VERIFIED':'REJECTED',reason:b.reason,reviewRevision:review.revision,checkedBy:user,checkedAt:now,
      checks:b.action==='verify'?'Invoice, PO line, shipment, unique reference, outstanding quantity and price fields':'Reviewer rejection'};
    db.prepare('INSERT INTO receipt_events VALUES(?,?,?,?)').run(i.id,e.id,submit?0:1,JSON.stringify(event));
    audit(i.id,'receipt.'+event.status,{id:e.id,reference:e.reference,user,version:review.version,from:review.state});
  }
  function enqueue(i,time){
    const verified=records(i.id).filter(e=>e.status==='VERIFIED');
    if(!verified.length)return;
    const document='RES-'+verified[0].id;
    const payload={caseId:document,vendorId:i.vendorId,outcome:'partial_delivery',verifiedAt:time,
      reference:i.id+' '+i.po+' approved after reviewer attestation '+verified.map(e=>e.reference+' line '+e.lineId+' units '+e.quantity+' at '+e.checkedAt+' hash '+e.hash).join('; ')};
    db.prepare('INSERT INTO resolution_memory(invoice,document,payload,sync) VALUES(?,?,?,?)').run(i.id,document,JSON.stringify(payload),memory.configured?'pending':'local');
    audit(i.id,'receipt.queued',{document});
  }
  async function sync(id){
    if(!memory.configured)return;
    const row=db.prepare("UPDATE resolution_memory SET lease=unixepoch()+60 WHERE invoice=? AND sync<>'synced' AND lease<unixepoch() RETURNING *").get(id);
    if(!row)return;
    let status='synced';
    try{await memory.retain(JSON.parse(row.payload));}catch{status='pending';}
    db.prepare('UPDATE resolution_memory SET sync=?,lease=0 WHERE invoice=?').run(status,id);
    audit(id,'receipt.sync',{document:row.document,status});
  }
  function candidates(vendor){
    return db.prepare('SELECT * FROM resolution_memory').all().map(row=>{
      const p=JSON.parse(row.payload);
      return {...p,invoiceId:row.invoice,sync:row.sync,expiresAt:new Date(Date.parse(p.verifiedAt)+90*86400000).toISOString()};
    }).filter(p=>p.vendorId===vendor);
  }
  return {reservedReference,records,effective,summary,append,guardImport,enqueue,sync,candidates};
}
