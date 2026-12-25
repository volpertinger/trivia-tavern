'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { validateContent } = require('../core/question-content/validate.cjs');
const { planEdits } = require('../studio/services/editing.cjs');
const root = path.resolve(__dirname, '..');
const load = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const data = () => ({
  bank: load('question-bank/bank.json'),
  setsByPack: { polnoch: load('games/polnoch/questions/sets.json') },
  drafts: ['kimr-santa', 'mighty-russian-santa'].map(id => load('question-bank/drafts/' + id + '.json')),
  archive: load('question-bank/additional-questions.json')
});
const fixed = {
  'kimr-ai-patents-100': 'kimr-ai-patents-100.png',
  'kimr-ai-patents-200': 'kimr-ai-patents-200.png',
  'kimr-ai-patents-300': 'kimr-ai-patents-300-audit-clue.jpg',
  'kimr-ai-patents-500': 'kimr-ai-patents-500-audit-clue.jpg',
  'kimr-vintage-ads-100': 'kimr-vintage-ads-100-answer.png',
  'kimr-vintage-ads-200': 'kimr-vintage-ads-200-answer.png',
  'kimr-vintage-ads-300': 'kimr-vintage-ads-300-answer.png',
  'mighty-ai-cinema-100': 'mighty-ai-cinema-100.jpg',
  'mighty-ai-cinema-200': 'mighty-ai-cinema-200.jpg',
  'mighty-ai-restaurant-100': 'mighty-ai-restaurant-100.jpg',
  'mighty-ai-restaurant-300': 'mighty-ai-restaurant-300.jpg',
  'mighty-ai-restaurant-500': 'mighty-ai-restaurant-500.jpg',
  'mighty-literature-500': 'mighty-literature-500.jpg',
  'mighty-final': 'mighty-final.jpg'
};
const dir = 'media/questions/';
test('approved spoiler corrections keep separate real clue and answer files in canonical data', () => {
  const d = data();
  const cards = new Map(d.bank.topics.flatMap(t => t.questions.map(q => [q.id, q])));
  cards.set('mighty-final', d.setsByPack.polnoch.sets.find(s => s.id === 'mighty-russian-santa').final);
  for (const [id, answer] of Object.entries(fixed)) {
    const card = cards.get(id);
    assert.equal(card.image.src, dir + id + '-indirect.jpg', id);
    assert.equal(card.answerImage.src, dir + answer, id);
    const clueFile = fs.readFileSync(path.join(root, 'question-bank', card.image.src));
    const answerFile = fs.readFileSync(path.join(root, 'question-bank', card.answerImage.src));
    assert.equal(clueFile.readUInt16BE(0), 0xffd8);
    assert.ok(clueFile.length > 1000 && clueFile.length <= 320 * 1024, id);
    assert.notDeepEqual(clueFile, answerFile, id);
  }
  const result = validateContent(d, {mediaExists: p => fs.existsSync(path.join(root,p))});
  assert.deepEqual(result.issues.filter(i => i.severity === 'error'), []);
  const refs = result.indexes.media.get('question-bank/' + dir + fixed['mighty-final']);
  assert.ok(refs.some(r => r.location === 'set' && r.field === 'final.answerImage.src'));
  assert.ok(refs.some(r => r.location === 'draft' && r.field === 'final.answerImage.src'));
});

test('final answer media validation rejects unsafe paths, missing files and draft divergence', () => {
  const d = data();
  const final = d.setsByPack.polnoch.sets.find(s => s.id === 'mighty-russian-santa').final;
  final.answerImage = {src:'../outside.jpg',alt:'Answer'};
  assert.ok(validateContent(d).issues.some(i => i.code === 'media.path' && i.field === 'final.answerImage.src'));
  assert.ok(validateContent(d).issues.some(i => i.code === 'draft.setConflict'));
  final.answerImage = {src:dir+'missing-visual-spoiler-test.jpg',alt:''};
  const issues = validateContent(d,{mediaExists:p=>fs.existsSync(path.join(root,p))}).issues;
  assert.ok(issues.some(i=>i.code==='final.answerImage'));
  assert.ok(issues.some(i=>i.code==='media.missing' && i.field==='final.answerImage.src'));
});

test('Studio preserves both linked final image fields while editing text', () => {
  const d = data(), result = validateContent(d);
  const media = Object.fromEntries([...result.indexes.media.keys()].map(p => [p,'hash']));
  const final = d.setsByPack.polnoch.sets.find(s => s.id === 'mighty-russian-santa').final;
  const r = planEdits(d,[{type:'promoteSet',pack:'polnoch',setId:'mighty-russian-santa',
    set:{final:{category:final.category,question:final.question+' ',answer:final.answer}}}],{media});
  const next = r.data.setsByPack.polnoch.sets.find(s=>s.id==='mighty-russian-santa').final;
  assert.deepEqual(next.image,final.image);
  assert.deepEqual(next.answerImage,final.answerImage);
  assert.deepEqual(r.data.drafts.find(s=>s.id==='mighty-russian-santa').final.answerImage,final.answerImage);
});

test('final tuple and offline test preview do not publish answer art until reveal', () => {
  const source = fs.readFileSync(path.join(root,'core/app.js'),'utf8');
  const tuple = compileFunction(source.slice(source.indexOf('  function finalTuple('),
    source.indexOf('  function selectFinal('))+'return finalTuple;',[])();
  const set = data().setsByPack.polnoch.sets.find(s=>s.id==='mighty-russian-santa');
  const [label, question, answer, clue, art] = tuple(set);
  assert.equal(clue.src,'../../question-bank/'+set.final.image.src);
  assert.equal(art.src,'../../question-bank/'+set.final.answerImage.src);
  assert.equal(tuple({final:{category:'F',question:'Q',answer:'A'}}).length,3);
  const nodes = {reveal:{},commit:{},close:{},'test-answer':{hidden:true}};
  const published = [], markup = [];
  const scene = {};
  const ctx = {openQuestionDialog:()=>{},heading:String,escapeText:String,questionMarkup:()=>'',timerMarkup:()=>'',
    present:(...args)=>published.push(args),startTimer:()=>{},settings:{finalSeconds:30},el:k=>nodes[k],
    stopTimer:()=>{},answerMarkup:(...args)=>{markup.push(args);return 'Answer';},revealAnswer:()=>{},
    scene,resolveAnswerImage:(_,a)=>a,publish:()=>{},commit:()=>{}};
  const preview = compileFunction(source.slice(source.indexOf('  function openTestPreview('),
    source.indexOf('  function openRoomPreview('))+'return openTestPreview;',Object.keys(ctx))(...Object.values(ctx));
  preview(label,question,answer,clue,null,true,undefined,art);
  assert.equal(published[0][2],clue);
  assert.ok(!published[0].includes(art));
  assert.equal(scene.answerImage,undefined);
  nodes.reveal.onclick();
  assert.equal(markup[0].at(-1),art);
  assert.equal(scene.answerImage,art);
});
