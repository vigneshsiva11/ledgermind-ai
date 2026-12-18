// Restricted child process: binary stdin only, no application configuration or document paths.
import {getDocumentProxy} from 'unpdf';
globalThis.fetch=async()=>{throw Error('Network disabled');};
setInterval(()=>{if(process.memoryUsage.rss()>192*1024*1024)process.exit(1);},50).unref();
async function read(){
  const chunks=[];
  for await(const chunk of process.stdin)chunks.push(chunk);
  const pdf=await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)),{
    isEvalSupported:false,useWorkerFetch:false,useWasm:false,disableFontFace:true,
    useSystemFonts:false,stopAtErrors:true,verbosity:0,maxImageSize:0
  });
  if(pdf.numPages>5)return {error:'pages'};
  const rows=[];
  let size=0;
  for(let n=1;n<=pdf.numPages;n++){
    const page=await pdf.getPage(n);
    const stream=page.streamTextContent();
    let row='',previous;
    for await(const chunk of stream){
      for(const item of chunk.items){
        if(typeof item.str!=='string')continue;
        if((size+=item.str.length+1)>32000)return {error:'size'};
        const y=item.transform[5];
        if(row && Math.abs(y-previous)>3){rows.push(row);row='';}
        previous=y;
        row+=item.str;
        if(item.hasEOL){rows.push(row);row='';}
      }
    }
    if(row)rows.push(row);
    page.cleanup();
  }
  return {rows};
}
read().catch(e=>({error:e.name==='PasswordException'?'encrypted':'invalid'}))
  .then(value=>process.stdout.write(JSON.stringify(value)));
