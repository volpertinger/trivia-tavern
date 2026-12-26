'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{runInNewContext}=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const load=()=>{const window={};for(const f of ['music-catalog.js','music-events.js'])runInNewContext(read('core/'+f),{window});return window;};
test('exactly three selected backgrounds are defaults, while all six cues remain enabled',()=>{
 const {quizMusicCatalog:c,TriviaMusicEvents:e}=load();
 const manifest=JSON.parse(read('core/assets/music/manifest.json'));
 const newIds=['midnight-velvet','fireside-waltz','the-swinging-cat'];
 const cues=['opening','topics','round-transition','question-timeout','answer-timeout','game-end'];
 assert.deepEqual(Array.from(c.filter(t=>t.kind==='background').map(t=>t.id)),newIds);
 assert.deepEqual(Array.from(c.filter(t=>t.kind==='background'&&t.defaultEnabled).map(t=>t.id)),newIds);
 assert.deepEqual(Array.from(c.filter(t=>t.kind==='cue'&&t.defaultEnabled).map(t=>t.id)),cues);
 for(const t of c)assert.equal(t.defaultEnabled,manifest.assets.find(a=>a.id===t.id).defaultEnabled);
 const defaults=e.preferences(null,c).enabled;
 assert.deepEqual(Array.from(defaults),[...newIds,...cues]);
 for (const version of [2,3]) {
   const old=e.preferences({version,enabled:['quiz','cat-jazz','answer-timeout'],muted:true,launchRoomId:'old-room'},c);
   assert.deepEqual(Array.from(old.enabled),[...newIds,'answer-timeout']);
   assert.equal(old.muted,true);
   assert.equal(old.launchRoomId,'old-room');
   assert.deepEqual(Array.from(e.preferences({version,enabled:[],muted:false},c).enabled),[]);
   assert.deepEqual(Array.from(e.preferences({version,enabled:['opening'],muted:false},c).enabled),['opening']);
   assert.deepEqual(Array.from(e.preferences({version,enabled:['quiz','fireside-waltz'],muted:false},c).enabled),['fireside-waltz']);
 }
 assert.deepEqual(Array.from(e.preferences({version:3,enabled:['the-swinging-cat'],muted:false},c).enabled),['the-swinging-cat']);
});

test('launcher selection is applied once per room and supports empty or old playlists',()=>{
 const window=load();const stored=new Map();let layer,selected;
 window.quizMusic={catalog:window.quizMusicCatalog,setVolume(){},setPlaylist:ids=>{selected=Array.from(ids);}};
 const document={getElementById:id=>id==='tavern-background'?layer:null,createElement:()=>({style:{},setAttribute(){}}),body:{style:{},toggleAttribute(){},prepend:v=>{layer=v;}}};
 const boot=()=>runInNewContext(read('core/stage.js'),{window,document,location:{protocol:'http:'},gameContent:{},localStorage:{getItem:key=>stored.get(key)??null,setItem:(key,value)=>stored.set(key,value)}});
 const bg=()=>selected.filter(id=>window.quizMusicCatalog.find(t=>t.id===id).kind==='background');
 boot();assert.deepEqual(bg(),['midnight-velvet','fireside-waltz','the-swinging-cat']);
 window.quizStage.applyLaunchMusic(['fireside-waltz'],'room-one');assert.deepEqual(bg(),['fireside-waltz']);
 window.quizStage.applyLaunchMusic(['midnight-velvet'],'room-one');assert.deepEqual(bg(),['fireside-waltz']);
 boot();window.quizStage.applyLaunchMusic(['midnight-velvet'],'room-one');assert.deepEqual(bg(),['fireside-waltz']);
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
