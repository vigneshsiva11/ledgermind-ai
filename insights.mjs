import {createHash} from 'node:crypto';
import {classify} from './trust.mjs';
import {RequestError} from './reviewer.mjs';

const categories={
  partial_delivery:'Partial deliveries',
  billing_error:'Invoice discrepancies',
  receipt_error:'Receipt corrections'
};
export function aggregate(invoice,records,now=new Date()){
  const until=now.toISOString(),since=new Date(now.getTime()-90*86400000).toISOString();
  const scoped=records.filter(r=>r.vendorId===invoice.vendorId && r.invoiceId!==invoice.id);
  if(scoped.length>200)throw new RequestError(413,'Too many records for a single vendor insight.');
  const {eligible,observations}=classify(invoice,scoped,null,until);
  const invoices=new Set(),refs=new Set(),docs=new Set(),groups=new Map();
  for(const r of eligible){
    if(!Object.hasOwn(categories,r.outcome) || Date.parse(r.verifiedAt)<=Date.parse(since) ||
       Date.parse(r.verifiedAt)>now.getTime() || !r.caseId || docs.has(r.caseId) || invoices.has(r.invoiceId))continue;
    const keys=r.reference.split(', ').map(s=>s.trim().toUpperCase());
    if(keys.some(k=>!k || refs.has(k)))continue;
    keys.forEach(k=>refs.add(k));docs.add(r.caseId);invoices.add(r.invoiceId);
    if(!groups.has(r.outcome))groups.set(r.outcome,[]);
    groups.get(r.outcome).push({caseId:r.caseId,invoiceId:r.invoiceId,po:r.po,lines:r.lines,verifiedAt:r.verifiedAt,sync:r.sync});
  }
  const patterns=[];
  for(const [outcome,sources] of groups){
    if(sources.length<2)continue;
    const digest=createHash('sha256').update(JSON.stringify([invoice.vendorId,outcome,sources.map(s=>s.caseId).sort()])).digest('hex');
    patterns.push({id:'INS-'+digest.slice(0,16),vendorId:invoice.vendorId,outcome,category:categories[outcome],
      count:sources.length,sources,trust:'VERIFIED',actionable:false,since,until});
  }
  return {patterns,excluded:observations.filter(o=>o.trust!=='VERIFIED').map(o=>({caseId:o.caseId,trust:o.trust}))};
}

export function insightService(adapter){
  const busy=new Set();
  let attempts=[];
  return async function inspect(invoice,load,authorize){
    authorize();
    attempts=attempts.filter(t=>Date.now()-t<60000);
    if(attempts.length>=6 || busy.size>=2 || busy.has(invoice.vendorId))
      throw new RequestError(429,'Insights busy. Try again in a minute.');
    attempts.push(Date.now());
    busy.add(invoice.vendorId);
    try{
      const snapshot=()=>{const {current,records}=load();return aggregate(current,records);};
      const result=snapshot();
      const pattern=result.patterns[0]; // Stage 5 excludes competing active outcomes.
      let status='empty',reflection=null;
      if(pattern){
        const synced=pattern.sources.filter(s=>s.sync==='synced');
        status='unavailable';
        if(adapter.configured && synced.length>=2){
          try{
            reflection=await adapter.reflect(invoice,pattern.outcome,synced.slice(0,8).map(s=>s.caseId));
            status='ready';
          }catch{status='unavailable';}
        }
      }
      authorize();
      if(pattern && JSON.stringify(snapshot().patterns[0]?.sources)!==JSON.stringify(pattern.sources))throw new RequestError(409,'History changed. Refresh insights.');
      const payload={...result,status,reflection,refreshedAt:new Date().toISOString()};
      if(Buffer.byteLength(JSON.stringify(payload))>65536)throw new RequestError(413,'Insight history is too large to display.');
      return payload;
    }finally{busy.delete(invoice.vendorId);}
  };
}
