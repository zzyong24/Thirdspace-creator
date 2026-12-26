/** 从生产构建的点击回读和本机服务计数生成追加复测。每个构建单独分组。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function click(read, id, os, mode) {
  const page = read(id+"-click.json");
  const {runs, os:platform, mode:kind, build, codes, memory} = read(id+"-runs.json");
  assert.equal(os,platform);
  assert.equal(mode,kind);
  assert.equal(runs.length,9);
  assert.equal(page.verified,9);
  assert.equal(page.timings.length,9);
  assert.deepEqual(codes,[]);
  const catalog = runs[0].catalog ?? null;
  const fields = Object.keys(page.timings[0]).filter(key=>key!=="wall");
  const rows = page.timings.map((record,i)=>{
    const entry=runs[i];
    assert.deepEqual(entry.catalog ?? null,catalog);
    const row=fields.map(key=>record[key]);
    assert(row.every(value=>typeof value==="boolean"||Number.isFinite(value)));
    return [...row,entry.bytes,entry.end-entry.start];
  });
  return {build,platform,mode,verified:page.verified,distinct:page.distinct??null,
    catalog,memory,columns:[...fields,"requestBytes","fixtureMs"],rows};
}

export function attachConfirmation(read, data) {
  const labels = ["confirmed21","confirmed22"];
  const result = {...data, priorUi:["confirmed17","confirmed18"],
    priorConfirmation:data.priorConfirmation ?? data.confirmation,
    confirmedUi:labels, confirmation:{
    revision:"a5d3d2132",files:2143,
    sha256:"8e6ba1d7c3535223c444b1271f02fa30b62ebc967baa0480f9207ae5251f0e88",
    lockSha256:"29ec31a271aabcb95fd3f9a0562d830210cbbf663ac98c573d04113ff53b16b5",
    piPatchSha256:"aa19b283479027e4250eff830e9f78f46d96227f2561ba3ff08181fd4f752811",
  }};
  for(const label of labels){
    const trial = result[label]={};
    for(const [machine,letter] of [["mac","m"],["windows","w"]]){
      const system=trial[machine]={};
      for(const [mode,mid] of [["chat",""],["positioning","p"]]){
        const pair=system[mode]={};
        for(const [side,tag] of [["before","old"],["after","new"]]){
          pair[side]=click(read,"tt-"+letter+"-"+tag+mid+label.slice(-2),data.systems[machine].os,mode);
        }
      }
    }
  }
  return result;
}

if(import.meta.main){
  const root = process.argv[2];
  assert(root,"需要提供点击和服务端运行收据目录");
  const read = f=>JSON.parse(readFileSync(join(root,f),"utf8").trim());
  const data=attachConfirmation(read,JSON.parse(readFileSync(new URL("./samples.json",import.meta.url))));
  const { compare } = await import("./compare.mjs");
  compare(data);
  const output=JSON.stringify(data);
  assert(!/(?:Bearer |https?:\/\/|\/Users\/|\\\\Users\\\\|sk-[a-z0-9]{12,})/i.test(output));
  console.log(output);
}
