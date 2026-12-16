'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const FFMPEG=process.env.FFMPEG||'ffmpeg';
const FFPROBE=process.env.FFPROBE||'ffprobe';
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function run(tool,args){const r=spawnSync(tool,args,{encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true});if(r.error)throw r.error;if(r.status!==0)throw Error(`${path.basename(tool)} failed: ${r.stderr.slice(-4000)}`);return r;}
function measurement(text){const blocks=text.match(/\{[^{}]*"input_i"[^{}]*\}/g);if(!blocks)throw Error('Missing loudness measurement');const m=JSON.parse(blocks.at(-1));for(const k of ['input_i','input_tp','input_lra','input_thresh','target_offset'])if(!Number.isFinite(Number(m[k])))throw Error('Non-finite loudness: '+k);return m;}
function measure(file,target){return measurement(run(FFMPEG,['-hide_banner','-nostdin','-i',file,'-af',`loudnorm=I=${target}:TP=-2:LRA=11:print_format=json`,'-f','null','-']).stderr);}
function policy(asset){const short=asset.kind==='cue'&&asset.duration<3;return {short,target:asset.kind==='background'?-20:-18,truePeak:-2,bitrate:'160k',rate:44100,channels:2,mode:short||asset.loop?'fixed-gain':'two-pass-loudnorm'};}
function processing(asset,m){const p=policy(asset);if(p.mode==='fixed-gain'){const gain=p.short?-6-Number(m.input_tp):Math.min(p.target-Number(m.input_i),p.truePeak-Number(m.input_tp));return `volume=${gain.toFixed(6)}dB`;}
 return `loudnorm=I=${p.target}:TP=${p.truePeak}:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=json`;
}
function verifyOutput(asset,info,measured){const p=policy(asset),stream=info.streams[0],duration=Number(info.format.duration);if(!Number.isFinite(duration)||!stream||stream.codec_name!=='mp3'||Number(stream.sample_rate)!==p.rate||stream.channels!==2||Math.abs(duration-asset.duration)>.1)throw Error('Invalid export format/duration: '+asset.id);if(!Number.isFinite(Number(measured.input_tp))||Number(measured.input_tp)>-1)throw Error('True peak exceeds -1 dBTP: '+asset.id);if(!Number.isFinite(Number(measured.input_i))||!p.short&&Math.abs(Number(measured.input_i)-p.target)>.8)throw Error('Loudness off target: '+asset.id);}
function loopCheck(file){const r=spawnSync(FFMPEG,['-v','error','-nostdin','-i',file,'-f','f32le','-ar','44100','-ac','2','-'],{encoding:null,maxBuffer:32*1024*1024,windowsHide:true});if(r.error)throw r.error;if(r.status!==0)throw Error('Loop decode failed');const b=r.stdout;const seam=Math.max(Math.abs(b.readFloatLE(0)-b.readFloatLE(b.length-8)),Math.abs(b.readFloatLE(4)-b.readFloatLE(b.length-4)));if(!Number.isFinite(seam)||seam>.03)throw Error('Loop seam exceeds threshold');return {decodedFrames:b.length/8,seamJump:seam};}
function master(input,output){
 const source=fs.realpathSync(input),destination=path.resolve(output);if(destination===source||destination.startsWith(source+path.sep))throw Error('Output must be separate from source masters');
 if(fs.existsSync(destination))throw Error('Output exists; select a fresh directory');
 const manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));
 if(manifest.assets.length!==16)throw Error('Expected 16 stage 2 assets');
 for(const a of manifest.assets){if(!/^[a-z]+(?:-[a-z]+)*$/.test(a.id)||a.file!==a.id+'.wav'||digest(fs.readFileSync(path.join(source,a.file)))!==a.sha256)throw Error('Source identity/hash mismatch: '+a.id);}
 const version=run(FFMPEG,['-version']).stdout.split('\n')[0];fs.mkdirSync(destination,{recursive:true});fs.mkdirSync(path.join(destination,'masters'));fs.mkdirSync(path.join(destination,'background'));fs.mkdirSync(path.join(destination,'cues'));
 const result={version:1,stage:3,sourceManifestSha256:digest(fs.readFileSync(path.join(source,'manifest.json'))),tool:version,encoder:'libmp3lame 160 kbps stereo',listened:false,runtimeIntegrated:false,assets:[]};
 for(const a of manifest.assets){
  const p=policy(a),src=path.join(source,a.file),measured=measure(src,p.target),filter=processing(a,measured),wav=path.join(destination,'masters',a.id+'.wav'),relative=(a.kind==='background'?'background/':'cues/')+a.id+'.mp3',mp3=path.join(destination,relative);
  run(FFMPEG,['-v','warning','-nostdin','-i',src,'-map_metadata','-1','-af',filter,'-ar','44100','-ac','2','-c:a','pcm_s24le',wav]);
  run(FFMPEG,['-v','warning','-nostdin','-i',wav,'-map_metadata','-1','-c:a','libmp3lame','-b:a',p.bitrate,'-ar','44100','-ac','2','-write_xing','1',mp3]);
  const post=measure(mp3,p.target),masterMeasured=measure(wav,p.target),info=JSON.parse(run(FFPROBE,['-v','error','-show_streams','-show_format','-of','json',mp3]).stdout);verifyOutput(a,info,post);if(Number(masterMeasured.input_tp)>-1)throw Error('Master true peak too high');
  const loop=a.loop?loopCheck(mp3):null;
  const exported={...a,file:relative,duration:Number(info.format.duration),source:{file:a.file,sha256:a.sha256,duration:a.duration},sha256:digest(fs.readFileSync(mp3)),bytes:fs.statSync(mp3).size,codec:'mp3',sampleRate:44100,channels:2,bitrate:160000,master:{file:'masters/'+a.id+'.wav',sha256:digest(fs.readFileSync(wav)),bitDepth:24,sourceBitDepth:16,precisionNote:'24-bit processing export; no recovery of information absent in 16-bit source'},checks:{decodedLoudness:post,loop,sourceRender:a.checks},mastering:{policy:p,filter,before:measured,after:post,masterAfter:masterMeasured,loop,edits:['loudness/peak normalization','MP3 gapless metadata; no trim or extra fades because composed attacks/endings are retained'],listened:false},generationDate:a.generationDate,masteredDate:new Date().toISOString()};
  result.assets.push(exported);fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify(result,null,2));console.log(`${a.id}: ${post.input_i} LUFS, ${post.input_tp} dBTP`);
 }
 result.runtimeBytes=result.assets.reduce((n,a)=>n+a.bytes,0);if(result.runtimeBytes>65*1024*1024)throw Error('Runtime set exceeds 65 MiB');fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify(result,null,2));return result;
}
if(require.main===module){if(process.argv.length!==4)throw Error('Usage: node master.cjs <stage2-directory> <fresh-stage3-directory>');master(process.argv[2],process.argv[3]);}
module.exports={measurement,policy,processing,verifyOutput,loopCheck,master};
