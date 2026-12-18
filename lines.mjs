// Structured imports use a complete PO, invoice lines and identified GRN rows.
// Inputs are whitelisted. In particular, callers cannot set prior billing or holds.
export class LineError extends Error {}
const identifier = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 80;
const amount = value => Number.isSafeInteger(value) && value >= 0;

export function lineInput(input) {
  const result = {};
  for (const [name, fields] of Object.entries({
    poLines:['ordered','agreedPaise'], lines:['billed','billedPaise'], receipts:['received']
  })) {
    const rows = name === 'receipts' && input[name] === undefined ? [] : input[name];
    if (!Array.isArray(rows) || (name === 'lines' && !rows.length))
      throw new LineError('INVALID_LINE: Supply PO lines and at least one invoice line.');
    const seen = new Set();
    result[name] = rows.map((row,index)=>{
      const receipt = name === 'receipts';
      if (!identifier(row?.lineId) || !identifier(row.sku) ||
          (receipt && !identifier(row.receiptId)) || fields.some(key=>!amount(row[key])) ||
          (!receipt && seen.has(row.lineId))) {
        throw new LineError('INVALID_LINE: Check '+name+' row '+(index+1)+' for missing or repeated identifiers and invalid quantities or prices.');
      }
      seen.add(row.lineId);
      const keys = ['lineId','sku',...fields];
      if (receipt) keys.push('receiptId');
      return Object.fromEntries(keys.map(key=>[key,row[key]]));
    });
  }
  return result;
}

function total(rows,key) {
  const value = rows.reduce((sum,row)=>sum+row[key],0);
  if (!amount(value)) throw new LineError('INVALID_LINE: Cumulative quantity exceeds the safe integer range.');
  return value;
}
const indexById = rows => new Map(rows.map(row=>[row.lineId,row]));
const priority = ['INVALID_LINE','MISSING_PO_LINE','OVERBILLING','PRICE_MISMATCH','QUANTITY_MISMATCH',
  'MISSING_RECEIPT','MISSING_INVOICE_LINE','PARTIAL_INVOICE','EXCESS_RECEIPT','PARTIAL_RECEIPT'];

// History is restricted to earlier imports, never fixtures, later invoices or recalled cases.
export function matchLines(invoice, earlier = []) {
  const history = [...new Map(earlier.filter(i=>i.vendorId===invoice.vendorId && i.po===invoice.po &&
    i.id!==invoice.id).map(i=>[i.id,i])).values()];
  const orders = indexById(invoice.poLines);
  const billedLines = indexById(invoice.lines);
  const receipts = invoice.receipts;
  for (const earlier of history) {
    if (earlier.poLines.length !== orders.size || earlier.poLines.some(l=>!orders.has(l.lineId)))
      throw new LineError('INVALID_LINE: Supply the same complete PO line identifiers for repeat invoices.');
  }
  const ids = new Set([...orders.keys(),...billedLines.keys(),...receipts.map(r=>r.lineId)]);
  const lineResults = [];
  for (const lineId of ids) {
    const order = orders.get(lineId), bill = billedLines.get(lineId);
    const sku = order?.sku ?? bill?.sku ?? receipts.find(r=>r.lineId===lineId).sku;
    const reasons = new Map();
    const flag = (code,text)=>reasons.set(code,text);
    if (!order && bill) flag('MISSING_PO_LINE','No purchase order line for this item.');
    if (bill && bill.sku!==sku) flag('INVALID_LINE','Invoice SKU '+bill.sku+' differs from the ordered SKU.');
    if (order && !bill) flag('MISSING_INVOICE_LINE','This order line is absent from the current invoice.');

    const prior = [];
    const grns = new Map();
    const repeated = new Set();
    const conflicts = new Set();
    for (const source of [...history,invoice]) {
      const previous = source.poLines.find(l=>l.lineId===lineId);
      const charge = source.lines.find(l=>l.lineId===lineId);
      const deliveries = source.receipts.filter(l=>l.lineId===lineId);
      if (source!==invoice) {
        if (!previous && !charge && !deliveries.length) continue;
        if (!previous || !order || previous.sku!==sku || previous.ordered!==order.ordered ||
            previous.agreedPaise!==order.agreedPaise || (charge && charge.sku!==sku)) {
          flag('INVALID_LINE','Earlier PO or invoice details conflict. Reconcile line references.');
          continue;
        }
        if (charge) prior.push(charge);
      }
      for (const row of deliveries) {
        if (!order || row.sku!==sku) {
          flag('INVALID_LINE','Unmatched receipt '+row.receiptId+' for '+row.sku+'.');
          continue;
        }
        const existing = grns.get(row.receiptId);
        if (existing) {
          repeated.add(row.receiptId);
          if (existing.received!==row.received) conflicts.add(row.receiptId);
        } else grns.set(row.receiptId,row);
      }
    }
    const ordered = order?.ordered ?? null;
    if (conflicts.size) flag('INVALID_LINE','Conflicting quantities for receipt '+[...conflicts].sort().join(', ')+'. Verify the original.');
    const received = grns.size && !conflicts.size ? total([...grns.values()],'received') : null;
    const previouslyInvoiced = total(prior,'billed');
    const billed = bill?.billed ?? 0;
    const cumulativeBilled = total([...prior,{billed}],'billed');
    const outstandingDelivery = received===null ? null : Math.max(0,ordered-received);
    const remainingUninvoiced = order ? Math.max(0,ordered-cumulativeBilled) : null;
    const priceDeltaPaise = order && bill ? bill.billedPaise-order.agreedPaise : null;
    if (order) {
      if (cumulativeBilled>ordered) flag('OVERBILLING','Cumulative billing exceeds the order by '+(cumulativeBilled-ordered)+' units.');
      if (priceDeltaPaise) flag('PRICE_MISMATCH','Unit price differs by '+priceDeltaPaise+' paise.');
      if (!grns.size) flag('MISSING_RECEIPT','No matching goods receipt. Verify with receiving.');
      if (received!==null) {
        if (cumulativeBilled>received) flag('QUANTITY_MISMATCH','Billing exceeds receipts by '+(cumulativeBilled-received)+' units.');
        if (received>ordered) flag('EXCESS_RECEIPT','Receipts exceed the order by '+(received-ordered)+' units.');
        if (outstandingDelivery) flag('PARTIAL_RECEIPT',outstandingDelivery+' ordered units unreceived. '+
          (invoice.shipment==='closed'?'Shipment closed. Request corrected records.':
           invoice.shipment==='confirmed'?'Outstanding shipment confirmed.':'Shipment needs verification.'));
      }
      if (bill && (prior.length || billed < (received ?? ordered))) {
        flag('PARTIAL_INVOICE',cumulativeBilled===ordered
          ? 'Cumulative billing covers the order. Check earlier invoices and billing terms.'
          : 'Review billing terms and earlier invoices.');
      }
    }
    const codes = priority.filter(code=>reasons.has(code));
    const classification = codes[0] ?? 'EXACT_MATCH';
    lineResults.push({lineId,sku,ordered,received,previouslyInvoiced,billed,cumulativeBilled,
      outstandingDelivery,remainingUninvoiced,agreedPaise:order?.agreedPaise ?? null,
      billedPaise:bill?.billedPaise ?? null,priceDeltaPaise,
      amountDeltaPaise:priceDeltaPaise===null ? null : String(BigInt(priceDeltaPaise)*BigInt(billed)),
      receiptIds:[...grns.keys()].sort(), repeatedReceiptIds:[...repeated].sort(),
      classification,codes,explanation:codes.map(code=>reasons.get(code)).join(' ') || 'Quantities and unit price match.'});
  }
  const flags = priority.flatMap(code=>lineResults.filter(l=>l.codes.includes(code)).map(l=>({code,lineId:l.lineId})));
  return {lineResults,flags,matchStatus:flags.length?'REVIEW_REQUIRED':'EXACT_MATCH'};
}

export function lineChecks(invoice, used) {
  const sorted = [...invoice.lineResults].sort((a,b)=>Number(!a.codes.length)-Number(!b.codes.length));
  const checks = sorted.map(line=>({
    cause:line.sku+' · '+line.lineId, check:'Compare order, receipts and billing',
    record:invoice.po+' · '+(line.receiptIds.join(', ') || 'No matched receipt')+' · '+invoice.id,
    finding:line.explanation, action:line.codes.length?'Review this discrepancy before payment.':'No line correction needed.'
  }));
  if (used.length) checks.unshift({cause:'Possible split delivery',check:'Check shipment status',
    record:invoice.po+' · confirmation pending',finding:'Needs verification',
    action:'Ask receiving to verify the outstanding shipment first.'});
  return checks;
}

export function lineDecision(invoice, records) {
  const hold = invoice.flags.length>0;
  const shortage = invoice.flags.some(f=>f.code==='QUANTITY_MISMATCH');
  const closed = shortage && invoice.shipment==='closed';
  const useHistory = invoice.flags[0]?.code==='QUANTITY_MISMATCH' && invoice.shipment==='pending_confirmation';
  const used = useHistory ? records.filter(r=>r.outcome==='partial_delivery').map(r=>r.caseId) : [];
  const count = invoice.lineResults.filter(line=>line.codes.length).length;
  return {hold,used,cause:hold?'Review required':'Matching documents',
    action:!hold?'Send for authorized review':closed?'Request a corrected invoice or updated receipt evidence':
      used.length?'Ask receiving to verify the outstanding shipment first':'Review flagged lines with procurement and receiving',
    evidence:!hold?'All lines match.':count+' of '+invoice.lineResults.length+' lines require review.'+
      (closed?' The current shipment is closed.':used.length?' Current shipment confirmation is pending.':'')};
}
