'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{existsSync}=require('node:fs'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{pathToFileURL}=require('node:url'),{createServer}=require('node:http');
const {openTestBrowser}=require('./browser-helper.cjs');
const root=path.resolve(__dirname,'..');
const browser=process.env.TRIVIA_BROWSER||['/usr/bin/google-chrome','/usr/bin/chromium','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const html=`<!doctype html><meta charset="utf-8"><output id="result">pending</output>
<script src="../../core/music-catalog.js"></script><script src="../../core/music.js"></script><script>
(async()=>{try{const media=[],Native=window.Audio;window.Audio=class extends Native{constructor(src){super(src);media.push(this);}};const m=window.quizMusic;m.setVolume(0);m.setPlaylist(['quiz','list','answer-timeout','game-end']);if(!await m.play('quiz'))throw Error('background did not play');if(media[0].readyState<2)throw Error('MP3 not decoded');await new Promise(r=>setTimeout(r,150));const position=media[0].currentTime;await m.cue('answer-timeout','turn');if(media.length!==2)throw Error('cue/background separation');m.cancelEvents();if(media[0].currentTime<position-.01)throw Error('position lost');m.skip();await new Promise(r=>setTimeout(r,100));if(!media.at(-1).src.endsWith('/background/list.mp3'))throw Error('skip failed');await m.cue('game-end','end');m.cancelEvents();if(await m.play('quiz'))throw Error('game-end resumed');m.newGame();if(!await m.play('quiz'))throw Error('new game failed');m.stop();document.getElementById('result').textContent='passed';}catch(e){document.getElementById('result').textContent='failed: '+e.message;}})();
</script>`;
test('real browser decodes packaged MP3s and preserves playback state over HTTP and file URLs',{skip:!browser,timeout:60000},async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'trivia-music-browser-'));const fixture=path.join(root,'games/demo','music-smoke-'+path.basename(directory)+'.html');await fs.writeFile(fixture,html);t.after(async()=>{await fs.unlink(fixture).catch(()=>{});await fs.rm(directory,{recursive:true,force:true});});
 const server=createServer(async(req,res)=>{try{const file=path.resolve(root,'.'+decodeURI(req.url));if(!file.startsWith(root+path.sep))throw Error('path');const b=await fs.readFile(file);res.setHeader('Content-Type',file.endsWith('.mp3')?'audio/mpeg':file.endsWith('.js')?'text/javascript':'text/html');res.end(b);}catch{res.statusCode=404;res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const newPage=await openTestBrowser(t);
 for(const url of [pathToFileURL(fixture).href,'http://127.0.0.1:'+server.address().port+'/games/demo/'+path.basename(fixture)]){
 const page=await newPage(url); await page.wait('Boolean(document.getElementById("result") && document.getElementById("result").textContent !== "pending")','audio smoke completion');const result=await page.evaluate('document.getElementById("result").textContent');assert.equal(result,'passed',url+': '+result);}

});
