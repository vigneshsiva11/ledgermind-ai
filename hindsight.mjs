const apiKey = process.env.HINDSIGHT_API_KEY;
const bank = process.env.HINDSIGHT_BANK_ID?.trim();
const base = (process.env.HINDSIGHT_BASE_URL || 'https://api.hindsight.ai').replace(/\/$/, '');
if (apiKey && !bank) throw new Error('Set HINDSIGHT_BANK_ID explicitly or run npm run demo.');
export const configured = Boolean(apiKey && bank);
export const bankId = bank;
async function call(path, body) {
  const response = await fetch(base + '/v1/default/banks/' + encodeURIComponent(bank) + '/memories' + path, {
    method:'POST', headers:{authorization:'Bearer ' + apiKey, 'content-type':'application/json'}, body:JSON.stringify(body), signal:AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('Hindsight request returned HTTP ' + response.status);
  return response.json();
}
export async function retain(record) {
  const {caseId, vendorId, outcome, reference, verifiedAt} = record;
  await call('', {async:false, items:[{document_id:caseId, timestamp:verifiedAt, tags:['vendor:' + vendorId, 'case:' + caseId], content:`Verified accounts payable case ${caseId}. Vendor ${vendorId}. Outcome ${outcome}. Supporting record ${reference}.`, metadata:{caseId,vendorId}}]});
}
export async function recall(invoice) {
  const response = await call('/recall', {query:`Find verified cases for ${invoice.vendor} involving partial deliveries and invoice quantity mismatches.`, tags:['vendor:' + invoice.vendorId], tags_match:'all_strict', types:['world','experience'], budget:'low', max_tokens:1000});
  if (!Array.isArray(response.results)) throw new Error('Unexpected Hindsight response');
  return response.results;
}
