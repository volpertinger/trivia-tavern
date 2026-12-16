'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
function preview(directory,output){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8')),chunks=[];
 for(const a of manifest.assets){
  if(!/^(background|cues)\/[a-z]+(?:-[a-z]+)*\.mp3$/.test(a.file))throw Error('Unsafe asset path');
  const seconds=a.kind==='background'?9:a.loop?8:a.source.duration;
  const args=['-v','error','-nostdin','-ss',a.kind==='background'?'24':'0','-i',path.join(directory,a.file),'-t',String(seconds),'-af',`afade=t=in:d=0.025,afade=t=out:st=${seconds-.025}:d=0.025`,'-f','s16le','-ar','44100','-ac','2','-'];
  const r=spawnSync(process.env.FFMPEG||'ffmpeg',args,{encoding:null,maxBuffer:16*1024*1024,windowsHide:true});if(r.error)throw r.error;if(r.status!==0)throw Error(r.stderr.toString());chunks.push(r.stdout,Buffer.alloc(88200));
 }
 const r=spawnSync(process.env.FFMPEG||'ffmpeg',['-v','error','-nostdin','-f','s16le','-ar','44100','-ac','2','-i','-','-c:a','libmp3lame','-b:a','160k',output],{input:Buffer.concat(chunks),encoding:null,maxBuffer:1024*1024,windowsHide:true});if(r.error)throw r.error;if(r.status!==0)throw Error(r.stderr.toString());
}
if(require.main===module){if(process.argv.length!==4)throw Error('Usage: node preview.cjs <stage3-directory> <new-preview.mp3>');preview(process.argv[2],process.argv[3]);}
module.exports={preview};
