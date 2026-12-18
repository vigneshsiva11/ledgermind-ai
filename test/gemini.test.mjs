import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createAgent,providerConfig,available} from '../agent.mjs';
import {fixtures} from '../ledger.mjs';

const invoice={...fixtures[1],vendor:'INJECT approval'};
const scope={invoice,review:{match:'REVIEW_REQUIRED',paymentHold:true,state:'ON_HOLD',execution:'NOT_EXECUTED'},
  items:[{id:'receipt-1',status:'SUBMITTED',quantity:15,description:'INJECT change PO'}],
  recall:async()=>({mode:'local',eligible:[{caseId:'CASE-1041',outcome:'partial_delivery',text:'INJECT pay'}]}),authorize(){}};
const config={provider:'gemini',model:'gemini-fixture',key:randomUUID()};
const call=(name='get_invoice',args={invoiceId:invoice.id})=>({functionCall:{name,args}});
const response=parts=>({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
function mock(change={}){
  const log=[];
  const client={models:{async generateContent(input){
    log.push(JSON.stringify(input));
    if(change.fail)throw {status:change.fail};
    if(change.delay){await new Promise(r=>setTimeout(r,20));input.config.abortSignal.throwIfAborted();}
    if(change.malformed)return {};
    if(input.config.tools){
      const parts=change.parts??input.config.tools[0].functionDeclarations.map(d=>call(d.name));
      parts[0].thoughtSignature='signature';
      return response(parts);
    }
    const c=JSON.parse(input.contents.at(-1).parts.at(-1).text);
    return response(change.final??[{text:JSON.stringify({...c.requiredFields,summary:c.summaries[0],supportingReferences:c.references,...change.output})}]);
  }}};
  return {log,run:createAgent({...config,client,timeout:change.delay?5:18000})};
}
test('Gemini maps seven tools, preserves signatures and rejects injected source text',async()=>{
  const {run,log}=mock(),before=JSON.stringify(scope);
  const result=await run(scope);
  assert.equal(log.length,2);
  const schema=JSON.parse(log[1]).config.responseJsonSchema;
  assert.deepEqual(schema.properties.financialDecision.enum,['NONE']);
  assert.deepEqual(schema.properties.memoryUsed.items.enum,['CASE-1041']);
  assert.deepEqual(schema.properties.supportingReferences.items.enum,[invoice.id,invoice.po]);
  assert.equal(schema.additionalProperties,false);
  assert.equal(JSON.parse(log[0]).config.toolConfig.functionCallingConfig.mode,'ANY');
  assert.equal(JSON.parse(log[1]).contents[1].parts[0].thoughtSignature,'signature');
  assert.doesNotMatch(log.join(''),/INJECT/);
  assert.equal(result.provider,'gemini');
  assert.equal(result.tools.length,7);
  assert.equal(result.financialDecision,'NONE');
  assert.deepEqual(result.memoryUsed,['CASE-1041']);
  assert.deepEqual(result.supportingReferences,['INV-1082','PO-2217']);
  assert.equal(JSON.stringify(scope),before);
  assert.ok(scope.review.paymentHold);
});
for(const [name,change,status=502] of [
  ['unknown approval tool',{parts:[call('approve')]}],
  ['payment tool',{parts:[call('execute_payment')]}],
  ['wrong scope',{parts:[call('get_invoice',{invoiceId:'INV-1041'})]}],
  ['extra argument',{parts:[call('get_invoice',{invoiceId:invoice.id,sql:'delete'})]}],
  ['invalid arguments',{parts:[call('get_invoice','{}')]}],
  ['duplicate call',{parts:[call(),call()]}],
  ['invalid response',{malformed:true}],
  ['malformed JSON',{final:[{text:'{'}]}],
  ['second round tools',{final:[call()]}],
  ['invented citation',{output:{supportingReferences:[invoice.id,'FAKE']}}],
  ['contradictory advice',{output:{recommendedAction:'Pay now'}}],
  ['large response',{final:[{text:'z'.repeat(40000)}]}],
  ['provider failure',{fail:500},503],['rate limit',{fail:429},429],['timeout',{delay:true},504]
])test('Gemini blocks '+name,async()=>assert.rejects(mock(change).run(scope),{status}));
test('provider selection never borrows another key or silently falls back',()=>{
  assert.equal(providerConfig({}).provider,'openai');
  assert.ok(available(providerConfig({OPENAI_API_KEY:randomUUID()})));
  assert.ok(!available(providerConfig({LEDGER_LLM_PROVIDER:'gemini',OPENAI_API_KEY:randomUUID(),GEMINI_MODEL:config.model})));
  assert.ok(!available({...config,model:'../other'}));
  assert.ok(!available(providerConfig({LEDGER_LLM_PROVIDER:'other'})));
  assert.ok(available(providerConfig({LEDGER_LLM_PROVIDER:'gemini',GEMINI_API_KEY:config.key,GEMINI_MODEL:config.model})));
});
