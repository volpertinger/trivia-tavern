'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline'),fs=require('node:fs'),path=require('node:path');
test('game server serves every packaged MP3 and safe byte ranges while bank data stays private',{timeout:15000},async t=>{
 const root=path.resolve(__dirname,'..'),workspace=await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(),'trivia-music-http-'));
 const server=spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,PORT:'0',TRIVIA_IP:'127.0.0.1',TRIVIA_LAUNCHER:'1',TRIVIA_STUDIO_HOME:workspace},stdio:['pipe','pipe','inherit'],windowsHide:true}),closed=once(server,'close');
 t.after(async()=>{try{server.stdin.end();await closed;}finally{await fs.promises.rm(workspace,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 const lines=createInterface({input:server.stdout});const [line]=await Promise.race([once(lines,'line'),closed.then(()=>{throw Error('Server failed');})]);const url=new URL(line.split('\t')[1]),origin=url.origin;
 const admission=await fetch(url,{redirect:'manual'}),cookie=admission.headers.get('set-cookie').split(';')[0];const manifest=JSON.parse(fs.readFileSync(path.join(root,'core/assets/music/manifest.json'),'utf8'));
 for(const a of manifest.assets){const route=origin+'/core/assets/music/'+a.file,r=await fetch(route,{headers:{Range:'bytes=0-63'}});assert.equal(r.status,206,a.id);assert.equal(r.headers.get('content-type'),'audio/mpeg');assert.equal((await r.arrayBuffer()).byteLength,64);const expected=fs.readFileSync(path.join(root,'core/assets/music',a.file)).subarray(0,64);assert.equal(Buffer.from(await (await fetch(route,{headers:{Range:'bytes=0-63'}})).arrayBuffer()).compare(expected),0);}
 const mp3=origin+'/core/assets/music/background/midnight-velvet.mp3';assert.equal((await fetch(mp3,{headers:{Range:'bytes=-32'}})).status,206);for(const range of ['bytes=999999999999-','bytes=1-0','bytes=0-1,5-6','bytes=-0','bytes=-'])assert.equal((await fetch(mp3,{headers:{Range:range}})).status,416,range);
 for(const script of ['music-catalog.js','music-events.js'])assert.equal((await fetch(origin+'/core/'+script,{headers:{Cookie:cookie}})).status,200);
 assert.equal((await fetch(origin+'/question-bank/bank.json')).status,404);assert.equal((await fetch(origin+'/core/assets/music/background/missing.mp3')).status,404);
 for (const retired of ['quiz','cat-jazz','cat-clarinet','candles']) assert.equal((await fetch(origin+'/core/assets/music/background/'+retired+'.mp3')).status,404,retired);
});
