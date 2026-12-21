'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{runInNewContext}=require('node:vm');
function boot(values){let layer;const media=[];class Audio{constructor(src){this.src=src;media.push(this);}play(){return Promise.resolve();}pause(){}}const buttons=Object.fromEntries(['sound','next-track','track-name'].map(id=>[id,{before(){},setAttribute(){}}]));const document={getElementById:id=>id==='tavern-background'?layer:buttons[id],createElement:()=>({style:{},setAttribute(){}}),body:{style:{},toggleAttribute(){},prepend:v=>{layer=v;}}};const window={Audio};const context={window,document,location:{protocol:'http:'},gameContent:{},localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}};for(const file of ['music-catalog.js','music-events.js','music.js','stage.js'])runInNewContext(fs.readFileSync(path.join(__dirname,'../core',file),'utf8'),context);window.quizStage.connect();return{window,media,buttons};}
const flush=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};
test('host mute writes versioned settings and remains muted after page reload',async()=>{
 const key='trivia-tavern:music-playlist',values=new Map([[key,JSON.stringify({version:2,enabled:['quiz','answer-timeout'],muted:false})]]);let app=boot(values);app.window.quizStage.play('quiz');await flush();assert.equal(app.media.length,1);app.buttons.sound.onclick();assert.equal(JSON.parse(values.get(key)).muted,true);app=boot(values);app.window.quizStage.play('quiz');app.window.quizStage.cue('answer-timeout','a');await flush();assert.equal(app.media.length,0);app.buttons.sound.onclick();await flush();assert.equal(JSON.parse(values.get(key)).muted,false);assert.equal(app.media.length,1);
});
test('a previously empty playlist stays empty on host startup',async()=>{const values=new Map([['trivia-tavern:music-playlist','[]']]),app=boot(values);app.window.quizStage.play('opening');app.window.quizStage.cue('answer-timeout','b');await flush();assert.equal(app.media.length,0);assert.equal(JSON.parse(values.get('trivia-tavern:music-playlist')).enabled.length,0);});

test('muting during a background track resumes the same audio item',async()=>{
 const values=new Map([['trivia-tavern:music-playlist',JSON.stringify(['quiz'])]]),app=boot(values);
 app.window.quizStage.play('quiz');await flush();
 assert.equal(app.media.length,1);
 const original=app.media[0];original.currentTime=17;
 app.buttons.sound.onclick();await flush();
 assert.equal(app.window.quizMusic.enabled,false);
 app.buttons.sound.onclick();await flush();
 assert.equal(app.window.quizMusic.enabled,true);
 assert.equal(app.media.length,1);
 assert.equal(original.currentTime,17);
});
