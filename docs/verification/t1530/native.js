// 编译时只嵌入带独立标识的验收副本。原生页水合后使用产品自身客户端，不安装远程调试通道。
if (window === top && location.hostname === "127.0.0.1") {
  window.addEventListener("t1530-ready", async ({detail: {client, fetchCreatorApi, invoke}}) => {
    const call = (op, data = {}) => invoke("native_trial", {op, data});
    const record = async (kind, data) => {
      await call("report", {kind, data});
      // 仅在一项计时已完成后留出独立窗口取证时间。
      if ((kind==="layout" && ((data.requested.width===1280 && data.page!=="workspace") ||
            (data.page==="workspace" && data.requested.height===1440))) ||
          kind==="layout-menu" || (kind==="journey-turn" && data.engine==="codex" && data.round===3)) await delay(6400);
    };
    const stop = reason => call("stop", {reason});
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const start=performance.now();
    try {
      const {phase, state, port, debug} = await call("open");
      if (document.documentElement.dataset.desktop !== '1') throw Error("未使用桌面页面");
      await record("hydrated", {path:location.pathname,visibility:document.visibilityState});
      if(location.pathname!=='/activate'){
        await Promise.race([frame().then(frame),delay(9000).then(()=>{throw Error("没有收到 WebView 帧回调")})]);
      }
      await record("ready", {path:location.pathname, engine:navigator.userAgent, desktop:true,
        width:innerWidth, height:innerHeight, dpr:devicePixelRatio, visibility:document.visibilityState,
        sinceNavigationMs:Math.round(performance.now()), afterHydrationMs:Math.round(performance.now()-start)});
      if(location.pathname==='/activate'){
        const input=document.querySelector('#activate-code');
        const r=input?.getBoundingClientRect();
        const hit=!!r && r.width>0 && r.height>0 && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input;
        await record("activation", {hit, heading:!!document.querySelector('[data-testid=activate-page]'),
          form:!!document.querySelector('[data-testid=activate-form]'), fontSize:input?getComputedStyle(input).fontSize:null});
        if(!hit) throw Error("激活输入框不可用");
        if(phase===0 && !debug){await delay(10500); return stop("activation");}
        if(phase===9 && debug) {
          // 先让外部进程观察器核对宿主和随包服务，耗时不计入首屏或登录操作。
          await delay(5000);
          const decision=await invoke("license_activate", {code:crypto.randomUUID()});
          const {licensed, signatureVerified, strictVerify}=decision;
          await record("dev-fixture", {licensed, signatureVerified, strictVerify});
          if(!licensed || !signatureVerified || !strictVerify) throw Error("独立联调签名验证未通过");
          return stop("initialized");
        }
        throw Error("缺少已激活的独立开发测试环境");
      }
      if(phase===9 && debug) return stop("initialized");
      const size = async (w,h) => {
        await call("size",{w,h});
        let inset=0;
        for(let i=0;i<35;i++){
          await delay(30);
          await frame(); await frame();
          const geom=await call("geometry");
          const dw=geom.width/geom.scale-innerWidth, dh=geom.height/geom.scale-innerHeight;
          if(i===5 || i===34)await record("resize-check",{w,h,inset,...geom,innerWidth,innerHeight});
          // WKWebView 可视区不含系统标题栏。仅在实测差值一致时补足客户区，仍按页面实际尺寸验收。
          if (i===5 && dh>1.5 && dh<=64 && Math.abs(h-innerHeight-dh)<=1.5) {
            inset=Math.round(dh);
            await call("size",{w,h,inset});
            continue;
          }
          if(Math.abs(dw)<=1.5 && dh>=-1.5 && dh<=64 && Math.abs(innerWidth-w)<=1.5 && Math.abs(innerHeight-h)<=1.5){
            await record("native-size",{w,h,...geom,innerWidth,innerHeight,inset,chromeHeight:dh});
            return {innerWidth,innerHeight};
          }
        }
        throw Error("原生窗口与页面尺寸不一致");
      };
      await journey({client,fetchCreatorApi,phase,state,layout,size,record,stop,
        save:()=>call("save",state),probe:()=>call("probe"),modelUrl:"http://127.0.0.1:"+port+"/v1"});
    } catch (e) {
      const clean=String(e instanceof Error?e.message:e).replace(/[a-z0-9_.=-]{15,}/gi,"[...]").slice(0,140);
      console.error("T1530_NATIVE_TEST_FAILURE");
      await record("failure",{path:location.pathname,reason:clean}).catch(()=>{});
      await stop("failure").catch(()=>{});
    }
  },{once:true});
}
