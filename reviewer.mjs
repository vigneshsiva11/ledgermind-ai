import {randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';

export class RequestError extends Error {
  constructor(status, message) { super(message); this.status=status; }
}
const derive = promisify(scrypt);
const settings = {N:32768,r:8,p:3,maxmem:64*1024*1024};
const token = () => randomBytes(32).toString('hex');
const ttl = 30*60;
const validPassword = p => typeof p==='string' && p.trim().length>=14 && Buffer.byteLength(p)<=256;

export async function createVerifier(password) {
  if (!validPassword(password)) throw Error('Use a unique passphrase of at least 14 characters and at most 256 bytes.');
  const salt = randomBytes(16);
  const key = await derive(password,salt,32,settings);
  return salt.toString('hex')+':'+key.toString('hex');
}

export function reviewers() {
  const id=process.env.LEDGER_REVIEWER_ID;
  const verifier=process.env.LEDGER_REVIEWER_HASH;
  const enabled=Boolean(id || verifier);
  if (enabled && (!id || !/^[a-zA-Z0-9_-]{1,48}$/.test(id) || !/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(verifier || '')))
    throw Error('Invalid reviewer configuration. Supply both a reviewer ID and a valid scrypt verifier.');
  const sessions=new Map();
  let attempts=[];
  let active=0;
  const cookieName='__Host-LedgerMind';
  const cookie=(res,value,age)=>res.setHeader('Set-Cookie',cookieName+'='+value+'; Max-Age='+age+'; Path=/; HttpOnly; SameSite=Strict; Secure');
  function session(req) {
    const sid=(req.headers.cookie || '').split(/;\s*/).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    const current=sessions.get(sid);
    if (current && Date.now()<current.expires) return current;
    sessions.delete(sid);
    return null;
  }
  function info(req) {
    const current=session(req);
    return {enabled, reviewer:current?.reviewer ?? null, csrf:current?.csrf ?? null};
  }
  function checkOrigin(req,type='application/json') {
    const origin='http://'+req.headers.host;
    if (req.headers.origin!==origin || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin'))
      throw new RequestError(403,'Use the same LedgerMind origin.');
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase()!==type)
      throw new RequestError(415,'Expected '+type+'.');
  }
  function authorize(req,type) {
    if (!enabled) throw new RequestError(403,'Review is disabled. Configure a reviewer first.');
    const current=session(req);
    if (!current) throw new RequestError(401,'Reviewer sign-in required.');
    checkOrigin(req,type);
    if (req.headers['x-csrf-token']!==current.csrf) throw new RequestError(403,'Invalid session token. Reload the workspace.');
    return current.reviewer;
  }
  async function login(req,res,body) {
    if (!enabled) throw new RequestError(403,'Reviewer sign-in is disabled.');
    checkOrigin(req);
    if (!body || typeof body.id!=='string' || typeof body.password!=='string' ||
        Object.keys(body).length!==2 || body.id.length>48 || Buffer.byteLength(body.password)>256)
      throw new RequestError(400,'Expected reviewer ID and passphrase.');
    const now=Date.now();
    attempts=attempts.filter(time=>now-time<60000);
    if (attempts.length>=6 || active>=2) throw new RequestError(429,'Too many login attempts. Try again in a minute.');
    attempts.push(now);
    const [salt,expected]=verifier.split(':').map(part=>Buffer.from(part,'hex'));
    active++;
    let actual;
    try { actual=await derive(body.password,salt,32,settings); }
    finally { active--; }
    if (!timingSafeEqual(actual,expected) || body.id!==id || !validPassword(body.password))
      throw new RequestError(401,'Invalid reviewer credentials.');
    for (const [key,value] of sessions) if (value.expires<=now) sessions.delete(key);
    sessions.delete(session(req)?.sid);
    const sid=token(), csrf=token();
    sessions.set(sid,{sid,csrf,reviewer:id,expires:Date.now()+ttl*1000});
    cookie(res,sid,ttl);
    return {enabled,reviewer:id,csrf};
  }
  function logout(req,res) {
    authorize(req);
    sessions.delete(session(req).sid);
    cookie(res,'',0);
    return {enabled,reviewer:null,csrf:null};
  }
  return {enabled,info,authorize,login,logout};
}
