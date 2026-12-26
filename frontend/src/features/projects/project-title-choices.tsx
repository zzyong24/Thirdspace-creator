import Link from "next/link";
import type { AmbiguousProjectTitle } from "./project-route-data";

export function ProjectTitleChoices({
  error,
  review,
}: {
  error: AmbiguousProjectTitle;
  review?: boolean;
}) {
  return (
    <main className="flex flex-col gap-card-gap">
      <h1 className="text-lg font-semibold">选择要打开的项目</h1>
      <p>这个旧链接对应多个项目，请根据标题和更新时间选择。</p>
      <ul className="space-y-2">
        {error.choices.map(({ id, title, updatedAt }) => (
          <li key={id}>
            <Link
              className="underline"
              href={`/projects/${encodeURIComponent(id)}${review ? "/review" : ""}`}
            >
              {title}
              {updatedAt && (
                <time dateTime={updatedAt}> · {new Date(updatedAt).toLocaleString("zh-CN")}</time>
              )}
            </Link>
          </li>
        ))}
      </ul>
      <Link href="/projects">回项目列表</Link>
    </main>
  );
}
