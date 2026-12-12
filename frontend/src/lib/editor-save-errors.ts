"use client";

import * as React from "react";
import {describeUserError} from "./ai-error-humanize";

type EditorVersion = {projectId: string; outputId: string; artifactId: string; currentVersionId: string};
type Refusal<T> = {
  kind: "conflict" | "invalid";
  message: string;
  latest?: T;
  reading?: boolean;
};

// 只认创建版本接口明确返回的业务拒绝。网络中断、未知错误和后续读回失败都要保留原请求。
export function editorSaveRefusal(error: unknown) {
  const response = error as {status?: unknown; code?: unknown} | null;
  if (response?.status === 409 && response.code === "ConflictError") return "conflict";
  if (response?.status === 400 && response.code === "ValidationError") return "invalid";
  return null;
}

export function clearEditorRequest(key: string, original: string) {
  if (sessionStorage.getItem(key) === original) sessionStorage.removeItem(key);
}

export function useEditorSaveRefusal<T extends EditorVersion>() {
  const [issue, setIssue] = React.useState<Refusal<T> | null>(null);
  const active = React.useRef<Refusal<T> | null>(null);
  const update = React.useCallback((next: Refusal<T> | null) => {
    active.current = next;
    setIssue(next);
  }, []);
  const clear = React.useCallback(() => update(null), [update]);
  React.useEffect(() => () => { active.current = null; }, []);

  async function submit<R>(key: string, original: string, create: () => Promise<R>, current: () => boolean) {
    try {
      return await create();
    } catch (error) {
      const kind = editorSaveRefusal(error);
      if (!kind) throw error;
      clearEditorRequest(key, original);
      if (current()) {
        const message = describeUserError(error, kind === "conflict" ? "保存遇到冲突。" : "请检查稿件内容。");
        update({kind, message: `${message} 本地修改已保留，尚未保存。`});
      }
      return null;
    }
  }

  async function compare(base: T, read: () => Promise<T>) {
    if (active.current?.kind !== "conflict" || active.current.reading) return;
    const pending = {...active.current, reading: true};
    update(pending);
    try {
      const latest = await read();
      if (active.current !== pending) return;
      if (latest.projectId !== base.projectId || latest.outputId !== base.outputId ||
          latest.artifactId !== base.artifactId || !latest.currentVersionId) throw Error();
      update({kind: "conflict", latest, message: "请对照下方的最新稿。保存本地稿会生成新版本，不会自动合并两份修改。"});
    } catch {
      if (active.current === pending) update({kind: "conflict", message: "无法核对最新版本，本地修改已保留，请重试。"});
    }
  }

  return {issue, clear, submit, compare, blocked: () => Boolean(active.current)};
}
