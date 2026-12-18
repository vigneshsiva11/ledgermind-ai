import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtures, validate, investigate, quantityChecks, assessMemory} from '../ledger.mjs';

test('panel keeps a pending shipment separate from the cited Hindsight observation', async t => {
  const invoice = fixtures.find(i => i.id === 'INV-1082');
  const records = [{caseId:'CASE-1041', reference:'SHIP-2180', outcome:'partial_delivery',
    expiresAt:'2027-03-17T00:00:00.000Z'}];
  const {observations,eligible} = assessMemory(invoice,records,'2026-12-17T00:00:00.000Z');
  const enhanced = investigate(invoice,eligible);
  const responses = new Map([
    ['/api/invoices',{mode:'hindsight',invoices:[
      {...invoice,flags:validate(invoice)},
      {...fixtures.at(-1),flags:[],review:{match:'EXACT_MATCH',state:'PENDING_REVIEW',paymentHold:true}}
    ]}],
    ['/api/invoices/INV-1082/audit',{events:[]}],
    ['/api/invoices/INV-1082/investigate',{mode:'hindsight',baseline:investigate(invoice),
      enhanced, records, observations, checks:quantityChecks(invoice,enhanced.used)}]
  ]);
  t.mock.method(globalThis,'fetch',async path => Response.json(responses.get(path)));

  // Exercise the actual click handler and HTML renderer without a browser dependency.
  const elements = new Map();
  function querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector,{
      querySelector, addEventListener(type,handler) { this[type]=handler; }
    });
    return elements.get(selector);
  }
  const original = globalThis.document;
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  globalThis.document = {querySelector};
  await import('../public/app.js');
  // An exact match awaiting review still counts toward both dashboard totals.
  const totals=querySelector('#summary').innerHTML;
  assert.match(totals,/Needs attention<strong>1/);
  assert.match(totals,/Payment held<strong>1/);
  assert.match(querySelector('#categories').textContent,/Quantity mismatch \(1\)/);
  const detail = querySelector('#detail');
  await detail.click({target:{id:'investigate',closest:()=>null}});
  const text = detail.innerHTML.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  assert.equal(text.match(/Payment on hold/g)?.length,2);
  assert.match(text,/With Hindsight .*Ask receiving to verify the outstanding shipment first.*CASE-1041/);
  const panel = text.split('Investigation Evidence')[1];
  const [current,history] = panel.split('Historical Hindsight evidence');
  assert.match(current,/Current evidence .*PO-2217 · confirmation pending Needs verification/);
  assert.doesNotMatch(current,/CASE-1041|SHIP-2180/);
  assert.match(history,/Observation · CASE-1041 \(SHIP-2180\).*Eligible/);
});
