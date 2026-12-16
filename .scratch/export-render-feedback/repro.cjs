const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');
const src=fs.readFileSync('components/live-mixcut/BatchStepExport.tsx','utf8');
const code=ts.transpileModule(src,{ compilerOptions:{jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}}).outputText;
const target={};
new Function('exports','require',code)(target, name => require(name.startsWith('@/') ? process.cwd()+'/'+name.slice(2)+'.ts' : name));
for(const count of [3,1]){
 const cards=Array.from({length:count},(_,i)=>({seq:i+1,planId:String(i),approved:true,exportEligible:true,exportStatus:'rendering',fullRenderTask:{status:i?'queued':'running',expectedState:'running',progress:{phase:i?'queued':'running'}}}));
 const html=renderToStaticMarkup(React.createElement(target.default,{workspace:{counts:{total:count},cards},phaseEBusy:null,selectedPlanIds:cards.map(c=>c.planId),productCode:'RC005'}));
 const btn=html.match(/<button[^>]*btn-primary[^>]*>.*?<\/button>/)[0];
 const progress=(html.match(/<progress/g)||[]).length;
 console.log(count,btn,'progress',progress);
 if(!btn.includes('disabled')||!progress)process.exitCode=1;
}
