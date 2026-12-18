import {randomBytes} from 'node:crypto';
import {createVerifier} from './reviewer.mjs';
const password=randomBytes(32).toString('hex');
const id='test-reviewer';
export const credentials={LEDGER_REVIEWER_ID:id,LEDGER_REVIEWER_HASH:await createVerifier(password)};
export async function authenticate(url){
  const {origin}=new URL(url);
  const headers={origin,'content-type':'application/json'};
  const res=await fetch(origin+'/api/login',{method:'POST',headers,body:JSON.stringify({id,password})});
  if(!res.ok)throw Error('Test reviewer login failed');
  return {...headers,cookie:res.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await res.json()).csrf};
}
