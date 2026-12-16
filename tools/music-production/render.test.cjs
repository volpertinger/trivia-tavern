'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {catalog,backgrounds,cues}=require('./catalog.cjs');
const {compose,render,validate}=require('./render.cjs');
test('catalog has stable backgrounds and precisely the six MVP cues',()=>{
 assert.deepEqual(backgrounds.map(s=>s.id),['quiz','list','snowfall','estimate','travelers','starlight','candles','final','intro','toast']);
 assert.deepEqual(cues.map(s=>s.id),['opening','round-transition','topics','question-timeout','answer-timeout','game-end']);
 assert.equal(new Set(catalog.map(s=>s.id)).size,16);
 for(const s of backgrounds){const a=compose(s);assert.ok(a.duration>=180&&a.duration<=300);assert.ok(new Set(a.events.map(e=>e.voice)).size>=3);assert.ok(a.events.every(e=>e.time>=0&&e.duration>0&&Number.isFinite(e.midi)));assert.ok(a.events.some(e=>e.time>a.duration*.9));}
 assert.equal(backgrounds[0].bpm,94);
});
test('different compositions have distinct melodic/rhythmic scores and deterministic seeds',()=>{
 for(const s of catalog)assert.deepEqual(compose(s),compose(s));
 assert.equal(new Set(backgrounds.map(s=>JSON.stringify(compose(s).events))).size,10);
 const s=backgrounds[0];assert.notDeepEqual(compose(s).events,compose({...s,seed:s.seed+1}).events);
});
test('reject invalid parameters before allocating audio',()=>{
 for(const bad of [{bpm:0},{seed:NaN},{bars:100000},{mode:'wrong'},{lead:'unknown'},{root:NaN},{motif:[]}])assert.throws(()=>validate({...backgrounds[0],...bad}));
 assert.throws(()=>render(cues[0],12345));
});
test('render every voice and cue: valid stereo PCM, audible, headroom, deterministic output',()=>{
 for(const s of catalog){const short=s.kind==='background'?{...s,bars:8}:s;const r=render(short,8000);assert.equal(r.wav.toString('ascii',0,4),'RIFF');assert.equal(r.wav.readUInt16LE(22),2);assert.equal(r.wav.readUInt32LE(24),8000);assert.equal(r.wav.readUInt32LE(40),r.wav.length-44);assert.ok(r.checks.rms>.005);assert.ok(r.checks.samplePeak<=.51);if(!s.loop){assert.equal(r.wav.readInt16LE(44),0);assert.equal(r.wav.readInt16LE(r.wav.length-2),0);}else assert.ok(r.checks.loopBoundaryJump<.025);}
 assert.deepEqual(render(cues[4],8000).wav,render(cues[4],8000).wav);
});
