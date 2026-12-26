"use client";
import * as React from "react";
import {CHAT_MODEL_RETRY_PAUSED, chatRetryResumeKey} from "@creatoros/contract/provider-error-detail";
import {client} from "@/lib/contract-client";
import {taskRuntimeStatus, type RuntimeTask} from "@/lib/ai-task-runtime";
export {taskRuntimeStatus, type RuntimeTask} from "@/lib/ai-task-runtime";

type ActionTask = RuntimeTask & {errorCode?:string|null; attempt?:number};
const validAttempt = (value:unknown): value is number =>
  typeof value==="number" && Number.isSafeInteger(value) && value>0;

/** 实时暂停随原回执带轮次。只有从历史恢复且缺少轮次时才读取一次原执行任务。 */
function usePausedAttempt(id:string|null, attempt?:number) {
  const [snapshot,setSnapshot]=React.useState<{id:string; attempt?:number}|null>(null);
  React.useEffect(()=>{
    if(!id || validAttempt(attempt)){
      setSnapshot(null);
      return;
    }
    let active=true;
    client.getExecutionTask({params:{taskId:id},query:undefined,body:undefined}).then(row=>{
      if(!active)return;
      const matches=row.id===id && "kind" in row && row.kind==="ai_task" && row.ownerType==="ai_task" &&
        row.runtimeStatus==="waiting_user" && row.errorCode===CHAT_MODEL_RETRY_PAUSED && validAttempt(row.attempt);
      setSnapshot(matches ? {id,attempt:row.attempt} : {id});
    }).catch(()=>{if(active)setSnapshot({id});});
    return ()=>{active=false;};
  },[id,attempt]);
  if(!id)return null;
  if(validAttempt(attempt))return {id,attempt};
  return snapshot?.id===id ? snapshot : null;
}

/** 已映射任务只发送原执行控制；未知结果仅供查看或取消。 */
export function TaskRuntimeActions({task,onUpdated}:{task:ActionTask;onUpdated:()=>void|Promise<void>}){
  const [busy,setBusy]=React.useState(false), [error,setError]=React.useState<string|null>(null);
  const key=React.useRef<{action:string;taskId:string;id:string}|null>(null);
  const status=taskRuntimeStatus(task), taskId=task.executionTaskId;
  const paused=status==="waiting_user" && task.errorCode===CHAT_MODEL_RETRY_PAUSED;
  const snapshot=usePausedAttempt(paused && taskId ? taskId : null,task.attempt);
  if(!taskId)return null;
  const action=["paused","waiting_user"].includes(status)?"resume":status==="failed"?"retry":null;
  const cancellable=["queued","running","retry_wait","paused","waiting_user","unknown_result","pause_requested"].includes(status);
  const resumeKey=snapshot?.attempt ? chatRetryResumeKey(taskId,snapshot.attempt) : undefined;
  const problem=error || (snapshot && !resumeKey ? "无法核对暂停的轮次，请刷新状态。" : null);
  async function command(action:"resume"|"retry"|"cancel"){
    if(!taskId || busy || (action==="resume" && paused && !resumeKey))return;
    setBusy(true);
    setError(null);
    if(key.current?.action!==action || key.current.taskId!==taskId){
      key.current={action,taskId,id:crypto.randomUUID()};
    }
    const idempotencyKey=action==="resume" && resumeKey ? resumeKey : key.current.id;
    try{
      await client.commandExecutionTasks({params:undefined,query:undefined,body:{taskIds:[taskId],command:action,idempotencyKey}});
      key.current=null;
      await onUpdated();
    }catch(error){
      setError(error instanceof Error ? error.message : "操作未确认，请刷新原任务查看");
    }finally{
      setBusy(false);
    }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    {status==="unknown_result"?<span>调用结果待核对，请保留原任务。</span>:null}
    {action?<button type="button" disabled={busy || (paused && !resumeKey)} onClick={()=>void command(action)}>{action==="resume"?"继续原任务":"重试原任务"}</button>:null}
    {cancellable?<button type="button" disabled={busy} onClick={()=>void command("cancel")}>取消任务</button>:null}
    <button type="button" disabled={busy} onClick={()=>void onUpdated()}>刷新状态</button>
    {problem?<span role="alert">{problem}</span>:null}
  </div>;
}
