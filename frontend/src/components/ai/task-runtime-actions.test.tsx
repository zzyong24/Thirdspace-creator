import {fireEvent,render,screen,waitFor} from "@testing-library/react";
import {beforeEach,expect,it,vi} from "vitest";
import {CHAT_MODEL_RETRY_PAUSED} from "@creatoros/contract/provider-error-detail";
import {TaskRuntimeActions} from "./task-runtime-actions";

const {read,command}=vi.hoisted(()=>({read:vi.fn(),command:vi.fn()}));
vi.mock("@/lib/contract-client",()=>({client:{getExecutionTask:read,commandExecutionTasks:command}}));
const stopped={executionTaskId:"same-task",status:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED};
const button=()=>screen.getByRole("button",{name:"继续原任务"});
const onUpdated=vi.fn();
beforeEach(()=>{
  read.mockReset().mockResolvedValue({id:stopped.executionTaskId,kind:"ai_task",ownerType:"ai_task",
    runtimeStatus:"waiting_user",attempt:3,errorCode:CHAT_MODEL_RETRY_PAUSED});
  command.mockReset().mockResolvedValue({tasks:[]});
  onUpdated.mockReset();
});

it("两处提示对同一次暂停只使用同一个命令，下一次暂停另计，已收到回执不再读库",async()=>{
  for(const attempt of [3,3,4]){
    const task={...stopped,attempt};
    const view=render(<TaskRuntimeActions task={task} onUpdated={onUpdated}/>);
    fireEvent.click(button());
    await waitFor(()=>expect(button()).toBeEnabled());
    view.unmount();
  }
  expect(command.mock.calls.map(([{body}])=>body.idempotencyKey)).toEqual([
    "pi-resume:v1:3:same-task","pi-resume:v1:3:same-task","pi-resume:v1:4:same-task",
  ]);
  expect(read).not.toHaveBeenCalled();
});

it("刷新只在缺轮次时取一次原任务，与实时提示使用相同继续命令",async()=>{
  render(<TaskRuntimeActions task={stopped} onUpdated={onUpdated}/>);
  expect(button()).toBeDisabled();
  await waitFor(()=>expect(button()).toBeEnabled());
  expect(read).toHaveBeenCalledTimes(1);
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(button());
  await waitFor(()=>expect(onUpdated).toHaveBeenCalledOnce());
  expect(command.mock.calls[0][0].body.idempotencyKey).toBe("pi-resume:v1:3:same-task");
});

it.each([{id:"other"},{attempt:0},{runtimeStatus:"running"},{errorCode:null}])("状态已变 %j 不借旧按钮继续",async change=>{
  read.mockResolvedValueOnce({id:"same-task",kind:"ai_task",ownerType:"ai_task",attempt:3,
    runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED,...change});
  render(<TaskRuntimeActions task={stopped} onUpdated={onUpdated}/>);
  await waitFor(()=>expect(read).toHaveBeenCalledOnce());
  expect(button()).toBeDisabled();
  fireEvent.click(button());
  expect(command).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("刷新");
});
