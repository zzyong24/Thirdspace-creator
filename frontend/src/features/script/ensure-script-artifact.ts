import { client } from "@/lib/contract-client";
import { creationScopeKey, readCreationScope } from "@/lib/creation-workspace-scope";

// 脚本工作台只在用户起草或保存时创建目标，页面 SSR 保持纯读。
// 首次编辑附带初始版本保护，旧的钩子写入流程沿用原选择规则。
// 真项目此前没有脚本 artifact 时 AI 岛整个不渲染(T-050 收掉 fixture 查表后暴露的
// 断点):现在无 artifact 也能起草,点开始才建。语义与读侧 resolveScriptArtifactIdFromDb
// 对齐:优先复用已有 分镜脚本(output_script),其次 主脚本(master_script),都没有才
// 创建 output_script(读写同一目标,起草完刷新即读回)。
export async function ensureScriptArtifact(
  projectId: string,
  knownId: string | null,
  mode: "reuse" | "first-save" = "reuse",
): Promise<{ artifactId: string; initialVersionId?: string }> {
  if (knownId) return { artifactId: knownId };
  const scope = creationScopeKey(readCreationScope());
  const check = () => {
    if (scope !== creationScopeKey(readCreationScope())) throw Error("工作区已切换，未继续创建稿件。");
  };
  const listed = await client.listArtifacts({
    params: { projectId },
    query: { page: 1, pageSize: 200 },
    body: undefined,
  });
  check();
  if (!Array.isArray(listed)) throw Error("稿件列表尚未读回。");
  const rows = listed as Array<{
    id: string;
    artifactType: string;
    stage: string;
    contentOutputId?: string | null;
    currentVersionId?: string;
    currentVersionIsReserved?: boolean;
  }>;
  const scriptArtifacts = rows.filter((a) => a.stage === "script");
  const candidates = [
    ...scriptArtifacts.filter(a => a.artifactType === "output_script"),
    ...scriptArtifacts.filter(a => a.artifactType === "master_script"),
  ];
  if (mode === "first-save") {
    // 空白页只拥有「没有正式稿」这个事实，不能把其他窗口新建的版本用作编辑基点。
    if (candidates.some(row => row.currentVersionIsReserved !== true))
      throw Error("项目已有新稿，请保留输入并核对。");
    const reserved = candidates.find(row => row.artifactType === "output_script" && !row.contentOutputId);
    if (reserved) {
      if (!reserved.currentVersionId) throw Error("预留稿件的初始版本无法确认。");
      return { artifactId: reserved.id, initialVersionId: reserved.currentVersionId };
    }
  } else if (candidates[0]) {
    return { artifactId: candidates[0].id };
  }
  const created = (await client.createArtifact({
    params: { projectId },
    query: undefined,
    body: {
      title: "分镜脚本", artifactType: "output_script", stage: "script",
      ...(mode === "first-save" ? { requireNoScript: true } : {}),
    },
  }));
  check();
  if (mode === "first-save") {
    if (!created.currentVersionId) throw Error("空稿的初始版本无法确认。");
    return { artifactId: created.id, initialVersionId: created.currentVersionId };
  }
  return { artifactId: created.id };
}
