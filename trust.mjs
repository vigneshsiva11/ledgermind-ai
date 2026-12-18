import {createHash} from 'node:crypto';
import {assessMemory,validate} from './ledger.mjs';

// Remote recall supplies identifiers only. Local decisions supply every displayed fact.
export function recalledIds(matches) {
  const ids=new Set();
  for(const hit of matches){
    if(!hit || typeof hit!=='object' || Array.isArray(hit)) throw Error('Invalid recall');
    const tags=hit.tags??[];
    if(!Array.isArray(tags)||tags.some(t=>typeof t!=='string'))throw Error('Invalid tags');
    const tagged=tags.filter(t=>t.startsWith('case:')).map(t=>t.slice(5));
    const id=hit.document_id??tagged[0];
    if(typeof id!=='string'||!id||tagged.some(t=>t!==id))throw Error('Ambiguous recall');
    ids.add(id);
  }
  return ids;
}

export function provenanceStore(db, invoices, reviews){
  db.exec(`CREATE TABLE IF NOT EXISTS memory_attestations(
    document TEXT PRIMARY KEY, decision INTEGER UNIQUE NOT NULL, digest TEXT NOT NULL, reviewer TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memory_leases(document TEXT PRIMARY KEY, untilTime INTEGER NOT NULL);`);
  function attest(record,decision,reviewer){
    db.prepare('INSERT INTO memory_attestations VALUES(?,?,?,?)').run(record.caseId,decision,fingerprint(record),reviewer);
  }
  function fingerprint(r){
    return createHash('sha256').update(JSON.stringify([r.invoiceId,r.vendorId,r.outcome,r.reference,r.verifiedAt,r.expiresAt])).digest('hex');
  }
  function link(r){
    const i=invoices.get(r.invoiceId);
    const base={...r,createdAt:r.verifiedAt,po:i?.po,lines:i?.sku?[i.sku]:[],version:1,decision:null};
    if(!i || i.vendorId!==r.vendorId)return base;
    if(r.caseId.startsWith('RES-')){
      const review=reviews.inspect(i,true);
      const last=review.history.at(-1);
      const items=review.resolution.items.filter(e=>e.status==='VERIFIED');
      const expected=i.id+' '+i.po+' approved after reviewer attestation '+items.map(e=>e.reference+' line '+e.lineId+' units '+e.quantity+' at '+e.checkedAt+' hash '+e.hash).join('; ');
      if(!review.simulatedEligible || !items.length || last?.action!=='approve' || !last.reviewer ||
        last.happenedAt!==r.verifiedAt || r.caseId!=='RES-'+items[0].id || r.outcome!=='partial_delivery' ||
        r.reference!==expected || items.some(e=>!e.checkedBy || !e.hash || !e.checkedAt))return base;
      return {...base,version:2,decision:i.id+' approval #'+last.revision,
        lines:items.map(e=>e.lineId),reference:items.map(e=>e.reference).join(', '),
        verifiedAt:items.map(e=>e.checkedAt).sort().at(-1),supersedes:'CASE-'+i.id.slice(4)};
    }
    const row=db.prepare(`SELECT a.id,a.detail FROM memory_attestations m JOIN audit a ON a.id=m.decision
      WHERE length(m.reviewer)>0 AND m.document=? AND m.digest=? AND a.event='outcome.verified' AND a.invoiceId=?`)
      .get(r.caseId,fingerprint(r),i.id);
    let detail;
    try{detail=row && JSON.parse(row.detail);}catch{return base;}
    if(detail?.attested && detail.caseId===r.caseId && detail.reference===r.reference)
      base.decision='Outcome audit #'+row.id;
    return base;
  }
  return {attest,link};
}

export function classify(invoice,local,ids=null,now=new Date().toISOString()){
  const {observations}=assessMemory(invoice,local,now);
  const flags=validate(invoice);
  const shortageLines=flags.filter(f=>f.code==='QUANTITY_MISMATCH').map(f=>f.lineId);
  const conflict=flags.some(f=>['INVALID_LINE','EXCESS_RECEIPT','PARTIAL_INVOICE','INVALID_INPUT'].includes(f.code)
    && (!shortageLines.length || shortageLines.includes(f.lineId)));
  const replacements=new Map(local.filter(r=>r.decision && r.supersedes).map(r=>[r.supersedes,r.caseId]));
  const rows=local.map((r,index)=>{
    const o=observations[index];
    const replacement=replacements.get(r.caseId);
    let trust='VERIFIED',reason='Verified local evidence. Current matching rules determine relevance.';
    if(!r.decision || !r.invoiceId || !r.reference || !r.po || !r.lines?.length || !Number.isFinite(Date.parse(r.verifiedAt)) ||
      !Number.isFinite(Date.parse(r.expiresAt))){
      trust='UNVERIFIED';reason='Missing local reviewer or evidence provenance.';
    }else if(replacement){
      trust='SUPERSEDED';reason='Replaced by approved resolution '+replacement;
    }else if(Date.parse(r.expiresAt)<=Date.parse(now)){
      trust='EXPIRED';reason='Past the validity window.';
    }else if(o.status==='Contradicted by current records' || conflict || !flags.length){
      trust='CONFLICTED';reason=o.status==='Contradicted by current records'?'Current shipment is closed.':
        conflict?'Current receipt or line discrepancies take priority.':'Current receipts already match. No outstanding delivery to investigate.';
    }
    return {...o,label:trust==='UNVERIFIED'?'Unverified historical observation':o.label,trust,reason,invoiceId:r.invoiceId,po:r.po,lines:r.lines,decision:r.decision,
      verifiedAt:r.verifiedAt,createdAt:r.createdAt,sync:r.sync,version:r.version,supersededBy:replacement,
      retrieved:ids===null?'Local vendor history':ids.has(r.caseId)?'Vendor recall verified against local ID':'Related local history'};
  });
  const active=rows.filter(o=>o.trust==='VERIFIED');
  const different=active.some(o=>!ids || ids.has(o.caseId)) && new Set(active.map(o=>o.label)).size>1;
  if(different)for(const o of active){
    o.trust='CONFLICTED';
    o.reason='Different historical conclusions. Check '+active.map(a=>a.caseId).join(', ')+' before relying on precedent.';
  }
  const visible=rows.filter(o=>!ids || ids.has(o.caseId) || (different && active.includes(o)) ||
    rows.some(p=>ids.has(p.caseId) && p.supersededBy===o.caseId));
  for(const o of visible)if(o.trust!=='VERIFIED' && o.status==='Eligible')o.status='Context only';
  for(const o of visible)if(ids && o.sync!=='synced' && o.trust==='VERIFIED'){
    o.status='Context only';o.reason='Synchronization not confirmed.';
  }
  const eligible=local.filter((r,k)=>rows[k].trust==='VERIFIED' && (!ids || (ids.has(r.caseId)&&r.sync==='synced')));
  return {observations:visible,eligible,override:visible.some(o=>o.status==='Contradicted by current records')};
}
