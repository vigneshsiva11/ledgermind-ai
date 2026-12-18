const queue = document.querySelector('#queue');
const detail = document.querySelector('#detail');
const notice = document.querySelector('#notice');
const labels = {QUANTITY_MISMATCH:'Quantity mismatch',PRICE_MISMATCH:'Price mismatch',EXCEEDS_ORDER:'Above order quantity',PARTIAL_INVOICE:'Partial invoice — review required',
  PARTIAL_RECEIPT:'Partial receipt — review required',EXCESS_RECEIPT:'Excess receipt — review required',INVALID_INPUT:'Missing or invalid records'};
const names = {confirmed:'Outstanding shipment confirmed',pending_confirmation:'Shipment confirmation pending',closed:'Shipment closed'};
const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2});
// Pass an exact decimal string to Intl, even at the safe-integer limit.
const unitPrice = paise => Number.isSafeInteger(paise) ? money.format(paise+'e-2') : 'Missing';
let invoices = [], activeId, currentMode, session={}, deciding=false;
const reviewer=document.querySelector('#reviewer');
const locked=()=>session.enabled && !session.reviewer;
const comparisons = new Map();
const verified = new Map();
const traces = new Map();
function updateVerification(id,record) {
  verified.set(id,{...record,unverified:!session.reviewer});
  const invoice=invoices.find(i=>i.id===id);
  invoice.verified=Boolean(session.reviewer);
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
  if (response.status===401 && session.reviewer) {
    session={enabled:true};
    for (const row of invoices) if (row.review) delete row.review.history;
    traces.clear();
    renderSession();renderDetail();
  }
  if (!response.ok) throw Object.assign(new Error(body.error || 'Request failed.'), {status:response.status});
  return body;
}
const post = (path, body) => request(path,{method:'POST',headers:{'content-type':'application/json',...(session.csrf?{'x-csrf-token':session.csrf}:{})},body:body?JSON.stringify(body):undefined});
function renderSession() {
  document.querySelector('#invoice-file').disabled=locked();
  if (!session.enabled) {
    reviewer.innerHTML='<p class="sub">Reviewer actions disabled. Start the reviewer workspace to make simulated decisions.</p>';
  } else if (session.reviewer) {
    reviewer.innerHTML='<strong>Reviewer · '+escape(session.reviewer)+'</strong> <button class="secondary" id="sign-out">Sign out</button>';
  } else {
    reviewer.innerHTML='<form method="post"><label>Reviewer ID<input name="id" autocomplete="username" required maxlength="48"></label>'
      +'<label>Passphrase<input name="password" type="password" autocomplete="current-password" required></label>'
      +'<button class="primary">Sign in</button></form>';
  }
}
reviewer.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.target, button=form.querySelector('button');
  if (button.disabled) return;
  button.disabled=true;
  try {
    await post('/api/login',Object.fromEntries(new FormData(form)));
    const current=await request('/api/session');
    if (!current.reviewer) throw Error('Session unavailable. Use the local Chrome URL with cookies enabled.');
    location.reload();
  } catch(error) {form.reset();button.disabled=false;message(error.message,true);}
});
reviewer.addEventListener('click',async event=>{
  if (event.target.id!=='sign-out') return;
  event.target.disabled=true;
  try {await post('/api/logout',{});location.reload();}
  catch(error) {event.target.disabled=false;message(error.message,true);}
});
const states={PENDING_REVIEW:'Pending review',ON_HOLD:'On hold',NEEDS_EVIDENCE:'Needs evidence',APPROVED:'Approved',REJECTED:'Rejected'};
const actions={approve:'Approve',reject:'Reject',request_evidence:'Request evidence'};
function reviewPanel(review) {
  if (!review) return '';
  const controls=session.reviewer && review.actions.length
    ? '<form id="decision" method="post"><label>Reason for rejection or evidence request<input name="reason" maxlength="500" placeholder="Describe the issue"></label>'
      +Object.entries(actions).map(([key,label])=>'<button type="submit" class="'+(key==='approve'?'primary':'secondary')+'" value="'+key+'" '
       +(deciding||!review.actions.includes(key)?'disabled':'')+'>'+label+'</button>').join('')+'</form>'
    : locked()?'<p class="sub">Sign in to investigate, review decisions and take action.</p>':'';
  const history=review.history?.map(d=>'<li>'+escape(d.happenedAt)+' · '+escape(d.reviewer)+' · '+actions[d.action]
    +' · '+states[d.previousState]+' → '+states[d.newState]+(d.reason?' · '+escape(d.reason):'')+'</li>').join('');
  return '<section class="section review" aria-label="Human review"><div class="section-head"><h3>Human review</h3>'
    +'<span class="tag '+(review.paymentHold?'warning':'')+'">'+states[review.state]+'</span></div>'
    +'<p><strong>'+(review.match==='EXACT_MATCH'?'Exact match':'Matching exceptions')+'</strong> · '
    +(review.simulatedEligible?'Eligible for simulated processing':'Payment blocked')+' · No money transferred</p>'
    +'<p class="sub">'+escape(review.reason)+'</p>'+controls
    +(session.reviewer?'<h4>Decision history</h4>'+(history?'<ol>'+history+'</ol>':'<p class="sub">No decisions recorded.</p>'):'')
    +'</section>';
}
function status(invoice) {
  if (invoice.review?.revision || invoice.review?.resolution?.items.length) return states[invoice.review.state];
  if (invoice.lineResults) return invoice.flags.length?'Review required':'Matched';
  return invoice.verified?'Outcome verified':invoice.flags[0]?labels[invoice.flags[0].code]:'Matched';}
function renderQueue() {
  queue.innerHTML = invoices.map(i=>'<button class="invoice" data-id="'+i.id+'" aria-pressed="'+(activeId===i.id)+'"><strong>'+i.id+'</strong><small>'+escape(i.vendor)+'</small><span class="tag '+(i.flags.length&&!i.verified?'warning':'')+'">'+status(i)+'</span></button>').join('');
  document.querySelector('#count').textContent = invoices.length+' records';
  document.querySelector('#summary').innerHTML = '<div class="metric"><strong>'+invoices.length+'</strong>Invoices</div><div class="metric"><strong>'+invoices.filter(i=>i.review ? ['ON_HOLD','NEEDS_EVIDENCE'].includes(i.review.state) : i.flags.length&&!i.verified).length+'</strong>Open exceptions</div>';
}
function card(title, result, kind='', records=[]) {
  return '<article class="result '+kind+'"><h3>'+title+'</h3><p><strong>'+escape(result.cause)+'</strong></p><p>'+escape(result.action)+'</p><p class="sub">'+escape(result.evidence)+'</p><p><span class="tag '+(result.hold?'warning':'')+'">'+(result.hold?'Payment on hold':'Exact match')+'</span></p>'
      +(records.length?'<p class="notice">Verified cases used: '+records.map(c=>escape(c.caseId)+' ('+escape(c.reference)+')').join(', ')+'</p>':'')
      +'</article>';
}
function evidenceView(result, outcome, events) {
  const latest = events.find(e=>e.event==='investigation.complete');
  const heading = '<div class="section-head"><h3 id="evidence-title">Investigation Evidence</h3>'
    +(latest ? '<a href="#decision-trace">Decision trace · '+escape(latest.happenedAt.slice(11,19))+' UTC</a>' : '')+'</div>';
  const verifiedCase = outcome?.unverified ? '<p>Unverified local observation · '+escape(outcome.caseId)+'</p>' : outcome ? '<p class="case-ref">Verified case · '+escape(outcome.caseId)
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
      +' · '+escape(o.status)+' · Expiry '+escape(String(o.expiresAt??'Unknown').slice(0,10))+' UTC<p>'+reason+'</p>'
      +(o.trust?'<p><strong>'+escape(o.trust)+' · '+(used?'Changed first check':'Did not influence recommendation')+'</strong> · '+escape(o.retrieved)
        +' · '+escape(o.reason)+'</p><small>'+escape(o.invoiceId)+' · '+escape(o.po)+' · '+escape(o.lines.join(', '))
        +' · '+escape(o.decision || 'No reviewer decision')+' · Verified at '+escape(o.decision?o.verifiedAt:'unknown')
        +' · Created '+escape(o.createdAt)+' · v'+o.version+' · Sync '+escape(o.sync)+'</small>':'')+'</li>';
  }).join('');
  return '<section class="section evidence" aria-labelledby="evidence-title">'+heading
    +'<h4>Current evidence</h4>'+verifiedCase
    +(rows ? '<table><thead><tr><th>Check</th><th>Current record</th><th>Result</th><th>Next action</th></tr></thead><tbody>'+rows+'</tbody></table>'
      :'<p>'+escape(result.baseline.evidence)+' '+escape(result.baseline.action)+'</p>')
    +'<h4>'+source+'</h4>'+(history ? '<ul>'+history+'</ul>' : '<p class="sub">'+(result.mode==='unavailable'
      ? 'Needs verification. Only current records were available.' : 'No prior observation was returned for this investigation.')+'</p>')+'</section>';
}
const lineLabels = {
  EXACT_MATCH:'Exact match', QUANTITY_MISMATCH:'Quantity mismatch', PARTIAL_INVOICE:'Partial invoice',
  PARTIAL_RECEIPT:'Partial receipt', OVERBILLING:'Overbilling', PRICE_MISMATCH:'Price mismatch',
  MISSING_PO_LINE:'Missing PO line', INVALID_LINE:'Check line records', MISSING_RECEIPT:'Missing receipt',
  MISSING_INVOICE_LINE:'Not invoiced', EXCESS_RECEIPT:'Excess receipt'
};
function lineTable(invoice) {
  const rows=invoice.lineResults.map(l=>{
    const difference=BigInt(l.amountDeltaPaise ?? 0);
    const priceNote=difference ? ' · Amount difference '+money.format(difference+'e-2') : '';
    const repeat=l.repeatedReceiptIds.length && l.received!==null ? ' · Repeated receipt IDs counted once: '+escape(l.repeatedReceiptIds.join(', ')):'';
    return '<tr><th scope="row">'+escape(l.sku)+' · '+escape(l.lineId)+'</th>'
      +[l.ordered,l.received,l.previouslyInvoiced,l.billed,l.cumulativeBilled,l.remainingUninvoiced,l.outstandingDelivery]
        .map(n=>'<td>'+escape(n ?? '—')+'</td>').join('')+'</tr>'
      +'<tr><td colspan="8" class="line-note"><span class="tag '+(l.codes.length?'warning':'')+'">'+escape(lineLabels[l.classification])+'</span> '
      +escape(l.explanation)+'<br>PO price '+unitPrice(l.agreedPaise)+' · Invoice price '+(l.billedPaise===null?'—':unitPrice(l.billedPaise))
      +priceNote+repeat+'</td></tr>';
  }).join('');
  return '<div class="table-wrap"><table class="line-table"><thead><tr><th>Product · Line</th><th>Ordered</th><th>Received</th>'
    +'<th>Prior bills</th><th>This bill</th><th>Total billed</th><th>Unbilled</th><th>Unreceived</th></tr></thead><tbody>'+rows+'</tbody></table></div>'
    +'<p class="sub">Quantities are in units. Prior bills include unapproved invoices. Unreceived units do not confirm a shipment.</p>';
}

function resolutionPanel(i){
  const r=i.review, data=r?.resolution;
  if(!session.reviewer || !data)return '';
  const open=['ON_HOLD','NEEDS_EVIDENCE'].includes(r.state) && i.shipment!=='closed';
  const options=data.balances.filter(l=>l.effective<l.ordered).map(l=>'<option>'+escape(l.lineId)+'</option>').join('');
  const memory=data.memory;
  return '<section class="section resolution"><h3>Evidence Resolution</h3>'
    +'<p class="sub">Original records above remain unchanged. Verification is a reviewer attestation, not proof of authenticity. Only verified additional receipts count.</p>'
    +data.balances.map(l=>'<p>Line '+escape(l.lineId)+' · Original received '+(l.original??'unknown')+' · Effective received '+(l.effective??'unknown')+' / '+l.ordered+'</p>').join('')
    +data.items.map(e=>'<article><strong>'+escape(e.reference)+' · '+e.status+'</strong><p>'+escape(e.lineId)+' · '+e.quantity+' units · '+escape(e.description)+'</p>'
      +'<small>Submitted by '+escape(e.submittedBy)+' · '+e.submittedAt+'</small>'
      +(e.checkedBy?'<p>'+escape(e.checkedBy)+' · '+e.checkedAt+' · '+escape(e.reason)+' · '+escape(e.checks)+'</p>':'')
      +(open && e.status==='SUBMITTED'?'<form class="receipt" data-key="'+e.id+'"><label>Check findings<input name="reason" required maxlength="500"></label>'
        +'<label><input type="checkbox" name="confirm"> I checked the PO line, quantity and receiving record</label>'
        +'<button type="submit" value="verify" class="primary">Verify receipt</button><button value="reject" class="secondary">Reject receipt</button></form>':'')+'</article>').join('')
    +(open && options?'<form class="receipt"><label>PO line<select name="lineId">'+options+'</select></label><label>Additional units<input name="quantity" type="number" min="1" required></label>'
      +'<label>Receipt reference<input name="reference" placeholder="GRN-9001" required></label><label>Receipt description<input name="description" maxlength="500" required></label><button class="primary" value="submit">Submit evidence</button></form>'
      :'<p class="sub">New receipts require an open shortage and a shipment that is not closed.</p>')
    +(memory?'<p>Resolution memory · '+escape(memory.document)+' · '+memory.sync+'</p>'+(memory.sync!=='synced' && currentMode==='hindsight'?'<form class="receipt"><button class="secondary" value="sync">Retry resolution sync</button></form>':''):'')
    +'</section>';
}
function renderDetail() {
  const i=invoices.find(row=>row.id===activeId);
  if (!i) return;
  const result=comparisons.get(i.id), outcome=verified.get(i.id), events=traces.get(i.id) || [];
  const cells=(doc,ref,quantity,price)=>'<tr><td>'+doc+'</td><td>'+escape(ref)+'</td><td>'+quantity+'</td><td>'+price+'</td></tr>';
  detail.innerHTML='<div class="detail-head"><div><h2>'+i.id+'</h2><p class="meta">'+escape(i.vendor)+' · '+escape(i.lineResults ? i.po : i.sku)+' · Due '+escape(i.due)+'</p></div><span class="tag '+(i.flags.length&&!i.verified?'warning':'')+'">'+status(i)+'</span></div>'
    +'<section class="section"><div class="section-head"><h3>Three-way match</h3><span class="sub">'+escape(names[i.shipment])+'</span></div>'
    +(i.lineResults ? lineTable(i) : '<div class="table-wrap"><table><thead><tr><th>Document</th><th>Reference</th><th>Quantity</th><th>Unit price</th></tr></thead><tbody>'
    +cells('Purchase order',i.po,i.ordered,unitPrice(i.agreedPaise))+cells('Goods receipt',i.po ? 'GRN-'+i.po.slice(3) : 'Missing',i.received,'—')+cells('Supplier invoice',i.id,i.billed,unitPrice(i.billedPaise))
    +'</tbody></table></div>')+'</section>'+reviewPanel(i.review)+resolutionPanel(i)+'<section class="section"><div class="section-head"><h3>Memory impact</h3><button class="primary" id="investigate" '+(locked()?'disabled':'')+'>Run investigation</button></div>'
    +(result ? '<div class="compare">'+card('Current records only',result.baseline)+card(result.mode==='hindsight'?'With Hindsight':result.mode==='local'?'With local demo memory':'Memory unavailable',result.enhanced,'memory',result.records)+'</div>'
      +(result.baseline.hold && result.enhanced.hold ? '<p class="notice"><strong>'+(result.baseline.action!==result.enhanced.action?'First check changed':'Same first check')+' · Payment hold unchanged</strong></p>':'')
      +(result.override?'<p class="notice">Historical partial deliveries were recalled. The current closed shipment took precedence.</p>':'')
      +(result.mode==='unavailable'?'<p class="notice error">Live recall failed. Only current records were used.</p>':'')
      :'<p class="sub">Run both investigations against the same current records and compare the suggested next action.</p>')
    +'</section>'+(result ? evidenceView(result,outcome,events) : '')
    +'<section class="section"><div class="section-head"><h3>Verify outcome</h3></div>'
    +(locked()?'<p class="sub">Sign in to verify outcomes.</p>':outcome?.unverified?'<p>Unverified observation. Reviewer provenance is missing.</p>':i.verified?'<p class="sub">Verified outcome recorded.'+(outcome?' Case '+escape(outcome.caseId)+' · '+escape(outcome.reference)+' · Memory '+escape(outcome.sync)+'.':'')+'</p>'+(currentMode==='hindsight'?'<button class="secondary" id="retry">Check or retry memory sync</button>':'')
      :i.review?.resolution?.items.length?'<p>Resolution memory follows authorized approval.</p>':i.lineResults && i.flags.length?'<p class="notice">Manual review required. Resolve flagged lines before recording an invoice-wide outcome.</p>'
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
    if(button.id==='investigate') {
      const result=await post('/api/invoices/'+id+'/investigate');
      comparisons.set(id,result);
      if (result.review) invoices.find(i=>i.id===id).review=result.review;
      renderQueue();
    }
    else {const {record}=await post('/api/invoices/'+id+'/retry');updateVerification(id,record);message('Memory sync status: '+record.sync+'.');}
    await refreshTrace(id);renderDetail();
  }catch(error){message(error.message,true);button.disabled=false;}
});
// Enter while editing a reason must never trigger the first submit button (Approve).
detail.addEventListener('keydown',event=>{
  if (event.key==='Enter' && event.target.name==='reason') event.preventDefault();
});
detail.addEventListener('submit',async event=>{
  if(event.target.className==='receipt'){
    event.preventDefault();
    if(deciding || !event.submitter)return;
    const form=event.target, action=event.submitter.value;
    const row=invoices.find(i=>i.id===activeId);
    const body={action,version:row.review.version,...Object.fromEntries(new FormData(form))};
    if(action==='submit')body.quantity=Number(body.quantity);
    if(form.dataset.key){body.id=form.dataset.key;body.confirm=body.confirm==='on';}
    deciding=true;
    form.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{
      const path='/api/invoices/'+row.id+(action==='sync'?'/sync-resolution':'/evidence');
      row.review=(await post(path,body)).review;
      if(action==='sync')comparisons.clear();else comparisons.delete(row.id);
      message('Receipt review updated. No money transferred.');
      await refreshTrace(row.id);
    }catch(error){message(error.message,true);form.querySelectorAll('button').forEach(b=>b.disabled=false);return;}
    finally{deciding=false;}
    renderQueue();renderDetail();return;
  }
  if (event.target.id==='decision') {
    event.preventDefault();
    if (deciding || !event.submitter) return;
    const invoice=invoices.find(row=>row.id===activeId);
    const form=event.target,action=event.submitter.value;
    const reason=form.elements.reason.value.trim();
    if (action==='approve' && reason) {message('Clear the reason before approving, or select Reject or Request evidence.',true);notice.scrollIntoView({block:'nearest'});return;}
    if (action!=='approve' && !reason) {message('Enter a reason before rejecting or requesting evidence.',true);notice.scrollIntoView({block:'nearest'});return;}
    deciding=true;
    form.querySelectorAll('button').forEach(button=>button.disabled=true);
    const path='/api/invoices/'+invoice.id+'/review';
    try {
      const result=await post(path,{action,version:invoice.review.version,reason:action==='approve'?'':reason});
      invoice.review=result.review;
      if(result.review.resolution?.memory)comparisons.clear();
      message(invoice.id+' · '+states[invoice.review.state]+'. No money transferred.');
      await refreshTrace(invoice.id);
    } catch(error) {
      message(error.message,true);
      if (error.status===409) {
        try {invoice.review=(await request(path)).review;} catch {message('Reload to check the current review.',true);}
      }
    } finally {
      deciding=false;renderQueue();renderDetail();
      notice.scrollIntoView({block:'nearest'});
    }
    return;
  }
  if(event.target.id!=='verify')return;
  event.preventDefault();
  const id=activeId, button=event.target.querySelector('button');button.disabled=true;message('');
  try {
    const {record}=await post('/api/invoices/'+id+'/verify',Object.fromEntries(new FormData(event.target)));
    updateVerification(id,record);
    invoices.find(i=>i.id===id).review=(await request('/api/invoices/'+id+'/review')).review;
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
  ({invoices,mode:currentMode,session={}}=await request('/api/invoices'));
  renderSession();
  for(const i of invoices) if(i.verification) verified.set(i.id,{...i.verification,unverified:!i.verified});
  activeId=invoices[0]?.id;
  document.querySelector('#mode').textContent=currentMode==='hindsight'?'Hindsight configured':'Local demo mode';
  renderQueue();renderDetail();
  if(activeId){await refreshTrace(activeId);}
}catch(error){message(error.message,true);}
