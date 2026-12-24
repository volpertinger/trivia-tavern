'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {runInNewContext}=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');

test('game settings opens the shared local soundtrack selector without submitting the room settings',()=>{
  const app=read('core/app.js'),start=app.indexOf('  function openSettings()'),end=app.indexOf('  function canEditQuestionSetup()',start);
  assert.ok(start>=0 && end>start);
  let html,opened=0;
  const elements=Object.fromEntries(['configure-music','cancel-settings','game-settings'].map(id=>[id,{}]));
  const context={room:{},settings:{minPlayers:2,maxPlayers:12,questionSeconds:20,answerSeconds:10,finalSeconds:30},
    stage:{openMusicSettings(){opened++;}},heading:x=>x,open:x=>{html=x;},close(){},el:id=>elements[id]};
  runInNewContext(app.slice(start,end)+'\nopenSettings();',context);
  assert.match(html,/<button type="button" id="configure-music" aria-haspopup="dialog">/);
  elements['configure-music'].onclick();
  assert.equal(opened,1);
});

test('shared soundtrack selector shows current catalog, permits selection and persists it',()=>{
  let layer,dialog,selected;
  const catalog=[{id:'first',title:'First track',kind:'background'},{id:'second',title:'Second track',kind:'background'}];
  const inputs=catalog.map(t=>({value:t.id,checked:false}));
  const volume={value:100},output={};
  const form={elements:{musicVolume:volume},querySelector:()=>output,
    querySelectorAll:selector=>selector.endsWith(':checked')?inputs.filter(i=>i.checked):inputs};
  const storage=new Map();
  const document={getElementById:id=>id==='tavern-background'?layer:null,
    createElement:tag=>tag==='dialog'?{setAttribute(){},querySelector:q=>q==='form'?form:{},showModal(){this.open=true;},remove(){}}:{style:{},setAttribute(){}},
    body:{style:{},toggleAttribute(){},prepend:v=>{layer=v;},append:v=>{dialog=v;}}};
  const window={quizMusic:{catalog,setVolume(){},setPlaylist:ids=>{selected=Array.from(ids);}}};
  runInNewContext(read('core/stage.js'),{document,window,location:{protocol:'http:'},gameContent:{},
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)}});
  window.quizStage.openMusicSettings();
  assert.equal(dialog.open,true);
  assert.match(dialog.innerHTML,/First track/);
  assert.match(dialog.innerHTML,/Second track/);
  assert.ok(inputs.every(i=>i.checked));
  inputs[1].checked=false;
  form.oninput({target:inputs[1]});
  assert.deepEqual(selected,['first']);
  assert.deepEqual(JSON.parse(storage.get('trivia-tavern:music-playlist')).enabled,['first']);
});

