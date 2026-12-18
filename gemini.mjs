import {GoogleGenAI,FunctionCallingConfigMode} from '@google/genai';
import {RequestError} from './reviewer.mjs';

const invalid=()=>new RequestError(502,'Invalid Gemini response. Use the standard investigation.');
function bounded(value){
  if(Buffer.byteLength(JSON.stringify(value))>32768)throw invalid();
}

// A new conversation per investigation keeps native call signatures scoped to one invoice.
export function geminiConversation(key,model,client){
  const sdk=client??new GoogleGenAI({apiKey:key,vertexai:false,
    httpOptions:{baseUrl:'https://generativelanguage.googleapis.com',retryOptions:{attempts:1}}});
  const contents=[];
  let requests;
  return async function complete({messages,tools},signal){
    const config={systemInstruction:messages[0].content,abortSignal:signal,maxOutputTokens:700,
      automaticFunctionCalling:{disable:true}};
    if(tools){
      config.tools=[{functionDeclarations:tools.map(({function:f})=>({
        name:f.name,parametersJsonSchema:f.parameters
      }))}];
      config.toolConfig={functionCallingConfig:{mode:FunctionCallingConfigMode.ANY}};
      contents.push({role:'user',parts:[{text:messages[1].content}]});
    }else{
      config.responseMimeType='application/json';
      const {requiredFields,summaries,references}=JSON.parse(messages.at(-1).content);
      const {memoryUsed,...fixed}=requiredFields;
      const properties=Object.fromEntries(Object.entries(fixed).map(([field,value])=>[field,{type:'string',enum:[value]}]));
      properties.summary={type:'string',enum:summaries};
      properties.supportingReferences={type:'array',items:{type:'string',enum:references},minItems:1,maxItems:Math.min(8,references.length)};
      properties.memoryUsed={type:'array',items:memoryUsed.length?{type:'string',enum:memoryUsed}:{type:'string'},
        minItems:memoryUsed.length,maxItems:memoryUsed.length};
      config.responseJsonSchema={type:'object',properties,required:Object.keys(properties),additionalProperties:false};
      const answers=messages.filter(m=>m.role==='tool');
      const parts=answers.map((m,n)=>{
        const {name,id}=requests[n];
        return {functionResponse:{name,...(id?{id}:{}),response:{result:JSON.parse(m.content)}}};
      });
      contents.push({role:'user',parts:[...parts,{text:messages.at(-1).content}]});
    }
    const input={model,config,contents};
    bounded(input);
    let response;
    try{
      signal.throwIfAborted();
      response=await sdk.models.generateContent(input);
      signal.throwIfAborted();
    }catch(error){
      if(signal.aborted)throw error;
      if(error.status===429)throw new RequestError(429,'Gemini rate limit reached. Try later.');
      throw new RequestError(503,'Gemini unavailable. Check server configuration or try later.');
    }
    bounded(response);
    const candidate=response.candidates?.[0];
    const content=candidate?.content;
    if(response.candidates?.length!==1 || candidate.finishReason!=='STOP' ||
      content?.role!=='model'||!Array.isArray(content.parts))throw invalid();
    requests=content.parts.filter(p=>p.functionCall).map(p=>p.functionCall);
    if(tools){
      // Preserve the original model turn, including Gemini thought signatures, for round two.
      contents.push(content);
      const calls=requests.map((f,n)=>({id:f.id??'gemini-'+n,type:'function',
        function:{name:f.name,arguments:JSON.stringify(f.args)}}));
      return {finish_reason:'tool_calls',message:{tool_calls:calls}};
    }
    if(requests.length)throw invalid();
    const text=content.parts.filter(p=>!p.thought).map(p=>p.text).join('');
    return {finish_reason:'stop',message:{content:text}};
  };
}
