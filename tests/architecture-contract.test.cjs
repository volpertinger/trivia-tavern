'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { compileFunction } = require('node:vm');
const { buildCatalog, catalogMatchesSetup, createBoard, validContext, updateBoard, settleBoard } = require('../core/room-state.cjs');
const { stakeLimit, stakeDelta, auctionOrder } = require('../core/turns.js');
const { validateContent } = require('../core/question-content/validate.cjs');
const root = join(__dirname, '..');
const read = name => readFileSync(join(root, name), 'utf8');
const app = read('core/app.js');
const slice = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const bank = JSON.parse(read('question-bank/bank.json'));
const sets = JSON.parse(read('games/polnoch/questions/sets.json'));
const data = compileFunction(read('games/polnoch/content.js') + '\nreturn gameContent;')();

test('HTTP JSON decoder preserves split UTF-8 code points and rejects invalid or oversized bytes', async () => {
  const parse = compileFunction(slice(read('server.js'), 'async function body(req)', 'const playerIdentity') + 'return body;')();
  const input = Buffer.from(JSON.stringify({ answer: 'Ёлка 🎄', name: 'Анна' }));
  const request = chunks => ({ headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield* chunks; } });
  for (let i = 1; i < input.length; i++) assert.deepEqual(await parse(request([input.subarray(0, i), input.subarray(i)])), { answer: 'Ёлка 🎄', name: 'Анна' });
  await assert.rejects(parse(request([Buffer.from([0xff])])));
  await assert.rejects(parse(request([Buffer.alloc(48001)])), /too large/);
});

function prepared(set) {
  const topicById = new Map(bank.topics.map(topic => [topic.id, topic]));
  const defaultBackgrounds = ['classic', 'winter', 'travelers', 'royal', 'magic'];
  const window = { TriviaQuestionBank: require('../core/question-bank.js') };
  const result = compileFunction(slice(app, '  function buildPreparedRounds(', '  function activateRounds(') +
    slice(app, '  function finalTuple(', '  function selectFinal(') +
    slice(app, '  function matchesSavedSetup(', '  if (invalidSetup)') +
    'return {buildPreparedRounds,finalTuple,matchesSavedSetup};', ['topicById', 'defaultBackgrounds', 'window'])(topicById, defaultBackgrounds, window);
  const saved = { rounds: result.buildPreparedRounds(set, null), final: result.finalTuple(set), backgroundOverride: null };
  return { ...result, saved };
}

test('compatible offline snapshot keeps progress but edited answers, media and final invalidate old progress', () => {
  const set = sets.sets.find(s => s.id === 'kimr-santa'), fixture = prepared(set);
  assert.ok(fixture.matchesSavedSetup(fixture.saved, set));
  for (const mutate of [
    saved => { saved.rounds[0].topics[0].questions[0].answer = 'old'; },
    saved => { saved.rounds[0].topics[0].questions[0].image = { src: 'old.jpg', alt: 'old' }; },
    saved => { saved.final[2] = 'old'; },
    saved => { saved.rounds[0].topics[0].questions[0].id = 'old-id'; }
  ]) {
    const saved = structuredClone(fixture.saved); mutate(saved);
    assert.equal(fixture.matchesSavedSetup(saved, set), false);
  }
});

test('canonical server catalog equals every named browser board including automatic auctions', () => {
  const activate = compileFunction('let rounds, cards, board; const state = {games:{quiz:{roundIndex:0}}};' +
    slice(app, '  function activateRounds(', '  if (bankMode)') + 'return r => {activateRounds(r);return cards;};')();
  for (const set of sets.sets.filter(s => s.status !== 'draft')) {
    const catalog = buildCatalog(data, bank, sets, set.id);
    const actual = activate(prepared(set).saved.rounds);
    assert.equal(actual.length, catalog.cards.length);
    assert.deepEqual(actual.map(c => ({ cardKey: c.questionId, price: c.price, special: c.special?.type ?? null })),
      catalog.cards.map(({ cardKey, price, special }) => ({ cardKey, price, special })));
  }
});

test('managed question contract rejects forged card, round, eligibility, modifier, score and stake limits', () => {
  const catalog = buildCatalog(data, bank, sets, 'kimr-santa');
  const setup = {setId:'kimr-santa',background:null,cardCount:catalog.cards.length,roundCount:catalog.roundCount};
  assert.ok(catalogMatchesSetup(catalog,setup));
  assert.equal(catalogMatchesSetup(catalog,{...setup,cardCount:1}),false);
  const board = createBoard(2,setup,false); board.game.scores = [2000,300];
  const make = (id,kind,eligible,extra={}) => ({version:board.version,eligible, context:{cardId:id,cardKey:catalog.cards[id].cardKey,
    kind,label:'Q',price:catalog.cards[id].price,miss:0,deductOnMiss:true},...extra});
  const ordinary = catalog.cards.findIndex(c => c.round === 0 && !c.special);
  const valid = make(ordinary,'regular',[0,1]);
  assert.ok(validContext(board,valid,catalog));
  for (const patch of [{price:99999},{cardKey:'forged'},{miss:100},{deductOnMiss:false},{kind:'auction'}])
    assert.equal(validContext(board,{...valid,context:{...valid.context,...patch}},catalog),false);
  assert.equal(validContext(board,{...valid,eligible:[0]},catalog),false);
  assert.equal(validContext(board,make(25,'regular',[0,1]),catalog),false);
  const cat = catalog.cards.findIndex(c => c.round === 0 && c.special === 'cat');
  board.game.chooser = 0;
  assert.ok(validContext(board,make(cat,'regular',[1]),catalog));
  assert.equal(validContext(board,make(cat,'regular',[0]),catalog),false);
  const auction = catalog.cards.findIndex(c => c.round === 0 && c.special === 'auction');
  assert.ok(validContext(board,make(auction,'auction',[0,1],{auction:true,maxStakes:[1500,300]}),catalog));
  assert.equal(validContext(board,make(auction,'auction',[0,1],{auction:true,maxStakes:[2000,300]}),catalog),false);
});

test('a complete two-round board keeps monotonic versions, unique cards, correct deltas and final gating', () => {
  const catalog = buildCatalog(data, bank, sets, 'mighty-russian-santa');
  const board = createBoard(2,{setId:'mighty-russian-santa',background:null,cardCount:catalog.cards.length,roundCount:catalog.roundCount},false);
  const final = () => ({version:board.version, eligible:[0,1], auction:true, final:true,
    maxStakes:board.game.scores.map(s=>stakeLimit(s,catalog.final)),
    context:{kind:'final',cardId:null,cardKey:'final',label:'F',price:0,miss:0,deductOnMiss:true}});
  assert.equal(validContext(board,final(),catalog),false);
  // Deterministic generated sequence traverses every card and both rounds.
  let seed = 37;
  for (const [id, card] of catalog.cards.entries()) {
    if (board.game.roundIndex !== card.round) assert.ok(updateBoard(board,{version:board.version,operation:'round',index:card.round}));
    const before = board.version;
    seed = (seed * 48271) % 2147483647;
    const winner = seed % 2;
    const context = {kind:card.special === 'auction' ? 'auction' : 'regular',cardId:id,cardKey:card.cardKey,label:'Q',price:card.price,miss:0,deductOnMiss:true};
    const eligible = card.special === 'cat' ? [board.game.chooser === 0 ? 1 : 0] : [0,1];
    const bids = board.game.scores.map(s => Math.min(stakeLimit(s,catalog.auction),50));
    const payload = {version:before,context,eligible,...(context.kind==='auction'?{auction:true,maxStakes:board.game.scores.map(s=>stakeLimit(s,catalog.auction))}:{})};
    assert.ok(validContext(board,payload,catalog));
    const selected = eligible.includes(winner) ? winner : eligible[0];
    const question = {context,closed:true,eligible,tried:[],winner:selected,bids};
    if (context.kind === 'auction' && !bids[selected]) question.winner = null;
    const outcome = settleBoard(board,question);
    assert.ok(outcome);
    assert.equal(board.version,before+1);
    assert.equal(settleBoard(board,question),false);
    assert.equal(validContext(board,{...payload,version:board.version},catalog),false);
    assert.equal(new Set(board.game.played).size,id+1);
  }
  assert.ok(validContext(board,final(),catalog));
  const expected = board.game.scores[0];
  const finalQuestion = {...final(),closed:true,winner:null,bids:final().maxStakes,
    final:{answers:new Map([[0,'yes'],[1,'']]),judgments:new Map([[0,'correct']])}};
  assert.ok(settleBoard(board,finalQuestion));
  assert.equal(board.game.scores[0],expected*2);
  assert.equal(board.game.scores[1],0);
  assert.equal(board.game.final,true);
  assert.equal(settleBoard(board,finalQuestion),false);
});

test('shared stake rules handle ties, pass, unassessed response, zero and no-deduction consistently', () => {
  assert.deepEqual([-10,0,100,2000].map(score=>stakeLimit(score,{maxStake:1500})),[0,0,100,1500]);
  assert.deepEqual(auctionOrder([3,2,1,0],[100,100,0,200]),[3,0,1]);
  assert.deepEqual(['correct','incorrect','pass',null].map(v=>stakeDelta(100,v,true)),[100,-100,-100,null]);
  assert.equal(stakeDelta(0,'incorrect',true),0);
  assert.equal(stakeDelta(100,'pass',false),0);
});

test('only playable sets must own disjoint topic IDs; reports both parties and blocks promotion', () => {
  const doc = structuredClone(sets), current = doc.sets.find(s=>s.id==='kimr-santa');
  const copy = {...structuredClone(current),id:'copy-test',name:'Copy',status:'draft'};
  doc.sets.push(copy);
  const issues = () => validateContent({bank,setsByPack:{polnoch:doc},drafts:[],archive:{schemaVersion:1,questions:[]}}).issues.filter(i=>i.code==='set.sharedTopic');
  assert.deepEqual(issues(),[]);
  copy.status='playable';
  assert.ok(issues().length>0);
  assert.deepEqual([...new Set(issues().map(i=>i.entityId))].sort(),['copy-test','kimr-santa']);
  copy.status='draft';
  assert.deepEqual(issues(),[]);
});

test('test preview passes image-first presentation and answer art to the same renderer, respects explicit null', () => {
  const nodes = {commit:{},reveal:{},close:{},clock:{},'test-answer':{hidden:true}};
  const calls = [];
  const scene = {};
  const view = {question:{id:'x',closed:true,deadline:null}};
  const params = {
    newQuestionId:()=> 'x',finalForGame:[],media:{quiz:{1:{src:'legacy.jpg'}}},activeQuestionId:null,scene,
    openQuestionDialog:()=>{},heading:String,escapeText:String,questionMarkup:(...x)=>{calls.push(['question',x]);return '';},
    present:(...x)=>calls.push(['present',x]),el:k=>nodes[k],room:{isMutating:()=>false,subscribe:f=>{f(view);return()=>{}},onMutationChange:()=>()=>{}},
    window:{},stage:{},setInterval:()=>0,clearInterval:()=>{},answerMarkup:(...x)=>{calls.push(['answer',x]);return '';},
    revealAnswer:()=>{},publish:()=>{},stopWatchingQuestion:null,resolveAnswerImage:(_,answer)=>answer
  };
  const preview = compileFunction(slice(app,'  function openRoomPreview(','  async function openQuiz(')+
    slice(app,'  function resolveQuestionImage(','  function openQuestionDialog(')+'return openRoomPreview;',Object.keys(params))(...Object.values(params));
  const art = {src:'answer.jpg',alt:'Answer'};
  preview({id:1,title:'Photo',price:100,question:'',answer:'A',image:{src:'clue.jpg'},answerImage:art,presentation:'image'},false,{view});
  assert.deepEqual(calls[0][1],['',{src:'clue.jpg'},true,'image']);
  assert.deepEqual(calls[2][1].at(-1),art);
  assert.deepEqual(scene.answerImage,art);
  nodes['test-answer'].hidden = true; calls.length=0;
  preview({id:1,title:'No image',price:100,question:'Question',answer:'A',image:null},false,{view});
  assert.equal(calls[0][1][1],undefined);
});

test('clock arithmetic is exact at the deadline, after expiration and with the team extension', () => {
  const { remainingTime, deadlineAt } = require('../core/turns.js');
  const now = 1_000_000, deadline = deadlineAt(now,20);
  assert.equal(remainingTime(deadline,deadline-1),1);
  assert.equal(remainingTime(deadline,deadline),0);
  assert.equal(remainingTime(deadline,deadline+1),0);
  assert.equal(deadlineAt(now,10+5)-deadlineAt(now,10),5000);
});

test('publication ownership detects collisions across packs, but not draft references', () => {
  const { sharedPlayableTopics } = require('../core/question-content/compiler.cjs');
  const one={id:'one',rounds:[{themeIds:['shared']}]};
  const two={id:'two',status:'draft',rounds:[{themeIds:['shared']}]};
  const docs={alpha:{sets:[one]},beta:{sets:[two]}};
  assert.deepEqual(sharedPlayableTopics(docs),[]);
  two.status='playable';
  assert.deepEqual(sharedPlayableTopics(docs),[['shared',[{pack:'alpha',id:'one'},{pack:'beta',id:'two'}]]]);
});
