'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{runInNewContext}=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const load=()=>{const window={};for(const f of ['music-catalog.js','music-events.js'])runInNewContext(read('core/'+f),{window});return window;};
test('the two new backgrounds are the only defaults, while all six cues remain enabled',()=>{
 const {quizMusicCatalog:c,TriviaMusicEvents:e}=load();
 const manifest=JSON.parse(read('core/assets/music/manifest.json'));
 assert.deepEqual(Array.from(c.filter(t=>t.kind==='background'&&t.defaultEnabled).map(t=>t.id)),['cat-jazz','cat-clarinet']);
 assert.equal(c.filter(t=>t.kind==='background'&&!t.defaultEnabled).length,10);
 assert.equal(c.filter(t=>t.kind==='cue'&&t.defaultEnabled).length,6);
 for(const t of c)assert.equal(t.defaultEnabled,manifest.assets.find(a=>a.id===t.id).defaultEnabled);
 const defaults=e.preferences(null,c).enabled;
 assert.deepEqual(Array.from(defaults.filter(id=>c.find(t=>t.id===id).kind==='background')),['cat-jazz','cat-clarinet']);
 const old=c.filter(t=>!t.id.startsWith('cat-')).map(t=>t.id);
 assert.deepEqual(Array.from(e.preferences({version:2,enabled:old,muted:true},c).enabled),Array.from(defaults));
 assert.equal(e.preferences({version:2,enabled:old,muted:true},c).muted,true);
 assert.deepEqual(Array.from(e.preferences({version:2,enabled:['quiz'],muted:false},c).enabled),['quiz']);
 assert.deepEqual(Array.from(e.preferences({version:3,enabled:[],muted:false},c).enabled),[]);
});
test('launcher selection is applied once per room and supports empty or old playlists',()=>{
 const window=load();const stored=new Map();let layer,selected;
 window.quizMusic={catalog:window.quizMusicCatalog,setVolume(){},setPlaylist:ids=>{selected=Array.from(ids);}};
 const document={getElementById:id=>id==='tavern-background'?layer:null,createElement:()=>({style:{},setAttribute(){}}),body:{style:{},toggleAttribute(){},prepend:v=>{layer=v;}}};
 const boot=()=>runInNewContext(read('core/stage.js'),{window,document,location:{protocol:'http:'},gameContent:{},localStorage:{getItem:key=>stored.get(key)??null,setItem:(key,value)=>stored.set(key,value)}});
 const bg=()=>selected.filter(id=>window.quizMusicCatalog.find(t=>t.id===id).kind==='background');
 boot();assert.deepEqual(bg(),['cat-jazz','cat-clarinet']);
 window.quizStage.applyLaunchMusic(['quiz'],'room-one');assert.deepEqual(bg(),['quiz']);
 window.quizStage.applyLaunchMusic(['cat-jazz'],'room-one');assert.deepEqual(bg(),['quiz']);
 boot();window.quizStage.applyLaunchMusic(['cat-jazz'],'room-one');assert.deepEqual(bg(),['quiz']);
 window.quizStage.applyLaunchMusic([],'room-two');assert.deepEqual(bg(),[]);assert.equal(selected.length,6);
});
test('launcher reads the manifest and sends checked IDs rather than track names',()=>{
 const launcher=read('windows/Launcher.cs');
 assert.match(launcher,/CheckedListBox musicTracks/);
 assert.match(launcher,/GetItemChecked\(i\)/);
 assert.match(launcher,/musicTracks = SelectedMusicTracks\(\)/);
 assert.match(launcher,/defaultEnabled/);
 const app=read('core/app.js');assert.match(app,/applyLaunchMusic\?\.\(view\.launchSetup\?\.musicTracks, view\.roomId\)/);
});
