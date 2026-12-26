import { ENDPOINTS } from "./endpoints";
import { getCliOperationPolicy,type CliEffect } from "./cli-policy";

export {ASSISTANT_EXTERNAL_HOST_TOOL_NAMES, isAssistantEngineToolAllowed} from "./assistant-engine-tool-policy";

export function getAssistantOperationSummary(operation:string){
  const endpoint=Object.values(ENDPOINTS).find(entry=>entry.id===operation),policy=getCliOperationPolicy(operation);
  if(!endpoint||!policy)return null;
  return {operation:endpoint.id,domain:endpoint.id.split(".")[0]!,method:endpoint.method,path:endpoint.path,
    ...policy,hasParams:Boolean(endpoint.params),hasQuery:Boolean(endpoint.query),hasBody:Boolean(endpoint.body)};
}
export function listAssistantOperations(input:{domain?:string;effect?:CliEffect;offset?:number;limit?:number}={}){
  const offset=input.offset??0,limit=input.limit??20;
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error("操作目录分页范围无效");
  const rows=Object.values(ENDPOINTS).map(endpoint=>getAssistantOperationSummary(endpoint.id)!)
    .filter(entry=>(!input.domain||entry.domain===input.domain)&&(!input.effect||entry.effect===input.effect))
    .sort((left,right)=>left.operation.localeCompare(right.operation));
  const page=rows.slice(offset,offset+limit),nextOffset=offset+page.length<rows.length?offset+page.length:null;
  return {rows:page,total:rows.length,offset,limit,hasMore:nextOffset!==null,nextOffset};
}
