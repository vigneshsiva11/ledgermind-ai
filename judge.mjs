import {createVerifier} from './reviewer.mjs';

// The trusted local operator pipes a masked passphrase through stdin.
// Never put it in command arguments or a .env file.
if (process.stdin.isTTY || !process.env.LEDGER_REVIEWER_ID) {
  throw Error('Set LEDGER_REVIEWER_ID and pipe the masked passphrase as described in the README.');
}
async function provision() {
  process.stdin.setEncoding('utf8');
  let text='';
  for await (const part of process.stdin) {
    text+=part;
    if (text.length>258) throw Error('Passphrase too long.');
  }
  const password=text.replace(/\r?\n$/,'');
  if (/[\r\n]/.test(password)) throw Error('Use a single line.');
  process.env.LEDGER_REVIEWER_HASH=await createVerifier(password);
}
await provision();
// The default demo remains local. Live writes require an explicitly separate bank.
const live=process.argv.includes('--live');
if(live || process.argv.includes('--gemini')){
  process.env.LEDGER_LLM_PROVIDER='gemini';
  process.env.GEMINI_MODEL=process.env.GEMINI_MODEL?.trim() || 'gemini-3.1-flash-lite';
  if(!process.env.GEMINI_API_KEY?.trim())throw Error('Gemini judge mode requires GEMINI_API_KEY.');
}
if(live){
  const bank=process.env.HINDSIGHT_TEST_BANK_ID?.trim();
  const original=process.env.HINDSIGHT_BANK_ID?.trim();
  if(!original || !bank || bank.toLowerCase()===original.toLowerCase() || !process.env.JUDGE_DB?.trim())
    throw Error('Live judging requires distinct original and test bank IDs and explicit JUDGE_DB.');
  const key=process.env.HINDSIGHT_TEST_API_KEY?.trim();
  if(!key || key===process.env.HINDSIGHT_API_KEY?.trim())
    throw Error('Live judging requires a dedicated HINDSIGHT_TEST_API_KEY.');
  process.env.HINDSIGHT_BANK_ID=bank;
  process.env.HINDSIGHT_API_KEY=key;
}else delete process.env.HINDSIGHT_API_KEY;
process.env.HOST='127.0.0.1';
process.env.PORT=process.env.JUDGE_PORT || '3002';
process.env.LEDGER_DB=process.env.JUDGE_DB || 'judge.sqlite';
await import('./server.mjs');
