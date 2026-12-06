'use strict';
const fs=require('node:fs');
const path=require('node:path');
const dir=path.resolve(__dirname,'..','games','polnoch');
const bank=JSON.parse(fs.readFileSync(path.join(dir,'questions','bank.json'),'utf8'));
const sets=JSON.parse(fs.readFileSync(path.join(dir,'questions','sets.json'),'utf8'));
fs.writeFileSync(path.join(dir,'questions.js'),"'use strict';\nwindow.gameQuestionBank = "+JSON.stringify(bank)+";\n");
fs.writeFileSync(path.join(dir,'question-sets.js'),"'use strict';\nwindow.gameQuestionSets = "+JSON.stringify(sets)+";\n");
