'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const {validateBank}=require('../core/question-bank.js');
const root=path.resolve(__dirname,'..');
const dir=path.join(root,'games','polnoch','questions');
const shared = path.join(root, 'question-bank');
const bank=JSON.parse(fs.readFileSync(path.join(shared,'bank.json'),'utf8'));
const sets=JSON.parse(fs.readFileSync(path.join(dir,'sets.json'),'utf8'));
test('repository bank contains complete topics for at least five rounds',()=>{
 assert.ok(bank.topics.length>=25);
 assert.deepEqual(validateBank(bank),[]);
});
test('every topic image exists and every prepared round references five valid topics',()=>{
 for(const topic of bank.topics){
  assert.ok(fs.existsSync(path.join(shared,topic.illustration)),topic.id);
  assert.ok(topic.description.length<=256,topic.id);
 }
 assert.ok(sets.sets.length>=2);
 assert.equal(new Set(sets.sets.map(set=>set.name)).size,sets.sets.length);
 assert.equal(new Set(sets.sets.map(set=>set.id)).size,sets.sets.length);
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
 assert.deepEqual(JSON.parse(JSON.stringify(context.window.gameQuestionBank)), {
   ...bank,
   topics: bank.topics.map(topic => ({ ...topic, illustration: '../../question-bank/' + topic.illustration }))
 });
 assert.deepEqual(JSON.parse(JSON.stringify(context.window.gameQuestionSets)),sets);
});

test('retired game questions retain answers and illustrations in the shared bank', () => {
 const { questions } = JSON.parse(fs.readFileSync(path.join(shared, 'additional-questions.json'), 'utf8'));
 assert.equal(questions.length, 12);
 assert.equal(new Set(questions.map(question => question.id)).size, questions.length);
 for (const [pack, numbers, lists] of [['polnoch', 6, 4], ['demo', 1, 1]]) {
  const entries = questions.filter(question => question.sourcePack === pack);
  assert.equal(entries.filter(question => question.type === 'number').length, numbers);
  assert.equal(entries.filter(question => question.type === 'list').length, lists);
  for (const entry of entries) {
   assert.ok(entry.question && entry.image.alt);
   assert.ok(fs.existsSync(path.join(shared, entry.image.src)), entry.id);
   if (entry.type === 'number') {
    assert.ok(Number.isFinite(entry.answer) && entry.explanation);
   } else {
    assert.equal(entry.answer.length, 6);
    assert.equal(new Set(entry.answer).size, 6);
   }
  }
 }
});

test('Kimr Santa contains all 75 playable cards and a published three-round set',()=>{
 const draft=JSON.parse(fs.readFileSync(path.join(shared,'drafts','kimr-santa.json'),'utf8'));
 assert.equal(draft.name,'Кимрский Санта');
 assert.equal(draft.status,'playable');
 assert.equal(draft.rounds.length,3);
 assert.equal(draft.themes.length,15);
 assert.deepEqual(draft.rounds.flatMap(round=>round.themeIds),draft.themes.map(topic=>topic.id));
 assert.equal(new Set(draft.themes.map(topic=>topic.id)).size,15);
 assert.ok(draft.final.question && draft.final.answer && draft.final.category);
 for(const topic of draft.themes){
  assert.deepEqual(topic.questions.map(q=>q.card.value),[100,200,300,400,500]);
  assert.equal(topic.status,'playable',topic.id);
  const active=bank.topics.find(t=>t.id===topic.id);
  if(topic.status==='playable'){
   assert.ok(active,topic.id);
   assert.deepEqual(active.questions,topic.questions.map(q=>q.card));
   assert.ok(topic.questions.every(q=>!q.pendingClue && !q.pendingAnswer));
  }else{
   assert.equal(active,undefined,topic.id);
   assert.ok(topic.questions.some(q=>q.pendingClue || q.pendingAnswer));
  }
  for(const q of topic.questions){
   assert.ok(q.card.answer,q.card.id);
   for(const image of [q.card.image,q.card.answerImage].filter(Boolean)){
    assert.ok(fs.statSync(path.join(shared,image.src)).size>100,q.card.id);
    assert.ok(image.alt,q.card.id);
   }
  }
 }
 const published=sets.sets.find(set=>set.id===draft.id);
 assert.ok(published);
 assert.equal(published.name,draft.name);
 assert.deepEqual(published.rounds,draft.rounds);
 assert.deepEqual(published.final,{category:draft.final.category,question:draft.final.question,answer:draft.final.answer});
 assert.ok(draft.credits.length>=7);
 for(const credit of draft.credits){
  assert.ok(credit.author && credit.source && credit.license,credit.file);
  assert.ok(fs.existsSync(path.join(shared,credit.file)));
 }
});

test('the three named data sets are sorted, disjoint, and the future set has no questions',()=>{
 const { sortedSets, isPlayableSet, bankForSet, generate } = require('../core/question-bank.js');
 assert.deepEqual(sets.sets.map(set=>set.name),['Кимрский Санта','Могучий Русский Санта','Тест']);
 assert.deepEqual(sortedSets(sets.sets.slice().reverse()).map(set=>set.name),sets.sets.map(set=>set.name));
 const [kimr, future, testSet] = sets.sets;
 assert.equal(future.status,'draft');
 assert.deepEqual(future.rounds,[]);
 assert.equal(future.final,null);
 assert.equal(isPlayableSet(future),false);
 assert.throws(()=>bankForSet(bank,future),/не готов/);
 assert.equal(isPlayableSet(kimr),true);
 assert.equal(isPlayableSet(testSet),true);
 const ids = set=>new Set(set.rounds.flatMap(round=>round.themeIds));
 const testIds = ids(testSet), kimrIds = ids(kimr);
 assert.equal(testIds.size,25);
 assert.equal(kimrIds.size,15);
 assert.ok([...testIds].every(id=>!kimrIds.has(id)));
 assert.deepEqual(new Set([...testIds,...kimrIds]),new Set(bank.topics.map(topic=>topic.id)));
 const testBank = bankForSet(bank,testSet);
 const testQuestionIds = new Set(testBank.topics.flatMap(topic=>topic.questions.map(q=>q.id)));
 const kimrQuestionIds = new Set(bankForSet(bank,kimr).topics.flatMap(topic=>topic.questions.map(q=>q.id)));
 assert.equal(testQuestionIds.size,125);
 assert.equal(kimrQuestionIds.size,75);
 assert.ok([...testQuestionIds].every(id=>!kimrQuestionIds.has(id)));
 assert.ok(generate(testBank,5).flatMap(round=>round.topics).every(topic=>testIds.has(topic.id)));
 assert.notDeepEqual(testSet.final,kimr.final);
});
