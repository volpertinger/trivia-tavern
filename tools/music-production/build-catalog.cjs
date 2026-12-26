'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'core/assets/music/manifest.json'),'utf8'));
const entries=manifest.assets.map(a=>({id:a.id,title:a.title,kind:a.kind,file:a.file,loop:!!a.loop,defaultEnabled:a.defaultEnabled!==false}));
fs.writeFileSync(path.join(root,'core/music-catalog.js'),"'use strict';\n// Generated from assets/music/manifest.json; no fetch required for file://.\nwindow.quizMusicCatalog = Object.freeze("+JSON.stringify(entries,null,2)+".map(Object.freeze));\n");
