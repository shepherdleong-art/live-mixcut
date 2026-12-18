import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import {parseEnv} from 'node:util'
export const root=path.resolve('outputs/vg30')
export const read=p=>JSON.parse(fs.readFileSync(root+'/'+p,'utf8'))
export const save=(p,v)=>fs.writeFileSync(root+'/'+p,JSON.stringify(v,null,2))
const live='I:/LiveMixcutData', tmp=root+'/isolated'
const state=JSON.parse(fs.readFileSync(live+'/storage/run/stack.json','utf8'))
const {litellmPid,proxyPort,startedAt}=state
for(const [k,v] of Object.entries(parseEnv(fs.readFileSync(live+'/.env.local','utf8'))))if(k.startsWith('CREATIVE_STUDIO_COS_'))process.env[k]=v
Object.assign(process.env,{LIVE_MIXCUT_DATA_ROOT:tmp,CREATIVE_STUDIO_DATA_ROOT:tmp,CREATIVE_STUDIO_APPLICATION_ROOT:live,CREATIVE_STUDIO_LITELLM_PORT:String(proxyPort)})
fs.mkdirSync(tmp+'/storage/run',{recursive:true})
save('isolated/storage/run/stack.json',{litellmPid,proxyPort,startedAt})
const src=new Database(live+'/data/workbench.db',{readonly:true})
const row=src.prepare("select * from script_providers where id='deepseek' and enabled=1 and executionScope='company'").get()
src.close()
if(!row||row.model!=='DeepSeek-V4-1-Flash-OpenAi')throw Error('check company model')
const {getDb}=await import('../../lib/db.ts')
const db=getDb()
if(path.resolve(db.name)!==path.resolve(tmp,'data/workbench.db'))throw Error('unexpected database')
db.exec('PRAGMA temp_store=MEMORY; CREATE TEMP TABLE script_providers AS SELECT * FROM main.script_providers WHERE 0')
db.prepare('insert into temp.script_providers ('+Object.keys(row).join(',')+') values ('+Object.keys(row).map(()=>'?').join(',')+')').run(...Object.values(row))
const {assertStoredScriptProviderExecutionAvailable,completeJson}=await import('../../lib/script-providers/index.ts')
const {isCosMediaConfigured}=await import('../../lib/cos-media.ts')
await assertStoredScriptProviderExecutionAvailable('deepseek',{capability:'media',mediaTransportAvailable:isCosMediaConfigured()})
console.log('ready',row.model,proxyPort,new URL(row.baseUrl||'http://127.0.0.1:'+proxyPort).port)
export const complete=completeJson
export const provider={providerId:row.id,model:row.model}

