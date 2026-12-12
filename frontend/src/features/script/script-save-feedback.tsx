"use client";

import * as React from "react";
import { ErrorCode } from "@creatoros/contract";
import { client } from "@/lib/contract-client";
import { HttpTransportError } from "@/lib/http-transport";
import { creationScopeKey, readCreationScope } from "@/lib/creation-workspace-scope";
import { readVersionWindow, type ScriptVersion } from "./script-version-reader";

/** 只识别写入前的校验/权限拒绝和事务回滚。断网、未知错误码和服务端异常都要先查原结果。 */
export function scriptSaveRejection(error: unknown) {
  if (!(error instanceof HttpTransportError)) return null;
  if (error.status === 409 && error.code === ErrorCode.ConflictError) return "conflict";
  if (error.status === 400 && error.code === ErrorCode.ValidationError) return "invalid";
  if ((error.status === 401 && error.code === ErrorCode.AuthenticationError)
    || (error.status === 404 && error.code === ErrorCode.OwnershipError)
    || (error.status === 428 && error.code === ErrorCode.AccountRequiredError)) return "access";
  return null;
}

export function scriptSaveMessage(error: unknown, unknownResult: boolean) {
  if (unknownResult) return "保存结果尚未确认，已保留输入。再次保存会先核对原结果，不会重复追加。";
  switch (scriptSaveRejection(error)) {
    case "conflict": return "脚本已经更新，本地修改仍在。请先核对最新版本。";
    case "invalid": return "脚本内容未通过校验，请修正后再保存。";
    case "access": return "当前账号无法保存此稿，请核对项目和账号组。";
    default: return error instanceof Error ? error.message : "未能保存，请核对当前稿。";
  }
}

/** 冲突时只读对照。必须用户显式选择才会改变后续保存的版本基准。 */
export function ScriptSaveFeedback({failure, artifactId, projectId, scopeKey, onContinue}: {
  failure: {message: string; conflict: boolean};
  artifactId: string | null;
  projectId: string | null;
  scopeKey: string;
  onContinue(versionId: string): void;
}) {
  const [latest, setLatest] = React.useState<ScriptVersion | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => {
    if (!artifactId || !failure.conflict || creationScopeKey(readCreationScope()) !== scopeKey) return;
    let active = true;
    const current = () => active && creationScopeKey(readCreationScope()) === scopeKey;
    void (async () => {
      const row = await client.getArtifact({params: {artifactId}, query: undefined, body: undefined});
      if (!current()) return;
      if (row.id !== artifactId || (projectId && row.projectId !== projectId)) throw Error();
      const found = await readVersionWindow(client, artifactId, row.currentVersionId);
      if (found.current.artifactId !== artifactId) throw Error();
      if (current()) setLatest(found.current);
    })().catch(() => { if (current()) setFailed(true); });
    return () => { active = false; };
  }, [artifactId, projectId, scopeKey, failure, attempt]);
  return (
    <div className="mt-2 text-xs text-warning">
      <p role="alert">{failure.message}</p>
      {failure.conflict && latest && latest.artifactId === artifactId ? (
        <details className="mt-1">
          <summary className="cursor-pointer">对照服务器版本 v{latest.versionNumber}</summary>
          <p className="my-2 max-h-48 overflow-auto whitespace-pre-wrap text-foreground">{latest.contentText || "空白版本"}</p>
          <button type="button" className="text-brand underline" onClick={() => {
            if (creationScopeKey(readCreationScope()) === scopeKey) onContinue(latest.id);
          }}>保留本地修改，基于 v{latest.versionNumber} 继续编辑</button>
        </details>
      ) : failure.conflict && failed ? (
        <button type="button" className="text-brand underline" onClick={() => { setFailed(false); retry(); }}>重新读取最新版本</button>
      ) : null}
    </div>
  );
}
