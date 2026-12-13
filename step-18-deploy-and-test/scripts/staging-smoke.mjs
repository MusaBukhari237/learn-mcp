import {rpcRequest} from '../test/rpc.ts'
const url=new URL(process.env.STAGING_MCP_URL)
if(url.protocol!=='https:'||!url.hostname.includes('-staging.')||url.pathname!=='/mcp')throw Error('Expected a staging MCP URL')
const {STAGING_MCP_TOKEN:a,SECOND_TENANT_TOKEN:b}=process.env
if(!a||!b||a===b)throw Error('Use two different staging principals')
const challenge=await fetch(rpcRequest('tools/list',{},1,url.origin))
if(challenge.status!==401||!challenge.headers.has('www-authenticate'))throw Error('Missing OAuth challenge')
async function run(token,marker,other){
 const request=rpcRequest('tools/call',{name:'list_orders',arguments:{limit:30}},2,url.origin)
 request.headers.set('authorization','Bearer '+token)
 const res=await fetch(request,{redirect:'error'})
 const body=await res.text()
 if(!marker||!other||!res.ok||!body.includes(marker)||body.includes(other))throw Error('Tenant canary failed')
}
const {OWN_CANARY:x,SECOND_CANARY:y}=process.env
await run(a,x,y)
await run(b,y,x)
console.log('Challenge and both visibility checks passed')
