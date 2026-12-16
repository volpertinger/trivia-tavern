'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {policy,processing,measurement,verifyOutput}=require('./master.cjs');
const {catalog}=require('./catalog.cjs');
test('mastering preserves loop and short-cue dynamics with fixed gain',()=>{
 for(const a of catalog){const p=policy(a);assert.equal(p.bitrate,'160k');assert.equal(p.target,a.kind==='background'?-20:-18);assert.equal(p.mode,(a.loop||a.kind==='cue'&&a.duration<3)?'fixed-gain':'two-pass-loudnorm');}
 const loop=catalog.find(a=>a.loop);const m={input_i:'-24',input_tp:'-2',input_lra:'4',input_thresh:'-34',target_offset:'0'};assert.equal(processing(loop,m),'volume=0.000000dB');
 const short=catalog.find(a=>a.id==='answer-timeout');assert.equal(processing(short,{...m,input_tp:'-10'}),'volume=4.000000dB');
});
test('two-pass filter uses actual measured values and fails on missing/non-finite measurements',()=>{
 const m={input_i:'-24',input_tp:'-7',input_lra:'4',input_thresh:'-34',target_offset:'0.1'};assert.deepEqual(measurement('logs\n'+JSON.stringify(m)),m);const f=processing(catalog[0],m);assert.match(f,/measured_I=-24/);assert.match(f,/measured_TP=-7/);assert.match(f,/offset=0.1:linear=true/);assert.throws(()=>measurement('no report'));assert.throws(()=>measurement(JSON.stringify({...m,input_i:'-inf'})));
});
test('reject export with codec/rate/channel/duration errors, high true peak or wrong loudness',()=>{
 const a={...catalog[0],duration:200},good={streams:[{codec_name:'mp3',sample_rate:'44100',channels:2}],format:{duration:'200.02'}};const level={input_i:'-20.1',input_tp:'-3'};assert.doesNotThrow(()=>verifyOutput(a,good,level));
 for(const patch of [{codec_name:'aac'},{sample_rate:'48000'},{channels:1}])assert.throws(()=>verifyOutput(a,{...good,streams:[{...good.streams[0],...patch}]},level));
 assert.throws(()=>verifyOutput(a,{...good,format:{duration:'201'}},level));assert.throws(()=>verifyOutput(a,good,{...level,input_tp:'-.5'}));assert.throws(()=>verifyOutput(a,good,{...level,input_i:'-16'}));
 assert.throws(()=>verifyOutput(a,{...good,format:{duration:'NaN'}},level)); assert.throws(()=>verifyOutput(a,good,{...level,input_tp:'NaN'}));
 const short={...catalog.find(a=>a.id==='answer-timeout')};assert.doesNotThrow(()=>verifyOutput(short,{...good,format:{duration:'1.02'}},{...level,input_i:'-25'}));
});
