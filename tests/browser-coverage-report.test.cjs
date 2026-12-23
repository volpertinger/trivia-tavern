'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {summarize}=require('../.github/scripts/browser-coverage.cjs');
test('browser coverage distinguishes nested unexecuted ranges and combines snapshots and Studio route aliases',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'trivia-coverage-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const raw=path.join(root,'raw');fs.mkdirSync(raw);
  const source='a();\nb();\nc();\n';
  const paths=[
    ...['app','music-catalog','music-events','music','network','player','question-bank','room','stage','turns'].map(name=>'core/'+name+'.js'),
    ...['editor','main','media-ui','set-builder','transfer-ui'].map(name=>'studio/ui/'+name+'.js')
  ];
  for(const file of paths){const full=path.join(root,file);fs.mkdirSync(path.dirname(full),{recursive:true});fs.writeFileSync(full,source);}
  const script=(url,ranges)=>({url,functions:[{ranges}]});
  const all={startOffset:0,endOffset:source.length,count:1};
  fs.writeFileSync(path.join(raw,'a.json'),JSON.stringify([
    script('http://127.0.0.1:3000/core/app.js',[all,{startOffset:5,endOffset:9,count:0}]),
    script('http://127.0.0.1:6000/studio/main.js',[all,{startOffset:5,endOffset:source.length,count:0}])
  ]));
  let report=summarize(raw,root);
  assert.equal(report.files.find(f=>f.path==='core/app.js').covered,2);
  assert.equal(report.files.find(f=>f.path==='studio/ui/main.js').covered,1);
  fs.writeFileSync(path.join(raw,'b.json'),JSON.stringify([script('file:///source/core/app.js',[{startOffset:5,endOffset:9,count:1}])]));
  report=summarize(raw,root);
  assert.equal(report.files.find(f=>f.path==='core/app.js').covered,3);
  assert.equal(report.files.find(f=>f.path==='core/player.js').covered,0);
});
