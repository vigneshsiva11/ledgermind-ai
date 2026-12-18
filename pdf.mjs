import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {RequestError} from './reviewer.mjs';
import single from './public/sample-invoice.json' with {type:'json'};
import multi from './public/sample-lines.json' with {type:'json'};

const fail=(message,status=400)=>{throw new RequestError(status,message);};
export const limit=2*1024*1024;
const errors={pages:'Use a PDF with at most five pages.',size:'PDF contains too much text.',
  encrypted:'Encrypted PDFs are unsupported.',invalid:'Cannot read this PDF. Check for damage or encryption.'};
let active=0;
export async function extract(bytes){
  if(bytes.length>limit)fail('PDF exceeds 2 MiB.',413);
  if(!/^%PDF-\d\.\d/.test(bytes.subarray(0,8).toString('latin1')))fail('Invalid PDF signature.');
  if(!bytes.subarray(-1024).includes('%%EOF'))fail(errors.invalid);
  if(/\/Encrypt\b/.test(bytes.toString('latin1')))fail(errors.encrypted);
  if(active>=2)fail('PDF reader busy. Try again shortly.',429);
  active++;
  try{
    const raw=await new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,['--permission','--allow-fs-read=./node_modules/unpdf',
        '--max-old-space-size=96','--disable-sigusr1','pdf-reader.mjs'],{
        cwd:import.meta.dirname,env:{},windowsHide:true,stdio:['pipe','pipe','ignore']});
      const chunks=[];
      let length=0,expired=false;
      const timer=setTimeout(()=>{expired=true;child.kill();},8000);
      child.stdout.on('data',part=>{
        if((length+=part.length)>131072)child.kill();else chunks.push(part);
      });
      child.stdin.on('error',()=>{});
      child.on('error',()=>reject(new RequestError(503,'PDF reader unavailable.')));
      child.on('close',code=>{
        clearTimeout(timer);
        if(expired)return reject(new RequestError(408,'PDF extraction timed out.'));
        if(code!==0||length>131072)return reject(new RequestError(400,errors.invalid));
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      child.stdin.end(bytes);
    });
    let result;
    try{result=JSON.parse(raw);}catch{fail(errors.invalid);}
    if(result.error)fail(errors[result.error]||errors.invalid);
    return parseRows(result.rows);
  }finally{active--;}
}

const fields=['lineId','sku','description','quantity','unit','amount'];
export function parseRows(rows){
  const data={id:'',vendor:'',po:'',date:'',total:'',items:[]};
  const seen=new Set();
  for(const raw of rows){
    const row=raw.trim();
    const header=/^(invoice(?: number| no\.?)?|vendor|po|purchase order|(?:invoice )?date|(?:invoice )?total)\s*:\s*(.*)$/i.exec(row);
    if(header){
      const key=/date/i.test(header[1])?'date':/total/i.test(header[1])?'total':/^invoice/i.test(header[1])?'id':/^vendor/i.test(header[1])?'vendor':'po';
      if(seen.has(key))fail('Ambiguous PDF. Multiple '+key+' fields.');
      seen.add(key);data[key]=header[2].trim();
    }else if(row.includes('|')&&!/^line\s*\|\s*sku\b/i.test(row)){
      const cells=row.split('|').map(s=>s.trim());
      if(cells.length>6||data.items.length>=12)fail('Use up to 12 lines with six columns per line.');
      data.items.push(Object.fromEntries(fields.map((name,i)=>[name,cells[i]??''])));
    }
  }
  if(!rows.some(r=>r.trim()))fail('No extractable text. OCR is required for scanned PDFs.',422);
  if(!data.items.length)fail('Unsupported layout. Use the sample PDF line format.',422);
  return data;
}

function money(s,label){
  if(typeof s!=='string'||!/^\d{1,14}(\.\d{1,2})?$/.test(s))fail('Invalid '+label+'. Use INR with at most two decimals.');
  const [whole,fraction='']=s.split('.');
  const value=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  if(value<=0n || value>BigInt(Number.MAX_SAFE_INTEGER))fail('Invalid '+label+'.');
  return value;
}
const shape=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
export function validatePreview(data){
  if(!shape(data,['id','vendor','po','date','total','items']) || !Array.isArray(data.items) ||
    !data.items.length || data.items.length>12)fail('Invalid invoice fields or line count.');
  const {id,vendor,po,date,items}=data;
  if(typeof id!=='string'||!/^INV-\d{1,12}$/.test(id))fail('Enter an invoice number such as INV-8201.');
  const order=[single,multi].find(o=>o.po===po);
  if(!order)fail('Unknown purchase order. Use PO-2250 or PO-5200.');
  if(vendor!==order.vendor)fail('Vendor must match the purchase order.');
  if(typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||
    new Date(date).toISOString().slice(0,10)!==date)fail('Enter a valid invoice date (YYYY-MM-DD).');
  const catalog=order.poLines??[{lineId:order.sku,sku:order.sku}];
  const used=new Set();
  let sum=0n;
  const lines=items.map((item,n)=>{
    const label='Line '+(n+1)+': ';
    if(!shape(item,fields))fail(label+'invalid fields.');
    const {lineId,sku,description,quantity}=item;
    if(!catalog.some(l=>l.lineId===lineId&&l.sku===sku)||used.has(lineId))fail(label+'unknown or duplicate PO line / item identifier.');
    used.add(lineId);
    if(typeof description!=='string'||!description.trim()||description.length>200||/[\x00-\x1f]/.test(description))fail(label+'enter a description (1–200 characters).');
    if(typeof quantity!=='string'||!/^[1-9]\d{0,15}$/.test(quantity)||!Number.isSafeInteger(Number(quantity)))fail(label+'enter a positive whole quantity.');
    const price=money(item.unit,'unit price'),amount=money(item.amount,'line total');
    if(price*BigInt(quantity)!==amount)fail(label+'line total must equal quantity × unit price.');
    sum+=amount;
    return {lineId,sku,billed:Number(quantity),billedPaise:Number(price)};
  });
  if(sum!==money(data.total,'invoice total'))fail('Invoice total must match all line totals.');
  const {vendorId,due,shipment}=order;
  const input={id,vendor,vendorId,po,due,shipment};
  if(order.poLines)Object.assign(input,{lines,poLines:order.poLines,receipts:order.receipts});
  else Object.assign(input,{...lines[0],ordered:order.ordered,received:order.received,agreedPaise:order.agreedPaise});
  return {input,metadata:{date,totalPaise:Number(sum),items:items.map(i=>({lineId:i.lineId,description:i.description,amountPaise:Number(money(i.amount,'line total'))}))}};
}

// Draft receipts contain no PDF bytes or extracted text. Bind them to a single authenticated session.
const drafts=new Map();
export function issueDraft(bytes,session){
  for(const [id,d] of drafts)if(d.until<=Date.now())drafts.delete(id);
  if(drafts.size>=64)fail('Too many pending previews. Try later.',429);
  const id=randomUUID();
  drafts.set(id,{session,until:Date.now()+900000,hash:createHash('sha256').update(bytes).digest('hex')});
  return id;
}
export function confirmDraft(body,session){
  if(!shape(body,['draft','confirmed','data'])||body.confirmed!==true)fail('Explicit import confirmation is required.');
  const d=drafts.get(body.draft);
  if(!d||d.session!==session||d.until<=Date.now())fail('Preview expired. Upload again.',409);
  const {input,metadata}=validatePreview(body.data);
  return {input,metadata:{...metadata,sha256:d.hash},consume:()=>drafts.delete(body.draft)};
}
