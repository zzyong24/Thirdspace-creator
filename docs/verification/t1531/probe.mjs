// 只在一次性源码副本的桌面自测中加一次 CSS 对照，测量后退出。无需授权或用户数据。
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

async function compare(size, record, frame) {
  const prop = "--qa-ui-ratio";
  const width = "calc(1 + tan(atan2(100vw - 1440px, 4000px)))";
  const height = "tan(atan2(100dvh, 864px))";
  const full = "clamp(1, min(" + width + ", " + height + "), 1.5)";
  const division = "clamp(1, min(1 + (100vw - 1440px) / 4000px, 100dvh / 864px), 1.5)";
  const base = document.documentElement;
  if (CSS.registerProperty) {
    CSS.registerProperty({name:prop, syntax:"<number>", inherits:true, initialValue:"1"});
    base.style.setProperty(prop,full);
  }
  const root = document.createElement("div");
  root.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;width:0;height:0;overflow:hidden";
  base.appendChild(root);
  const expr = {
    fixed:"1.5", width, height, full, division,
    actual:"var(--qa-value)", inherited:"var(--qa-ui-ratio)", registered:"var(--qa-ui-ratio)",
    typedDivision:"var(--qa-ui-ratio)", percent:"calc(100% * " + full + ")",
    plain:"calc(tan(atan2(100vw, 4000px)) + 0.64)",
  };
  const boxes = Object.entries(expr).map(([label,rule])=>{
    const el = document.createElement("div"), child = document.createElement("div");
    el.style.cssText="width:100px;height:10px";
    el.style.setProperty("--qa-value",full);
    if(label==="registered"||label==="typedDivision")el.style.setProperty(prop,label==="registered"?full:division);
    el.style.setProperty("zoom",rule);
    child.style.cssText="width:100px;height:10px";
    child.style.setProperty("zoom","calc(1 / "+rule+")");
    el.appendChild(child);
    root.appendChild(el);
    return [label, rule, el, child];
  });
  for (const [w,h] of [[1280,800],[3440,1440],[760,480],[3440,1440]]) {
    await size(w,h);
    await frame();await frame();
    const body=getComputedStyle(document.body);
    await record("scale-probe", {
      width:innerWidth,height:innerHeight,
      media:matchMedia("screen and (min-width:1441px) and (min-height:865px)").matches,
      supports:CSS.supports("zoom","tan(atan2(1px,1px))"),
      zoom:body.zoom,current:document.body.currentCSSZoom??null,scale:body.getPropertyValue("--creatoros-ui-scale"),
      inherited:getComputedStyle(base).getPropertyValue(prop),heightRule:body.getPropertyValue("--creatoros-window-height"),
      boxes:boxes.map(([label,rule,el,child])=>({
        label,supported:CSS.supports("zoom",rule),computed:getComputedStyle(el).zoom,
        scaled:el.getBoundingClientRect().width,child:child.getBoundingClientRect().width,
      })),
    });
  }
  root.remove();
  base.style.removeProperty(prop);
  // 只影响即将退出的隔离激活页。分别以 CSS 布局坐标和视口坐标做命中对照。
  const marker=document.createElement("div");
  marker.style.cssText="position:fixed;top:120px;left:220px;width:100px;height:32px;opacity:0;z-index:999999;pointer-events:auto";
  document.body.appendChild(marker);
  document.body.style.setProperty("--creatoros-ui-scale",division);
  document.body.style.setProperty("zoom","var(--creatoros-ui-scale)");
  await frame();await frame();
  const rectangle=marker.getBoundingClientRect();
  const at=(x,y)=>document.elementFromPoint(x,y)===marker;
  const code=document.querySelector("#activate-code");
  const r=code.getBoundingClientRect();
  await record("coordinate-probe",{
    width:innerWidth,height:innerHeight,zoom:getComputedStyle(document.body).zoom,
    current:marker.currentCSSZoom??null,marker:rectangle.toJSON(),offset:marker.offsetWidth,
    clientWidth:document.body.clientWidth,body:document.body.getBoundingClientRect().toJSON(),
    unscaledHit:at(270,136),scaledHit:at(405,204),
    form:r.toJSON(),center:document.elementFromPoint(innerWidth/2,r.top+r.height/2)===code,
    scaledCenter:document.elementFromPoint(innerWidth/2,1.5*(r.top+r.height/2))===code,
  });
  marker.remove();
  if(!CSS.registerProperty)return;
  CSS.registerProperty({name:"--qa-app-height",syntax:"<length>",inherits:true,initialValue:"0px"});
  base.style.setProperty(prop,division);
  base.style.setProperty("--qa-app-height","calc(100dvh / var(--qa-ui-ratio))");
  const sentinel=document.createElement("div"), child=document.createElement("div");
  sentinel.style.cssText="position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;width:100px";
  child.style.cssText="width:100px;height:10px";
  sentinel.appendChild(child);
  document.body.appendChild(sentinel);
  for(const mode of ["direct","inherited","literal"]){
    document.body.style.setProperty("--creatoros-ui-scale", mode==="direct"?division:mode==="inherited"?"var(--qa-ui-ratio)":"1.5");
    await frame();await frame();
    const css=getComputedStyle(sentinel),body=getComputedStyle(document.body);
    child.style.setProperty("zoom","calc(1 / var(--creatoros-ui-scale))");
    const heights={};
    for(const [k,val] of Object.entries({
      logical:"100dvh",compensated:"var(--creatoros-window-height)",percent:"100%",px:"960px",
      registered:"var(--qa-app-height)",inverse:"calc(100dvh / 1.5)",
    })){
      sentinel.style.height=val;
      heights[k]=[css.height,sentinel.offsetHeight,sentinel.getBoundingClientRect().height];
    }
    await record("length-probe",{mode,heights,zoom:body.zoom,childZoom:getComputedStyle(child).zoom,
      appHeight:body.getPropertyValue("--qa-app-height"),ratio:body.getPropertyValue(prop),
      bodyHeight:document.body.clientHeight,viewport:innerHeight});
  }
  sentinel.remove();
}
const file="frontend/src-tauri/src/t1530.js";
assert(!existsSync(".git") && !existsSync("../.git"));
assert.equal(readFileSync("../owner","utf8").trim(),"creatoros-1530-4ffe1971");
const src=readFileSync(file,"utf8");
const start=src.indexOf('      const size = async (w,h) => {'), end=src.indexOf("      await journey({client");
const target="      if(location.pathname==='/activate'){";
assert(start>0&&end>start&&src.split(target).length===2);
const probe="      if (phase===9 && debug && location.pathname==='/activate') {\n"+
  src.slice(start,end)+"\nawait ("+compare.toString()+")(size, record, frame);return stop('initialized');\n}\n";
writeFileSync(file,src.replace(target,()=>probe+target));
