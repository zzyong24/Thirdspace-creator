"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { SectionCard } from "@/components/project/section-card";
import { Button } from "@/components/ui/button";
import { client } from "@/lib/contract-client";
type Status = Awaited<ReturnType<typeof client.getLogReporting>>;
const empty = { params: undefined, query: undefined, body: undefined };
export function EncryptedLogReportingCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [logs, setLogs] = useState(false);
  const [metrics, setMetrics] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const token = ++generation.current;
    setError(null);
    try {
      const next = await client.getLogReporting(empty);
      if (token !== generation.current) return;
      setStatus(next);
      setLogs(next.enabled);
      setMetrics(next.metricsEnabled);
    } catch {
      if (token === generation.current)
        setError("共享状态暂时无法读取，请重试。");
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  const save = async () => {
    if (!status || pending) return;
    const token = generation.current;
    setPending(true);
    setError(null);
    try {
      await client.setLogReporting({
        params: undefined,
        query: undefined,
        body: { enabled: logs, metricsEnabled: metrics, consentVersion: 2 },
      });
      if (token === generation.current) await load();
    } catch {
      if (token === generation.current)
        setError("保存结果暂时无法确认，请刷新状态后再操作。");
    } finally {
      if (generation.current === token || generation.current === token + 1)
        setPending(false);
    }
  };
  return (
    <SectionCard
      title="运行诊断共享"
      description="可以分别选择要共享的内容；软件空闲时每天最多发送一次。"
    >
      <div className="space-y-4" data-slot="encrypted-log-reporting">
        <p className="text-sm text-muted-foreground">
          数据发给 CreatorOS 运营服务（Growth）。诊断日志先在本机隐去敏感信息并加密，再整份发送，里面可能有出错详情和当时的运行情况；只有管理员能解密查看，云端保存 30 天。运行指标只有成功率、出错次数、耗时和一个随机安装编号，云端保存 90 天，不含正文、提示词、账号或密钥。
        </p>
        {!status ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm">
              {error ? "状态读取失败" : "正在读取共享状态…"}
            </span>
            {error && (
              <Button size="sm" variant="outline" onClick={() => void load()}>
                重试读取
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="space-y-3 rounded-lg border px-4 py-3">
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  aria-label="共享加密诊断日志"
                  className="mt-1"
                  checked={logs}
                  disabled={
                    pending ||
                    (!status.uploadAvailable && !status.enabled && !logs)
                  }
                  onChange={(event) => setLogs(event.target.checked)}
                />
                <span>
                  <span className="font-medium">加密诊断日志</span>
                  <span className="mt-1 block text-muted-foreground">
                    出错时先记在本机，第二天软件空闲时再发送。
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  aria-label="共享运行指标"
                  className="mt-1"
                  checked={metrics}
                  disabled={pending}
                  onChange={(event) => setMetrics(event.target.checked)}
                />
                <span>
                  <span className="font-medium">运行指标</span>
                  <span className="mt-1 block text-muted-foreground">
                    分别统计任务成功、失败、取消和结果不明的次数。
                  </span>
                </span>
              </label>
            </div>
            {!status.uploadAvailable && (
              <p role="status" className="text-sm text-muted-foreground">
                诊断日志要在桌面客户端里开启；运行指标可以单独设置。
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                disabled={
                  pending ||
                  (logs === status.enabled && metrics === status.metricsEnabled)
                }
                onClick={() => void save()}
              >
                {pending ? "正在保存…" : "保存共享设置"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => void load()}
              >
                刷新状态
              </Button>
              <span className="text-sm text-muted-foreground">
                日志{status.enabled ? "已开启" : "未开启"} · 指标
                {status.metricsEnabled ? "已开启" : "未开启"}
              </span>
            </div>
            <div
              className="space-y-1 text-sm text-muted-foreground"
              aria-live="polite"
            >
              <p>
                {status.lastUploadedAt
                  ? `最近收到：${new Date(status.lastUploadedAt).toLocaleString("zh-CN")}`
                  : "尚未上报"}{" "}
                · 待发指标记录 {status.pendingCount} 条
              </p>
              {status.nextAttemptAt &&
                (status.enabled || status.metricsEnabled) && (
                  <p>
                    下次可上报：
                    {new Date(status.nextAttemptAt).toLocaleString("zh-CN")}
                    以后，等待软件空闲。
                  </p>
                )}
              {status.remotePaused && (
                <p>运营服务暂停了接收，之后每天会自动检查是否恢复。</p>
              )}
              {status.lastErrorCode && (
                <p>
                  {status.lastErrorCode.startsWith("LOG_PENDING_SOURCE") ||
                  status.lastErrorCode === "LOG_PENDING_EXPIRED"
                    ? "部分旧日志已无法恢复，其余日志会继续发送。"
                    : status.lastErrorCode === "LOG_PENDING_ROUND_BUDGET"
                      ? "今天的发送量已满，剩下的日志之后几天再发。"
                      : "上次发送未完成，下一日空闲时再试。"}
                </p>
              )}
            </div>
          </>
        )}
        <p className="text-sm text-muted-foreground">
          生成、渲染、导出和发布时不会发送；退出软件会中止发送。取消勾选并保存即可停止以后的发送，已经收到的数据会按上面的保存期限删除。
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </SectionCard>
  );
}
