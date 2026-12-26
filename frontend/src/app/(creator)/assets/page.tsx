/** 素材中心由当前会话读取。URL 决定视图、筛选、项目、定位和页码，旧客户仍使用全量兼容入口。 */
import { AssetsPage } from "@/features/assets/assets-page";
import type { AssetsDataClient } from "@/features/assets/assets-data";
import { readAssetsPageData } from "@/features/assets/assets-data";
import { resolveSession } from "@/lib/session.server";
import { createServerClient } from "@/lib/contract-client.server";
import { ZeroAccountGuidance } from "@/components/shell/zero-account-guidance";

interface AssetsRoutePageProps {
  readonly searchParams?: Promise<
    Record<string, string | string[] | undefined>
  >;
}

function firstParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AssetsRoutePage({
  searchParams,
}: AssetsRoutePageProps) {
  const params = (await searchParams) ?? {};
  const search = {
    view: firstParam(params.view),
    project: firstParam(params.project),
    item: firstParam(params.item),
    unfiled: firstParam(params.unfiled),
    returnPage: firstParam(params.returnPage),
    returnSize: firstParam(params.returnSize),
    returnItem: firstParam(params.returnItem),
    folderPage: firstParam(params.folderPage),
    folderSize: firstParam(params.folderSize),
    type: firstParam(params.type),
    q: firstParam(params.q),
    page: firstParam(params.page),
    pageSize: firstParam(params.pageSize),
  };

  const session = await resolveSession();
  if (!session) {
    // No session (the (creator) layout guard redirects on a real request). Keep
    // the fixture seam: the page builds via the singleton client for SSR/tests.
    return <AssetsPage {...search} />;
  }

  // [T-353] 未选号(含 0 号)= 引导态(T-332 §4.2):本页 per-account 读会撞 S2 strict 门
  // (AccountRequiredError → 整页错误边界)。layout 的零账号守卫只在首次渲染判定(App Router
  // 客户端导航不重渲 layout),故页面自兜:ctx 无选中号 → 渲绑定引导,不发注定失败的读。
  if (!session.ctx.groupId && !session.ctx.accountId) {
    return <ZeroAccountGuidance />;
  }

  const client = createServerClient(
    session.ctx,
  ) as unknown as AssetsDataClient;
  const real = await readAssetsPageData(client,search);
  return (
    <AssetsPage
      {...search}
      viewModel={real.viewModel}
      key={JSON.stringify([session.ctx.userId,session.ctx.groupId,session.ctx.accountId])}
      pageInfo={real.pageInfo}
      projects={real.projects}
      state={real.state}
      error={real.error}
    />
  );
}
