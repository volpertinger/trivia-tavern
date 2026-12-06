'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const {validateBank}=require('../core/question-bank.js');
const root=path.resolve(__dirname,'..');
const dir=path.join(root,'games','polnoch','questions');
const bank=JSON.parse(fs.readFileSync(path.join(dir,'bank.json'),'utf8'));
const sets=JSON.parse(fs.readFileSync(path.join(dir,'sets.json'),'utf8'));
test('repository bank contains 25 complete topics for five rounds',()=>{
 assert.equal(bank.topics.length,25);
 assert.equal(bank.topics.reduce((n,t)=>n+t.questions.length,0),125);
 assert.deepEqual(validateBank(bank),[]);
});
test('every topic image exists and every prepared round references five valid topics',()=>{
 for(const topic of bank.topics){
  assert.ok(fs.existsSync(path.join(root,'games','polnoch',topic.illustration)),topic.id);
  assert.ok(topic.description.length<=256,topic.id);
 }
 assert.equal(sets.sets.length,2);
 assert.equal(new Set(sets.sets.map(set=>set.name)).size,2);
 for(const set of sets.sets)for(const round of set.rounds){
  assert.equal(round.themeIds.length,5);
  assert.equal(new Set(round.themeIds).size,5);
  assert.ok(round.themeIds.every(id=>bank.topics.some(topic=>topic.id===id)));
 }
});
test('generated browser data stays synchronized with canonical JSON',()=>{
 const context={window:{}};
 vm.runInNewContext(fs.readFileSync(path.join(root,'games','polnoch','questions.js'),'utf8'),context);
 vm.runInNewContext(fs.readFileSync(path.join(root,'games','polnoch','question-sets.js'),'utf8'),context);
 assert.deepEqual(JSON.parse(JSON.stringify(context.window.gameQuestionBank)),bank);
 assert.deepEqual(JSON.parse(JSON.stringify(context.window.gameQuestionSets)),sets);
});
