// compara, por arquivo de src, as chamadas ao servidor e as conferências de acesso entre a base e a árvore atual
import { execFileSync as x } from 'node:child_process'; import fs from 'node:fs';
const g=(...a)=>x('git',a,{encoding:'utf8',maxBuffer:1e9}); const files=g('diff','--name-only','3b2cab3','--','src').trim().split('\n').concat(g('ls-files','-o','--exclude-standard','src').trim().split('\n')).filter(f=>/\.tsx?$/.test(f));
const pats={servidor:/\b(?:rpc(?:<[^()]*?>)?\(\s*'[^']+'|api(?:<[^()]*?>)?\(\s*'[^']+'|supabase\.(?:from|storage|auth)[^;\n]{0,40}|(?:ops\.)?run\(\s*'[^']+'|navigator\.mediaDevices\.\w+)/g, acesso:/(?:t|x)\.(?:can\('[^']+'\)|hasModule\('[^']+'\)|isStaff)|link\.role === '[^']+'/g, acao:/\ba: '[a-z_]+'/g};
const count=(s,re)=>{const m={};for(const k of s.match(re)||[]){const n=k.replace(/<[^>]*>/g,'').replace(/\s+/g,'');m[n]=(m[n]||0)+1}return m};
const tot={};for(const k in pats)tot[k]=[{}, {}];
for(const f of new Set(files)){let a='';try{a=g('show','3b2cab3:'+f)}catch{}const b=fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';for(const k in pats){for(const [i,s] of [a,b].entries())for(const [n,c] of Object.entries(count(s,pats[k])))tot[k][i][n]=(tot[k][i][n]||0)+c}}
for(const k in tot){const [a,b]=tot[k];for(const n of new Set([...Object.keys(a),...Object.keys(b)]))if((a[n]||0)!==(b[n]||0))console.log(k,n,a[n]||0,'->',b[n]||0)}
