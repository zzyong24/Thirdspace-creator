import { formatLocalDay } from "@/lib/date-time";
/**
 * 稿面工作台(T-055a,SPEC §3)。
 *
 * 一个项目 = 一张不断成熟的稿子:
 *   顶条  = ←项目 / 标题 / 成熟度点×5 / 主行动;
 *   左稿面 = 选题卡(折叠/展开 BriefWorkbench)→ 口播脚本(TipTap 迁入)→
 *           发布包(锁定/解锁)→ 弹药抽屉,左缘成熟度轨;
 *   右栏  = 编导对话(T-055b 装入;本切片先渲染结构占位,不做假交互)。
 *
 * Server Component。数据装配见 draft-workbench-data.ts(零新实体,SPEC §4)。
 */

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Images } from "lucide-react";

import { CoverThumb } from "@/components/resources/cover-thumb";
import { ScriptRichEditor } from "@/features/script/script-rich-editor";
import { ScriptStructureToggle } from "@/features/script/script-structure-view";
import { ScriptVersionMenu } from "@/features/script/script-version-restore";
import { sectionsToHtml } from "@/features/script/script-editor-bridge";
import { ContentDirectionActions } from "./content-direction-actions";
import { TopicCard } from "./topic-card";
import { DraftChatRail } from "./draft-chat-rail";
import { DraftChatRequestProvider } from "./draft-chat-request";
import { ProjectPreparationProvider } from "./project-preparation-context";
import { DraftResizableLayout } from "./draft-resizable-layout";
import { DraftStudioCanvas } from "./draft-studio-canvas";
import { CreationFlowCtas, WorkCreationCta } from "./creation-flow-ctas";
import { ThesisSkeletonPanel } from "./thesis-skeleton-panel";
import { AmmoNoteForm } from "./ammo-note-form";
import { AmmoDumpZone } from "./ammo-dump-zone";
// [T-146] 弹药卡列表 + 双击预览抽为 client 组件(Modal 交互)。
import { AmmoCardList } from "./ammo-card-list";
import { DraftPrimaryAction } from "./draft-primary-action";
// [T-374] 顶条「立即抓取逐字稿」:自己作品(有抖音锚)单条立抓,不等每日自动任务。
import { ProjectPipelinePanel } from "./project-pipeline-panel";
import { AutoFirstDraft } from "./auto-first-draft";
import { RegisterPublishedForm } from "./register-published-form";
import { BlindPredictRow } from "./blind-predict-row";
import { PublishPackageCta } from "./publish-package-cta";
import {
  ScriptReviewGate,
  ReviewSoftGateHint,
} from "./script-review-gate";
import type { DraftWorkbenchVm, DraftWorkbenchDeferred } from "./draft-workbench-data";
import { cn } from "@/lib/utils";
import {DeferredReadError} from './draft-workbench-deferred';

function currentScriptNumber(script: DraftWorkbenchVm["script"]) {
  return script.currentVersionNumber ?? script.versions?.find(row => row.id === script.currentVersionId)?.versionNumber
    ?? (script.versionCount === 1 ? 1 : 0);
}

export function DraftWorkbenchPage({ vm, deferred }: { vm: DraftWorkbenchVm; deferred?: DraftWorkbenchDeferred }) {
  const { project, script, scriptArtifactId, thesis, outputId, publishPack, projectCoverAssetId, publishUnlocked, blindPrediction, ammo, scriptReview } = vm;
  const isPublished = publishPack?.outputPublished ?? publishPack?.status === "published";
  // 顶栏状态徽标/发布后复盘入口：内嵌进白纸顶栏，不再单占一条全宽顶条。
  const hasTopbarContent = project.imported || isPublished;
  const initialHtml = script.editorHtml ?? (script.sections.length > 0 ? sectionsToHtml(script.sections) : "");
  const missingMaterials = collectMissingMaterials(script.sections);
  const briefSummary = [
    project.briefDetail?.targetAudience ? `给 ${project.briefDetail.targetAudience}` : null,
    project.briefDetail?.coreMessage ? project.briefDetail.coreMessage : null,
  ]
    .filter(Boolean)
    .join(" · ") || project.brief;
  const currentVersion = currentScriptNumber(script);

  const topbarActionSlot = deferred ? (
    <React.Suspense fallback={project.imported ? <DraftTopbar project={project} published={false} /> : null}>
      <DeferredTopbar project={project} publication={deferred.publication} />
    </React.Suspense>
  ) : hasTopbarContent ? (
    <DraftTopbar project={project} published={isPublished} />
  ) : null;

  const publishSummarySlot = deferred ? (
    <React.Suspense fallback={null}>
      <DeferredPublishSummary vm={vm} data={deferred.publication} />
    </React.Suspense>
  ) : publishPack ? (
    <PublishSummaryBar
      publishPack={publishPack}
      projectId={project.id}
      projectTitle={project.title}
      outputId={outputId}
    />
  ) : null;

  return (
    <main
      data-app="creatoros"
      data-page="draft-workbench"
      data-project-id={project.id}
      className="flex h-full min-h-0 flex-col"
    >
      {/* ── 主体:极简白纸主稿面 + 右侧常驻编导 ──
          [T-108] DraftChatRequestProvider 包住左稿面 + 右 rail:左稿面的 AI 按钮(盲预测/审核/快捷指令)
          通过 context 直接预填右栏常驻 rail(方案 A),不再走 `?copilot=open` 深链开全局弹层。 */}
      <ProjectPreparationProvider projectId={project.id} initialPreparation={vm.preparation} initialError={vm.preparationReadError}>
      <DraftChatRequestProvider>
      {/* [T-130] 可拖拽分栏:左稿面(flex-1)| 右编导栏(可拖拽调宽 + localStorage 持久)。 */}
      <DraftResizableLayout
        left={
          <DraftStudioCanvas
            projectId={project.id}
            projectTitle={project.title}
            origin={project.source ?? "manual"}
            briefSummary={briefSummary}
            isPublished={isPublished}
            isEmptyScript={script.versionCount === 0 && !initialHtml.trim()}
            ammoCount={ammo.length}
            missingMaterialCount={missingMaterials.length}
            hasThesis={thesis?.scriptBasisStatus === "adopted"}
            scriptArtifactId={scriptArtifactId}
            currentVersion={currentVersion}
            initialReport={scriptReview}
            reviewRead={deferred?.review}
            materialCountRead={deferred?.materials.then(data => data.ammoReadError ? null : data.ammo.length)}
            publishedRead={deferred?.publication.then(data => data.publicationReadError ? null :
              (data.publishPack?.outputPublished ?? data.publishPack?.status === "published"))}
            topbarActionSlot={topbarActionSlot}
            publishSummarySlot={publishSummarySlot}
            topicSlot={
              <TopicCard
                projectId={project.id}
                title={project.title}
                brief={project.brief}
                briefDetail={project.briefDetail}
              />
            }
            materialsSlot={
              <React.Fragment key="materials">
                {/* [T-726] 写稿前的准备入口:上传素材 / 联网找资料 / 可选梳理观点。
                    [T-146] 传 projectId:「＋上传素材」把资料上传进「当前项目」弹药库。 */}
                <CreationFlowCtas projectId={project.id} />

                {/* [T-146/T-726] 创作素材与可选论点骨架（流式 Suspense 保持常驻挂载）。 */}
                {deferred ? (
                  <React.Suspense fallback={<DeferredSectionLoading label="创作素材与资料" />}>
                    <DeferredMaterials projectId={project.id} thesis={thesis} data={deferred.materials} />
                  </React.Suspense>
                ) : (
                  <>
                    <AmmoDrawer ammo={ammo} projectId={project.id} readError={vm.ammoReadError} />
                    <ThesisSkeletonPanel
                      thesis={thesis}
                      ammo={ammo.map((item) => ({ id: item.id, title: item.title, kind: item.kind }))}
                    />
                  </>
                )}

                {/* [T-387b] 缺素材清单:采纳整稿的「分镜凝固 pass」把各段 visual.missing 汇总到这。 */}
                <MissingMaterialsNote sections={script.sections} />
              </React.Fragment>
            }
            pipelineSlot={
              /* 项目准备详情:雷达/选题移交过来的转写、补全资料、初稿步骤（完整控制与状态仍保留在此面板中）。 */
              <ProjectPipelinePanel
                projectId={project.id}
                title={project.title}
                origin={project.source ?? "manual"}
              />
            }
            reviewToolsSlot={
              <React.Fragment key="review-tools">
                <ContentDirectionActions projectId={project.id} projectTitle={project.title} />
                {deferred ? (
                  <React.Suspense fallback={<DeferredSectionLoading label="脚本审阅" />}>
                    <DeferredReview vm={vm} report={deferred.review} />
                  </React.Suspense>
                ) : vm.scriptReviewReadError ? (
                  <DeferredReadError message={vm.scriptReviewReadError} label="脚本审阅" />
                ) : (
                  <ScriptReviewGate
                    projectId={project.id}
                    projectTitle={project.title}
                    outputId={outputId}
                    currentVersion={currentVersion}
                    scriptArtifactId={scriptArtifactId}
                    initialReport={scriptReview}
                  />
                )}
              </React.Fragment>
            }
            scriptSlot={
              /* ── 核心主脚本区(进门第一眼即达) ── */
              <section
                id="script"
                data-slot="draft-script-section"
                className="scroll-mt-20"
              >
                {/* [T-054 组B] 区头 = 编辑器唯一的用户视角标题;副行合并版本提示。 */}
                <div className="mb-2 flex flex-wrap items-center gap-2 px-0.5">
                  <h2 className="text-[13.5px] font-semibold text-foreground">口播脚本</h2>
                  <span className="text-xs text-text-subtle">
                    {/* [Bug-8 T-021] imported 项目没跑逐字稿 → 提示去跑(而非「直接开写」误导)。 */}
                    {script.versionCount > 0
                      ? `${currentVersion ? "v" + currentVersion + " · " : ""}写你的口播稿——保存即新版本,可回滚`
                      : project.imported
                        ? project.douyinExternalId
                          ? "系统可从抖音提取逐字稿，进度见项目准备。也可以让右侧编导先起草。"
                          : "这件导入作品暂无脚本。你可以粘贴原稿，或让右侧编导起草。"
                        : "写你的口播稿——直接开写,或在右侧让编导起草"}
                  </span>
                  {scriptArtifactId && (script.versions?.length ?? 0) > 0 ? (
                    <span className="ml-auto">
                      <ScriptVersionMenu
                        artifactId={scriptArtifactId}
                        currentVersionId={script.currentVersionId ?? null}
                        versions={script.versions ?? []}
                      />
                    </span>
                  ) : null}
                </div>
                {/* 批次2-3：空稿面（无版本、无正文、非导入、无项目准备流水线）进入即自动起草初稿。 */}
                {script.versionCount === 0 && !initialHtml.trim() && !project.imported && !vm.preparationReadError && vm.preparation?.registration === "not_registered" ? (
                  <AutoFirstDraft enabled projectId={project.id} projectTitle={project.title} outputId={outputId} />
                ) : null}
                {/* [T-070→T-072] 编辑|结构 双视图 */}
                <ScriptStructureToggle
                  sections={script.sections}
                  artifactId={scriptArtifactId}
                  projectId={project.id}
                  currentVersionId={script.currentVersionId ?? null}
                  assetLabelsRead={deferred?.materials.then((data) => ({
                    labels: Object.fromEntries(
                      data.ammo.filter((item) => item.kind === "asset").map((item) => [item.id, item.title]),
                    ),
                    error: data.ammoReadError,
                  }))}
                  assetLabels={Object.fromEntries(
                    ammo
                      .filter((item) => item.kind === "asset")
                      .map((item) => [item.id, item.title]),
                  )}
                >
                  {/* 编辑器自身处理版本回流；不可按版本数重挂而丢失在途编辑。 */}
                  <ScriptRichEditor
                    initialHtml={initialHtml}
                    artifactId={scriptArtifactId}
                    currentVersionId={script.currentVersionId ?? null}
                    projectId={project.id}
                  />
                </ScriptStructureToggle>
              </section>
            }
            workCreationSlot={
              /* [T-1070] 脚本保存确认之后由脚本一键生成文章和图文，再进入发布。 */
              <WorkCreationCta projectId={project.id} primary={!isPublished} />
            }
            publishSlot={
              /* ── 发布包区 ── */
              deferred ? (
                <React.Suspense key="publication" fallback={<DeferredSectionLoading label="发布信息" />}>
                  <DeferredPublication vm={vm} data={deferred.publication} report={deferred.review} />
                </React.Suspense>
              ) : (
                <PublishPackSection
                  publishPack={publishPack}
                  projectCoverAssetId={projectCoverAssetId}
                  unlocked={publishUnlocked}
                  projectId={project.id}
                  projectTitle={project.title}
                  outputId={outputId}
                  blindPrediction={blindPrediction}
                  scriptReview={scriptReview}
                  scriptVersion={currentVersion}
                  scriptArtifactId={scriptArtifactId}
                  publicationReadError={vm.publicationReadError}
                  predictionReadError={vm.predictionReadError}
                  scriptReviewReadError={vm.scriptReviewReadError}
                  hideSummaryControls={Boolean(publishPack)}
                />
              )
            }
          />
        }
        right={
          /* 右栏:编导对话(T-055b)—— 全局 ChatBox 内嵌常驻,上下文 chip = 当前项目。 */
          <DraftChatRail
            currentBrief={project.briefDetail ? { ...project.briefDetail } : null}
            projectId={project.id}
            projectTitle={project.title}
            outputId={outputId}
          />
        }
      />
      </DraftChatRequestProvider>
      </ProjectPreparationProvider>
    </main>
  );
}

function DraftTopbar({ project, published }: { project: DraftWorkbenchVm["project"]; published: boolean }) {
  return (
    <div
      data-slot="draft-topbar"
      className="inline-flex flex-wrap items-center gap-2"
    >
      {project.imported ? (
        <span
          data-slot="draft-imported-badge"
          className="rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-[11px] text-muted-foreground"
        >
          真实导入作品
        </span>
      ) : null}
      {/* [T-076 gate-F1] 未发布 → null;已发布 → 「看复盘 →」。 */}
      <DraftPrimaryAction
        projectId={project.id}
        published={published}
      />
    </div>
  );
}

function PublishSummaryBar({
  publishPack,
  projectId,
  projectTitle,
  outputId,
}: {
  publishPack: NonNullable<DraftWorkbenchVm["publishPack"]>;
  projectId: string;
  projectTitle: string;
  outputId: string | null;
}) {
  const outputPublished =
    publishPack.outputPublished ?? publishPack.status === "published";
  const publishedAt =
    publishPack.latestPublishedAt ?? publishPack.publishedAt ?? null;
  return (
    <div
      data-slot="studio-publish-summary"
      className="flex flex-wrap items-center gap-2"
    >
      <span
        data-slot="publish-pack-status"
        className={cn(
          "rounded-full px-2.5 py-1 text-[11px] font-medium",
          outputPublished
            ? "bg-success-soft text-success"
            : "bg-surface-subtle text-muted-foreground",
        )}
      >
        {outputPublished
          ? `已发布${publishedAt ? ` · ${formatLocalDay(publishedAt)}` : ""}`
          : publishPack.status}
      </span>
      <PublishPackageCta
        projectId={projectId}
        projectTitle={projectTitle}
        outputId={outputId}
        publishPack={publishPack}
      />
    </div>
  );
}

function DeferredSectionLoading({ label }: { label: string }) {
  return <section role="status" aria-label={`正在读取${label}`} className="rounded-xl border border-border/70 bg-surface p-3 text-sm text-muted-foreground">正在读取{label}…</section>;
}
async function DeferredTopbar({ project, publication }: { project: DraftWorkbenchVm["project"]; publication: DraftWorkbenchDeferred["publication"] }) {
  const { publishPack } = await publication;
  const published = publishPack?.outputPublished ?? publishPack?.status === "published";
  return project.imported || published ? <DraftTopbar project={project} published={published} /> : null;
}
async function DeferredPublishSummary({ vm, data }: { vm: DraftWorkbenchVm; data: DraftWorkbenchDeferred["publication"] }) {
  const { publishPack } = await data;
  return publishPack ? (
    <PublishSummaryBar
      publishPack={publishPack}
      projectId={vm.project.id}
      projectTitle={vm.project.title}
      outputId={vm.outputId}
    />
  ) : null;
}
async function DeferredMaterials({ projectId, thesis, data }: { projectId: string; thesis: DraftWorkbenchVm["thesis"]; data: DraftWorkbenchDeferred["materials"] }) {
  const { ammo, ammoReadError } = await data;
  return <><AmmoDrawer projectId={projectId} ammo={ammo} readError={ammoReadError} /><ThesisSkeletonPanel thesis={thesis} ammo={ammo.map((item) => ({ id: item.id, title: item.title, kind: item.kind }))} /></>;
}
async function DeferredReview({ vm, report }: { vm: DraftWorkbenchVm; report: DraftWorkbenchDeferred["review"] }) {
  const { scriptReview, scriptReviewReadError } = await report;
  return scriptReviewReadError ? <DeferredReadError message={scriptReviewReadError} label="脚本审阅" /> : <ScriptReviewGate projectId={vm.project.id} projectTitle={vm.project.title} outputId={vm.outputId} currentVersion={currentScriptNumber(vm.script)} scriptArtifactId={vm.scriptArtifactId} initialReport={scriptReview} />;
}
async function DeferredPublication({ vm, data, report }: { vm: DraftWorkbenchVm; data: DraftWorkbenchDeferred["publication"]; report: DraftWorkbenchDeferred["review"] }) {
  const [publication, review] = await Promise.all([data, report]);
  return (
    <PublishPackSection
      {...publication}
      {...review}
      unlocked={vm.publishUnlocked}
      projectId={vm.project.id}
      projectTitle={vm.project.title}
      outputId={vm.outputId}
      scriptVersion={currentScriptNumber(vm.script)}
      scriptArtifactId={vm.scriptArtifactId}
      hideSummaryControls={Boolean(publication.publishPack)}
    />
  );
}

// ---------------------------------------------------------------------------
// 发布包区(SPEC §4.3:脚本有版本即解锁;无发布行 = 引导文案)
// ---------------------------------------------------------------------------

function PublishPackSection({
  publishPack,
  projectCoverAssetId,
  unlocked,
  projectId,
  projectTitle,
  outputId,
  blindPrediction,
  scriptReview,
  scriptVersion,
  scriptArtifactId,
  publicationReadError,
  predictionReadError,
  scriptReviewReadError,
  hideSummaryControls = false,
}: {
  publishPack: DraftWorkbenchVm["publishPack"];
  projectCoverAssetId: string | null;
  unlocked: boolean;
  projectId: string;
  projectTitle: string;
  outputId: string | null;
  blindPrediction: DraftWorkbenchVm["blindPrediction"];
  scriptReview: DraftWorkbenchVm["scriptReview"];
  scriptVersion: number;
  scriptArtifactId: string | null;
  publicationReadError?: string | null;
  predictionReadError?: string | null;
  scriptReviewReadError?: string | null;
  hideSummaryControls?: boolean;
}) {
  if(publicationReadError)return <section id="publish" data-slot="draft-publish-pack" className="rounded-xl border border-border/70 bg-surface p-3"><h2 className="mb-2 font-semibold">发布信息</h2><DeferredReadError message={publicationReadError}/></section>;
  const outputPublished =
    publishPack?.outputPublished ?? publishPack?.status === "published";
  const publishedAt =
    publishPack?.latestPublishedAt ?? publishPack?.publishedAt ?? null;
  // [T-055h③] 登记入口:解锁后、还没有已发布行时展示(已发布的不重复登记 ——
  //   幂等虽兜底,但界面不做多余承诺)。
  const showRegister = unlocked && !outputPublished;
  return (
    <section
      id="publish"
      data-slot="draft-publish-pack"
      data-unlocked={unlocked}
      className={cn(
        "scroll-mt-20 rounded-card border bg-surface px-4 py-3",
        unlocked ? "border-border" : "border-dashed border-border opacity-70",
      )}
    >
      <div className="flex items-center gap-3">
        {/* [T-078] 有真封面(采集回填/手选)渲真图;无则保留「封面待生成」占位。 */}
        <CoverThumb
          assetId={projectCoverAssetId}
          alt={publishPack?.title || "作品封面"}
          className="h-10 w-16 shrink-0 rounded-md border border-border object-cover bg-surface-subtle"
          fallback={
            <div
              aria-hidden="true"
              className="flex h-10 w-16 shrink-0 items-center justify-center rounded-md border border-border bg-surface-subtle text-[10px] text-text-subtle"
            >
              {projectCoverAssetId ? "封面已选" : "封面待生成"}
            </div>
          }
        />
        <div className="min-w-0 flex-1">
          {/* [T-054 组B] 规范 §2:无发布行时不再摆「标题草稿:定稿后从脚本 HOOK 生成 /
              标签、平台在发布时选」这类机制注记,收敛为用户视角一句话。 */}
          <p className="truncate text-[13px] font-semibold text-foreground">
            {publishPack?.title || "发布时会从脚本钩子生成标题草稿、选封面与标签"}
          </p>
          {publishPack ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {publishPack.tags.length > 0 ? (
                publishPack.tags.slice(0, 5).map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-surface-subtle px-2 py-0.5 text-[11px] text-text-subtle"
                  >
                    # {tag}
                  </span>
                ))
              ) : (
                <span className="text-[11px] text-text-subtle">暂无标签</span>
              )}
            </div>
          ) : null}
        </div>
        <div className="shrink-0 text-right">
          {publishPack ? (
            hideSummaryControls ? null : (
              <span
                data-slot="publish-pack-status"
                className={cn(
                  "rounded-full px-2.5 py-1 text-[11px] font-medium",
                  outputPublished
                    ? "bg-success-soft text-success"
                    : "bg-surface-subtle text-muted-foreground",
                )}
              >
                {outputPublished
                  ? `已发布${publishedAt ? ` · ${formatLocalDay(publishedAt)}` : ""}`
                  : publishPack.status}
              </span>
            )
          ) : unlocked ? (
            <span className="text-xs text-text-subtle">发布时创建发布行</span>
          ) : (
            <span className="text-xs text-text-subtle">🔒 脚本保存一版后解锁</span>
          )}
        </div>
      </div>
      {/* [T-350b/T-738] 无发布物料时生成；已有持久化物料时在顶栏原位外露查看入口，避免面板内重复渲染。 */}
      {(unlocked || publishPack) && !hideSummaryControls ? (
        <PublishPackageCta
          projectId={projectId}
          projectTitle={projectTitle}
          outputId={outputId}
          publishPack={publishPack}
        />
      ) : null}
      {/* [T-086 软门] 发布前动作旁的合规软门提示(不阻断,一键跳审核门)。 */}
      {scriptReviewReadError ? <DeferredReadError message={scriptReviewReadError} label="脚本审阅"/> : unlocked ? (
        <ReviewSoftGateHint
          report={scriptReview}
          currentVersion={scriptVersion}
          scriptArtifactId={scriptArtifactId}
          projectId={projectId}
        />
      ) : null}
      {/* [T-063e] 飞轮第一步:发布前先盲预测(解锁后常驻;已预测显预测分/锁定态)。 */}
      {predictionReadError ? <DeferredReadError message={predictionReadError} label="盲预测"/> : unlocked ? (
        <BlindPredictRow
          projectId={projectId}
          projectTitle={projectTitle}
          outputId={outputId}
          prediction={blindPrediction}
        />
      ) : null}
      {/* [T-055h③] 站外发完 → 粘链接登记为已发布(落 publication + 触发采集)。 */}
      {showRegister ? (
        <RegisterPublishedForm
          projectId={projectId}
          projectTitle={projectTitle}
          outputId={outputId}
          scriptReview={scriptReview}
          scriptVersion={scriptVersion}
          scriptArtifactId={scriptArtifactId}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// [T-387b] 缺素材清单(凝固分镜的 missing 汇总;Server Component 纯读)
// ---------------------------------------------------------------------------

// 从当前脚本各段凝固 visual 汇总缺素材(去重)。导出供单测。
export function collectMissingMaterials(
  sections: ReadonlyArray<{
    readonly visual?: { readonly missing: ReadonlyArray<string> } | null;
  }>,
): string[] {
  const out: string[] = [];
  for (const s of sections) {
    for (const m of s.visual?.missing ?? []) {
      const t = m.trim();
      if (t) out.push(t);
    }
  }
  return Array.from(new Set(out));
}

function MissingMaterialsNote({
  sections,
}: {
  sections: ReadonlyArray<{
    readonly visual?: { readonly missing: ReadonlyArray<string> } | null;
  }>;
}) {
  const missing = collectMissingMaterials(sections);
  if (missing.length === 0) return null;
  return (
    <section
      data-slot="draft-missing-materials"
      aria-label="缺素材清单"
      className="rounded-card border border-amber-300/60 bg-amber-50/60 px-4 py-3 dark:border-amber-400/30 dark:bg-amber-400/10"
    >
      <p className="text-[13px] font-semibold text-amber-800 dark:text-amber-300">
        缺素材清单({missing.length} 项)
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {missing.map((m) => (
          <li key={m} className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
            · {m}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[11px] text-amber-700/80 dark:text-amber-400/80">
        这些是脚本画面已经点名、但项目里还没有的素材。可以用上方「联网找资料」或「上传 / 管理素材」补齐。
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 创作素材(读侧;底层仍复用既有 material_links 单一数据源)
// ---------------------------------------------------------------------------

function AmmoDrawer({
  ammo,
  projectId,
  readError,
}: {
  ammo: DraftWorkbenchVm["ammo"];
  projectId: string;
  readError?:string|null;
}) {
  return (
    <section
      id="materials"
      data-slot="draft-ammo-drawer"
      aria-label="创作素材"
      className="rounded-xl border border-border/70 bg-surface p-3"
    >
      <div className="mb-3 flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13.5px] font-semibold text-foreground">创作素材</h2>
          <p className="mt-0.5 text-xs leading-5 text-text-subtle">
            收集资料、上传文件，也可以用画布制作封面和配图。选中的结果会出现在这件作品里。
          </p>
        </div>
        <Link
          href={`/canvases?projectId=${encodeURIComponent(projectId)}`}
          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-foreground transition hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <Images className="size-4" aria-hidden="true" />
          打开创作画布
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
        {/* [T-055g SPEC §8.1] 知识库可写:稿面就地记一条,存入即挂本项目。 */}
        <AmmoNoteForm projectId={projectId} />
        {ammo.length > 0 ? (
          <span className="rounded-full bg-muted px-2 py-1 text-[11px] text-muted-foreground">
            已保存 {ammo.length} 件
          </span>
        ) : null}
      </div>
      {/* [T-057②] 弹药区主交互 = 拖放倾倒场:截图/录屏丢进来 → 原名落盘项目文件夹 +
          自动归类 + 挂本项目;「记一条」降级为头部次入口。 */}
      <div className="mb-2">
        <AmmoDumpZone projectId={projectId} />
      </div>
      {/* [T-146] 已上传素材/知识列表 + 双击预览(client 组件);空态时不渲染。 */}
      {ammo.length > 0 || readError ? <AmmoCardList ammo={ammo} readError={readError}/> : null}
    </section>
  );
}
