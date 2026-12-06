'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const stage=read('core/stage.js');
for(const file of ['core/stage.js','core/app.js','games/polnoch/content.js']) test('syntax '+file,()=>assert.doesNotThrow(()=>new Function(read(file))));
function boot(saved){
 let layer, published;
 const window={quizRoom:{publish:v=>published=v}};
 const document={getElementById:id=>id==='tavern-background'?layer:null,createElement:()=>({style:{},setAttribute(){}}),body:{classList:{contains:()=>false},style:{},prepend:v=>layer=v}};
 new Function('window','document','location','localStorage','gameContent',stage)(window,document,{protocol:'http:',origin:'http://localhost'},{getItem:()=>saved},{});
 window.quizStage.publish({mode:'quiz'});
 return {appearance:published.appearance,style:layer.style};
}
const defaults={background:'winter',backgroundDim:.45,backgroundBlur:0,showTopicCovers:true,showAnswerImages:true};
test('default appearance',()=>assert.deepEqual(boot(null).appearance,defaults));
test('saved settings and clamping',()=>assert.deepEqual(boot(JSON.stringify({background:'magic',backgroundDim:2,backgroundBlur:-4,showTopicCovers:false})).appearance,{...defaults,background:'magic',backgroundDim:.9,showTopicCovers:false}));
test('corrupt storage',()=>assert.deepEqual(boot('{bad').appearance,defaults));
test('invalid background',()=>assert.equal(boot(JSON.stringify({background:'../../bad'})).appearance.background,'winter'));
test('background style',()=>{const s=boot(null).style;assert.match(s.backgroundImage,/winter\.webp/);assert.match(s.backgroundImage,/0\.45/);assert.equal(s.filter,'blur(0px)');});
test('all background files exist',()=>{for(const name of ['classic','winter','travelers','royal','magic'])assert.ok(fs.existsSync(path.join(root,'core/assets/backgrounds',name+'.webp')), 'Missing '+name+'.webp');});
test('all topic covers declared and present',()=>{const c=new Function(read('games/polnoch/content.js')+'\nreturn gameContent;')();assert.equal(c.media.topics?.length,c.quiz.length);for(const cover of c.media.topics)assert.ok(fs.existsSync(path.join(root,'games/polnoch',cover.src)),cover.src);});
