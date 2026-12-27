import fs from "node:fs";
const start=performance.now();let reads=0,dirs=0;
const read=fs.readFileSync,dir=fs.readdirSync;
fs.readdirSync=function(...args){dirs++;return dir.apply(this,args)};
fs.readFileSync=function(...args){reads++;return read.apply(this,args)};
process.once("exit",()=>console.error(JSON.stringify({ms:performance.now()-start,reads,dirs})));
