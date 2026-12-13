import {readdirSync,readFileSync} from 'node:fs'
import {join,basename} from 'node:path'
let errors=0
function scan(dir){
  let count=0
  for(const e of readdirSync(dir,{withFileTypes:true})){
    const path=join(dir,e.name)
    if(e.isDirectory()&&!['dist','node_modules','.vite'].includes(e.name)){count+=scan(path);continue}
    if(!/\.[cm]?[tj]sx?$/.test(e.name))continue
    count++
    const code=readFileSync(path,'utf8')
    function check(rule,pattern,allowed=[]){
      if(allowed.includes(basename(path)))return
      for(const m of code.matchAll(pattern)){
        console.error(rule+' '+path+':'+code.slice(0,m.index).split('\n').length)
        errors++
      }
    }
    check('DB01 driver outside database module',/(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"](?:pg|postgres|@neondatabase\/serverless)['"]/g,['db.ts'])
    check('DB02 transaction outside database module',/set_config\(\s*'app\.tenant_id'|\.query\(\s*['"]BEGIN\b/g,['db.ts'])
    check('TN01 tenant key outside tenant helpers',/[\x60"']org:\$\{/g,['tenant.ts'])
    check('AU01 secret read outside entrypoint',/\benv\.[A-Z_]*(?:SECRET|PRIVATE_KEY|API_KEY)\b/g,['index.ts'])
    check('TN02 caller-selected identity',/inputSchema:\s*z\.(?:strictObject|object)\(\{[^}]*?\b(?:orgId|userId|org_id|companyId)\s*:/g)
    if(dir.startsWith('widgets') && !dir.split(/[\\/]/).includes('test')) check('UI01 server import in widget',/from\s*['"][^'"]*\/src\/(?!contracts['"]|contracts\.ts['"])/g)
  }
  return count
}
for(const root of ['src','widgets'])if(!scan(root))throw Error('Missing sources in '+root)
if(errors)process.exit(1)
console.log('Architecture checks passed')
