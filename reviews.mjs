import {createHash} from 'node:crypto';
import {validate, investigate} from './ledger.mjs';
import {RequestError} from './reviewer.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const transitions = {
  PENDING_REVIEW:{approve:'APPROVED',reject:'REJECTED',request_evidence:'NEEDS_EVIDENCE'},
  ON_HOLD:{reject:'REJECTED',request_evidence:'NEEDS_EVIDENCE'},
  NEEDS_EVIDENCE:{reject:'REJECTED'},
  APPROVED:{},REJECTED:{}
};

export function reviewStore(db, reloadInvoice, receipts) {
  // The immutable decision log is also the source of current state.
  db.exec(`
    PRAGMA busy_timeout=3000;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS review_decisions (
      invoiceId TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
      reviewer TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('approve','reject','request_evidence')),
      previousState TEXT NOT NULL, newState TEXT NOT NULL CHECK(newState IN ('APPROVED','REJECTED','NEEDS_EVIDENCE')),
      reason TEXT NOT NULL, happenedAt TEXT NOT NULL, version TEXT NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY(invoiceId, revision), UNIQUE(invoiceId,version)
    );
    CREATE TRIGGER IF NOT EXISTS decisions_no_update BEFORE UPDATE ON review_decisions
      BEGIN SELECT RAISE(ABORT,'Decision history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS decisions_no_delete BEFORE DELETE ON review_decisions
      BEGIN SELECT RAISE(ABORT,'Decision history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS review_audit_no_update BEFORE UPDATE ON audit WHEN OLD.event='review.decision'
      BEGIN SELECT RAISE(ABORT,'Decision history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS review_audit_no_delete BEFORE DELETE ON audit WHEN OLD.event='review.decision'
      BEGIN SELECT RAISE(ABORT,'Decision history is append-only'); END;
    COMMIT;
  `);
  const records=db.prepare('SELECT * FROM review_decisions WHERE invoiceId=? ORDER BY revision');
  const evidence=db.prepare('SELECT caseId,outcome,reference,verifiedAt FROM cases WHERE invoiceId=?');
  const insert=db.prepare('INSERT INTO review_decisions (invoiceId,revision,reviewer,action,previousState,newState,reason,happenedAt,version,snapshot) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const event=db.prepare("INSERT INTO audit(invoiceId,event,detail,happenedAt) VALUES (?,'review.decision',?,?)");

  function inspect(invoice,showHistory=false) {
    const history=records.all(invoice.id);
    const last=history.at(-1);
    const items=receipts.records(invoice.id);
    const current=receipts.effective(invoice,items);
    const flags=validate(current);
    const exact=!flags.length && !investigate(current).hold;
    const snapshot=digest([invoice,flags,evidence.get(invoice.id),...items]);
    const revision=last?.revision ?? 0;
    const version=digest([snapshot,revision]);
    const resolved=exact && items.some(e=>e.status==="VERIFIED" && e.reviewRevision===revision) && last?.newState==="NEEDS_EVIDENCE";
    const state=resolved?"PENDING_REVIEW":last?.newState ?? (exact?'PENDING_REVIEW':'ON_HOLD');
    const eligible=state==='APPROVED' && exact && last.snapshot===snapshot;
    const actions=Object.keys(transitions[state]).filter(a=>a!=='approve' || exact);
    const reason=state==='REJECTED'?'Rejected. This decision is final.':
      state==='NEEDS_EVIDENCE'?'Evidence requested. Approval is blocked pending resolution.':
      state==='APPROVED'?(eligible?'Approval recorded. Simulation only.':'Records changed since approval. Payment is blocked.'):
      !exact?'Resolve all matching discrepancies before approval.':'An authorized reviewer must approve this match.';
    return {...(showHistory?{resolution:receipts.summary(invoice,items)}:{}),state,version,revision,snapshot,actions,reason,match:exact?'EXACT_MATCH':'REVIEW_REQUIRED',
      paymentHold:!eligible,simulatedEligible:eligible,execution:'NOT_EXECUTED',
      ...(showHistory?{history}:{})};
  }

  function decide(id,reviewer,body) {
    if (!body || typeof body!=='object' || Array.isArray(body) ||
        Object.keys(body).some(k=>!['action','reason','version'].includes(k)) ||
        !['approve','reject','request_evidence'].includes(body.action) ||
        typeof body.version!=='string' || !/^[a-f0-9]{64}$/.test(body.version))
      throw new RequestError(400,'Supply a valid review action and current version.');
    const {action,version}=body;
    const reason=body.reason===undefined?'':body.reason;
    if (typeof reason!=='string' || reason.length>500 || /[\x00-\x1f\x7f]/.test(reason) ||
        (action!=='approve' && !reason.trim()))
      throw new RequestError(400,'Enter a reason on one line (1–500 characters).');
    db.exec('BEGIN IMMEDIATE');
    try {
      const invoice=reloadInvoice(id);
      const current=inspect(invoice,true);
      const last=current.history.at(-1);
      if (current.version!==version) {
        if (last?.version===version && last.reviewer===reviewer && last.action===action &&
            last.reason===reason.trim() && current.snapshot===last.snapshot) {
          db.exec('COMMIT');
          return current;
        }
        throw new RequestError(409,'Review changed. Reload and check the current decision.');
      }
      if (!current.actions.includes(action)) throw new RequestError(409,current.reason);
      const next=transitions[current.state][action];
      const timestamp=new Date().toISOString();
      const revision=current.revision+1;
      insert.run(id,revision,reviewer,action,current.state,next,reason.trim(),timestamp,version,current.snapshot);
      if(action==="approve") receipts.enqueue(invoice,timestamp);
      const result=inspect(invoice,true);
      event.run(id,JSON.stringify({...result.history.at(-1),match:current.match}),timestamp);
      db.exec('COMMIT');
      return result;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function receive(id,user,body){
    db.exec('BEGIN IMMEDIATE');
    try{
      const invoice=reloadInvoice(id);
      receipts.append(invoice,body,user,inspect(invoice));
      const result=inspect(invoice,true);
      db.prepare('INSERT INTO audit(invoiceId,event,detail,happenedAt) VALUES (?,?,?,?)')
        .run(id,'receipt.reconciled',JSON.stringify({state:result.state,snapshot:result.snapshot}),new Date().toISOString());
      db.exec('COMMIT');
      return result;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  return {inspect,decide,receive};
}
