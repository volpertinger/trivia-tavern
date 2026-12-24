'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {catalog}=require('./catalog.cjs');
const root=path.join(__dirname,'../../core/assets/music');
test('packaged music includes all 18 bounded MP3s with exact provenance hashes',()=>{
 const m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));assert.equal(m.stage,3);assert.equal(m.runtimeIntegrated,true);assert.equal(m.assets.length,18);assert.deepEqual(m.assets.map(a=>a.id),[...catalog.map(a=>a.id),'cat-jazz','cat-clarinet']);let bytes=0;
 for(const a of m.assets){assert.equal(a.file,(a.kind==='background'?'background/':'cues/')+a.id+'.mp3');const b=fs.readFileSync(path.join(root,a.file));bytes+=b.length;assert.equal(b.length,a.bytes);assert.equal(createHash('sha256').update(b).digest('hex'),a.sha256);assert.ok(b.length>1000);assert.equal(a.sampleRate,44100);assert.equal(a.channels,2);assert.equal(a.bitrate,160000);assert.match(a.source.sha256,/^[a-f0-9]{64}$/);assert.ok(Number(a.mastering.after.input_tp)<=-1);if(a.loop){assert.equal(a.mastering.loop.decodedFrames,44100*24);assert.ok(a.mastering.loop.seamJump<.03);}assert.equal(a.mastering.listened,false);}
 assert.equal(bytes,m.runtimeBytes);assert.ok(bytes<65*1024*1024);
});
