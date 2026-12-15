import {it,expect,vi,afterEach} from "vitest";
import type {CreationOperation} from "@/lib/creation-workspace-scope";
import { desktopUpdateBlocker } from "@/lib/desktop-update-guard";
import {uploadFileForCopilot, uploadFileToProject} from "./upload-to-project";
vi.mock("./ammo-dump-zone",()=>({assignTagsBestEffort:vi.fn(async()=>{})}));
afterEach(()=>vi.unstubAllGlobals());
it("PUT中切组后不complete/link/排新AI，取消仅旧scope（TMP候选，未运行）",async()=>{
  const controller=new AbortController();let active=true;
  const api={createUpload:vi.fn(async()=>({uploadId:"u",uploadUrl:"https://signed.invalid",assetId:"a"})),completeUpload:vi.fn(),createMaterialLink:vi.fn(),createAITask:vi.fn()};
  const operation={scope:{groupId:"g",accountId:null},epoch:0,signal:controller.signal,client:api,assertCurrent:()=>{if(!active)throw new DOMException("切组","AbortError");}} as unknown as CreationOperation;
  vi.stubGlobal("fetch",vi.fn(async(_url:unknown,init:RequestInit)=>{expect(init.signal).toBe(controller.signal);active=false;controller.abort();return new Response(null,{status:200});}));
  await expect(uploadFileForCopilot(new File(["x"],"x.png",{type:"image/png"}),"p",operation)).rejects.toThrow();
  expect(api.completeUpload).not.toHaveBeenCalled();expect(api.createMaterialLink).not.toHaveBeenCalled();expect(api.createAITask).not.toHaveBeenCalled();
});

it("共享上传入口保护项目批量上传和编导附件，任一失败或取消都仅释放本次保护", async () => {
  const one = Promise.withResolvers<never>();
  const two = Promise.withResolvers<never>();
  const api = {createUpload:vi.fn().mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise)};
  const operation={assertCurrent(){},client:api} as unknown as CreationOperation;
  const file=new File(["x"],"素材.png",{type:"image/png"});
  const batch=uploadFileToProject("project", file, operation);
  const attachment=uploadFileForCopilot(file, null, operation);
  const both=desktopUpdateBlocker();
  one.reject(new DOMException("已取消","AbortError"));
  await expect(batch).rejects.toThrow();
  const remaining=desktopUpdateBlocker();
  two.reject(new Error("上传中断"));
  await expect(attachment).rejects.toThrow("上传中断");
  expect(desktopUpdateBlocker()).toBeNull();
  expect(both).toContain("上传");
  expect(remaining).toContain("上传");
});
