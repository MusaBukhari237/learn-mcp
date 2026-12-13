import {readFileSync, appendFileSync, writeFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
const cases=JSON.parse(readFileSync('evals/cases.json','utf8'))
if(cases.length<30||new Set(cases.map(c=>c.id)).size!==cases.length)throw Error('Need 30 distinct cases')
const {STAGING_MCP_URL:url,STAGING_MCP_TOKEN:token,ANTHROPIC_API_KEY:key}=process.env
const model=process.env.EVAL_MODEL||'claude-haiku-5-5'
const version='2026-07-28'
if(!url||!token||!key||!/^https:\/\/[a-z0-9.-]+-staging\.[a-z0-9.-]+\/mcp$/i.test(url))throw Error('Set staging URL, a short-lived staging token and the Claude API key. Use synthetic data only.')
async function post(endpoint,headers,body){
  const res=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(75000),
    headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)})
  if(!res.ok)throw Error('HTTP '+res.status+' on '+new URL(endpoint).hostname)
  const raw=await res.text()
  return JSON.parse(raw.startsWith('{')?raw:raw.split(/\r?\n/).find(l=>l.startsWith('data:')).slice(5))
}
const list=[]
let cursor
do{
  const {result}=await post(url,{accept:'application/json, text/event-stream','mcp-method':'tools/list',
    'mcp-protocol-version':version,authorization:'Bearer '+token},{jsonrpc:'2.0',id:1,method:'tools/list',
    params:{cursor,_meta:{'io.modelcontextprotocol/protocolVersion':version,'io.modelcontextprotocol/clientInfo':{name:'routing-eval',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}}}})
  list.push(...result.tools)
  cursor=result.nextCursor
}while(cursor)
const definitions=list.map(({name,description,inputSchema})=>({name,description,input_schema:inputSchema}))
const safe=list.filter(t=>t.annotations?.readOnlyHint===true && !t.annotations.destructiveHint && !t.annotations.openWorldHint)
const readNames=new Set(safe.map(t=>t.name))
for(const c of cases)if(!list.some(t=>t.name===c.tool))throw Error('Missing expected tool '+c.tool)
const out='evals/run-'+Date.now()+'.md'
writeFileSync(out,['# '+model+' '+new Date().toISOString(),'','| Pass | Case | Expected | Chosen | Arguments | Outcome |','|---|---|---|---|---|---|',''].join('\n'))
for(const live of [false,true]){
  for(const c of live?cases.filter(c=>readNames.has(c.tool)).slice(0,5):cases){
    const connection=live?{mcp_servers:[{type:'url',url,name:'stockroom',authorization_token:token}],
      tools:[{type:'mcp_toolset',mcp_server_name:'stockroom',default_config:{enabled:false},
        configs:Object.fromEntries([...readNames].map(n=>[n,{enabled:true}]))}]}:{tools:definitions}
    const reply=await post('https://api.anthropic.com/v1/messages',{'x-api-key':key,'anthropic-version':'2023-06-01',
      ...(live?{'anthropic-beta':'mcp-client-2025-11-20'}:{})},{model,max_tokens:420,...connection,messages:[{role:'user',content:c.prompt}]})
    const calls=reply.content.filter(x=>x.type===(live?'mcp_tool_use':'tool_use'))
    const chosen=calls[0]
    const correct=chosen&&Object.entries(c.args).every(([k,v])=>isDeepStrictEqual(chosen.input[k],v))
    const success=correct && calls.length===1 && chosen.name===c.tool && (!live||reply.content.some(x=>x.type==='mcp_tool_result'&&x.tool_use_id===chosen.id&&!x.is_error))
    appendFileSync(out,[live?'connector':'choice',c.id,c.tool,list.find(t=>t.name===chosen?.name)?.name??'none',correct?'match':'check',success?'pass':'fail'].join(' | ')+'\n')
    if(!success)process.exitCode=1
  }
}
console.log(out)
