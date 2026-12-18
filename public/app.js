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
    if(pdf.open)pdf.close();
    if(invoices.some(row=>row.pdf)){location.reload();throw Error('Sign in again.');}
    for (const row of invoices) if (row.review) delete row.review.history;
    traces.clear();
    renderSession();renderDetail();
  }
  if (!response.ok) throw Object.assign(new Error(body.error || 'Request failed.'), {status:response.status});
  return body;
}
const post = (path, body) => request(path,{method:'POST',headers:{'content-type':'application/json',...(session.csrf?{'x-csrf-token':session.csrf}:{})},body:body?JSON.stringify(body):undefined});
function renderSession() {
  document.querySelector('#pdf-open').disabled=!session.reviewer;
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
  return '<section id="review" class="section review" aria-label="Human review"><div class="section-head"><h3>Human review</h3>'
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
const search=document.querySelector('#search'), filter=document.querySelector('#filter');
search.addEventListener('input',renderQueue);
filter.addEventListener('change',renderQueue);
function renderQueue(){
  const rows=invoices.filter(i=>(!filter.value||i.review?.state===filter.value)&&
    [i.vendor,i.id,i.po].join(' ').toLowerCase().includes((search.value||'').trim().toLowerCase()));
  document.querySelector('#count').textContent=rows.length+' / '+invoices.length;
  queue.innerHTML=rows.map(i=>'<button class="invoice" data-id="'+i.id+'" aria-pressed="'+(activeId===i.id)+'"><strong>'+i.id+'<span>View →</span></strong><small>'+escape(i.vendor)+' · '+escape(i.po)+'</small>'
    +'<small>'+(i.review?.match==='EXACT_MATCH'?'Exact match':'Mismatch')+' · '+(i.review?.paymentHold?'Payment held':'Eligible')+'</small>'
    +'<span class="tag '+(i.review?.paymentHold?'warning':'')+'">'+escape(states[i.review?.state]||status(i))+'</span></button>').join('')||'<p class="sub">No invoices found. Clear the filters or import a record.</p>';
  const count=state=>invoices.filter(i=>i.review?.state===state).length;
  const attention=count('PENDING_REVIEW')+count('ON_HOLD')+count('NEEDS_EVIDENCE');
  document.querySelector('#summary').innerHTML=[['Total invoices',invoices.length],['Needs attention',attention],
    ['Payment held',invoices.filter(i=>i.review?.paymentHold).length],['Approved',count('APPROVED')]]
    .map(([label,n])=>'<div class="metric">'+label+'<strong>'+n+'</strong></div>').join('');
  // Original flags remain available after a reviewer reconciles a receipt.
  const categories=new Map();
  for(const invoice of invoices){
    for(const code of new Set(invoice.flags.map(f=>f.code))){
      categories.set(code,(categories.get(code)||0)+1);
    }
  }
  document.querySelector('#categories').textContent='At intake · '+([...categories]
    .map(([code,n])=>(lineLabels[code]||labels[code]||code)+' ('+n+')').join(' · ')||'No discrepancies');
}
function overview(i){
  const r=i.review;
  if(!r)return '';
  const exact=r.match==='EXACT_MATCH';
  const rows=i.lineResults||[i];
  const units=rows.map(l=>{
    const balance=r.resolution?.balances.find(b=>b.lineId===(l.lineId||i.sku));
    const effective=balance?balance.effective:l.received;
    return '<tr><th scope="row">'+escape(l.lineId||i.sku)+'</th>'+[l.ordered,l.received,effective==null?null:effective-l.received,effective,l.billed].map(n=>'<td>'+(n??'—')+'</td>').join('')+'</tr>';
  }).join('');
  const gap=i.billed-(r.resolution?.balances[0]?.effective??i.received);
  const issue=exact?'Quantities and prices match.':i.lineResults?'Check the flagged lines individually.':gap>0?gap+' units have not been confirmed as received.':status({...i,review:null,verified:false})+'.';
  const next=locked()?'Sign in for review.':!r.actions.length?r.reason:exact && r.actions.includes('approve')?'Review the match before approving.':i.shipment==='closed'?'Check corrected records with the vendor.':r.state==='NEEDS_EVIDENCE'?'Check the receipt evidence below.':comparisons.get(i.id)?.enhanced.action||'Run the investigation to choose the first check.';
  return '<div class="facts"><span>Matching <b>'+(exact?'Exact match':'Review required')+'</b></span><span>Review decision <b>'+states[r.state]+'</b></span><span>Payment eligibility <b>'+(r.simulatedEligible?'Eligible (simulation)':'Blocked')+'</b></span><span>Execution <b>'+r.execution+'</b></span></div>'
    +'<p class="brief '+(exact?'ok':'')+'"><strong>'+escape(issue)+'</strong> '+escape(next)+'</p><div class="table-wrap"><table class="balances"><thead><tr><th>Line</th><th>Ordered</th><th>Original</th><th>Verified +</th><th>Effective</th><th>Invoiced</th></tr></thead><tbody>'+units+'</tbody></table></div>';
}
const shortId=id=>escape(id?.startsWith('RES-')?id.slice(0,12)+'…':id);
function card(title, result, kind='', records=[]) {
  return '<article class="result '+kind+'"><h3>'+title+'</h3><p><strong>'+escape(result.cause)+'</strong></p><p>'+escape(result.action)+'</p><p class="sub">'+escape(result.evidence)+'</p><p><span class="tag '+(result.hold?'warning':'')+'">'+(result.hold?'Payment on hold':'Exact match')+'</span></p>'
      +(records.length?'<p class="notice">Verified cases used: '+records.map(c=>shortId(c.caseId)+' ('+escape(c.reference)+')').join(', ')+'</p>':'')
      +'</article>';
}
const syncLabel=s=>({local:'LOCAL · Stored here',pending:'PENDING SYNC · Retry available',synced:'SYNCED · Saved in Hindsight',failed:'FAILED · Retry required'}[s]||'Unknown');
function evidenceView(result, outcome, events) {
  const latest = events.find(e=>e.event==='investigation.complete');
  const heading = '<div class="section-head"><h3 id="evidence-title">Investigation Evidence</h3>'
    +(latest ? '<a href="#decision-trace">Decision trace · '+escape(latest.happenedAt.slice(11,19))+' UTC</a>' : '')+'</div>';
  const verifiedCase = outcome?.unverified ? '<p>Unverified local observation · '+escape(outcome.caseId)+'</p>' : outcome ? '<p class="case-ref">Verified case · '+escape(outcome.caseId)
    +' · '+escape(outcome.reference)+' · Memory '+syncLabel(outcome.sync)+'</p>' : '';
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
    return '<li><strong>Observation · '+shortId(o.caseId)+' ('+escape(o.reference)+')</strong> · '+escape(o.label)
      +' · '+escape(o.status)+' · Expiry '+escape(String(o.expiresAt??'Unknown').slice(0,10))+' UTC<p>'+reason+'</p>'
      +(o.trust?'<p><strong class="tag '+(o.trust==='VERIFIED'?'':'warning')+'">'+escape(o.trust)+' · '+(used?'Changed first check':'Did not influence recommendation')+'</strong> · '+escape(o.retrieved)
        +' · '+escape(o.reason.replace(/RES-[a-f0-9-]{30,}/gi,id=>id.slice(0,12)+'…'))+'</p><small>'+escape(o.invoiceId)+' · '+escape(o.po)+' · '+escape(o.lines.join(', '))
        +' · '+escape(o.decision || 'No reviewer decision')+' · Verified at '+escape(o.decision?o.verifiedAt:'unknown')
        +' · Created '+escape(o.createdAt)+' · v'+o.version+' · Sync '+syncLabel(o.sync)+'</small>':'')+'</li>';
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
    const reviewed=invoice.pdf?.items.find(item=>item.lineId===l.lineId);
    return '<tr><th scope="row">'+escape(l.sku)+' · '+escape(l.lineId)
      +(reviewed?'<br><small>'+escape(reviewed.description)+'</small>':'')+'</th>'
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
  if(!session.reviewer || !data)return '<section id="receipts" class="section"><h3>Evidence resolution</h3>Sign in as a reviewer to inspect receipts.</section>';
  const open=['ON_HOLD','NEEDS_EVIDENCE'].includes(r.state) && i.shipment!=='closed';
  const options=data.balances.filter(l=>l.effective<l.ordered).map(l=>'<option>'+escape(l.lineId)+'</option>').join('');
  const memory=data.memory;
  return '<section id="receipts" class="section resolution"><h3>Evidence Resolution</h3><p class="steps">1 Submit receipt　 2 Verify or reject　 3 Recalculate automatically　 4 Review for approval</p>'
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
    +(memory?'<p>Resolution memory · '+escape(memory.document.slice(0,12))+'… · '+syncLabel(memory.sync)+'</p>'+(memory.sync!=='synced' && currentMode==='hindsight'?'<form class="receipt"><button class="secondary" value="sync">Retry resolution sync</button></form>':''):'')
    +'</section>';
}
let aiProvider, aiAvailable=false, aiBusy=false;
function insightPanel(i){
  return '<details id="insights" class="section"><summary>Recurring insights · '+escape(i.vendor)+'</summary>'
    +'<p class="sub">Historical insight — advisory only. Synthetic demo · Last 90 days</p>'
    +'<p>Current records determine matching. Verified history supplies the counts. Reflect interprets the cited cases only.</p>'
    +'<button class="secondary" id="reflect" '+(session.reviewer?'':'disabled')+'>Refresh insights</button>'
    +'<div role="status" id="insight-result">'+(session.reviewer?'Check for repeated outcomes across other invoices.':'Sign in to inspect verified patterns.')+'</div></details>';
}
async function refreshInsights(button){
  const row=invoices.find(i=>i.id===activeId);
  if(button.disabled||!session.reviewer)return;
  const output=detail.querySelector('#insight-result');
  output.textContent='Checking local provenance and Hindsight sources…';
  button.disabled=true;
  try{
    const data=await post('/api/invoices/'+row.id+'/insights',{version:row.review.version});
    const cards=data.patterns.map(p=>'<article class="pattern"><span class="tag">VERIFIED · Informational</span>'
      +'<h4>'+escape(p.category)+' · '+p.count+' verified invoices</h4>'
      +'<small>'+escape(p.id)+' · '+escape(p.vendorId)+' · '+escape(p.since.slice(0,10))+' to '+escape(p.until.slice(0,10))+' UTC</small>'
      +'<ul>'+p.sources.map(s=>'<li>'+escape(s.invoiceId)+' · '+escape(s.caseId)+' · '+escape(s.po)+' · '+escape(s.lines.join(', '))+'</li>').join('')+'</ul>'
      +'<strong>Hindsight Reflect</strong><p>'+(data.reflection?escape(data.reflection.summary)+'<br>Sources · '+data.reflection.cases.map(escape).join(', '):
        'Reflect unavailable or insufficient synced sources. Only local counts are shown.')+'</p></article>').join('');
    output.innerHTML=(cards||'<p>No recurring pattern. At least two independent verified cases must agree.</p>')
      +(data.excluded.length?'<p class="sub">Excluded · '+data.excluded.map(e=>escape(e.caseId)+' ('+escape(e.trust)+')').join(', ')+'</p>':'')
      +'<small>Last refreshed · '+escape(new Date(data.refreshedAt).toLocaleString())+'</small>';
  }catch(error){output.textContent=error.message+' Retry after refreshing the workspace.';}
  finally{button.disabled=false;}
}
function advisory(i){
  return '<section id="ai" class="section advisory"><div class="section-head"><h3>AI Investigation · '+escape(i.id)+'</h3><span class="tag">Advisory only · '+(aiProvider==='gemini'?'Gemini':aiProvider==='openai'?'OpenAI':'Unavailable')+'</span></div>'
    +'<button id="ask-ai" class="secondary" '+(!aiAvailable||!session.reviewer||aiBusy?'disabled':'')+'>Investigate with AI</button>'
    +'<p class="sub" role="status" id="ai-result">'+(!aiAvailable?'AI unavailable. Check the server provider, key and model. Use Run investigation above.':!session.reviewer?'Sign in for AI assistance.':'Optional · Sends scoped synthetic facts to the configured provider.')+'</p></section>';
}
async function askAI(){
  const i=invoices.find(row=>row.id===activeId);
  if(!session.reviewer||aiBusy||!aiAvailable)return;
  const version=i.review.version;
  const output=detail.querySelector('#ai-result');
  aiBusy=true;
  detail.querySelector('#ask-ai').disabled=true;
  output.textContent='Checking invoice records…';
  try{
    const result=await post('/api/invoices/'+i.id+'/ai',{version});
    if(activeId!==i.id || version!==i.review.version)return;
    output.textContent=['AI explanation · '+result.summary,'Next check · '+result.recommendedAction,
      'Record references · '+result.supportingReferences.join(', '),'Trusted memory used · '+(result.memoryUsed.join(', ')||'None'),
      'Tools · '+result.tools.join(', '),...result.limitations].join('\n');
  }catch(error){output.textContent=error.message;}
  finally{
    aiBusy=false;
    const button=detail.querySelector('#ask-ai');
    if(button && session.reviewer)button.disabled=false;
  }
}
function renderDetail() {
  const i=invoices.find(row=>row.id===activeId);
  if (!i) return;
  const result=comparisons.get(i.id), outcome=verified.get(i.id), events=traces.get(i.id) || [];
  const cells=(doc,ref,quantity,price)=>'<tr><td>'+doc+'</td><td>'+escape(ref)+'</td><td>'+quantity+'</td><td>'+price+'</td></tr>';
  detail.innerHTML='<div class="detail-head"><div><h2>'+i.id+'</h2><p class="meta">'+escape(i.vendor)+' · '+escape(i.lineResults ? i.po : i.sku)+' · Due '+escape(i.due)+'</p></div><span class="tag '+(i.flags.length&&!i.verified?'warning':'')+'">'+status(i)+'</span></div>'+overview(i)
    +'<details class="section" '+(i.lineResults?'open':'')+'><summary>Original documents</summary><div class="section-head"><h3>Three-way match</h3><span class="sub">'+escape(names[i.shipment])+'</span></div>'
    +(i.lineResults ? lineTable(i) : '<div class="table-wrap"><table><thead><tr><th>Document</th><th>Reference</th><th>Quantity</th><th>Unit price</th></tr></thead><tbody>'
    +cells('Purchase order',i.po,i.ordered,unitPrice(i.agreedPaise))+cells('Goods receipt',i.po ? 'GRN-'+i.po.slice(3) : 'Missing',i.received,'—')+cells('Supplier invoice',i.id,i.billed,unitPrice(i.billedPaise))
    +'</tbody></table></div>')+'</details><section id="investigations" class="section"><div class="section-head"><h3>Investigation</h3><button class="primary" id="investigate" '+(locked()?'disabled':'')+'>Run investigation</button></div>'
    +(result ? '<div class="compare">'+card('Current records only',result.baseline)+card(result.mode==='hindsight'?'With Hindsight':result.mode==='local'?'With local demo memory':'Memory unavailable',result.enhanced,'memory',result.records)+'</div>'
      +(result.baseline.hold && result.enhanced.hold ? '<p class="notice"><strong>'+(result.baseline.action!==result.enhanced.action?'First check changed':'Same first check')+' · Payment hold unchanged</strong></p>':'')
      +(result.override?'<p class="notice">Historical partial deliveries were recalled. The current closed shipment took precedence.</p>':'')
      +(result.mode==='unavailable'?'<p class="notice error">Live recall failed. Only current records were used.</p>':'')
      :'<p class="sub">Run both investigations against the same current records and compare the suggested next action.</p>')
    +'</section><div id="memory">'+(result ? evidenceView(result,outcome,events) : '<p class="sub">Memory insights will appear after investigation.</p>')+'</div>'+insightPanel(i)+advisory(i)+reviewPanel(i.review)+resolutionPanel(i)
    +'<section class="section"><div class="section-head"><h3>Verify outcome</h3></div>'
    +(locked()?'<p class="sub">Sign in to verify outcomes.</p>':outcome?.unverified?'<p>Unverified observation. Reviewer provenance is missing.</p>':i.verified?'<p class="sub">Verified outcome recorded.'+(outcome?' Case '+escape(outcome.caseId)+' · '+escape(outcome.reference)+' · Memory '+escape(outcome.sync)+'.':'')+'</p>'+(currentMode==='hindsight'?'<button class="secondary" id="retry">Check or retry memory sync</button>':'')
      :i.review?.resolution?.items.length?'<p>Resolution memory follows authorized approval.</p>':i.lineResults && i.flags.length?'<p class="notice">Manual review required. Resolve flagged lines before recording an invoice-wide outcome.</p>'
      :i.flags.some(f=>f.code==='PARTIAL_INVOICE')?'<p class="notice">Manual review required. Check prior invoices and billing terms before recording an outcome.</p>'
      :i.flags.length?'<form id="verify"><label>Verified cause<select name="outcome" required>'
        +(i.shipment==='confirmed'&&i.flags.some(f=>f.code==='QUANTITY_MISMATCH')?'<option value="partial_delivery">Partial delivery confirmed</option>':'')
        +(i.shipment==='closed'?'<option value="billing_error">Invoice discrepancy confirmed</option>':'')
        +'<option value="receipt_error">Goods receipt correction confirmed</option></select></label><label>Evidence reference<input name="reference" placeholder="e.g. SHIP-2180" minlength="5" maxlength="80" required></label><button class="secondary">Record verified outcome</button></form>':'<p class="sub">An outcome is only required for exceptions.</p>')
    +'</section><details id="decision-trace" '+(events.length?'open':'')+'><summary>Audit history · Decision trace</summary><ul class="events">'+traceItems(events)+'</ul></details>';
}
function traceItems(events) {
  if(!events.length)return '<li>No activity recorded yet.</li>';
  return [...events].reverse().map(e=>{
    let d={};try{d=JSON.parse(e.detail)||{};}catch{}
    const title={'pdf.confirmed':'PDF confirmed by reviewer','receipt.SUBMITTED':'Receipt submitted','receipt.VERIFIED':'Receipt verified','receipt.REJECTED':'Receipt rejected',
      'receipt.reconciled':'Matching recalculated','review.decision':{approve:'Invoice approved for simulation',request_evidence:'Evidence requested',reject:'Invoice rejected'}[d.action],
      'receipt.sync':'Memory sync updated','receipt.queued':'Resolution saved','memory.sync':'Outcome sync updated',
      'investigation.complete':'Investigation completed','intake.imported':'Invoice imported','intake.duplicate':'Duplicate blocked','outcome.verified':'Outcome recorded'}[e.event];
    return '<li><time>'+escape(new Date(e.happenedAt).toLocaleString())+'</time> '+escape(title||e.event)
      +'<details><summary>Technical details</summary><pre>'+escape(e.detail)+'</pre></details></li>';
  }).join('');
}
async function refreshTrace(id) {
  const data=await request('/api/invoices/'+id+'/audit');
  traces.set(id,data.events);
  if(id===activeId) {
    const panel=detail.querySelector('#decision-trace');
    panel.querySelector('.events').innerHTML=traceItems(data.events);
    panel.open=data.events.length>0;
  }
}
queue.addEventListener('click',async event=>{
  const btn=event.target.closest('button[data-id]');
  if (!btn) return;
  activeId=btn.dataset.id; message(''); renderQueue(); renderDetail();detail.focus();detail.scrollIntoView({block:'start'});
  try{await refreshTrace(activeId);}catch(error){message(error.message,true);}
});
detail.addEventListener('click',async event=>{
  if(event.target.id==='reflect')return refreshInsights(event.target);
  if(event.target.id==='ask-ai')return askAI();
  if(event.target.closest('a[href="#decision-trace"]')) detail.querySelector('#decision-trace').open=true;
  if (!['investigate','retry'].includes(event.target.id)) return;
  const id=activeId, button=event.target;button.disabled=true;message('');button.textContent='Checking records…';
  try {
    if(button.id==='investigate') {
      const result=await post('/api/invoices/'+id+'/investigate');
      comparisons.set(id,result);
      if (result.review) invoices.find(i=>i.id===id).review=result.review;
      renderQueue();
    }
    else {const {record}=await post('/api/invoices/'+id+'/retry');updateVerification(id,record);message('Memory sync status: '+record.sync+'.');}
    await refreshTrace(id);renderDetail();
  }catch(error){message(error.message+' Try again.',true);button.disabled=false;button.textContent=button.id==='investigate'?'Run investigation':'Retry';}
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
const pdf=document.querySelector('#pdf'), picker=document.querySelector('#pdf-file');
const preview=document.querySelector('#pdf-preview'), pdfStatus=document.querySelector('#pdf-status');
let draft, pdfBusy=false;
const headers={id:'Invoice number',vendor:'Vendor',po:'Purchase order',date:'Invoice date',total:'Invoice total (INR)'};
const columns={lineId:'PO line',sku:'Item ID',description:'Description',quantity:'Quantity',unit:'Unit INR',amount:'Total INR'};
function pdfMessage(text,error=false){
  pdfStatus.className=error?'notice error':'notice';
  pdfStatus.textContent=text;
}
function reading(busy){
  pdfBusy=busy;
  picker.disabled=busy;
  pdf.querySelector('progress').hidden=!busy;
  pdf.querySelectorAll('button,input').forEach(el=>el.disabled=busy);
}
function drawPreview(data){
  const field=(key,label,value)=>'<label>'+label+'<input required name="'+key+'" value="'+escape(value)+'" placeholder="Required"></label>';
  preview.innerHTML='<div class="pdf-head">'+Object.entries(headers).map(([k,l])=>field(k,l,data[k])).join('')+'</div>'
    +'<h3>Invoice lines</h3><div class="table-wrap"><table><thead><tr>'+Object.values(columns).map(l=>'<th>'+l+'</th>').join('')+'</tr></thead><tbody>'
    +data.items.map((item,n)=>'<tr>'+Object.entries(columns).map(([k,l])=>'<td>'+field(n+'-'+k,l+' · '+(n+1),item[k])+'</td>').join('')+'</tr>').join('')
    +'</tbody></table></div><p class="sub">Check every field against the PDF. Order and receipt data come from existing records. Import keeps payment blocked.</p>'
    +'<label class="attest"><input type="checkbox" required name="confirm"> I checked the invoice and all line amounts.</label>'
    +'<button class="primary">Confirm Import</button>';
  preview.hidden=false;
  pdfMessage(preview.querySelector('input:not([type=checkbox]):placeholder-shown')?'Complete the missing fields.':'Review the extracted values before confirming.');
}
document.querySelector('#pdf-open').addEventListener('click',()=>{
  picker.value='';preview.innerHTML='';preview.hidden=true;draft=null;
  pdfMessage('Upload a PDF to preview it. No invoice has been saved.');
  pdf.showModal();picker.focus();
});
document.querySelector('#pdf-close').addEventListener('click',()=>pdf.close());
pdf.addEventListener('cancel',e=>{if(pdfBusy)e.preventDefault();});
picker.addEventListener('change',async()=>{
  const file=picker.files[0];
  if(!file||pdfBusy)return;
  preview.hidden=true;preview.innerHTML='';draft=null;
  reading(true);pdfMessage('Uploading and extracting invoice fields…');
  try{
    if(file.type!=='application/pdf'||file.size>2097152)throw Error('Choose a PDF up to 2 MiB.');
    if(await file.slice(0,5).text()!=='%PDF-')throw Error('Invalid PDF signature.');
    const result=await request('/api/pdf/preview',{method:'POST',headers:{'content-type':'application/pdf','x-csrf-token':session.csrf},body:file});
    draft=result.draft;
    drawPreview(result.data);
  }catch(error){pdfMessage(error.message,true);}
  finally{reading(false);if(!draft)picker.value='';}
});
preview.addEventListener('input',e=>{
  if(e.target.name!=='confirm')preview.elements.confirm.checked=false;
});
preview.addEventListener('submit',async e=>{
  e.preventDefault();
  if(pdfBusy||!draft||!preview.elements.confirm.checked)return;
  const values=new FormData(preview);
  const read=(fields,prefix='')=>Object.fromEntries(Object.keys(fields).map(k=>[k,values.get(prefix+k)]));
  const data={...read(headers),items:Array.from(preview.querySelectorAll('tbody tr'),(_,n)=>read(columns,n+'-'))};
  reading(true);pdfMessage('Validating corrected fields…');
  try{
    const {invoice}=await post('/api/pdf/confirm',{draft,confirmed:true,data});
    draft=null;pdf.close();invoices.push(invoice);activeId=invoice.id;
    search.value='';filter.value='';renderQueue();renderDetail();
    message('Imported '+invoice.id+'. Payment remains blocked.');
    notice.querySelector('p').insertAdjacentHTML('beforeend',' <a href="#detail">View imported invoice</a>');
    notice.scrollIntoView({block:'nearest'});
    await refreshTrace(invoice.id).catch(()=>message('Imported. Reload to view history.',true));
  }catch(error){pdfMessage(error.message,true);pdfStatus.scrollIntoView({block:'nearest'});}
  finally{reading(false);}
});

document.querySelector('nav').addEventListener('click',e=>{
  if(e.target.closest('a')?.hash==='#insights')detail.querySelector('#insights').open=true;
  if(e.target.closest('a')?.hash==='#decision-trace')detail.querySelector('#decision-trace').open=true;
});
try {
  ({invoices,aiProvider,aiAvailable=false,mode:currentMode,session={}}=await request('/api/invoices'));
  renderSession();
  for(const i of invoices) if(i.verification) verified.set(i.id,{...i.verification,unverified:!i.verified});
  activeId=invoices[0]?.id;
  document.querySelector('#mode').textContent=currentMode==='hindsight'?'Hindsight configured':'Local demo mode';
  renderQueue();renderDetail();
  if(activeId){await refreshTrace(activeId);}
}catch(error){message(error.message,true);detail.innerHTML='<p>Workspace unavailable. <a href="/">Reload records</a></p>';}
