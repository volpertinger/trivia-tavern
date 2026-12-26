'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.join(__dirname,'../../core/assets/music');
test('packaged music includes all nine bounded MP3s with exact provenance hashes',()=>{
 const m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));assert.equal(m.stage,3);assert.equal(m.runtimeIntegrated,true);assert.equal(m.assets.length,9);assert.deepEqual(m.assets.map(a=>a.id),['midnight-velvet','fireside-waltz','the-swinging-cat','opening','topics','round-transition','question-timeout','answer-timeout','game-end']);
 assert.deepEqual(fs.readdirSync(path.join(root,'background')).sort(),m.assets.filter(a=>a.kind==='background').map(a=>path.basename(a.file)).sort());
 const selected=['music-90s-d133dfb7bb4d.wav','music-90s-f225f3803a11.wav','music-90s-5c2bcb7eef7c.wav'];
 for (const [i,a] of m.assets.filter(a=>a.kind==='background').entries()){assert.equal(a.source.file,selected[i]);assert.equal(a.source.duration,90);assert.equal(a.duration,90);assert.equal(a.defaultEnabled,true);}let bytes=0;
 for(const a of m.assets){assert.equal(a.file,(a.kind==='background'?'background/':'cues/')+a.id+'.mp3');const b=fs.readFileSync(path.join(root,a.file));bytes+=b.length;assert.equal(b.length,a.bytes);assert.equal(createHash('sha256').update(b).digest('hex'),a.sha256);assert.ok(b.length>1000);assert.equal(a.sampleRate,44100);assert.equal(a.channels,2);assert.equal(a.bitrate,160000);assert.match(a.source.sha256,/^[a-f0-9]{64}$/);assert.ok(Number(a.mastering.after.input_tp)<=-1);if(a.loop){assert.equal(a.mastering.loop.decodedFrames,44100*24);assert.ok(a.mastering.loop.seamJump<.03);}assert.equal(a.mastering.listened,false);}
 assert.equal(bytes,m.runtimeBytes);assert.ok(bytes<65*1024*1024);
});
