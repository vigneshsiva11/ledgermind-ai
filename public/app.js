const queue = document.querySelector('#queue');
const detail = document.querySelector('#detail');
const notice = document.querySelector('#notice');
const labels = {QUANTITY_MISMATCH:'Quantity mismatch',PRICE_MISMATCH:'Price mismatch',EXCEEDS_ORDER:'Above order quantity',PARTIAL_INVOICE:'Partial invoice — review required'};
const names = {confirmed:'Outstanding shipment confirmed',pending_confirmation:'Shipment confirmation pending',closed:'Shipment closed'};
const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2});
let invoices = [], activeId, currentMode;
const comparisons = new Map();
const verified = new Map();
const traces = new Map();
function updateVerification(id,record) {
  verified.set(id,record);
  const invoice=invoices.find(i=>i.id===id);
  invoice.verified=true;
  // A case cannot influence its own investigation. Invalidate other comparisons for this vendor.
  for(const other of invoices) {
    if(other.vendorId===invoice.vendorId && other.id!==id) comparisons.delete(other.id);
  }
}
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function message(text,error=false) {notice.innerHTML = text ? '<p class="notice'+(error?' error':'')+'">'+escape(text)+'</p>' : '';}
async function request(path,options={}) {
  const response = await fetch(path,options);
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error || 'Request failed.'), {status:response.status});
  return body;
}
const post = (path, body) => request(path,{method:'POST',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
function status(invoice) {return invoice.verified?'Outcome verified':invoice.flags[0]?labels[invoice.flags[0].code]:'Matched';}
function renderQueue() {
  queue.innerHTML = invoices.map(i=>'<button class="invoice" data-id="'+i.id+'" aria-pressed="'+(activeId===i.id)+'"><strong>'+i.id+'</strong><small>'+escape(i.vendor)+'</small><span class="tag '+(i.flags.length&&!i.verified?'warning':'')+'">'+status(i)+'</span></button>').join('');
  document.querySelector('#count').textContent = invoices.length+' records';
  document.querySelector('#summary').innerHTML = '<div class="metric"><strong>'+invoices.length+'</strong>Invoices</div><div class="metric"><strong>'+invoices.filter(i=>i.flags.length&&!i.verified).length+'</strong>Open exceptions</div>';
}
function card(title, result, kind='', records=[]) {
  return '<article class="result '+kind+'"><h3>'+title+'</h3><p><strong>'+escape(result.cause)+'</strong></p><p>'+escape(result.action)+'</p><p class="sub">'+escape(result.evidence)+'</p><p><span class="tag '+(result.hold?'warning':'')+'">'+(result.hold?'Payment on hold':'Ready for review')+'</span></p>'
      +(records.length?'<p class="notice">Verified cases used: '+records.map(c=>escape(c.caseId)+' ('+escape(c.reference)+')').join(', ')+'</p>':'')
      +'</article>';
}
function evidenceView(result, outcome, events) {
  const latest = events.find(e=>e.event==='investigation.complete');
  const heading = '<div class="section-head"><h3 id="evidence-title">Investigation Evidence</h3>'
    +(latest ? '<a href="#decision-trace">Decision trace · '+escape(latest.happenedAt.slice(11,19))+' UTC</a>' : '')+'</div>';
  const verifiedCase = outcome ? '<p class="case-ref">Verified case · '+escape(outcome.caseId)
    +' · '+escape(outcome.reference)+' · Memory '+escape(outcome.sync)+'</p>' : '';
  const rows = result.checks.map((c,index)=>{
    const pending = !c.finding || !c.record || c.finding.startsWith('Insufficient evidence') || c.finding==='Needs verification';
    return '<tr><th scope="row"><span class="step">'+(index+1)+'</span>'+escape(c.cause)
      +'<small>'+escape(c.check)+'</small></th>'
      +'<td data-label="Current record">'+escape(c.record || 'Record missing')+'</td>'
      +'<td data-label="Result"><span class="tag '+(pending?'warning':'')+'">'+escape(pending?'Needs verification':c.finding)+'</span></td>'
      +'<td data-label="Next action">'+escape(c.action || result.enhanced.action)+'</td></tr>';
  }).join('');
  const source = result.mode==='hindsight'?'Historical Hindsight evidence'
    :result.mode==='local'?'Historical evidence · local demo':'Historical evidence · recall unavailable';
  const history = result.observations.map(o=>{
    const used = result.enhanced.used.includes(o.caseId);
    const reason = used ? 'Moved the shipment check ahead of receipt reconciliation. Current shipment confirmation is still pending.'
      : o.status==='Contradicted by current records' ? 'Excluded. The current shipment is closed, so this earlier split delivery cannot establish an outstanding shipment.'
      : o.status==='Expired' ? 'Excluded because the observation expired.' : 'This observation did not change the recommendation.';
    return '<li><strong>Observation · '+escape(o.caseId)+' ('+escape(o.reference)+')</strong> · '+escape(o.label)
      +' · '+escape(o.status)+' · Expiry '+escape(o.expiresAt.slice(0,10))+' UTC<p>'+reason+'</p></li>';
  }).join('');
  return '<section class="section evidence" aria-labelledby="evidence-title">'+heading
    +'<h4>Current evidence</h4>'+verifiedCase
    +(rows ? '<table><thead><tr><th>Check</th><th>Current record</th><th>Result</th><th>Next action</th></tr></thead><tbody>'+rows+'</tbody></table>'
      :'<p>'+escape(result.baseline.evidence)+' '+escape(result.baseline.action)+'</p>')
    +'<h4>'+source+'</h4>'+(history ? '<ul>'+history+'</ul>' : '<p class="sub">'+(result.mode==='unavailable'
      ? 'Needs verification. Only current records were available.' : 'No prior observation was returned for this investigation.')+'</p>')+'</section>';
}
function renderDetail() {
  const i=invoices.find(row=>row.id===activeId);
  if (!i) return;
  const result=comparisons.get(i.id), outcome=verified.get(i.id), events=traces.get(i.id) || [];
  const cells=(doc,ref,quantity,price)=>'<tr><td>'+doc+'</td><td>'+escape(ref)+'</td><td>'+quantity+'</td><td>'+price+'</td></tr>';
  detail.innerHTML='<div class="detail-head"><div><h2>'+i.id+'</h2><p class="meta">'+escape(i.vendor)+' · '+escape(i.sku)+' · Due '+escape(i.due)+'</p></div><span class="tag '+(i.flags.length&&!i.verified?'warning':'')+'">'+status(i)+'</span></div>'
    +'<section class="section"><div class="section-head"><h3>Three-way match</h3><span class="sub">'+escape(names[i.shipment])+'</span></div><div class="table-wrap"><table><thead><tr><th>Document</th><th>Reference</th><th>Quantity</th><th>Unit price</th></tr></thead><tbody>'
    +cells('Purchase order',i.po,i.ordered,money.format(i.agreedPaise/100))+cells('Goods receipt','GRN-'+i.po.slice(3),i.received,'—')+cells('Supplier invoice',i.id,i.billed,money.format(i.billedPaise/100))
    +'</tbody></table></div></section><section class="section"><div class="section-head"><h3>Memory impact</h3><button class="primary" id="investigate">Run investigation</button></div>'
    +(result ? '<div class="compare">'+card('Current records only',result.baseline)+card(result.mode==='hindsight'?'With Hindsight':result.mode==='local'?'With local demo memory':'Memory unavailable',result.enhanced,'memory',result.records)+'</div>'
      +(result.baseline.hold && result.enhanced.hold ? '<p class="notice"><strong>'+(result.baseline.action!==result.enhanced.action?'First check changed':'Same first check')+' · Payment hold unchanged</strong></p>':'')
      +(result.override?'<p class="notice">Historical partial deliveries were recalled. The current closed shipment took precedence.</p>':'')
      +(result.mode==='unavailable'?'<p class="notice error">Live recall failed. Only current records were used.</p>':'')
      :'<p class="sub">Run both investigations against the same current records and compare the suggested next action.</p>')
    +'</section>'+(result ? evidenceView(result,outcome,events) : '')
    +'<section class="section"><div class="section-head"><h3>Verify outcome</h3></div>'
    +(i.verified?'<p class="sub">Verified outcome recorded.'+(outcome?' Case '+escape(outcome.caseId)+' · '+escape(outcome.reference)+' · Memory '+escape(outcome.sync)+'.':'')+'</p>'+(currentMode==='hindsight'?'<button class="secondary" id="retry">Check or retry memory sync</button>':'')
      :i.flags.some(f=>f.code==='PARTIAL_INVOICE')?'<p class="notice">Manual review required. Check prior invoices and billing terms before recording an outcome.</p>'
      :i.flags.length?'<form id="verify"><label>Verified cause<select name="outcome" required>'
        +(i.shipment==='confirmed'&&i.flags.some(f=>f.code==='QUANTITY_MISMATCH')?'<option value="partial_delivery">Partial delivery confirmed</option>':'')
        +(i.shipment==='closed'?'<option value="billing_error">Invoice discrepancy confirmed</option>':'')
        +'<option value="receipt_error">Goods receipt correction confirmed</option></select></label><label>Evidence reference<input name="reference" placeholder="e.g. SHIP-2180" minlength="5" maxlength="80" required></label><button class="secondary">Record verified outcome</button></form>':'<p class="sub">An outcome is only required for exceptions.</p>')
    +'</section><details id="decision-trace" '+(events.length?'open':'')+'><summary>Decision trace</summary><ul class="events">'+traceItems(events)+'</ul></details>';
}
function traceItems(events) {
  return events.map(e=>'<li>'+escape(e.event)+' · '+escape(e.happenedAt)+' · '+escape(e.detail)+'</li>').join('');
}
async function refreshTrace(id) {
  const data=await request('/api/invoices/'+id+'/audit');
  traces.set(id,data.events);
  if(id===activeId) {
    const panel=detail.querySelector('details');
    panel.querySelector('.events').innerHTML=traceItems(data.events);
    panel.open=data.events.length>0;
  }
}
queue.addEventListener('click',async event=>{
  const btn=event.target.closest('button[data-id]');
  if (!btn) return;
  activeId=btn.dataset.id; message(''); renderQueue(); renderDetail();
  try{await refreshTrace(activeId);}catch(error){message(error.message,true);}
});
detail.addEventListener('click',async event=>{
  if(event.target.closest('a[href="#decision-trace"]')) detail.querySelector('details').open=true;
  if (!['investigate','retry'].includes(event.target.id)) return;
  const id=activeId, button=event.target;button.disabled=true;message('');
  try {
    if(button.id==='investigate') comparisons.set(id,await post('/api/invoices/'+id+'/investigate'));
    else {const {record}=await post('/api/invoices/'+id+'/retry');updateVerification(id,record);message('Memory sync status: '+record.sync+'.');}
    await refreshTrace(id);renderDetail();
  }catch(error){message(error.message,true);button.disabled=false;}
});
detail.addEventListener('submit',async event=>{
  if(event.target.id!=='verify')return;
  event.preventDefault();
  const id=activeId, button=event.target.querySelector('button');button.disabled=true;message('');
  try {
    const {record}=await post('/api/invoices/'+id+'/verify',Object.fromEntries(new FormData(event.target)));
    updateVerification(id,record);
    message(record.sync==='pending'?'Outcome recorded. Hindsight sync is pending.':'Outcome recorded. Memory status: '+record.sync+'.');
    await refreshTrace(id);renderQueue();renderDetail();
  }catch(error){message(error.message,true);button.disabled=false;}
});
document.querySelector('#invoice-file').addEventListener('change',async event=>{
  const input=event.target;
  const file=input.files[0];
  if(!file) return;
  try {
    if(file.size>8192) throw new Error('Choose a JSON file under 8 KB.');
    const inputData=JSON.parse(await file.text());
    let invoice;
    try {
      ({invoice}=await post('/api/invoices',inputData));
    } catch(error) {
      if(error.status!==409) throw error;
      message(error.message,true);
      await refreshTrace(inputData.id);
      if(activeId===inputData.id) renderDetail();
      return;
    }
    invoices.push(invoice);activeId=invoice.id;renderQueue();renderDetail();
    message('Imported '+invoice.id+'.');
    await refreshTrace(invoice.id);renderDetail();
  }catch(error){message(error.message,true);}
  finally {input.value='';}
});
try {
  ({invoices,mode:currentMode}=await request('/api/invoices'));
  for(const i of invoices) if(i.verification) verified.set(i.id,i.verification);
  activeId=invoices[0]?.id;
  document.querySelector('#mode').textContent=currentMode==='hindsight'?'Hindsight configured':'Local demo mode';
  renderQueue();renderDetail();
  if(activeId){await refreshTrace(activeId);}
}catch(error){message(error.message,true);}
