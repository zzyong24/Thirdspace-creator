import {afterEach,expect,it} from "vitest";
import {editorSaveRefusal,clearEditorRequest} from "./editor-save-errors";

afterEach(()=>sessionStorage.clear());

it("只按创建接口的状态和错误码共同判断明确拒绝",()=>{
  expect(editorSaveRefusal({status:409,code:"ConflictError"})).toBe("conflict");
  expect(editorSaveRefusal({status:400,code:"ValidationError"})).toBe("invalid");
  for(const error of [
    new Error("409 ConflictError"), {status:409}, {code:"ValidationError"},
    {status:500,code:"ConflictError"}, {status:409,code:"Unknown"}, null, undefined,
  ]) expect(editorSaveRefusal(error)).toBeNull();
});

it("旧稿迟到的响应不能移除同一作品下一笔待核对请求",()=>{
  const key="test:editor";
  sessionStorage.setItem(key,"new");
  clearEditorRequest(key,"old");
  expect(sessionStorage.getItem(key)).toBe("new");
  clearEditorRequest(key,"new");
  expect(sessionStorage.getItem(key)).toBeNull();
});
