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
delete process.env.HINDSIGHT_API_KEY;
process.env.HOST='127.0.0.1';
process.env.PORT=process.env.JUDGE_PORT || '3002';
process.env.LEDGER_DB=process.env.JUDGE_DB || 'judge.sqlite';
await import('./server.mjs');
