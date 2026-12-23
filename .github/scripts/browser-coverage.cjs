'use strict';
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

// Report browser coverage separately from Node. Line hits use the first
// non-whitespace character in the innermost V8 range (not Istanbul statements).
function summarize(directory, root = process.cwd()) {
  const targets = [
    ...['app','music-catalog','music-events','music','network','player','question-bank','room','stage','turns'].map(name=>'core/'+name+'.js'),
    ...['editor','main','media-ui','set-builder','transfer-ui'].map(name=>'studio/ui/'+name+'.js')
  ];
  const files = new Map(targets.map(path => {
    const source = readFileSync(join(root,path),'utf8');
    const offsets = [];
    let offset = 0;
    for (const line of source.split('\n')) {
      const index = line.search(/\S/);
      if (index !== -1) offsets.push(offset + index);
      offset += line.length + 1;
    }
    return [path,{path,offsets,hits:new Set()}];
  }));
  for (const name of readdirSync(directory).filter(name=>name.endsWith('.json'))) {
    for (const script of JSON.parse(readFileSync(join(directory,name),'utf8'))) {
      const url = new URL(script.url);
      const path = targets.find(name => url.pathname.endsWith('/'+name) ||
        name.startsWith('studio/ui/') && url.pathname === '/' + name.replace('studio/ui/','studio/'));
      if (!path) continue;
      const {offsets,hits} = files.get(path);
      const ranges = script.functions.flatMap(fn=>fn.ranges).sort((a,b)=>a.startOffset-b.startOffset || b.endOffset-a.endOffset);
      // Ranges from nested functions form a hierarchy; select the innermost
      // matching range, including zero-count branches.
      let cursor = 0;
      const active = [];
      for (const offset of offsets) {
        while (cursor < ranges.length && ranges[cursor].startOffset <= offset) active.push(ranges[cursor++]);
        for (let i = active.length - 1; i >= 0; i--) if (active[i].endOffset <= offset) active.splice(i,1);
        const range = active.reduce((inner,item)=> !inner || item.endOffset-item.startOffset <= inner.endOffset-inner.startOffset ? item : inner,null);
        if (range?.count > 0) hits.add(offset);
      }
    }
  }
  const results = [...files.values()].map(({path,offsets,hits})=>({path,covered:hits.size,total:offsets.length,percent:Number((100*hits.size/offsets.length).toFixed(2))}));
  const covered=results.reduce((n,file)=>n+file.covered,0), total=results.reduce((n,file)=>n+file.total,0);
  return {covered,total,percent:Number((100*covered/total).toFixed(2)),files:results,method:'Chromium CDP precise V8 ranges, nonblank source lines'};
}
module.exports = { summarize };
