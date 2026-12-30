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
   assert.ok(q.card.image?.src && q.card.image.alt,q.card.id);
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
 assert.deepEqual(published.final,{category:draft.final.category,question:draft.final.question,answer:draft.final.answer,image:draft.final.image,answerImage:draft.final.answerImage});
 const cards=draft.themes.flatMap(topic=>topic.questions.map(q=>q.card));
 for(const card of [...cards,published.final]){
  const id=card.id || 'kimr-santa final';
  assert.ok(card.image?.src && card.image.alt,id);
  assert.ok(card.answerImage?.src && card.answerImage.alt,id);
  assert.notEqual(card.image.src,card.answerImage.src,id);
  const clue=fs.readFileSync(path.join(shared,card.image.src));
  const answer=fs.readFileSync(path.join(shared,card.answerImage.src));
  assert.ok(clue.length>100 && answer.length>100,id);
  assert.ok(!clue.equals(answer),id);
 }
 const trace=draft.credits.find(credit=>credit.file==='media/questions/kimr-trace-04.jpg');
 assert.equal(trace.author,'Rosser1954');
 assert.equal(trace.license,'CC BY-SA 4.0');
 assert.equal(trace.source,'https://commons.wikimedia.org/wiki/File:Scots_pine_cone_stripped_by_a_grey_squirrel.jpg');
 assert.equal(draft.credits.find(credit=>credit.file==='media/questions/kimr-place-04.jpg').author,'A.Savin, Wikipedia');
 assert.ok(draft.credits.length>=7);
 for(const credit of draft.credits){
  assert.ok(credit.author && credit.source && credit.license,credit.file);
  assert.ok(fs.existsSync(path.join(shared,credit.file)));
 }
});

test('the three named data sets are sorted, disjoint, and all three are playable',()=>{
 const { sortedSets, isPlayableSet, bankForSet, generate } = require('../core/question-bank.js');
 assert.deepEqual(sets.sets.map(set=>set.name),['Кимрский Санта','Могучий Русский Санта','Тест']);
 assert.deepEqual(sortedSets(sets.sets.slice().reverse()).map(set=>set.name),sets.sets.map(set=>set.name));
 const [kimr, mighty, testSet] = sets.sets;
 assert.equal(isPlayableSet(mighty),true);
 assert.equal(mighty.rounds.length,2);
 assert.ok(mighty.final.category && mighty.final.question && mighty.final.answer);
 assert.equal(isPlayableSet(kimr),true);
 assert.equal(isPlayableSet(testSet),true);
 const ids = set=>new Set(set.rounds.flatMap(round=>round.themeIds));
 const testIds = ids(testSet), kimrIds = ids(kimr), mightyIds = ids(mighty);
 assert.equal(testIds.size,25);
 assert.equal(kimrIds.size,15);
 assert.ok([...testIds].every(id=>!kimrIds.has(id)));
 assert.equal(mightyIds.size,10);
 assert.ok([...mightyIds].every(id=>!testIds.has(id)&&!kimrIds.has(id)));
 assert.deepEqual(new Set([...testIds,...kimrIds,...mightyIds]),new Set(bank.topics.map(topic=>topic.id)));
 const testBank = bankForSet(bank,testSet);
 const testQuestionIds = new Set(testBank.topics.flatMap(topic=>topic.questions.map(q=>q.id)));
 const kimrQuestionIds = new Set(bankForSet(bank,kimr).topics.flatMap(topic=>topic.questions.map(q=>q.id)));
 assert.equal(testQuestionIds.size,125);
 assert.equal(kimrQuestionIds.size,75);
 assert.ok([...testQuestionIds].every(id=>!kimrQuestionIds.has(id)));
 assert.ok(generate(testBank,5).flatMap(round=>round.topics).every(topic=>testIds.has(topic.id)));
 assert.notDeepEqual(testSet.final,kimr.final);
 assert.notDeepEqual(mighty.final,kimr.final);
 assert.notDeepEqual(mighty.final,testSet.final);
 const mightyBank = bankForSet(bank,mighty);
 const mightyQuestions = mightyBank.topics.flatMap(topic=>topic.questions);
 assert.equal(mightyQuestions.length,50);
 assert.equal(new Set(mightyQuestions.map(q=>q.id)).size,50);
 assert.ok(mightyQuestions.every(q=>!testQuestionIds.has(q.id)&&!kimrQuestionIds.has(q.id)));
 assert.ok(generate(mightyBank,2).flatMap(round=>round.topics).every(topic=>mightyIds.has(topic.id)));
});

test('Mighty Santa has all approved image-backed cards, linked editorial draft, and final',()=>{
 const draft=JSON.parse(fs.readFileSync(path.join(shared,'drafts','mighty-russian-santa.json'),'utf8'));
 const mighty=sets.sets.find(set=>set.id===draft.id);
 assert.equal(draft.status,'playable');
 assert.deepEqual(mighty.rounds,draft.rounds);
 assert.deepEqual(mighty.rounds.flatMap(r=>r.themeIds),draft.themes.map(t=>t.id));
 assert.equal(draft.themes.length,10);
 const all=[];
 for(const topic of draft.themes){
  assert.deepEqual(topic.questions.map(q=>q.card.value),[100,200,300,400,500]);
  assert.deepEqual(bank.topics.find(t=>t.id===topic.id).questions,topic.questions.map(q=>q.card));
  for(const q of topic.questions){assert.ok(!q.pendingClue&&!q.pendingAnswer);all.push(q.card);}
 }
 assert.equal(all.filter(q=>q.special?.type==='cat').length,2);
 assert.equal(all.filter(q=>q.special?.type==='auction').length,2);
 assert.equal(mighty.final.answer,'Душ');
 assert.deepEqual(mighty.final.image,draft.final.image);
 const images=[...all.map(q=>q.image),mighty.final.image];
 assert.equal(new Set(images.map(i=>i.src)).size,51);
 for(const img of images){
  assert.ok(img.alt);
  const bytes=fs.readFileSync(path.join(shared,img.src));
  assert.equal(bytes.readUInt16BE(0),0xffd8);
  assert.ok(bytes.length>1000&&bytes.length<=320*1024,img.src);
  assert.ok(draft.credits.some(c=>c.file===img.src));
 }
});
