export const fixtures = [
  {id:'INV-1041', vendor:'Orion Office Systems', vendorId:'orion', po:'PO-2180', sku:'LAP-14', ordered:100, received:80, billed:100, agreedPaise:3000000, billedPaise:3000000, shipment:'confirmed', due:'2026-12-22'},
  {id:'INV-1082', vendor:'Orion Office Systems', vendorId:'orion', po:'PO-2217', sku:'LAP-14', ordered:60, received:45, billed:60, agreedPaise:3000000, billedPaise:3000000, shipment:'pending_confirmation', due:'2026-12-24'},
  {id:'INV-1120', vendor:'Orion Office Systems', vendorId:'orion', po:'PO-2234', sku:'LAP-14', ordered:40, received:25, billed:40, agreedPaise:3000000, billedPaise:3000000, shipment:'closed', due:'2026-12-28'},
  {id:'INV-1124', vendor:'Atlas Components', vendorId:'atlas', po:'PO-2238', sku:'HUB-08', ordered:50, received:50, billed:50, agreedPaise:50000, billedPaise:55000, shipment:'closed', due:'2026-12-29'},
  {id:'INV-1125', vendor:'Atlas Components', vendorId:'atlas', po:'PO-2239', sku:'HUB-08', ordered:25, received:25, billed:25, agreedPaise:50000, billedPaise:50000, shipment:'closed', due:'2026-12-30'}
];
export const outcomes = {
  partial_delivery: {label:'Partial delivery verified', action:'Confirm the remaining shipment', statuses:['confirmed']},
  billing_error: {label:'Invoice discrepancy verified', action:'Request a corrected invoice', statuses:['closed']},
  receipt_error: {label:'Goods receipt correction verified', action:'Check the receiving record', statuses:['pending_confirmation','confirmed','closed']}
};
export function validate(invoice) {
  const flags = [];
  if (invoice.billed > invoice.received) flags.push({code:'QUANTITY_MISMATCH', expected:invoice.received, actual:invoice.billed});
  if (invoice.billed > invoice.ordered) flags.push({code:'EXCEEDS_ORDER', expected:invoice.ordered, actual:invoice.billed});
  if (invoice.billedPaise !== invoice.agreedPaise) flags.push({code:'PRICE_MISMATCH', expected:invoice.agreedPaise, actual:invoice.billedPaise});
  if (invoice.billed < invoice.received) flags.push({code:'PARTIAL_INVOICE',expected:invoice.received,actual:invoice.billed});
  return flags;
}
export function quantityChecks(invoice, used = []) {
  const {id,po,received,billed,ordered,shipment} = invoice;
  const needs = 'Needs verification';
  const checks = [];
  const shortage = Number.isSafeInteger(received) && billed > received;
  const aboveOrder = Number.isSafeInteger(ordered) && billed > ordered;
  if (invoice.agreedPaise !== invoice.billedPaise) {
    const price = value => Number.isSafeInteger(value) ? '₹'+(value/100).toFixed(2) : 'missing';
    checks.push({
      cause:'Unit price difference', check:'Compare unit prices',
      record:po+' · '+price(invoice.agreedPaise)+' / '+id+' · '+price(invoice.billedPaise),
      finding:[invoice.agreedPaise,invoice.billedPaise].every(Number.isSafeInteger) ? 'Price mismatch' : needs,
      action:'Ask procurement to verify the agreed price.'
    });
  }
  const billing = {
    cause:'Supplier overbilling', check:'Compare billed and ordered units',
    record:id+' · '+(billed ?? 'missing')+' billed / '+po+' · '+(ordered ?? 'missing')+' ordered',
    finding:aboveOrder ? 'Above order by '+(billed-ordered)+' units' : needs,
    action:aboveOrder ? 'Confirm the order limit with procurement.'
      : shipment === 'closed' ? 'Request a corrected invoice or updated receipt evidence.'
      : 'Confirm billing terms with the vendor before requesting a correction.'
  };
  if (aboveOrder) checks.push(billing);
  if (!Number.isSafeInteger(received)) {
    checks.push({cause:'Missing receipt',check:'Locate the goods receipt',record:po+' · no receipt quantity',
      finding:needs,action:'Ask receiving for the goods receipt.'});
  }
  if (Number.isSafeInteger(billed) && billed < received) {
    checks.push({
      cause:'Partial invoice',check:'Compare invoiced and received units',
      record:id+' · '+billed+' billed / GRN-'+po.slice(3)+' · '+received+' received',
      finding:(received-billed)+' received units not on this invoice',
      action:'Send for manual review of prior invoices and billing terms.'
    });
  }
  if (!shortage) return checks;
  const receipt = {
    cause:'Missing receipt entry', check:'Reconcile the receiving log',
    record:'GRN-'+po.slice(3)+' · '+received+' received / '+billed+' billed',
    finding:needs, action:'Check for an unposted receipt for '+(billed-received)+' units.'
  };
  const confirmed = shipment === 'confirmed', closed = shipment === 'closed';
  const state = confirmed ? 'outstanding shipment confirmed' : closed ? 'shipment closed'
    : shipment === 'pending_confirmation' ? 'confirmation pending' : 'shipment status missing';
  const delivery = {
    cause:'Outstanding split delivery', check:'Check shipment status',
    record:po+' · '+state,
    finding:confirmed ? 'Confirmed' : closed ? 'Ruled out by closure' : needs,
    action:confirmed ? 'Wait for the remaining goods receipt.' : closed
      ? 'Use the closed order record. Do not assume another shipment.'
      : 'Ask receiving to verify the outstanding shipment.'
  };
  if (closed && !aboveOrder) checks.push(billing);
  if (confirmed || used.length) checks.push(delivery,receipt);
  else checks.push(receipt,delivery);
  if (!closed && !aboveOrder) checks.push(billing);
  return checks;
}

export function assessMemory(invoice, records, now = new Date().toISOString()) {
  const shortage = validate(invoice).some(f => f.code === 'QUANTITY_MISMATCH');
  const observations = records.map(({caseId,reference,outcome,expiresAt}) => {
    const status = expiresAt <= now ? 'Expired'
      : shortage && invoice.shipment === 'closed' && outcome === 'partial_delivery'
        ? 'Contradicted by current records' : 'Eligible';
    return {caseId,reference,label:outcomes[outcome].label,status,expiresAt};
  });
  return {
    observations,
    eligible:records.filter((_,i)=>observations[i].status==='Eligible'),
    override:observations.some(o=>o.status==='Contradicted by current records')
  };
}

export function investigate(invoice, records = []) {
  const flags = validate(invoice);
  if (!flags.length) return {cause:'Matching documents', action:'Send for authorized review', evidence:'Billed units match the receipt, stay within the order limit and use the agreed unit price.', hold:false, used:[]};
  if (flags.some(flag => flag.code === 'PRICE_MISMATCH' || flag.code === 'EXCEEDS_ORDER')) {
    return {cause:'Invoice differs from purchase order', action:'Ask procurement to verify the purchase order and request correction if needed', evidence:'A price or quantity check failed against the current purchase order.', hold:true, used:[]};
  }
  if (flags.some(flag=>flag.code==='PARTIAL_INVOICE')) {
    return {cause:'Partial invoice — review required', action:'Send for manual review of prior invoices and billing terms',
      evidence:invoice.received+' units received and '+invoice.billed+' billed. Confirm whether partial billing is intended.',
      hold:true, used:[]};
  }
  if (invoice.shipment === 'closed') {
    return {cause:'Unresolved quantity discrepancy', action:'Request a corrected invoice or updated receipt evidence', evidence:'The current shipment is closed. Historic split shipments do not establish an open shipment for this order.', hold:true, used:[]};
  }
  if (invoice.shipment === 'confirmed') {
    return {cause:'Partial delivery confirmed', action:'Hold for the remaining goods receipt', evidence:'The current shipment record confirms an outstanding shipment.', hold:true, used:[]};
  }
  const precedent = records.filter(record => record.outcome === 'partial_delivery');
  if (precedent.length) {
    return {cause:'Possible partial delivery', action:'Ask receiving to verify the outstanding shipment first', evidence:'Current confirmation is pending. Verified cases for this vendor support checking shipment records first.', hold:true, used:precedent.map(record => record.caseId)};
  }
  return {cause:'Insufficient evidence', action:'Review receiving records and reconcile the invoice with the vendor', evidence:'The current goods receipt covers fewer units than invoiced. Shipment confirmation is pending.', hold:true, used:[]};
}
export function validateOutcome(invoice, outcome, reference) {
  const flags=validate(invoice);
  if (!flags.length) throw new Error('This invoice has no exception to verify.');
  if (flags.some(flag=>flag.code==='PARTIAL_INVOICE')) throw new Error('This invoice requires manual review before recording an outcome.');
  if (!Object.hasOwn(outcomes, outcome) || !outcomes[outcome].statuses.includes(invoice.shipment)) throw new Error('The outcome conflicts with the current shipment record.');
  if (outcome === 'partial_delivery' && !validate(invoice).some(flag => flag.code === 'QUANTITY_MISMATCH')) throw new Error('Partial delivery requires a quantity discrepancy.');
  if (typeof reference !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._/#-]{4,79}$/.test(reference.trim())) throw new Error('Enter a supporting record reference (5–80 characters).');
}
