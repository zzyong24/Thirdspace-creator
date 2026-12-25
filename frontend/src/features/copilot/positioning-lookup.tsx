"use client";

import { useEffect, useState, type MouseEventHandler } from "react";
import Link from "next/link";
import { client } from "@/lib/contract-client";
import { readChatToolOutcome } from "./chat-tool-outcome";

/** 此处只读设置摘要，不测试密钥。显示状态不参与提交准入。 */
export function PositioningLookupStatus({ onSettings, streaming }: {
  onSettings: MouseEventHandler<HTMLAnchorElement>;
  streaming: boolean;
}) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const result = await client.getEveryInfra({params: undefined, query: undefined, body: undefined});
        if (active) setConfigured(result.configured);
      } catch { /* 状态未知时只解释用途，服务端每轮重新确认。 */ }
    }
    void read();
    return () => { active = false; };
  }, []);

  const text = "万有引擎（可选）" + (configured === null ? "" : configured ? "· 已配置" : "· 未配置");
  return (
    <span data-slot="positioning-lookup" className="text-xs text-muted-foreground">
      {streaming ? text : (
        <Link href="/settings?highlight=everyinfra" prefetch={false} onClick={onSettings}
          title="万有引擎查询平台数据可能产生费用。直接聊定位无需配置。点击查看设置。"
          className="underline decoration-dotted underline-offset-4 hover:text-brand">
          {text}
        </Link>
      )}
    </span>
  );
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export type LookupIssue = { reason: string; browserUnavailable?: true };

/** 只折叠已知未产生副作用的补充查询。登录、授权、可能计费但结果未知等回执仍走原有提示。 */
export function positioningLookupIssue(name: string, raw: unknown): LookupIssue | null {
  if (name !== "everyinfra.query" && name !== "material.gather") return null;
  const result = readChatToolOutcome(raw);
  const data = record(result.data);
  const host = record(record(raw)?.__creatorosOutcome);
  if (!data || data.kind !== name || result.phase === "unknown" || data.automaticReplayBlocked) return null;
  if (host && (host.sideEffect !== "none" || !result.blocksData)) return null;
  const code = record(host?.error)?.code;
  if (name === "material.gather" && data.grounding === "unavailable" &&
      data.recoveryState === "browser_runtime_unavailable" && result.phase === "blocked" && code === "permission") {
    return {reason:"修复应用内浏览器后，可再补查网页。", browserUnavailable:true};
  }
  if (code && code !== "transient" && code !== "no_evidence") return null;
  if (name === "everyinfra.query") {
    if (data.status !== "error") return null;
    if (data.code === "EVERYINFRA_NOT_CONFIGURED") return {reason:"万有引擎未配置，未查询平台数据。"};
    return result.reason ? {reason:result.reason} : null;
  }
  if (data.grounding !== "unavailable" || !result.reason || data.recoveryState) return null;
  return {reason:result.reason};
}

export function PositioningLookupDetails({ issues }: { issues: ReadonlyMap<number, LookupIssue> }) {
  const details = [...issues.values()];
  return (
    <details data-slot="positioning-lookup-details"
      className="mt-1.5 rounded-lg border border-border bg-surface-subtle px-3 py-2 text-sm text-muted-foreground">
      <summary className="cursor-pointer leading-relaxed">
        {details.some(issue => issue.browserUnavailable) ? "浏览器搜索暂不可用" : "部分补充资料未获取"}，可根据你的描述继续定位。
      </summary>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed [overflow-wrap:anywhere]">
        {[...new Set(details.map(issue => issue.reason))].map(reason => <li key={reason}>{reason}</li>)}
      </ul>
    </details>
  );
}
