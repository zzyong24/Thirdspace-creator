/**
 * 项目嵌套 layout 按真实 ID 读取项目及作品列表，将最小导航切片发布给外层 shell。
 * 旧标题 slug 使用分页兼容；任何读失败仅降级导航，页面仍负责内容与归属错误。
 */

import * as React from "react";
import {resolveProjectRoute} from "@/features/projects/project-route-data";

import { CurrentProjectProvider } from "../../current-project-context";
import { StageChatWrapper } from "./stage-chat-wrapper";
import { DraftChatRequestProvider } from "@/features/draft-workbench/draft-chat-request";
import { resolveSession } from "@/lib/session.server";
import { createServerClient } from "@/lib/contract-client.server";

interface ProjectIdLayoutProps {
  readonly children: React.ReactNode;
  readonly params: Promise<{ readonly projectId: string }>;
}

async function resolveRealProject(
  projectId: string,
): Promise<{ id: string; title: string; stage: string; progressPct: number; workOutputs: readonly import("@/features/projects/project-workspaces").WorkspaceOutput[] | null } | null> {
  if (!projectId) return null;
  const session = await resolveSession();
  if (!session) return null;
  try {
    const scoped = createServerClient(session.ctx);
    const project = await resolveProjectRoute(projectId,scoped);
    let workOutputs: readonly import("@/features/projects/project-workspaces").WorkspaceOutput[] | null = null;
    try {
      workOutputs = await scoped.listOutputs({params: {projectId: project.id}, query: undefined, body: undefined}) as unknown as readonly import("@/features/projects/project-workspaces").WorkspaceOutput[];
    } catch { /* 只降级导航，不冒充已有作品，也不阻断当前页面。 */ }
    return {id: project.id, title: project.title, stage: project.currentStage, progressPct: project.progressPct, workOutputs};
  } catch {
    return null;
  }
}

export default async function ProjectIdLayout({
  children,
  params,
}: ProjectIdLayoutProps) {
  const { projectId } = await params;
  const real = await resolveRealProject(projectId);

  return (
    <CurrentProjectProvider
      value={
        real
          ? {
              routeParam: projectId,
              projectId: real.id,
              title: real.title,
              // [FE-M07] 灌真实阶段/进度,shell header 的阶段条与进度不再恒退回 research/0%。
              stage: real.stage,
              progressPct: real.progressPct,
              workOutputs: real.workOutputs,
            }
          : null
      }
    >
      {/* [T-068] 阶段子页常驻编导对话右栏(稿面自带,wrapper 按路径跳过)。 */}
      <DraftChatRequestProvider>
        <StageChatWrapper
          projectId={real?.id ?? null}
          projectTitle={real?.title ?? null}
        >
          {children}
        </StageChatWrapper>
      </DraftChatRequestProvider>
    </CurrentProjectProvider>
  );
}
