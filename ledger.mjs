import {lineChecks, lineDecision} from './lines.mjs';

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
export const matchAmounts = ['ordered','received','billed','agreedPaise','billedPaise'];
export function invalidMatchFields(invoice) {
  const invalid = ['id','po'].filter(key => typeof invoice?.[key] !== 'string' || !invoice[key].trim());
  return invalid.concat(matchAmounts.filter(key => !Number.isSafeInteger(invoice?.[key]) || invoice[key] < 0));
}

export function validate(invoice) {
  if (invoice?.lineResults) return invoice.flags;
  const invalid = invalidMatchFields(invoice);
  if (invalid.length) return [{code:'INVALID_INPUT', fields:invalid}];
  const flags = [];
  if (invoice.billed > invoice.ordered) flags.push({code:'EXCEEDS_ORDER', expected:invoice.ordered, actual:invoice.billed});
  if (invoice.billedPaise !== invoice.agreedPaise) flags.push({code:'PRICE_MISMATCH', expected:invoice.agreedPaise, actual:invoice.billedPaise});
  if (invoice.billed > invoice.received) flags.push({code:'QUANTITY_MISMATCH', expected:invoice.received, actual:invoice.billed});
  if (invoice.billed < invoice.received) flags.push({code:'PARTIAL_INVOICE',expected:invoice.received,actual:invoice.billed});
  if (invoice.received !== invoice.ordered) flags.push({
    code:invoice.received < invoice.ordered ? 'PARTIAL_RECEIPT' : 'EXCESS_RECEIPT',
    expected:invoice.ordered, actual:invoice.received
  });
  return flags;
}
export function quantityChecks(invoice, used = []) {
  if (invoice?.lineResults) return lineChecks(invoice,used);
  const invalid = invalidMatchFields(invoice);
  if (invalid.length) return [{
    cause:'Invalid or missing records', check:'Verify matching inputs',
    record:'Missing or invalid: '+invalid.join(', '), finding:'Needs verification',
    action:'Obtain corrected records before matching.'
  }];
  const {id,po,received,billed,ordered,shipment} = invoice;
  const needs = 'Needs verification';
  const checks = [];
  const shortage = billed > received;
  const aboveOrder = billed > ordered;
  if (invoice.agreedPaise !== invoice.billedPaise) {
    const price = value => '₹'+(BigInt(value) / 100n)+'.'+String(value % 100).padStart(2,'0');
    checks.push({
      cause:'Unit price difference', check:'Compare unit prices',
      record:po+' · '+price(invoice.agreedPaise)+' / '+id+' · '+price(invoice.billedPaise),
      finding:'Price mismatch',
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
  if (aboveOrder) checks.unshift(billing);
  if (billed < received) {
    checks.push({
      cause:'Partial invoice',check:'Compare invoiced and received units',
      record:id+' · '+billed+' billed / GRN-'+po.slice(3)+' · '+received+' received',
      finding:(received-billed)+' received units not on this invoice',
      action:'Send for manual review of prior invoices and billing terms.'
    });
  }
  const receiptRecord = 'GRN-'+po.slice(3)+' · '+received+' received / '+po+' · '+ordered+' ordered';
  if (!shortage) {
    if (received !== ordered) checks.push({
      cause:received < ordered ? 'Partial receipt' : 'Excess receipt',
      check:'Compare received and ordered units', record:receiptRecord,
      finding:Math.abs(ordered-received)+' units '+(received < ordered ? 'below' : 'above')+' order',
      action:'Reconcile the goods receipt with the purchase order.'
    });
    return checks;
  }
  const receipt = {
    cause:'Missing receipt entry', check:'Reconcile the receiving log',
    record:receiptRecord+' / '+billed+' billed',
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
  if (invoice?.lineResults) return lineDecision(invoice,records);
  const flags = validate(invoice);
  if (flags[0]?.code === 'INVALID_INPUT') {
    return {cause:'Invalid or missing records', action:'Obtain corrected records before matching',
      evidence:'Missing or invalid: '+flags[0].fields.join(', '), hold:true, used:[]};
  }
  if (!flags.length) return {cause:'Matching documents', action:'Send for authorized review', evidence:'Ordered, received and billed units match and the invoice uses the agreed unit price.', hold:false, used:[]};
  // PO discrepancies take priority over invoice/receipt differences. Only a
  // billed shortage can use shipment history to reorder the investigation.
  if (flags.some(flag => flag.code === 'EXCEEDS_ORDER')) {
    return {cause:'Billed above order — review required', action:'Confirm the order limit with procurement',
      evidence:invoice.ordered+' units ordered and '+invoice.billed+' billed.', hold:true, used:[]};
  }
  if (flags.some(flag => flag.code === 'PRICE_MISMATCH')) {
    return {cause:'Invoice differs from purchase order', action:'Ask procurement to verify the purchase order and request correction if needed', evidence:'The billed unit price differs from the agreed purchase order price.', hold:true, used:[]};
  }
  if (flags.some(flag=>flag.code==='PARTIAL_INVOICE')) {
    return {cause:'Partial invoice — review required', action:'Send for manual review of prior invoices and billing terms',
      evidence:invoice.received+' units received and '+invoice.billed+' billed. Confirm whether partial billing is intended.',
      hold:true, used:[]};
  }
  if (flags[0].code === 'PARTIAL_RECEIPT') {
    return {cause:'Partial receipt — review required', action:'Reconcile the goods receipt with the purchase order',
      evidence:invoice.ordered+' units ordered and '+invoice.received+' received and billed.', hold:true, used:[]};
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
  if (invoice?.lineResults) throw new Error('This invoice requires line-level review before recording an outcome.');
  const flags=validate(invoice);
  if (flags[0]?.code === 'INVALID_INPUT') throw new Error('This invoice has missing or invalid records.');
  if (!flags.length) throw new Error('This invoice has no exception to verify.');
  if (flags.some(flag=>flag.code==='PARTIAL_INVOICE')) throw new Error('This invoice requires manual review before recording an outcome.');
  if (!Object.hasOwn(outcomes, outcome) || !outcomes[outcome].statuses.includes(invoice.shipment)) throw new Error('The outcome conflicts with the current shipment record.');
  if (outcome === 'partial_delivery' && !flags.some(flag => flag.code === 'QUANTITY_MISMATCH')) throw new Error('Partial delivery requires a quantity discrepancy.');
  if (typeof reference !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._/#-]{4,79}$/.test(reference.trim())) throw new Error('Enter a supporting record reference (5–80 characters).');
}
