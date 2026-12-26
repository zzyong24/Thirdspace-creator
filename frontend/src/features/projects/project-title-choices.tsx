import Link from "next/link";
import type { GroupWorkspaceQuery } from "@creatoros/contract";
import type { AmbiguousProjectTitle } from "./project-route-data";

// 旧链接可能有很多同名项目。只展示简介开头，不把完整长稿随选项返回。
function BriefPreview({ brief }: { brief?: string }) {
  const text = brief?.trim();
  if (!text) return null;
  // 按 Unicode 码点截取，避免在代理对中间切断，长简介也只扫描所需的前缀。
  const prefix = text.match(/^[\s\S]{1,80}/u)![0];
  return (
    <span className="block break-words text-sm text-muted-foreground">
      {prefix}{prefix.length < text.length ? "…" : ""}
    </span>
  );
}

export function ProjectTitleChoices({
  error,
  review,
  works,
}: { error: AmbiguousProjectTitle } & (
  | { review: GroupWorkspaceQuery; works?: never }
  | { review?: never; works?: boolean }
)) {
  const query = new URLSearchParams();
  if (review) {
    for (const key of ["platform", "accountId", "startDate", "endDate"] as const) {
      const value = review[key];
      if (value) query.set(key, value);
    }
  } else if (works) {
    query.set("view", "works");
  }
  const suffix = (review ? "/review" : "") + (query.size ? "?" + query : "");
  return (
    <main className="flex flex-col gap-card-gap">
      <h1 className="text-lg font-semibold">选择要打开的项目</h1>
      <p>这个旧链接对应多个项目，请确认要继续的项目。</p>
      <ul className="space-y-2">
        {error.choices.map(({ id, title, updatedAt, brief }, index) => (
          <li key={id}>
            <Link
              className="underline"
              prefetch={false}
              href={`/projects/${encodeURIComponent(id)}${suffix}`}
            >
              {index + 1}. {title}
              {updatedAt && Number.isFinite(Date.parse(updatedAt)) && (
                <time dateTime={updatedAt}> · {new Date(updatedAt).toLocaleString("zh-CN")}</time>
              )}
              <BriefPreview brief={brief} />
            </Link>
          </li>
        ))}
      </ul>
      <Link href="/projects">回项目列表</Link>
    </main>
  );
}
