'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const voices=require('./voices.cjs');
const {catalog}=require('./catalog.cjs');
const VERSION='tavern-procedural-3';
function rng(seed){let n=seed>>>0;return()=>{n=(1664525*n+1013904223)>>>0;return n/4294967296;};}
function validate(s){
 if(!s||!Number.isInteger(s.seed)||!Number.isFinite(s.bpm)||s.bpm<40||s.bpm>180)throw Error('Invalid seed/tempo');
 if(!['background','cue'].includes(s.kind)||!['major','minor'].includes(s.mode))throw Error('Invalid kind/mode');
 if(s.kind==='background'&&(!Number.isInteger(s.bars)||s.bars<8||s.bars>160||!voices[s.lead]||!voices[s.accompaniment]||!Array.isArray(s.motif)||s.motif.length!==8||s.motif.some(n=>!Number.isInteger(n)||n<0||n>6)))throw Error('Invalid background score');
 if(s.kind==='cue'&&(!Number.isFinite(s.duration)||s.duration<=0||s.duration>30||!voices[s.voice]))throw Error('Invalid cue');
 if(!Number.isInteger(s.root)||s.root<36||s.root>84)throw Error('Invalid root');
}
function compose(s){
 validate(s);const random=rng(s.seed),beat=60/s.bpm,events=[];
 const scale=s.mode==='major'?[0,2,4,5,7,9,11]:[0,2,3,5,7,8,10];
 const pitch=d=>s.root+12*Math.floor(d/7)+scale[((d%7)+7)%7];
 const add=(midi,time,duration,amp,pan,voice)=>events.push({midi,time,duration,amp,pan,voice});
 if(s.kind==='cue'&&!s.loop){
  s.notes.forEach((n,i)=>add(n,s.times[i],Math.min(s.id==='game-end'?2.6:1,s.duration-s.times[i]-.03),.15,i%2?.18:-.18,s.voice));
  if(['opening','game-end'].includes(s.id)) [50,57,62,66].forEach((n,i)=>add(n,s.id==='opening'?4.5:7.5, s.id==='opening'?1.8:3.5,.055,(i-1.5)*.15,'lute'));
  return {duration:s.duration,events};
 }
 const bars=s.loop?12:s.bars;
 const progression=s.mode==='minor'?[0,5,3,4,0,3,1,4]:[0,5,3,4,2,3,0,4];
 for(let bar=0;bar<bars;bar++){
  const section=Math.floor(bar/8),within=bar%8,base=bar*4*beat;
  const degree=s.id==='quiz'?[0,5,3,4][Math.floor(bar/2)%4]:progression[(Math.floor(bar/2)+Math.floor(section/3))%8];
  const chord=[degree,degree+2,degree+4];
  const last=!s.loop&&bar>=bars-4;const intro=!s.loop&&bar<4;
  const dynamic=last?.75:intro?.72:section%4===2?.82:1;
  add(pitch(last?0:degree)-24,base,1.7*beat,.17*dynamic,-.08,'bass');
  if(!intro)add(pitch(last?4:degree+4)-24,base+2*beat,1.5*beat,.105*dynamic,.06,'bass');
  const accompaniment=s.loop?'mandolin':s.accompaniment;
  const steps=intro||last?4:8;
  for(let j=0;j<steps;j++){
   const idx=(j+(section%2))%3;const swing=j%2?.045*beat:0;
   add(pitch(last?[0,2,4][idx]:chord[idx]),base+j*4*beat/steps+swing+random()*.008,.8*beat,.065*dynamic,(j%3-1)*.32,accompaniment);
  }
  if(!intro&&!last) [1,3].forEach(b=>add(pitch(chord[1]),base+b*beat,.4*beat,.035,-.25,'pizzicato'));
  if(!intro&&!last&&(within%2===0||s.loop)){
   const motif=s.loop?[0,2,4,1,2,5,4,2]:s.motif;
   const count=section%4===2?2:3;
   for(let j=0;j<count;j++){
    const d=motif[(within+j+section)%8];
    add(pitch(d)+(s.lead==='bassoon'||s.lead==='clarinet'?-12:0),base+(.5+j*.75)*beat,.65*beat,.045*dynamic,(j-1)*.2,s.loop?s.voice:s.lead);
   }
   if(s.id==='list'&&within===6)add(pitch(degree+1)-12,base+3.5*beat,.3*beat,.035,.25,'bassoon');
  }
  if(s.id==='snowfall'&&bar%4===2)add(pitch(11),base+3*beat,1.8,.022,.45,'celesta');
  if(s.id==='toast'&&!intro&&!last)[1,3].forEach(b=>add(43,base+b*beat,.09,.035,.15,'wood'));
 }
 const duration=s.loop?s.duration:bars*4*beat+2.5;
 if(!s.loop)[0,2,4,7].forEach((d,i)=>add(pitch(d),bars*4*beat-1.8*beat+i*.025,2.5,.045,(i-1.5)*.15,'harp'));
 return {duration,events};
}
const tables=new Map();
function table(name){if(tables.has(name))return tables.get(name);const p=voices[name].partials,t=new Float64Array(2048);for(let i=0;i<t.length;i++)for(let j=0;j<p.length;j++)t[i]+=p[j]*Math.sin(2*Math.PI*(j+1)*i/t.length);tables.set(name,t);return t;}
function render(s,rate=44100){
 if(![8000,22050,44100,48000].includes(rate))throw Error('Unsupported sample rate');
 const arrangement=compose(s),frames=Math.ceil(arrangement.duration*rate),left=new Float32Array(frames),right=new Float32Array(frames);
 for(const e of arrangement.events){
  const v=voices[e.voice],wave=table(e.voice),hz=440*2**((e.midi-69)/12),step=hz*2048/rate;
  const count=Math.ceil(e.duration*rate),offset=Math.round(e.time*rate),gl=Math.sqrt((1-e.pan)/2)*e.amp,gr=Math.sqrt((1+e.pan)/2)*e.amp;
  let phase=0;
  for(let i=0;i<count;i++){
   const dest=s.loop?(offset+i)%frames:offset+i;if(dest>=frames)break;
   const t=i/rate,env=(1-Math.exp(-t/v.attack))*Math.exp(-v.decay*t)*Math.min(1,(e.duration-t)/v.release);
   const pos=phase&2047,frac=phase-Math.floor(phase),val=(wave[pos]*(1-frac)+wave[(pos+1)&2047]*frac)*env;
   left[dest]+=val*gl;right[dest]+=val*gr;
   phase=(phase+step*(1+(v.vibrato||0)*Math.sin(2*Math.PI*5*t)))%2048;
  }
 }
 // Finite feed-forward room reflections, circular only for the explicit loop.
 const dryLeft=left.slice(),dryRight=right.slice();
 for(const [delay,gain] of [[.071,.1],[.113,.065]]){
  const n=Math.round(delay*rate);
  for(let i=frames-1;i>=0;i--){const dest=s.loop?(i+n)%frames:i+n;if(dest<frames){const l=dryLeft[i],r=dryRight[i];left[dest]+=r*gain;right[dest]+=l*gain;}}
 }
 let peak=0,squares=0,maxJump=0;
 for(let i=0;i<frames;i++){
  const fade=s.loop?1:Math.max(0,Math.min(1,i/(rate*.08),(frames-1-i)/(rate*(s.kind==='background'?1.5:.06))));
  left[i]*=fade;right[i]*=fade;peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
 }
 if(!Number.isFinite(peak)||peak===0)throw Error('Silent/non-finite render');
 const gain=(s.kind==='background'?.42:.5)/peak,pcm=Buffer.alloc(frames*4);
 for(let i=0;i<frames;i++)for(const [c,data] of [[0,left],[1,right]]){
  const value=data[i]*gain;squares+=value*value;if(i)maxJump=Math.max(maxJump,Math.abs(value-data[i-1]*gain));
  pcm.writeInt16LE(Math.round(value*32767),i*4+c*2);
 }
 const header=Buffer.alloc(44);header.write('RIFF');header.writeUInt32LE(pcm.length+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);header.writeUInt32LE(rate,24);header.writeUInt32LE(rate*4,28);header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
 return {wav:Buffer.concat([header,pcm]),arrangement,checks:{samplePeak:peak*gain,rms:Math.sqrt(squares/(2*frames)),maxAdjacentSampleJump:maxJump,loopBoundaryJump:s.loop?Math.max(Math.abs((left[0]-left[frames-1])*gain),Math.abs((right[0]-right[frames-1])*gain)):null}};
}
function generate(directory){
 fs.mkdirSync(directory,{recursive:true});const manifest={version:1,renderer:VERSION,status:'rendered; full subjective listening pending',assets:[]};
 for(const s of catalog){const r=render(s),file=s.id+'.wav';fs.writeFileSync(path.join(directory,file),r.wav);fs.writeFileSync(path.join(directory,s.id+'.score.json'),JSON.stringify(r.arrangement));manifest.assets.push({...s,file,duration:r.arrangement.duration,sampleRate:44100,channels:2,bitDepth:16,bytes:r.wav.length,sha256:crypto.createHash('sha256').update(r.wav).digest('hex'),provider:'local original procedural synthesis',model:VERSION,generationDate:new Date().toISOString(),jobId:null,plan:'0 RUB; no services or third-party audio',source:'tools/music-production/render.cjs and voices.cjs',termsSnapshot:'Original mathematical timbres and arrangements; no third-party samples, model weights, soundfonts, recordings or performer likenesses.',permittedDistribution:'Intended for public game/repository/release distribution; no guarantee of exclusive copyright for AI-assisted output.',attribution:'Trivia Tavern — AI-assisted original procedural arrangement',edits:['finite room reflections','peak scaling','edge fades except circular topics loop'],checks:r.checks,listened:false});fs.writeFileSync(path.join(directory,'manifest.json'),JSON.stringify(manifest,null,2));console.log(s.id+': '+r.arrangement.duration.toFixed(2)+'s');}
 return manifest;
}
if(require.main===module){if(!process.argv[2])throw Error('Usage: node tools/music-production/render.cjs <archive-directory-outside-git>');generate(path.resolve(process.argv[2]));}
module.exports={compose,render,validate,generate,VERSION};
