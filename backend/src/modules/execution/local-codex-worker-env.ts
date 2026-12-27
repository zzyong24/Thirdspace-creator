/** 仅本地Codex宿主所需的现有供应商环境；不记录、不落库、不覆盖全局配置。 */
export function localCodexWorkerEnv(source:NodeJS.ProcessEnv=process.env):Record<string,string>{
 const result:Record<string,string>={};
 for(const name of ['CODEX_HOME','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','SSL_CERT_FILE','SSL_CERT_DIR']){
  const value=source[name];if(typeof value==='string')result[name]=value;
 }
 // ALL_PROXY 等不在透传清单中。只告诉 worker 放弃直连优化，不扩大子进程可见的地址和凭据。
 if(Object.keys(source).some(key=>/^(?:https?|all|no)_proxy$/i.test(key)&&source[key]!==undefined))
  result.CREATOROS_CODEX_PROXY_ENV='1';
 return result;
}
