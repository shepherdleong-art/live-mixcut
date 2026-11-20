// Reuse the application's configured company media transport; never log signed URLs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCosMediaConfigured, tryUploadToCosAndSign } from '../../lib/cos-media.ts';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const envFile='I:/LiveMixcutData/.env.local';
if(fs.existsSync(envFile))process.loadEnvFile(envFile);
if(!isCosMediaConfigured())throw new Error('Configured company media transport is unavailable');
const manifest=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const allowedRoots=[path.join(root,'outputs/verification/luna-boundary-refinement'),path.join(root,'outputs/verification/gemini-material-input-comparison')];
const items=manifest.images;
for(const item of items){
  const resolved=path.resolve(item.file);
  if(!allowedRoots.some(base=>resolved.startsWith(base+path.sep)))throw new Error('Image outside experiment roots');
}
const urls=new Array(items.length);
let next=0;
await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
  while(next<items.length){
    const i=next++;
    urls[i]=await tryUploadToCosAndSign(items[i].file,'image/jpeg',{compress:false});
    if(!urls[i])throw new Error('Media transport did not produce a URL');
  }
}));
// Captured only by the Python parent process, never persisted or relayed to the user.
process.stdout.write(JSON.stringify({urls}));
