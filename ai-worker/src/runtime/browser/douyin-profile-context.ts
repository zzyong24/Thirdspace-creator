import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {guardedLaunch,chromiumSandboxOpts,type GuardedLaunchOptions} from './chromium-guard';
import {launchWithBrowser} from './browser-launch';

/**
 * 无头读取沿用扫码窗口的浏览器标识。无头 Chrome 默认把自己报成 HeadlessChrome，同一登录会话
 * 换成无头标识访问创作者中心容易触发平台风控。版本取自该档案上次打开时浏览器写下的
 * `Last Version`；读不到时保持浏览器原值，不臆造版本。
 * SEMANTIC_BOUNDARY_ALLOW: 只解析浏览器写下的版本号格式，不判断任何内容语义。
 */
export async function headedUserAgentFor(authDir:string,platform:NodeJS.Platform=process.platform):Promise<string|undefined>{
 const text=await readFile(path.join(authDir,'Last Version'),'utf8').catch(()=>'');
 const major=/^(\d{2,4})\.\d+/.exec(text.trim())?.[1];
 // Chrome 的精简 UA 固定报这几种系统字符串和 主版本.0.0.0。
 const system=platform==='darwin'?'Macintosh; Intel Mac OS X 10_15_7':platform==='win32'?'Windows NT 10.0; Win64; x64':platform==='linux'?'X11; Linux x86_64':undefined;
 if(!major||!system)return undefined;
 return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** 调用者必须已持有同一规范账号目录的跨进程租约；不会自行取得用户授权。 */
export function openDouyinProfileContext(authDir:string,headless:boolean,options:Pick<GuardedLaunchOptions,'signal'|'onStopped'>={}){
 return guardedLaunch(authDir,async()=>{
  const {chromium}=await import('@playwright/test');
  options.signal?.throwIfAborted();
  await mkdir(authDir,{recursive:true});
  options.signal?.throwIfAborted();
  const userAgent=headless?await headedUserAgentFor(authDir):undefined;
  options.signal?.throwIfAborted();
  return launchWithBrowser(selection=>chromium.launchPersistentContext(authDir,{
   headless,...selection,...chromiumSandboxOpts(),acceptDownloads:true,
   // 扫码窗口按真实窗口尺寸渲染：固定视口会让页面尺寸大于窗口，像自动化环境，也可能挡住二维码。
   viewport:headless?{width:1440,height:900}:null,
   ...(userAgent?{userAgent}:{}),
   args:['--disable-blink-features=AutomationControlled','--no-proxy-server'],
   // 与网站登录、热点宝窗口一致，不带“受自动测试软件控制”的自动化开关。
   ignoreDefaultArgs:['--enable-automation'],
  }));
 },{...options,label:'抖音浏览器窗口'});
}
