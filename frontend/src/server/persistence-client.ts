import {createAccountBindingStatusService} from "@creatoros/backend/modules/platform-account";
import {modelTestRoute,ModelProbeNotApplicable} from './settings-model-routing';
import {createProjectPreparationApplication} from "@creatoros/backend/application/projects/project-preparation";
import {createProjectPreparationChat} from "@creatoros/backend/application/projects/project-preparation-chat";
import {submitProjectPreparationTranscription} from "@creatoros/backend/modules/ai";
import {createProjectIntakeApplication} from "@creatoros/backend/application/projects/project-intake";
import {createWechatNavigationDiagnosis} from '@creatoros/backend/application/collection/wechat-navigation-diagnosis';
import {createSelectedModelSnapshotReader,freezeSelectedModelRoutes,type SelectedModelSnapshot,resolveFrozenModelCredential,type FrozenModelCredential,frozenTranscribeLocalSpec,isFrozenAsrRoutingError,type TranscribeModelOwner,type MultimodalSpec,CapabilityModelRoutingError} from '@creatoros/backend/modules/ai-runtime';
import {modelRouteCatalog,projectFrozenModelSettings,frozenExecutionRoute,readFrozenModelRoute,type ExecutionRoute,type FrozenModelRoute,type ModelRouteMode} from '@creatoros/contract/execution-worker';
import {activeEncryptedLogSession} from "./feedback/encrypted-log-upload.server";
import {createObservabilityCollector,createObservabilityTaskLedger} from "@creatoros/backend/modules/observability";
import {createObservabilityHost,resolveObservabilityAppVersion} from "./observability-host.server";
import {createWorkCandidateAdoption,createWorkCandidateSourceService} from '@creatoros/backend/application/generation/work-candidate-adoption';
import {createWorkWritingContext} from '@creatoros/backend/application/generation/work-writing-context';
import {createKnowledgeGenerationService,createKnowledgeGenerationBusinessAdapters} from '@creatoros/backend/modules/ai-runtime';
import {codexCapabilityReasonSchema,createExecutionRoute,codexExecutionSpec,frozenExecutionEngine,type CodexModelSpec,type executionModelSpecSchema} from '@creatoros/contract/execution-worker';
import {readFrozenChatExecutionRuntime} from '@creatoros/backend/modules/execution';
import {createExecutionVideoVisualReviewService} from '@creatoros/backend/modules/execution';
import {resolveVideoVisualReviewWorkerPath} from './execution-worker-path';
import {createAccountCollectionQueue} from '@creatoros/backend/application/scheduling/account-collection-queue';
import {createPlatformMetricsCollector,PlatformCollectionNeedsAuthError} from '@creatoros/backend/application/scheduling/platform-collector';
import { remainingDeadlineMs,executionTimeoutMs } from "@creatoros/contract/timeout-policy";
import {runAccountGroupStartup} from '@creatoros/backend/application/workspace/startup';
import {hasLegacyDouyinCredentialEvidence} from '@creatoros/backend/application/workspace/credential-evidence';
import {createTaxonomyEntityAccess} from "@creatoros/backend/application/taxonomy-entity-access";
import {workspaceKey} from "@creatoros/backend";
import {createDouyinAccountBindingStage,createLocalPlatformAccountBindingStage} from "@/server/ingestion/account-binding-stage";
import {createAccountBindingService,createAccountBindingTransport} from "@creatoros/backend/modules/platform-account";
import {createUnassignedDraftRetainer} from "@creatoros/backend/application/publishing-retain-unassigned";
import {createMembershipLockService} from "@creatoros/backend/modules/platform-account";
import {createWechatNativeCollector} from "@creatoros/backend/application/collection/wechat-native-collector";
import {createGroupWorkspaceApplication} from "@creatoros/backend/application/queries/group-workspace";
import {createWorkspaceBlobService} from "@creatoros/backend/modules/assets";
import { createProjectScriptSource } from "@creatoros/backend/application/project-script-source";
import {createWorkCreationRoot} from "@creatoros/backend/application/generation/work-creation-root";
import {createWorkEditorCandidateService,type WorkEditorPorts} from "@creatoros/backend/modules/ai-runtime";
import type {WorkCreationTarget,WorkEditorTarget} from "@creatoros/contract";
import {createCreativeCanvasRoot} from "@creatoros/backend/application/generation/creative-canvas-root";
import {createMomentsModelRoot,createPublicMomentsAiAdapter} from "@creatoros/backend/application/generation/moments-model-root";
import {createMomentsModelService,type MomentsModelPorts} from "@creatoros/backend/modules/moments";
import {createWorkMomentsLineageService} from "@creatoros/backend/modules/work-compositions";
import {createAssetAsrOwner} from '@creatoros/backend/modules/execution';
import {createProductionRoughCutReservations,createProductionRoughCutBusinessAdapter,createProductionTranscripts,createProductionAsrExactReader,extractProductionAsrAudio} from '@creatoros/backend/modules/production';
import {transcribeConfiguration} from '@creatoros/backend/modules/ai-runtime';
import {createExecutionLeaseService,createExecutionAuthorityService} from '@creatoros/backend/modules/execution';
import {canonical,hash} from '@creatoros/backend/modules/production';
import {createWorkbenchPublicService,createWorkbenchPublicTransport,createWorkbenchPublicStreamService,WORKBENCH_OP_IDS} from "@creatoros/backend/modules/execution";
import {selectBuiltinWorkbenchCapabilities,workbenchBuiltins,workbenchDependencyLock} from "./workbench-builtin-manifest";
import {createWorkbenchArtifactRepresentation} from "./workbench-artifact-representation";
import {createOperationsSyncCollector} from '@creatoros/backend/application/collection/operations-sync';
import {hostBrowserShutdownScope} from '@creatoros/ai-worker/browser/browser-shutdown-scope';
import {createBrowserHostDisposer} from './browser-host-dispose';
import {shouldEnsureDouyinCollectionJobs} from './douyin-collection-job-eligibility';
import {createPeriodicPlatformCollection} from '@creatoros/backend/application/platform-collection/periodic';
import {startTrafficCollection} from "@creatoros/backend/application/scheduling/traffic-start";
import { recoverTrafficQueues } from "@creatoros/backend/application/scheduling/traffic-wake";
import {triggerScheduledJob} from '@creatoros/backend/modules/ai-runtime';
import {createTrafficCollector} from '@creatoros/backend/application/collection/traffic';
import {readProjectListMetricFacts} from "@creatoros/backend/application/queries/project-list";
import { readProjectListCoverIds } from "@creatoros/backend/application/queries/project-list-covers";
import { resolveImportedPublicationIdsInBatch } from "@creatoros/backend/application/queries/imported-publication-ids";
import {resolveSubmittedChatToolParameters} from "@creatoros/backend/modules/ai-runtime";
import {prepareChatReply} from "./prepare-chat-reply";
import {createSchedulingAutomation} from "@creatoros/backend/application/scheduling/automation";
import {createSchedulingControls} from "@creatoros/backend/application/scheduling/controls";
import {createCollectionExecution} from "@creatoros/backend/application/scheduling/collection-execution";
import {createIntelligenceApplicationTransport} from "@creatoros/backend/application/intelligence/transport";
import {createDiscoveryBusinessAdapters} from "@creatoros/backend/application/generation/discovery";
import {createWritingBusinessAdapters} from "@creatoros/backend/application/generation/writing";
import {createGenerationTaskWake} from "@creatoros/backend/application/generation/task-wake";
import {createGraphicPostBusinessAdapters, createGraphicCardBusinessAdapters, createGraphicCoverContextSnapshotter, createWechatArticleTextBusinessAdapters, createPublicationTextBusinessAdapters} from "@creatoros/backend/application/generation/creative-post";
import {createOutputScriptsService, createOutputScriptCreativeResultAdapter} from "@creatoros/backend/modules/output-scripts";
import {resolveContextDeps} from "@creatoros/backend/application/context/registry";
import {extractAudioFromVideoBytes,getTemplate} from "@creatoros/ai-worker";
import {createMediaBusinessAdapters} from "@creatoros/backend/application/generation/media";

import {createCalibrationScoreReaders} from "@creatoros/backend/application/context/calibration-score";
import {createCalibrationDiagnoseReaders} from "@creatoros/backend/application/context/calibration-diagnose";
import {createChatIngestionTasks} from "@creatoros/backend/application/chat/ingestion-tasks";
import {createChatGenerationTasks} from "@creatoros/backend/application/chat/generation-tasks";
import {createChatPreparationTasks} from "@creatoros/backend/application/chat/preparation-tasks";
import {createConfirmedProjectScriptReader,createConfirmedProjectReviewScriptReader} from "@creatoros/backend/application/context/confirmed-project-script";
import {createCurrentArtifactReader,extractArtifactText} from "@creatoros/backend/application/context/current-artifact";
import {createCurrentScriptSelectionReader} from "@creatoros/backend/application/context/current-script-selection";
import {downloadDouyinImage} from "./ingestion/douyin-cover-backfill";
import {parseDouyinWorkListXlsx} from "./ingestion/douyin-work-detail";
import {isLegacyIncompleteReview} from "@/lib/script-review-status";
import { createSelfCollector } from "@creatoros/backend/application/collection/self";
import { createCommentsCollector } from "@creatoros/backend/application/collection/comments";
import { createFavoritesCollector } from "@creatoros/backend/application/collection/favorites";
import { createBenchmarkCollector } from "@creatoros/backend/application/collection/benchmark";
import { createGenerationContextReaders } from "@creatoros/backend/application/context/generation";
import { createProjectMaterialsContext } from "@creatoros/backend/application/context/project-materials";
import { createBriefContext } from "@creatoros/backend/application/context/brief";
import { createReviewSubjectContext } from "@creatoros/backend/application/context/review-subject";
import { createChatPerformanceReaders } from "@creatoros/backend/application/chat/performance-readers";
import { scopeAccountListToGroup } from "@creatoros/backend/application/chat/group-scoped-accounts";
import { createChatEvidenceReaders } from "@creatoros/backend/application/chat/evidence-readers";
import { createChatLifecycleReaders } from "@creatoros/backend/application/chat/lifecycle-readers";
import { createChatProjectsReaders } from "@creatoros/backend/application/chat/projects-readers";
import { createProjectOverviewApplication } from "@creatoros/backend/application/queries/project-overview";
import { createDailyReportApplication } from "@creatoros/backend/application/queries/daily-report";
import { withDashboardAnalyticsCache } from "./dashboard-query-projection";
import { createDashboardApplication } from "@creatoros/backend/application/queries/dashboard";
import { createPageReadRevisionReader } from "@creatoros/backend/application/page-read-revision";
import { createRecoveryWakeCoordinator } from "@creatoros/backend/application/recovery-wake";
import { rebuildOwnedSearchIndex } from "@creatoros/backend/application/search-bootstrap";
import { createEntitySearchProjection } from "@creatoros/backend/application/entity-search-projection";
import { createThesisAdoption } from "@creatoros/backend/application/thesis-adoption";
import { withPageReadInvalidation } from "@/lib/page-read-cache.server";
import { createApplicationTransport } from "@creatoros/backend/application/transport";
import { AsyncLocalStorage } from "node:async_hooks";
import { createScheduledFavoritesAsrService } from "@creatoros/backend/modules/favorites";
import { createKnowledgeApplication } from "@creatoros/backend/application/knowledge";
import {createKnowledgeDistillSourceService} from '@creatoros/backend/modules/ai';
import { configureHostBrowserProfileLifecycle } from "./ingestion/host-browser-profile-lifecycle";
import { createHostBrowserProfileLifecycle, createDesktopHostProcessRecovery } from "@creatoros/backend/modules/execution";
import { createAgenticCollectionTools } from "@creatoros/backend/modules/ai-runtime";
import { composeChatProduction, createChatProductionRuntime, createLocalCodexStatusService, type ChatProductionCompositionDeps } from "@creatoros/backend/modules/ai-runtime";
import { resolveDouyinProfileIdentity } from "@creatoros/ai-worker/browser/profile-directory";

import { createScriptDraftTargetService } from "@creatoros/backend/modules/artifacts";
import { createVideoEditCandidatePreparer } from "@creatoros/backend/modules/ai-runtime";
import { createSubmittedTaskPreparationService } from "@creatoros/backend/modules/execution";
import { createAiTaskSubmissionService } from "@creatoros/backend/modules/ai";
import { createDailyTopicRunService, createCollectionRunStateService, createDailyTopicRunIntentService } from "@creatoros/backend/modules/scheduling";
import { countCandidatesForDay, lockCandidateSupply } from "@creatoros/backend/modules/candidate";
import { createBrowserProfileAuthority, lockAccountForSupply } from "@creatoros/backend/modules/platform-account";

import { createTopicCandidateAdoptionService } from "@creatoros/backend/modules/ai";
import { createDailyTopicBusinessAdapter } from "@creatoros/backend/modules/ai-runtime";
import {createPredictionLockService} from "@creatoros/backend/modules/ai";
import { createCalibrationPositioningAdoptionService } from "@creatoros/backend/modules/ai";
import { lockPositioningAdoptionAccount } from "@creatoros/backend/modules/positioning";

import { createBrowserTaskAuthorizationService, createAgenticBusinessExecutionService, createAgenticMaterialTools, createAgenticResearchTools } from "@creatoros/backend/modules/ai-runtime";
import { createKnowledgeProposalAdoptionService } from "@creatoros/backend/modules/knowledge";
import { createAssetTagProposalService } from "@creatoros/backend/modules/taxonomy";
import { createGeneratedAssetAdoptionService, createStructuredTargetAdoptionService, createAgenticProposalAdoptionService, createAgenticProposalStagingService } from "@creatoros/backend/modules/ai";
import { createCollectionToolPorts } from "@creatoros/backend/modules/intelligence";
import { resolveExecutionWorkerPath, resolveAgenticWorkerPath, resolveIntelligenceGenerationWorkerPath, resolveIntelligenceTranscriptWorkerPath, resolveFlywheelWorkerPath, resolveModelProbeWorkerPath, resolveCodexStatusWorkerPath } from "./execution-worker-path";
import { createExecutionScheduledChildService, createModelWorkerDispatcher, createAgenticWorkerDispatcher, DEFAULT_AGENTIC_SYSTEM_PROMPT } from "@creatoros/backend/modules/execution";
import { createNativeFilesWorkbenchHost } from "./workbench-native-host";
import { createNativeFileRecoveryService } from "./workbench-file-recovery";
import { createWorkbenchArtifactHost } from "./workbench-artifact-host";
import { createWorkbenchBrowserHost } from "./workbench-browser-host";
import { createScriptSimilarityEvaluator, createTopicPreferenceSubmission, createArtifactContextReaders, createStructuredBusinessExecutionService } from "@creatoros/backend/modules/ai-runtime";
import "server-only";

import { createConfiguredDb, createCliInvocationService, resolveMasterKey, sql,
// [T-332 S2] per-account 域 repo 工厂的统一断言:未选号 → AccountRequiredError(引导态)。
requireAccountId, type Db, type CliInvocationService,
// [T-363] 「重置工作区」归档后的首启:PRESERVE 表(模型配置/skill 定制/激活态…)从
// 归档库迁回新库(一次性、幂等、失败诚实不阻断启动)。
restorePreservedUserAssets } from "@creatoros/backend";
import { type Transport, type RequestContext, type CollectionPageCommit, type CollectionRunResource, type OutputConversionSourceAnchor } from "@creatoros/contract";
// [T-084c] ENDPOINTS 值导入 —— dispatchGenerateAsset 经 ai transport 起 asset.generate task
// 时用真 endpoint 对象(带 body zod 类型),避免裸 { id } 造成 body 类型收窄为 undefined。
// [T-084c] ENDPOINTS 值导入 —— dispatchGenerateAsset 经 ai transport 起 asset.generate task
// 时用真 endpoint 对象(带 body zod 类型),避免裸 { id } 造成 body 类型收窄为 undefined。
import { ENDPOINTS } from "@creatoros/contract";
import {createAssistantSystemRoot,createAssistantActionOwners} from "@creatoros/backend/application/chat/assistant-system-root";
import { createAiTaskAttemptId } from "@/lib/ai-task-attempt";

import {ensureModelBenefitAuthority} from "@/server/activation/model-benefit.server";
import { ClientConfigPullError,requestFreshClientConfigAccess,readChannelModelAuthority } from "@/server/activation/client-config.server";
import {requestManagedAsrLease} from "@/server/activation/managed-credential-lease.server";
import { prepareManagedTranscribeSpec } from "@/server/activation/managed-asr.server";
import { getScriptReviewBlockReason } from "@/server/script-review-readiness";
import { contentRadarDraftSeedOf, selectReadableProjectScriptArtifact } from "@/server/project-script-truth";
import { buildPublishingScheduleProjection, type PublishingScheduleProjection } from "./publishing-schedule-projection";
import { resolveCurrentScriptSelectionFromTruth } from "./current-script-selection";
// [T-374] projects.transcribe composition-only 拦截工厂(抽出为可单测模块)。
// [T-374] projects.transcribe composition-only 拦截工厂(抽出为可单测模块)。
import { createProjectsWithTranscribe } from "./projects-transcribe-wrap";
import { listPositioningWorksWithPublicationFacts, listRecentProjectsWithPublicationFacts, searchProjectsWithPublicationFacts } from "./recent-projects-context";

import { listAllProjectMaterialAssets } from "@/server/material-export-pagination";
// [T-050] 抖音真实数据里只保留金句知识库 seed(项目/发布/指标图谱旧种子已全删)。
// [T-135] DOUYIN_FAN_TOTAL 已随 canonical platform account seed(唯一使用点)退役移除。

import { createIdentityRepository, createIdentityService, OwnershipError, ensureLocalUser, type IdentityService } from "@creatoros/backend/modules/identity";
import { seedWinVideoTutor,
// [T-211] 存量去前缀 fixup 用的旧标题前缀常量。
WIN_VIDEO_TUTOR_LEGACY_TITLE_PREFIX,
// [T-218] 存量按 module 挂 tag 的回填(观点地图开箱即在)。
fixupWinVideoTutorModuleTags } from "@/server/seeds/win-video-tutor";
import { createTaxonomyRepository, createTaxonomyService, createTaxonomyTransport } from "@creatoros/backend/modules/taxonomy";
import { createNotificationRepository, createNotificationsService, createNotificationsTransport } from "@creatoros/backend/modules/notifications";
import {
// [T-093] hybrid 检索(exact 优先 + 语义余弦补位)。
type HybridSearchHit } from "@creatoros/backend/modules/search";

// [T-050 ⑦] 搜索索引真数据投影要直读六张表(根包导出,别名防与本文件局部变量撞名)。
// [T-050 ⑦] 搜索索引真数据投影要直读六张表(根包导出,别名防与本文件局部变量撞名)。
import { SECRET_DECRYPT_FAIL_SENTINEL, createOnboardingState, createIntegrationCredentials, createReportingLocal, createSettingsRepository, createSettingsService, effectiveModelRouting, createSettingsTransport, type SettingsService } from "@creatoros/backend/modules/settings";
// T-147 P5 桌面激活授权 —— 装配一机一码激活门(桌面拦/web 跳);门控/激活页经 bundle 取用。
// T-147 P5 桌面激活授权 —— 装配一机一码激活门(桌面拦/web 跳);门控/激活页经 bundle 取用。
import { assembleActivationService, type ActivationService } from "./activation";
import { createProjectRepository, createProjectsService, createProjectsTransport, createTranscriptArtifactService, createProjectTranscriptionTargetService, type StageGateReadersRef } from "@creatoros/backend/modules/projects";
import { createKnowledgeRepository, createKnowledgeService, createKnowledgeTransport } from "@creatoros/backend/modules/knowledge";
import { createAssetRepository, createAssetsService, createWebDocumentCacheService, createAssetsTransport, createVisualTemplateService, createVisualTemplateTransport, VISUAL_TEMPLATE_OP_IDS, ConflictError as AssetConflictError, createMockObjectStorage, createS3ObjectStorage, createLocalFsObjectStorage, createWorkbenchBlobService, ensureBucket, type ObjectStorageForCtx } from "@creatoros/backend/modules/assets";
import { createArtifactsService, createArtifactsTransport } from "@creatoros/backend/modules/artifacts";
import {createMomentsService,createMomentsTransport} from "@creatoros/backend/modules/moments";
import {createWorkReviewRoot} from "@creatoros/backend/application/generation/work-review-root";
import {createTransactionalTaskRuntimeResolver} from "@creatoros/backend/application/generation/transactional-task-runtime";
import {createWorkCompositionsService,createWorkCompositionsTransport,createWorkSourcesTransport,createWorkMemberPorts,createWorkSourceService,createWorkSourcePortsFactory,createWorkMaterialsService,createPublicationCoverMaterialPorts,createMomentsMaterialPorts,createArticleMaterialPorts,createGraphicMaterialPorts,createVideoMaterialPorts} from "@creatoros/backend/modules/work-compositions";
import {createIntelligenceSnapshotReader} from "@creatoros/backend/modules/intelligence";
import { createArticlesService, createArticlesTransport, createArticleTextResultsService, createArticleCreativeResultAdapter } from "@creatoros/backend/modules/articles";
import { createGraphicPostsService, createGraphicPostsTransport, createGraphicPostCreativeResultAdapter } from "@creatoros/backend/modules/graphic-posts";
import { createOutputConversionsService,createConversionSourceService, createCreativeResultsService, createCreativeResultsTransport, createGraphicPostMediaAdapter, combineGraphicPostResultAdapters, createArticleCoverMediaAdapter, combineArticleResultAdapters } from "@creatoros/backend/modules/creative-results";
import {createProductionWithNativeFileCapture} from "@creatoros/backend/application/generation/production-native-binding-coordinator";
import { createProductionOverlayCapture,createProductionVideoMaterials,createProductionFileBindingsService,createProductionService, createProductionTransport, ConflictError as ProductionConflictError } from "@creatoros/backend/modules/production";
import { createPublishingService, createPublicationCoverService, withPublicationManualRevisionLock, type PublicationCoverSavePorts, createPublishingTransport, createUnavailablePublisher, createVisualMaterialAdoptionService, createPublicationResultsService, createPublicationCreativeResultAdapter, createPublicationCoverCreativeResultAdapter, combinePublicationResultAdapters } from "@creatoros/backend/modules/publishing";
import { createCommentDiagnosisService, createPublicationSyncService, createTrafficService, createAnalyticsRepository, createAnalyticsService, createAnalyticsTransport } from "@creatoros/backend/modules/analytics";
import { createCommentDiagnosisHost } from "./ingestion/douyin-cdp-comment-diagnosis";
import { createIngestionService, createIngestionTransport } from "@creatoros/backend/modules/ingestion";
import { createReviewsService, createReviewsTransport } from "@creatoros/backend/modules/reviews";
// T-086 文案审核门(review_rules + script_review_reports)。
// T-086 文案审核门(review_rules + script_review_reports)。
import { createReviewGateService, createReviewGateTransport, buildReviewRuleSeedRows, createReviewGateRepository } from "@creatoros/backend/modules/review";
import { prepareScriptReviewContext } from "@creatoros/backend/modules/ai-runtime";

import { createModelProbeIoService } from "@creatoros/backend/modules/ai-runtime";
import { createLearningsService, createLearningsTransport } from "@creatoros/backend/modules/learnings";
import { createAiService, createAiTransport, createAiRepository, buildAiModelConfigs, buildAiAgentConfigs, type AiService } from "@creatoros/backend/modules/ai";
import {createCreativeCanvasService,createCreativeCanvasTransport} from "@creatoros/backend/modules/creative-canvas";
// [T-255a] 执行层(脑手分离):execution.tasks 5 op + 沙箱 + executor 注册表 + live
// dispatch 编排。存储复用 ai_tasks(taskType `exec.*`),模块本体零 db 依赖(端口注入)。
// [T-255a] 执行层(脑手分离):execution.tasks 5 op + 沙箱 + executor 注册表 + live
// dispatch 编排。存储复用 ai_tasks(taskType `exec.*`),模块本体零 db 依赖(端口注入)。
import { createWorkbenchArtifactService,createWorkbenchArtifactReadService,startWorkbenchArtifactReconciler,createWorkbenchScreenshotMediaService, createFrozenModelRetryPort, createExecutionService, createPersistentTaskService, retireLegacyRadarUpgrades, registerPersistentTaskObserver, createExecutionTransport, createExecutorRegistry, registerBuiltinExecutors, runExecutionTask, abortExecutionTask, resolveWorkspacesRoot, sweepInterruptedRenderFrames, sweepOrphanSandboxes } from "@creatoros/backend/modules/execution";
import { createTranscriptSourceRecoveryService, createIntelligenceService, createIntelligenceTransport, createProjectIntelligenceReferenceService, createIntelligenceTranscriptBridge, createIntelligenceGenerationBridge, createProjectScriptCandidateService, drainProjectScriptCandidateQueue, runIntelligenceSourceTask, drainIntelligenceSourceQueue, drainIntelligenceTranscriptQueue, type IntelligenceTranscriptRunnerDeps, drainIntelligenceTopicPreviewQueue } from "@creatoros/backend/modules/intelligence";
import { createIntelligenceSourceAdapter } from "@/server/intelligence/source-adapter";
import { createEveryInfraRadar, drainDouyinShareImportQueue, resolveEveryInfraMedia, NO_PLAYABLE_MEDIA } from "@creatoros/backend/modules/intelligence";
import { EveryInfraClient, EveryInfraError } from "@creatoros/ai-worker/everyinfra-client";
import type { ContextDeps as ChatContextDeps } from "@creatoros/backend/modules/ai-runtime";
// [T-184] 声明式 context 注入:CreativeContextDeps = creative-context 的 ContextDeps(facet reader
// 集合的类型),供中央 reader registry + resolveContextDeps 定型;ProjectBriefReader 供命名 briefReader。
// [T-184] 声明式 context 注入:CreativeContextDeps = creative-context 的 ContextDeps(facet reader
// 集合的类型),供中央 reader registry + resolveContextDeps 定型;ProjectBriefReader 供命名 briefReader。

import type { ContextReaders as ChatContextReaders } from "@creatoros/backend/modules/ai-runtime";

import { createResearchMaterialAdoptionService } from "@creatoros/backend/modules/ai";
import * as nodePath from "node:path";
import { existsSync, renameSync } from "node:fs";
// [T-326 B-04] douyin-cdp(抖音浏览器采集,拉 Playwright/Chromium 链)改**真正的懒加载**:
//   原静态 import 把这棵重依赖树钉进了所有经 contract-client.server / dispatch 进本文件的
//   路由编译图(审计 B-04:根路由 dev 首编译超时,build 全程报 douyin-cdp
//   `Module not found: Can't resolve <dynamic>` 警告)。现只静态引 **type**(编译期擦除)+
//   零依赖错误类(douyin-errors.ts,同步 instanceof 判别点用);函数体一律经下方
//   loadDouyinCdp() 在调用点动态 import —— 与 web-session/web-capture/web-reader 内部
//   `await import("./douyin-cdp")` 同款、字面量 specifier(Turbopack 可解析,运行时真实
//   调用路径不变:dispatch → 采集端口 → await loadDouyinCdp() → 真函数)。

import { DouyinNotLoggedInError } from "@/server/ingestion/douyin-errors";
// [T-330] 绑新号 staging 登录态目录 helpers —— 纯 fs 叶子模块(零 playwright 依赖,静态
//   import 不破 douyin-cdp 懒加载);token→路径映射收在组合根,service 只见不透明 stagingKey。
// [T-330] 绑新号 staging 登录态目录 helpers —— 纯 fs 叶子模块(零 playwright 依赖,静态
//   import 不破 douyin-cdp 懒加载);token→路径映射收在组合根,service 只见不透明 stagingKey。
import { adoptDouyinStagingDir, createDouyinStagingToken, discardDouyinStagingDir, douyinStagingDirFor } from "@/server/ingestion/douyin-auth-staging";

// douyin-cdp 懒加载单例(模块加载幂等,天然可并发复用;失败不缓存 → 下次调用重试)。
type DouyinCdpModule = typeof import("@/server/ingestion/douyin-cdp");
let douyinCdpModulePromise: Promise<DouyinCdpModule> | null = null;
function loadDouyinCdp(): Promise<DouyinCdpModule> {
  if (!douyinCdpModulePromise) {
    douyinCdpModulePromise = import("@/server/ingestion/douyin-cdp").catch(
      (err) => {
        douyinCdpModulePromise = null; // 失败不缓存,后续调用可重试
        throw err;
      },
    );
  }
  return douyinCdpModulePromise;
}
type DouhotCdpModule = typeof import("@/server/ingestion/douhot-cdp");
let douhotCdpModulePromise: Promise<DouhotCdpModule> | null = null;
function loadDouhotCdp(): Promise<DouhotCdpModule> {
  if (!douhotCdpModulePromise) {
    douhotCdpModulePromise = import("@/server/ingestion/douhot-cdp").catch(
      (error) => {
        douhotCdpModulePromise = null;
        throw error;
      },
    );
  }
  return douhotCdpModulePromise;
}
// [T-232] 评论批量采集预算规划(纯逻辑):未采优先 + 爆款优先排序 + 全量/截断诚实 message。

// [T-078] 作品封面回填字节下载 + 默认上限(封面回填/逐字稿/重建编排见 douyin-heavy-backfill)。
// [T-078] 作品封面回填字节下载 + 默认上限(封面回填/逐字稿/重建编排见 douyin-heavy-backfill)。
import { DEFAULT_COVER_BACKFILL_LIMIT } from "@/server/ingestion/douyin-cover-backfill";
// [T-195/T-595] 抖音重活编排直接消费源边界归一后的公开作品域。
//   由 self.detail 落完明细(hidden_at/platform_status 已标)后调 —— 可见性已知才跑重活(见根因注释)。
//   多闸幂等在子 helper 内(runner 逐 aweme 跳已转写 / 已有 reconstructed artifact 跳过 / createTask 去重)。

// T-038b 抖音采集限流网关(单例接线):所有对外抖音请求经它 acquire/report(SPEC §4.4)。
// [T-230] DouyinCooldownActiveError:transcribe-runner 冷却延迟重试的判别锚(isCooldownError)。
// T-038b 抖音采集限流网关(单例接线):所有对外抖音请求经它 acquire/report(SPEC §4.4)。
// [T-230] DouyinCooldownActiveError:transcribe-runner 冷却延迟重试的判别锚(isCooldownError)。
import { DouyinRequestGateway, classifyDouyinOutcome, type DouyinChannel } from "@/server/ingestion/douyin-request-gateway";
import { resolveDouyinThrottleConfig } from "@/server/ingestion/douyin-throttle-config";
import { createPgliteThrottleStatePort } from "@/server/ingestion/douyin-throttle-state-port.pglite";
// [T-084b] 通用网页截图(公开页无头 Chromium)—— material.screenshot 端口用。
// [T-084b] 通用网页截图(公开页无头 Chromium)—— material.screenshot 端口用。
import { captureUrl, WebCaptureError, isBlockedHttpCaptureError } from "@/server/ingestion/web-capture";
// [T-390] web.read 被拒(403/5xx 等)→ 搜索引擎找替代来源(纯编排,searcher 在本组合根注入)。
// [T-390] web.read 被拒(403/5xx 等)→ 搜索引擎找替代来源(纯编排,searcher 在本组合根注入)。
import { readWebDocument } from "@creatoros/ai-worker/browser/web-read-workflow";
import type { AlternateSearcher } from "@creatoros/ai-worker/browser/web-read-fallback";
// [T-217a] Web Session Vault —— 泛化抖音登录态底座成任意域名保管库(有头登录 + headless 探针)。
// [T-217a] Web Session Vault —— 泛化抖音登录态底座成任意域名保管库(有头登录 + headless 探针)。
import { openWebLoginWindow, checkWebSessionStatus, webDomainFromUrl, webSessionLookupDomains, importLegacyProfileState, type WebLoginHandle } from "@/server/ingestion/web-session";
import { createWebSessionDirectories, createWebSessionMaintenance, type MaintenanceOptions } from "@/server/ingestion/web-session-maintenance";
// [B-01] Web Session 域名净化/校验(防路径穿越递归删应用数据/上级目录)。纯函数,与 route 入口共用。
// [B-01] Web Session 域名净化/校验(防路径穿越递归删应用数据/上级目录)。纯函数,与 route 入口共用。
import { assertSafeWebDomain, isArchivedWebProfileName, isNestedArchivedWebProfileName, isSafeWebDomain, WebDomainError } from "@/lib/web-domain";
// [T-370a] 浏览器登录态系统化:web 域 storageState 加密单一真值(host 内部 service,无契约 op)。
// [T-370a] 浏览器登录态系统化:web 域 storageState 加密单一真值(host 内部 service,无契约 op)。
import { createBrowserSessionsService, type BrowserSessionsService } from "@creatoros/backend/modules/browser-sessions";
// [T-370b] 持久 profile 池(域亲和 sticky + 征用擦除 + FIFO 排队);web-reader 读取走池。
// [T-370b] 持久 profile 池(域亲和 sticky + 征用擦除 + FIFO 排队);web-reader 读取走池。
import { createBrowserPool, type BrowserPool, type PoolCapableContext } from "@/server/ingestion/browser-pool";
// [T-217b] Web Reader —— 带 .auth/web 登录态读正文全文(编导 web.read 端口用)。
// [T-217b] Web Reader —— 带 .auth/web 登录态读正文全文(编导 web.read 端口用)。
import { readUrl as readWebUrlSidecar, WebReaderLoginRequiredError } from "@/server/ingestion/web-reader";
import { assertUrlAllowed } from "@/server/ingestion/url-guard";
import { createLocalReadHost, createLocalEnvironmentHost } from "@creatoros/backend/modules/ai-runtime";
import { checkGrant as checkLocalReadGrant, consumeOnce as consumeLocalReadOnceGrant, listAlwaysDirs as listLocalReadAlwaysDirs } from "@/server/local-read-grants";
import { type Collector as ScheduledCollector, createScheduledFlywheelExecutionService } from "@creatoros/backend/modules/ai-runtime";
import { sweepStaleAiTasks } from "@creatoros/backend/modules/ai-runtime";
// [T-189a] 绑定抖音 → 幂等建三个每天定时采集 job + 初始化跑一次(纯编排;组合根注入 listJobs/
//   createJob/trigger 端口)。[T-227] ensureCollectionJobs:启动兜底,对存量账号幂等补齐缺失的
//   DEFAULT_JOBS(只建不触发)。
// [T-189a] 绑定抖音 → 幂等建三个每天定时采集 job + 初始化跑一次(纯编排;组合根注入 listJobs/
//   createJob/trigger 端口)。[T-227] ensureCollectionJobs:启动兜底,对存量账号幂等补齐缺失的
//   DEFAULT_JOBS(只建不触发)。
import { ensureCollectionJobs,collectionJobDefaultsForPlatform,DAILY_COLLECTION_JOB_DEFAULTS } from "@creatoros/backend/modules/ai-runtime";
import {PRIVATE_COLLECTION_SOURCE_KINDS} from "@creatoros/backend/modules/scheduling";

import { createPlatformDraftAdoptionPort } from "@creatoros/backend/modules/ai-runtime";
// [T-254b] 制作视频四决策编排(分场/信息卡/B-roll/双语字幕 → video_decisions 候选,
// 预览卡确认门;素材清单投影类型一并引入给 listBrollInventory 端口)。
// [T-309] collectProjectBrollInventory 把项目/账号边界收进唯一 B-roll 素材入口；
// storyboardFromContentData 仍用于四决策 authored 分镜 facet。
// [T-254b] 制作视频四决策编排(分场/信息卡/B-roll/双语字幕 → video_decisions 候选,
// 预览卡确认门;素材清单投影类型一并引入给 listBrollInventory 端口)。
// [T-309] collectProjectBrollInventory 把项目/账号边界收进唯一 B-roll 素材入口；
// storyboardFromContentData 仍用于四决策 authored 分镜 facet。

import { createAssetBusinessExecutionService } from "@creatoros/backend/modules/ai-runtime";
// [T-271] 制作封面链 runner(结构化封面方案 + 文案诚实门 + 结构化组装生图 prompt)。
// [T-271] 制作封面链 runner(结构化封面方案 + 文案诚实门 + 结构化组装生图 prompt)。

import { createExecutionCoverService } from "@creatoros/backend/modules/execution";
import { createTranscribeBusinessExecutionService } from "@creatoros/backend/modules/ai-runtime";
// [T-357] 采集逐字稿后处理(ASR 文本落库前:同音错字纠正+补标点+语义分段;失败诚实落原文)。
// [T-146 切片 a] 文档抽取 runner + 未配摘要模型的信号错误(诚实降级)。
// [T-357] 采集逐字稿后处理(ASR 文本落库前:同音错字纠正+补标点+语义分段;失败诚实落原文)。
// [T-146 切片 a] 文档抽取 runner + 未配摘要模型的信号错误(诚实降级)。
import { getOfficialSkillBase, listOfficialSkillBases, runWithEffectiveSkillSnapshot, type EffectiveSkillSnapshotV1 } from "@creatoros/ai-worker";
import { createEffectiveSkillSnapshotResolver, parseEffectiveSkillSnapshot, requiredSkillIdsForTask, type EffectiveSkillSnapshotResolver } from "@creatoros/backend/modules/ai-runtime";
import { LlmCredentialError } from "@creatoros/backend/modules/ai-runtime";
import { channelLlmConfigFromRoute, resolveChannelCapabilityRoute, resolveLlmConfig, resolveDedicatedLlmConfig } from "@creatoros/backend/modules/ai-runtime";

import { matchesPinnedModelAuthority, pinModelAuthority, TaskModelAuthorityScope } from "./task-model-authority";
import { resolveMultimodalSpec as resolveMultimodalSpecFn, resolveTranscribeSpec as resolveTranscribeSpecFn } from "@creatoros/backend/modules/ai-runtime";
// [T-084a] 联网检索解析层 —— 与多模态 resolve 并列(web.search capability,自由字符串零契约改)。
// [T-084a] 联网检索解析层 —— 与多模态 resolve 并列(web.search capability,自由字符串零契约改)。
import { resolveSearchSpec as resolveSearchSpecFn } from "@creatoros/backend/modules/ai-runtime";
import { resolveExecutablePath } from "@creatoros/ai-worker";
// [T-377] settings.models.test composition-only 拦截工厂(抽出为可单测模块)。
// [T-377] settings.models.test composition-only 拦截工厂(抽出为可单测模块)。
import { createSettingsWithModelTest } from "./settings-model-test-wrap";
import { createSettingsWithChannelModelCredentials } from "./settings-channel-model-credentials-wrap";
// [T-084a] 联网检索工厂 + 三家 provider 适配器 —— host 注册进 registry(keyed by provider),
// gatherMaterials 前置检索用。与多模态 registry 并列;加 provider = 在此注册一个适配器。
// [T-084a] 联网检索工厂 + 三家 provider 适配器 —— host 注册进 registry(keyed by provider),
// gatherMaterials 前置检索用。与多模态 registry 并列;加 provider = 在此注册一个适配器。
import { searchWeb as searchWebFn, createBochaAdapter, createTavilyAdapter, createSerpapiAdapter, createRssAdapter,
// [T-235b] rss 型热点信源辅路:直接 fetch feed 后复用同一解析(不重造)。
parseFeed, type SearchProviderRegistry } from "@creatoros/ai-worker";
// [T-184] script.draft 模板的 contextRequirements 声明 —— 组合根按它 resolveContextDeps 注入 reader。
// [T-184] script.draft 模板的 contextRequirements 声明 —— 组合根按它 resolveContextDeps 注入 reader。

// [T-271] 封面链 cover.generate 也走声明式 context 注入(brief 硬锚 + reviewSubject 读口播稿 + 素材可溯)。
// [T-271] 封面链 cover.generate 也走声明式 context 注入(brief 硬锚 + reviewSubject 读口播稿 + 素材可溯)。

// [T-126b] 浏览器搜索适配器落 frontend/server(需 playwright,复用 web-capture 无头 context)。
// [T-126b] 浏览器搜索适配器落 frontend/server(需 playwright,复用 web-capture 无头 context)。
import { createBrowserScrapeAdapter } from "@/server/ai/search/search-browser";
import { createBrowserSearchFallbackState, searchBundledBrowserWithFallback } from "@/server/ai/search/browser-search-fallback";
import { discoverSameOriginFeedUrl, isSyndicationFeed } from "@/server/intelligence/feed-discovery";
import { createPositioningService, createPositioningTransport, type PositioningDiscoverySessionResource } from "@creatoros/backend/modules/positioning";

// T-513 official-only 平台规则：它属于程序基座，不接受账号 overlay，也不从客户端输入。
// 版本随规则正文变化而递增，和 effective Skill 一起内联到每个任务的 server-only snapshot。
const PLATFORM_POLICY_VERSION = "creatoros-platform-policy-v1";
const PLATFORM_POLICY_TEXT = [
  "AI 只能产生候选；真实数据写入必须经过用户确认和后端服务端口。",
  "不得编造指标、来源、执行结果或已保存状态；缺失数据必须如实标空。",
  "工具只允许使用 effective Skill 白名单与当前账号授权范围的交集。",
].join("\n");
import { createCandidateService, createCandidateTransport } from "@creatoros/backend/modules/candidate";
import { createCalibrationService, createCalibrationTransport } from "@creatoros/backend/modules/calibration";
import {createAccountGroupService,createGroupMigrationService,createGroupResourceAccessService,createAccountGroupTransport,type AccountGroupService,ACCOUNT_GROUP_OP_IDS} from "@creatoros/backend/modules/platform-account";
import { createPlatformAccountService, createPlatformAccountTransport,createVerifiedAccountBindingPort, type PlatformAccountService } from "@creatoros/backend/modules/platform-account";
import { createPlatformCollectionService, createPlatformCollectionTransport } from "@creatoros/backend/modules/platform-collection";
import { createContentCalendarService, createContentCalendarTransport, type ContentCalendarService } from "@creatoros/backend/modules/content-calendar";
import { createMaterialLinksService, createMaterialLinksTransport } from "@creatoros/backend/modules/material-links";
// [T-212a] 对标源 + 对标作品(选题/对标强化)。
// [T-212a] 对标源 + 对标作品(选题/对标强化)。
import { createBenchmarkService, createBenchmarkTranscriptionService, createBenchmarkTransport, OwnershipError as BenchmarkOwnershipError, type BenchmarkService } from "@creatoros/backend/modules/benchmark";
// [T-235b] 热点信源(通用网页/RSS 信源登记,热点多源证据)。
// [T-235b] 热点信源(通用网页/RSS 信源登记,热点多源证据)。
import { createTrendSourcesService, createTrendSourcesTransport, type TrendSourcesService } from "@creatoros/backend/modules/trend-sources";
// [T-235c] 指定抖音收藏夹(收藏夹跟拍信号源)。
// [T-235c] 指定抖音收藏夹(收藏夹跟拍信号源)。
import { createFavoritesService, createFavoritesTransport, type FavoritesService } from "@creatoros/backend/modules/favorites";
// [T-235d] 选题归因(正向归因回流 —— 选题验证库;读侧 1 op + runner 写侧薄层)。
// [T-235d] 选题归因(正向归因回流 —— 选题验证库;读侧 1 op + runner 写侧薄层)。
import { createTopicAttributionService, createTopicAttributionTransport, type TopicAttributionService } from "@creatoros/backend/modules/topic-attribution";
import { createSchedulingService, createSchedulingTransport } from "@creatoros/backend/modules/scheduling";
import { createGlobalSearchQueryService, createPublishingCenterQueryService, createQueryServicesTransport, type PublishingCenterQueryService } from "@creatoros/backend/modules/query-services";

// [T-136§D-bind⑤] 抖音号占位 handle 集合 —— 扫码阶段 cookie 不含昵称,先占位;真实身份由
// applyDouyinIdentity(refresh 抓 secUid/昵称)回填后合并。判定用于:①ensureAccount 复用既有
// 占位不冒新号;②updateAccountHandle 把所有占位合并为一行真实号。
//   「我的抖音」= loginDouyin ensureAccount 建;「待完善」= migration 0025 默认号 seed。
const DOUYIN_PLACEHOLDER_HANDLES = new Set<string>(["我的抖音", "待完善"]);
const DOUYIN_PENDING_HANDLE =
  /^抖音账号（待识别·[A-Za-z0-9_-]{1,16}）$/;
function isPendingIdentityHandle(handle: string): boolean {
  return DOUYIN_PENDING_HANDLE.test(handle.trim());
}
function isPlaceholderHandle(handle: string): boolean {
  return (
    DOUYIN_PLACEHOLDER_HANDLES.has(handle.trim()) ||
    isPendingIdentityHandle(handle)
  );
}

// [T-136§D-bind⑤] 合并占位号 = archive(status→archived,可逆/诚实,不硬删)。best-effort:
// 单条失败吞错记日志,不阻断(登录/采集主流程已成功)。合并后账号列表(只显 active)只剩真实号一行。
async function archivePlaceholderBestEffort(
  service: PlatformAccountService,
  ctx: RequestContext,
  accountId: string,
): Promise<void> {
  try {
    await service.archiveAccount(ctx, accountId);
  } catch (err) {
    console.error(
      "[persistence] archivePlaceholderBestEffort: 合并占位号(archive)失败:",
      err,
    );
  }
}

// [T-184] 声明式 context 注入 —— resolver。给定模板声明的 contextRequirements(要哪些 context 源)
// 和中央 reader registry(key→已构造 reader),按声明挑出子集组成 facet-reader deps。取代 runXxx
// dispatch **手列 deps**(手列漏一个 reader = 对应 facet 恒空,T-182 CLAIM-1 script.draft 漏 knowledge
// 的根因)。只解析 facet-reader 类 deps;ai / resolveModelSpec 等基础设施由组合根 always-注入,不进声明。
// - 未声明(requirements=undefined)→ 空 deps(调用方保持自身既有手列,互不影响)。
// - registry 里没有 / 值为 undefined 的 key → 跳过(诚实:声明了但装配层没登记该源就是没注入,不塞空壳)。
// future(本切片不做):当 contextRequirements 升级成带权重/渐进/askUser 的结构时,resolver 在此按预算/
// 轮次裁剪;当前只做「声明 key → 静态取 reader」最小映射。
export {resolveContextDeps} from "@creatoros/backend/application/context/registry";

// [T-136§D-bind⑤] 扫码 ensureAccount 的 upsert 去重:传占位 handle 时,若已存在**任意** active
// douyin 占位号(migration 0025 的「待完善」/ 上次扫码的「我的抖音」)→ 复用它,绝不冒第二个占位;
// 精确 handle 命中(含真实昵称号)→ 幂等复用;都不命中 → 建新号(catch UNIQUE 并发重查)。
// 导出供单测直接验(against 真实 platformAccountService),不经 loginDouyin 黑盒。
export async function ensureDouyinAccountUpsert(
  service: PlatformAccountService,
  ctx: RequestContext,
  input: { platform: string; handle: string; externalAccountId?: string | null },
): Promise<{ id: string }> {
  const { rows } = await service.listAccounts(ctx, {
    platform: input.platform,
    limit: 100,
    offset: 0,
  });
  // [T-201b] 身份解析**优先**按稳定 external_account_id(sec_uid)幂等复用 —— 身份键不再是可变 handle。
  //   有 sec_uid 且命中 → 直接复用该号(display 名叫什么都无关)。account_handle 只用于显示,绝不匹配身份。
  const ext = input.externalAccountId?.trim();
  if (ext) {
    const byExt = rows.find((r) => r.externalAccountId === ext);
    if (byExt) return { id: byExt.id };
  }
  const existing = rows.find((r) => r.accountHandle === input.handle);
  if (existing) return { id: existing.id };
  if (
    isPlaceholderHandle(input.handle) &&
    !isPendingIdentityHandle(input.handle)
  ) {
    // [T-201a] 绑定用占位 handle → 复用**任一既有 active 号**(单号现实),不再仅匹配「handle 仍是
    //   占位」的号:一旦 updateAccountHandle 把昵称改成真实值(如「月明水清深」),再绑仍用占位
    //   handle 调本函数,旧写法(只找占位 handle 的 active 号)找不到→冒**第二个号**=锚点漂移根因
    //   (Bug-2)。单号现实下「同 platform 任一 active 号」即本人,复用它。多账号精确 targeting=T-136 §D。
    const activeExisting = rows.find((r) => r.status === "active");
    if (activeExisting) return { id: activeExisting.id };
  }
  try {
    const created = await service.createAccount(ctx, {
      platform: input.platform,
      accountHandle: input.handle,
      externalAccountId: ext || null, // [T-201b] 首绑 sec_uid 未知 → null(回填不到共存)
    });
    return { id: created.id };
  } catch (err) {
    const again = await service.listAccounts(ctx, {
      platform: input.platform,
      limit: 100,
      offset: 0,
    });
    const hit = again.rows.find((r) => r.accountHandle === input.handle);
    if (hit) return { id: hit.id };
    throw err;
  }
}

// [T-136§D-bind⑤] applyDouyinIdentity 抓到真实昵称后:把占位号回填为真实昵称 + **合并所有占位为一行**。
//   A. 已有同 handle=真实昵称号 → 其余占位全 archive(合并),幂等 no-op 该真实号。
//   B. 无真实号但有占位 → 取一个占位改真实昵称,其余占位全 archive(只留一行);改名撞 UNIQUE →
//      archive 该占位(合并到并发已建的真实号)。
//   C. 无占位 → no-op(交由后续 ensureAccount 建真实号)。
//   archive 可逆/诚实;合并后账号列表(只显 active)只剩真实号一行 —— 干掉「扫一次冒俩占位」。
//   导出供单测直接验(against 真实 platformAccountService)。
export async function mergeDouyinPlaceholders(
  service: PlatformAccountService,
  ctx: RequestContext,
  input: {
    platform: string;
    handle: string;
    externalAccountId?: string | null;
    followerCount?: number | null; // [T-214] 采集到的总粉丝数(可空)
  },
): Promise<void> {
  const real = input.handle.trim();
  if (!real) return;
  const ext = input.externalAccountId?.trim() || null; // [T-201b] 采集到的 sec_uid(可空)
  // [T-214] 总粉丝数回填值:仅当采到 >0 才认(0/null → undefined,下面不写,不覆盖已有 baseline)。
  const follower =
    typeof input.followerCount === "number" && input.followerCount > 0
      ? input.followerCount
      : undefined;
  const { rows } = await service.listAccounts(ctx, {
    platform: input.platform,
    limit: 100,
    offset: 0,
  });
  const active = rows.filter((r) => r.status === "active");
  const placeholders = active.filter((r) => isPlaceholderHandle(r.accountHandle));
  // [T-469] forceNew 身份暂不可读时会创建一个**独立且唯一**的待识别账号。后续该账号首次
  // 采集读到身份，只能回填 ctx.accountId 指向的这一行；绝不能沿旧单账号合并逻辑误改/归档
  // 其它仍待识别的新号。
  const currentPending =
    ctx.accountId == null
      ? undefined
      : placeholders.find(
          (r) =>
            r.id === ctx.accountId &&
            isPendingIdentityHandle(r.accountHandle),
        );
  // [T-201b] 身份键回填:仅当该号 external_account_id 当前为空(NULL/空串)才写入采集到的 sec_uid;
  //   **永不覆盖已有身份键 / id**。是身份锚的一次性落地,不参与后续显示逻辑。
  async function backfillExternalId(accountId: string, current: string | null): Promise<void> {
    if (!ext) return;
    if (current && current.trim()) return; // 已有身份键 → 不动
    try {
      await service.updateAccount(ctx, accountId, { externalAccountId: ext });
    } catch (err) {
      console.error(
        "[persistence] mergeDouyinPlaceholders: 回填 external_account_id 失败:",
        err,
      );
    }
  }
  // [T-214] 总粉丝数回填:与 externalAccountId 不同,粉丝数是**会增长的指标**,故每次采集都用
  //   最新 >0 值刷新 followerBaseline(不是一次性锚)。0/null(follower=undefined)→ 不写,
  //   保留已有值(诚实降级,治编导 agent「粉丝数 0」)。best-effort,失败吞错不阻断合并。
  async function backfillFollower(accountId: string): Promise<void> {
    if (follower === undefined) return;
    try {
      await service.updateAccount(ctx, accountId, { followerBaseline: follower });
    } catch (err) {
      console.error(
        "[persistence] mergeDouyinPlaceholders: 回填 followerBaseline 失败:",
        err,
      );
    }
  }
  const realExisting = active.find((r) => r.accountHandle === real);

  if (currentPending) {
    if (realExisting && realExisting.id !== currentPending.id) {
      await backfillExternalId(realExisting.id, realExisting.externalAccountId);
      await backfillFollower(realExisting.id);
      await archivePlaceholderBestEffort(service, ctx, currentPending.id);
      return;
    }
    await backfillExternalId(
      currentPending.id,
      currentPending.externalAccountId,
    );
    await backfillFollower(currentPending.id);
    try {
      await service.updateAccount(ctx, currentPending.id, {
        accountHandle: real,
      });
    } catch (err) {
      console.error(
        "[persistence] mergeDouyinPlaceholders: 待识别账号回填真实昵称失败:",
        err,
      );
    }
    return;
  }

  if (realExisting) {
    await backfillExternalId(realExisting.id, realExisting.externalAccountId);
    await backfillFollower(realExisting.id);
    for (const p of placeholders) {
      await archivePlaceholderBestEffort(service, ctx, p.id);
    }
    return;
  }
  const [keep, ...rest] = placeholders;
  if (!keep) return; // 无占位可更新 → 交由后续 ensureAccount 建真实号
  await backfillExternalId(keep.id, keep.externalAccountId);
  await backfillFollower(keep.id); // [T-214] 顺带回填总粉丝数(>0 才写)
  try {
    await service.updateAccount(ctx, keep.id, { accountHandle: real });
  } catch (err) {
    console.error(
      "[persistence] mergeDouyinPlaceholders: 占位改真实昵称失败(可能已存在真实号),改为 archive 占位:",
      err,
    );
    await archivePlaceholderBestEffort(service, ctx, keep.id);
  }
  for (const p of rest) {
    await archivePlaceholderBestEffort(service, ctx, p.id);
  }
}

// [T-277] 可审整稿的最短正文阈值 —— 低于此视作「还没有整稿」(空稿/占位/整稿未落地)。一份
// 6-10 镜的真实分镜脚本正文恒在数百字级,25 字级的陈旧占位稿会被这道门拦下,不进审核。
// 审核只要求当前已保存稿面非空；原 40 字门槛会把用户保存的短文案误判为「无稿」并提示去采纳候选。
const MIN_REVIEWABLE_SCRIPT_CHARS = 1;

// [T-278] 收藏夹每轮进池上限 —— 收藏夹是用户亲手挑的(非自动信息流),不限速。50 = 单夹抓取
// 上限 ≤50/夹,一轮就把用户新存的全部转候选,当天即见(治「采 13 条今日只见 3 条」)。
const FAVORITES_PROMOTE_PER_RUN = 50;

// [T-135] canonical + douyin knowledge seed 全退役 → CanonicalKnowledge/CanonicalRevision 类型
// + toKnowledgeRow/toRevisionRow mapper 一并移除(知识全由用户真实采集/录入进库,不再 seed)。

// [T-099c] 产物版本正文抽取(单一真值,context.artifacts 字数 + context.artifact.text 全文共用)——
// T-816：稿面实际渲染的 contentData.sections 是当前确认稿第一真相；旧 transcript/contentText
// 可能只是同版本的派生快照，不能反向覆盖结构稿。无 sections 时再兼容 transcript/contentText/body。

// [T-135] toKnowledgeRow/toRevisionRow(及 toRelationRow/toAssetRow/toAssetFileRow/
// toPreferenceRow/toModelRow/toAgentRow 等)已随全部 canonical + douyin 内容 seed 退役移除
// (知识/素材/定位等全由用户真实采集或录入进库,不再 seed 固化任何内容)。

// Pin the singleton on globalThis, NOT a module-level `let`: Next/Turbopack give
// the route handler and server components separate module instances, so a
// module-level singleton would be a SEPARATE in-memory pglite per entry — island
// writes (via the route) would never be visible to page reads. globalThis is
// per-process, shared across all module graphs, so both see one store.
// The persistence bundle cached on globalThis: the composite-backing
// persistence transport AND the identity service, BOTH bound to the SAME pglite
// db. Task 9's dispatch + auth routes resolve `RequestContext` from the session
// cookie via `getIdentityService()`, so the ctx they thread into the transport
// reads/writes the same store the persistence transport serves.
interface PersistenceBundle {
  observability: ReturnType<typeof createObservabilityCollector>;
  observabilityHost: ReturnType<typeof createObservabilityHost>;
  reportingLocal: ReturnType<typeof createReportingLocal>;
  projectListMetricFacts: (ctx: RequestContext, projectIds: readonly string[]) => ReturnType<typeof readProjectListMetricFacts>;
  projectListCoverIds: (ctx: RequestContext, projectIds: readonly string[]) => Promise<Record<string, string | null>>;
  readPageRevision: () => Promise<string>;
  hasUpdateBlockingTasks: () => Promise<boolean>;
  cliInvocations: CliInvocationService;
  projects: Transport;
  taxonomy: Transport;
  notifications: Transport;
  search: Transport;
  settings: Transport;
  knowledge: Transport;
  assets: Transport;
  artifacts: Transport;
  articles: Transport;
  graphicPosts: Transport;
  moments: Transport;
  workCompositions: Transport;
  workSources: Transport;
  workReviews: Transport;
  creativeCanvas: Transport;
  creativeResults: Transport;
  assistantActions: Transport;
  production: Transport;
  publishing: Transport;
  analytics: Transport;
  ingestion: Transport;
  reviews: Transport;
  // T-086 审核门 transport(reviewRules.* + scriptReviews.*)。
  reviewGate: Transport;
  learnings: Transport;
  ai: Transport;
  // [T-255a] 执行层 transport(execution.tasks.*,存储复用 ai_tasks)。
  execution: Transport;
  browserTaskAuthorizationRuntime: { grant(ctx:RequestContext,taskId:string,input:unknown):Promise<{status:"granted"|"denied"}>; prepare(ctx:RequestContext,taskId:string):Promise<void> };
  workbenchPreviewRuntime: ReturnType<typeof createWorkbenchArtifactReadService>;
  workbenchArtifactRecoveryRuntime: {reconcile:ReturnType<typeof startWorkbenchArtifactReconciler>["reconcile"]};
  executionPreviewRuntime: {
    readVideo(
      ctx: RequestContext,
      taskId: string,
      artifactPath: string,
    ): Promise<{ bytes: Uint8Array; mimeType: string }>;
  };
  // T-482 内容雷达领域 transport。
  intelligence: Transport;
  positioning: Transport;
  candidate: Transport;
  calibration: Transport;
  platformAccount: Transport;
  wechatNavigationDiagnosis:ReturnType<typeof createWechatNavigationDiagnosis>;
  accountBinding:Transport;
  accountGroup: Transport;
  platformCollection: Transport;
  scheduling: Transport;
  contentCalendar: Transport;
  /** T-599：无新增公开 operation 的服务端月历/首页组合端口。 */
  contentCalendarService: ContentCalendarService;
  publishingScheduleProjection: (
    ctx: RequestContext,
    month?: string,
    scope?: import("./publishing-schedule-projection").PublishingTrendScope,
  ) => Promise<PublishingScheduleProjection>;
  materialLinks: Transport;
  // [T-212a] 对标源 CRUD transport(选题/对标强化)。
  benchmark: Transport;
  // [T-235b] 热点信源 CRUD transport(热点多源证据)。
  trendSources: Transport;
  // [T-235c] 指定收藏夹登记 CRUD transport(收藏夹跟拍信号源)。
  favoritesFolders: Transport;
  // [T-235d] 选题归因只读 transport(正向归因回流)。
  topicAttribution: Transport;
  // Query services (module Q, Wave 4): the composite transport for the 3 page
  // reads, plus the Publishing Center composer (no endpoint — the FE calls it
  // server-side via getPublishingCenterService()).
  queryServices: Transport;
  publishingCenter: PublishingCenterQueryService;
  identity: IdentityService;
  // [T-136 切片 a] 暴露 platform-account service(不只 transport),供 resolveRequestContext
  // 在解析 ctx 时对 x-account-id header 做属主硬校验(getAccount 域内查号,不属主抛 404 → 降级
  // null)。与 identity/settingsService 同款「无 dispatch endpoint 的 route 直调服务」逃生口。
  platformAccountService: PlatformAccountService;
  accountGroupService: AccountGroupService;
  workspaceBlobService:ReturnType<typeof createWorkspaceBlobService>;
  // item B — exposed so the blob route (no dispatch endpoint) can resolve the
  // request user's media root, the same root uploads were minted against.
  settingsService: SettingsService;
  // T-147 P5 — 一机一码激活门 service(无 dispatch endpoint;门控 RSC + 激活页 server action
  // 直调,同 settingsService 逃生口)。web/dev 装了不触发,桌面态才真 check/activate。
  activationService: ActivationService;
  // T-004 ChatBox — exposed so the /api/chat route (no dispatch endpoint; it streams
  // via the Vercel AI SDK, not the RPC envelope) can assemble + persist a turn against
  // the SAME pglite store: aiService (persist conversation/messages), resolveModelSpec
  // (按 capability 解析 model), and the bound CreativeContext readers (定位/飞轮/受众信号/
  // 知识库 数据层注入). Mirrors how getStorageRootForRequest exposes settingsService.
  chatRuntime: ChatRuntime;
  // [T-093] 知识库 AI 搜索 route(/api/knowledge/search,无 dispatch endpoint)的运行时:
  // 可配 embedding(capability knowledge.search.embed,只认专配行)+ 存量回填 + hybrid 检索。
  knowledgeSearchRuntime: {
    hybridSearch: (
      ctx: RequestContext,
      query: string,
    ) => Promise<{
      semanticEnabled: boolean;
      semanticError: string | null;
      hits: HybridSearchHit[];
    }>;
  };
  // [T-055d] Finder「在 Finder 打开/显示」route(无 dispatch endpoint)的最小面。
  localFileRuntime: {
    assetStorageKey: (
      ctx: RequestContext,
      assetId: string,
    ) => Promise<string | null>;
    projectFolder: (
      ctx: RequestContext,
      projectId: string,
    ) => Promise<string | null>;
  };
  // [T-217a] Web Session Vault runtime —— `/api/web-session` route(无 dispatch endpoint;
  //   sidecar 浏览器 + 文件系统能力,非 DB/非 user-scoped,per-machine 全局)据此列站点/有头
  //   登录/被动探针/移除。与 localFileRuntime / knowledgeSearchRuntime 同款「无 endpoint 的
  //   runtime 逃生口」(而非 DB 契约 transport op —— 保管库无 DB 层,套 transport 只是空壳 service)。
  // [T-370a] 登录态真值迁到 browser_sessions 加密表(user 级域名维)→ 各操作带 ctx
  //   (route 已解析 RequestContext,原先丢弃,现传入 stamp ctx.userId)。
  webSessionRuntime: {
    /** 列已保存站点会话(DB 加密记录 ∪ 旧 profile 目录;域名 + 上次登录时间)。 */
    listSessions: (
      ctx: RequestContext,
    ) => Promise<Array<{ domain: string; lastLoginAt: string | null }>>;
    /** [T-221] 开一个有头登录窗口(弹独立 Chromium,用户自己登录)并**保持打开**,不再赌 cookie 名
     *  自动关(治「浏览器秒关」)。返回 pending=true;登好由用户在 vault 卡点「我登好了」→ confirmSession。 */
    loginSession: (
      ctx: RequestContext,
      url: string,
    ) => Promise<{ domain: string; pending: boolean; windowId: string }>;
    /** [T-221] 用户显式「我登好了」:storageState 回写 DB(T-370a)+ 关登录窗,认可成功。 */
    confirmSession: (domain: string, ctx: RequestContext, windowId?: string) => Promise<{ domain: string; loggedIn: boolean }>;
    /** [T-221] 用户「取消」登录:关登录窗,不留登录承诺。 */
    cancelSession: (domain: string, ctx: RequestContext, windowId?: string) => Promise<{ domain: string; cancelled: boolean }>;
    /** 被动探针(headless 不弹窗):DB state 注入回灌后查是否已登录(含存量惰性迁移)。 */
    sessionStatus: (
      ctx: RequestContext,
      domain: string,
    ) => Promise<{ domain: string; loggedIn: boolean }>;
    /** 移除某域名登录态(DB 加密记录 + 持久 profile 目录都删)。 */
    removeSession: (
      ctx: RequestContext,
      domain: string,
    ) => Promise<{ removed: boolean }>;
  };
}

// T-004 ChatBox runtime — the minimal surface the /api/chat route needs from the
// composition root: persist (aiService) + resolve model (resolveModelSpec) + the bound
// context readers (assembleChatAssembly reads them for 数据层注入). The readers are bound
// to the same public services the topic.generate trigger uses (no cross-module repo import).
export interface ChatRuntime {
  /** 捕获一次无秘密模型元数据；engine仅装配工具，freeze等待真实capability/mode。 */
  prepareChatRouting?:(ctx:RequestContext,input:{mode:"text"|"vision";executionEngine?:"pi"|"codex";legacyExecutionEngine?:"pi"|"codex"},signal?:AbortSignal)=>Promise<{
    executionEngine:"pi"|"codex";
    engineForMode:(mode:"text"|"vision")=>"pi"|"codex";
    freeze:(capability:string,mode:"text"|"vision")=>Promise<ExecutionRoute>;
  }>;
  resolveWritingContext?: (ctx:RequestContext,projectId:string,selection:import("@creatoros/contract").WritingContext)=>Promise<import("@creatoros/contract").ResolvedWritingContext>;
  readCreationTarget?: (ctx:RequestContext,target:WorkCreationTarget)=>Promise<WorkCreationTarget>;
  readEditorTarget?: (ctx:RequestContext,target:WorkEditorTarget)=>Promise<WorkEditorTarget>;
  workbenchHost?: ChatProductionCompositionDeps["workbenchHost"];
  resolveRedfoxCredential: ReturnType<typeof createIntegrationCredentials>["resolve"];
  resolveEveryInfraCredential: ReturnType<typeof createIntegrationCredentials>["resolveEveryInfra"];
  readCurrentScript?: (ctx:RequestContext,projectId:string,signal?:AbortSignal)=>Promise<{projectId:string;artifactId:string;currentVersionId:string;contentHash:string;fullText:string}|null>;
  durable: ReturnType<typeof createChatProductionRuntime>;
  localCodexStatus?:ReturnType<typeof createLocalCodexStatusService>["read"];
  ai: AiService;
  // [T-513] 每轮对话在服务端按当前 user/account 解析不可变 Effective Skill。
  // route 只传受控的 official skill id，不接收客户端自带 prompt/policy。
  resolveEffectiveSkillSnapshot: (
    ctx: RequestContext,
    requiredSkillIds: readonly string[],
  ) => Promise<EffectiveSkillSnapshotV1>;
  /** 同步非 ai_task 入口的唯一 account-scoped Skill 执行门。 */
  runWithEffectiveSkills: <T>(
    ctx: RequestContext,
    requiredSkillIds: readonly string[],
    execute: () => Promise<T>,
  ) => Promise<T>;
  runKnowledgeGeneration:ReturnType<typeof createKnowledgeGenerationService>["runKnowledgeGeneration"];
  resolveModelSpec: (
    ctx: RequestContext,
    capability: string,
    owner?:{aiTaskId:string;mode?:ModelRouteMode},
  ) => Promise<import("@creatoros/ai-worker").ModelSpec>;
  /** [T-652] Copilot 生成定位卡前读取最新前采真值，避免旧 revision 候选。 */
  getPositioningDiscovery: (
    ctx: RequestContext,
    sessionId: string,
  ) => Promise<PositioningDiscoverySessionResource>;
  /**
   * [T-716] 局部改稿可信锚点。浏览器只负责表达“用户点了哪一段”，服务端在每次发送前
   * 重新读取 artifact.currentVersionId 与当前版本正文，避免恢复/保存后继续拿旧快照改稿。
   */
  resolveCurrentScriptSelection?: (
    ctx: RequestContext,
    input: {
      artifactId: string;
      versionId?: string;
      sectionId: string;
      sectionIndex?: number;
      excerpt: string;
    },
  ) => Promise<{
    artifactId: string;
    versionId: string;
    sectionId: string;
    originalText: string;
    matchStrategy: "id" | "text" | "position" | "whole_text";
  } | null>;
  /**
   * Copilot 附件读取门：先经 asset user+account 归属校验，再取 current file 与字节。
   * 路由只在单次模型调用内消费 bytes；消息持久化只保存 assetId。
   */
  readChatAttachment?: (
    ctx: RequestContext,
    assetId: string,
  ) => Promise<{
    assetId: string;
    name: string;
    assetType: string;
    mimeType: string;
    fileSize: number;
    extractedText: string | null;
    bytes: Uint8Array;
  }>;
  assistantSystem?:Awaited<ReturnType<typeof createAssistantSystemRoot>>["preparation"];
  context: ChatContextDeps;
  // 只读 context 工具(context.projects / context.knowledge / context.materials)的真数据读端口。
  // 与 `context`(CreativeContext facet reader,进 system 的记忆)不同:这些是「用户问才实时拉」的
  // 按需读,由 chat-runner 的对应工具 execute 调用。全部 user-scoped(绑到 projects repo / knowledge
  // service / assets service 的 ctx.userId 读)。
  contextReaders: ChatContextReaders;
  // [T-084a] 联网检索端口(gatherMaterials 前置检索用)。probeSearchConfigured 探测 web.search
  // 是否已配(honestyBlock 第 6 条 + 工具动态描述);searchWeb 真执行检索(未配/失败抛错,
  // chat-runner catch 成 model_memory 降级)。
  probeSearchConfigured: (ctx: RequestContext) => Promise<boolean>;
  searchWeb: (
    ctx: RequestContext,
    query: string,
    opts?: { count?: number },
  ) => Promise<
    Array<{
      title: string;
      url: string;
      snippet: string;
      publishedAt?: string;
      siteName?: string;
    }>
  >;
  // [T-084b] material.screenshot 端口 —— captureUrl(真无头浏览器截图公开页)→
  // assetsService.createGeneratedAsset(落字节 + 建 asset,带 sourceUrl 存证)→ 换签名预览 URL。
  // 失败(打不开/HTTP/登录墙)抛错,chat-runner 工具 execute 接住转人话。
  // [T-239c] input.signal(additive):用户中断本轮 → Playwright 导航/截图提前退出,不空烧。
  captureScreenshot: (
    ctx: RequestContext,
    input: { url: string; fullPage?: boolean; signal?: AbortSignal },
  ) => Promise<{
    assetId: string;
    name: string;
    previewUrl: string | null;
    sourceUrl: string;
  }>;
  // [T-217b/c] web.read 端口 —— 带 .auth/web 登录态读正文全文 → createGeneratedAsset 落**逐字稿
  //   文本素材**(assetType document,pending 走 T-219 确认门,带 sourceUrl 存证)。无会话/过期 →
  //   返回 { needLogin:true, domain }(编导据此引导「去保管库登录」,不落库、不截登录页)。
  // [T-239c] input.signal(additive):用户中断本轮 → 带登录态浏览器导航/抽取提前退出。
  readWebUrl: (
    ctx: RequestContext,
    input: { url: string; signal?: AbortSignal; refresh?: boolean },
  ) => Promise<
    | {
        needLogin: false;
        assetId: string;
        name: string;
        previewUrl: string | null;
        sourceUrl: string;
        title: string;
        excerpt: string;
        extractor: string;
        /** [T-237] 抽到的对话轮次数(非对话页 null)—— 编导如实转述,不猜「分享页本来就短」。 */
        turnCount?: number | null;
        /** [T-237] 抽取诊断人话(如「抽到 12 轮对话(SSR 全量)」);非对话页 null。 */
        extraction?: string | null;
        /** [T-251] 正文全文(未截断)—— 工具 execute 侧按窗返回给模型(默认/封顶 12k)。 */
        fullText?: string | null;
        /** [T-251] true = 命中已落库的同 URL document asset(未重新抓取,读的是已存全文)。 */
        fromCache?: boolean;
      }
    | { needLogin: true; domain: string }
    // [T-390] HTTP 被拒(403 反爬/404 下架/5xx)→ 多路搜索找到的替代来源候选(可为空,诚实);
    //   message 已是人话(含未登录时的保管库引导),编导据 alternates 挑一条再 web.read。
    | {
        blocked: true;
        status: number | null;
        message: string;
        alternates: Array<{ title: string; url: string; snippet: string }>;
      }
  >;
  // [T-386] 后台任务状态真值端口 —— 每轮对话前查该账号近期任务的库内真实状态(aiService.listTasks
  //   最小投影),装配层渲「后台任务状态真值」块,治「凭记忆断言任务还在跑」的幻觉。
  listRecentTasks: (ctx: RequestContext) => Promise<
    Array<{
      id: string;
      taskType: string;
      status: string;
      requestedAt: string | Date;
      completedAt?: string | Date | null;
      errorMessage?: string | null;
    }>
  >;
  // [T-253] local.read 端口 —— 读本机文件(任意路径 + 运行时逐次授权)。端口内:路径归一/realpath
  // 穿越防护 → 敏感 denylist 硬拒(无论授权与否)→ 授权表查询(未授权返 needApproval 渲确认卡)→
  // 大小上限 1MB + 二进制拒读 → 文本全文/目录清单。IO 失败抛错(工具 execute 转 error)。
  readLocalFile: (
    ctx: RequestContext,
    input: { path: string; signal?: AbortSignal },
  ) => Promise<
    | { status: "needApproval"; path: string; size: number | null; type: string }
    | { status: "denied"; path: string; reason: string }
    | { status: "file"; path: string; name: string; fullText: string }
    | {
        status: "dir";
        path: string;
        entries: Array<{ name: string; kind: "file" | "dir"; size: number | null }>;
        total: number;
      }
    // [T-262] 文件名搜索兜底两态(精确路径解析不到时按 basename 搜 scoped 目录集):唯一命中 →
    // nameMatch(走既有授权门读真实路径);多命中 → nameCandidates(候选选择态)。
    | {
        status: "nameMatch";
        requestedName: string;
        path: string;
        size: number | null;
        type: string;
      }
    | {
        status: "nameCandidates";
        requestedName: string;
        items: Array<{ path: string; size: number | null; type: string }>;
        truncated: boolean;
      }
  >;
  // [T-263] local.read 授权判定端口(HITL 门用,与执行读取 readLocalFile 拆开)—— 只跑归一/realpath/
  // 敏感/授权表判定,不读内容、不消费一次授权。三态:needApproval(未授权→挂起弹卡)/denied(敏感
  // 硬拒)/granted(已授权或无法判定→放行,execute 时 readLocalFile 再权威处理)。
  decideLocalReadAccess: (
    ctx: RequestContext,
    input: { path: string },
  ) => Promise<
    | { status: "needApproval" }
    | { status: "denied"; reason: string }
    | { status: "granted" }
  >;
  // [T-256a] local.tools 端口 —— 探测系统已装工具(ffmpeg/node/python3/git…)。端口内:白名单过滤
  // (resolveToolsToProbe,非法/非白名单名落 rejected)→ 固定 arg 数组 spawn which/--version(绝不
  // 拼 shell 串)→ parseToolVersion。只读探测,不执行任意命令。返回每个工具 installed/path/version +
  // 缺失安装引导 + rejected 清单。
  detectTools: (
    ctx: RequestContext,
    input: { tools?: string[]; signal?: AbortSignal },
  ) => Promise<{
    tools: Array<{
      name: string;
      installed: boolean;
      path: string | null;
      version: string | null;
      purpose: string;
      installHint: string | null;
    }>;
    rejected: string[];
  }>;
  // [T-256a] local.workspace 端口 —— 列该用户「总是允许该目录」授权过的本地目录根(复用 T-253
  // 授权表 local-read-grants,不新建授权机制)。只读,回目录根数组(空 = 还没授权过)。
  listAuthorizedDirs: (ctx: RequestContext) => Promise<{ dirs: string[] }>;
  // [T-084c] material.generate 端口 —— dispatch 既有 asset.generate task(经 ai transport 的
  // ai.tasks.create,交由持久素材执行入口，旧提交事实沿原对账路径),立即返回 taskId(不阻塞对话回合)。
  dispatchGenerateAsset: (
    ctx: RequestContext,
    input: { kind: "image" | "video"; prompt: string; projectId?: string | null; attemptId?: string;
      referenceAssetId?:string;articleImageAnchor?: {outputId: string; versionId: string; sectionId: string} },
  ) => Promise<{ taskId: string }>;
  // [T-103b] review.script 端口 —— dispatch 既有 script.review ai_task(reviewGateService.triggerReview,
  // 复用 T-086 审核链路 L1 lint + L2 语义审 → 落 script_review_reports),立即返回 taskId。对话审核工具
  // (review.script)据此触发,前端 ChatReviewReportCard 轮询 getTask → 读 getLatestScriptReview 渲报告卡。
  dispatchScriptReview: (
    ctx: RequestContext,
    input: { projectId: string },
  ) => Promise<{ taskId: string }>;
  prepareChatScriptDraftTask: AiService["prepareScriptDraftTaskCommit"];
  wakeChatScriptDraftTask: (ctx:RequestContext,taskId:string)=>Promise<void>;
  prepareChatPublishTask: (ctx:RequestContext,input:{projectId:string;topic?:string;attemptId:string})=>ReturnType<AiService["prepareTaskCommit"]>;
  wakeChatPublishTask: (ctx:RequestContext,taskId:string)=>Promise<void>;
  prepareChatScriptReviewTask: (ctx:RequestContext,input:{projectId:string;attemptId:string})=>ReturnType<AiService["prepareTaskCommit"]>;
  wakeChatScriptReviewTask: (ctx:RequestContext,taskId:string)=>Promise<void>;
  wakeChatCoverTask:(ctx:RequestContext,taskId:string)=>Promise<void>;
  wakeChatResearchTask: (ctx:RequestContext,taskId:string)=>Promise<void>;
  wakeChatPlanningTask: (ctx: RequestContext, taskId: string) => Promise<void>;
  wakeChatMaterialTask: (ctx: RequestContext, taskId: string) => Promise<void>;
  dispatchPlanningThesis: (
    ctx: RequestContext,
    input: { projectId: string; topic?: string; attemptId?: string },
  ) => Promise<{ taskId: string }>;
  // [T-271] cover.generate 端口 —— dispatch 既有 cover.generate ai_task(void runCoverGenerate:结构化
  // 封面方案硬锚 brief/口播稿 → 文案诚实门 → 结构化组装生图 prompt → image.generate 生图),立即返回
  // taskId(不阻塞对话回合)。对话封面工具(cover.generate)据此触发,前端 ChatGenerateCard 轮询 getTask
  // → awaiting_confirmation 渲封面方案 + 封面图候选 → 采纳 confirmTask(既有 asset 采纳门绑进项目)。
  dispatchGenerateCover: (
    ctx: RequestContext,
    input: {
      projectId: string;
      topic?: string;
      referenceAssetId?: string;
      visualRequirements?: string;
    },
  ) => Promise<{ taskId: string }>;
  // 抖音分享走 intelligence 持久父任务；普通建档与明确转写使用不同幂等指纹。
  dispatchDouyinShare: (
    ctx: RequestContext,
    input: { shareInput: string; transcribe: boolean },
  ) => Promise<{ taskId: string; ownerId: string }>;
  // [T-268] script.draft 端口 —— ensure 项目 output_script artifact + dispatch 既有异步 runner
  // runScriptDraft(复活孤儿:整稿分钟级不能 inline 阻塞对话回合),立即返回 taskId。对话整稿工具
  // (script.draft)据此触发,前端 ChatScriptDraftCard 轮询 getTask → awaiting_confirmation 渲整稿
  // 候选 → 采纳 confirmTask(artifact_version append 进 output_script → 稿面编辑器局部刷新读回)。
  dispatchScriptDraft: (
    ctx: RequestContext,
    input: {
      projectId: string;
      attemptId?: string;
      topic?: string;
      angle?: string;
      targetDurationSeconds?: number;
      extraBrief?: string;
      instruction?: string;
      sourceSnapshots?: import("@creatoros/backend/modules/ai-runtime").ScriptDraftSourceSnapshot[];
      draftMode?: "verbatim";
      verbatimSourceRef?: string;
      verbatimSourceText?: string;
      verbatimSourceLength?: number;
      verbatimSourceSha256?: string;
    },
  ) => Promise<{ taskId: string }>;
  prepareVideoEdit: (
    ctx: RequestContext,
    input: {
      projectId: string;
      instruction: string;
      removeBrollAssetIds?: string[];
      replaceBroll?: Array<{ sceneIdx: number; assetId: string }>;
      moveBroll?: Array<{ assetId: string; at: number; durationSec?: number }>;
      removeCardIndexes?: number[];
    },
  ) => Promise<import("@creatoros/backend/modules/ai-runtime").VideoEditToolResult>;
  // [T-350a] publish.package 端口 —— ensure 内容产出挂点(outputId)+ 读整稿正文(空稿诚实门)
  // + dispatch 既有 publish.platform_adapt runner(单平台抖音,platform.adapt 模板已内嵌审核 SOP),
  // 立即返回 taskId。发布物料工具(publish.package)据此触发,前端候选卡轮询 → 采纳物化 Publication。
  dispatchPublishPackage: (
    ctx: RequestContext,
    input: { projectId: string; topic?: string; attemptId?: string },
  ) => Promise<{ taskId: string }>;
  // [T-385] project.transcribe 端口 —— 复用 T-374 projectsWithTranscribe 拦截链(解析该项目
  // platformRef 抖音锚 → ai.tasks.create 排单条 transcribe.douyin → live dispatch 后台跑;
  // 无锚 → ValidationError 人话拒)。对话工具 project.transcribe 据此触发(复盘无稿门的可执行动作)。
  dispatchProjectTranscribe: (
    ctx: RequestContext,
    input: { projectId: string; attemptId?: string },
  ) => Promise<{ taskId: string }>;
}

const globalForPersistence = globalThis as unknown as {
  __creatorosPersistence?: Promise<PersistenceBundle>;
  __creatorosStopExecutionWorker?:()=>Promise<void>;
};

const taskModelAuthorityScope = new TaskModelAuthorityScope();

async function buildPersistence(): Promise<PersistenceBundle> {
  // T-606：所有模型 resolver 共用这一条 server-only authority 读面。configured 时返回渠道
  // opaque JSON；其他三态返回 null，既有本地 DB/env 链才可继续。
  const getChannelModelConfig = async () => {
    const pinnedPayload = taskModelAuthorityScope.currentPayload();
    if (pinnedPayload !== undefined) return pinnedPayload;
    const authority = await readChannelModelAuthority();
    return authority.authority === "channel" ? authority.payload : null;
  };
  // T-645：渠道 graph 只下发“服务与模型”，service Key 永不进入渠道 payload。
  // resolver 通过当前任务钉住的 scopeId（同步请求则读当前验签 authority）从本地加密库取 Key。
  // 绑定函数在 settingsService 装配后赋值；所有调用都发生在 build 完成后的请求/任务期。
  let readStoredChannelModelCredential:
    | ((ctx: RequestContext, scopeId: string, serviceId: string) => Promise<string | null>)
    | null = null;
  const getChannelModelCredential = async (
    ctx: RequestContext,
    serviceId: string,
    store?:Db,
  ): Promise<string | null> => {
    const pinnedScopeId = taskModelAuthorityScope.currentScopeId();
    let scopeId: string | null;
    if (pinnedScopeId !== undefined) {
      scopeId = pinnedScopeId;
    } else {
      const authority = await readChannelModelAuthority();
      scopeId = authority.authority === "channel" ? authority.scopeId : null;
    }
    if (!scopeId) return null;
    if (!readStoredChannelModelCredential) {
      throw new Error("渠道模型凭据存储尚未初始化");
    }
    return store?settingsServiceFor(store).getChannelModelCredential(ctx,scopeId,serviceId):readStoredChannelModelCredential(ctx, scopeId, serviceId);
  };
  const getChannelModelSelection = async (
    ctx: RequestContext,
    capability: string,
    store?:Db,
  ): Promise<string | null> => {
    const pinnedScopeId = taskModelAuthorityScope.currentScopeId();
    const authority = pinnedScopeId === undefined
      ? await readChannelModelAuthority()
      : null;
    const scopeId = pinnedScopeId !== undefined
      ? pinnedScopeId
      : authority?.authority === "channel"
        ? authority.scopeId
        : null;
    if (!scopeId || !readStoredChannelModelCredential) return null;
    const stored = await (store?settingsServiceFor(store).getChannelModelCredential(ctx,scopeId,`__model_selection__:${capability}`):readStoredChannelModelCredential(ctx,scopeId,`__model_selection__:${capability}`));
    if (!stored) return null;
    try {
      const value = JSON.parse(stored) as { id?: unknown };
      return typeof value.id === "string" && value.id.trim() ? value.id.trim() : null;
    } catch {
      // 兼容本功能内测阶段已存的单字符串 option id。
      return stored.trim() || null;
    }
  };
  // 本地优先存储 driver(L0,SPEC §4.1/§7-L0)—— 三态优先级,经 backend 的
  // createConfiguredDb 统一解析:
  //   1. DATABASE_URL    → 真 Postgres(node-postgres;用户当前 docker-PG + 71 作品走这条,不变)。
  //   2. PGLITE_DATA_DIR → file-backed PGlite 落盘(Postgres-WASM 持久化到本地目录)。
  //   3. 内存 PGlite     → 仅 测试/vitest;runtime 无任何配置则本地优先默认落盘(非内存,重启不丢)。
  // 三条都套同一份 drizzle 迁移(0000…),test/runtime schema 一致。dispose 当前进程不
  // 主动调(singleton 跟随进程生命周期),保留以备未来显式 teardown。
  const { db, driver, dispose } = await createConfiguredDb();
  let stopExecutionWorker: (()=>Promise<void>) | undefined;
  let disposeWorkbenchBrowserHost: (()=>Promise<void>) | undefined;
  let disposeCommentDiagnosisHost: (()=>Promise<void>) | undefined;
  let stopWorkbenchArtifactReconciler:(()=>void)|undefined;
  const backgroundControl = new AbortController();
  let stopAutomation: (()=>Promise<void>) | undefined;
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  let sweepInFlight: Promise<unknown> | undefined;
  const stopBackground = async () => {
    backgroundControl.abort();
    if (sweepTimer) clearInterval(sweepTimer);
    sweepTimer = undefined;
    await Promise.all([stopAutomation?.(), sweepInFlight]);
  };
  // [T-365/T-362] 把库的优雅关闭(PGlite client.close() = flush WAL)挂到 global,供
  //   sidecar-lifecycle 在 SIGTERM/孤儿自检退出时调用 —— 防「进程死于写库中途 → WAL 半写
  //   → 下次启动判损坏」(2026-07-16 数据事故根因)。挂 global 是刻意的:instrumentation
  //   不能 import 本模块(会在启动钩子里触发整个 persistence 装配)。
  (globalThis as { __creatorosDisposePersistence?: () => Promise<void> }).__creatorosDisposePersistence =
    createBrowserHostDisposer({browser:hostBrowserShutdownScope,stopWorkers:async()=>{
      stopWorkbenchArtifactReconciler?.();await Promise.all([stopBackground(),stopExecutionWorker?.()]);await disposeWorkbenchBrowserHost?.();await disposeCommentDiagnosisHost?.();
    },disposeDatabase:dispose});

  // [T-363] 重置工作区(T-332 S5 Rust 整目录归档)后的首次启动:把 PRESERVE 清单表
  // (reset-preserve.ts 单一真值:users/sessions/模型配置/skill 定制/激活态…)从最新
  // `db.archived-<ts>` 归档库迁回刚建好的空库。位置刻意在**任何 seed 之前**(下方
  // seedCanonicalUser 是 onConflictDoNothing,迁回的 users 行优先)。语义:
  //   - 仅 file-pglite(桌面/本地落盘)路径;docker-PG 走 reset-db.ts 表级 PRESERVE,无归档;
  //   - 一次性(归档目录内 .preserve-restored.json 标记)+ 幂等(新库非空表跳过);
  //   - 失败诚实:只记日志不阻断启动,资产完整留在归档目录可手工找回(rename 不动字节)。
  if (driver.kind === "file-pglite" && driver.target) {
    try {
      const restoreReport = await restorePreservedUserAssets({
        dataDir: driver.target,
        db,
      });
      if (restoreReport) {
        console.warn(
          `[persistence][T-363] 重置归档迁回${restoreReport.ok ? "完成" : "部分失败(下次启动重试)"}:` +
            restoreReport.tables
              .map((t) => `${t.table}=${t.status}${t.rows ? `(${t.rows})` : ""}`)
              .join(", "),
        );
      }
    } catch (err) {
      // restorePreservedUserAssets 自身不 throw;此兜底只防未知装配错误拖垮启动。
      console.error("[persistence][T-363] 迁回流程异常(不阻断启动):", err);
    }
  }

  // [T-136 §D 切片 c] 抖音登录态**按号分目录**:`.auth/douyin/<accountId>`(每号独立
  //   persistent context / sessionid,互不顶号)。accountId 为 null(单号 / 未选号 / 存量)→
  //   确定回退目录 `_default`(兼容旧单号,不破)。base 走 env(CREATOROS_DOUYIN_AUTH_DIR)或
  //   默认项目内 `.auth/douyin`(cookie 只在本机、不入 Git)。douyinFetch 端口 + 采集器共用。
  const douyinAuthDirBase =
    process.env.CREATOROS_DOUYIN_AUTH_DIR ??
    nodePath.join(process.cwd(), ".auth", "douyin");
  const webAuthDirBase =
    process.env.CREATOROS_WEB_AUTH_DIR ??
    nodePath.join(process.cwd(), ".auth", "web");
  const platformProfileRoot=nodePath.join(nodePath.dirname(webAuthDirBase),"platforms");
  const profileAuthority=createBrowserProfileAuthority(db,douyinAuthDirBase,{localPlatformRoot:platformProfileRoot});
  const hostProfileLifecycle=createHostBrowserProfileLifecycle(db,{resolveProfile:profileAuthority.resolveProfile,recovery:createDesktopHostProcessRecovery()});
  configureHostBrowserProfileLifecycle(hostProfileLifecycle.acquire,profileAuthority.resolveProfile);
  const douyinAuthDirFor = async (accountId?: string | null, signal?: AbortSignal,userId?:string): Promise<string> => {
    if(!accountId){
      if(!userId)throw new Error("旧登录目录缺少当前用户授权");
      return (await profileAuthority.authorizeTemporary(userId,"_default")).authDir;
    }
    const identity=await resolveDouyinProfileIdentity(douyinAuthDirBase,accountId,signal);
    if(userId && (await profileAuthority.resolveProfile(identity.authDir,signal)).userId!==userId)throw new Error("登录目录与当前用户不符");
    return identity.authDir;
  };
  const ownedStagingDir=async(stagingKey:string,userId:string)=>{
    const dir=douyinStagingDirFor(douyinAuthDirBase,stagingKey),identity=await profileAuthority.resolveProfile(dir);
    if(identity.userId!==userId)throw new Error("临时登录目录与当前用户不符");
    return identity.authDir;
  };

  // [T-217a] Web Session Vault 登录态**按域名分目录**:`.auth/web/<domain>/`(每站独立持久
  //   profile,与 `.auth/douyin/<accountId>` 并列、与用户日常浏览器隔离)。base 走 env
  //   (CREATOROS_WEB_AUTH_DIR,lib.rs 注 appDataDir 顶层跨版本持久,复用 T-205 注入机制)或
  //   默认项目内 `.auth/web`(cookie 只在本机、不入 Git —— `.auth/` 已在 .gitignore)。per-user
  //   全局归属(ChatGPT/知乎登录与抖音号无关),不按 accountId 分。

  // [B-01] domain → 目录路径的纵深防御(FS 边界二次校验,不信任任何上游):
  //   ① 白名单校验(assertSafeWebDomain 拒 `..`/分隔符/编码分隔符/绝对路径/非法字符);
  //   ② containment:path.resolve 后必须严格位于 webAuthDirBase 之内(path.relative 非空、
  //      不以 `..` 开头、非绝对)——挡任何绕过白名单的解析逃逸。任一不过 → 抛 WebDomainError。
  // symlink 逃逸复查(realpath,防御③)在真删除处(removeSession)做,详见下方。
  const webAuthDirFor = (domain: string): string => {
    const safe = assertSafeWebDomain(domain);
    const resolved = nodePath.resolve(webAuthDirBase, safe);
    const rel = nodePath.relative(webAuthDirBase, resolved);
    if (!rel || rel.startsWith("..") || nodePath.isAbsolute(rel)) {
      throw new WebDomainError(
        `域名解析越出登录态保管库根,已拒绝:${JSON.stringify(domain)}`,
      );
    }
    return resolved;
  };

  // Deterministic clock/ids keep the seeded dataset reproducible (visual/test
  // parity); new creates get collision-free ids distinct from the slug seeds.
  // `createSeq` lives at build scope (NOT per-request) so ids stay stable across
  // the many per-ctx repos the factory mints below.
  // Real persistent DB: the deterministic counter RESETS each process but rows
  // PERSIST, so generated ids + timestamps must be PROCESS-UNIQUE — otherwise runtime
  // creates (register user / login session / new project / activity…) collide on PK
  // across restarts (the `duplicate key … _pkey` bug). Seeds use explicit slug ids +
  // fixture timestamps, so seed idempotency is unaffected. L0:**file-backed PGlite
  // 也持久**(落盘),所以它和 postgres 同样要 process-unique ids;只有 内存 PGlite
  // (测试/vitest)保留确定性 `p` base + FIXED_NOW 以复现。
  const persistent = driver.kind !== "memory-pglite";
  const idBase = persistent ? globalThis.crypto.randomUUID().slice(0, 8) : "p";
  let createSeq = 0;
  const deps = {
    now: persistent ? () => new Date().toISOString() : () => "2026-06-13T02:00:00.000Z",
    nextId: (prefix: string) => `${prefix}-${idBase}-${++createSeq}`,
  };
  // Identity 是排期三个表面的唯一时区来源；组合根提前构造同一个 service，
  // 后续 calendar/dashboard/settings 全部复用，避免各自猜浏览器或本机时区。
  const identityRepo = createIdentityRepository(db, deps);
  const identity = createIdentityService(identityRepo, deps);
  const localUser = await ensureLocalUser(identityRepo, deps);
  const observabilityCtx:RequestContext={userId:localUser.id,requestId:"observability-host",source:"ingestion"};
  let observabilityHost:ReturnType<typeof createObservabilityHost>|undefined;
  const observability=createObservabilityCollector(db,{
    now:deps.now,uploadAvailable:()=>Boolean(process.env.CREATOROS_LOG_DIR),
    onRevoke:()=>observabilityHost?.pause(),
    logSessionId:()=>process.env.CREATOROS_LOG_DIR?activeEncryptedLogSession(process.env.CREATOROS_LOG_DIR):Promise.resolve(null),
    // Rust原stderr tee先脱敏再以原公钥封帧；服务器不存明文异常副本。
    writeEncryptedContext:event=>console.error(`[observability-exception] ${JSON.stringify(event)}`),
  });
  const observabilityLedger=createObservabilityTaskLedger(db,observability);
  const observabilityObserver=registerPersistentTaskObserver(db,{observeAttempt:async event=>{observabilityHost?.pause();await observabilityLedger.observeAttempt(event);},observeSettlement:observabilityLedger.observeSettlement});
  (globalThis as {__creatorosCaptureException?:(event:unknown)=>void}).__creatorosCaptureException=event=>{
    void observability.recordException(observabilityCtx,event).catch(()=>{});
  };


  // T-147 P2 本地加密 —— 解析 master key(桌面 keychain via env `CREATOROS_MASTER_KEY`
  // 由 Rust keyring 注入 / web-dev 降级)。[T-370a] 前移到此(原在 settings 装配处):
  // browser_sessions(web 登录态密文)与 settings(模型 key)共用同一把 key/同一 crypto。
  const { key: masterKey, degraded: masterKeyDegraded } = resolveMasterKey(
    process.env,
  );
  const cliInvocations = createCliInvocationService({
    db,
    masterKey,
    now: deps.now,
    nextId: deps.nextId,
  });
  if (masterKeyDegraded) {
    console.warn(
      "[persistence] 模型密钥本地加密使用降级 master key(未取到 keychain key)。" +
        "桌面端应由 Tauri keyring 注入 CREATOROS_MASTER_KEY;此降级安全性弱于 keychain。",
    );
  }
  // [T-370a] 浏览器登录态系统化:web 域 storageState 加密单一真值(host 内部 service,
  // 无契约 op —— web-session 保管库 / browser-pool 经端口闭包用它,不暴露 API)。
  // gate F-3:service 内 master-key 不可用/加密失败 → 抛人话错拒存,绝不明文落库。
  const browserSessionsService: BrowserSessionsService =
    createBrowserSessionsService({ db, now: deps.now, nextId: deps.nextId, masterKey });
  const webDirectories = createWebSessionDirectories(webAuthDirBase, localUser.id);
  const webSessionKey = (ctx: RequestContext, domain: string) => JSON.stringify([ctx.userId, domain]);
  const enqueueWebSession = createWebSessionMaintenance();
  type RetryWebClose = () => Promise<void>;
  const pendingWebCloses = new Map<string, {close: RetryWebClose; windowId?: string}>();
  const pendingWebLogins = new Map<string, {
    handle: WebLoginHandle; timer: ReturnType<typeof setTimeout>; windowId: string;
  }>();
  const staleWindow = () => Object.assign(new Error("登录窗口已关闭或已被替换，请重新打开登录窗口。"), {
    code: "WEB_LOGIN_WINDOW_STALE",
  });
  const withWebSessionMaintenance = <T>(
    ctx: RequestContext,
    domain: string,
    run: (onClosePending: (retry: RetryWebClose, completion?: Promise<void>, windowId?: string) => void) => Promise<T>,
    options?: MaintenanceOptions & {expectedWindow?: string},
  ) => {
    const key = webSessionKey(ctx, domain);
    return enqueueWebSession(key, async () => {
      // 取锁后再核对窗口。旧页面和迟到的到期回调都不能为新窗口补关。
      const expected = options?.expectedWindow;
      const retry = pendingWebCloses.get(key);
      if (retry) {
        if (expected !== undefined && retry.windowId !== expected) throw staleWindow();
        await retry.close();
        pendingWebCloses.delete(key);
      }
      // 确认或取消已取走原 handle 时只允许补关，不能重放保存或改写登录徽标。
      if (expected !== undefined) {
        const pending = pendingWebLogins.get(key);
        if (pending?.windowId !== expected) throw staleWindow();
        if (pending.handle.isClosed()) {
          disposePendingLogin(key);
          throw staleWindow();
        }
      }
      return run((close, completion, windowId) => {
        const entry = {close, windowId};
        pendingWebCloses.set(key, entry);
        // 只有同一窗口后来确实关闭才释放引用，迟到回执不能删除新窗口的补关能力。
        void completion?.then(() => {
          if (pendingWebCloses.get(key) === entry) pendingWebCloses.delete(key);
        }, () => {});
      });
    }, options);
  };
  const readOrMigrateWebState = async (
    ctx: RequestContext,
    domain: string,
  ): Promise<string | null> => {
    const lookup = webSessionLookupDomains(domain);
    for (const key of lookup) {
      const state = await browserSessionsService.getState(ctx, key);
      if (!state) continue;
      if (key !== lookup[0]) {
        // T-488 存量惰性迁移：旧版可能把短链 state 存到 v.douyin.com。
        // 先成功读密文再复制到 canonical key；旧记录保留，避免破坏性清理。
        const migrated = await browserSessionsService
          .saveStateVersioned(ctx, lookup[0]!, state, null)
          .catch(() => null);
        if (migrated && !migrated.saved) return browserSessionsService.getState(ctx, lookup[0]!);
      }
      return state;
    }
    return null;
  };

  const getWebSessionState = (ctx: RequestContext, domain: string) => {
    const keys = webSessionLookupDomains(domain);
    return keys.length === 1
      ? browserSessionsService.getState(ctx, keys[0]!)
      : withWebSessionMaintenance(ctx, keys[0]!, () => readOrMigrateWebState(ctx, domain));
  };

  // ── T-038b 抖音采集限流网关(单例接线,SPEC §4.1/§4.4)────────────────────────────
  // 一个 module 单例 DouyinRequestGateway(per-channel 串行 + 最小间隔 + jitter + 指数退避 +
  // [gate-F3] readyPromise barrier 从 douyin_throttle_state 恢复 cooldown)。所有对外抖音请求
  // 的插装点(collectors + runTranscribe 的 fetchDouyin*)经它 acquire/report。**注真 PGlite
  // store(与 scheduled_job / job_run 同一个 db 句柄)做持久层**([gate-F2])。gateway 经 DI
  // 注入 douyin-cdp 调用点(下方 host 绑定),douyin-cdp 内部不硬 import 单例(否则单测真等 9s)。
  // 具体类(非窄接口 DouyinChannelGate)—— 下游注入点仍只吃窄接口(acquire/report),但
  // T-038c 可观测要读它的 getChannelStatus,故此处持具体类型。
  const douyinGateway: DouyinRequestGateway = new DouyinRequestGateway({
    config: resolveDouyinThrottleConfig(),
    port: createPgliteThrottleStatePort(db),
    now: () => Date.now(),
    // 真 sleep(setTimeout);gateway 用它落 cooldown/间隔等待(测试侧另注假 sleep,此处 runtime 真等)。
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  });

  // T-038c 采集限流可观测读端口:绑到 gateway 单例的 getChannelStatus(读内存镜像,同步)。
  // 遍历两个 channel 组装 contract 的 throttle-status 快照,供 ingestion.douyin.throttleStatus
  // 只读 op 返给自动化。纯读、无副作用、不落表。
  const DOUYIN_CHANNELS: DouyinChannel[] = ["creator-center", "iesdouyin"];
  const readDouyinThrottleStatus = () => ({
    channels: DOUYIN_CHANNELS.map((channel) => {
      const s = douyinGateway.getChannelStatus(channel);
      return {
        channel,
        cooldownActive: s.cooldownActive,
        cooldownEtaMs: s.cooldownEtaMs,
        consecutiveThrottles: s.consecutiveThrottles,
        lastRequestAt: s.lastRequestAt,
      };
    }),
  });

  // Projects (module 05): one user-scoped repository over the shared db (every
  // query filters eq(userId, ctx.userId) / ownership-checks via the parent). The
  // transport mints a per-ctx service so the §12 state machines run under the
  // caller; the repo is shared (it takes ctx per-call, not at construction).
  const projectsRepo = createProjectRepository(db);
  // §15/§16 内容门禁的只读数据源 holder。projectsService 先于它依赖的 peer service
  // (artifacts / production / publishing / reviews)在本文件下方创建,所以 gate 的
  // reader 用一个可变 holder 后置绑定:此处先传空 holder 构造 service,等所有 peer
  // service 建好后再填 stageGateReadersRef.current(见本文件末尾的「gate readers
  // 后置绑定」)。绑定前 gate 所有项「无数据源」→ 诚实跳过 → gate 恒过(不破坏任何
  // 在 service 构造后、绑定前发生的调用)。
  const stageGateReadersRef: StageGateReadersRef = { current: null };
  // A stable service handle (deterministic deps) reused both by the per-ctx
  // transport factory AND by the Production module's completeExport fan-out
  // (setPrimaryOutputAsset → patchOutput, which also appends the activity). The
  // service is stateless per call (it takes ctx per method), so one instance is
  // safe across requests.
  const projectsService = createProjectsService(
    projectsRepo,
    {...deps,assertPrimaryAssetOwned:(ctx,assetId)=>assetsService.getAsset(ctx,assetId)},
    stageGateReadersRef,
  );
  const projectPreparationRef:{current:ReturnType<typeof createProjectPreparationApplication>['preparation']|undefined}={current:undefined};
  const requireProjectPreparation=()=>{if(!projectPreparationRef.current)throw new Error('项目准备服务未装配');return projectPreparationRef.current;};
  const entitySearchProjection=createEntitySearchProjection({upsertDocument:(...args)=>searchService.upsertDocument(...args),removeDocument:(...args)=>searchService.removeDocument(...args)});
  const projectIntake = createProjectIntakeApplication(db, deps,{preparation:{reserve:(c,input,tx)=>requireProjectPreparation().reserve(c,input,tx)},indexProject:entitySearchProjection.project});
  const projectsBaseTransport = createProjectsTransport(() => ({
    intake: projectIntake,
    preparation:{get:(c,id)=>requireProjectPreparation().get(c,id),start:(c,id,input)=>requireProjectPreparation().start(c,id,input),provideTranscript:(c,id,input)=>requireProjectPreparation().provideTranscript(c,id,input),acceptCandidate:(c,id,candidate,input)=>requireProjectPreparation().acceptCandidate(c,id,candidate,input)},
    service: projectsService,
    repo: projectsRepo,
    createArticleOutput: (ctx, projectId, input) => articlesService.createOutput(ctx, projectId, input),
    createGraphicPostOutput: (ctx, projectId, input) => graphicPostsService.createOutput(ctx, projectId, input),
  }));
  // 所有 intake 来源的创建在 application 提交后投影；直接编辑仍在响应前同步索引。
  // 这里只装配拥有者读取与后端投影端口，不在页面宿主复制业务投影规则。
  const indexProjectBestEffort = async (
    ctx: RequestContext,
    data: {
      id?: string;
      title?: string;
      currentStage?: string;
      progressPct?: number;
      brief?: string;
    },
  ): Promise<void> => {
    if (!data.id) return;
    try {
      await entitySearchProjection.project(ctx,await projectsService.getProject(ctx,data.id));
    } catch (err) {
      console.warn("[project-index] 索引失败(业务真值不受影响):", err);
    }
  };
  const projects: Transport = {
    async request(endpoint, input, ctx) {
      const result = await projectsBaseTransport.request(endpoint, input, ctx);
      if (ctx) {
        if (
          endpoint.id === "projects.patch" ||
          endpoint.id === "projects.archive" ||
          endpoint.id === "projects.stage.transition"
        ) {
          const data = (result as { data?: unknown }).data as
            | {
                id?: string;
                title?: string;
                currentStage?: string;
                progressPct?: number;
                brief?: string;
              }
            | undefined;
          if (data) await indexProjectBestEffort(ctx, data);
        } else if (endpoint.id === "projects.delete") {
          const data = (result as { data?: unknown }).data as
            | { id?: string }
            | undefined;
          if (data?.id) {
            try {
              await searchService.removeDocument(ctx, "project", data.id);
            } catch (err) {
              console.warn("[project-index] 删除索引失败:", err);
            }
          }
        }
      }
      return result;
    },
  };

  // Taxonomy (module 04): one repository over the shared db; its transport mints
  // a per-ctx service so every tag/entity_tag query is scoped to `ctx.userId`.
  // Ids/clock share the deterministic `deps` (createSeq above keeps tag ids
  // collision-free across requests).
  const taxonomyRepo = createTaxonomyRepository(db, deps);
  const taxonomyAccess = createTaxonomyEntityAccess(db, {
    project: (ctx,id)=>projectsService.getProject(ctx,id),
    artifact: async(ctx,id)=>{const row=await artifactsService.getArtifact(ctx,id);await projectsService.getProject(ctx,row.projectId);return row;},
    asset: (ctx,id)=>assetsService.getAsset(ctx,id),
    knowledge: (ctx,id)=>knowledgeService.getKnowledge(ctx,id),
    learning: (ctx,id)=>learningsService.getLearning(ctx,id),
    publication: (ctx,id)=>publishingService.getPublication(ctx,id),
  });
  const assetTagReadService=createTaxonomyService(taxonomyRepo,{...taxonomyAccess,readableAssetIds:(ctx,ids)=>assetsService.listReadableAssetIds(ctx,ids)});
  const taxonomy = createTaxonomyTransport(() =>
    createTaxonomyService(taxonomyRepo, taxonomyAccess),
  );

  // Notifications (module 01): one repository over the shared db; its transport
  // mints a per-ctx service so every list/read is scoped to `ctx.userId`. The
  // clock comes from the deterministic `deps` (FIXED_NOW) so a markRead stamps a
  // reproducible readAt (visual/test parity).
  const notificationsRepo = createNotificationRepository(db);
  const notifications = createNotificationsTransport(() =>
    createNotificationsService(notificationsRepo, deps),
  );

  const {knowledge,knowledgeService,search,searchService,knowledgeSearchRuntime,repairSeedTitles}=createKnowledgeApplication(db,deps,{
    readDistillSource:(ctx,source,store)=>createKnowledgeDistillSourceService(db).read(ctx,source,store),
    assignDistillTags:async(ctx,knowledgeIds,tagNames)=>{
      if(!tagNames.length)return;
      const service=createTaxonomyService(taxonomyRepo,taxonomyAccess);
      const tags=await service.listTags(ctx,{limit:1000,offset:0}),byName=new Map(tags.map(tag=>[tag.name,tag.id]));
      const ids:string[]=[];
      for(const raw of tagNames){const name=raw.trim();if(!name)continue;let id=byName.get(name);if(!id){try{id=(await service.createTag(ctx,{name,kind:'knowledge-topic'})).id;}catch{const existing=await service.listTags(ctx,{limit:1000,offset:0});id=existing.find(tag=>tag.name===name)?.id;if(!id)throw new Error('知识主题标签暂未同步');}byName.set(name,id);}ids.push(id);}
      for(const knowledgeId of knowledgeIds)await service.assignTags(ctx,{entityType:'knowledge',entityId:knowledgeId,tagIds:[...new Set(ids)]});
    },
    assertAssetReadable:async(c,id)=>{const asset=await assetsService.getAsset(c,id);if(asset.status!=="active")throw new OwnershipError("原文件不可用");return asset;},
    resolveEmbedSpec:async()=>null,
    embedTexts:async()=>{throw new Error('KNOWLEDGE_EMBEDDING_DISABLED');},
  });

  // Assets (module 07): one user-scoped repository over the shared db (the repo
  // takes ctx per-call, not at construction). The service is the SOLE
  // object-storage caller (SPEC §15) — it gets the MockObjectStorage swap-seam
  // adapter (foundation §4; in-memory, deterministic keys). The transport mints a
  // per-ctx service so every list/get/upload/file/trash/restore is scoped to
  // `ctx.userId`; children inherit ownership via the parent asset's gate.
  // Clock/ids share the deterministic `deps`; the mock's nextKey reuses createSeq
  // so storage keys stay collision-free across requests.
  const assetsRepo = createAssetRepository(db, deps);
  const workspaceBlobService=createWorkspaceBlobService(db,deps.now);
  // item B — per-ctx object-storage factory (硬决策 2). AssetsService no longer
  // holds a singleton adapter: each storage-touching method resolves the adapter
  // for the REQUEST's ctx. The choice reads that user's storage_config (via the
  // SettingsService, built below — the factory runs at request time so closing
  // over the later `settingsService` const is TDZ-safe, resolved only when invoked):
  //
  //   backend='s3' AND S3_* env present → createS3ObjectStorage (bytes land in the
  //     bucket via presigned PUT/GET),
  //   else → createLocalFsObjectStorage at resolveStorageRoot(ctx) (bytes land on
  //     local disk under the user's configured media root; the FE PUTs to the
  //     token-gated /api/v1/blob route).
  //
  // When no SettingsService is wired yet (defensive) OR neither backend resolves,
  // fall back to the deterministic in-memory mock (vitest / no-storage env).
  const nextKey = () => `uploads/${deps.nextId("objkey")}`;
  const s3Bucket = process.env.S3_BUCKET;
  const s3Cfg = s3Bucket
    ? {
        endpoint: process.env.S3_ENDPOINT,
        region: process.env.S3_REGION ?? "us-east-1",
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
        bucket: s3Bucket,
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
      }
    : null;
  if (s3Cfg) await ensureBucket(s3Cfg);
  // The in-memory mock (no real backend) — pinned once for the vitest / no-storage
  // path so storage keys stay collision-free.
  const mockStorage = process.env.NODE_ENV === "test" && process.env.CREATOROS_STORAGE !== "local"
    ? createMockObjectStorage({ nextKey }) : null;
  const objectStorageForStore=(store:typeof db):ObjectStorageForCtx=>async (ctx) => {
    // 内存适配器只用于隔离测试；正式上传必须取得真实存储。
    if(mockStorage)return mockStorage;
    const svc = (store===db?settingsService:settingsServiceFor(store)) as SettingsService | undefined;
    if (!svc) throw new Error("存储设置服务未就绪");
    const backend = await svc.resolveStorageBackend(ctx);
    if (backend === "s3" && s3Cfg) {
      return createS3ObjectStorage(s3Cfg, { nextKey });
    }
    const rootPath = await svc.resolveStorageRoot(ctx);
    const blobService = store===db ? workspaceBlobService : createWorkspaceBlobService(store,deps.now);
    return createLocalFsObjectStorage({ rootPath, publicBaseUrl: "/api/v1/blob",scope:ctx,onMint:(key,exp)=>blobService.register(ctx,key,new Date(exp).toISOString()) },{ nextKey });
  };

  const objectStorageForCtx=objectStorageForStore(db);

  // [T-055d SPEC §7.1] 项目目录名:projects/<safe-title>-<id 后 6 位>。safe-title = 去
  // 文件系统非法字符 + 截 24 字;目录名以创建时标题为准(改名不追改,storageKey 即映射)。
  // getProject 走 projects public service(含归属校验;未知/越权 → null 落 inbox)。
  const safeProjectDirTitle = (title: string): string => {
    const cleaned = title
      .replace(/[\/\\:*?"<>|\x00-\x1f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 24)
      .trim();
    return cleaned || "untitled";
  };
  const resolveProjectFolder = async (
    ctx: RequestContext,
    projectId: string,
  ): Promise<string | null> => {
    try {
      const project = await projectsRepo.get(ctx, projectId);
      const suffix = projectId.slice(-6);
      return `projects/${safeProjectDirTitle(project.title)}-${suffix}`;
    } catch {
      return null;
    }
  };
  const webDocumentCache = createWebDocumentCacheService(db, {objectStorageForCtx});
  const assetsService = createAssetsService(assetsRepo, objectStorageForCtx, {
    ...deps,
    resolveProjectFolder,
    onAssetChanged:entitySearchProjection.asset,
  });
  // [T-055d SPEC §7.2] Finder/下载 route 的最小运行时面:assetId → 归属校验 + 当前
  // file 的 storageKey(相对 media root);projectId → 项目目录相对路径。
  const localFileRuntime = {
    assetStorageKey: async (
      ctx: RequestContext,
      assetId: string,
    ): Promise<string | null> => {
      const asset = await assetsService.getAsset(ctx, assetId); // OwnershipError → 上抛
      // 文件读取沿用刚验证的工作区，空组与共享引用不要求制造平台账号。
      const files = await assetsRepo.listAssetFiles(
        ctx.userId,
        assetId,
        workspaceKey(ctx),
      );
      const current =
        files.find((f) => f.id === (asset as { currentFileId?: string | null }).currentFileId) ??
        files[files.length - 1] ??
        null;
      return current?.storageKey ?? null;
    },
    projectFolder: resolveProjectFolder,
  };
  // [T-217a] Web Session Vault runtime —— 本机按用户和域名隔离，文件系统 + sidecar
  //   浏览器能力:list/remove 是 `.auth/web/` 目录读写(不起浏览器);login 有头弹窗、status
  //   headless 探针(泛化 douyin-cdp 登录/探针)。`/api/web-session` route 据此提供管理面板。
  // [T-221] 开窗、确认、取消与移除使用同一用户与域名键，避免跨请求关错窗口或移除后写回。
  //   兜底:15min 未确认自动 cancel(防用户关标签页后遗留独立 Chromium 进程)。
  const disposePendingLogin = (key: string): WebLoginHandle | null => {
    const entry = pendingWebLogins.get(key);
    if (!entry) return null;
    clearTimeout(entry.timer);
    pendingWebLogins.delete(key);
    return entry.handle;
  };
  const webSessionRuntime = {
    listSessions: async (
      ctx: RequestContext,
    ): Promise<Array<{ domain: string; lastLoginAt: string | null }>> => {
      const { readdir, lstat, rm } = await import("node:fs/promises");
      // [T-370a] DB 加密记录是单一真值(惰性迁移会归档旧目录 → 只看目录会漏)∪ 旧 profile
      //   目录(未迁移存量仍可见)。同域取 DB updatedAt 优先。
      const byDomain = new Map<string, string | null>();
      const listedDomain = (domain: string) => {
        if (!isSafeWebDomain(domain)) return;
        try {
          // 链接可能归入主域，但保管库只能管理回查和移除共同覆盖的实际键。
          const lookup = webSessionLookupDomains(domain);
          return lookup.includes(domain) ? lookup[0] : undefined;
        } catch {
          // 个别旧档案名虽符合字符白名单，仍无法被 URL 解析为主机名。
          return;
        }
      };
      const dbRows = await browserSessionsService.listDomains(ctx).catch(() => {
        // 读取失败不代表用户没有登录，不能让旧档案或空列表覆盖完整的站点记录。
        throw new Error("暂时无法读取网站列表，请重新加载。");
      });
      // [T-378] DB 侧同样过滤脏行(增殖 bug 曾把 `x.migrated-<ts>` 当域名写进 browser_sessions;
      //   迁移 0048 删存量,这里兜底防旧库/慢迁移把归档名再列给设置页 → 再触发探针增殖)。
      for (const r of dbRows) {
        const canonical = listedDomain(r.domain);
        if (!canonical) continue;
        const previous = byDomain.get(canonical);
        if (!previous || r.updatedAt > previous) {
          byDomain.set(canonical, r.updatedAt);
        }
      }
      const root = await webDirectories.root(ctx.userId);
      let entries: string[] = [];
      try {
        entries = await readdir(root);
      } catch {
        entries = []; // 目录不存在(还没登录过任何站)→ 只看 DB(诚实,不报错)
      }
      for (const domain of entries) {
        if (domain.startsWith(".")) continue; // 跳过隐藏项(.DS_Store 等)
        // [T-378] 嵌套归档目录(`x.migrated-a.migrated-b` = 增殖 bug 产物,归档的归档无价值)
        //   顺手 best-effort 删;一层归档(`x.migrated-a`)保留 —— 可能还有未迁移的登录态。
        //   entry 是 readdir basename(无路径分隔符),join 不会越出 base。
        if (isNestedArchivedWebProfileName(domain)) {
          void rm(nodePath.join(root, domain), {
            recursive: true,
            force: true,
          }).catch(() => {});
          continue;
        }
        // [B-01] 白名单预检:磁盘上不合规的遗留目录名(旧版本产物/用户手放/归档后缀)跳过,
        //   不让 webAuthDirFor 的硬校验抛错炸穿整个列表(列表是读操作,宜宽容)。
        const key = domain.toLowerCase();
        const canonical = listedDomain(key);
        if (!canonical || byDomain.has(canonical)) continue; // DB 已有 → 以 DB 为准
        try {
          // 大小写不同的旧目录只在该卷和档案守卫确实允许以规范键访问时展示。
          if (key !== domain) {
            const [profile] = await webDirectories.profiles(ctx.userId, [key]);
            if (!profile?.exists) continue;
          }
          const s = await lstat(nodePath.join(root, key));
          if (!s.isDirectory()) continue;
          byDomain.set(canonical, s.mtime.toISOString()); // profile 目录 mtime ≈ 上次登录/使用时间
        } catch {
          continue;
        }
      }
      return [...byDomain.entries()]
        .map(([domain, lastLoginAt]) => ({ domain, lastLoginAt }))
        .sort((a, b) => (b.lastLoginAt ?? "").localeCompare(a.lastLoginAt ?? ""));
    },
    // [T-221] 开窗即返(不阻塞、不赌 cookie 自动关):弹独立 Chromium 让用户自己登,返回 pending;
    //   登好由用户在 vault 卡点「我登好了」→ confirmSession 才关窗持久化。重复登同一域先关旧窗。
    // [T-370a] saveState 端口在开窗时绑 ctx —— confirm 关窗前 storageState 回写 DB(单一真值)。
    loginSession: async (
      ctx: RequestContext,
      url: string,
    ): Promise<{ domain: string; pending: boolean; windowId: string }> => {
      const domain = webDomainFromUrl(url); // 非法 URL → 抛,route 转 400
      webAuthDirFor(domain);
      return withWebSessionMaintenance(ctx, domain, async onClosePending => {
        const key = webSessionKey(ctx, domain);
        const [profile] = await webDirectories.profiles(ctx.userId, [domain]);
        await disposePendingLogin(key)?.cancel();
        const windowId = globalThis.crypto.randomUUID();
        const handle = await openWebLoginWindow(
          {authDir: profile!.authDir, url, domain},
          {
            onClosePending: (close, completion) => onClosePending(close, completion, windowId),
            saveState: (d, stateJson) => browserSessionsService.saveState(ctx, d, stateJson),
          },
        );
        const timer = setTimeout(() => {
          void withWebSessionMaintenance(ctx, domain, async () => {
            // 已进入事件队列的旧定时器不能收走后续新开的窗口。
            if (pendingWebLogins.get(key)?.handle === handle) await disposePendingLogin(key)?.cancel();
          }, {cleanup:true, expectedWindow:windowId}).catch(() => {});
        }, 15 * 60 * 1000);
        pendingWebLogins.set(key, { handle, timer, windowId });
        return { domain, pending: true, windowId };
      });
    },
    // [T-221] 用户显式「我登好了」:取回该域待确认 handle → confirm(关窗 + 持久化 profile)→ 认可成功。
    //   无待确认窗(过期/已确认)→ 诚实回 loggedIn=false(不假装成功)。
    confirmSession: async (
      domain: string,
      ctx: RequestContext,
      windowId?: string,
    ): Promise<{ domain: string; loggedIn: boolean }> => {
      const raw = domain.trim().toLowerCase().replace(/^www\./, "");
      const d = isSafeWebDomain(raw)
        ? webSessionLookupDomains(raw)[0]!
        : raw;
      return withWebSessionMaintenance(ctx, d, async () => {
        const handle = disposePendingLogin(webSessionKey(ctx, d));
        if (!handle) return { domain: d, loggedIn: false };
        const { loggedIn } = await handle.confirm({requireOpen: windowId !== undefined});
        if (windowId !== undefined && !loggedIn) throw staleWindow();
        return { domain: d, loggedIn };
      }, {expectedWindow:windowId});
    },
    // [T-221] 用户「取消」:取回并关窗,不留登录承诺。无待确认窗 → 幂等回 cancelled=true。
    cancelSession: async (
      domain: string,
      ctx: RequestContext,
      windowId?: string,
    ): Promise<{ domain: string; cancelled: boolean }> => {
      const raw = domain.trim().toLowerCase().replace(/^www\./, "");
      const d = isSafeWebDomain(raw)
        ? webSessionLookupDomains(raw)[0]!
        : raw;
      return withWebSessionMaintenance(ctx, d, async () => {
        await disposePendingLogin(webSessionKey(ctx, d))?.cancel();
        return { domain: d, cancelled: true };
      }, {expectedWindow:windowId});
    },
    sessionStatus: async (
      ctx: RequestContext,
      domain: string,
    ): Promise<{ domain: string; loggedIn: boolean }> => {
      const raw = domain.trim().toLowerCase().replace(/^www\./, "");
      // [T-378] 归档目录名(`x.migrated-<ts>`)被当域名探针 → 直接返未登录,绝不起浏览器/
      //   触发迁移(增殖链的探针侧闸门;route 入口 400 兜一层,这里防别的调用方绕过 route)。
      //   其余非法域名(路径穿越等)仍走下方 webAuthDirFor 白名单硬拒抛 WebDomainError(B-01)。
      if (isArchivedWebProfileName(raw)) {
        return { domain: raw, loggedIn: false };
      }
      webAuthDirFor(raw); // 保留 B-01 的 WebDomainError 分类与路径穿越闸门。
      const d = webSessionLookupDomains(raw)[0]!;
      // [T-370a] DB state 注入回灌探针(§2.5)+ 存量惰性迁移(旧目录导入 DB 后归档)。
      return withWebSessionMaintenance(ctx, d, async onClosePending => {
        // 用户仍在登录。探针不能占住维护队列等待同一窗口关闭，阻断确认或取消。
        if (pendingWebLogins.has(webSessionKey(ctx, d))) return {domain:d, loggedIn:false};
        const profiles = await webDirectories.profiles(ctx.userId, webSessionLookupDomains(d));
        const profile = profiles.find(item => item.exists);
        // 刷新请求到达前可能已经移除。队列内只读一次，禁止空探针重新创建持久目录。
        const stateJson = await readOrMigrateWebState(ctx, d).catch(() => {
          throw new Error("读取网站登录状态失败，请稍后重试。");
        });
        if (!profile && !stateJson) return {domain:d, loggedIn:false};
        const { loggedIn } = await checkWebSessionStatus(
          {
            authDir: (profile ?? profiles[0]!).authDir,
            domain: d,
          },
          {
            onClosePending,
            getState: async () => stateJson,
            saveState: async (dom, stateJson) => {
              const saved = await browserSessionsService.saveStateVersioned(ctx, dom, stateJson, null);
              if (!saved.saved) throw new Error("网站登录已更新，保留旧目录");
            },
          },
        );
        return { domain: d, loggedIn };
      });
    },
    removeSession: async (
      ctx: RequestContext,
      domain: string,
    ): Promise<{ removed: boolean }> => {
      const raw = domain.trim().toLowerCase().replace(/^www\./, "");
      // 防御①②:非法/越界 domain → webAuthDirFor 抛,绝不触碰文件系统。
      let d: string;
      try {
        webAuthDirFor(raw);
        d = webSessionLookupDomains(raw)[0]!;
      } catch {
        return { removed: false };
      }
      return withWebSessionMaintenance(ctx, d, async () => {
        try {
          // 防御③：先核实所有同一登录的目录，拒绝链接到其他用户或网站，避免部分删除。
          const profiles = await webDirectories.profiles(ctx.userId, webSessionLookupDomains(d));
          const pending = disposePendingLogin(webSessionKey(ctx, d));
          await pending?.cancel();
          // 启动超时后仍可能有迟到的窗口。逐一核对所有旧域，再开始删除任一目录。
          const {assertBrowserProfileIdle} = await import("@/server/ingestion/chromium-guard");
          for (const {authDir} of profiles) await assertBrowserProfileIdle(authDir);
          // 旧目录仍存在时不能先删 DB，否则下一次惰性迁移会恢复刚移除的登录。
          const {rm} = await import("node:fs/promises");
          for (const {authDir, exists} of profiles) {
            if (exists) await rm(authDir, {recursive:true, force:true});
          }
          const dbRemoved = await browserSessionsService.removeState(ctx, d);
          return { removed: dbRemoved || profiles.some(item => item.exists) };
        } catch (error) {
          if ((error as {code?:string})?.code === "BROWSER_PROFILE_PATH_INVALID") return {removed:false};
          throw new Error("移除网站登录失败，请稍后重试。");
        }
      });
    },
  };

  // ── [T-370b] web 域读取 profile 池(SPEC §2.3/§3.2)────────────────────────────────
  // `.auth/pool/p1..pN`(N=env CREATOROS_BROWSER_POOL_SIZE 默认 5;目录与 `.auth/web` 同级,
  // 桌面端随 CREATOROS_WEB_AUTH_DIR 落 appDataDir)。启动走 T-369 chromium-guard 的
  // guardedLaunch(**guard 零语义改动,只调用**,gate F-4)+ T-307 统一浏览器选择
  // (channel:"chrome" → 回落打包 chromium),参数对齐 web-reader.realOpenReaderContext。
  // 红线:抖音不进池(douyin-cdp 零改动,§2.1)。
  const browserPoolDir =
    process.env.CREATOROS_BROWSER_POOL_DIR ??
    nodePath.join(nodePath.dirname(webAuthDirBase), "pool");
  const launchPoolMember = async (
    memberDir: string,
  ): Promise<PoolCapableContext> => {
    const { chromium } = await import("@playwright/test");
    const { mkdir } = await import("node:fs/promises");
    const { chromiumSandboxOpts } = await import(
      "@/server/ingestion/chromium-guard"
    );
    const { launchWithBrowser } = await import("@/server/ingestion/douyin-cdp");
    await mkdir(memberDir, { recursive: true });
    const ctx = await launchWithBrowser((sel) =>
      chromium.launchPersistentContext(memberDir, {
        headless: true,
        ...sel,
        ...chromiumSandboxOpts(), // [T-369] 去掉 Playwright 默认 --no-sandbox
        viewport: { width: 1440, height: 900 },
        args: ["--disable-blink-features=AutomationControlled"],
      }),
    );
    return ctx as unknown as PoolCapableContext;
  };
  const browserPool: BrowserPool = createBrowserPool({
    poolDir: browserPoolDir,
    launch: launchPoolMember,
    async guardLaunch(memberDir, start, {signal, skipOccupied}) {
      const id = nodePath.relative(browserPoolDir, memberDir);
      if (!/^p[1-9]\d*$/.test(id)) throw new Error("浏览器池成员目录无效");
      // 使用已解析的实际目录作为守卫键和启动路径，禁止成员链接越界，也禁止池根误配到登录库。
      const {authDir} = await resolveDouyinProfileIdentity(browserPoolDir, id, signal);
      const {realpath} = await import("node:fs/promises");
      const contains = (base: string, target: string) => {
        const relative = nodePath.relative(base, target);
        return !nodePath.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + nodePath.sep);
      };
      for (const root of [webAuthDirBase, douyinAuthDirBase, platformProfileRoot]) {
        const protectedRoot = await realpath(root).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return nodePath.resolve(root);
        });
        if (contains(protectedRoot, authDir) || contains(authDir, protectedRoot)) {
          throw new Error("浏览器池成员与登录目录冲突");
        }
      }
      const {guardedLaunch} = await import("@/server/ingestion/chromium-guard");
      return guardedLaunch(authDir, () => start(authDir), {label: "网页读取浏览器", signal, skipOccupied});
    },
  });

  // [T-370b] 读取路径统一入口:pool.checkout(domain)(域亲和 sticky + DB state 注入),
  // 适配成 web-reader 的 ReaderCapableContext(close = handle.release:storageState 回写 DB
  // → clearCookies → 归还唤醒)。checkout 前若 DB 无该域记录,先走存量惰性迁移(§3.3,
  // 旧 `.auth/web/<domain>` 导入 DB 后归档;失败诚实 → 干净 context 撞登录墙要求重登)。
  const openPooledReaderContext = async (
    ctx: RequestContext,
    domain: string,
    control: { signal?: AbortSignal; deadlineAt?: number } = {},
  ): Promise<{
    pages: () => never[];
    newPage: () => Promise<never>;
    close: () => Promise<void>;
  }> => {
    const lookup = webSessionLookupDomains(domain);
    const canonical = lookup[0]!;
    const read = (key: string) => browserSessionsService.getStateVersioned(ctx, key);
    const saveStateVersioned = (key: string, json: string, expected: string | null) =>
      browserSessionsService.saveStateVersioned(ctx, key, json, expected, undefined, control.signal);
    let firstRead = true;
    const session = {
      userId: ctx.userId,
      saveStateVersioned,
      async getStateVersioned(key: string) {
        const mayMigrate = firstRead;
        firstRead = false;
        const current = await read(key);
        if (!mayMigrate || current.revision !== null || current.stateJson !== null) return current;
        // 仅首次确认缺失时迁移。与移除操作串行，等待期间已登录则直接采用最新记录。
        return withWebSessionMaintenance(ctx, canonical, async onClosePending => {
          control.signal?.throwIfAborted();
          const latest = await read(canonical);
          if (latest.revision !== null || latest.stateJson !== null) return latest;
          const readAfterMigration = async () => {
            const current = await read(canonical);
            // 存量资料仍在但导入失败，匿名读取结果不能抢占缺失的登录记录。
            if (!current.revision) throw new Error("网站登录尚未迁移，本次仅匿名读取");
            return current;
          };
          for (const alias of lookup.slice(1)) {
            const old = await read(alias);
            if (old.revision === null) continue;
            if (!old.stateJson) return old; // 解密失败，不能拿更早的登录替代。
            await saveStateVersioned(canonical, old.stateJson, null);
            return readAfterMigration();
          }
          // 登录窗口在等本人确认，不能取走正在使用的目录或注入未确认的会话。
          if (pendingWebLogins.has(webSessionKey(ctx, canonical))) throw new Error("网站登录尚未确认");
          control.signal?.throwIfAborted();
          const profiles = await webDirectories.profiles(ctx.userId, lookup);
          const profile = profiles.find(item => item.exists);
          if (!profile) return latest;
          control.signal?.throwIfAborted();
          const legacy = await importLegacyProfileState(
            {authDir: profile.authDir, domain: canonical},
            {
              onClosePending,
              async saveState(d, json) {
                const result = await saveStateVersioned(d, json, null);
                if (!result.saved) throw new Error("网站登录已变化，保留旧目录");
              },
            },
          );
          // 导入失败也可能返回目录中的明文，只有登录库再次读到的版本允许注入。
          return legacy ? readAfterMigration() : latest;
        }, control);
      },
    };
    const handle = await browserPool.checkout(canonical, session, control);
    const poolCtx = handle.context as unknown as {
      pages(): never[];
      newPage(): Promise<never>;
    };
    return {
      pages: () => poolCtx.pages(),
      newPage: () => poolCtx.newPage(),
      close: () => handle.release(),
    };
  };
  const resolveFrozenImage=async(c:RequestContext,id:string,fileId?:string,checksum?:string)=>{
    const asset=await assetsService.getAsset(c,id);
    if(asset.assetType!=="image"||asset.status==="deleted")throw new OwnershipError("图片素材不存在");
    const reference=await assetsService.getAssetReference(c,id,fileId);
    if(!reference)throw new AssetConflictError("图片文件暂时无法读取，请检查素材后重试");
    if(checksum&&reference.checksum!==checksum)throw new AssetConflictError("图片文件已变化，请重新选择");
    return {fileId:reference.fileId,checksum:reference.checksum};
  };
  const visualTemplateService=createVisualTemplateService(db,{now:deps.now,assertImageReference:(c,ref)=>resolveFrozenImage(c,ref.assetId,ref.fileId,ref.checksum)});
  const visualTemplates=createVisualTemplateTransport(visualTemplateService),originalAssets=createAssetsTransport(() => assetsService,{readAssetTags:(ctx,ids)=>assetTagReadService.listAssetTagSummaries(ctx,ids)}),visualTemplateIds=new Set<string>(VISUAL_TEMPLATE_OP_IDS);
  const assets:Transport={request:(endpoint,input,ctx)=>visualTemplateIds.has(endpoint.id)?visualTemplates.request(endpoint,input,ctx):originalAssets.request(endpoint,input,ctx)};

  // Artifacts (module 08): the service builds a per-ctx user-scoped repo over the
  // shared db (the repo bakes userId in; the service mints one per request). The
  // transport returns this ONE shared service. createVersion post-commit re-indexes
  // via the Search service (best-effort, never rolls back); evidence-target
  // ownership is validated through the Knowledge/Assets public services
  // (getKnowledge/getAsset throw OwnershipError) — no cross-module repo import.
  // Clock/ids share the deterministic `deps` (createSeq keeps artifact/version ids
  // collision-free across requests).
  const artifactsService = createArtifactsService({
    db,
    now: deps.now,
    nextId: deps.nextId,
    searchUpsert: (ctx, input) => searchService.upsertDocument(ctx, input),
    assertKnowledgeOwned: (ctx, id) => knowledgeService.getKnowledge(ctx, id),
    assertAssetOwned: (ctx, id) => assetsService.getAsset(ctx, id),
    assertProjectOwned:(ctx,projectId)=>projectsService.getProject(ctx,projectId),
    resolveOutputProjectId: (ctx, outputId) =>
      projectsService.getProjectIdByOutput(ctx, outputId),
    // [T-183] 改稿 delta → 品味信号 best-effort seam。Lazy 箭头:`learningsService` 在下方
    // 构造(request 时才求值,TDZ-safe,同 calibration/AI confirm thunk 范式)。用户手改
    // AI 产出的脚本 → 一条 edit_delta candidate learning 进裁决台。
    recordEditDelta: (ctx, input) =>
      learningsService.captureEditDelta(ctx, input),
  });
  const artifacts = createArtifactsTransport(() => artifactsService);
  const transcriptArtifacts = createTranscriptArtifactService({
    db, now: deps.now, nextId: deps.nextId,
    searchUpsert: (ctx, input) => searchService.upsertDocument(ctx, input),
  });

  // Production (module 09): the service builds a per-ctx user-scoped repo over the
  // shared db (the repo bakes userId in; the service mints one per request). The
  // transport returns this ONE shared service. completeExport's cross-module
  // fan-out reaches peers ONLY through their public services (no repo import):
  //   - setPrimaryOutputAsset → projectsService.patchOutput (drives ContentOutput
  //     active→ready primary-asset link AND appends the output activity),
  //   - searchIndexAsset → searchService.upsertDocument (best-effort post-commit).
  // Clock/ids share the deterministic `deps` (createSeq keeps production/segment/
  // export ids collision-free across requests).
  const assertProductionEditorAsset:NonNullable<Parameters<typeof createProductionService>[0]["assertEditorAsset"]>=async (ctx,{projectId,assetId,assetFileId,fileDigest},transaction) => {
      // 事务里的跨模块读取复用同一连接，避免PGlite等待自身事务外的查询。
      // 各模块公开service保留真实归属校验；不打开第二个数据库。
      const scopedAssets=transaction?createAssetsService(createAssetRepository(transaction,deps),objectStorageForStore(transaction),deps):assetsService;
      const scopedLinks=transaction?createMaterialLinksService({db:transaction,...deps,
        assertProjectOwned:(context,id)=>createProjectsService(createProjectRepository(transaction),deps).getProject(context,id),
      }):materialLinksService;
      await scopedAssets.getAsset(ctx,assetId);
      if(assetFileId){await scopedAssets.assertAssetFileOwned(ctx,assetId,assetFileId,false);}
      for(let page=1;;page++) {
        const batch=await scopedLinks.list(ctx,{projectId,page,pageSize:100});
        if(batch.rows.some(link=>link.entityType==="asset" && link.entityId===assetId)){
          if(assetFileId&&fileDigest)await scopedAssets.readMediaFile(ctx,assetId,assetFileId,fileDigest);
          return;
        }
        if(page*100>=batch.total || batch.rows.length===0)break;
      }
      throw new ProductionConflictError("请先将该素材加入当前项目，再插入视频作品");
    };

  let productionOverlayCapture:ReturnType<typeof createProductionOverlayCapture>;
  let productionRoughCut:ReturnType<typeof createProductionRoughCutReservations>;
  let productionTranscripts:ReturnType<typeof createProductionTranscripts>;
  // exact 文件元数据来自原素材属主；不读取模型/native payload 自报的时长。
  const readNativeEditorMedia=async(c:RequestContext,input:{projectId:string;assetId:string;assetFileId:string},transaction?:typeof db):ReturnType<WorkEditorPorts['readMedia']>=>{
    await assertProductionEditorAsset(c,input,transaction);
    const scoped=transaction?createAssetsService(createAssetRepository(transaction,deps),objectStorageForStore(transaction),deps):assetsService;
    await scoped.assertAssetFileOwned(c,input.assetId,input.assetFileId,false);
    const asset=await scoped.getAsset(c,input.assetId);
    const [file]=await scoped.listFilesByIds(c,[input.assetFileId]);
    if(asset.status!=="active"||!file||file.assetId!==input.assetId)throw new ProductionConflictError("真实素材文件不可读取，原工程保留");
    const kind=file.mimeType.startsWith("video/")?"video":file.mimeType.startsWith("audio/")?"audio":file.mimeType.startsWith("image/")?"image":null;
    if(!kind)throw new ProductionConflictError("当前文件不是可编辑媒体");
    const durationTick=kind==="image"||file.durationMs===null?null:file.durationMs*120;
    if(durationTick!==null&&(!Number.isSafeInteger(durationTick)||durationTick<=0))throw new ProductionConflictError("真实媒体时长不可核验");
    return {kind,durationTick};
  };
  const productionOwnerDeps:Parameters<typeof createProductionService>[0] = {
    readNativeEditorMedia,
    roughCut:()=>productionRoughCut,
    transcripts:()=>productionTranscripts,
    db,
    assertOutputOwned:(ctx,id)=>projectsService.getOutput(ctx,id),
    assertAssetOwned:(ctx,id)=>assetsService.getAsset(ctx,id),
    now: deps.now,
    nextId: deps.nextId,
    assertEditorAsset:assertProductionEditorAsset,
    // 可选审核捕获用同一保存连接/savepoint；失败不反杀旧合法保存，也不留半条ledger。
    onVersionSaved:async(c,event,tx)=>{
      try{await tx.transaction(t=>productionOverlayCapture.captureSavedVersion(c,event,t as unknown as typeof db));}
      catch(error){console.warn("[production-overlay-capture] 原保存成功；可选精确素材证明暂不可用",{outputId:event.outputId,revision:event.version.revision,message:error instanceof Error?error.message:"捕获失败"});}
    },
    readEditorOverlayBindings:(c,input,tx)=>productionOverlayCapture.readBindings(c,input,tx??db),
    conversionPorts:{readLegacyMain:async(ctx,input,transaction)=>{
      const rendered=input.plan.renderProps as {talkingHead?:{file?:unknown}}|undefined;
      const assetId=rendered?.talkingHead?.file;
      if(typeof assetId!=="string"||!assetId)throw new ProductionConflictError("旧原片没有可核验的素材身份，请明确选择更换原片");
      const scoped=transaction?createAssetsService(createAssetRepository(transaction,deps),objectStorageForStore(transaction),deps):assetsService;
      const asset=await scoped.getAsset(ctx,assetId);
      if(asset.status!=="active"||asset.assetType!=="video"||!asset.currentFileId)throw new ProductionConflictError("旧原片当前文件不可读取，原方案保留");
      await assertProductionEditorAsset(ctx,{projectId:input.projectId,assetId,assetFileId:asset.currentFileId},transaction);
      await scoped.assertAssetFileOwned(ctx,assetId,asset.currentFileId,false);
      return{assetId,assetFileId:asset.currentFileId};
    }},
    sourcePorts:{assertTaskSettled:(ctx,id,generation,digest,tx)=>aiService.probeControl.assertSettled(ctx,id,generation,digest,tx),readMediaFile:async(ctx,input,transaction)=>{
      await assertProductionEditorAsset(ctx,{...input,fileDigest:undefined},transaction);
      const scoped=transaction?createAssetsService(createAssetRepository(transaction,deps),objectStorageForStore(transaction),deps):assetsService;
      return scoped.readMediaFile(ctx,input.assetId,input.assetFileId,input.fileDigest);
    },createTask:async(ctx,body,tx)=>{if(tx)return createExecutionService({ai:workReviewAiFor(tx),assets:{createGeneratedAsset:async(c,input)=>({id:(await assetsService.createGeneratedAsset(c,input)).id})},hasExecutor:t=>executorRegistry.has(t),loopTypeOf:t=>executorRegistry.loopTypeOf(t),workspacesRoot:executionWorkspacesRoot,abortRun:abortExecutionTask,resolveOutputProjectId:(c,id)=>createProjectsService(createProjectRepository(tx),deps).getProjectIdByOutput(c,id)}).create(ctx,body);const response=await execution.request(ENDPOINTS.createExecutionTask,{params:undefined,query:undefined,body},ctx) as {data:{id:string}};return response.data;},dispatchTask:async(c,id)=>{const task=await executionService.get(c,id);if(task.status==='queued')dispatchExecution(c,task);},readTask:(ctx,id)=>executionService.get(ctx,id),retryTask:async(ctx,input)=>{await aiService.probeControl.retry(ctx,input);const task=await executionService.get(ctx,input.taskId);if(task.status === "queued")dispatchExecution(ctx,task);}},
    resolveEditorMedia:async(ctx,input)=>{
      await assertProductionEditorAsset(ctx,input);
      if(input.assetFileId){const media=await assetsService.readMediaFile(ctx,input.assetId,input.assetFileId,input.fileDigest);return {url:media.url,mimeType:media.mimeType};}
      const asset=await assetsService.getAsset(ctx,input.assetId);
      if(asset.status!=="active" || !asset.currentFileId)throw new ProductionConflictError("素材尚未确认可用，请先完成上传或采纳");
      const [file]=await assetsService.listFilesByIds(ctx,[asset.currentFileId]);
      if(!file || file.assetId!==asset.id)throw new ProductionConflictError("素材文件暂时不可读取");
      const download=await assetsService.getAssetFileDownloadUrl(ctx,asset.id,file.id);
      return {url:download.url,mimeType:file.mimeType};
    },
    createEditorRender:async (ctx,body)=>{
      const response=await execution.request(ENDPOINTS.createExecutionTask,{params:undefined,query:undefined,body},ctx) as {data:{id:string}};
      return response.data;
    },
    readEditorRenderAsset:async (ctx,taskId)=>{
      const task=await executionService.get(ctx,taskId);
      for(const assetId of task.adoptedAssetIds) {
        const asset=await assetsService.getAsset(ctx,assetId);
        if(asset.assetType==="video")return {assetId};
      }
      return {assetId:null};
    },
    setPrimaryOutputAsset: (ctx, input) =>
      projectsService.patchOutput(ctx, input.outputId, {
        primaryAssetId: input.assetId,
        expectedPrimaryAssetId: input.expectedPrimaryAssetId,
      }),
    searchIndexAsset: (ctx, input) => searchService.upsertDocument(ctx, input),
    // [T-366b] 素材包统一导出接线 —— 全部经各模块公开 service(无跨模块 repo):
    //   素材枚举 materialLinksService.list / 素材名+字节 assetsService / 口播稿
    //   makeReviewSubjectReader().getScript(与复盘同一读法)/ 四决策 aiService
    //   listTasks+listResults(video.decisions 最近候选)/ zip 只落一次性对象存储产物。
    //   下方各 const(materialLinksService/aiService/makeReviewSubjectReader)在
    //   request 时才求值(lazy 箭头,TDZ-safe,同 learningsService thunk 范式)。
    materialExport: {
      resolveProjectIdByOutput: (ctx, outputId) =>
        projectsService.getProjectIdByOutput(ctx, outputId),
      storeDownloadArtifact: (ctx, input) =>
        assetsService.createTemporaryDownload(ctx, {
          name: input.name,
          bytes: input.bytes,
          mimeType: "application/zip",
        }),
      ports: {
        listAssetMetadata:(ctx,assetIds)=>assetsService.listAssetMetadata(ctx,assetIds),
        // 项目关联素材全量(VP-04 不挑不减):materialLinks entityType=asset。
        listMaterialAssets: (ctx, projectId) =>
          listAllProjectMaterialAssets(projectId, (query) =>
            materialLinksService.list(ctx, query),
          ),
        getAssetName: async (ctx, assetId) => {
          try {
            const [asset] = await assetsService.listAssetMetadata(ctx, [assetId]);
            return asset?.name ?? null;
          } catch {
            return null; // 越权/已删 → 聚合层进 missing 诚实列出
          }
        },
        getAssetBytes: async (ctx, assetId) => {
          try {
            const blob = await assetsService.getAssetBytes(ctx, assetId, { forMaterialExport: true });
            return blob
              ? { bytes: blob.bytes, mimeType: blob.mimeType }
              : null;
          } catch {
            return null;
          }
        },
        // 口播稿:与复盘 reader 同一读法(output_script 当前版本,transcript 优先)。
        getScriptText: (ctx, projectId) =>
          makeReviewSubjectReader().getScript(ctx, projectId),
        // 最近一次 video.decisions 候选产物(newest-first;failed/cancelled 跳过)。
        // 没跑过/读不到 → null(readme 按 §5.1② 空态诚实)。
        getVideoDecisions: async (ctx, projectId) => {
          try {
            const { rows } = await aiService.listTasks(ctx, {
              limit: 10,
              offset: 0,
              projectId,
              taskType: "video.decisions",
            });
            for (const task of rows) {
              if (task.status === "failed" || task.status === "cancelled") {
                continue;
              }
              const results = await aiService.listResults(ctx, task.id);
              const hit = [...results]
                .reverse()
                .find((r) => r.resultType === "video_decisions");
              const data = hit?.resultData as
                | { decisions?: unknown }
                | undefined;
              if (data?.decisions) return data.decisions;
            }
            return null;
          } catch {
            return null;
          }
        },
        getProjectTitle: async (ctx, projectId) => {
          try {
            const row = await projectsRepo.get(ctx, projectId);
            return row.title ?? "";
          } catch {
            return "";
          }
        },
      },
    },
  };
  const productionService = createProductionService(productionOwnerDeps);
  const productionOverlayPorts={
    production:(tx:typeof db)=>createProductionService({...productionOwnerDeps,db:tx}),
    readExactFile:async(c:RequestContext,projectId:string,file:import("@creatoros/contract").WorkAssetFile,tx:typeof db)=>{
      await assertProductionEditorAsset(c,{projectId,...file},tx);
      const assets=createAssetsService(createAssetRepository(tx,deps),objectStorageForStore(tx),deps);
      const original=(await assets.listFilesByIds(c,[file.assetFileId])).find(row=>row.assetId===file.assetId&&row.id===file.assetFileId);
      const checksum=original?.checksum?.replace(/^sha256:/,"");
      if(!checksum||!/^([a-f0-9]{64})$/.test(checksum))throw new ProductionConflictError("所选精确素材缺少原文件摘要，请核对原上传文件");
      return assets.readMediaFile(c,file.assetId,file.assetFileId,checksum);
    },
  };
  productionOverlayCapture=createProductionOverlayCapture({db,...deps,ports:productionOverlayPorts});
  const production = createProductionTransport(() => createProductionWithNativeFileCapture({
    owner:productionService,bindings:workProductionFileBindings,
    onWarning:(_c,warning)=>console.warn("[production-file-binding] 原操作已成功；精确审核账本未登记",warning),
  }));

  // Publishing (module 10): the service builds a per-ctx user-scoped repo over the
  // shared db (the repo bakes userId in; the service mints one per request). The
  // transport returns this ONE shared service. The platform publish/remove
  // side-effect goes through the MockPublisher swap-seam (foundation §4; SPEC §15:
  // Publishing never calls a platform SDK / S3 directly) — deterministic external
  // id for idempotency. The transition fan-out reaches peers ONLY through their
  // public services (no repo import):
  //   - searchIndex → searchService.upsertDocument (best-effort post-commit),
  //   - assertCoverOwned → assetsService.getAsset (cover validation, SPEC §15).
  // The ContentOutput active→published rollup / notify / activity seams are
  // optional and left unwired this wave (best-effort, SPEC §11) — the realized
  // Production module likewise wired only the seams with a concrete peer method.
  // Clock/ids share the deterministic `deps` (createSeq keeps pub/rev ids
  // collision-free across requests).
  const publishingOwnerDeps:Parameters<typeof createPublishingService>[0] = {
    db,
    now: deps.now,
    nextId: deps.nextId,
    publisher: createUnavailablePublisher(),
    membership:createMembershipLockService(db),
    assertTargetAccount:async(ctx,target)=>platformAccountService.assertOwnedAccount(ctx,target.accountId,target.platform),
    retainUnassignedDraft:createUnassignedDraftRetainer({db,...deps}),
    // [全局搜索修复③] video/publication tab 对齐:publishing.service 发布时投影
    // entity_type='publication',但读侧 search.transport 的 video tab 查的是
    // entity_type='video'(启动 seed 亦投影成 video)→ 已发布作品在 video tab 恒搜不到。
    // 只在 wiring 层把 'publication' 归一为 'video'(不动 publishing.service 业务代码),
    // 与读侧 TAB_DEFS + 启动重建三处一致。
    searchIndex: (ctx, input) =>
      searchService.upsertDocument(ctx, {
        ...input,
        entityType: input.entityType === "publication" ? "video" : input.entityType,
      }),
    assertCoverOwned: (ctx, id) => assetsService.getAsset(ctx, id),
    getFrozenImageDownload:async(c,id,fileId,checksum)=>{await resolveFrozenImage(c,id,fileId,checksum);return assetsService.getAssetFileDownloadUrl(c,id,fileId);},
    isCoverAvailable: (ctx, id) => assetsService.isAssetFileAvailable(ctx, id),
    // Project→ContentOutput-ids resolver — drives Analytics' project metric read
    // (publishing.listPublicationIdsByProject → analytics.projects.get) without an
    // Analytics cross-module join. The project-ownership gate lives in Projects.
    listOutputIdsByProject: (ctx, projectId) =>
      projectsService.listOutputIdsByProject(ctx, projectId),
    // [T-321 治本] 登记已发布 → 属主项目跃迁到已发布态(getProjectIdByOutput + markPublished,
    //   经公共 service,不跨模块直连 repo)。best-effort:失败在 service 内被吞,不阻断登记。
    markOwnerProjectPublished: async (ctx, outputId) => {
      const projectId = await projectsService.getProjectIdByOutput(ctx, outputId);
      if (projectId) await projectsService.markPublished(ctx, projectId);
    },
    // [T-724] register 身份判据 + imported 投影幂等收口均走 Projects 公共 service。
    // publication 换锚是核心事实；Projects 在自己的事务内归档所有 loser 投影并写 activity。
    resolveOutputOwner: (ctx, outputId) =>
      projectsService.getOutputOwnerSummary(ctx, outputId),
    reconcileImportedProjections: (ctx, input) =>
      projectsService.reconcileImportedProjections(ctx, input),
  };
  const publishingOriginalFor=(store:typeof db)=>createPublishingService({...publishingOwnerDeps,db:store,
    assertTargetAccount:(c,target)=>createPlatformAccountService({db:store,...deps}).assertOwnedAccount(c,target.accountId,target.platform),
    resolveOutputOwner:(c,id)=>workProjectsFor(store).getOutputOwnerSummary(c,id),
    assertCoverOwned:(c,id)=>workAssetsFor(store).getAsset(c,id),
    isCoverAvailable:(c,id)=>workAssetsFor(store).isAssetFileAvailable(c,id),
    listOutputIdsByProject:(c,id)=>workProjectsFor(store).listOutputIdsByProject(c,id),
    reconcileImportedProjections:(c,input)=>workProjectsFor(store).reconcileImportedProjections(c,input),
    markOwnerProjectPublished:async(c,id)=>{const projectId=await workProjectsFor(store).getProjectIdByOutput(c,id);if(projectId)await workProjectsFor(store).markPublished(c,projectId);},
  });
  const publicationCoverPorts:PublicationCoverSavePorts={
    projects:store=>workProjectsFor(store),publishing:publishingOriginalFor,
    async readExactImageFile(c,projectId,file,tx){
      await workSourceService.assertFile(c,projectId,file,tx);
      const owner=workAssetsFor(tx),asset=await owner.getAsset(c,file.assetId);
      if(asset.assetType!=="image"||asset.status!=="active")throw new ProductionConflictError("发布封面必须为已确认的图片素材");
      await owner.assertAssetFileOwned(c,file.assetId,file.assetFileId,true);
      const exact=await owner.readMediaFile(c,file.assetId,file.assetFileId);
      return {...file,checksum:exact.fileDigest};
    },
  };
  const publishingService = withPublicationManualRevisionLock(db,publicationCoverPorts,publishingOriginalFor);
  const publishing = createPublishingTransport(() => publishingService);

  // 数据底座(SPEC §1.4)「优先读真」接线 —— composition root 是唯一允许跨模块组合读的层。
  // 判据单一:projectsService.hasImportedProjects(ctx)(source='imported' 非空)。判据为真时,
  // 把 dashboard/复盘 的作品级读收窄到"真实导入作品"的 publication 集 —— 让演示 fixture 让位、
  // 界面直接出真值(治 dy-pub-00 假标题/0 播放);为假时(用户尚未拉真账号)三向回退全量
  // fixture 演示态(过渡期不破)。解析链:imported 项目 id → 批量 ContentOutput 引用 →
  // 批量 publication id,全程经公共 service 且保留 user/account 守卫,
  // 不跨模块直连 repo(守 SPEC §22)。定义在
  // projects/publishing service 之后、各读侧装配之前,供 dashboard/calibration 复用(无前向引用)。
  const resolveImportedPublicationIds = async (
    ctx: RequestContext,
  ): Promise<string[]> => {
    return resolveImportedPublicationIdsInBatch(ctx, {
      projects: projectsService,
      publishing: publishingService,
    });
  };

  // Analytics (module 11): one user-scoped repository over the shared db (the repo
  // takes userId per-call — the metric store is append-only). The service reaches
  // Publishing ONLY through the injected AnalyticsPublishingPort (no cross-module
  // repo import): resolvePublication = ownership gate via getPublication;
  // listPublicationIdsByProject = the project→publication resolver. The transport
  // returns this ONE shared service. Clock/ids share the deterministic `deps`.
  const analyticsRepo = createAnalyticsRepository(db, deps);
  const analyticsService = createAnalyticsService({
    repo: analyticsRepo,
    publishing: {
      resolvePublication: (ctx, publicationId) =>
        publishingService.getPublication(ctx, publicationId),
      listPublicationIdsByProject: (ctx, projectId) =>
        publishingService.listPublicationIdsByProject(ctx, projectId),
    },
  });
  const trafficService=createTrafficService(db,{now:deps.now,publishing:publishingService});
  const publicationSyncService=createPublicationSyncService(db,{now:deps.now,assertPublication:(c,id)=>trafficService.assertPublication(c,id)});
  const ensureTrafficJob=(ctx:RequestContext)=>schedulingService.createJob(ctx,{name:'作品流量来源补采',sourceKind:'self.traffic',target:{},schedule:'0 */2 * * *',enabled:false,systemManaged:true});
  const startTrafficJob=async(ctx:RequestContext)=>{
    return startTrafficCollection(ctx,{snapshot:()=>trafficService.pending(ctx,2147483647),trigger:async()=>{const job=await ensureTrafficJob(ctx);return triggerScheduledJob(ctx,{...job,target:job.target??{}},triggerDeps);},fail:(rows,message)=>trafficService.failPending(ctx,rows,message)});
  };
  const commentDiagnosisHost=createCommentDiagnosisHost({
    open:async(identity,signal)=>(await loadDouyinCdp()).openCommentDiagnosisSession(await douyinAuthDirFor(identity.accountId,signal,identity.userId),signal),
    acquire:()=>douyinGateway.acquire('creator-center'),
    throttled:()=>douyinGateway.report('creator-center','throttled'),
  });
  disposeCommentDiagnosisHost=()=>commentDiagnosisHost.dispose();
  const commentDiagnosisService=createCommentDiagnosisService({host:commentDiagnosisHost,assertPublication:(ctx,id)=>trafficService.assertPublication(ctx,id)});
  const analytics = createAnalyticsTransport(() => analyticsService,{
    getProject:(ctx,id)=>trafficService.getProject(ctx,id),
    refresh:async(ctx,id)=>{
      await ensureTrafficJob(ctx);
      const queued=await trafficService.enqueueProject(ctx,id);
      if(!(await trafficService.pending(ctx,1)).length)return {queued,jobRunId:null,aiTaskId:null};
      const run=await startTrafficJob(ctx);return {queued,jobRunId:run.jobRunId||null,aiTaskId:run.aiTaskId||null};
    },
  },publicationSyncService,commentDiagnosisService);

  // Ingestion (module 12): the service builds a per-ctx user-scoped repo over the
  // shared db (the repo bakes userId in; the service mints one per request). It
  // fans out to peer modules ONLY through their public Services, adapted onto the
  // narrow IngestionPorts (no cross-module repository import, SPEC §17.6/.7):
  //   - publishing.resolvePublication → publishingService.resolvePublication,
  //   - analytics.appendSnapshot → analyticsService.appendSnapshot (idempotent),
  //   - knowledge.ingest → knowledgeService.createKnowledge,
  //   - assets.registerExternalAsset → the assets two-phase upload (createUpload +
  //     completeUpload) so the external object lands as a real Asset,
  //   - artifacts.createCandidateVersion → artifactsService.createVersion with
  //     createdByType:"ingestion" (a CANDIDATE append — never current_version;
  //     the downstream adopt gate promotes it, roadmap §401).
  // The transport returns this ONE shared service. Clock/ids share the
  // deterministic `deps`. The MockIngestionSource is the deterministic producer
  // (foundation §4) used by dev/seeds — not on the dispatch path.
  const ingestionService = createIngestionService({
    deps:{...deps,membership:createMembershipLockService(db),assertCollectionAccount:async(ctx)=>{const account=await platformAccountService.getAccount(ctx,ctx.accountId!);await platformAccountService.assertOwnedAccount(ctx,account.id,account.platform);}},
    db,
    // [T-189a] 绑定成功回调:fire-and-forget 触发组合根 bootstrap(建 job + 初始化)。
    onDouyinBound: (ctx) => {
      void bootstrapDouyinOnBind(ctx).catch((error) =>
        console.error("[persistence-client] 绑定后初始化失败:", error),
      );
      if (ctx.accountId) void reportingLocal.captureAccountState(ctx,ctx.accountId,"connected",ctx.requestId,deps.now()).catch(()=>{});
    },
    ports: {
      publishing: {
        resolveCollectedPublication:(ctx,ref)=>publishingService.resolveCollectedPublication(ctx,ref),
        listCollectedExternalIds:(ctx,platform)=>publishingService.listCollectedExternalIds(ctx,platform),
        resolvePublication: (ctx, ref) =>
          publishingService.resolvePublication(ctx, ref),
        // 数据底座(SPEC §1.3):导入作品落 published publication(external_id=aweme_id)。
        createImportedPublication: (ctx, outputId, input) =>
          publishingService.createImportedPublication(ctx, outputId, input),
        // [T-177 主 agent 复核决定] 不接线 listPublishedExternalIds → refreshDouyin 传 knownAwemeIds=
        //   undefined → fetchDouyinMetrics 保持**全量翻页刷新所有作品指标**。metrics 翻页 early-stop
        //   机制留在抓取层(fetchDouyinMetrics 支持 knownAwemeIds,单测覆盖),但默认不启:
        //   ① metrics 快照随时间变化,停刷旧作品会让首页总粉丝/完播率等聚合陈旧(依赖所有作品当前指标);
        //   ② metrics 翻页是浏览器 XHR 成本(非 token),不是"太耗 token"的来源——真正 token 大头是评论
        //     (已 commentWatermark 增量)与逐字稿/reconstruct(已幂等跳过)。故作品"增量"由幂等重活跳过承担,
        //     指标保持全量刷新。若将来要"快速发现新作品"模式,再接此端口即可。
      },
      // 数据底座(SPEC §1.3):导入历史项目端口 → projectsService.ensureImportedProject
      //   (建 project source:imported + content_output,经公共 service,不跨模块直连 repo)。
      projects: {
        ensureProjectIntake:(ctx,input)=>projectIntake.ensureImportedProject(ctx,input),
        ensureImportedProject: (ctx, input) =>
          projectIntake.ensureImportedProject(ctx, input),
        // [T-321] 日拉去重主键 = publications.externalId → 反查属主项目 → merge 更新(不新建
        //   重复项目)。让用户手建 manual 项目「登记已发布」绑定的作品被日拉命中合并,而不是
        //   另建一条 imported 重复。merge 保持原 source(不翻 imported → 不触发 reconstruct
        //   覆盖用户手写内容),只补真实发布数据 + 跃迁 stage 显已发布。
        getProjectIdByOutput: (ctx, outputId) =>
          projectsService.getProjectIdByOutput(ctx, outputId),
        mergePublishedWork: (ctx, projectId, input) =>
          projectsService.mergePublishedWork(ctx, projectId, input),
        reconcileImportedProjections: (ctx, input) =>
          projectsService.reconcileImportedProjections(ctx, input),
      },
      analytics: {
        appendSnapshot: (ctx, input) =>
          analyticsService.appendSnapshot(ctx, input),
      },
      // T-1020: 已确认的抖音导入继续写原 Project/Publication/Analytics，
      // 同时经 backend service port 映射到账号级历史目录。目录仍标记为部分记录；
      // 此闭包在组合根全部装配完毕后才执行。
      platformCollection: {
        recordConfirmedLegacyImport: (ctx, input) =>
          platformCollectionService.recordConfirmedLegacyImport(ctx, input),
      },
      knowledge: {
        ingest: (ctx, input) =>
          knowledgeService.createKnowledge(ctx, {
            title: input.title,
            knowledgeType: input.knowledgeType,
            content: input.content,
          }),
      },
      assets: {
        registerExternalAsset: async (ctx, input) => {
          const upload = await assetsService.createUpload(ctx, {
            assetType: input.assetType,
            mimeType: "application/octet-stream",
            fileSize: 0,
          });
          return assetsService.completeUpload(ctx, upload.uploadId, {
            name: input.name,
          });
        },
      },
      artifacts: {
        createCandidateVersion: (ctx, input) =>
          artifactsService.createVersion(ctx, input.artifactId, {
            contentText: input.contentText,
            contentData: input.contentData,
            changeSummary: input.changeSummary,
            createdByType: input.createdByType,
          }),
      },
    },
    // 线 B:抖音真抓端口 —— 自起持久化 Chromium(.auth/ 复用扫码登录态,见 douyin-cdp.ts)。
    // [T-136 §D 切片 c] authDir **按号分目录**(douyinAuthDirFor(opts.accountId,undefined,opts.userId)):每号独立
    //   登录态,互不顶号;accountId 为 null → `_default` 回退(单号 / 未选号,兼容旧行为)。
    //   测试经各自的 createIngestionService 注入 fake,不连真浏览器。
    douyinFetch: {
      // [T-136 §D] fetchDouyinMetrics 现返回 { records, identity }(identity=登录用户自己的
      //   身份,抓不到 null)—— 直接透传;service 用真实昵称替占位「我的抖音」。
      // [T-326 B-04] douyin-cdp 懒加载:运行时被调时才 import(端口本就返回 Promise,语义不变)。
      fetch: async (opts) =>
        (await loadDouyinCdp()).fetchDouyinMetrics({
          capturedAt: opts.capturedAt,
          authDir: await douyinAuthDirFor(opts.accountId,undefined,opts.userId),
          gateway: douyinGateway, // [gate-F7 插装点②] creator-center 翻页限流(注真单例)
          knownAwemeIds: opts.knownAwemeIds, // [T-177] 翻页 early-stop 锚(undefined → 全量)
        }),
      login: async (opts) =>
        (await loadDouyinCdp()).loginDouyin({
          authDir: await douyinAuthDirFor(opts?.accountId,undefined,opts?.userId),
        }),
      // [T-546] 热点宝 OAuth 使用与该采集账号相同的持久 profile；只切换登录目标，
      // 不复制 cookie、不新建另一套账号保管逻辑。
      loginDouhot: async (opts) =>
        (
          await loadDouhotCdp()
        ).loginDouhot({
          authDir: await douyinAuthDirFor(opts?.accountId,undefined,opts?.userId),
        }).then((result) => result.loggedIn),
      // [T-330] 绑新号 staging 四步端口(service loginDouyinForceNew 编排;根治「绑新号命中
      //   当前号/_default 旧 sessionid → 二维码不出现直接登进旧号」):
      //   loginNew 在全新 `_staging-<token>` 空目录扫码(必出二维码);fetchIdentity 同步读回
      //   身份(轻量 maxPages=1,口径同 refresh 采集);adoptStaging 身份确认后整目录搬到
      //   `.auth/douyin/<accountId>`(已存在先删=登录态更新;EXDEV 回退 copy+rm);
      //   discardStaging 失败路径清理。token→路径映射收在此组合根,service 不碰文件路径。
      loginNew: async ({userId}) => {
        const stagingKey=createDouyinStagingToken();
        const identity=await profileAuthority.authorizeTemporary(userId,`_staging-${stagingKey}`);
        try{
          const loggedIn=await (await loadDouyinCdp()).loginDouyin({authDir:identity.authDir});
          return {loggedIn,stagingKey};
        }catch(error){
          await hostProfileLifecycle.withProfiles([identity.authDir],()=>discardDouyinStagingDir(identity.authDir)).then(()=>profileAuthority.forgetTemporary(`_staging-${stagingKey}`)).catch(()=>{});
          throw error;
        }
      },
      fetchIdentity: async opts => (await loadDouyinCdp()).fetchDouyinIdentity({authDir:await ownedStagingDir(opts.stagingKey,opts.userId)}),
      adoptStaging: async opts => {
        const source=await ownedStagingDir(opts.stagingKey,opts.userId),target=await douyinAuthDirFor(opts.accountId,undefined,opts.userId);
        await hostProfileLifecycle.withProfiles([source,target],()=>adoptDouyinStagingDir(source,target));
        profileAuthority.forgetTemporary(`_staging-${opts.stagingKey}`);
      },
      discardStaging: async opts => {
        const source=await ownedStagingDir(opts.stagingKey,opts.userId);
        await hostProfileLifecycle.withProfiles([source],()=>discardDouyinStagingDir(source));
        profileAuthority.forgetTemporary(`_staging-${opts.stagingKey}`);
      },
      // T-032a:被动状态探针 —— headless 快查登录态(不弹窗),设置页「账号绑定」徽标读它。
      status: async (opts) =>
        (await loadDouyinCdp()).checkDouyinStatus({
          authDir: await douyinAuthDirFor(opts?.accountId,undefined,opts?.userId),
        }),
    },
    // T-038c:限流可观测读端口 —— 绑 gateway 单例 getChannelStatus(内存镜像,同步无 IO)。
    throttleStatus: { read: readDouyinThrottleStatus },
    // [T-144] 扫码绑定时 ensure 平台账号 —— 让「设置徽标 / 切换器 / 日历」三处账号状态同源
    // (都基于真实 platform_account)。幂等:先 listAccounts 找同 (platform, handle) 既有,无则
    // createAccount(catch ConflictError 兜并发)。thunk 引用 platformAccountService(下方构造,
    // ensureAccount 只在扫码运行时被调,晚于其初始化,闭包安全)。
    platformAccount: {
      // [T-136§D-bind⑤] upsert 去重:传占位 handle 时复用既有占位,不冒第二个占位(逻辑抽为
      //   导出的 ensureDouyinAccountUpsert,单测直接验)。
      ensureAccount: (ctx, input) =>
        ensureDouyinAccountUpsert(platformAccountService, ctx, input),
      // [T-136 §D / §D-bind⑤] 采集到真实昵称后回填占位 + **合并所有占位为一行**(逻辑抽为导出的
      //   mergeDouyinPlaceholders,单测直接验)—— 干掉「扫一次冒俩占位」的用户报障。
      updateAccountHandle: (ctx, input) =>
        mergeDouyinPlaceholders(platformAccountService, ctx, input),
    },
  });
  const ingestion = createIngestionTransport(() => ingestionService);

  // Reviews (module 13): the service builds a per-ctx user-scoped repo over the
  // shared db (the repo bakes userId in; the service mints one per request). It
  // reaches peer modules ONLY through injected narrow ports (no cross-module repo
  // import, SPEC §22), satisfied here by the peers' public services / the shared
  // projects repo (the composition root, not the module, owns these adapters):
  //   - projects.verifyProjectOwned → projectsService.listOutputIdsByProject (the
  //     project-ownership gate throws OwnershipError for a cross-user/unknown id),
  //   - projects.verifyOutputOwned → projectsRepo.getOutput (output ownership gate),
  //   - projects.recordActivity → projectsService.recordActivity-equivalent via the
  //     projects repo appendActivity (best-effort; swallow on failure, SPEC §11),
  //   - publishing.listProjectPublications → projectsService.listOutputIdsByProject
  //     then publishingService.listPublications per output (the published window for
  //     period derivation — min/max publishedAt),
  //   - analytics.getProjectSnapshots → analyticsService.getProjectAnalytics reduced
  //     to the small evidence record the AI review node (G15) + FE render share.
  // The transport returns this ONE shared service. Clock/ids share the deterministic
  // `deps` (createSeq keeps review/insight/reviewpub ids collision-free).
  const reviewsService = createReviewsService({
    db,
    now: deps.now,
    nextId: deps.nextId,
    projects: {
      verifyProjectOwned: async (ctx, projectId) => {
        // listOutputIdsByProject gates the project's ownership (cross-user /
        // unknown → OwnershipError → 404) before any review row is written.
        await projectsService.listOutputIdsByProject(ctx, projectId);
      },
      verifyOutputOwned: async (ctx, contentOutputId) => {
        // getOutput joins output→project and gates ownership (→ OwnershipError).
        await projectsRepo.getOutput(ctx, contentOutputId);
      },
      recordActivity: async (ctx, input) => {
        // Best-effort post-commit activity (SPEC §11) — a failure here must not
        // roll back the review fact, so swallow. appendActivity is user-scoped via
        // the parent project's ownership gate.
        try {
          await projectsRepo.appendActivity(ctx, {
            id: deps.nextId("activity"),
            projectId: input.projectId,
            eventType: input.eventType,
            entityType: input.entityType,
            entityId: input.entityId,
            eventData: {},
            occurredAt: deps.now(),
          });
        } catch {
          // intentionally swallowed — activity is non-critical telemetry.
        }
      },
    },
    publishing: {
      listProjectPublications: async (ctx, projectId) => {
        // Resolve project→ContentOutput ids via Projects (project-ownership gate
        // lives there), then list Publishing's OWN publications per output. No
        // cross-module repo import; an unwired/empty project → [].
        const outputIds = await projectsService.listOutputIdsByProject(
          ctx,
          projectId,
        );
        const windows: {
          contentOutputId: string;
          publishedAt: string | null;
        }[] = [];
        for (const outputId of outputIds) {
          const pubs = await publishingService.listPublications(ctx, outputId, {
            limit: 200,
            offset: 0,
          });
          for (const pub of pubs) {
            windows.push({
              contentOutputId: pub.contentOutputId,
              publishedAt: pub.publishedAt ?? null,
            });
          }
        }
        return windows;
      },
    },
    analytics: {
      getProjectSnapshots: async (ctx, projectId, window) => {
        // Reduce the project's Analytics snapshots to the small evidence record the
        // AI review node + FE render share (determinate; never user-supplied). The
        // project→publication resolution + user-scoping live inside Analytics.
        const { rows, total } = await analyticsService.getProjectAnalytics(
          ctx,
          projectId,
          1,
          50,
        );
        if (total === 0) return {};
        return {
          source: "analytics",
          window,
          snapshotCount: total,
          latestCapturedAt: rows[0]?.capturedAt ?? null,
        };
      },
    },
  });
  const reviews = createReviewsTransport(() => reviewsService);

  // ── gate readers 后置绑定(§15/§16 内容门禁的真实数据源)──────────────────
  // 此时 artifacts / production / publishing / reviews 服务都已构造好。把 projectsService
  // 的 stageGateReadersRef 填上,让阶段流转 gate 经各模块的公共 service 读真实交付物
  // (零跨模块 repo import)。每个 reader 用的数据源:
  //   - research/planning/script → artifactsService.listProjectArtifacts(按 artifactType)
  //   - production               → 遍历 project 的 outputs,任一 production.status==='ready'
  //   - publishing               → publishingService.listPublicationIdsByProject 非空
  //   - review                   → reviewsService.listCompletedReviewInsights 非空
  // 诚实标注的近似:
  //   - production reader 用 productionService.getProduction(get-or-create),对未进
  //     制作的 output 会幂等地建一个 drafting production 行(与制作页加载行为一致;
  //     drafting≠ready 不影响 gate 判定)。
  //   - review gate 用「完成复盘的洞察非空」近似「存在 ReviewReport」:reviews 模块
  //     的公共 service 只暴露 listCompletedReviewInsights(不暴露 hasCompletedReview),
  //     不为一个 gate 反向扩散改 reviews 模块。一个有完成复盘但零洞察的极端情形会被
  //     判为「缺失」——这与「复盘交付物 = 报告+洞察」的语义一致,不算编造。
  stageGateReadersRef.current = {
    listProjectArtifactTypes: async (ctx, projectId) => {
      const rows = await artifactsService.listProjectArtifacts(ctx, projectId);
      return rows.map((r) => r.artifactType);
    },
    hasReadyProduction: async (ctx, projectId) => {
      const outputIds = await projectsService.listOutputIdsByProject(
        ctx,
        projectId,
      );
      for (const outputId of outputIds) {
        const production = await productionService.getProduction(ctx, outputId);
        if (production.status === "ready") return true;
      }
      return false;
    },
    hasPublication: async (ctx, projectId) => {
      const ids = await publishingService.listPublicationIdsByProject(
        ctx,
        projectId,
      );
      return ids.length > 0;
    },
    hasCompletedReview: async (ctx, projectId) => {
      const insights = await reviewsService.listCompletedReviewInsights(
        ctx,
        projectId,
      );
      return insights.length > 0;
    },
  };

  // Learnings (module 14): the service builds a per-ctx user-scoped repo over the
  // shared db (the repo bakes userId in; the service mints one per request). It
  // reaches Projects ONLY through the injected LearningsProjectsPort (no cross-module
  // repo import, SPEC §22), satisfied here by the Projects public service / shared
  // repo (the composition root, not the module, owns these adapters):
  //   - projects.assertOwnsProject → projectsService.listOutputIdsByProject (the
  //     project-ownership gate throws OwnershipError for a cross-user/unknown id
  //     before any application row is written),
  //   - projects.recordActivity → projectsRepo.appendActivity (best-effort; swallow
  //     on failure, SPEC §11 — an activity-append must not roll back the apply fact).
  // The transport returns this ONE shared service. Clock/ids share the deterministic
  // `deps` (createSeq keeps learning/learning-app ids collision-free).
  const learningsService = createLearningsService({
    assertReviewOwned:(ctx,id)=>reviewsService.getReview(ctx,id),
    assertArtifactOwned:(ctx,id)=>artifactsService.getArtifact(ctx,id),
    db,
    now: deps.now,
    nextId: deps.nextId,
    projects: {
      assertOwnsProject: async (ctx, projectId) => {
        // listOutputIdsByProject gates the project's ownership (cross-user /
        // unknown → OwnershipError → 404) before any application row is written.
        await projectsService.listOutputIdsByProject(ctx, projectId);
      },
      recordActivity: async (ctx, input) => {
        // Best-effort post-commit activity (SPEC §11) — a failure here must not roll
        // back the application fact, so swallow. appendActivity is user-scoped via
        // the parent project's ownership gate.
        try {
          await projectsRepo.appendActivity(ctx, {
            id: deps.nextId("activity"),
            projectId: input.projectId,
            eventType: input.eventType,
            entityType: "learning",
            entityId: input.refId,
            eventData: {},
            occurredAt: deps.now(),
          });
        } catch {
          // intentionally swallowed — activity is non-critical telemetry.
        }
      },
    },
    // 复盘飞轮回流 轨B (Learning→校准): the cross-module write seam. A 复盘 Learning is promoted
    // into a real CalibrationRuleSuggestion through the Calibration PUBLIC service (no
    // cross-module repo import, SPEC §22). Lazy thunks — `calibrationService` is constructed
    // BELOW; these run at request time, never at construction (TDZ-safe, same as the AI
    // module's positioning/candidate/calibration confirm thunks). The current rubric resolves
    // to 当前号的 canonical rubric(`rubric-canonical:<accountId>`,[T-332 S2] per-account)
    // when the user can read it; null(→ honest ConflictError)when no rubric exists.
    calibration: {
      resolveCurrentRubricId: async ctx => (await calibrationService.ensureDefaultRubric(ctx)).id,
      createSuggestion: (ctx, input) =>
        calibrationService.createRuleSuggestion(ctx, input),
    },
  });
  const learnings = createLearningsTransport(() => learningsService);

  // AI (module 15): the service builds a per-ctx user-scoped repo over the shared db
  // (the repo bakes userId in; the service mints one per request). The transport returns
  // this ONE shared service. The candidate→confirm boundary (SPEC §18) reaches Artifacts
  // ONLY through the injected AiArtifactsPort — satisfied here by the Artifacts public
  // service's createVersion (createdByType:"ai" → a NEW immutable ArtifactVersion; the AI
  // never writes a current version directly). No cross-module repo import (SPEC §22). The
  // Agent SDK lives only in @creatoros/ai-worker; this composition never imports it
  // (determinism boundary). Clock/ids share the deterministic `deps` (createSeq keeps
  // ai-conv/ai-task/ai-msg/ai-ref/ai-result ids collision-free across requests).
  // Settings 在下方才完成装配；AI service 的依赖闭包只在 createTask 请求时执行，
  // 因而可以先声明端口，再于 settingsRepo 可用后绑定真实 account-scoped resolver。
  let resolveEffectiveSkillSnapshotForRuntime: EffectiveSkillSnapshotResolver | null =
    null;
  const knowledgeProposalAdoption = createKnowledgeProposalAdoptionService(db, deps.now);
  const assetTagProposalAdoption = createAssetTagProposalService(db, deps);
  const agenticProposalStaging = createAgenticProposalStagingService(db, { resolveLease: (c,id) => aiService.getExecutionLeaseReference(c,id), now:deps.now, prepareAssets: (c, ids) => assetTagProposalAdoption.prepare(c, ids) });
  const agenticProposalAdoption = createAgenticProposalAdoptionService(db, {
    knowledge: (c, proposal, tx) => knowledgeProposalAdoption.adopt(c, proposal, tx),
    assetTagsBatch: (c, proposals, tx) => assetTagProposalAdoption.adoptBatch(c, proposals, tx),
  }, deps.now);
  const linkAdoptedMaterial: Parameters<typeof createStructuredTargetAdoptionService>[1]["link"] = (c,input,tx)=>{
      const txDb=tx as unknown as Db;
      const txProjects=createProjectsService(createProjectRepository(txDb),deps);
      const txAssets=createAssetsService(createAssetRepository(txDb,deps),objectStorageForCtx,deps);
      return createMaterialLinksService({db:txDb,...deps,
        assertProjectOwned:(context,id)=>txProjects.getProject(context,id),
        assertAssetOwned:async(context,id)=>{
          const asset=await txAssets.getAsset(context,id);
          if(asset.status!=="active")throw new Error("素材已不可用，请重新选择素材");
          return asset;
        },
      }).create(c,input);
    };
  const generatedAssetAdoption=createGeneratedAssetAdoptionService(db,{link:linkAdoptedMaterial},deps.now);
  const structuredTargetAdoption = createStructuredTargetAdoptionService(db, {
    enrichCard(c,id,card,tx){
      const txProjects=createProjectsService(createProjectRepository(tx as unknown as Db),deps);
      return createCandidateService({db:tx as unknown as Db,...deps,
        projects:{createProject:(context,input)=>txProjects.createProject(context,input)},
        ingestion:{assertRunExists:async(context,runId)=>{await ingestionService.getRun(context,runId);}},
      }).enrichCard(c,id,card);
    },
    link:linkAdoptedMaterial,
  },deps.now);
  let predictionLocks:ReturnType<typeof createPredictionLockService>;
  const predictionCalibrationFor=(store:Db)=>createCalibrationService({db:store,...deps,
    assertLearningOwned:(context,id)=>learningsService.getLearning(context,id),
    assertSubjectOwned:async(context,subject)=>subject.subjectType==="publication"?createPublishingService({db:store,...deps,publisher:createUnavailablePublisher()}).getPublication(context,subject.subjectId):createProjectsService(createProjectRepository(store),deps).getOutput(context,subject.subjectId),
    ingestion:{assertRunExists:async(context,id)=>{await ingestionService.getRun(context,id);},ensureManualRun:(context,key)=>ingestionService.ensureManualRun(context,key)},
    learnings:{adjustConfidence:async()=>{}},
  });
  const calibrationPositioningAdoption=createCalibrationPositioningAdoptionService(db,{
    async assertSubject(c,type,id,tx){
      const txDb=tx as unknown as Db;
      if(type==="publication")return createPublishingService({db:txDb,...deps,publisher:createUnavailablePublisher()}).getPublication(c,id);
      const owner=await createProjectsService(createProjectRepository(txDb),deps).getOutputOwnerSummary(c,id);
      if(!owner)throw new OwnershipError("诊断作品不存在");
      return owner;
    },
    createDraftPrediction:(c,input,tx)=>predictionCalibrationFor(tx as unknown as Db).createDraftPrediction(c,input),
    lockPrediction:(c,id,tx)=>predictionCalibrationFor(tx as unknown as Db).lockPrediction(c,id),
    predictionLocks:{confirmBound:(c,id,apply)=>predictionLocks.confirmBound(c,id,apply)},
    lockPositioning:lockPositioningAdoptionAccount,
    upsertProfile(c,input,tx){
      return createPositioningService({db:tx as unknown as Db,...deps,projects:{getProjectSubject:async(context,id)=>{
        const row=await createProjectsService(createProjectRepository(tx as unknown as Db),deps).getProjectOverviewCore(context,id);return {title:row.project.title,brief:row.project.brief};
      }}}).upsertProfile(c,input);
    },
    createStatementVersion(c,input,tx){
      return createPositioningService({db:tx as unknown as Db,...deps,projects:{getProjectSubject:async(context,id)=>{
        const row=await createProjectsService(createProjectRepository(tx as unknown as Db),deps).getProjectOverviewCore(context,id);return {title:row.project.title,brief:row.project.brief};
      }}}).createStatementVersion(c,input);
    },
  },deps.now);
  const researchMaterialAdoption=createResearchMaterialAdoptionService(db,{
    assertProject(c,id,tx){return createProjectsService(createProjectRepository(tx as unknown as Db),deps).getProjectOverviewCore(c,id);},
    createKnowledge(c,input,tx){return createKnowledgeService(createKnowledgeRepository(tx as unknown as Db,deps)).createKnowledge(c,input);},
    linkKnowledge(c,input,tx){
      const txDb=tx as unknown as Db;
      const txProjects=createProjectsService(createProjectRepository(txDb),deps);
      const txKnowledge=createKnowledgeService(createKnowledgeRepository(txDb,deps));
      return createMaterialLinksService({db:txDb,...deps,
        assertProjectOwned:(context,id)=>txProjects.getProject(context,id),
        assertKnowledgeOwned:(context,id)=>txKnowledge.getKnowledge(context,id),
      }).create(c,input);
    },
  },deps.now);
  const createTopicCandidateInTransaction: import("@creatoros/backend/modules/ai").DailyTopicCompletionPorts["createCandidate"] = (c,input,tx) => {
      const txDb=tx as unknown as Db;
      const txProjects=createProjectsService(createProjectRepository(txDb),deps);
      const txPositioning=createPositioningService({db:txDb,...deps,projects:{getProjectSubject:async(context,id)=>{const row=await txProjects.getProjectOverviewCore(context,id);return {title:row.project.title,brief:row.project.brief};}}});
      return createCandidateService({db:txDb,...deps,
        topicWorkspace:{assertProject:(context,id)=>txProjects.getProject(context,id),currentPositioningVersion:async context=>(await txPositioning.readPositioningCenter(context)).currentStatement?.id??null},
        projects:{createProject:(context,value)=>txProjects.createProject(context,value)},
        ingestion:{assertRunExists:async(context,id)=>{await ingestionService.getRun(context,id);}},
        positioning:{evaluateFit:async(context,subject)=>{
          try{return (await txPositioning.evaluateGate(context,{subjectType:"candidate",subjectId:"candidate-inline",candidate:{title:subject.title,angle:subject.angle,contentRole:subject.contentRole??undefined,productAnchorId:subject.productAnchorId??undefined}})).positioningFit;}catch{return null;}
        }},
      }).createFromAIResult(c,input);
  };
  const topicCandidateAdoption=createTopicCandidateAdoptionService(db,{
    assertProject(c,id,tx){return createProjectsService(createProjectRepository(tx as unknown as Db),deps).getProjectOverviewCore(c,id);},
    createFromAIResult:createTopicCandidateInTransaction,
  },deps.now);
  const aiOwnerDeps:Parameters<typeof createAiService>[0] = {
    prepareChatReply:(ctx,snapshot,options,explicit)=>{
      if(stoppingPreparation)throw new Error("应用正在停止，无法启动新聊天");
      void chatRuntime.durable;
      return prepareChatReply(chatRuntime,ctx,snapshot,{
        executionEngine:explicit?explicit.executionEngine:options.executionEngine,
        legacyExecutionEngine:options.executionEngine,
        ...(options.chatContext?{chatContext:{...options.chatContext,surface:'project',projectId:snapshot.conversation.projectId}}:{}),
      });
    },
    assertChatProject:(ctx,id)=>projectsService.getProjectOverviewCore(ctx,id),
    projectTranscriptionTargets:createProjectTranscriptionTargetService(),
    scriptDraftTargets:createScriptDraftTargetService({now:deps.now,nextId:deps.nextId}),
    topicCandidates:topicCandidateAdoption,
    researchMaterials:researchMaterialAdoption,
    calibrationPositioning:calibrationPositioningAdoption,
    generatedAssets:generatedAssetAdoption,
    structuredTargets: structuredTargetAdoption,
    agenticProposals: agenticProposalAdoption,
    db,
    now: deps.now,
    nextId: deps.nextId,
    resolveTaskRuntimeData: async (ctx, taskType, inputData,trustedRoute) => {
      const family:RoutingFamily=taskType==="benchmark.transcribe"?"audio":taskType==="asset.generate"?((inputData as {kind?:unknown}).kind==="video"?"video":"image"):"text";
      const executionRoute=await resolveRootExecutionRoute(ctx,db,trustedRoute,family);
      // 纯 ASR 使用业务提交冻结的音源/配置及按次凭据，不申请文本 Skill。
      if(taskType==="benchmark.transcribe")return {executionRoute};
      if (!resolveEffectiveSkillSnapshotForRuntime) {
        throw new Error(
          "[T-513] Effective Skill snapshot resolver 尚未完成装配",
        );
      }
      const requiredSkillIds = requiredSkillIdsForTask(taskType, inputData);
      const skillSnapshot=await resolveEffectiveSkillSnapshotForRuntime(ctx,requiredSkillIds);
      if(executionRoute.schemaVersion===2||frozenExecutionEngine({executionRoute})==='codex')return {skillSnapshot,executionRoute};
      const modelAuthority = pinModelAuthority(
        await readChannelModelAuthority(),
      );
      return {
        skillSnapshot,executionRoute,
        modelAuthority: modelAuthority.authority,
        modelAuthorityDigest: modelAuthority.digest,
      };
    },
    artifacts: {
      createVersion: (ctx, artifactId, input) =>
        artifactsService.createVersion(ctx, artifactId, input),
      adoptThesisCandidate: createThesisAdoption(db,deps),
    },
    // 机制③ candidate-confirm bus — confirmTask materializes a `material_list` candidate
    // (research_gather node) into KnowledgeItems through the Knowledge public service.
    knowledge: {
      createKnowledge: (ctx, input) =>
        knowledgeService.createKnowledge(ctx, input),
    },
    // 机制④ 选题会 — confirmTask materializes a candidate_list into 选题池 Candidates via
    // the candidate module's C-3 seam. enrichCard formalizes a topic_card candidate
    // (topic.enrich node, 选题中心大改) onto an existing candidate. Lazy: candidateService
    // is constructed below, and these thunks only run at confirm time (request), never at
    // construction.
    candidate: {
      createFromAIResult: (ctx, result) =>
        candidateService.createFromAIResult(ctx, result),
      enrichCard: (ctx, candidateId, card) =>
        candidateService.enrichCard(ctx, candidateId, card),
    },
    // 机制④⑤ 复盘 — confirmTask materializes a learning_list into Learnings (which then
    // feed back into later nodes' context). learningsService is constructed above.
    learnings: {
      // [T-284c G3-A] review.insights 的 capture 点算 evidenceStrength:来自一条**已发布 + 有真实
      // metric_snapshots** 的作品复盘 → grounded → 该 learning 直接 validated 自动进生成;无真实数据
      // 背书(纯 AI 推断 / 无来源作品 / 作品无指标)→ 留 candidate 走人工裁决门(守宪法②)。判据从既有
      // 数据算:getProjectAnalytics total>0 = 该项目有已发布作品的真实指标快照(metric_snapshots
      // 只对已发布作品采集)。best-effort:读失败 → 无背书退 candidate,绝不误判 grounded。
      createLearning: async (ctx, body) => {
        let evidenceStrength: "grounded" | null = null;
        if (body.projectId) {
          try {
            const { total } = await analyticsService.getProjectAnalytics(
              ctx,
              body.projectId,
              1,
              1,
            );
            if (total > 0) evidenceStrength = "grounded";
          } catch {
            // 读不到指标 → 无背书,退 candidate(诚实,不放行)。
          }
        }
        return learningsService.createLearning(ctx, { ...body, evidenceStrength });
      },
    },
    // 机制③ 一稿多平台 — confirmTask materializes a publication_drafts candidate into real
    // Publications (+ an initial revision carrying the adapted title/body) via the
    // Publishing public service. The agent's per-platform label is normalized to the
    // Publishing platform enum (wechat → wechatVideo); accountReference is empty (the user
    // binds an account at 发布 time). publishingService is constructed above.
    publishing: createPlatformDraftAdoptionPort(publishingService),
    // Plan A5 用料链 — when a material_list candidate is 采纳ed, each new KnowledgeItem is
    // also tied to the task's project via a material-link (料库⇄创作 live edge). Lazy:
    // materialLinksService is constructed below; this thunk only runs at confirm time.
    materialLinks: {
      link: (ctx, input) => materialLinksService.create(ctx, input),
    },
    // Plan Phase A 定位演进回流 (OQ2) — when a positioning_profile candidate
    // (positioning.generate node) is 采纳ed, the AI confirm branch formalizes it through
    // the Positioning public service: upsertProfile lands the 5-facet profile, then
    // createStatementVersion appends a NEW statement version tagged createdByType:"ai" +
    // aiTaskId. Lazy: positioningService is constructed below; this thunk only runs at
    // confirm time (request), never at construction. The AI module never writes
    // creator_profiles / positioning_statements directly (SPEC §22).
    positioning: {
      upsertProfile: (ctx, input) =>
        positioningService.upsertProfile(ctx, input),
      createStatementVersion: (ctx, input) =>
        positioningService.createStatementVersion(ctx, input),
    },
    // 校准中心大改 Slice 1 — when a `calibration_diagnosis` candidate (calibration.diagnose
    // node) is 采纳ed, the AI confirm branch mints ONE draft Prediction through the
    // Calibration public service (AI never writes the predictions row directly, SPEC §22).
    // Lazy: calibrationService is constructed below; this thunk only runs at confirm time.
    calibration: {
      createDraftPrediction: (ctx, input) =>
        calibrationService.createDraftPrediction(ctx, input),
    },
    // [T-387b] 分镜凝固 pass 的素材库只读端口 —— confirmTask 物化整稿前,用真实 asset id 集合
    // 校验 sections[].visual.assetRefs(不存在的剔除挪 missing)。只读 id,不取内容。
    assetLibrary: {
      listAssetIds: async (ctx) =>
        (await assetsService.listAssets(ctx, { limit: 500, cursor: null })).map(
          (a) => a.id,
        ),
    },
  };
  const aiService = createAiService({...aiOwnerDeps,readWorkCandidateSource:async(c,input)=>{const result=await workCandidateSource.read(c,input);return import("@creatoros/contract").then(m=>m.workCandidateSourceResult.parse(result));}});
  const predictionRubric=(value:Awaited<ReturnType<ReturnType<typeof predictionCalibrationFor>["getRubricVersion"]>>)=>({id:value.id,dimensions:structuredClone(value.dimensions)});
  predictionLocks=createPredictionLockService(db,{
    getOutput:(c,id,store)=>createProjectsService(createProjectRepository(store),deps).getOutput(c,id),
    readConfirmedScript:(c,id,store)=>createConfirmedProjectScriptReader({projectsService:workProjectsFor(store),artifactsService:workArtifactsFor(store)})(c,id),
    ensureRubric:async(c,store)=>predictionRubric((await predictionCalibrationFor(store).ensureDefaultRubric(c)).currentVersion),
    getRubric:async(c,id,store)=>predictionRubric(await predictionCalibrationFor(store).getRubricVersion(c,id)),
    getPrediction:(c,id,store)=>predictionCalibrationFor(store).getPrediction(c,id),
    prepareRuntime:c=>aiOwnerDeps.resolveTaskRuntimeData!(c,"calibration.diagnose",Object.freeze({})),
    createChild:(c,input,attemptId,runtime,store)=>createAiService({...aiOwnerDeps,db:store,predictionLockSource:input.predictionLockSource as Record<string,unknown>,resolveTaskRuntimeData:async()=>runtime}).createTask(c,{taskType:"calibration.diagnose",inputData:input,attemptId}),
  },deps.now);
  const runWithResolvedEffectiveSkills = async <T>(
    ctx: RequestContext,
    requiredSkillIds: readonly string[],
    execute: () => Promise<T>,
  ): Promise<T> => {
    if (!resolveEffectiveSkillSnapshotForRuntime) {
      throw new Error(
        "[T-513] Effective Skill snapshot resolver 尚未完成装配",
      );
    }
    const snapshot = await resolveEffectiveSkillSnapshotForRuntime(
      ctx,
      requiredSkillIds,
    );
    return runWithEffectiveSkillSnapshot(snapshot, execute);
  };
  const runTaskWithEffectiveSkillSnapshot = async (
    ctx: RequestContext,
    taskId: string,
    execute: (signal: AbortSignal) => void | Promise<void>,
  ): Promise<void> => {
    const runtimeData = await aiService.getTaskRuntimeData(ctx, taskId);
    const rawSkillSnapshot = runtimeData.skillSnapshot;
    if (!rawSkillSnapshot) {
      throw new Error(
        `[T-513] AI task ${taskId} 缺少冻结的 Skill snapshot`,
      );
    }
    const skillSnapshot = parseEffectiveSkillSnapshot(
      JSON.stringify(rawSkillSnapshot),
    );
    if (
      skillSnapshot.userId !== ctx.userId ||
      skillSnapshot.accountId !== ctx.accountId
    ) {
      throw new Error(
        `[T-513] AI task ${taskId} 的 Skill snapshot 属主不匹配`,
      );
    }
    const authorityMatched = await taskModelAuthorityScope.runFrozen(
      runtimeData, readChannelModelAuthority, () =>
      runWithEffectiveSkillSnapshot(skillSnapshot, async () => {
      const execution = await aiService.runClaimedTaskExecution(
        ctx,
        taskId,
        async ({ signal }) => {
          await execute(signal);
        },
      );
      // 第二个同 attempt/同 task dispatch 竞争失败是正常幂等命中，不能再调用模型。
      if (!execution.claimed) return;
      }),
    );
    if (!authorityMatched) {
      await aiService.cancelTask(ctx, taskId, "模型配置已变化，请重新发起");
    }
  };
  // 确定性执行使用真实任务冻结归属；collection的signal-only闭包仍沿上方原ctx wrapper。
  const runExecutionWithFrozenSkills=async(ctx:RequestContext,taskId:string,
    execute:(signal:AbortSignal,executionContext:RequestContext)=>Promise<void>):Promise<void>=>{
    const {owner,runtimeData}=await aiService.getTaskExecutionRuntime(ctx,taskId);
    // SEMANTIC_BOUNDARY_ALLOW:只核真实服务已授权的旧账号范围，不推断内容或当前成员归属。
    const legacy=!ctx.groupId&&!!ctx.accountId&&owner.accountId===ctx.accountId&&
      (owner.groupId===null||owner.groupId===`grp_legacy_${owner.accountId}`);
    const executionContext:RequestContext={userId:owner.userId,accountId:owner.accountId,
      requestId:ctx.requestId,source:ctx.source,
      ...(legacy?{}:{groupId:owner.groupId,groupVersion:owner.groupVersion??undefined,membershipVersion:owner.membershipVersion??undefined})};
    try{
      const raw=runtimeData.skillSnapshot;
      if(!raw)throw new Error(`[T-513] AI task ${taskId} 缺少冻结的 Skill snapshot`);
      const snapshot=parseEffectiveSkillSnapshot(JSON.stringify(raw));
      const mismatch=()=>{throw new Error(`[T-513] AI task ${taskId} 的 Skill snapshot 属主不匹配`);};
      if(snapshot.userId!==owner.userId||snapshot.accountId!==owner.accountId)mismatch();
      const stamp=snapshot as EffectiveSkillSnapshotV1 & Record<string,unknown>;
      const validVersion=(value:unknown)=>value===null||(typeof value==="number"&&Number.isSafeInteger(value)&&value>0);
      if(legacy){
        if(stamp.groupId!=null&&stamp.groupId!==owner.groupId)mismatch();
        for(const field of ["groupVersion","membershipVersion"] as const){
          if(Object.hasOwn(stamp,field)&&stamp[field]!==undefined&&!validVersion(stamp[field]))mismatch();
          if(stamp[field]!=null&&stamp[field]!==owner[field])mismatch();
        }
      }else{
        if(!owner.groupId||!Object.hasOwn(stamp,"groupId")||stamp.groupId!==owner.groupId||
          !Object.hasOwn(stamp,"groupVersion")||!Object.hasOwn(stamp,"membershipVersion")||
          !validVersion(stamp.groupVersion)||stamp.groupVersion===null||stamp.groupVersion!==owner.groupVersion||
          !validVersion(stamp.membershipVersion)||stamp.membershipVersion!==owner.membershipVersion)mismatch();
      }
      const authorityMatched=await taskModelAuthorityScope.runFrozen(runtimeData,readChannelModelAuthority,()=>runWithEffectiveSkillSnapshot(snapshot,async()=>{
        const execution=await aiService.runClaimedTaskExecution(executionContext,taskId,async({signal})=>execute(signal,executionContext));
        if(!execution.claimed)return;
      }));
      if(!authorityMatched)await aiService.cancelTask(executionContext,taskId,"模型配置已变化，请重新发起");
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      await aiService.markFailed(executionContext,taskId,message).catch(()=>undefined);
    }
  };
  const aiBase = createAiTransport(() => createPublicMomentsAiAdapter(aiService),()=>predictionLocks);
  function assertOutputVersionSource(context:RequestContext, ref:OutputConversionSourceAnchor, projectId:string):Promise<void> {
    return createConversionSourceService({projects:projectsService,articles:articlesService,graphicPosts:graphicPostsService,
      outputScripts:outputScriptsService}).assertReference(context,ref,projectId);
  }
  const resumeModelExecution=createFrozenModelRetryPort({
    readTask:(context,id)=>aiService.getTask(context,id),
    execution:{get:(context,id)=>persistentTaskService.get(context,id),command:(context,input)=>persistentTaskService.command(context,input)},
    wake:()=>{modelWorker?.start();},
  });
  const readConfirmedProjectScript=createConfirmedProjectScriptReader({projectsService,artifactsService});
  const readConfirmedProjectReviewScript=createConfirmedProjectReviewScriptReader({projectsService,artifactsService});
  const projectScriptSource = createProjectScriptSource({projects:projectsService,artifacts:artifactsService,publishing:publishingService,assets:assetsService});
  const projectScriptPorts = {
    readProjectScript: projectScriptSource.read,
    assertProjectScriptSource: projectScriptSource.assert,
    readProjectScriptContext:projectScriptSource.readContext,
    assertScriptMetadataSource:projectScriptSource.assertMetadata,
    readProjectImageLibrary:projectScriptSource.readImages,
    assertProjectImageFile:projectScriptSource.assertImage,
  };
  const articleOwnerPorts: import("@creatoros/backend/modules/articles").ArticlePeerPorts & typeof deps = {
    resolveConversionSource: (context,input):Promise<import("@creatoros/backend/modules/creative-results").FrozenConversionSource>=>
      createConversionSourceService({projects:projectsService,articles:articlesService,graphicPosts:graphicPostsService,
        outputScripts:outputScriptsService}).restore(context,input.request,input.sourceAnchor),
    findGenerationByAttempt: (context,attemptId)=>aiService.findTaskByAttempt(context,"wechat.article-draft",attemptId),
    assertOutputVersionSource,
    ...projectScriptPorts,
    ...deps,
    projects: (store) => createProjectsService(createProjectRepository(store), deps),
    artifacts: (store) => {
      const projectPort = createProjectsService(createProjectRepository(store), deps);
      return createArtifactsService({
        db: store, now: deps.now, nextId: deps.nextId,
        assertProjectOwned: async (context, projectId) => { await projectPort.getProject(context, projectId); },
        resolveOutputProjectId: (context, outputId) => projectPort.getProjectIdByOutput(context, outputId),
      });
    },
    assertAssetFile: (context, assetId, fileId, active) => assetsService.assertAssetFileOwned(context, assetId, fileId, active),
    async resolveDocumentSource(context, projectId, assetId, fileId) {
      let linked = false;
      for (let page = 1; ; page++) {
        const batch = await materialLinksService.list(context, {projectId, page, pageSize: 100});
        linked = batch.rows.some((link) => link.projectId === projectId && link.entityType === "asset" && link.entityId === assetId);
        if (linked) break;
        if (page * 100 >= batch.total) return null;
      }
      return assetsService.readDocumentFileSource(context, assetId, fileId);
    },
    async resolveSelectedBrand(context, versionId) {
      const center = await positioningService.readPositioningCenter(context);
      const profile = center.profile;
      const selected = center.currentStatement;
      if (!profile || !selected || selected.id !== versionId || selected.profileId !== profile.id || !selected.masterSnapshot) return null;
      const master = selected.masterSnapshot;
      const guidance = JSON.stringify({oneLiner: selected.oneLiner, persona: master.persona, field: master.field,
        audience: master.audience, differentiation: master.differentiation, capabilities: master.capabilities,
        facets: master.facets, downstreamRules: master.downstreamRules});
      return {profileId: profile.id, versionId: selected.id, guidance};
    },
    async submitGeneration(context, input) {
      const result = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "wechat.article-draft", attemptId: input.attemptId, inputData: input.inputData,...(input.retryOfTaskId?{retryOfTaskId:input.retryOfTaskId}:{})}}, context);
      const task = (result as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    resumeGeneration:(context,input)=>resumeModelExecution(context,{...input,taskType:"wechat.article-draft"}),
    async readGeneration(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {taskType: task.taskType, status: task.status, inputData: task.inputData,executionTaskId:task.executionTaskId,
        results: (await aiService.listResults(context, taskId)).map((result) => ({resultType: result.resultType, resultData: result.resultData}))};
    },
  };
  const articlesService = createArticlesService(db, articleOwnerPorts);
  const articles = createArticlesTransport(() => articlesService,(c,id,body)=>workCandidateAdoption.adopt(c,'article',id,body));
  const graphicOwnerPorts: import("@creatoros/backend/modules/graphic-posts").GraphicPostPeerPorts & {now:()=>string} = {
    resumeGeneration:(context,input)=>resumeModelExecution(context,{...input,taskType:"graphic.post-text"}),
    resolveConversionSource: (context,input):Promise<import("@creatoros/backend/modules/creative-results").FrozenConversionSource>=>
      createConversionSourceService({projects:projectsService,articles:articlesService,graphicPosts:graphicPostsService,
        outputScripts:outputScriptsService}).restore(context,input.request,input.sourceAnchor),
    findGenerationByAttempt: (context,attemptId)=>aiService.findTaskByAttempt(context,"graphic.post-text",attemptId),
    assertOutputVersionSource,
    ...projectScriptPorts,
    now: deps.now,
    projects: (store) => createProjectsService(createProjectRepository(store), deps),
    artifacts: (store) => {
      const projectPort = createProjectsService(createProjectRepository(store), deps);
      return createArtifactsService({
        db: store, now: deps.now, nextId: deps.nextId,
        assertProjectOwned: async (context, projectId) => { await projectPort.getProject(context, projectId); },
        resolveOutputProjectId: (context, outputId) => projectPort.getProjectIdByOutput(context, outputId),
      });
    },
    assertAssetFile: (context, assetId, fileId, active) => assetsService.assertAssetFileOwned(context, assetId, fileId, active),
    async resolveSourceItem(context, sourceItemId) {
      const detail = await intelligenceService.getItem(context, sourceItemId);
      const snapshot = [...detail.snapshots].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
        .find((item) => item.safeExtract?.trim());
      if (snapshot?.safeExtract?.trim()) {
        return {ref: {kind: "intelligence" as const, id: sourceItemId, versionId: snapshot.id},
          label: snapshot.title ?? detail.item.title ?? "雷达来源", text: snapshot.safeExtract};
      }
      if (detail.transcript.status === "done" && detail.transcript.text?.trim() && detail.transcript.completedAt) {
        return {ref: {kind: "intelligence" as const, id: sourceItemId, versionId: detail.transcript.completedAt},
          label: detail.item.title ?? "雷达逐字稿", text: detail.transcript.text};
      }
      return null;
    },
    async assertIntelligenceSourceRef(context, ref) {
      if (ref.kind !== "intelligence") throw new Error("雷达来源类型不匹配");
      const detail = await intelligenceService.getItem(context, ref.id);
      const snapshot = detail.snapshots.some((item) => item.id === ref.versionId && item.safeExtract?.trim());
      const transcript = detail.transcript.status === "done" && detail.transcript.completedAt === ref.versionId
        && Boolean(detail.transcript.text?.trim());
      if (!snapshot && !transcript) throw new Error("雷达来源版本不存在或正文不可用");
    },
    async resolveCurrentRules(context) {
      const center = await positioningService.readPositioningCenter(context);
      const selected = center.currentStatement;
      if (!selected?.masterSnapshot) return null;
      return {versionId: selected.id, guidance: JSON.stringify({
        oneLiner: selected.oneLiner, persona: selected.masterSnapshot.persona,
        audience: selected.masterSnapshot.audience, differentiation: selected.masterSnapshot.differentiation,
        downstreamRules: selected.masterSnapshot.downstreamRules,
      })};
    },
    async assertRuleSnapshotRef(context, versionId) {
      // 候选冻结旧版规则后，用户修改当前规则不应抹掉旧候选；只验该版本
      // 仍属于当前账号，由 positioning service 自身实施账号作用域。
      await positioningService.getStatement(context, versionId);
    },
    async submitTextGeneration(context, input) {
      const result = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "graphic.post-text", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (result as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    async readTextGeneration(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {taskType: task.taskType, status: task.status, inputData: task.inputData,executionTaskId:task.executionTaskId,
        results: (await aiService.listResults(context, taskId)).map((result) => ({resultType: result.resultType, resultData: result.resultData}))};
    },
  };
  const graphicPostsService = createGraphicPostsService(db, graphicOwnerPorts);
  const graphicPosts = createGraphicPostsTransport(() => graphicPostsService,(c,id,body)=>workCandidateAdoption.adopt(c,'graphic',id,body));
  const articleTextResultsService = createArticleTextResultsService(db, {
    resumeGeneration:(context,input)=>resumeModelExecution(context,{...input,taskType:"wechat.article-text"}),
    articles: articlesService,
    projects: projectsService,
    now: deps.now,
    nextId: deps.nextId,
    async submitGeneration(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "wechat.article-text", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    async readGeneration(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {taskType: task.taskType, status: task.status, inputData: task.inputData,executionTaskId:task.executionTaskId,
        results: (await aiService.listResults(context, taskId)).map((result) => ({resultType: result.resultType, resultData: result.resultData}))};
    },
    async resolveCurrentRules(context) {
      const center = await positioningService.readPositioningCenter(context);
      const selected = center.currentStatement;
      if (!selected?.masterSnapshot) return null;
      return {versionId: selected.id, guidance: JSON.stringify({oneLiner: selected.oneLiner,
        audience: selected.masterSnapshot.audience, persona: selected.masterSnapshot.persona,
        downstreamRules: selected.masterSnapshot.downstreamRules})};
    },
    async assertRuleSnapshotRef(context, versionId) {
      await positioningService.getStatement(context, versionId);
    },
  });
  const graphicPostTextAdapter = createGraphicPostCreativeResultAdapter({
    service: graphicPostsService,
    async probeTextGeneration(context) {
      try {
        await resolveModelSpec(context, "copy.generate");
        return {ready: true, lastVerifiedAt: deps.now()};
      } catch (error) {
        return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
      }
    },
  });
  const graphicPostMediaAdapter = createGraphicPostMediaAdapter({
    db,
    findTaskByAttempt:(context,taskType,attemptId)=>aiService.findTaskByAttempt(context,taskType,attemptId),
    graphicPosts: graphicPostsService,
    projects: projectsService,
    assets: assetsService,
    now: deps.now,
    nextId: () => deps.nextId("output-media-attempt"),
    freezeCoverContext: (context, input) => createGraphicCoverContextSnapshotter({
      ...resolveContextDeps(getTemplate("cover.brief").contextRequirements, makeGenerationReaders().contextReaderRegistry),
      positioning: generationContext.positioning,
    })(context, input),
    async submitCover(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "cover.generate", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    async submitCard(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "graphic.card.generate", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    async readTask(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {id: task.id, taskType: task.taskType, status: task.status,executionTaskId:task.executionTaskId, projectId: task.projectId,
        contentOutputId: task.contentOutputId, inputData: task.inputData};
    },
    async listResults(context, taskId) {
      return (await aiService.listResults(context, taskId)).map((result) => ({
        resultType: result.resultType, assetId: result.assetId, resultData: result.resultData,
      }));
    },
    confirmTask: (context, taskId) => aiService.confirmTask(context, taskId),
    async probeCover(context) {
      try {
        await Promise.all([resolveModelSpec(context, "copy.generate"), assertImageCapability(context, "image.generate")]);
        return {ready: true, lastVerifiedAt: deps.now()};
      } catch (error) {
        return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
      }
    },
    async probeCard(context) {
      try {
        await Promise.all([resolveModelSpec(context, "copy.generate"), assertImageCapability(context, "image.generate")]);
        return {ready: true, lastVerifiedAt: deps.now()};
      } catch (error) {
        return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
      }
    },
  });
  const articleCoverMediaAdapter = createArticleCoverMediaAdapter({
    db,
    articles: articlesService,
    projects: projectsService,
    assets: assetsService,
    now: deps.now,
    nextId: () => deps.nextId("output-media-attempt"),
    freezeCoverContext: (context, input) => createGraphicCoverContextSnapshotter({
      ...resolveContextDeps(getTemplate("cover.brief").contextRequirements, makeGenerationReaders().contextReaderRegistry),
      positioning: generationContext.positioning,
    })(context, input),
    async submitCover(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "cover.generate", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    async submitCard(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "graphic.card.generate", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string; status: string}}).data;
      return {id: task.id, status: task.status};
    },
    async readTask(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {id: task.id, taskType: task.taskType, status: task.status, projectId: task.projectId,
        contentOutputId: task.contentOutputId, inputData: task.inputData};
    },
    async listResults(context, taskId) {
      return (await aiService.listResults(context, taskId)).map((result) => ({
        resultType: result.resultType, assetId: result.assetId, resultData: result.resultData,
      }));
    },
    confirmTask: (context, taskId) => aiService.confirmTask(context, taskId),
    async probeCover(context) {
      try {
        await Promise.all([resolveModelSpec(context, "copy.generate"), assertImageCapability(context, "image.generate")]);
        return {ready: true, lastVerifiedAt: deps.now()};
      } catch (error) {
        return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
      }
    },
    async probeCard(context) {
      try {
        await Promise.all([resolveModelSpec(context, "copy.generate"), assertImageCapability(context, "image.generate")]);
        return {ready: true, lastVerifiedAt: deps.now()};
      } catch (error) {
        return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
      }
    },
  });
  const outputScriptOwnerPorts: import("@creatoros/backend/modules/output-scripts").OutputScriptPorts = {
    resumeGeneration:(context,input)=>resumeModelExecution(context,{...input,taskType:"script.draft"}),
    resolveConversionSource: (context,input)=>createConversionSourceService({projects:projectsService,articles:articlesService,
      graphicPosts:graphicPostsService,outputScripts:outputScriptsService}).restore(context,input.request,input.sourceAnchor),
    findGenerationByAttempt: (context,attemptId)=>aiService.findTaskByAttempt(context,"script.draft",attemptId),
    assertOutputVersionSource,
    projects: projectsService,
    artifacts: artifactsService,
    async resolveVideoSource(context, sourceItemId) {
      const detail = await intelligenceService.getItem(context, sourceItemId);
      if (detail.item.type !== "video" || detail.transcript.status !== "done" ||
          !detail.transcript.text?.trim() || !detail.transcript.completedAt) return null;
      return {id: detail.item.id, versionId: detail.transcript.completedAt,
        label: detail.item.title || "雷达逐字稿", transcript: detail.transcript.text};
    },
    async submitScriptDraft(context, input) {
      const task = await aiService.createScriptDraftTask(context, {
        projectId: input.projectId, outputId: input.outputId, attemptId: input.attemptId, topic: input.topic,
        ...(input.extraBrief ? {extraBrief: input.extraBrief} : {}),
        ...(input.instruction ? {instruction: input.instruction} : {}),
        ...(input.sourceSnapshots ? {sourceSnapshots: input.sourceSnapshots} : {}),
        ...(input.conversion ? {conversion:input.conversion,conversionConstraints:input.conversionConstraints} : {}),
      });
      await wakeBusinessTask(context, task.id, "script.draft");
      return {id: task.id};
    },
    async readTask(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {id: task.id, taskType: task.taskType, status: task.status,executionTaskId:task.executionTaskId, projectId: task.projectId,
        inputData: task.inputData,
        results: (await aiService.listResults(context, taskId)).map((result) => ({
          resultType: result.resultType, artifactId: result.artifactId, resultData: result.resultData,
        }))};
    },
    readTaskRuntimeData: (context, taskId) => aiService.getTaskRuntimeData(context, taskId),
    async retryScriptDraft(context, input) {
      const task = await aiService.createTask(context, {taskType: "script.draft", attemptId: input.attemptId,
        retryOfTaskId: input.retryOfTaskId, inputData: input.inputData});
      await wakeBusinessTask(context, task.id, "script.draft");
      return {id: task.id};
    },
  };
  const outputScriptsService = createOutputScriptsService(outputScriptOwnerPorts);
  const workKnowledgeFor=(store:typeof db)=>createKnowledgeService(createKnowledgeRepository(store,deps));
  const workProjectsFor=(store:typeof db)=>createProjectsService(createProjectRepository(store),deps);
  const workAssetsFor=(store:typeof db)=>createAssetsService(createAssetRepository(store,deps),objectStorageForStore(store),deps);
  const workArtifactsFor=(store:typeof db,deferred?:Array<()=>Promise<void>>)=>createArtifactsService({db:store,...deps,
    ...(deferred?{searchUpsert:(c:RequestContext,input:Parameters<NonNullable<Parameters<typeof createArtifactsService>[0]['searchUpsert']>>[1])=>{deferred.push(async()=>{await searchService.upsertDocument(c,input);});return Promise.resolve();},
      recordEditDelta:(c:RequestContext,input:Parameters<NonNullable<Parameters<typeof createArtifactsService>[0]['recordEditDelta']>>[1])=>{deferred.push(async()=>{await learningsService.captureEditDelta(c,input);});return Promise.resolve();}}:{}),
    assertKnowledgeOwned:(c,id)=>workKnowledgeFor(store).getKnowledge(c,id),assertAssetOwned:(c,id)=>workAssetsFor(store).getAsset(c,id),
    assertProjectOwned:async(c,id)=>{await workProjectsFor(store).getProject(c,id);},resolveOutputProjectId:(c,id)=>workProjectsFor(store).getProjectIdByOutput(c,id)});
  const workPublishingFor=(store:typeof db)=>withPublicationManualRevisionLock(store,publicationCoverPorts,publishingOriginalFor);
  const workProjectScriptPortsFor=(store:typeof db)=>{
    const source=createProjectScriptSource({projects:workProjectsFor(store),artifacts:workArtifactsFor(store),publishing:workPublishingFor(store),assets:workAssetsFor(store)});
    return {readProjectScript:source.read,assertProjectScriptSource:source.assert,
      readProjectScriptContext:source.readContext,assertScriptMetadataSource:source.assertMetadata,
      readProjectImageLibrary:source.readImages,assertProjectImageFile:source.assertImage};
  };
  const workConversionFor=(store:typeof db)=>createConversionSourceService({projects:workProjectsFor(store),articles:workArticlesFor(store),graphicPosts:workGraphicFor(store),outputScripts:workScriptsFor(store)});
  const workArticlesFor=(store:typeof db):import("@creatoros/backend/modules/articles").ArticlesService=>createArticlesService(store,{...articleOwnerPorts,...workProjectScriptPortsFor(store),
    assertOutputVersionSource:(c,ref,id)=>workConversionFor(store).assertReference(c,ref,id),
    assertAssetFile:(c,id,file,active)=>workAssetsFor(store).assertAssetFileOwned(c,id,file,active),
    assertWorkSource:async(c,ref,projectId)=>{await workSourceService.read(c,projectId,ref,store);}});
  const workGraphicFor=(store:typeof db):import("@creatoros/backend/modules/graphic-posts").GraphicPostsService=>createGraphicPostsService(store,{...graphicOwnerPorts,...workProjectScriptPortsFor(store),
    assertOutputVersionSource:(c,ref,id)=>workConversionFor(store).assertReference(c,ref,id),
    async assertIntelligenceSourceRef(c,ref){
      if(ref.kind!=="intelligence")throw new Error("雷达来源类型不匹配");
      const detail=await createIntelligenceService(store,{...deps,tasks:createPersistentTaskService(store,{now:deps.now,resolveRootExecutionRoute:(c,_input,tx)=>resolveRootExecutionRoute(c,tx)})}).getItem(c,ref.id);
      if(!detail.snapshots.some(row=>row.id===ref.versionId&&row.safeExtract?.trim())&&!(detail.transcript.status==="done"&&detail.transcript.completedAt===ref.versionId&&detail.transcript.text?.trim()))throw new Error("雷达来源版本不存在或正文不可用");
    },
    assertRuleSnapshotRef:async(c,id)=>{await workPositioningFor(store).getStatement(c,id);},
    assertAssetFile:(c,id,file,active)=>workAssetsFor(store).assertAssetFileOwned(c,id,file,active),
    assertWorkSource:async(c,ref,projectId)=>{await workSourceService.read(c,projectId,ref,store);}});
  const workScriptsFor=(store:typeof db):import("@creatoros/backend/modules/output-scripts").OutputScriptsService=>createOutputScriptsService({...outputScriptOwnerPorts,projects:workProjectsFor(store),artifacts:workArtifactsFor(store)});
  const workMomentsFor: (store:typeof db)=>import("@creatoros/backend/modules/moments").MomentsService = store=>createMomentsService({db:store,...deps,ports:{
    artifacts:workArtifactsFor,
    assertProjectOwned:async(c,id,tx,lock)=>workProjectsFor(tx).getProject(c,id,lock),
    assertFile:async(c,projectId,file,tx)=>{await workSourceService.assertFile(c,projectId,file,tx);},
    assertSource:async(c,projectId,ref,tx)=>{await workSourceService.read(c,projectId,ref,tx);},
  }});
  const workProductionFor=(store:typeof db)=>createProductionService({...productionOwnerDeps,db:store});
  const workPublicationCoverFor=(store:typeof db)=>createPublicationCoverService({db:store,...deps,ports:publicationCoverPorts});
  const workMemberPorts=createWorkMemberPorts(store=>({projects:workProjectsFor(store??db),articles:workArticlesFor(store??db),graphicPosts:workGraphicFor(store??db),moments:workMomentsFor(store??db),outputScripts:workScriptsFor(store??db),production:workProductionFor(store??db)}));
  const workCompositionsFor:(store:typeof db)=>import("@creatoros/backend/modules/work-compositions").WorkCompositionsService=store=>createWorkCompositionsService({db:store,...deps,ports:{...workMemberPorts,artifacts:workArtifactsFor,
    assertSource:async(c,projectId,ref,tx)=>{await workSourceService.read(c,projectId,ref,tx);},
    assertRule:async(c,_projectId,versionId,tx)=>{await createPositioningService({...positioningOwnerDeps,db:tx}).getStatement(c,versionId);},
  }});
  const workSourceService=createWorkSourceService(createWorkSourcePortsFactory({projects:workProjectsFor,assets:workAssetsFor,
    readProjectScriptVersion:store=>createProjectScriptSource({projects:workProjectsFor(store),artifacts:workArtifactsFor(store)}).readVersion,
    materialLinks:store=>createMaterialLinksService({db:store,...deps,assertProjectOwned:(c,id)=>workProjectsFor(store).getProject(c,id),resolveOutputProjectId:(c,id)=>workProjectsFor(store).getProjectIdByOutput(c,id),assertKnowledgeOwned:(c,id)=>workKnowledgeFor(store).getKnowledge(c,id),assertAssetOwned:(c,id)=>workAssetsFor(store).getAsset(c,id)}),
    moments:workMomentsFor,compositions:workCompositionsFor,
    conversion:store=>({projects:workProjectsFor(store),articles:workArticlesFor(store),graphicPosts:workGraphicFor(store),outputScripts:workScriptsFor(store)}),
    pureIntelligenceSnapshot:createIntelligenceSnapshotReader,
  }));
  articleOwnerPorts.assertWorkSource=async(c,ref,projectId)=>{await workSourceService.read(c,projectId,ref,db);};
  graphicOwnerPorts.assertWorkSource=async(c,ref,projectId)=>{await workSourceService.read(c,projectId,ref,db);};
  const workCandidateSource=createWorkCandidateSourceService(db,{readGraphicVersion:(c,id,versionId,store)=>workGraphicFor(store).getVersion(c,id,versionId)});
  const workCandidateAdoption=createWorkCandidateAdoption(db,{source:workCandidateSource,articles:workArticlesFor,graphic:workGraphicFor,lockArtifact:(c,id,tx)=>workArtifactsFor(tx).getArtifact(c,id,true)});
  const workWritingContext=createWorkWritingContext({assertProject:(c,id)=>projectsService.getProject(c,id),readDocument:articleOwnerPorts.resolveDocumentSource!,readCenter:c=>positioningService.readPositioningCenter(c),readStatement:(c,id)=>positioningService.getStatement(c,id)});
  const workCreationRoot=createWorkCreationRoot({compositions:workCompositionsFor(db),articles:articlesService,graphicPosts:graphicPostsService,script:projectScriptSource});
  const workEditorPorts:WorkEditorPorts={
    readArticle:(c,id)=>articlesService.getArticle(c,id),
    readGraphicPost:(c,id)=>graphicPostsService.getGraphicPost(c,id),
    readProduction:(c,id)=>productionService.getEditor(c,id),
    readMedia:readNativeEditorMedia,
  };
  const workEditorCandidate=createWorkEditorCandidateService(workEditorPorts);
  const workSources=createWorkSourcesTransport(()=>workSourceService,db);
  let moments=createMomentsTransport(()=>workMomentsFor(db));
  const workPublicationCoverMaterial=createPublicationCoverMaterialPorts(workPublicationCoverFor);
  const workVideoMaterial=createVideoMaterialPorts(tx=>createProductionVideoMaterials({db:tx,...deps,ports:{
    ...productionOverlayPorts,production:workProductionFor,
    readOriginalFrozenBinding:(c,input,store)=>workProductionFileBindings.readFrozenFileBinding(c,input,store),
  }}));
  const workMaterialAdapters={moments:createMomentsMaterialPorts(workMomentsFor),article:createArticleMaterialPorts(workArticlesFor),image:createGraphicMaterialPorts(workGraphicFor)};
  const workMaterialsFor=(store:typeof db)=>createWorkMaterialsService({db:store,...deps,ports:{
    canvasAvailable:async()=>Boolean(creativeCanvasRoot.transport),
    assertComposition:async(c,id,tx,lock)=>workCompositionsFor(tx).readWorkspaceAuthority(c,id,lock),
    lockMember:(c,id,member,tx)=>workCompositionsFor(tx).lockMember(c,id,member),
    assertFile:async(c,projectId,file,tx,touch)=>{
      if(touch?.member.kind==="video"&&touch.target.kind==="video_material"&&touch.member.outputId===touch.target.outputId){
        await productionOverlayPorts.readExactFile(c,projectId,file,tx);
        return;
      }
      await workSourceService.assertFile(c,projectId,file,tx);
    },
    assertSource:async(c,projectId,ref,tx)=>{await workSourceService.read(c,projectId,ref,tx);},
    sourceRules:async(c,projectId,ref,tx)=>{const rule=(await workSourceService.read(c,projectId,ref,tx)).constraints.ruleSnapshotRef;return rule===null?[]:Array.isArray(rule)?rule:[rule];},
    readTarget:(c,member,target,tx)=>{if(target.kind==="publication_cover")return workPublicationCoverMaterial.readTarget(c,member,target,tx);if(member.kind==="video")return workVideoMaterial.readTarget(c,member,target,tx);return workMaterialAdapters[member.kind].readTarget(c,member,target,tx);},
    writeTarget:(c,input,tx)=>{if(input.target.kind==="publication_cover")return workPublicationCoverMaterial.writeTarget(c,input,tx);if(input.member.kind==="video")return workVideoMaterial.writeTarget(c,input,tx);return workMaterialAdapters[input.member.kind].writeTarget(c,input,tx);},
  }});
  const workMaterials=workMaterialsFor(db);
  const workProductionFileBindings=createProductionFileBindingsService({db,...deps,ports:{
    production:workProductionFor,assets:workAssetsFor,
    assertFileProject:(c,projectId,file,tx)=>workSourceService.assertFile(c,projectId,file,tx),
    readFrozenCaptureProof:(c,input,tx)=>productionOverlayCapture.readFrozenCaptureProof(c,input,tx),
  }});
  const workCompositions=createWorkCompositionsTransport(()=>workCompositionsFor(db),()=>workMaterials);
  const publicationResultsService = createPublicationResultsService(db, {
    projects: projectsService,
    assertCoverAssetFile: (context, assetId, fileId) => assetsService.assertAssetFileOwned(context, assetId, fileId, true),
    now: deps.now,
    nextId: deps.nextId,
    async submitGeneration(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "publication.text", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string}}).data;
      return {id: task.id};
    },
    async readGeneration(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {taskType: task.taskType, status: task.status, inputData: task.inputData,
        results: (await aiService.listResults(context, taskId)).map((result) => ({resultType: result.resultType, resultData: result.resultData}))};
    },
    async resolveCurrentRules(context) {
      const center = await positioningService.readPositioningCenter(context);
      const selected = center.currentStatement;
      if (!selected?.masterSnapshot) return null;
      return {versionId: selected.id, guidance: JSON.stringify({oneLiner: selected.oneLiner,
        audience: selected.masterSnapshot.audience, persona: selected.masterSnapshot.persona,
        downstreamRules: selected.masterSnapshot.downstreamRules})};
    },
    async assertRuleSnapshotRef(context, versionId) { await positioningService.getStatement(context, versionId); },
  });
  const publicationCoverAdapter = createPublicationCoverCreativeResultAdapter({
    db,
    owner: publicationResultsService,
    assets: assetsService,
    now: deps.now,
    nextId: () => deps.nextId("output-media-attempt"),
    async resolveCoverSource(context, input) {
      const output = await projectsService.getOutput(context, input.outputId);
      if (input.outputType === "image") {
        const post = await graphicPostsService.getGraphicPost(context, input.outputId);
        return {topic: post.current.title || output.title,
          fullText: [post.current.title, post.current.body, post.current.summary].filter(Boolean).join("\n\n"),
          artifactId: post.artifactId, versionId: post.currentVersionId};
      }
      const artifacts = await artifactsService.listProjectArtifacts(context, output.projectId);
      const script = artifacts.find((artifact) => artifact.contentOutputId === input.outputId && artifact.artifactType === "output_script");
      if (!script?.currentVersionId) return {topic: output.title, fullText: ""};
      const versions = await artifactsService.listVersions(context, script.id);
      const current = versions.find((version) => version.id === script.currentVersionId);
      if (!current) throw new Error("视频作品脚本当前版本不可读");
      return {topic: output.title, fullText: current.contentText ?? "",
        artifactId: script.id, versionId: current.id};
    },
    freezeCoverContext: (context, input) => createGraphicCoverContextSnapshotter({
      ...resolveContextDeps(getTemplate("cover.brief").contextRequirements, makeGenerationReaders().contextReaderRegistry),
      positioning: generationContext.positioning,
    })(context, input),
    async submitCover(context, input) {
      const response = await ai.request(ENDPOINTS.createAITask, {params: undefined, query: undefined,
        body: {taskType: "cover.generate", attemptId: input.attemptId, inputData: input.inputData}}, context);
      const task = (response as {data: {id: string}}).data;
      return {id: task.id};
    },
    async readTask(context, taskId) {
      const task = await aiService.getTask(context, taskId);
      return {id: task.id, taskType: task.taskType, status: task.status, projectId: task.projectId,
        contentOutputId: task.contentOutputId, inputData: task.inputData};
    },
    async listResults(context, taskId) {
      return (await aiService.listResults(context, taskId)).map((result) => ({
        resultType: result.resultType, assetId: result.assetId, resultData: result.resultData,
      }));
    },
    confirmTask: (context, taskId) => aiService.confirmTask(context, taskId),
    async probeCover(context) {
      try {
        await Promise.all([resolveModelSpec(context, "copy.generate"), assertImageCapability(context, "image.generate")]);
        return {ready: true, lastVerifiedAt: deps.now()};
      } catch (error) {
        return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
      }
    },
  });
  const creativeResultsService = createCreativeResultsService(db, {
    projects: projectsService,
    adapters: {
      graphic_post: combineGraphicPostResultAdapters(graphicPostTextAdapter, graphicPostMediaAdapter),
      wechat_article: combineArticleResultAdapters(createArticleCreativeResultAdapter({
        service: articleTextResultsService,
        articles:articlesService,
        readTaskType:async(context,id)=>(await aiService.getTask(context,id)).taskType,
        async probeTextGeneration(context) {
          try {
            await resolveModelSpec(context, "copy.generate");
            return {ready: true, lastVerifiedAt: deps.now()};
          } catch (error) {
            return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
          }
        },
      }), articleCoverMediaAdapter),
      output_script: createOutputScriptCreativeResultAdapter({
        service: outputScriptsService,
        async probeScriptGeneration(context) {
          try {
            await resolveModelSpec(context, "script.draft");
            return {ready: true, lastVerifiedAt: deps.now()};
          } catch (error) {
            return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
          }
        },
      }),
      publication: combinePublicationResultAdapters(createPublicationCreativeResultAdapter({
        service: publicationResultsService,
        async probeTextGeneration(context) {
          try {
            await resolveModelSpec(context, "copy.generate");
            return {ready: true, lastVerifiedAt: deps.now()};
          } catch (error) {
            return {ready: false, reasonCode:codexCapabilityReasonSchema.safeParse((error as {code?:unknown})?.code).data??"MODEL_NOT_CONFIGURED", lastVerifiedAt: deps.now()};
          }
        },
      }), publicationCoverAdapter),
    },
    now: deps.now,
  });
  const outputConversionsService=createOutputConversionsService(db,{projects:projectsService,articles:articlesService,graphicPosts:graphicPostsService,
    source:createConversionSourceService({projects:projectsService,articles:articlesService,graphicPosts:graphicPostsService,outputScripts:outputScriptsService}),
    results:creativeResultsService,assertReuseImageFile:(context,assetId,fileId)=>assetsService.assertAssetFileOwned(context,assetId,fileId,true),now:deps.now,nextId:()=>deps.nextId("conversion-bundle")});
  const creativeResults = createCreativeResultsTransport(() => creativeResultsService,()=>outputConversionsService);

  const readCurrentScriptRefForReview = async (
    ctx: RequestContext,
    projectId: string,
  ): Promise<{ artifactId: string | null; artifactVersion: number }> => {
    const script=await readConfirmedProjectScript(ctx,projectId);
    if(script===null)return {artifactId:null,artifactVersion:0};
    const version=(await artifactsService.listVersions(ctx,script.artifactId)).find(row=>row.id===script.versionId);
    if(!version)throw new Error("确认稿版本不存在");
    return {artifactId:script.artifactId,artifactVersion:version.versionNumber};
  };

  // T-086 审核门 service + transport(reviewRules.* + scriptReviews.*)。scriptReviews.trigger
  // 经注入的 AI 端口起 script.review ai_task。**关键**:审核门 op 不经 ai transport 的
  // ai.tasks.create 拦截(它直调 aiService.createTask),故 createTask 起任务后必须在此显式
  // 接入后台 dispatch(dispatchScriptReview,下方 resolveModelSpec 后赋值),否则任务只 queued
  // 不跑 L1 lint + L2 语义审。best-effort:dispatch 触发失败不回滚已建任务(诚实:任务留 queued
  // 可重试),但正常路径 dispatchScriptReview 恒已赋值(请求晚于 build)。
  const reviewGateService = createReviewGateService({
    db,
    now: deps.now,
    nextId: deps.nextId,
    script: { getCurrentScriptRef: readCurrentScriptRefForReview },
    ai: {
      createTask: async (ctx, body) => {
        const task = await aiService.createTask(ctx, body);
        if (task && (task as { taskType?: string }).taskType === "script.review") {
          const t = task as {
            id: string | number;
            projectId?: string | null;
            inputData?: Record<string, unknown> | null;
          };
          void dispatchScriptReview?.(ctx, {
            id: String(t.id),
            projectId: typeof t.projectId === "string" ? t.projectId : null,
            inputData: (t.inputData ?? {}) as Record<string, unknown>,
          });
        }
        return task;
      },
    },
  });
  const reviewGate = createReviewGateTransport(() => reviewGateService);

  // Positioning (module 17, Wave 5): the service builds a per-ctx user-scoped repo
  // over the shared db (the repo bakes userId in; the service mints one per request).
  // The transport returns this ONE shared service. The PositioningGate's project
  // subject reaches Projects ONLY through the injected PositioningProjectsPort (no
  // cross-module repo import, SPEC §22), satisfied here by the Projects public
  // repo's ownership-gated get (a cross-user / unknown projectId throws
  // OwnershipError → 404 BEFORE the gate scores). The AI 定位演进回流 formalizes
  // through positioningService.upsertProfile + createStatementVersion (createdByType:'ai')
  // — WIRED (Plan Phase A): the AI module's `positioning_profile` confirm branch calls
  // these via the AiPositioningPort below, fed by the positioning.generate runner. (OQ2
  // closed.) positioning owns no candidate state machine (C-3). Clock/ids share the
  // deterministic `deps`
  // (createSeq keeps profile/posstmt ids collision-free across requests).
  const positioningOwnerDeps:Parameters<typeof createPositioningService>[0] = {
    db,
    now: deps.now,
    nextId: deps.nextId,
    projects: {
      getProjectSubject: async (ctx, projectId) => {
        // projectsRepo.get gates the project's ownership (cross-user / unknown →
        // OwnershipError → 404) and returns the title/brief the scorer reads.
        const row = await projectsRepo.get(ctx, projectId);
        return { title: row.title, brief: row.brief };
      },
      listWorkIds: async (ctx) => {
        const rows = await projectsRepo.list(ctx);
        return rows.map((row) => row.id);
      },
    },
    // T-652 复用全局唯一的联网检索端口。闭包只在用户显式点击“联网补充”后执行；
    // service 只传用户确认过的短 query，不会拼接访谈答案、作品或账号资料。
    research: {
      // 定位前采是面向普通用户的内置能力：固定走随包浏览器检索，不读取已经
      // 从设置 UI 隐藏的 web.search/search.default 旧配置。否则本机残留一个
      // 失效 provider 时会在打开浏览器前直接报错，且无法自动回退(T-686)。
      search: (ctx, query, opts) =>
        positioningResearchSearchPort(ctx, query, opts),
    },
    // T-521：清理事件进入 sidecar 结构化日志，只记内部归属 ID + 旧值 hash，
    // 不记录 statusNote 原文。实际写库仍只发生在 Positioning service 内。
    auditLegacyStatusNoteCleanup: (event) => {
      process.stdout.write(`[positioning-audit] ${JSON.stringify(event)}\n`);
    },
  };
  const workPositioningFor=(store:typeof db)=>createPositioningService({...positioningOwnerDeps,db:store,projects:{
    getProjectSubject:async(c,id)=>{const row=await workProjectsFor(store).getProject(c,id);return {title:row.title,brief:row.brief};},
    listWorkIds:async c=>(await createProjectRepository(store).list(c)).map(row=>row.id),
  }});
  const positioningService = createPositioningService(positioningOwnerDeps);
  const positioning = createPositioningTransport(() => positioningService);

  // [T-081②/T-521] 通用最近项目分页读：Project 提供 source/lifecycle，Publishing 窄读
  // port 提供 canonical publishedAt；review 绝不作为发布状态判据。
  const listRecentProjects = async (
    c: RequestContext,
    opts: { limit: number; offset: number },
  ) =>
    listRecentProjectsWithPublicationFacts(c, opts, {
      listProjects: (ctx) => projectsRepo.list(ctx),
      listOutputRefsByProjects: (ctx, projectIds) =>
        projectsService.listOutputRefsByProjects(ctx, projectIds),
      listPublicationsByOutputIds: (ctx, outputIds) =>
        publishingService.listPublicationsByOutputIds(ctx, outputIds),
    });
  // [T-578/T-595] 定位投影直接消费源边界归一后的 publication 域，
  // 只保留有真实 publishedAt 的 published 行并按其新→旧。
  // 后台 runner 与对话 runner 绑定下面同一个 reader 对象，避免再次分叉。
  const listPositioningWorks = async (
    c: RequestContext,
    opts: { limit: number; offset: number },
  ) =>
    listPositioningWorksWithPublicationFacts(c, opts, {
      listProjects: (ctx) => projectsRepo.list(ctx),
      listOutputRefsByProjects: (ctx, projectIds) =>
        projectsService.listOutputRefsByProjects(ctx, projectIds),
      listVisiblePublicationsByOutputIds: (ctx, outputIds) =>
        publishingService.listPublicationsByOutputIds(ctx, outputIds),
    });
  const positioningWorksReader = { listProjects: listPositioningWorks };
  const readProjectRadarDraftSeed = async (
    c: RequestContext,
    projectId: string,
  ): Promise<string | null> => {
    const project = await projectsRepo.get(c, projectId);
    return contentRadarDraftSeedOf(project.briefDetail);
  };

  // 复盘对象 reader 工厂 (T-039a) —— 读「本次复盘的这一条作品」的真材料(标题/文案/数据/评论),
  // 供 review.analyze 路径(后端 task runner + ChatBox 对话复盘)注入 review.insights prompt,让复盘
  // 扣住真实内容归因而不是账号级泛论。全部 best-effort、诚实空兜底(读不到 → 空,绝不塞假),且**复用
  // 数据底座既有读法**:标题走 projectsRepo.get(带 ownership 门),文案走 output_script transcript
  // artifact(与 reconstruct-runner 的 getTranscript 同法),数据走 analytics 最新 snapshot rawMetrics
  // (播放优先 views 回退 plays,与 dashboard 同口径),评论走 candidateService.listSignals 里 source
  // 含 comment 的信号。绑到 creative-context 的 ReviewSubjectReader 端口。
  const makeReviewSubjectReader = () => createReviewSubjectContext({trafficService,projectsService,publishingService,analyticsService,candidateService,artifactsService,selectReadableProjectScriptArtifact,readConfirmedProjectReviewScript,readProjectRadarDraftSeed});

  // [T-270] 立项 Brief reader 工厂(单一真值)—— 读项目 brief_detail jsonb 的全核心字段(画幅 +
  // 核心信息/内容目标/内容形式/目标受众/成功标准),供 creative-context 渲成立项硬锚段。dispatch 路径
  // script.draft 与对话路径(runtime.context → chat)共用同一份读法,不造影子。
  // 病根:此前 dispatch 内联 briefReader 只投影 orientation + 对话路径根本没绑 brief → brief 核心字段
  // 从读取端就被丢。best-effort:读不到 → null(绝不阻塞写文案)。
  const makeBriefReader = () => createBriefContext({projectsService});

  // [T-146 切片 c/d] 项目素材 reader —— 读**当前项目**挂载的用户上传 document 素材(带 per-project
  // priority + 文档抽取投影),供写文案(script.draft)硬约束注入 + 搜索(gatherMaterials)深度结合。
  // 读法:materialLinksService.list(projectId) → 取 entityType='asset' 的边(带 priority)→ 逐个
  // assetsService.getAsset + listFilesByIds 取当前文件(materialSummary 在 mediaMetadata)→ 组装
  // ProjectMaterial。只保留 document 类且解析成功/有内容的(失败/非文档不进,不冒充可读)。全程 best-
  // effort:任一素材读失败只跳过该条(不牵连其它、不阻断节点)。与既有 assetsReader/复盘 reader 同
  // 「per-ctx 公开 service 读法」,不造影子 repo。
  const makeProjectMaterialsReader = () => createProjectMaterialsContext({assetsService,materialLinksService});

  // 编导/生成读到的账号画像只取当前账号组在组账号（不串主号组）。
  const groupScopedAccounts = scopeAccountListToGroup((c,q:Parameters<typeof platformAccountService.listAccounts>[1])=>platformAccountService.listAccounts(c,q),(c,id)=>accountGroupService.get(c,id));
  const makeGenerationReaders = () => createGenerationContextReaders({candidateService,assetsService,knowledgeService,positioningService,learningsService,platformAccountService:groupScopedAccounts,projectIntelligenceReferences,knowledgeSearchRuntime,makeBriefReader,makeReviewSubjectReader,makeProjectMaterialsReader,thesisReader,contractReader,outlineReader,artifactOriginReader});

  // 创建只负责唤醒对应执行 owner；租约与冻结快照由该 owner 领取一次。
  const ai: Transport = {
    async request(endpoint, input, ctx) {
      const res = await aiBase.request(endpoint, input, ctx);
      if ((endpoint.id === "ai.tasks.create" || endpoint.id === "ai.predictionLocks.start") && ctx) {
        const data=(res as { data?: Record<string, unknown> }).data;
        const task=endpoint.id==="ai.predictionLocks.start"?data?.task as Record<string,unknown>|null|undefined:data;
        if (
          !task ||
          (typeof task.id !== "string" && typeof task.id !== "number")
        ) {
          return res;
        }
        // 幂等命中终态或在途任务只回读，不重新领取、取消或覆盖原结果。
        if (task.status !== "queued") return res;
        const execution = task.taskType==="benchmark.transcribe" && task.status==="queued"
          ? benchmarkTranscription.prepare(ctx,String(task.id)).then(mapped=>{recoveryWake?.wake("benchmark");return mapped;})
          : task.taskType==="transcribe.douyin" && task.status==="queued"
          ? dispatchTranscribeTask(ctx,String(task.id))
          : task.taskType==="asset.generate" && task.status==="queued"
          ? dispatchAssetTask(ctx,String(task.id))
          : agenticBusiness.supports(String(task.taskType)) && task.status === "queued"
          ? (agenticWorker ? agenticBusiness.prepare(ctx,String(task.id)).then(()=>{agenticWorker.start();}) : Promise.reject(new Error("自主执行服务未就绪，请修复或更新应用")))
          : businessExecution.supports(String(task.taskType)) && task.status === "queued"
          ? (modelWorker ? businessExecution.prepare(ctx,String(task.id)).then(()=>{modelWorker.start();}) : Promise.reject(new Error("生成服务未就绪，请修复或更新应用")))
          : String(task.taskType).startsWith("scheduled.")
          ? dispatchScheduledCollection(ctx,{id:String(task.id),taskType:String(task.taskType),inputData:(task.inputData??{}) as Record<string,unknown>})
          : Promise.reject(new Error(`任务类型未注册执行服务：${String(task.taskType)}`));
        void execution.catch(async (error) => {
          if(stoppingPreparation)return;
          const message =
            error instanceof Error ? error.message : String(error);
          await aiService
            .markFailed(ctx, String(task.id), message)
            .catch(() => undefined);
        });
      }
      // 公开 CLI 和页面共用持久聊天 Worker；此时消息与 chat.run 已原子提交。
      if (endpoint.id === "ai.conversations.messages.create" && ctx) {
        const message = (res as {data:{modelMetadata?:{chatTaskId?:unknown}}}).data;
        if(typeof message.modelMetadata?.chatTaskId!=="string")throw new Error("聊天任务未保存");
        chatRuntime.durable.start();
      }
      return res;
    },
  };

  // [T-255a] Execution 执行层装配(脑手分离,SPEC 2026-07-11 execution-layer §2)。
  // 存储复用 ai_tasks(taskType `exec.*`,六态+步骤流+结果表现成,零新表);模块本体
  // 零 db 依赖 —— AI 端口走 aiService,产物入库走 assetsService(SOLE object-storage
  // caller)。executor 注册表:demo `echo.manifest` 先行(框架自检),T-254a 在
  // registerBuiltinExecutors 追加 video.render。
  const executorRegistry = createExecutorRegistry();
  // 请求期只读已完成装配的真实定义；初始化期间不提前访问后置服务。
  let supportsAgenticPublicTask = (_taskType: string): boolean => false;
  const videoVisualReviewService=createExecutionVideoVisualReviewService(db,{now:deps.now,entryPath:resolveVideoVisualReviewWorkerPath,
    resolvePiModelSpec:async(c,owner)=>{
      const runtime=await aiService.getTaskRuntimeData(c,owner.aiTaskId),route=readFrozenModelRoute(runtime,'vision','asset.classify');
      if(route){if(route.readiness==='unavailable')return null;return resolveFrozenExecutionSpec(c,route);}
      const authority=pinModelAuthority(await readChannelModelAuthority());
      if(!matchesPinnedModelAuthority(runtime,authority))throw Object.assign(new Error('MODEL_AUTHORITY_CHANGED'),{code:'MODEL_AUTHORITY_CHANGED'});
      try{return await taskModelAuthorityScope.run(authority,async()=>{
        const spec=await resolveMultimodalSpec(c,'asset.classify');
        return {apiFormat:'openai_chat' as const,baseUrl:spec.baseUrl??'https://api.siliconflow.cn/v1',token:spec.token,model:spec.model};
      });}catch(err){if(err instanceof Error&&err.name==='MultimodalConfigError')return null;throw err;}
    },
  });
  // [T-281] 注入 Chromium 下载器:未装时 video.render 自动 `playwright install chromium`
  //   (复用 douyin 的 frontend-context 实现,解析基准对;executor 在 backend chunk 里 resolve
  //   playwright 会「too dynamic」运行时崩)。下载 ~340MB 前后回步骤流报诚实进度,装过秒过。
  registerBuiltinExecutors(executorRegistry, {
    videoDownloadChromium: async (onProgress) => {
      onProgress?.("首次渲染需下载 Chromium(~340MB),下载中…(之后共享缓存,秒过)");
      await (await loadDouyinCdp()).ensureChromiumInstalled();
      onProgress?.("Chromium 下载完成");
    },
    // [T-712] 成片抽帧视觉审核复用既有 asset.classify/vision.default。只在已配置时
    // 调一次受控 VLM 端口；未配置返回 null，executor 记录 skipped 且不阻断成片。
    videoVisualReview:videoVisualReviewService.review,
  });
  const executionWorkspacesRoot = resolveWorkspacesRoot();
  const executionService = createExecutionService({
    resolveOutputProjectId:(ctx,outputId)=>projectsService.getProjectIdByOutput(ctx,outputId),
    ai: {
      createTask: (c, body) => aiService.createTask(c, body),
      getTask: (c, taskId) => aiService.getTask(c, taskId),
      listTasks: (c, page) => aiService.listTasks(c, page),
      listResults: (c, taskId) => aiService.listResults(c, taskId),
      recordAuxResult: (c, taskId, input) =>
        aiService.recordAuxResult(c, taskId, input),
      confirmTask: (c, taskId) => aiService.confirmTask(c, taskId),
      markSucceeded: (c, taskId) => aiService.markSucceeded(c, taskId),
      cancelTask: (c, taskId) => aiService.cancelTask(c, taskId),
    },
    assets: {
      // 采纳入库:沙箱 out/ 实体 → 对象存储 + asset 行(与 asset.generate 同一直写链)。
      createGeneratedAsset: async (c, input) => {
        const row = await assetsService.createGeneratedAsset(c, input);
        return { id: row.id };
      },
    },
    hasExecutor: (t) => executorRegistry.has(t) || supportsAgenticPublicTask(t),
    // [T-256b] 判定规则建任务端 gate:taskType 命名判定的循环类型必须与其 executor 声明一致
    // (agentic 定义在下方装配完成后供请求期读取，不改确定性 registry)。
    loopTypeOf: (t) => supportsAgenticPublicTask(t) ? "agentic" : executorRegistry.loopTypeOf(t),
    workspacesRoot: executionWorkspacesRoot,
    // 丢弃在跑任务 → 中止其 executor(abort signal 贯通,T-239c 模式)。
    abortRun: abortExecutionTask,
  });
  const persistentTaskService = createPersistentTaskService(db, {
    prepareModelAuthority:async(c,input)=>{
      let family:RoutingFamily|null=input.kind==='transcribe'?'audio':input.kind==='topic_preview'||input.kind==='script_candidate'?'text':null;
      // 仅明确授权的转写父步骤需要audio；纯分享/采集/数据库任务不访问官方模型。
      if(input.kind==='share_import'&&input.payload.transcribeAfterImport===true)family='audio';
      return family?prepareModelAuthority(c,family):undefined;
    },
    resolveRootExecutionRoute:(c,_input,tx)=>resolveRootExecutionRoute(c,tx),
    now: deps.now,
    nextId: deps.nextId,
  });
  // T-482 startup recovery：上次进程退出时仍持有租约的任务，按 checkpoint / attempt
  // 预算回到队列或诚实失败；控制请求则收敛到 paused / cancelled。
  // 启动时一次性把旧版本遗留的无副作用模型 unknown_result 沿原调用键续跑；
  // 带外部副作用的未知调用仍保持待对账，不做盲重放。
  await retireLegacyRadarUpgrades(db,deps.now());
  await persistentTaskService.recoverExpiredLeases({includeSafeUnknownResults:true});
  const executionBase = createExecutionTransport(
    () => executionService,
    () => persistentTaskService,
  );
  let createTopicFromIntelligence: NonNullable<Parameters<typeof createIntelligenceService>[1]["topics"]>["create"] = async () => {
    throw new Error("CandidateServiceNotReady");
  };
  let platformAccountServiceForCollectors: PlatformAccountService | null =
    null;
  const requirePlatformAccountServiceForCollectors = () => {
    if (!platformAccountServiceForCollectors) {
      throw new Error("PlatformAccountServiceNotReady");
    }
    return platformAccountServiceForCollectors;
  };
  const intelligenceService = createIntelligenceService(db, {
    now: deps.now,
    nextId: deps.nextId,
    tasks: persistentTaskService,
    positioning: {
      getVersion: async (ctx, positioningVersionId) => {
        const statement = await positioningService.getStatement(
          ctx,
          positioningVersionId,
        );
        return {
          id: statement.id,
          oneLiner: statement.oneLiner,
          keywords: statement.keywords,
        };
      },
      getCurrentSnapshot: async (ctx) => {
        const center = await positioningService.readPositioningCenter(ctx);
        const statement = center.currentStatement;
        const masterSnapshot = statement?.masterSnapshot;
        if (!statement || !masterSnapshot) return null;
        return {
          id: statement.id,
          oneLiner: statement.oneLiner,
          keywords: statement.keywords,
          masterSnapshot: {
            persona: masterSnapshot.persona,
            field: masterSnapshot.field,
            audience: masterSnapshot.audience,
            differentiation: masterSnapshot.differentiation,
            capabilities: masterSnapshot.capabilities,
            facets: masterSnapshot.facets,
            downstreamRules: masterSnapshot.downstreamRules,
          },
        };
      },
    },
    topics: {
      create: (ctx, input) => createTopicFromIntelligence(ctx, input),
    },
    collectorAccounts: {
      listCollectorAccounts: async (ctx) => {
        const { rows } =
          await requirePlatformAccountServiceForCollectors().listAccounts(
            ctx,
            { platform: "douyin", limit: 1_000, offset: 0 },
          );
        return rows.map((row) => ({
          accountId: row.id,
          accountHandle: row.accountHandle,
          platform: row.platform,
          status: row.status,
        }));
      },
      getCollectorAccount: async (ctx, accountId) => {
        try {
          const row =
            await requirePlatformAccountServiceForCollectors().getAccount(
              ctx,
              accountId,
            );
          return {
            accountId: row.id,
            accountHandle: row.accountHandle,
            platform: row.platform,
            status: row.status,
          };
        } catch (error) {
          if (error instanceof OwnershipError) return null;
          throw error;
        }
      },
    },
  });
  const projectIntelligenceReferences =
    createProjectIntelligenceReferenceService(db, {
      now: deps.now,
      nextId: deps.nextId,
      projects: {
        assertExists: async (ctx, projectId) => {
          await projectsBaseTransport.request(
            ENDPOINTS.getProject,
            {
              params: { projectId },
              query: undefined,
              body: undefined,
            },
            ctx,
          );
        },
      },
    });
  const projectScriptCandidates = createProjectScriptCandidateService({
    tasks: persistentTaskService,
    references: projectIntelligenceReferences,
    artifacts: {
      listProjectArtifacts: (ctx, projectId) =>
        artifactsService.listProjectArtifacts(ctx, projectId),
      createArtifact: (ctx, input) =>
        artifactsService.createArtifact(ctx, input),
      listVersions: (ctx, artifactId) =>
        artifactsService.listVersions(ctx, artifactId),
      createVersion: (ctx, artifactId, input) =>
        artifactsService.createVersion(ctx, artifactId, input),
    },
    similarity:createScriptSimilarityEvaluator({
      tasks:persistentTaskService,references:projectIntelligenceReferences,ai:aiService,
      prepare:(c,id)=>businessExecution.prepare(c,id),
      wake:()=>{if(!modelWorker)throw new Error("生成服务未就绪");modelWorker.start();},
    }),
  });
  const intelligenceGeneration=createIntelligenceGenerationBridge(db,{
    entryPath:resolveIntelligenceGenerationWorkerPath,tasks:persistentTaskService,resolveModelSpec:(c,capability,owner)=>resolveModelSpec(c,capability,owner),
    resolveSkillSnapshot:(c,ids)=>{
      if(!resolveEffectiveSkillSnapshotForRuntime)throw new Error("Skill 服务未就绪");
      return resolveEffectiveSkillSnapshotForRuntime(c,ids);
    },now:deps.now,
  });
  const {projectScriptGenerator,topicPreviewGenerator}=intelligenceGeneration;
  let recoveryWake:ReturnType<typeof createRecoveryWakeCoordinator>|undefined;
  const projectScriptRunnerDeps={tasks:persistentTaskService,references:projectIntelligenceReferences,generator:projectScriptGenerator};
  const preparationChat=createProjectPreparationChat(db,{...deps,assemble:(c,snapshot,options)=>prepareChatReply(chatRuntime,c,snapshot,{executionEngine:options.executionEngine,executionRoute:options.executionRoute,chatContext:{surface:'project',projectId:snapshot.conversation.projectId,selection:{kind:'project',ids:[snapshot.conversation.projectId!]}}})});
  const preparationApplication=createProjectPreparationApplication(db,{...deps,tasks:persistentTaskService,intelligence:intelligenceService,
    submitBrief:async(c,input)=>{const result=await preparationChat.submit(c,input);chatWorker?.start();return result;},
    readBrief:preparationChat.read,
    async readTranscriptFile(c,input,store){
      const assets=createAssetsService(createAssetRepository(store,deps),objectStorageForStore(store),deps);
      await assets.assertAssetFileOwned(c,input.assetId,input.assetFileId,false);
      const asset=await assets.getAsset(c,input.assetId),[file]=await assets.listFilesByIds(c,[input.assetFileId]);
      if(!file||file.assetId!==asset.id||asset.currentFileId!==file.id||file.fileSize>2*1024*1024||!asset.name.toLowerCase().endsWith(`.${input.format}`))throw new Error('来源附件版本或格式不符');
      const blob=await assets.getAssetBytes(c,asset.id);if(!blob||blob.bytes.byteLength>2*1024*1024)throw new Error('来源附件不可读取或过大');
      return {text:new TextDecoder('utf-8',{fatal:true}).decode(blob.bytes),fileName:asset.name};
    },
    submitProjectTranscript:async(c,input,referenceId)=>{
      const task=await submitProjectPreparationTranscription(aiOwnerDeps,c,{projectId:input.project.id,attemptId:`preparation:${input.claim.task.id}:${Number((input.claim.payload as {inputRevision?:number}).inputRevision??0)}`},{claim:input.claim,referenceId});
      const mapped=await transcribeBusiness.prepare(c,task.id);if(mapped.legacy)throw new Error('原转写保留旧执行记录，请核对后继续');
      const runtime=await aiService.getTaskRuntimeData(c,task.id),proof=runtime.preparationParentProof as {parentTaskId?:string}|undefined;
      if(!stoppingPreparation)modelWorker?.start();return {childTaskId:mapped.executionTaskId,businessTaskId:task.id,shared:proof?.parentTaskId!==input.claim.task.id};
    },
  });
  projectPreparationRef.current=preparationApplication.preparation;
  const topicPreviewRunnerDeps = {
    tasks: persistentTaskService,
    intelligence: intelligenceService,
    generator: topicPreviewGenerator,
    projectGenerator:topicPreviewGenerator,projectPreparation:preparationApplication.generation,
  };
  const transcriptSourceRecovery=createTranscriptSourceRecoveryService(db,deps);
  const intelligenceBase = createIntelligenceTransport(
    () => intelligenceService,
    () => projectIntelligenceReferences,
    () => projectScriptCandidates,
    createEveryInfraRadar(db, {
      now: deps.now,
      assertWorkspaceReadable: intelligenceService.assertWorkspaceReadable,
      async client(ctx) {
        const credentials = await integrationCredentials.resolveEveryInfra(ctx);
        if (!credentials) throw new EveryInfraError("EVERYINFRA_NOT_CONFIGURED");
        return new EveryInfraClient(credentials);
      },
    }),
  );
  const fetchIntelligenceFeed = async (url: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    let current = url;
    let discoveredFeed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), executionTimeoutMs(15_000));
    try {
      for (let hop = 0; hop <= 6; hop += 1) {
        await assertUrlAllowed(current);
        const response = await fetch(current, {
          signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
          redirect: "manual",
          headers: {
            accept:
              "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
          },
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location || hop === 6) {
            throw Object.assign(new Error("RSS 重定向无效或次数过多"), {
              name: "RssHttpError",
            });
          }
          current = new URL(location, current).toString();
          continue;
        }
        if (!response.ok) {
          throw Object.assign(new Error(`RSS HTTP ${response.status}`), {
            name: "RssHttpError",
          });
        }
        const announced = Number(response.headers.get("content-length"));
        if (Number.isFinite(announced) && announced > 5 * 1024 * 1024) {
          throw Object.assign(new Error("RSS 响应超过 5MB"), {
            name: "RssResponseTooLargeError",
          });
        }
        const xml = await response.text();
        if (new TextEncoder().encode(xml).byteLength > 5 * 1024 * 1024) {
          throw Object.assign(new Error("RSS 响应超过 5MB"), {
            name: "RssResponseTooLargeError",
          });
        }
        if (!isSyndicationFeed(xml) && !discoveredFeed) {
          const discovered = discoverSameOriginFeedUrl(xml, current);
          if (discovered) {
            discoveredFeed = true;
            current = discovered;
            continue;
          }
        }
        return { xml, finalUrl: current };
      }
      throw Object.assign(new Error("RSS 重定向次数过多"), {
        name: "RssHttpError",
      });
    } finally {
      clearTimeout(timer);
    }
  };
  const intelligenceSourceAdapter = createIntelligenceSourceAdapter({
    now: deps.now,
    fetchProfileWorks: async ({
      collectorAccountId,
      externalAccountId,
      signal,
    }) => {
      const rows = await (await loadDouyinCdp()).fetchDouyinUserPosts({
        authDir: await douyinAuthDirFor(collectorAccountId, signal),
        secUid: externalAccountId,
        signal,
        maxPages: 100,
        strictEvidence: true,
        gateway: douyinGateway,
      });
      return rows;
    },
    fetchFavoriteWorks: async ({ ctx, collectorAccountId, folderId, signal }) => {
      const cdp = await loadDouyinCdp();
      const authDir = await douyinAuthDirFor(collectorAccountId, signal);
      const diagnostics = {
        requestId: ctx.requestId,
        accountId: collectorAccountId,
      };
      let collectsId = folderId;
      // 旧收藏来源只保存了用户看到的收藏夹名称（例如“选题”），不是抖音
      // collects_id。直接把名称传给 video/list 永远采不到数据。登录恢复后先
      // 读取真实收藏夹列表并按“稳定 ID 优先、精确名称兼容”解析，再抓作品。
      if (!/^\d{8,}$/.test(folderId)) {
        const folders = await cdp.fetchDouyinCollectsFolders({
          authDir,
          signal,
          strictEvidence: true,
          gateway: douyinGateway,
          diagnostics,
        });
        const normalized = folderId.trim();
        const matched = folders.find(
          (folder) =>
            folder.collectsId === normalized ||
            folder.name.trim() === normalized,
        );
        if (!matched) {
          throw Object.assign(
            new Error("已绑定收藏夹在当前抖音账号中不存在"),
            {
              name: "DouyinFavoritesFolderMissingError",
              code: "FOLDER_MISSING",
            },
          );
        }
        collectsId = matched.collectsId;
      }
      return cdp.fetchDouyinCollectsVideos({
        authDir,
        collectsId,
        signal,
        maxItems: 1_000,
        strictEvidence: true,
        gateway: douyinGateway,
        diagnostics,
      });
    },
    readWeb: async ({ ctx, url, signal }) => {
      const domain = webDomainFromUrl(url);
      return readWebUrlSidecar(
        url,
        { authDir: webAuthDirFor(domain), signal },
        {
          openContext: () =>
            openPooledReaderContext(ctx, domain, { signal }) as never,
        },
      );
    },
    fetchFeed: ({ url, signal }) => fetchIntelligenceFeed(url, signal),
    parseFeed,
    fetchDouhot: async ({ collectorAccountId, keyword, board, signal }) =>
      (await loadDouhotCdp()).fetchDouhotLowFollowerBreakout({
        authDir: await douyinAuthDirFor(collectorAccountId, signal),
        keyword,
        board,
        signal,
      }),
  });
  const sourceRunnerDeps = {
    tasks: persistentTaskService,
    intelligence: intelligenceService,
    adapter: intelligenceSourceAdapter,
    now: deps.now,
  };
  let intelligenceTranscriptRunnerDeps:
    | IntelligenceTranscriptRunnerDeps
    | null = null;
  const shareImportRunnerDeps = {
    tasks: persistentTaskService,
    intelligence: intelligenceService,
    now: deps.now,
    onTranscriptTasksQueued: (_ctx:RequestContext,taskIds:string[]):void=>{
      if(taskIds.length)recoveryWake?.wake("transcribe");
    },
    fetcher: {
      fetch: async (
        ctx: RequestContext,
        input: { shareText: string; capturedAt: string; signal?:AbortSignal },
      ) => {
        const cdp = await loadDouyinCdp();
        const target = await cdp.resolveDouyinShareTarget(input.shareText,{signal:input.signal});
        const parsed = await cdp.fetchDouyinSharedItem({
          signal:input.signal,
          awemeId: target.awemeId,
          canonicalUrl: target.canonicalUrl,
          authDir: await douyinAuthDirFor(ctx.accountId,input.signal,ctx.userId),
          capturedAt: input.capturedAt,
          gateway: douyinGateway,
        });
        return {
          shareUrl: target.shareUrl,
          resolvedUrl: target.resolvedUrl,
          item: parsed.item,
          browserSessionRef: `douyin-profile:${ctx.accountId}`,
        };
      },
    },
  };
  const dispatchIntelligenceRun = (
    ctx: RequestContext,
    result: unknown,
  ): void => {
    const data = (result as {
      data?: {
        source?: { id?: unknown };
        run?: { id?: unknown; sourceId?: unknown };
        task?: { id?: unknown; status?: unknown };
      };
    }).data;
    const sourceId =
      typeof data?.source?.id === "string"
        ? data.source.id
        : typeof data?.run?.sourceId === "string"
          ? data.run.sourceId
          : null;
    if (
      sourceId &&
      typeof data?.run?.id === "string" &&
      typeof data?.task?.id === "string" &&
      data.task.status === "queued"
    ) {
      recoveryWake?.wake("source_sync");
    }
  };
  const intelligence: Transport = createIntelligenceApplicationTransport({intelligenceBase,
assertWorkspaceReadable:(ctx)=>intelligenceService.assertWorkspaceReadable(ctx),
assertCollectorEligible:(ctx,id)=>intelligenceService.assertCollectorEligible(ctx,id),
getCollectorAccount:(ctx,id)=>requirePlatformAccountServiceForCollectors().getAccount(ctx,id),
previewProfile:async (collectorAccountId:string, externalAccountId:string, canonicalUrl:string)=>(
          await loadDouyinCdp()
        ).previewDouyinUserProfile({
          authDir: await douyinAuthDirFor(collectorAccountId),
          secUid: externalAccountId,
          canonicalUrl,
          maxPages: 1,
          strictEvidence: true,
          gateway: douyinGateway,
        }),
readFavoriteFolders:async (ctx:RequestContext, collectorAccountId:string)=>(
          await loadDouyinCdp()
        ).fetchDouyinCollectsFolders({
          authDir: await douyinAuthDirFor(collectorAccountId),
          strictEvidence: true,
          gateway: douyinGateway,
          diagnostics: {
            requestId: ctx.requestId,
            accountId: collectorAccountId,
          },
        }),
fetchIntelligenceFeed,
isSyndicationFeed,
readWeb:(ctx,url)=>{const domain=webDomainFromUrl(url);return readWebUrlSidecar(url,{authDir:webAuthDirFor(domain)},{openContext:()=>openPooledReaderContext(ctx,domain) as never});},
isLoginRequiredError:error=>error instanceof WebReaderLoginRequiredError,
wake:kind=>recoveryWake?.wake(kind),
canWakeTranscript:()=>Boolean(intelligenceTranscriptRunnerDeps),
dispatchIntelligenceRun});
  // T-598：内容雷达不再自建 timer。到期发现由下方唯一 automation-driver 触发
  // `intelligence.sync`；本段只保留用户手动操作产生的持久 source_sync runner。

  // live dispatch 范式(MEMORY 铁律):create 落 queued 后 fire-and-forget 后台编排,
  // HTTP 立即返回,UI 轮询 execution.tasks.get / ai.tasks.steps.list。
  const dispatchExecution=(ctx:RequestContext,task:{id?:string;spec?:unknown;deterministicGeneration?:number})=>{
          const executionTaskId = task.id!;
          const probe=(task.spec as {taskType?:string})?.taskType==="media.probe";
          const agentic=agenticBusiness.supports(`exec.${(task.spec as {taskType?:string}|undefined)?.taskType}`);
          const runDeterministic=()=>runExecutionTask(ctx,{id:executionTaskId,inputData:{spec:task.spec},deterministicGeneration:task.deterministicGeneration},{ai:aiService,assets:{materializeAsset:(c,id,path,exact)=>assetsService.materializeAsset(c,id,path,exact)},registry:executorRegistry,workspacesRoot:executionWorkspacesRoot});
          const pending=probe ? runDeterministic() : agentic
            ? (agenticWorker ? agenticBusiness.prepare(ctx,executionTaskId).then(()=>{agenticWorker.start();}) : Promise.reject(new Error("自主执行服务未就绪，请修复或更新应用")))
            : runExecutionWithFrozenSkills(ctx, executionTaskId, (_signal,executionContext) =>
            runExecutionTask(
              executionContext,
              { id: executionTaskId, inputData: { spec: task.spec },deterministicGeneration:task.deterministicGeneration },
              {
                ai: aiService,
                assets: {
                  materializeAsset: (c, assetId, destinationPath, exact) =>
                    assetsService.materializeAsset(c, assetId, destinationPath, exact),
                },
                registry: executorRegistry,
                bindModelExecutionScope:videoVisualReviewService.freezeParentDeadline,
                workspacesRoot: executionWorkspacesRoot,
              },
            ),
          );
          void pending.catch(async (error) => {
            const message =
              error instanceof Error ? error.message : String(error);
            if(probe)await aiService.probeControl.markFailed(ctx,executionTaskId,task.deterministicGeneration ?? 0,message).catch(()=>undefined);
            else if(agentic)await aiService.markFailed(ctx,executionTaskId,message).catch(()=>undefined);
            else console.error("[execution] 冻结任务归属读取失败，未以当前筛选写入任务",message);
          });
  };
  let workbenchPublic:Transport;
  const execution: Transport = {
    async request(endpoint, input, ctx) {
      if((WORKBENCH_OP_IDS as readonly string[]).includes(endpoint.id))return workbenchPublic.request(endpoint,input,ctx);
      const res = await executionBase.request(endpoint, input, ctx);
      if(endpoint.id==="execution.tasks.command")recoveryWake?.wake();
      if (endpoint.id === "execution.tasks.create" && ctx) {
        const task = (
          res as { data?: { id?: string; status?: string; spec?: unknown; deterministicGeneration?:number } }
        ).data;
        if (task && typeof task.id === "string" && task.status === "queued") {
          dispatchExecution(ctx,task);
        }
      }
      return res;
    },
  };

  // [T-052 裁决③] Monetization service/transport 装配段已随变现中心物理删除(宪法 §8)。

  // Candidate (module 19, Wave 5): the service builds a per-ctx user-scoped repo over
  // the shared db (the repo bakes userId in; the service mints one per request). The
  // transport returns this ONE shared service. Peers are reached ONLY through injected
  // narrow ports (no cross-module repo import, SPEC §22), satisfied here by the peers'
  // public services / the shared projects repo:
  //   - projects.createProject → projectsService.createProject (promote → Project,
  //     Research-stage seed; ProjectsService stamps ctx.userId). The promotion returns
  //     the new project id so the FE can navigate to /projects/:id.
  //   - positioning.evaluateFit → positioningService.evaluateGate (subjectType
  //     "candidate", inline payload) → its deterministic 0–100 fit. SOFT dep: when the
  //     user has no positioning statement the gate throws GateSubjectError — swallow to
  //     null so the Candidate renders ungated (the page is not blocked by module 17).
  //   - ingestion.assertRunExists → ingestionService.getRun (RISK-005 — the run must
  //     be a REAL IngestionRun; cross-user / unknown → OwnershipError).
  // Clock/ids share the deterministic `deps` (createSeq keeps cand/sig/promo ids
  // collision-free across requests).
  const candidateService = createCandidateService({
    ensureProjectIntake:(c,id)=>projectIntake.ensureProject(c,{source:"topic",candidateId:id}),
    resolveCollectedPublication:async(ctx,id)=>{const row=await publishingService.resolveCollectedPublicationById(ctx,id);return row?{groupId:row.groupId??null,accountId:row.accountId}:null;},
    topicWorkspace:{assertProject:(c,id)=>projectsService.getProject(c,id),currentPositioningVersion:async c=>(await positioningService.readPositioningCenter(c)).currentStatement?.id??null},
    db,
    now: deps.now,
    nextId: deps.nextId,
    projects: {
      // promote → Project:转发 briefDetail 草稿,新项目落 brief 阶段(立项工作台)。
      createProject: async (ctx, cmd) => {
        const row = await projectsService.createProject(ctx, cmd);
        return { id: row.id };
      },
    },
    positioning: {
      evaluateFit: async (ctx, subject) => {
        try {
          const result = await positioningService.evaluateGate(ctx, {
            subjectType: "candidate",
            subjectId: "candidate-inline",
            candidate: {
              title: subject.title,
              angle: subject.angle,
              contentRole: subject.contentRole ?? undefined,
              productAnchorId: subject.productAnchorId ?? undefined,
            },
          });
          return result.positioningFit;
        } catch {
          // SOFT dep — no positioning statement yet (GateSubjectError) ⇒ ungated.
          // Return null so the Candidate renders without a fit; module 17 is not a
          // hard blocker (a one-shot backfill recomputes fit when positioning lands).
          return null;
        }
      },
    },
    ingestion: {
      assertRunExists: async (ctx, runId) => {
        await ingestionService.getRun(ctx, runId);
      },
    },
    // 选题中心总览 cross-module aggregates (topics.overview 出题依据 + 来源). Each binds to a
    // peer's PUBLIC service (no cross-module repo import). SOFT — the service catches any
    // rejection and degrades to 0/"" so the overview never blocks on a peer.
    overview: {
      // 定位领域一句 — the creator's positioning field (or one-liner) for the 出题依据 label.
      positioningLabel: async (ctx) => {
        const center = await positioningService.readPositioningCenter(ctx);
        return (
          center.profile?.field ||
          center.currentStatement?.oneLiner ||
          ""
        );
      },
      // 知识库条数 — count of the creator's KnowledgeItems (listKnowledge returns the rows).
      knowledgeCount: async (ctx) =>
        (await knowledgeService.listKnowledge(ctx)).length,
      // 历史爆款 (高表现作品数) — there is NO honest per-publication 高表现 read on the
      // Analytics public surface yet (getDashboardRollup is an account-wide rollup, not a
      // per-work threshold count). Rather than fabricate one, report 0 until Analytics
      // exposes a real 高表现 count (零造假 — no 对应数据源, count=0).
      highPerformerCount: async () => 0,
      // 复盘回流经验条数 — count of the creator's Learnings (复盘沉淀, drives 已发布回流 +
      // 项目复盘 source). listLearnings returns the page total.
      learningsCount: async (ctx) => {
        const { total } = await learningsService.listLearnings(ctx, {
          limit: 1,
          offset: 0,
        });
        return total;
      },
    },
    // [T-212d] 防茧房校准触发点:用户淘汰选题写原因后,后台 best-effort 跑淘汰原因蒸馏 →
    //   AI(runStructuredNode 绑 topic.preference)聚类偏好信号 → upsertTopicPreference 落库
    //   (护栏在 service 内强制:±10 封顶 / ≥3 例才升级 active)。fire-and-forget,不阻塞淘汰返回;
    //   失败只记日志。蒸馏端口/落库端口都绑 candidateService 自身的公开方法(同一 service,无跨模块 repo)。
    dispatchPreferenceDistill: (ctx) => {
      void topicPreferenceSubmission.submit(ctx).catch((err) => {
        console.error(
          "[topic-preference] 淘汰原因蒸馏触发失败(best-effort,不影响淘汰):",
          err,
        );
      });
    },
  });
  createTopicFromIntelligence = async (ctx, input) => {
    const candidate = await candidateService.createCandidate(ctx, {
      intelligenceTransformId: input.intelligenceTransformId,
      title: input.title,
      angle: input.angle,
      source: "benchmark",
      contentRole: input.contentRole,
      card: input.card,
      sourceReferences: input.sourceReferences,
    });
    return { id: candidate.id, adoptedTitle: candidate.title, adoptedDraftContentText: candidate.card.adaptedDraft?.contentText };
  };
  const candidateBase = createCandidateTransport(() => candidateService);
  const candidate: Transport = candidateBase;

  // Calibration (module 20, Wave 5–7): the service builds a per-ctx user-scoped repo
  // over the shared db (the repo bakes userId in; the service mints one per request).
  // The transport returns this ONE shared service. Peers are reached ONLY through
  // injected narrow ports (no cross-module repo import, SPEC §22):
  //   - ingestion.assertRunExists → ingestionService.getRun (§C-4/RISK-005 — the
  //     CalibrationResult.actualMetrics must trace to a REAL, owned IngestionRun;
  //     cross-user / unknown → OwnershipError → 404; no new external write path).
  //   - learnings.adjustConfidence → BEST-EFFORT no-op this wave: the Learnings public
  //     surface exposes no confidence-adjust write yet (plan OQ3 — a new public method is
  //     the lighter path, deferred). The seam is wired so the §6.3 feedback lands in ONE
  //     place the moment Learnings exposes it; swallow until then (the CalibrationResult
  //     remains the source of truth, so this is non-destructive — SPEC §11).
  // Clock/ids share the deterministic `deps` (createSeq keeps rubric/rubricver/pred/
  // calibres ids collision-free across requests).
  const calibrationService = createCalibrationService({
    assertLearningOwned:(ctx,id)=>learningsService.getLearning(ctx,id),
    assertSubjectOwned:async(ctx,subject)=>{if(subject.subjectType==="publication")return publishingService.getPublication(ctx,subject.subjectId);return projectsService.getOutput(ctx,subject.subjectId);},
    db,
    now: deps.now,
    nextId: deps.nextId,
    ingestion: {
      assertRunExists: async (ctx, runId) => {
        // getRun is the ownership-gated IngestionRun read (cross-user / unknown →
        // OwnershipError). RISK-005: reject 悬空 ingestionRunId before any
        // CalibrationResult references it.
        await ingestionService.getRun(ctx, runId);
      },
      // 手动回流:无采集 run 时,建一次 source='manual' 的真 run(§C-4 溯源不破)。
      ensureManualRun: async (ctx, idempotencyKey) =>
        ingestionService.ensureManualRun(ctx, idempotencyKey),
    },
    learnings: {
      // §6.3 confidence feedback bridge — no public adjust-write on the Learnings
      // surface this wave (OQ3); best-effort no-op seam wired for when it lands.
      adjustConfidence: async () => {},
    },
    // 校准中心总览 cross-module aggregates (calibration.overview 待校准内容 + 经验沉淀). Each
    // binds to a peer's PUBLIC service (no cross-module repo import, SPEC §22). SOFT — the
    // service catches any rejection and degrades to [] so the overview never blocks.
    overview: {
      // 待校准内容 — the user's content_outputs (per project) + publications (with title).
      // content_outputs carry no platform (未发布), so platform="" there; publications carry
      // their real platform. The service subtracts subjects that already have a locked
      // prediction. Best-effort: a peer read failure degrades the whole list to [].
      listSubjects: async (ctx) => {
        const subjects: Array<{
          subjectType: "content_output" | "publication";
          subjectId: string;
          title: string;
          platform: string;
        }> = [];
        // 数据底座(SPEC §1.4)portfolio 级让位:有 imported 真项目 → 待校准内容只列真实
        //   导入项目(及其作品/发布),演示 fixture 项目让位;无 imported → 全量(过渡期)。
        const hasImported = await projectsService.hasImportedProjects(ctx);
        const allProjects = await projectsRepo.list(ctx);
        const projectRows = hasImported
          ? allProjects.filter((p) => p.source === "imported")
          : allProjects;
        const allowedPubIds = hasImported
          ? new Set(await resolveImportedPublicationIds(ctx))
          : null;
        // content_outputs — iterate the (已让位的)项目集, then each project's outputs.
        for (const proj of projectRows) {
          const outputs = await projectsRepo.listOutputs(ctx, proj.id);
          for (const o of outputs) {
            subjects.push({
              subjectType: "content_output",
              subjectId: o.id,
              title: o.title,
              platform: "",
            });
          }
        }
        // publications — the user's recent publications with their resolved display title.
        //   有 imported 时只收真实导入作品对应的发布(allowedPubIds 过滤)。
        const pubs = await publishingService.getRecentPublicationsWithTitle(ctx, {
          limit: 100,
          offset: 0,
        });
        for (const p of pubs) {
          if (allowedPubIds && !allowedPubIds.has(p.id)) continue;
          // imported publication 无 revision → 标题回退到作品(content_output)真实标题。
          let title = p.title;
          if (!title) {
            try {
              const out = await projectsRepo.getOutput(ctx, p.contentOutputId);
              title = out.title;
            } catch {
              // 防御:保持空,落到下方平台兜底。
            }
          }
          subjects.push({
            subjectType: "publication",
            subjectId: p.id,
            title: title || `${p.platform} 发布`,
            platform: p.platform,
          });
        }
        return subjects;
      },
      // 经验沉淀 — the user's Learnings (复盘回流经验), newest first, capped.
      listLearnings: async (ctx, limit) => {
        const { rows } = await learningsService.listLearnings(ctx, {
          limit,
          offset: 0,
        });
        return rows.map((l) => ({
          id: l.id,
          title: l.title,
          insight: l.insight ?? "",
        }));
      },
    },
  });
  const calibration = createCalibrationTransport(() => calibrationService);

  // PlatformAccount (module 21, Wave 5–7): the service builds a per-ctx user-scoped repo
  // over the shared db (the service mints one per request; the repo bakes userId in).
  // The transport returns this ONE shared service. No external port + no peer fan-out —
  // accounts are pure local records (the secretReference is an opaque reference resolved
  // elsewhere; §7.1 + Settings precedent, never a raw token). The PUBLIC
  // assertOwnedAccount(ctx, accountId, platform) guard is the cross-module binding seam
  // Publishing/Projects call before stamping accountId (through index.ts, no cross-module
  // repo import). Clock/ids share the deterministic `deps` (createSeq keeps acct ids
  // collision-free across requests).
  const accountGroupService = createAccountGroupService({db, now: deps.now, nextId: deps.nextId});
  const accountGroup = createAccountGroupTransport(()=>accountGroupService,()=>createGroupMigrationService({db,...deps}),()=>createGroupResourceAccessService({db,now:deps.now}),()=>accountBindingStatusService);
  const localBindingStages:NonNullable<Parameters<typeof createAccountBindingService>[0]["localStages"]>={};
  const wechatWitnesses=(await import('@creatoros/ai-worker/platform/wechat-dom-witness')).createVerifiedWechatDomWitnesses();
  // 本机开发排障可选配置；图像仅由worker保存在受信私有/tmp目录，默认关闭。
  const privateFailureImageDir=process.env.NODE_ENV==='development'?process.env.CREATOROS_WECHAT_PRIVATE_FAILURE_IMAGE_DIR:undefined;
  const wechatSource=(await import('@creatoros/ai-worker/platform/wechat-browser-source')).createWechatBrowserSource({...wechatWitnesses,...(privateFailureImageDir?{privateFailureImageDir}:{})});
  const localBindingAvailable=(platform:string)=>['xiaohongshu','kuaishou','wechatVideo','wechatOfficial'].includes(platform)&&!!localBindingStages[platform as keyof typeof localBindingStages];
  // 与启动使用同一现存证明，公开只读不触发采集或任务恢复。
  const collectionPlanEvidence = async (c:RequestContext, account:{id:string;platform:string}) => {
    if(await accountGroupService.hasVerifiedBinding(c,account.id))return true;
    if((account.platform==='kuaishou'||account.platform==='xiaohongshu')&&await platformCollectionService.hasCredentialEvidence(c,account.id))return true;
    return account.platform==='douyin'&&await hasLegacyDouyinCredentialEvidence(await douyinAuthDirFor(account.id,undefined,c.userId));
  };
  const platformAccountService = createPlatformAccountService({
    collectionPlanEvidence,
    bindingCapabilities:async()=>["douyin","kuaishou","wechatVideo","wechatOfficial","xiaohongshu"].map(platform=>({platform:platform as import("@creatoros/contract").PlatformAccountCapabilitiesResource["platform"],bind:(platform==="douyin"||localBindingAvailable(platform))?{available:true,reason:"已接入平台登录与真实身份读取",method:"qr" as const}:{available:false,reason:"尚未接入该平台身份绑定",method:"none" as const},collect:{available:platform==="douyin"||localBindingAvailable(platform),reason:(platform==="douyin"||localBindingAvailable(platform))?(platform==="wechatVideo"||platform==="wechatOfficial"?"已接入后台原生报表采集":"已接入作品与明细采集"):"尚未接入该平台自动采集"},publish:{available:false,reason:"尚未接入自动发布"},draft:{available:false,reason:"尚未接入平台草稿保存"},manual:{available:true,reason:"可登记账号、导出物料与录入真实发布记录"}})),
    db,
    now: deps.now,
    nextId: deps.nextId,
  });
  platformAccountServiceForCollectors = platformAccountService;
  // 可信宿主环境配置，默认off；HTTP input不能指定授权、账号、目录或源码身份。
  const wechatNavigationDiagnosis=createWechatNavigationDiagnosis({
    configuration:()=>process.env.CREATOROS_WECHAT_NAVIGATION_DIAGNOSIS_CONFIG,
    assertOwnedAccount:(ctx,id,platform)=>platformAccountService.assertOwnedAccount(ctx,id,platform),
    readAccount:(ctx,id)=>platformAccountService.getAccount(ctx,id),readGroup:(ctx,id)=>accountGroupService.get(ctx,id),readMembership:(ctx,id)=>accountGroupService.forAccount(ctx,id),
    authorizeProfile:(ctx,id)=>profileAuthority.authorizeBindingTarget(ctx,id,(c,target)=>platformAccountService.getAccount(c,target)),
    acquireProfile:(directory,signal)=>hostProfileLifecycle.acquire(directory,signal),
    observeNavigation:(directory,identity,controls)=>wechatSource.observeNavigation(directory,identity,controls),
    onStopUnconfirmed:retry=>{hostBrowserShutdownScope.register(retry);},
  });
  const platformAccount = createPlatformAccountTransport(()=>platformAccountService,wechatNavigationDiagnosis);
  // T-1021: worker owns the local browser; this composition root only binds
  // its verified observations to the backend service port. Kuaishou stays
  // unavailable until its actual creator-page identity and fields are sampled.

  const xhsCatalogSource = "/api/galaxy/v2/creator/note/user/posted";
  const xhsReady = (["bind", "workCatalog", "workMetrics"] as const).map((capability) => ({
    platform: "xiaohongshu" as const, capability, supported: true,
    authState: "pending" as const, runtimeState: "ready" as const,
    reasonCode: null, lastVerifiedAt: null,
  }));
  const kuaishouReady = (["bind", "accountOverview", "workCatalog", "workMetrics"] as const).map((capability) => ({
    platform: "kuaishou" as const, capability, supported: true,
    authState: "pending" as const, runtimeState: "ready" as const,
    reasonCode: null, lastVerifiedAt: null,
  }));
  const nativeReportMembership=createMembershipLockService(db);
  const wechatNativeCapabilities=(platform:'wechatOfficial'|'wechatVideo')=>wechatSource.configured?(['bind','nativeReports'] as const).map(capability=>({platform,capability,supported:true,authState:'pending' as const,runtimeState:'ready' as const,reasonCode:null,lastVerifiedAt:null})):[];
  const platformCollectionService = createPlatformCollectionService({
    db,
    readScheduledOwner: (ctx, taskId, accountId) => aiService.readScheduledCollectionOwner(ctx, taskId, accountId),
    now: deps.now,
    nextId: deps.nextId,
    nativeReportOwnership:{freeze:(tx,c,accountId)=>nativeReportMembership.lock(tx,{...c,accountId}),assert:(tx,frozen)=>nativeReportMembership.assertFrozen(tx,frozen)},
    sourceAdapters: { xiaohongshu: xhsReady, kuaishou: kuaishouReady, wechatOfficial:wechatNativeCapabilities('wechatOfficial'),wechatVideo:wechatNativeCapabilities('wechatVideo') },
    metricDictionary: { xiaohongshu: {
      view_count: { metricKey: "view_count", unit: "count" },
      likes: { metricKey: "like_count", unit: "count" },
      comments_count: { metricKey: "comment_count", unit: "count" },
      collected_count: { metricKey: "favorite_count", unit: "count" },
      shared_count: { metricKey: "share_count", unit: "count" },
    }, kuaishou: {
      fansCnt: { metricKey: "follower_count", unit: "count" },
      playCount: { metricKey: "play_count", unit: "count" },
      likeCount: { metricKey: "like_count", unit: "count" },
      commentCount: { metricKey: "comment_count", unit: "count" },
    } },
    accountBindingPort: createVerifiedAccountBindingPort({
      now: deps.now,
      nextId: deps.nextId,
      allowedPlatforms: new Set<string>(["xiaohongshu", "kuaishou"]),
    }),
    revokeTemporaryProfile: async (bindAttemptId, attempt) => {
      if (attempt.platform === "kuaishou") {
        const { kuaishouProfilePaths, promoteKuaishouProfile } = await import("@creatoros/ai-worker/platform/kuaishou-browser-source");
        const paths = kuaishouProfilePaths(platformProfileRoot, attempt.userId, bindAttemptId,
          attempt.platformIdentity ?? undefined);
        if (attempt.status === "bound" && paths.permanent) {
          if (existsSync(paths.temporary)) await promoteKuaishouProfile(paths.temporary, paths.permanent);
          if (!existsSync(paths.permanent)) throw new Error("快手登录档案未保存，请重新扫码");
        } else {
          const { rm } = await import("node:fs/promises");
          await rm(paths.temporary, { recursive: true, force: true });
        }
        return;
      }
      if (attempt.platform !== "xiaohongshu") return;
      const { xhsProfilePaths, promoteXhsProfile } = await import("@creatoros/ai-worker/platform/xhs-browser-source");
      const paths = xhsProfilePaths(platformProfileRoot, attempt.userId, bindAttemptId,
        attempt.platformIdentity ?? undefined);
      if (attempt.status === "bound" && paths.permanent) {
        if (existsSync(paths.temporary)) await promoteXhsProfile(paths.temporary, paths.permanent);
        if (!existsSync(paths.permanent)) throw new Error("小红书登录档案未保存，请重新扫码");
      } else {
        const { rm } = await import("node:fs/promises");
        await rm(paths.temporary, { recursive: true, force: true });
      }
    },
  });
  const accountBindingStatusService=createAccountBindingStatusService({db,now:deps.now,readGroup:accountGroupService.get,readCollectionObservations:(ctx,ids)=>platformCollectionService.readLoginObservations(ctx,ids)});
  const pendingWechatStops=new Map<string,()=>Promise<void>>();
  const executeWechatNative=createWechatNativeCollector({
    workerId:deps.nextId('wechat-native-worker'),now:()=>Date.parse(deps.now()),
    claimLease:(attemptId,workerId)=>platformCollectionService.claim(attemptId,workerId),
    renewLease:(attemptId,generation,leaseToken)=>platformCollectionService.renewLease(attemptId,generation,leaseToken),
    commitPage:page=>platformCollectionService.commitPage(page),
    failRun:(attemptId,generation,leaseToken,status,reason)=>platformCollectionService.failRun(attemptId,generation,leaseToken,status,reason),
    authorizeProfile:async(c,lease,signal)=>{signal.throwIfAborted();return profileAuthority.authorizeBindingTarget(c,lease.accountId,(scope,id)=>platformAccountService.getAccount(scope,id));},
    acquireProfile:(authDir,signal)=>hostProfileLifecycle.acquire(authDir,signal),
    parseReport:async input=>(await import('@creatoros/ai-worker/platform/wechat-native-report-parser')).parseWechatNativeReport(input),
    collectReports:async options=>{await wechatSource.collectNativeReports(options.platform,options.directory,options.expectedPlatformIdentity,{signal:options.signal,deadlineAt:new Date(options.deadlineAt).toISOString(),onStopped:options.onStopped,onStopUnconfirmed:options.onStopUnconfirmed,onDiagnostic:event=>console.warn('[wechat-native-report]',JSON.stringify({...event,attemptId:options.attemptId}))},report=>options.onReport({...report,platform:options.platform}));},
    onStopUnconfirmed:(attemptId,retry)=>{pendingWechatStops.set(attemptId,retry);hostBrowserShutdownScope.register(async()=>{await retry();pendingWechatStops.delete(attemptId);});},
  });
  const executeWechatCollection=async(c:RequestContext,run:CollectionRunResource,signal?:AbortSignal)=>{
    if(run.status==='partial'&&run.reasonCode==='TASK_TIMEOUT')return;
    const retry=pendingWechatStops.get(run.attemptId);if(retry){await retry();pendingWechatStops.delete(run.attemptId);}
    await executeWechatNative(c,run,signal);
  };
  const activeXhsCollections = new Map<string, Promise<void>>();
  const enqueuePlatformCollection=createAccountCollectionQueue();
  const executeKuaishouCollection = async (ctx: RequestContext, run: CollectionRunResource, signal?:AbortSignal) => {
    signal?.throwIfAborted();
    const lease = await platformCollectionService.claim(run.attemptId, `kuaishou-local-${process.pid}`);
    const renewal = setInterval(() => {
      void platformCollectionService.renewLease(lease.attemptId, lease.generation, lease.leaseToken).catch(() => {});
    }, 20_000);
    try {
      const { kuaishouProfilePaths, readKuaishouCreatorIdentity, collectKuaishouCreatorCatalog } =
        await import("@creatoros/ai-worker/platform/kuaishou-browser-source");
      const { kuaishouSourceWorks, KS_WORK_SOURCE, KS_IDENTITY_SOURCE } =
        await import("@creatoros/ai-worker/platform/kuaishou-creator-normalizer");
      const directory = kuaishouProfilePaths(platformProfileRoot, ctx.userId, run.attemptId,
        lease.expectedPlatformIdentity).permanent!;
      if (lease.capability === "accountOverview") {
        const authorized=await profileAuthority.authorizeBindingTarget(ctx,lease.accountId,(c,id)=>platformAccountService.getAccount(c,id));if(authorized.authDir!==(await resolveDouyinProfileIdentity(nodePath.dirname(directory),nodePath.basename(directory))).authDir)throw Error('采集目录与当前平台身份不符');const checkout=await hostProfileLifecycle.acquire(authorized.authDir);
        const identity = await readKuaishouCreatorIdentity(directory, lease.expectedPlatformIdentity,{signal,onStopped:checkout.onStopped});
        const observedAt = new Date().toISOString();
        await platformCollectionService.commitPage({
          attemptId: lease.attemptId, accountId: lease.accountId, platform: "kuaishou",
          expectedPlatformIdentity: lease.expectedPlatformIdentity, capability: "accountOverview",
          generation: lease.generation, leaseToken: lease.leaseToken, sourceSnapshotKey: null,
          scanPass: 1, platformReportedTotal: null, totalSource: null, totalObservedAt: null,
          terminalEvidence: { kind: "platformHasMoreFalse", source: KS_IDENTITY_SOURCE, observedAt },
          pageIndex: 0, requestCursor: null, nextCursor: null, pageDigest: `identity:${run.attemptId}`,
          hasMore: false, observedAt, works: [], workMetrics: [],
          accountMetrics: [{ externalWorkId: null, sourceField: "fansCnt", sourceUnit: "count",
            value: identity.followerCount, availability: identity.followerCount === null ? "sourceMissing" : "available",
            window: { kind: "lifetime" }, source: KS_IDENTITY_SOURCE, capturedAt: observedAt, observedAt }],
        } satisfies CollectionPageCommit);
        return;
      }
      const authorized=await profileAuthority.authorizeBindingTarget(ctx,lease.accountId,(c,id)=>platformAccountService.getAccount(c,id));if(authorized.authDir!==(await resolveDouyinProfileIdentity(nodePath.dirname(directory),nodePath.basename(directory))).authDir)throw Error('采集目录与当前平台身份不符');const checkout=await hostProfileLifecycle.acquire(authorized.authDir);
      const { first, second } = await collectKuaishouCreatorCatalog(directory, lease.expectedPlatformIdentity,{signal,onStopped:checkout.onStopped});
      if (lease.capability === "workMetrics") {
        const observedAt = new Date().toISOString();
        const fields = [
          ["playCount", "playCount"], ["likeCount", "likeCount"], ["commentCount", "commentCount"],
        ] as const;
        await platformCollectionService.commitPage({
          attemptId: lease.attemptId, accountId: lease.accountId, platform: "kuaishou",
          expectedPlatformIdentity: lease.expectedPlatformIdentity, capability: "workMetrics",
          generation: lease.generation, leaseToken: lease.leaseToken, sourceSnapshotKey: null,
          scanPass: 1, platformReportedTotal: null, totalSource: null, totalObservedAt: null,
          terminalEvidence: { kind: "platformHasMoreFalse", source: "kuaishou_verified_catalog_batch", observedAt },
          pageIndex: 0, requestCursor: null, nextCursor: null, pageDigest: `scan:${run.attemptId}`,
          hasMore: false, observedAt, works: [], accountMetrics: [],
          workMetrics: first.flatMap((page) => page.works.flatMap((work) => fields.map(([sourceField, field]) => ({
            externalWorkId: work.externalId, sourceField, sourceUnit: "count",
            value: work[field], availability: work[field] === null ? "sourceMissing" as const : "available" as const,
            window: { kind: "lifetime" as const }, source: KS_WORK_SOURCE,
            capturedAt: page.observedAt, observedAt: page.observedAt,
          })))),
        } satisfies CollectionPageCommit);
      } else if (lease.capability === "workCatalog") {
        for (const [passIndex, pages] of [first, second].entries()) {
          for (const [pageIndex, page] of pages.entries()) {
            await platformCollectionService.renewLease(lease.attemptId, lease.generation, lease.leaseToken);
            const terminal = pageIndex === pages.length - 1;
            await platformCollectionService.commitPage({
              attemptId: lease.attemptId, accountId: lease.accountId, platform: "kuaishou",
              expectedPlatformIdentity: lease.expectedPlatformIdentity, capability: "workCatalog",
              generation: lease.generation, leaseToken: lease.leaseToken, sourceSnapshotKey: null,
              scanPass: (passIndex + 1) as 1 | 2, platformReportedTotal: pages[0]!.reportedTotal,
              totalSource: KS_WORK_SOURCE, totalObservedAt: pages[0]!.observedAt,
              terminalEvidence: terminal ? { kind: "platformHasMoreFalse", source: KS_WORK_SOURCE,
                observedAt: page.observedAt } : null,
              pageIndex, requestCursor: page.requestCursor, nextCursor: page.nextCursor,
              pageDigest: page.responseDigest, hasMore: !terminal, observedAt: page.observedAt,
              works: kuaishouSourceWorks(page), accountMetrics: [], workMetrics: [],
            } satisfies CollectionPageCommit);
          }
        }
        const completed = await platformCollectionService.status(ctx, lease.accountId, lease.attemptId);
        if (completed.status !== "complete"||signal) return;
        const metricsRun = await platformCollectionService.start(ctx, { accountId: lease.accountId,
          capability: "workMetrics", clientRequestId: `${run.attemptId}-metrics` });
        scheduleXhsCollection(ctx, metricsRun);
        const overviewRun = await platformCollectionService.start(ctx, { accountId: lease.accountId,
          capability: "accountOverview", clientRequestId: `${run.attemptId}-overview` });
        scheduleXhsCollection(ctx, overviewRun);
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error &&
        typeof error.code === "string" ? error.code : error instanceof Error ? error.message : "SOURCE_UNAVAILABLE";
      const state = code === "LOGIN_REQUIRED" || code === "IDENTITY_MISMATCH" ? "needsAuth" :
        code === "INCOMPLETE_CATALOG" || code === "SOURCE_TIMEOUT" || code === "BROWSER_PROFILE_BUSY" || signal?.aborted ? "partial" : "failed";
      await platformCollectionService.failRun(lease.attemptId, lease.generation, lease.leaseToken,
        state, code.slice(0, 100)).catch(() => {});
      console.error("[platform-collection] 快手采集未完成", { attemptId: lease.attemptId, code, error });
    } finally { clearInterval(renewal); }
  };
  const executeXhsCollection = async (ctx: RequestContext, run: CollectionRunResource, signal?:AbortSignal) => {
    signal?.throwIfAborted();
    const lease = await platformCollectionService.claim(run.attemptId, `xhs-local-${process.pid}`);
    if (lease.platform !== "xiaohongshu" || !["workCatalog", "workMetrics"].includes(lease.capability)) {
      await platformCollectionService.failRun(lease.attemptId, lease.generation, lease.leaseToken,
        "failed", "SOURCE_UNMAPPED");
      return;
    }
    const renewal = setInterval(() => {
      void platformCollectionService.renewLease(lease.attemptId, lease.generation, lease.leaseToken)
        .catch(() => {});
    }, 20_000);
    try {
      const { xhsProfilePaths, collectXhsCreatorCatalog } = await import("@creatoros/ai-worker/platform/xhs-browser-source");
      const { xhsSourceWorks } = await import("@creatoros/ai-worker/platform/xhs-creator-normalizer");
      const directory = xhsProfilePaths(platformProfileRoot, ctx.userId, run.attemptId,
        lease.expectedPlatformIdentity).permanent!;
      const authorized=await profileAuthority.authorizeBindingTarget(ctx,lease.accountId,(c,id)=>platformAccountService.getAccount(c,id));if(authorized.authDir!==(await resolveDouyinProfileIdentity(nodePath.dirname(directory),nodePath.basename(directory))).authDir)throw Error('采集目录与当前平台身份不符');const checkout=await hostProfileLifecycle.acquire(authorized.authDir);
      const [first, second] = await collectXhsCreatorCatalog(directory, lease.expectedPlatformIdentity,signal,{onStopped:checkout.onStopped});
      if (lease.capability === "workMetrics") {
        const mappings = ["view_count", "likes", "comments_count", "collected_count", "shared_count"] as const;
        const observedAt = new Date().toISOString();
        await platformCollectionService.commitPage({
          attemptId: lease.attemptId, accountId: lease.accountId,
          platform: "xiaohongshu", expectedPlatformIdentity: lease.expectedPlatformIdentity,
          capability: "workMetrics", generation: lease.generation, leaseToken: lease.leaseToken,
          sourceSnapshotKey: null, scanPass: 1, platformReportedTotal: null, totalSource: null,
          totalObservedAt: null, terminalEvidence: { kind: "platformHasMoreFalse",
            source: "xhs_verified_catalog_batch", observedAt },
          pageIndex: 0, requestCursor: null, nextCursor: null, pageDigest: `scan:${run.attemptId}`,
          hasMore: false, observedAt, works: [], accountMetrics: [],
          workMetrics: first.pages.flatMap((page) => page.records.flatMap((record) => mappings.map((sourceField) => ({
            externalWorkId: record.externalId, sourceField, sourceUnit: "count",
            value: record.counts[sourceField],
            availability: record.counts[sourceField] === null ? "sourceMissing" as const : "available" as const,
            window: { kind: "lifetime" as const }, source: xhsCatalogSource,
            capturedAt: page.observedAt, observedAt: page.observedAt,
          })))),
        } satisfies CollectionPageCommit);
      } else {
        for (const [passIndex, scan] of [first, second].entries()) {
          const pages = scan.pages;
          for (const [pageIndex, page] of pages.entries()) {
          await platformCollectionService.renewLease(lease.attemptId, lease.generation, lease.leaseToken);
          const terminal = pageIndex === pages.length - 1;
          const common = {
            attemptId: lease.attemptId, accountId: lease.accountId,
            platform: "xiaohongshu" as const, expectedPlatformIdentity: lease.expectedPlatformIdentity,
            capability: lease.capability, generation: lease.generation, leaseToken: lease.leaseToken,
            sourceSnapshotKey: null, scanPass: (passIndex + 1) as 1 | 2,
            platformReportedTotal: pages[0]!.reportedTotal,
            totalSource: pages[0]!.reportedTotal === null ? null : xhsCatalogSource,
            totalObservedAt: pages[0]!.reportedTotal === null ? null : pages[0]!.observedAt,
            terminalEvidence: terminal ? scan.terminalEvidence : null,
            pageIndex, requestCursor: page.requestCursor, nextCursor: page.nextCursor,
            pageDigest: page.responseDigest, hasMore: !terminal, observedAt: page.observedAt,
          };
          await platformCollectionService.commitPage({ ...common, capability: "workCatalog",
            works: xhsSourceWorks(page), accountMetrics: [], workMetrics: [],
          } satisfies CollectionPageCommit);
          }
        }
      }
      if (lease.capability === "workCatalog") {
        const completed = await platformCollectionService.status(ctx, lease.accountId, lease.attemptId);
        if (completed.status !== "complete"||signal) return;
        const metricsRun = await platformCollectionService.start(ctx, { accountId: lease.accountId,
          capability: "workMetrics", clientRequestId: `${run.attemptId}-metrics` });
        scheduleXhsCollection(ctx, metricsRun);
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error &&
        typeof error.code === "string" ? error.code : "SOURCE_UNAVAILABLE";
      const state = code === "LOGIN_REQUIRED" || code === "IDENTITY_MISMATCH" ? "needsAuth" :
        code === "INCOMPLETE_CATALOG" || code === "SOURCE_TIMEOUT" || code === "BROWSER_PROFILE_BUSY" || signal?.aborted ? "partial" : "failed";
      await platformCollectionService.failRun(lease.attemptId, lease.generation, lease.leaseToken,
        state, code).catch(() => {});
      console.error("[platform-collection] 小红书采集未完成", { attemptId: lease.attemptId, code, error });
    } finally {
      clearInterval(renewal);
    }
  };
  const scheduleXhsCollection = (ctx: RequestContext, run: CollectionRunResource,signal?:AbortSignal):Promise<void> => {
    const operation=(async()=>{
    const scoped={...ctx,accountId:run.accountId};
    // 无信号扫描只读调度归属，不进入去重/账号队列，不抢占原调度的真实执行。
    if(!signal&&await platformCollectionService.scheduledOwnerTaskId(scoped,run.accountId,run.attemptId)){
      await platformCollectionService.releaseTerminatedScheduledRuns(scoped,run.accountId);
      return;
    }
    const active=activeXhsCollections.get(run.attemptId);if(active)return active;
    if (!["queued", "running", "partial"].includes(run.status)) return Promise.resolve();
    const task = enqueuePlatformCollection(scoped,async () => {
      signal?.throwIfAborted();
      const account = await platformAccountService.getAccount(scoped, run.accountId);
      return account.platform==='wechatOfficial'||account.platform==='wechatVideo'?executeWechatCollection(scoped,run,signal):account.platform === "kuaishou" ? executeKuaishouCollection(scoped, run,signal) : executeXhsCollection(scoped, run,signal);
    },signal).finally(() => {
      activeXhsCollections.delete(run.attemptId);
    });
    activeXhsCollections.set(run.attemptId, task);
    return task;
    })();
    // 非等待式触发也接住完整operation的拒绝；调度await仍收到原失败。
    void operation.catch((error) => console.error("[platform-collection] 任务启动失败", { attemptId: run.attemptId, error }));
    return operation;
  };
  const initializeBoundCollection=async(ctx:RequestContext,accountId:string,bindId:string)=>{
    try{
      const member=await accountGroupService.forAccount(ctx,accountId).catch(()=>null);
      if(member){await bootstrapDouyinOnBind({...ctx,accountId,groupId:member.groupId,membershipVersion:member.version,source:'ingestion'});return;}
      // 旧显式绑定接口没有组：保留原一次性初始化，不新建周期producer、不自动归组。
      const run=await platformCollectionService.start({...ctx,accountId},{accountId,capability:'workCatalog',clientRequestId:bindId+'-catalog'});void scheduleXhsCollection({...ctx,accountId},run);
    }catch(error){console.warn('[platform-binding] 绑定已保存，初始化采集待恢复',error);}
  };
  const platformCollection = createPlatformCollectionTransport(() => platformCollectionService, {
    afterBindBegin: async (ctx, attempt) => {
      if (attempt.platform === "kuaishou") {
        if (attempt.status === "bound") return attempt;
        const { kuaishouProfilePaths, loginKuaishouCreator } =
          await import("@creatoros/ai-worker/platform/kuaishou-browser-source");
        const paths = kuaishouProfilePaths(platformProfileRoot, ctx.userId, attempt.bindAttemptId);
        try {
          const identity = await loginKuaishouCreator(paths.temporary);
          await platformCollectionService.recordVerifiedIdentity({
            bindAttemptId: attempt.bindAttemptId, platform: "kuaishou",
            platformIdentity: identity.platformIdentity, proofSource: identity.source,
            scopes: ["accountOverview", "workCatalog", "workMetrics"],
            verifiedAt: deps.now(), expiresAt: null,
          });
          const bound = await platformCollectionService.bindConfirm(ctx, { bindAttemptId: attempt.bindAttemptId });
          if (!await platformCollectionService.retryBindCleanup(attempt.bindAttemptId)) {
            throw new Error("快手登录档案保存失败，请重试绑定");
          }
          if (bound.accountId) {
            await initializeBoundCollection(ctx,bound.accountId,attempt.bindAttemptId);
          }
          return bound;
        } catch (error) {
          await platformCollectionService.bindCancel(ctx, { bindAttemptId: attempt.bindAttemptId }).catch(() => {});
          throw error;
        }
      }
      if (attempt.platform !== "xiaohongshu" || attempt.status === "bound") return attempt;
      const { xhsProfilePaths, loginXhsCreator } = await import("@creatoros/ai-worker/platform/xhs-browser-source");
      const paths = xhsProfilePaths(platformProfileRoot, ctx.userId, attempt.bindAttemptId);
      try {
        const identity = await loginXhsCreator(paths.temporary);
        await platformCollectionService.recordVerifiedIdentity({
          bindAttemptId: attempt.bindAttemptId, platform: "xiaohongshu",
          platformIdentity: identity.platformIdentity, proofSource: identity.source,
          scopes: ["workCatalog", "workMetrics"], verifiedAt: deps.now(), expiresAt: null,
        });
        const bound = await platformCollectionService.bindConfirm(ctx, { bindAttemptId: attempt.bindAttemptId });
        if (!await platformCollectionService.retryBindCleanup(attempt.bindAttemptId)) {
          throw new Error("小红书登录档案保存失败，请重试绑定");
        }
        if (bound.accountId) {
            await initializeBoundCollection(ctx,bound.accountId,attempt.bindAttemptId);
        }
        return bound;
      } catch (error) {
        await platformCollectionService.bindCancel(ctx, { bindAttemptId: attempt.bindAttemptId }).catch(() => {});
        throw error;
      }
    },
    afterCollectionStart: scheduleXhsCollection,
    afterCollectionGet: scheduleXhsCollection,
  });
  const periodicPlatformCollection = createPeriodicPlatformCollection({
    recoveryOnly:true,
    contextForAccount:async(c,account)=>{if(account.platform!=='wechatVideo'&&account.platform!=='wechatOfficial')return {...c,accountId:account.id};const member=await accountGroupService.forAccount({...c,accountId:account.id},account.id);return {...c,accountId:account.id,groupId:member.groupId,membershipVersion:member.version};},
    listAccounts: (ctx, query) => platformAccountService.listAccounts(ctx, query),
    latestRun: (ctx, accountId, capability) => platformCollectionService.latestRun(ctx, accountId, capability),
    start: (ctx, input) => platformCollectionService.start(ctx, input),
    resume: scheduleXhsCollection,
    onError: (accountId, error) => console.warn("[platform-collection] 定期采集暂未启动", {
      accountId, code: error instanceof Error ? error.name : "UnknownError",
    }),
    now: deps.now,
  });

  localBindingStages.xiaohongshu=createLocalPlatformAccountBindingStage({db,...deps,authority:profileAuthority,lifecycle:hostProfileLifecycle,platform:'xiaohongshu',scopes:['workCatalog','workMetrics'],loadLogin:async()=>{const source=await import('@creatoros/ai-worker/platform/xhs-browser-source');return (directory,controls)=>source.loginXhsCreator(directory,controls.signal,controls);},commitAuthorization:async(tx,c,accountId,identity)=>{if(!identity.collectionProof)throw Error('平台身份证明尚未读取');await platformCollectionService.commitVerifiedBinding(tx,c,{accountId,platform:'xiaohongshu',platformIdentity:identity.externalAccountId,...identity.collectionProof});}});
  localBindingStages.kuaishou=createLocalPlatformAccountBindingStage({db,...deps,authority:profileAuthority,lifecycle:hostProfileLifecycle,platform:'kuaishou',scopes:['accountOverview','workCatalog','workMetrics'],loadLogin:async()=>{const source=await import('@creatoros/ai-worker/platform/kuaishou-browser-source');return (directory,controls)=>source.loginKuaishouCreator(directory,controls);},commitAuthorization:async(tx,c,accountId,identity)=>{if(!identity.collectionProof)throw Error('平台身份证明尚未读取');await platformCollectionService.commitVerifiedBinding(tx,c,{accountId,platform:'kuaishou',platformIdentity:identity.externalAccountId,...identity.collectionProof});}});
  if(wechatSource.configured)for(const platform of ['wechatOfficial','wechatVideo'] as const){
    localBindingStages[platform]=createLocalPlatformAccountBindingStage({db,...deps,authority:profileAuthority,lifecycle:hostProfileLifecycle,platform,scopes:['nativeReports'],loadLogin:async()=>((directory,controls)=>wechatSource.login(platform,directory,{...controls,onDiagnostic:event=>console.warn('[wechat-binding]',event)})),commitAuthorization:async(tx,c,accountId,identity)=>{
      if(!identity.collectionProof)throw Error('平台身份证明尚未读取');
      await platformCollectionService.commitVerifiedBinding(tx,c,{accountId,platform,platformIdentity:identity.externalAccountId,...identity.collectionProof});
    }});
  }
  const accountBindingService=createAccountBindingService({db,...deps,localStages:localBindingStages,
    stage:createDouyinAccountBindingStage({db,base:douyinAuthDirBase,authority:profileAuthority,lifecycle:hostProfileLifecycle,...deps,loadCdp:loadDouyinCdp}),
    capabilities:ctx=>platformAccountService.getBindingCapabilities(ctx),
    wake:()=>recoveryWake?.wake('account_binding'),
    onProfileCleanupError:()=>console.error('[account-binding] 登录目录备份清理未完成，请保留恢复文件'),
    onBound:async(c,accountId,runId)=>{
      if(!await accountGroupService.hasVerifiedBinding(c,accountId))throw new Error('绑定成功回执尚未完成，请保留原扫码任务');
      const member=await accountGroupService.forAccount(c,accountId);
      const account=await platformAccountService.getAccount(c,accountId),frozen={...c,accountId,groupId:member.groupId,membershipVersion:member.version,source:'ingestion' as const};
      if(['douyin','xiaohongshu','kuaishou','wechatVideo','wechatOfficial'].includes(account.platform))await bootstrapDouyinOnBind(frozen,{bindingRunId:runId});
    },
    onBoundError:()=>console.warn('[account-binding] 账号已绑定，默认采集计划补齐未完成，下次启动会按真实账号重试'),
  });
  const accountBinding=createAccountBindingTransport(()=>accountBindingService);

  // Scheduling (module 23, T-007 / data-source-pipeline §4): the service builds a
  // per-ctx user-scoped repo over the shared db (repo bakes userId in). No external
  // port + no peer fan-out — scheduled_job/job_run are pure local owned-root records
  // (the scheduler D3 / 「立即运行」 D5 drive createRun/updateRun; the wire only reads
  // runs). Clock/ids share the deterministic `deps`. D6 UI reads/manages jobs through
  // this transport over the SAME pglite store.
  const schedulingService = createSchedulingService({
    db,
    now: deps.now,
    nextId: deps.nextId,
  });
  const scheduling = createSchedulingTransport(() => schedulingService);

  // [T-212a] 对标源服务(选题/对标强化)。collectors["benchmark"] 用它读 enabled 源 + 落对标作品;
  //   composite 用它服务 4 个对标源 CRUD op。clock/ids 共享 deterministic deps。
  const benchmarkService: BenchmarkService = createBenchmarkService({
    db,
    now: deps.now,
    nextId: deps.nextId,
  });

  // [T-235b] 热点信源服务(热点多源证据)。信号采集端口用它读 enabled 信源;composite 用它服务
  //   4 个信源 CRUD op。clock/ids 共享 deterministic deps。
  const trendSourcesService: TrendSourcesService = createTrendSourcesService({
    db,
    now: deps.now,
    nextId: deps.nextId,
  });

  // [T-235c] 指定收藏夹服务(收藏夹跟拍信号源)。collectors["favorites"] 用它读 enabled 登记夹 +
  //   落台账/进池流转;composite 用它服务 4 个登记 CRUD op。clock/ids 共享 deterministic deps。
  const favoritesService: FavoritesService = createFavoritesService({
    membership:createMembershipLockService(db),
    assertCollectionAccount:async(ctx)=>{const a=await platformAccountService.getAccount(ctx,ctx.accountId!);await platformAccountService.assertOwnedAccount(ctx,a.id,a.platform);},
    assertCandidateOwned:(ctx,id)=>candidateService.getCandidate(ctx,id),
    db,
    now: deps.now,
    nextId: deps.nextId,
  });

  // [T-235d] 选题归因服务(正向归因回流)。self.detail 采集尾的归因 runner 用它做幂等锚
  //   (hasAttribution)+ 落库(saveAttribution);composite 用它服务 topics.attributions.list。
  //   [gate-F1] 与 learnings 零接触:独立表 topic_attributions,由发布实绩触发。
  const topicAttributionService: TopicAttributionService =
    createTopicAttributionService({
      resolvePublication:(ctx,id)=>publishingService.getPublication(ctx,id),
      resolveProject:(ctx,id)=>projectsService.listOutputIdsByProject(ctx,id),
      db,
      now: deps.now,
      nextId: deps.nextId,
    });

  // ── 调度采集接线 (T-007 D3, SPEC 2026-06-30 §3/§5/§6) ─────────────────────────────
  // collectors:每个 sourceKind 一个确定性采集器(抓真数据 → ingestion 落库 → 返回新鲜度
  // 统计)。runner 靠注入调它,不 import fetchDouyin*(保持可测)。
  //
  // [T-136 §D 切片 c] 抖音 authDir **按号分目录**:采集器内用 douyinAuthDirFor(ctx.accountId,undefined,ctx.userId)
  //   逐调解析(每号独立登录态,与 douyinFetch 端口同源、同 base)。评论 / 明细采集直连
  //   fetchDouyinComments*/Export,故在此按当前号拼路径(不像 refresh 走端口透传)。

  // [T-078] 每轮封面回填上限(env 可调,验证/降载用;非法值回默认)。
  const resolveCoverBackfillLimit = (): number => {
    const raw = Number(process.env.CREATOROS_COVER_BACKFILL_LIMIT);
    return Number.isFinite(raw) && raw > 0
      ? Math.floor(raw)
      : DEFAULT_COVER_BACKFILL_LIMIT;
  };

  // 2 GiB 既有输入上限在最小云端分片下最多 925 次请求；保留本地回退及恢复余量。
  const asrResourceDeps:Omit<Parameters<typeof createIntelligenceTranscriptBridge>[1],"entryPath"|"tasks">={
    // ASR 最小分片限额(Qwen) raw=2,324,982；MP3 帧≤1,441 B，2 GiB 输入≤925片。
    // 2048覆盖925云请求+1本地回退并留同规模恢复余量；原token/时限与已冻结预算不重置。
    budget:{maxCalls:2048,maxTokens:1_000_000,deadlineMs:1_800_000},objectStorageForCtx,now:deps.now,
    resolveSpec:(c,owner)=>resolveTranscribeRuntimeSpec(c,owner),
    prepareSpec:prepareOwnedTranscribeSpec,
    async readSource(c,awemeId,signal){
      const cdp=await loadDouyinCdp();
      const source=await cdp.fetchDouyinVideoSource({awemeId,authDir:await douyinAuthDirFor(c.accountId,signal,c.userId),gateway:douyinGateway,signal});
      return source.kind==="image-album"?{kind:"image-album" as const}:{kind:"video" as const,playUrl:source.playUrl};
    },
    extractAudio:async(playUrl,signal)=>(await loadDouyinCdp()).streamAudioFromVideo(playUrl,undefined,signal),
  };
  const intelligenceTranscriptBridge=createIntelligenceTranscriptBridge(db,{
    ...asrResourceDeps,entryPath:resolveIntelligenceTranscriptWorkerPath,tasks:persistentTaskService,
    everyInfra:{
      async readSource(c,source,signal){
        signal.throwIfAborted();
        const credentials=await integrationCredentials.resolveEveryInfra(c);
        if(!credentials)throw new EveryInfraError('EVERYINFRA_NOT_CONFIGURED');
        signal.throwIfAborted();
        return resolveEveryInfraMedia(source,source.attemptKey,signal,{client:new EveryInfraClient(credentials)});
      },
      async extractAudio(bytes,signal){
        try{return await extractAudioFromVideoBytes(bytes,signal);}
        catch{signal.throwIfAborted();throw Object.assign(new Error(NO_PLAYABLE_MEDIA),{code:NO_PLAYABLE_MEDIA});}
      },
    },
  });
  const benchmarkTranscription=createBenchmarkTranscriptionService(db,{...asrResourceDeps,captureConfiguration:captureAsrConfiguration,createTaskWithRoute:createTaskWithFrozenRouting,ai:aiService,entryPath:resolveIntelligenceTranscriptWorkerPath,wake:()=>recoveryWake?.wake("benchmark")});
  const scheduledSignals=new AsyncLocalStorage<AbortSignal>();
  const checkScheduledSignal=()=>scheduledSignals.getStore()?.throwIfAborted();
  const scheduledFlywheel=createScheduledFlywheelExecutionService(db,{
    entryPath:resolveFlywheelWorkerPath,resolveModelSpec:(c,capability,owner)=>resolveModelSpec(c,capability,owner),
    // 收藏每轮 3 条 × 至多 29 个知识分块；预算同时覆盖 ASR、判库与结构修复。
    // 每轮最多 3 条收藏；覆盖音频分片、知识分块和有界修复，仍服从 token/截止时间。
    budget:{maxCalls:6144,maxTokens:8_000_000,deadlineMs:1_800_000},now:deps.now,
    createFavoritesAsr:runWorker=>createScheduledFavoritesAsrService(db,{...asrResourceDeps,runWorker}),
  });
  const flywheelSourceKinds=new Set(["benchmark","self.detail","self.metrics","self.traffic","comments","favorites"]);

  intelligenceTranscriptRunnerDeps = {tasks:persistentTaskService,intelligence:intelligenceService,transcript:intelligenceTranscriptBridge.transcript,sourceRecovery:transcriptSourceRecovery};

  const scheduledCollectors: Record<string, ScheduledCollector> = {
    "intelligence.sync": async (ctx, _target, report) => {
      report({
        stage: "radar_scan",
        processed: 0,
        total: null,
        message: "检查当前账号已到期的内容雷达来源",
      });
      const enqueued = await intelligenceService.enqueueDueSourceRuns(ctx);
      let processed = 0;
      // source_sync 共用每轮 5 条的恢复队列；剩余任务由周期唤醒继续领取。
      for (let batchNo = 0; batchNo < 10; batchNo += 1) {
        const batch = Number(await recoveryWake?.run("source_sync") ?? 0);
        processed += batch;
        if (batch < 5) break;
      }
      report({
        stage: "radar_sync",
        processed,
        total: enqueued,
        message: `已排队 ${enqueued} 个到期来源，完成 ${processed} 个来源任务`,
      });
      return {
        itemsNew: enqueued,
        itemsUpdated: processed,
        message:
          enqueued === 0
            ? "当前账号没有到期来源"
            : `已统一调度 ${enqueued} 个来源`,
      };
    },
    // 评论:fetchDouyinComments(target)→ ingestComments(D2 的纯 ports 落库:建 run → 逐条经
    // ux_ingestion_records_run_key 去重 → candidateService.ingestAudienceSignal(source=
    // "comment",带 ingestionRunId,C-4)→ completeRun)。itemsNew=written(新写信号数);
    // 评论只新写不更新 → itemsUpdated 恒 0。
    comments: createCommentsCollector({sync:publicationSyncService,db,deps,checkScheduledSignal,ingestionService,candidateService,publishingService,analyticsService,
readComments: async (ctx,awemeId,options)=>(await loadDouyinCdp()).fetchDouyinComments({awemeId,maxPages:options.maxPages,authDir:await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId)},{gateway:douyinGateway,commentWatermark:options.commentWatermark}),
readCommentsForWorks:async(ctx,awemeIds,options)=>(await loadDouyinCdp()).fetchDouyinCommentsForWorks(awemeIds,{authDir:await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId),maxPages:options.maxPages},{gateway:douyinGateway,commentWatermark:options.commentWatermark,onWorkComplete:options.onWorkComplete})}),
    // 作品明细导出(T-030-D8a,SPEC §9b):fetchDouyinWorkListExport(headless 复用 .auth/ →
    // 导航数据中心作品分析 → 点「刷新数据」+「导出数据」→ 截 xlsx 校验 PK 头)→ parseDouyin
    // WorkListXlsx(16 字段容错解析)→ 按 title/pub_date 匹配 publication(无 aweme_id 维度,
    // 匹配不上跳过)→ toDetailMetricRecords → ingestMetrics(resolvePublication→appendSnapshot,
    // rawMetrics 带完播/封面CTR/5s完播/2s跳出/主页访问 → 复盘核心指标从 0/fixture 变真)。
    // 未登录 → DouyinNotLoggedInError(runner catch → needs_reconnect,§6);导出非 xlsx →
    // DouyinExportError(普通失败)。itemsNew=真写入快照数;明细快照 append-only → itemsUpdated 0。
    "self.traffic":createTrafficCollector({service:trafficService,checkSignal:checkScheduledSignal,isNotLoggedIn:error=>error instanceof DouyinNotLoggedInError,read:async(ctx,awemeId)=>(await loadDouyinCdp()).fetchDouyinTraffic({awemeId,authDir:await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId),signal:scheduledSignals.getStore(),gateway:douyinGateway})}),
    "self.detail": createSelfCollector({sync:publicationSyncService,resolvePublication:(c,externalId)=>publishingService.resolvePublication(c,{platform:"douyin",externalId}),projectsService,
 enqueueTraffic:async(ctx,ids)=>{await ensureTrafficJob(ctx);await trafficService.enqueueVisible(ctx,ids);if((await trafficService.pending(ctx,1)).length)await startTrafficJob(ctx);},
publishingService,
analyticsService,
ingestionService,
assetsService,
artifactsService,
materialLinksService:()=>materialLinksService,
topicAttributionService,
candidateService,
learningsService,
positioningService,
now:deps.now,
models:scheduledFlywheel.models,
checkScheduledSignal,
assertAttributionConfigured:c=>scheduledFlywheel.assertModelConfigured(c,'topic.attribution'),
makeReviewSubjectReader,
ai,
createAiTaskAttemptId,
resolveCoverBackfillLimit,
configuration:{CREATOROS_TRANSCRIBE_BACKFILL_BATCH_LIMIT:process.env.CREATOROS_TRANSCRIBE_BACKFILL_BATCH_LIMIT,CREATOROS_LEARNING_GROUNDING_MIN_METRICS:process.env.CREATOROS_LEARNING_GROUNDING_MIN_METRICS,CREATOROS_TOPIC_ATTRIBUTION_LIMIT:process.env.CREATOROS_TOPIC_ATTRIBUTION_LIMIT,CREATOROS_ATTRIBUTION_VIRAL_MULTIPLE:process.env.CREATOROS_ATTRIBUTION_VIRAL_MULTIPLE,CREATOROS_ATTRIBUTION_LOW_MULTIPLE:process.env.CREATOROS_ATTRIBUTION_LOW_MULTIPLE},
readMetrics: async (ctx: RequestContext, capturedAt: string) => (await loadDouyinCdp()).fetchDouyinMetrics({
        signal:scheduledSignals.getStore(),
        capturedAt,
        authDir: await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId),
        gateway: douyinGateway,
        // 公开恢复必须能重新发现，不能被当前库里的 knownAwemeIds 提前截断。
        knownAwemeIds: undefined,
      }),
readExport: async (ctx, onProgress) => {
          // 准备也走原采集进度；回调为内部同步report，不另开任务或浏览器。
          try { void Promise.resolve(onProgress?.("prepare")).catch(() => {}); } catch { /* 诊断不阻断原导出 */ }
          return (await loadDouyinCdp()).fetchDouyinWorkListExport(
            { signal:scheduledSignals.getStore(), authDir: await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId), onProgress },
            { gateway: douyinGateway },
          );
        },
readCachedCovers: (ctx,externalIds)=>intelligenceService.findCachedCovers(ctx,{platform:"douyin",externalIds}),
readCover: async (ctx: RequestContext, awemeId: string) => (await loadDouyinCdp()).fetchDouyinCoverUrl({
              signal:scheduledSignals.getStore(),
              awemeId,
              authDir: await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId),
              gateway: douyinGateway,
            }),
downloadDouyinImage,
parseDouyinWorkListXlsx}),
    // [T-212a] 对标他号采集:读该号 enabled 对标源 → 逐源抓公开作品列表(fetchDouyinUserPosts:
    //   sec_uid 主页 aweme/post,只读公开统计)→ detectViral 筛爆款 → 每源 ≤10 条落 benchmark_works
    //   (拆解状态=待拆,供 T-212c)。降频(源间 sleep ≥1.5s)、单源失败跳过、限流网关已接(gateway
    //   在 fetchDouyinUserPosts 内每页 acquire)。空源 → 诚实 0 跑(非失败)。
    benchmark: createBenchmarkCollector({
benchmarkService,
intelligenceService,
candidateService,
positioningService,
now: deps.now,
models: scheduledFlywheel.models,
fetchSourcePosts: async (c, source) => {
          const works = await (await loadDouyinCdp()).fetchDouyinUserPosts(
            {
              signal:scheduledSignals.getStore(),
              authDir: await douyinAuthDirFor(c.accountId,scheduledSignals.getStore(),c.userId), // [T-136] 按当前号登录态指纹
              secUid: source.externalAccountId,
              gateway: douyinGateway,
            },
            {},
          );
          return works.map((w) => ({
            awemeId: w.awemeId,
            description: w.description,
            diggCount: w.diggCount,
            commentCount: w.commentCount,
            collectCount: w.collectCount,
            shareCount: w.shareCount,
            duration: w.durationSec * 1000, // 秒 → ms(schema duration 存 ms)
            createTime: w.createTime ? String(w.createTime) : null, // unix 秒原值
          }));
        },
searchVideos: async (c, keyword) => {
            const videos = await (await loadDouyinCdp()).fetchDouyinSearchVideos(
              {
                signal:scheduledSignals.getStore(),
                authDir: await douyinAuthDirFor(c.accountId,scheduledSignals.getStore(),c.userId), // [T-136] 按当前号登录态
                keyword,
                gateway: douyinGateway,
              },
              {},
            );
            return videos.map((v) => ({
              awemeId: v.awemeId,
              description: v.description,
              diggCount: v.diggCount,
              commentCount: v.commentCount,
              collectCount: v.collectCount,
              shareCount: v.shareCount,
              duration: v.durationMs, // 抖音 video.duration 原值已是 ms
              createTime: v.createTime,
              authorSecUid: v.authorSecUid,
              authorNickname: v.authorNickname,
              authorFollowerCount: v.authorFollowerCount,
            }));
          },
darkhorseKeywords: process.env.CREATOROS_DARKHORSE_KEYWORDS ?? "",
checkScheduledSignal
}),
    // [T-235c] 旧指定收藏夹采集兼容链：只供迁移前存量任务读取；新来源统一在内容雷达登记。
    //   收藏夹列表按 name 精确匹配(回填 collectsId + lastSyncedAt)→ 逐匹配夹拉夹内视频
    //   (≤50/夹)→ favorites_items 幂等台账((user, aweme_id) 去重只插新)→ **≤3/run 限量进池**
    //   (照 benchmark-teardown maxPromotePerRun 语义,防灌库)→ createCandidate(source=favorites)
    //   + markItemPromoted 溯源。**只采登记的指定夹,不碰其他收藏**(隐私红线)。
    //   诚实降级:无登记夹 → 0 跑 + 引导 message(非失败);抖音上找不到同名夹 → message 点名;
    //   验证码 → fetch 函数内返空跳过。未登录 → DouyinNotLoggedInError 直接上抛(runner
    //   isNotLoggedInError → needs_reconnect,与 self.metrics/comments 同款路径)。
    favorites: createFavoritesCollector({
favoritesService,
intelligenceService,
candidateService,
now: deps.now,
models: scheduledFlywheel.models,
readFolders: async (ctx: RequestContext) => (await loadDouyinCdp()).fetchDouyinCollectsFolders({
              signal:scheduledSignals.getStore(),
        authDir: await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId), // [T-136] 按当前号登录态
        gateway: douyinGateway,
        diagnostics: {
          requestId: ctx.requestId,
          accountId: ctx.accountId ?? undefined,
        },
      }),
readVideos: async (ctx: RequestContext, collectsId: string) => (await loadDouyinCdp()).fetchDouyinCollectsVideos({
              signal:scheduledSignals.getStore(),
            authDir: await douyinAuthDirFor(ctx.accountId,scheduledSignals.getStore(),ctx.userId), // [T-136] 按当前号登录态
            collectsId,
            maxItems: 50,
            gateway: douyinGateway,
            diagnostics: {
              requestId: ctx.requestId,
              accountId: ctx.accountId ?? undefined,
            },
          }),
isNotLoggedInError: error => error instanceof DouyinNotLoggedInError,
FAVORITES_PROMOTE_PER_RUN
}),
  };

  const reportingLocal = createReportingLocal(db, masterKeyDegraded ? null : masterKey, {
    getAccount: (ctx,id) => platformAccountService.getAccount(ctx,id),
    listAccounts: (ctx,page) => platformAccountService.listAccounts(ctx,page),
    listWorks: (ctx,page) => publishingService.listPublicationsForUser(ctx,page),
    latestSnapshots: (ctx,ids) => analyticsService.listLatestSnapshotsByPublicationIds(ctx,ids),
  },deps.now);
  void reportingLocal.prune().catch(()=>{});

  const douyinOperationsCollector=createOperationsSyncCollector({
    failures:(c,capabilities)=>publicationSyncService.failures(c,capabilities),
    metrics:(c,t,r,e)=>scheduledCollectors["self.detail"]!(c,t,r,e),
    comments:(c,t,r,e)=>scheduledCollectors.comments!(c,t,r,e),
    traffic:async(c,t,r,e)=>{await trafficService.enqueueVisible(c);return scheduledCollectors["self.traffic"]!(c,t,r,e);},
    checkSignal:checkScheduledSignal,isNotLoggedIn:error=>error instanceof DouyinNotLoggedInError,
  });

  const platformMetricsCollector=createPlatformMetricsCollector({account:(c,id)=>platformAccountService.getAccount(c,id),start:(c,input)=>platformCollectionService.start(c,input),status:(c,id,attempt)=>platformCollectionService.status(c,id,attempt),schedule:scheduleXhsCollection,resumeAuthorization:(c,id,attempt,task)=>platformCollectionService.resumeScheduledAuthorization(c,id,attempt,task)});
  scheduledCollectors['self.metrics']=async(c,t,r,e)=>{
    const account=await platformAccountService.getAccount(c,c.accountId!);
    return account.platform==='douyin'?douyinOperationsCollector(c,t,r,e):platformMetricsCollector(c,(()=>{if(!e?.taskId)throw Error('采集缺少原持久任务ID');return e.taskId;})(),scheduledSignals.getStore());
  };

  // 后端统一协调同账号串行与跨账号入场；此处仅装配采集器和唤醒入口。
  // 请求网关继续独立限制每次网络请求的并发与节奏。
  const wakeScheduledFlywheel=()=>recoveryWake?.wake("flywheel");
  const {collectFlywheel,dispatchScheduledCollection,recoverQueuedCollection}=createCollectionExecution({trafficQueue:{snapshot:c=>trafficService.pending(c,2147483647),fail:(c,rows,message)=>trafficService.failPending(c,rows,message)},scheduledCollectors,scheduledSignals,flywheelSourceKinds,scheduledFlywheel,schedulingService,aiService,deps,wakeScheduledFlywheel,prepareDailyTopic:async(ctx,id)=>{if(!modelWorker)throw new Error("生成服务未就绪，请修复或更新应用");const bound=await businessExecution.prepare(ctx,id);modelWorker.start();return bound;},runTaskWithEffectiveSkillSnapshot,afterSuccessfulMetricsCollection:async ctx=>{if(ctx.accountId)await reportingLocal.captureAccountMetrics(ctx,ctx.accountId);},afterSuccessfulCollection:async(ctx,id)=>{if(ctx.accountId)await reportingLocal.captureAccountState(ctx,ctx.accountId,"collection_succeeded",id,deps.now());},afterFailedCollection:async(ctx,id,status)=>{await reportingLocal.captureDiagnostic(ctx,"collection_failed",id,deps.now());if(ctx.accountId)await reportingLocal.captureAccountState(ctx,ctx.accountId,status==="waiting_user"?"needs_reconnect":"collection_failed",id,deps.now());},isNotLoggedInError:error=>error instanceof DouyinNotLoggedInError||error instanceof PlatformCollectionNeedsAuthError});

  // 调度器沿用身份服务已确认的本机真实主用户，不使用fixture默认身份。
  // source="ingestion":调度器本质是数据采集 pipeline 触发(与 L2816 采集 ctx 一致;
  // RequestContext.source 枚举无 "system",ingestion 是诚实 provenance)。
  const schedulerCtx: RequestContext = {
    userId: localUser.id,
    requestId: "scheduler",
    source: "ingestion",
  };

  // triggerScheduledJob 的共用 deps(TriggerDeps):唯一 automation-driver 与「立即运行」
  // (D5,scheduledJobs.runNow)共用同一份执行端口。
  // ai.createTask/runs.*/dispatch 绑工厂内可见的 aiService/schedulingService/
  // dispatchScheduledCollection。
  const {triggerDeps,bootstrapDouyinOnBind,schedulingWithRunNow}=createSchedulingControls({executionTasks:persistentTaskService,assertCommentPublications:async(ctx,ids)=>{for(const id of ids)await trafficService.assertPublication(ctx,id);},aiService,schedulingService,platformAccountService,dispatchScheduledCollection,deps,ensureDailyRun:(c,id)=>dailyTopicRunIntents.ensureRunForTask(c,id),ensureCollectionRun:(c,id)=>scheduledFlywheel.ensureRunForTask(c,id),ensureDefaultRubric:c=>calibrationService.ensureDefaultRubric(c),migrateProfile:async(ctx)=>{    if (ctx.accountId) {
      try {
        const fromDir = await douyinAuthDirFor(null,undefined,ctx.userId); // _default
        const toDir = await douyinAuthDirFor(ctx.accountId,undefined,ctx.userId);
        await hostProfileLifecycle.withProfiles([fromDir,toDir],async()=>{
          if (fromDir !== toDir && existsSync(fromDir) && !existsSync(toDir)) renameSync(fromDir, toDir);
        });
      } catch {
        /* 登录态迁移 best-effort:失败则 statusDouyin 仍回退可查(见 douyinAuthDirFor 回退),不阻断绑定 */
      }
    }
},scheduling});

  // [T-207] sweep 阈值 env 可配(毫秒;非法/缺省 → fallback)。job_run 默认 30min;
  //   ai_task 默认 2h(转录等长活合法,阈值更宽)。
  const envMsOf = (name: string, fallback: number): number => {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
  };

  // T-616：僵尸 job_run 清扫并入唯一 automation-driver 的分钟 tick，不再只在启动时扫。
  // 先读取仍真实 running 的 AI task 作为保护集，合法长采集不会被 30 分钟阈值误杀；
  // task 已终态/失联而 run 仍 running 才会收口。任一只读失败则 fail-closed 跳过本轮清扫。

  // [T-207] 启动 sweep 僵尸 ai_task:app 被杀后 ai_tasks 也会留 running 僵尸(真机逮到
  // transcribe 挂 running 2.5h+),撞 createTask 的 in-flight 幂等闸挡后续同键任务。
  // [T-389] 类型感知:进程内 runner 类型(script.draft/cover.generate 等
  // live dispatch void runXxx 的)重启即死 → 启动扫到 running 直接判死(不看年龄);
  // transcribe.douyin/agentic.* 保留宽阈值 —— running 且 startedAt(缺失退 requestedAt)
  // 超 2h(CREATOROS_STALE_AI_TASK_MS 可配)→ markFailed(stale-on-boot)。
  // fire-and-forget,不阻断启动。
  const sweepAiTaskDeps = {
    // [T-332 S2 修补] 扫僵尸是系统 daemon(schedulerCtx 无选中号):走系统级
    //   listRunningTasksSystem(跨号、只 running、不经 requireAccountId),不再用
    //   用户面 listTasks(S2 已 strict 按号,无号会抛 AccountRequiredError)。
    listRunningTasks: async (c: RequestContext) => {
      backgroundControl.signal.throwIfAborted();
      return aiService.listRunningTasksSystem(c);
    },
    markFailed: (c: RequestContext, taskId: string, msg: string) => {
      backgroundControl.signal.throwIfAborted();
      return aiService.markFailed(c, taskId, msg);
    },
    ctx: schedulerCtx,
    now: deps.now,
    staleMs: envMsOf("CREATOROS_STALE_AI_TASK_MS", 2 * 60 * 60 * 1000),
  };
  const runAiTaskSweep = (processStartedAt?: string) => {
    if (backgroundControl.signal.aborted || sweepInFlight) return;
    const work = sweepStaleAiTasks({...sweepAiTaskDeps, ...(processStartedAt ? {processStartedAt} : {})})
      .catch(e => {if (!backgroundControl.signal.aborted) console.error("[scheduler] 清扫僵尸 ai_task 失败:", e);})
      .finally(() => {if (sweepInFlight === work) sweepInFlight = undefined;});
    sweepInFlight = work;
  };
  runAiTaskSweep();
  // [T-389] 低频周期复扫(默认 30min,CREATOROS_AI_TASK_SWEEP_INTERVAL_MS 可配):兜
  // 「启动扫单条 markFailed 失败」与「本进程运行期悬挂超阈值」的残留。带 processStartedAt
  // 锚 → 进程内类型只判上一进程遗留,本进程正在跑的活任务不误杀(落回年龄门)。
  // fire-and-forget,best-effort;测试/CI 环境不起,unref
  // 不占进程退出。
  if (
    !(process.env.NODE_ENV === "test" || process.env.VITEST || process.env.CI)
  ) {
    const processStartedAt = deps.now();
    if (!backgroundControl.signal.aborted) sweepTimer = setInterval(() => runAiTaskSweep(processStartedAt),
      envMsOf("CREATOROS_AI_TASK_SWEEP_INTERVAL_MS", 30 * 60 * 1000));
    sweepTimer?.unref?.();
  }

  // [T-255a] 启动清扫孤儿沙箱(T-207 sweep 兜底同族):采纳/丢弃/失败本会清沙箱,
  // 残留 = 进程中途被杀的孤儿;超 7 天(mtime)一律清除。fire-and-forget,不阻断启动。
  // [T-869] HyperFrames 若随应用一起被杀，自己的 finally 无法执行，会遗留数千张
  // captured-frames。启动时先定向删帧，不等待 7 天，也不碰 out/ 候选成片。
  await sweepInterruptedRenderFrames(executionWorkspacesRoot)
    .then((result) => {
      if (result.directoriesRemoved > 0) {
        console.info("[execution] 已清理中断渲染逐帧缓存", result);
      }
    })
    .catch((e) => console.error("[execution] 启动清理逐帧缓存失败:", e));
  void sweepOrphanSandboxes(executionWorkspacesRoot).catch((e) =>
    console.error("[execution] 启动清扫孤儿沙箱失败:", e),
  );

  // [T-517] 单一持久自动化 driver：scheduled_job 只供 due producer 读取；
  // execution_tasks/PersistentTaskService 才是 lease/attempt/recovery 唯一真值。
  const {start:startUnifiedAutomationDriver,stop:stopUnifiedAutomationDriver}=createSchedulingAutomation({
    aiService,schedulingService,schedulerCtx,
    syncDailyExecutionRuns:(ctx)=>dailyTopicRuns.syncExecutionRuns(ctx),
    syncCollectionExecutionRuns:(ctx)=>collectionRunState.syncExecutionRuns(ctx),
    staleJobRunMs:envMsOf("CREATOROS_STALE_JOB_RUN_MS",30*60*1000),
    deps,triggerDeps,flywheelSourceKinds,dispatchScheduledCollection,persistentTaskService,
    scheduledChildren:createExecutionScheduledChildService(db,{now:deps.now}),
    wakeDelegated:()=>{modelWorker?.start();wakeScheduledFlywheel();},
  });
  stopAutomation = stopUnifiedAutomationDriver;
  if (backgroundControl.signal.aborted) await stopUnifiedAutomationDriver();

  // ContentCalendar (module 22, Wave 5–7): the service builds a per-ctx user-scoped
  // repo over the shared db; peer modules are reached ONLY through narrow injected
  // ports bound here to the REAL public services (no cross-module repo import,
  // foundation §1). platformAccounts.getAccount is the account ownership gate;
  // publishing.isOutputPublished reads already-ingested publishing reality for the
  // reconcile pass (C-4 — derived from PublicationService.listPublications status, no
  // new write path); candidates.exists is the C-3 FK validation (wraps getCandidate,
  // which throws OwnershipError when absent — we never create a Candidate here);
  // notifications.notify is the 断更 seam (best-effort no-op until a public
  // create-notification op lands — mirrors the learnings.adjustConfidence seam below).
  const calendarFor=(store:typeof db):ContentCalendarService=>
    createContentCalendarService({
      db:store,
      now: deps.now,
      nextId: deps.nextId,
      clock: { now: deps.now },
      platformAccounts: {
        getAccount: (ctx, accountId) =>
          createPlatformAccountService({db:store,...deps}).getAccount(ctx, accountId),
      },
      publishing: {
        isOutputPublished: async (ctx, contentOutputId) => {
          const pubs = await workPublishingFor(store).listPublications(
            ctx,
            contentOutputId,
            { limit: 100, offset: 0 },
          );
          return pubs.some((p) => p.status === "published");
        },
      },
      candidates: {
        exists: async (ctx, candidateId) => {
          try {
            await assistantCandidateFor(store).getCandidate(ctx, candidateId);
            return true;
          } catch {
            return false;
          }
        },
      },
      notifications: {
        // No public create-notification op this wave (OQ5): the 断更 reminder is a
        // Notifications/Todo concern wired via getLaggingAccounts on the Wave-4
        // Dashboard. Best-effort no-op seam keeps reconcile total + deterministic.
        notify: async () => {},
      },
      identity: {
        getEffectiveTimezone: async (ctx) =>
          (await createIdentityService(createIdentityRepository(store,deps),deps).getCurrentUser(ctx)).timezone,
      },
      projects: {
        getScheduleProject: (ctx, projectId) =>
          workProjectsFor(store).getScheduleProject(ctx, projectId),
      },
      schedulePublishing: {
        getProjectPublicationFact: (ctx, projectId) =>
          workPublishingFor(store).getProjectPublicationFact(ctx, projectId),
      },
    });
  const contentCalendarService=calendarFor(db);
  const contentCalendar = createContentCalendarTransport(
    () => contentCalendarService,
  );

  // MaterialLinks (用料链 / Bill-of-Materials, Plan A4): the service builds a per-ctx
  // user-scoped repo over the shared db (the service mints one per request; the repo
  // bakes userId in). The transport returns this ONE shared service. Entity/project/
  // output references remain soft SQL references, but the injected public-service
  // ports validate every production write without importing peer repositories.
  // delete is ownership-gated (cross-user → OwnershipError → 404). Clock/ids share the
  // deterministic `deps` (createSeq keeps matlink ids collision-free across requests).
  const materialLinksService = createMaterialLinksService({
    db,
    now: deps.now,
    nextId: deps.nextId,
    assertProjectOwned:(ctx,projectId)=>projectsService.getProject(ctx,projectId),
    resolveOutputProjectId: (ctx, outputId) =>
      projectsService.getProjectIdByOutput(ctx, outputId),
    assertKnowledgeOwned: (ctx, knowledgeId) =>
      knowledgeService.getKnowledge(ctx, knowledgeId),
    assertAssetOwned: (ctx, assetId) => assetsService.getAsset(ctx, assetId),
  });
  const materialLinks = createMaterialLinksTransport(
    () => materialLinksService,
  );

  // [T-212a] 对标源 CRUD transport(benchmarkService 已在 collectors 装配前创建,此处复用同一实例)。
  const benchmark = createBenchmarkTransport(() => benchmarkService);
  // [T-349] 单条按需逐字稿(composition-only op):wrap benchmark transport,拦
  //   benchmark.works.transcribe(module transport 不认它 —— 触发要 transcribe 原语 + 号登录态,
  //   在 composition 层才可见,同 schedulingWithRunNow / scheduledJobs.runNow 约定)。其余 op 透传。
  //   origin 隔离:逐字稿落 benchmark_works 自身(saveWorkTranscript),**永不建 imported project/artifact**。
  const benchmarkWithTranscribe: Transport = {
    async request(endpoint, input, ctx) {
      if (endpoint.id === "benchmark.works.transcribe") {
        if (!ctx) throw new Error("AuthenticationError: transcribe requires ctx");
        const { params, body } = (input ?? {}) as {
          params?: { workId?: string };
          body?: { workId?: string };
        };
        const workId = params?.workId ?? body?.workId ?? "";
        // 叠号门:查不到/跨号 → null → ownership 404(不泄露行存在)。
        const work = await benchmarkService.getWork(ctx, workId);
        if (!work) {
          throw new BenchmarkOwnershipError(
            `OwnershipError: benchmark work not found: ${workId}`,
          );
        }
        const data=await benchmarkTranscription.transcribe(ctx,workId);
        return {data,meta:{requestId:ctx.requestId}};
      }
      return benchmark.request(endpoint, input, ctx);
    },
  };
  // 来源与任务回执在后端原子提交；事务后沿原派发入口唤醒同一个任务。
  const projectsWithTranscribe = createProjectsWithTranscribe({
    projects,
    submit: (ctx, input) => aiService.createProjectTranscriptionTask(ctx, input),
    wake: async (ctx, task) => {
      await ai.request(ENDPOINTS.createAITask, {
        params: undefined, query: undefined,
        body: {taskType: task.taskType, attemptId: task.attemptId, inputData: task.inputData},
      }, ctx);
    },
  });
  // [T-235b] 热点信源 CRUD transport(trendSourcesService 已在 collectors 装配前创建,复用同一实例)。
  const trendSources = createTrendSourcesTransport(() => trendSourcesService);
  // [T-235c] 指定收藏夹登记 CRUD transport(favoritesService 已在 collectors 装配前创建,复用同一实例)。
  const favoritesFolders = createFavoritesTransport(() => favoritesService);
  // [T-235d] 选题归因只读 transport(topicAttributionService 已在 collectors 装配前创建,复用同一实例)。
  const topicAttribution = createTopicAttributionTransport(
    () => topicAttributionService,
  );

  // Query services (module Q, Wave 4 — SPEC §19). Composition module: NO repo, NO
  // SQL. Each composer is built with facade interfaces; here the composition root
  // binds those facades to the REAL public services (consumed only via their
  // index.ts entries above — projectsService / publishingService / analyticsService
  // / learningsService / notificationsRepo→service / knowledgeService / assetsService
  // / searchService). The request's `ctx` is threaded UNCHANGED into every facade
  // call, so each downstream service enforces its own eq(userId, ctx.userId) scope.
  //
  // Every page facade below binds only to public module services. Project Overview
  // reads its root/stages/outputs/activities through Projects' narrow composition
  // port, then joins Artifacts, MaterialLinks/Assets and Publishing here. No peer
  // repository access and no synthetic empty project projection.
  const notificationsServiceForQuery = createNotificationsService(
    notificationsRepo,
    deps,
  );

  const dashboardQuery = createDashboardApplication({projectsService,publishingService,analyticsService:{...analyticsService,...withDashboardAnalyticsCache(analyticsService,createPageReadRevisionReader(db))},learningsService,executionService,candidateService,platformAccountService,contentCalendarService,notificationsServiceForQuery,resolveImportedPublicationIds});

  const overviewQuery = createProjectOverviewApplication({projectsService,publishingService,assetsService,artifactsService,materialLinksService});

  const searchQuery = createGlobalSearchQueryService({
    search: {
      search: (ctx, query, opts) => searchService.search(ctx, query, opts),
      // [T-051 2d] tab 计数走全量分面(不受 per-type top-N 截断)。
      facets: (ctx, query) => searchService.facets(ctx, query),
      recordSearch: (ctx, input) => searchService.recordSearch(ctx, input),
      listHistory: (ctx, limit) => searchService.listHistory(ctx, limit),
    },
  });

  const publishingCenter = createPublishingCenterQueryService({
    publishing: {
      listPublicationsForUser: async (ctx) => {
        const rows = await publishingService.getRecentPublications(ctx, {
          limit: 200,
        });
        return rows.map((r) => ({
          id: r.id,
          title: r.id,
          projectId: r.contentOutputId,
          projectTitle: "",
          platform: r.platform as "youtube",
          publishedAt: r.publishedAt ?? r.createdAt,
          status: r.status as "published",
          views: 0,
          engagement: 0,
        }));
      },
    },
    analytics: {
      getPublishingMetrics: async () => ({
        metrics: [],
        platformComparison: [],
        trend: [],
        topContent: [],
      }),
    },
  });

  const dailyReportQuery = createDailyReportApplication({
    now: deps.now, projectsService, publishingService, analyticsService, trafficService,
    readAccountName: async ctx => ctx.groupId ? (await accountGroupService.get(ctx,ctx.groupId)).name : ctx.accountId ? (await platformAccountService.getAccount(ctx, ctx.accountId)).accountHandle : null,
    readAccountProfileUrl: async ctx => {
      if (!ctx.accountId) return null;
      const account = await platformAccountService.getAccount(ctx, ctx.accountId);
      // SEMANTIC_BOUNDARY_ALLOW: 按已绑定平台及真实 sec_uid 构建公开主页地址，不推测账号或内容。
      return account.platform === "douyin" && account.externalAccountId?.trim()
        ? `https://www.douyin.com/user/${encodeURIComponent(account.externalAccountId.trim())}` : null;
    },
    readPositioningOneLiner: async ctx => (await positioningService.readPositioningCenter(ctx)).currentStatement?.oneLiner?.trim() || null,
    readScript: async (ctx, projectId) => {
      const script=await readConfirmedProjectScript(ctx,projectId);
      if(script!==null)return script.fullText;
      return readProjectRadarDraftSeed(ctx, projectId);
    },
    readPositioning: async ctx => {
      const center = await positioningService.readPositioningCenter(ctx);
      const profile = center.profile;
      return [center.currentStatement?.oneLiner, profile?.field, profile?.audience, profile?.differentiation].filter(Boolean).join("\n") || null;
    },
  });
  const groupOverviewQuery=createGroupWorkspaceApplication({groups:accountGroupService,projects:projectsService,publishing:publishingService,analytics:analyticsService,nativeReports:platformCollectionService,collectedMetrics:{readDashboardSummary:(ctx,input)=>platformCollectionService.readDashboardSummary(ctx,input,accountGroupService.readMembershipEvidence)},dashboard:dashboardQuery,now:deps.now});
  const queryServices = createQueryServicesTransport({
    groupOverview:groupOverviewQuery,
    dailyReport: dailyReportQuery,
    dashboard: dashboardQuery,
    overview: overviewQuery,
    search: searchQuery,
  });

  // [T-135] canonical external sources 种子已退役(用户裁决 2026-07-05:新库/新用户开箱空)。
  // 外部源全部来自用户运行时真实创建/绑定(抖音扫码走 CDP 连已登录 Chrome,不预置任何来源行)。

  // 本机用户已在装配入口经identity初始化；此处不再种固定身份或演示项目。

  // T-1022：共享知识/选题/雷达按当前组幂等；私有采集只为真实具备绑定证据的账号回填。
  // 这里只建计划，不触发浏览器或外网；组归档不等价于隐藏活跃平台账号。
  const startupTaxonomy=createTaxonomyService(taxonomyRepo,taxonomyAccess);
  const ensureStartupJobs=async(ctx:RequestContext,privateCollector:boolean,platform='douyin')=>{
    await ensureCollectionJobs(ctx,{
      defaults:collectionJobDefaultsForPlatform(platform).filter(tpl=>PRIVATE_COLLECTION_SOURCE_KINDS.has(tpl.sourceKind)===privateCollector),
      listJobsBySourceKind:async(c,sourceKind)=>{
        const {rows}=await schedulingService.listJobs(c,{sourceKind,...(privateCollector?{accountId:c.accountId}:{}),limit:1,offset:0});
        return rows.map(row=>({id:row.id,accountId:row.accountId??null,enabled:row.enabled,target:row.target??{}}));
      },
      createJob:async(c,input)=>{
        const job=await schedulingService.createJob(c,{...input,systemManaged:privateCollector||input.systemManaged===true||input.sourceKind==='intelligence.sync'},privateCollector?{backgroundCollector:true}:undefined);
        return {id:job.id};
      },target:{},
    });
  };
  try{
    await runAccountGroupStartup({userId:localUser.id,requestId:'startup-account-groups',source:'ingestion'},{
      listAccounts:(c,q)=>platformAccountService.listAccounts(c,q),
      membership:(c,id)=>accountGroupService.forAccount(c,id),
      group:(c,id)=>accountGroupService.get(c,id),
      capabilities:c=>platformAccountService.getBindingCapabilities(c),
      hasCredentialEvidence:collectionPlanEvidence,
      seedGroup:async c=>{await seedWinVideoTutor(knowledgeService,c,{taxonomyService:startupTaxonomy});await fixupWinVideoTutorModuleTags(knowledgeService,startupTaxonomy,c);},
      ensureSharedJobs:c=>ensureStartupJobs(c,false),
      ensurePrivateJobs:(c,a)=>ensureStartupJobs(c,true,a.platform),
      warn:(stage,error,accountId)=>console.warn(`[startup] ${stage}未完成${accountId?`(账号 ${accountId})`:''}，其余工作区继续启动：`,error instanceof Error?error.message:error),
    });
    await repairSeedTitles(localUser.id,'win-video-tutor',WIN_VIDEO_TUTOR_LEGACY_TITLE_PREFIX);
  }catch(error){console.warn('[startup] 账号组默认内容与采集计划补齐未完成，app仍可启动：',error instanceof Error?error.message:error);}

  // [T-050] canonical 通知种子已退役(demo 文案指向已删除的演示项目);通知全部
  // 来自运行时真实事件。

  // [T-135] canonical knowledge graph 种子已退役(金句 items+revisions+relations 都是
  // Zyong Zhu 假内容)。知识库开箱空;真实知识由用户导入/蒸馏/对话沉淀写入。
  // (下方仍保留用户抖音真实作品的金句知识种子 douyinKnowledge*,那是真内容不是 canonical。)

  // [T-135] canonical assets graph 种子已退役(素材 assets+files 都是 Zyong Zhu 假素材)。
  // /assets 画廊开箱空;真实素材由用户上传/录制/生成写入。

  // [T-050] canonical artifacts 种子已退役(挂在已删除的 demo 项目上)。
  // 真实项目的 artifact 由 AI 节点首次起草时创建(见 AdoptCandidateCard.prepareInput)。
  await rebuildOwnedSearchIndex(db,localUser.id,deps.now);

  // [T-050] canonical analytics 种子已退役(快照/留存/观众全挂在已删除的 demo 发布上)。
  // 真实指标由采集管线写入(self.metrics/self.detail,T-030/T-036)。

  // Identity与服务使用同一数据库；请求身份来自session，本机后台任务使用真实主用户。
  // Settings (module 03): one repository over the shared db; the service's
  // account read (`settings.get`) delegates to the Identity service's
  // getCurrentUser (injected as the accountReader — NO cross-module repo import,
  // foundation §1). The preference/model/agent mutations are user-scoped via the
  // per-ctx repo. resolveModelForCapability (public on the service) is what the AI
  // worker reads. Clock/ids share the deterministic `deps`.
  // T-147 P2 本地加密 —— master key 已在工厂前段解析([T-370a] 与 browser_sessions 共用),
  // 注入 settings repo 后 model_configurations.secret_value 静态加密(AES-256-GCM),
  // 读出透明解密。web 路径永不崩(降级 key)。
  const settingsRepo = createSettingsRepository(db, { ...deps, masterKey });
  const integrationCredentials = createIntegrationCredentials(db, masterKey);
  const settingsServiceFor=(store:typeof db)=>createSettingsService(
    () => store===db?settingsRepo:createSettingsRepository(store,{...deps,masterKey}),
    (ctx) => identity.getCurrentUser(ctx),
    // Account profile WRITE (`PATCH /me`) — delegated to Identity's
    // updateProfile, the same boundary as the read above. Settings owns no
    // `users` repo (foundation §1: no cross-module repository import).
    (ctx, patch) => identity.updateProfile(ctx, patch),
    {
      get(skillId) {
        const base = getOfficialSkillBase(skillId);
        return base
          ? {
              ...base,
              system: base.methodSystem,
              supportsCompletionPolicySchema: () =>
                base.completionPolicyAdapter !== null,
            }
          : null;
      },
      list() {
        // T-770:设置页是“账号可定制 Skill”管理面。editableFields=[] 的系统元 Skill 不在此
        // 暴露，避免渲出可编辑 textarea/保存按钮后再由服务端拒绝的假交互；运行时 official
        // provider 仍使用下方未过滤的 listOfficialSkillBases，snapshot 能正常冻结它。
        return listOfficialSkillBases()
          .filter((base) => base.editableFields.length > 0)
          .map((base) => ({
            ...base,
            system: base.methodSystem,
            supportsCompletionPolicySchema: () =>
              base.completionPolicyAdapter !== null,
          }));
      },
    },
    undefined,
    async(ctx,write)=>store.transaction(async tx=>{
      // SEMANTIC_BOUNDARY_ALLOW:用户级偏好写锁，串行原对象写入；缺行首次插入也受保护。
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('creatoros:preferences'),hashtext(${ctx.userId}))`);
      return write(createSettingsRepository(tx as unknown as typeof db,{...deps,masterKey}));
    }),
    async(ctx,value,options)=>{
      const choices=effectiveModelRouting(value),snapshot=await captureSelectedModelSnapshot(ctx,store,Object.values(choices),undefined,options?.checkCodex?'check':'peek'),read=createSelectedModelSnapshotReader(snapshot);
      const capabilities=await Promise.all(modelRouteCatalog.map(async entry=>{
        const source=choices[entry.family],metadata=source==='codex'&&!snapshot.codex?{status:'unverified' as const,reasonCode:'CODEX_STATUS_UNAVAILABLE'}:await read(entry,source);
        return {capability:entry.capability,mode:entry.mode,source,status:metadata.status,reasonCode:metadata.reasonCode??null};
      }));
      return {effectiveChoices:choices,capabilities};
    },
  );
  const settingsService=settingsServiceFor(db);
  readStoredChannelModelCredential = (ctx, scopeId, serviceId) =>
    settingsService.getChannelModelCredential(ctx, scopeId, serviceId);
  type RoutingFamily=keyof ReturnType<typeof effectiveModelRouting>;
  async function ensureOfficialAuthority(ctx:RequestContext,signal?:AbortSignal,expectedScopeId?:string){
    if(process.env.CREATOROS_MODEL_BENEFITS_ENABLED!=="1")return readChannelModelAuthority();
    return ensureModelBenefitAuthority({signal,expectedScopeId,
      putManagedCredential:(scopeId,serviceId,token)=>settingsService.setChannelModelCredential(ctx,scopeId,serviceId,token).then(()=>undefined),
    },async scopeId=>{const token=await settingsRepo.getChannelModelCredential(ctx,scopeId,"omnihi-main");return !!token&&token!==SECRET_DECRYPT_FAIL_SENTINEL;});
  }
  /** 正式owner锁前准备；返回值不出网，只核本事务自己的偏好、授权scope/epoch和Key。 */
  async function prepareModelAuthority(ctx:RequestContext,family:RoutingFamily,signal?:AbortSignal):Promise<(store:Db)=>Promise<void>>{
    if(process.env.CREATOROS_MODEL_BENEFITS_ENABLED!=="1")return async()=>undefined;
    const preference=await settingsRepo.getPreferences(ctx),revision=preference?.modelRoutingRevision??0;
    const choices=effectiveModelRouting({choices:preference?.modelRouting??null,legacyExecutionEngine:preference?.assistantExecutionEngine==='codex'?'codex':'pi'});
    if(choices[family]!=="official")return async()=>undefined;
    let authority:Awaited<ReturnType<typeof ensureOfficialAuthority>>;
    try{authority=await ensureOfficialAuthority(ctx,signal);}
    catch(error){
      signal?.throwIfAborted();
      // SEMANTIC_BOUNDARY_ALLOW: 仅落实原ASR协议的availability回退；认证/签名/归属/取消不降级。
      if(family==='audio'&&error instanceof ClientConfigPullError&&['MODEL_CREDENTIAL_NOT_CONFIGURED','MODEL_CREDENTIAL_PROVISIONING','AI_CREDIT_BOOTSTRAP_PENDING','CLIENT_CONFIG_NETWORK_UNAVAILABLE','MODEL_BENEFIT_REFRESH_PENDING'].includes(error.code))return async()=>undefined;
      throw error;
    }
    signal?.throwIfAborted();
    if(authority.authority!=="channel"){
      if(authority.outcome==='security_error')throw new ClientConfigPullError('CLIENT_CONFIG_INVALID','官方模型目录或授权身份无法验证',false);
      // 随后原snapshot reader仍冻结official unavailable + existing-local-asr身份，不改用户选择。
      if(family==='audio'&&authority.outcome==='unreachable')return async()=>undefined;
      throw new CapabilityModelRoutingError('MODEL_CREDENTIAL_UNAVAILABLE',family);
    }
    return async store=>{
      signal?.throwIfAborted();
      const repo=store===db?settingsRepo:createSettingsRepository(store,{...deps,masterKey}),current=await repo.getPreferences(ctx);
      const currentChoices=effectiveModelRouting({choices:current?.modelRouting??null,legacyExecutionEngine:current?.assistantExecutionEngine==='codex'?'codex':'pi'});
      const token=await repo.getChannelModelCredential(ctx,authority.scopeId,"omnihi-main"),live=await readChannelModelAuthority();
      if((current?.modelRoutingRevision??0)!==revision||currentChoices[family]!=="official"||live.authority!=="channel"||live.scopeId!==authority.scopeId||!token||token===SECRET_DECRYPT_FAIL_SENTINEL)
        throw new CapabilityModelRoutingError('MODEL_ROUTE_IDENTITY_CHANGED',family);
      signal?.throwIfAborted();
    };
  }
  function familyForCapability(capability:string):RoutingFamily{
    if(capability==='asset.classify')return 'vision';
    if(capability==='image.generate'||capability==='image.edit')return 'image';
    if(capability==='video.generate')return 'video';
    if(capability==='transcribe.audio')return 'audio';
    if(capability==='knowledge.search.embed')return 'embed';
    return 'text';
  }
  async function captureSelectedModelSnapshot(ctx:RequestContext,store:Db,sources:readonly string[],signal?:AbortSignal,purpose:'read'|'peek'|'check'='read'):Promise<SelectedModelSnapshot>{
    signal?.throwIfAborted();
    const repo=store===db?settingsRepo:createSettingsRepository(store,{...deps,masterKey});
    const [rows,authority,codex]=await Promise.all([
      repo.listModels(ctx),
      sources.includes('official')?readChannelModelAuthority():Promise.resolve(null),
      sources.includes('codex')?(purpose==='peek'?Promise.resolve(localCodexStatus.peek(ctx)):localCodexStatus.read(ctx,signal,purpose==='check').catch(error=>{signal?.throwIfAborted();if(purpose==='check')throw error;return null;})):Promise.resolve(null),
    ]);
    signal?.throwIfAborted();
    let official:SelectedModelSnapshot['official']=null;
    if(authority?.authority==='channel'&&authority.bundleDigest){
      const capabilities=[...new Set(['default',...modelRouteCatalog.map(entry=>entry.mode==='vision'?'asset.classify':entry.capability)])];
      // 同一个store/同一个验签scope；不从root连接重读tx配置，不申请按次Key。
      const {selections,selectionErrors}=await repo.getChannelModelSelections(ctx,authority.scopeId,capabilities);
      signal?.throwIfAborted();
      const serviceIds=new Set<string>();
      for(const capability of capabilities){
        const models=authority.payload.models;
        const selectionCapability=models&&typeof models==='object'&&!Array.isArray(models)&&Object.hasOwn(models,capability)?capability:'default';
        let route:ReturnType<typeof resolveChannelCapabilityRoute>;
        try{route=resolveChannelCapabilityRoute(authority.payload,capability,{allowDefaultFallback:true,selectedOptionId:selections[selectionCapability]});}
        catch{continue;} // 未用目录项的错误由该项reader投影unavailable，不能阻断其它合法能力。
        if(route?.serviceId)serviceIds.add(route.serviceId);
      }
      const credentialAvailable=await repo.getChannelModelCredentialAvailability(ctx,authority.scopeId,[...serviceIds]);
      signal?.throwIfAborted();
      for(const id of serviceIds){
        const status=authority.managedCredentials?.[id]?.status;
        if(status==='not_configured'||status==='unavailable')credentialAvailable[id]=false;
      }
      official={scopeId:authority.scopeId,bundleDigest:authority.bundleDigest,payload:authority.payload,selections,credentialAvailable,selectionErrors};
    }
    return {ctx,rows:rows.map(row=>({...row,settings:row.settings&&typeof row.settings==='object'&&!Array.isArray(row.settings)?row.settings as Record<string,unknown>:{}})),env:{...process.env},official,codex};
  }
  async function resolveRootExecutionRoute(ctx:RequestContext,store:Db,trustedRoute?:ExecutionRoute,family?:RoutingFamily):Promise<ExecutionRoute>{
    if(trustedRoute)return frozenExecutionRoute({executionRoute:trustedRoute});
    if(store===db&&family){const check=await prepareModelAuthority(ctx,family);await check(db);}
    const repo=store===db?settingsRepo:createSettingsRepository(store,{...deps,masterKey});
    const preference=await repo.getPreferences(ctx);
    const choices=effectiveModelRouting({choices:preference?.modelRouting??null,legacyExecutionEngine:preference?.assistantExecutionEngine==='codex'?'codex':'pi'});
    const snapshot=await captureSelectedModelSnapshot(ctx,store,Object.values(choices));
    // 通用任务还未由业务adapter产生真实模型步骤；这里只冻结完整map，实际消费者再核自己的项。
    return freezeSelectedModelRoutes({choices,revision:preference?.modelRoutingRevision??0,read:createSelectedModelSnapshotReader(snapshot)});
  }
  async function prepareChatRouting(ctx:RequestContext,input:{mode:"text"|"vision";executionEngine?:"pi"|"codex";legacyExecutionEngine?:"pi"|"codex"},signal?:AbortSignal){
    signal?.throwIfAborted();
    if(input.executionEngine!=='codex'){const check=await prepareModelAuthority(ctx,input.mode,signal);await check(db);}
    const preference=await settingsRepo.getPreferences(ctx);
    const choices=effectiveModelRouting({choices:preference?.modelRouting??null,legacyExecutionEngine:preference?.assistantExecutionEngine==='codex'?'codex':'pi'}),revision=preference?.modelRoutingRevision??0;
    const snapshot=await captureSelectedModelSnapshot(ctx,db,[...Object.values(choices),...(input.executionEngine==='codex'?['codex']:[])],signal);
    const read=createSelectedModelSnapshotReader(snapshot);
    const engineForMode=(mode:'text'|'vision'):'pi'|'codex'=>input.executionEngine==='codex'||choices[mode]==='codex'?'codex':'pi';
    // 不提前以text可用性拦截vision；显式pi冲突由真实主route的freeze准确拒绝。
    return {executionEngine:engineForMode(input.mode),engineForMode,
      freeze:(capability:string,mode:'text'|'vision')=>freezeSelectedModelRoutes({choices,revision,main:{mode,capability},explicitEngine:input.executionEngine,read})};
  }
  const onboardingState = createOnboardingState(db, (ctx, id) => platformAccountService.getAccount(ctx, id), (ctx, id) => accountGroupService.get(ctx, id));
  const settings = createSettingsTransport(() => settingsService, integrationCredentials, onboardingState,reportingLocal,observability);
  resolveEffectiveSkillSnapshotForRuntime =
    createEffectiveSkillSnapshotResolver({
      officialSkills: {
        get: getOfficialSkillBase,
        list: listOfficialSkillBases,
        platformPolicy: () => ({
          version: PLATFORM_POLICY_VERSION,
          text: PLATFORM_POLICY_TEXT,
        }),
      },
      groupOverlays:{listBySkillIds:(ctx,skillIds)=>settingsRepo.listAccountSkillOverlays(ctx,skillIds)},
      accountOverlays: {
        listBySkillIds: (ctx, skillIds) =>
          settingsRepo.listAccountSkillOverlays(ctx, skillIds),
      },
      now: deps.now,
    });

  // T1045 审核根使用同tx原owner。task runtime不可捕获根Settings repo；无需第二队列。
  const workReviewAiFor=(store:typeof db)=>createAiService({...aiOwnerDeps,db:store,
    resolveTaskRuntimeData:createTransactionalTaskRuntimeResolver(store,{...deps,masterKey,
      resolveExecutionRoute:(c,tx)=>resolveRootExecutionRoute(c,tx),
      officialSkills:{get:getOfficialSkillBase,list:listOfficialSkillBases,
        platformPolicy:()=>({version:PLATFORM_POLICY_VERSION,text:PLATFORM_POLICY_TEXT})},
      readPinnedAuthority:async()=>pinModelAuthority(await readChannelModelAuthority()),
    }),
  });
  // T1042：画布组合原owner，同tx的AI runtime Settings/Assets/Projects均用传入连接。
  let assistantSystemRoot!:Awaited<ReturnType<typeof createAssistantSystemRoot>>;
  const creativeCanvasRoot=createCreativeCanvasRoot(db,deps,{
    ai:workReviewAiFor,assets:workAssetsFor,projects:workProjectsFor,
    prepareModelAuthority:(c,capability)=>prepareModelAuthority(c,familyForCapability(capability)),
    resolveTemplateRequirement:(c,id,version,tx)=>tx?createVisualTemplateService(tx,{assertImageReference:async(context,ref)=>{const owner=workAssetsFor(tx),asset=await owner.getAsset(context,ref.assetId);if(asset.assetType!=="image"||asset.status!=="active")throw new AssetConflictError("参考图片不是可用素材");const exact=await owner.readImageReference(context,ref.assetId,ref.fileId);if(exact.checksum!==ref.checksum)throw new AssetConflictError("图片文件已变化，请重新选择");return {fileId:exact.fileId,checksum:exact.checksum};}}).resolveRequirement(c,id,version):visualTemplateService.resolveRequirement(c,id,version),
    resolveCapability:async(c,capability,store)=>{const spec=capability==="video.generate"?await resolveMultimodalSpec(c,capability,store):await assertImageCapability(c,capability,store);return "engine" in spec?spec:{provider:spec.provider,model:spec.model};},
    assetLimit:{maxCalls:6,maxTokens:1_000_000,deadlineMs:1_800_000},
    assertProposalAdmission:(c,input,store)=>assistantSystemRoot.service.assertGenerationAdmission(c,input,store),
    wake:(c,id)=>wakeBusinessTask(c,id,"asset.generate"),
    projectCandidate:(_c,input)=>businessExecution.projectCandidate(input),
  });

  const workReviewRoot=createWorkReviewRoot(db,deps,{
    owners:store=>({projects:workProjectsFor(store),articles:workArticlesFor(store),graphicPosts:workGraphicFor(store),
      moments:workMomentsFor(store),compositions:workCompositionsFor(store),assets:workAssetsFor(store),
      production:workProductionFor(store),outputScripts:workScriptsFor(store),publishing:workPublishingFor(store)}),
    artifacts:workArtifactsFor,ai:workReviewAiFor,prepareModelAuthority:c=>prepareModelAuthority(c,'text'),
    positioning:store=>createPositioningService({...positioningOwnerDeps,db:store}),
    materials:workMaterialsFor,sources:workSourceService,
    // root先装配真实Production frozen-file owner；其历史capture缺证据必须null，不读currentFile。
    frozenProductionFiles:workProductionFileBindings,
    wake:(c,id)=>wakeBusinessTask(c,id,"work.review"),
  });
  const workReviews=workReviewRoot.transport;

  // T1045：朋友圈模型只产候选；正式稿与组合血缘在原owner同一事务采纳。
  const momentsModelPorts:MomentsModelPorts={
    moments:workMomentsFor,ai:workReviewAiFor,prepareModelAuthority:c=>prepareModelAuthority(c,'text'),
    readSource:(c,id,ref,tx)=>workSourceService.read(c,id,ref,tx),
    readRule:(c,ref,tx)=>createPositioningService({...positioningOwnerDeps,db:tx}).getStatement(c,ref.versionId),
    async readAllowedFile(c,projectId,file,tx){
      await workSourceService.assertFile(c,projectId,file,tx);
      const owner=workAssetsFor(tx),asset=await owner.getAsset(c,file.assetId);
      if(asset.assetType!=="image"||asset.status!=="active")throw Object.assign(new Error("朋友圈允许配图必须为已确认的图片素材"),{code:"ConflictError"});
      await owner.assertAssetFileOwned(c,file.assetId,file.assetFileId,true);
      const exact=await owner.readMediaFile(c,file.assetId,file.assetFileId);
      return {...file,checksum:exact.fileDigest};
    },
    async lockMoments(c,id,tx){const current=await workMomentsFor(tx).get(c,id);await workProjectsFor(tx).getProject(c,current.projectId,true);await workArtifactsFor(tx).getArtifact(c,current.artifactId,true);},
    wake:(c,id)=>wakeBusinessTask(c,id,"moments.draft"),
    resumeOriginalExecution:resumeModelExecution,
    recordMomentsFieldAdoption:(c,input,tx)=>createWorkMomentsLineageService({...deps,moments:workMomentsFor,compositions:workCompositionsFor,
      assertProject:async(context,id,store,lock)=>{await workProjectsFor(store).getProject(context,id,lock);},
      readAdoption:(context,id,requestId,store)=>createMomentsModelService({db:store,...deps,ports:momentsModelPorts}).readAdoptionReceipt(context,id,requestId),
    }).record(c,input,tx),
  };
  const momentsModelRoot=createMomentsModelRoot(db,deps,momentsModelPorts,()=>workMomentsFor(db));
  moments=momentsModelRoot.transport;


  // T-147 P5 — 装配一机一码激活门 service(复用上面解析的 masterKey 加密激活码,同 db)。
  // web/dev 装了不触发(门控前置 isDesktopRuntime 判 false 直接放行);桌面态才真 check/activate。
  const activationService = await assembleActivationService({
    db,
    masterKey,
    env: process.env,
  });

  const assertCodexCapability=async(ctx:RequestContext,capability:'text'|'imageUnderstanding'|'imageGeneration')=>{
    const status=await localCodexStatus.read(ctx);
    if(!status.available||status.capabilities?.[capability]!==true)throw Object.assign(new Error(capability==='imageGeneration'?status.capabilities?.imageErrorCode??status.errorCode??'CODEX_IMAGE_CAPABILITY_UNAVAILABLE':status.errorCode??'CODEX_CAPABILITY_UNAVAILABLE'),{code:capability==='imageGeneration'?status.capabilities?.imageErrorCode??status.errorCode??'CODEX_IMAGE_CAPABILITY_UNAVAILABLE':status.errorCode??'CODEX_CAPABILITY_UNAVAILABLE'});
  };
  type ModelRuntimeOwner={aiTaskId?:string;executionTaskId?:string;ref?:import('@creatoros/contract/execution-worker').ExecutionRef;mode?:ModelRouteMode};
  async function readOwnedModelRuntime(c:RequestContext,owner:ModelRuntimeOwner):Promise<Record<string,unknown>>{
    if(owner.ref)return createExecutionLeaseService(db,{now:deps.now}).withLease(owner.ref,'admission',async scope=>{
      if(scope.context.userId!==c.userId||(scope.context.accountId??null)!==(c.accountId??null)||(scope.context.groupId??null)!==(c.groupId??null))throw new OwnershipError('原模型执行归属不符');
      if(owner.aiTaskId&&scope.task.ownerId!==owner.aiTaskId)throw new OwnershipError('原模型业务任务不符');
      return structuredClone(scope.task.payload as Record<string,unknown>);
    });
    if(!owner.aiTaskId)throw new OwnershipError('模型解析缺少原任务');
    if(owner.executionTaskId&&(await aiService.getTask(c,owner.aiTaskId)).executionTaskId!==owner.executionTaskId)throw new OwnershipError('模型执行与原业务任务不符');
    return aiService.getTaskRuntimeData(c,owner.aiTaskId);
  }
  async function resolveFrozenExecutionSpec(c:RequestContext,route:FrozenModelRoute,signal?:AbortSignal){
    const value=await resolveFrozenCredential(c,route,false,signal);
    if(value.kind==='codex')return value.spec;
    if(value.kind!=='api')throw new CapabilityModelRoutingError('MODEL_ROUTE_UNSUPPORTED',route.routeKey);
    const spec=value.spec;
    if(!['anthropic','openai_chat','openai_responses'].includes(spec.apiFormat))throw new CapabilityModelRoutingError('MODEL_ROUTE_UNSUPPORTED',route.routeKey);
    return {apiFormat:spec.apiFormat as 'anthropic'|'openai_chat'|'openai_responses',authStyle:spec.authStyle,baseUrl:spec.baseUrl,model:spec.model,token:spec.token,
      ...(spec.displayModelKey?{displayModelKey:spec.displayModelKey}:{}),...(typeof spec.settings.structuredOutputs==='boolean'?{structuredOutputs:spec.settings.structuredOutputs}:{})};
  }
  async function resolveFrozenAssetSpec(c:RequestContext,route:FrozenModelRoute,store:typeof db=db,signal?:AbortSignal):Promise<MultimodalSpec|(CodexModelSpec&{kind:'image'})>{
    const value=await resolveFrozenCredential(c,route,false,signal,store);
    if(value.kind==='codex')return {...value.spec,kind:'image'};
    if(value.kind!=='api'||!['image','video','vision'].includes(route.mode))throw new CapabilityModelRoutingError('MODEL_ROUTE_UNSUPPORTED',route.routeKey);
    const spec=value.spec;
    return {kind:route.mode==='video'?'video':route.mode==='vision'?'vision':'image',provider:spec.provider,model:spec.model,baseUrl:spec.baseUrl,token:spec.token,settings:spec.settings,apiFormat:spec.apiFormat,
      ...(spec.displayModelKey?{displayModelKey:spec.displayModelKey}:{}),...(spec.serviceId?{serviceId:spec.serviceId}:{}),...(spec.credentialLifecycle?{credentialLifecycle:spec.credentialLifecycle}:{})};
  }
  const assertImageCapability=async(ctx:RequestContext,capability:'image.generate'|'image.edit'|'asset.classify',store?:typeof db)=>{
    const executionRoute=await resolveRootExecutionRoute(ctx,store??db,undefined,familyForCapability(capability)),route=readFrozenModelRoute({executionRoute},capability==='asset.classify'?'vision':'image',capability);
    if(route)return resolveFrozenAssetSpec(ctx,route,store??db);
    if(frozenExecutionEngine({executionRoute})==='codex'){
      await assertCodexCapability(ctx,capability==='asset.classify'?'imageUnderstanding':'imageGeneration');
      return codexExecutionSpec();
    }
    return resolveMultimodalSpec(ctx,capability,store);
  };
  // 无任务的公开准备读取一次新根；原任务和后台步骤只消费原冻结route。
  const resolveModelSpec = async (ctx: RequestContext, capability: string,owner?:ModelRuntimeOwner) => {
    const runtime=owner?await readOwnedModelRuntime(ctx,owner):{executionRoute:await resolveRootExecutionRoute(ctx,db,undefined,familyForCapability(capability))};
    const route=readFrozenModelRoute(runtime,owner?.mode??(capability==='asset.classify'?'vision':'structured'),capability);
    if(route)return resolveFrozenExecutionSpec(ctx,route);
    if(frozenExecutionEngine(runtime)==='codex'){
      if(!owner)await assertCodexCapability(ctx,capability==='asset.classify'?'imageUnderstanding':'text');
      return codexExecutionSpec();
    }
    return resolvePiModelSpec(ctx,capability);
  };
  // 仅由已经核实原任务冻结Pi的宿主分支调用；当前偏好不参与历史凭据解析。
  const resolvePiModelSpec=async(ctx:RequestContext,capability:string)=>{
    const cfg = await resolveLlmConfig(ctx, capability, {
      getModelConfig: (c, cap) => settingsService.getModelConfig(c, cap),
      env: process.env,
      getChannelModelConfig,
      getChannelModelCredential: (serviceId) =>
        getChannelModelCredential(ctx, serviceId),
      getChannelModelSelection: (selectedCapability) =>
        getChannelModelSelection(ctx, selectedCapability),
    });
    return {
      apiFormat: cfg.apiFormat,
      authStyle: cfg.authStyle,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      token: cfg.token,
      ...(typeof cfg.settings.structuredOutputs === "boolean"
        ? { structuredOutputs: cfg.settings.structuredOutputs }
        : {}),
      ...(cfg.displayModelKey
        ? { displayModelKey: cfg.displayModelKey }
        : {}),
    };
  };

  const resolveChatFallbackCredential=async(ctx:RequestContext,owner?:{ref:import('@creatoros/contract/execution-worker').ExecutionRef;signal?:AbortSignal})=>{
    if(owner){
      const runtime=await readOwnedModelRuntime(ctx,owner),route=readFrozenModelRoute(runtime,'text','chat.fallback');
      if(route){if(route.readiness==='unavailable'||route.source==='codex')return null;return resolveFrozenExecutionSpec(ctx,route,owner.signal);}
    }
    const cfg=await resolveDedicatedLlmConfig(ctx,"chat.fallback",{
      getModelConfig:(c,cap)=>settingsService.getModelConfig(c,cap),env:process.env,
      getChannelModelConfig,getChannelModelCredential:serviceId=>getChannelModelCredential(ctx,serviceId),
    });
    if(!cfg)return null;
    return {apiFormat:cfg.apiFormat,authStyle:cfg.authStyle,baseUrl:cfg.baseUrl,model:cfg.model,token:cfg.token,
      ...(typeof cfg.settings.structuredOutputs==="boolean"?{structuredOutputs:cfg.settings.structuredOutputs}:{}),
      ...(cfg.displayModelKey?{displayModelKey:cfg.displayModelKey}:{})};
  };

  const workerBudget={maxCalls:6,maxTokens:1_000_000,deadlineMs:1_800_000};
  const {readArtifactContentData,thesisReader,contractReader,outlineReader,artifactOriginReader}=createArtifactContextReaders(artifactsService);
  const generationContext={positioning:{getPositioningCenter:(c:RequestContext)=>positioningService.readPositioningCenter(c)},learnings:{getSuggestions:(c:RequestContext,options:{limit?:number})=>learningsService.getSuggestions(c,options)}};
  const reviewScriptSource: Parameters<typeof prepareScriptReviewContext>[2]["scriptSource"] = {
        getLatestScript: async (c, projectId) => {
          const confirmed = await readConfirmedProjectScript(c, projectId);
          if (confirmed !== null) {
            const versions = await artifactsService.listVersions(c, confirmed.artifactId);
            const current = versions.find(
              (version) => version.id === confirmed.versionId &&
                version.artifactId === confirmed.artifactId,
            );
            if (!current || !Number.isSafeInteger(current.versionNumber)) {
              throw new Error("确认稿版本记录已失效，请刷新后重新审核");
            }
            return {
              artifactId: confirmed.artifactId,
              version: current.versionNumber,
              text: confirmed.fullText,
            };
          }
          const seed = await readProjectRadarDraftSeed(c, projectId);
          return seed
            ? { artifactId: null, version: 0, text: seed }
            : null;
        },
      };
  const calibrationDiagnoseReaders = createCalibrationDiagnoseReaders({projectsService,publishingService,calibrationService,readCurrentScript:readConfirmedProjectScript,predictionLocks});
  const calibrationScoreReaders = createCalibrationScoreReaders({projectsService,publishingService,analyticsService,calibrationService});
  const dailyTopicRuns=createDailyTopicRunService(db,{now:deps.now});
  const collectionRunState=createCollectionRunStateService(db,{now:deps.now});
  const dailyTopicRunIntents=createDailyTopicRunIntentService(db,deps);
  const dailyTopicAdapter=createDailyTopicBusinessAdapter({
        topicWorkspace:{getContext:(c,id)=>candidateService.getTopicRecommendationContext(c,id)},
        positioning: {
          getPositioningCenter: (c) =>
            positioningService.readPositioningCenter(c),
        },
        learnings: {
          getSuggestions: (c, opts) => learningsService.getSuggestions(c, opts),
        },
        signals: {
          list: async (c, opts) =>
            (
              await candidateService.listSignals(c, {
                limit: opts.limit ?? 30,
                offset: 0,
              })
            ).rows.map((s) => ({
              source: s.source,
              rawText: s.rawText,
              demandTag: s.demandTag,
              // [T-238] 评论按作品锚 → 信号质量画像算覆盖作品数。
              publicationId: s.publicationId ?? null,
            })),
        },
        knowledge: {
          list: async (c, opts) =>
            (await knowledgeService.listKnowledge(c))
              .slice(0, opts.limit ?? 40)
              .map((k) => ({
                title: k.title,
                knowledgeType: k.knowledgeType,
                usedCount: k.usedCount,
                usedInPublished: k.usedInPublished,
                sourceNote: k.sourceNote ?? null,
                // [T-238] 新鲜度 → 信号质量画像算近 30 天占比。
                createdAt: k.createdAt ?? null,
              })),
        },
        listActivePreferences: async (c) =>
          (await candidateService.listActiveTopicPreferences(c)).map((p) => ({
            keyword: p.keyword,
            direction: p.direction === "prefer" ? ("prefer" as const) : ("avoid" as const),
            weight: p.weight,
            exampleCount: p.exampleCount,
            lastReinforcedAt: p.lastReinforcedAt,
          })),
    sourceReader:{listEnabledSources:c=>trendSourcesService.listEnabledSources(c)},
    resolveRun:async(c,id)=>{await dailyTopicRunIntents.ensureRunForTask(c,id);return dailyTopicRuns.resolveRun(c,id);},
    countCandidatesForDay:(c,day)=>countCandidatesForDay(db,c,day),
    async hasConfiguredModel(c,owner){try{await resolveModelSpec(c,"topic.generate",owner);return true;}catch{return false;}},
    dailyLimit:Number(process.env.CREATOROS_TOPIC_DAILY_LIMIT),now:deps.now,
  });
  const assetProcessingPreparation={assets:assetsService,async isModelConfigured(c:RequestContext,taskType:"asset.classify"|"material.extract",owner:{aiTaskId:string}){
    const runtime=await aiService.getTaskRuntimeData(c,owner.aiTaskId);
    const route=readFrozenModelRoute(runtime,taskType==='asset.classify'?'vision':'structured',taskType==='asset.classify'?'asset.classify':'script.draft');
    if(route){
      if(route.readiness==='unavailable')return false;
      try{await resolveFrozenExecutionSpec(c,route);return true;}
      catch(error){if(error instanceof CapabilityModelRoutingError&&['MODEL_NOT_CONFIGURED','MODEL_CREDENTIAL_UNAVAILABLE','MODEL_CONFIGURATION_UNAVAILABLE'].includes(error.details.domainCode))return false;throw error;}
    }
    if(frozenExecutionEngine(runtime)==='codex')return true;
    const authority=pinModelAuthority(await readChannelModelAuthority());
    if(!matchesPinnedModelAuthority(runtime,authority))throw Object.assign(new Error('MODEL_AUTHORITY_CHANGED'),{code:'MODEL_AUTHORITY_CHANGED'});
    try{await taskModelAuthorityScope.run(authority,()=>taskType==='asset.classify'?resolveMultimodalSpec(c,'asset.classify'):resolveModelSpec(c,'script.draft',owner));return true;}
    catch(error){if(error instanceof LlmCredentialError || (error instanceof Error && error.name==="MultimodalConfigError"))return false;throw error;}
  }};
  const businessExecution=createStructuredBusinessExecutionService(db,{budget:workerBudget,maxOutputTokens:65536,adapters:{
    ...createKnowledgeGenerationBusinessAdapters({
      readAtoms:async(c,ids)=>Promise.all(ids.map(async id=>{const atom=await knowledgeService.getKnowledge(c,id);if(atom.status!=='active')throw new Error('知识节点不可用');return {id:atom.id,title:atom.title,knowledgeType:atom.knowledgeType,sourceNote:atom.sourceNote??null};})),
      readComments:async(c,ids)=>{
        const remaining=new Set(ids),found: Array<{signalId:string;rawText:string;likeCount:number|null}>=[];
        for(let page=1;remaining.size;page++){
          const result=await candidateService.listSignals(c,{offset:(page-1)*200,limit:200,source:'comment'});
          for(const row of result.rows)if(remaining.delete(row.id))found.push({signalId:row.id,rawText:row.rawText,likeCount:row.likeCount??null});
          if(page*200>=result.total||!result.rows.length)break;
        }
        if(remaining.size)throw new Error('评论不存在或不属于当前工作区');return found;
      },
    }),
    'production.rough-cut.propose':createProductionRoughCutBusinessAdapter(()=>productionRoughCut),
    ...createDiscoveryBusinessAdapters({projectsService,candidateService,trendSourcesService,deps,aiService,persistentTaskService,projectIntelligenceReferences,generationContext,makeGenerationReaders,makeProjectMaterialsReader,calibrationDiagnoseReaders,calibrationScoreReaders,dailyTopicAdapter,positioningWorksReader}),

    ...createMediaBusinessAdapters({projectsService,publishingService,analyticsService,assetsService,artifactsService,materialLinksService,resolveModelSpec,aiService,assetProcessingPreparation,generationContext,makeGenerationReaders,readArtifactContentData}),

    ...createWritingBusinessAdapters({projectsService,artifactsService,articlesService,db,generationContext,makeGenerationReaders,makeBriefReader,makeReviewSubjectReader,artifactOriginReader,contractReader,reviewScriptSource,reviewGateService}),
    ...createGraphicPostBusinessAdapters({graphicPostsService}),
    ...createGraphicCardBusinessAdapters({graphicPostsService, articlesService}),
    ...createWechatArticleTextBusinessAdapters({articlesService}),
    ...createPublicationTextBusinessAdapters({publicationResultsService}),
    ...workReviewRoot.businessAdapters,
    ...momentsModelRoot.businessAdapters,

  }});
  const knowledgeGeneration=createKnowledgeGenerationService(db,{ai:aiService,prepareTask:(c,id)=>businessExecution.prepare(c,id),wakeWorker:()=>{if(!modelWorker)throw new Error("生成服务未就绪");modelWorker.start();}});
  const workerEntry=(()=>{try{return resolveExecutionWorkerPath();}catch{console.error("EXECUTION_WORKER_BUILD_MISSING");return null;}})();
  const resolveWorkerCredential=async(c:RequestContext,capability:string,owner:{aiTaskId:string;executionTaskId:string;mode?:ModelRouteMode;signal?:AbortSignal})=>{
      const runtime=await readOwnedModelRuntime(c,owner);
      const route=readFrozenModelRoute(runtime,owner.mode??(capability==='asset.classify'?'vision':'structured'),capability);
      if(route)return resolveFrozenExecutionSpec(c,route,owner.signal);
      if(frozenExecutionEngine(runtime)==="codex")return codexExecutionSpec();
      const authority=pinModelAuthority(await readChannelModelAuthority());
      if(!matchesPinnedModelAuthority(runtime,authority))throw Object.assign(new Error("MODEL_AUTHORITY_CHANGED"),{code:"MODEL_AUTHORITY_CHANGED"});
      try{return await taskModelAuthorityScope.run(authority,async()=>{
        if(capability!=="asset.classify")return resolvePiModelSpec(c,capability);
        const spec=await resolveMultimodalSpec(c,"asset.classify");
        return {apiFormat:"openai_chat" as const,baseUrl:spec.baseUrl??"https://api.siliconflow.cn/v1",model:spec.model,token:spec.token};
      });}
      catch{throw Object.assign(new Error("MODEL_CREDENTIAL_UNAVAILABLE"),{code:"MODEL_CREDENTIAL_UNAVAILABLE"});}
    };
  async function readOriginalAsrRuntime(c:RequestContext,owner:TranscribeModelOwner):Promise<Record<string,unknown>>{
    if('executionRoute' in owner)return {executionRoute:frozenExecutionRoute(owner)};
    if('aiTaskId' in owner)return aiService.getTaskRuntimeData(c,owner.aiTaskId);
    return createExecutionLeaseService(db,{now:deps.now}).withLease(owner.ref,'admission',async scope=>{
      if(scope.context.userId!==c.userId||(scope.context.accountId??null)!==(c.accountId??null)||(scope.context.groupId??null)!==(c.groupId??null))throw new OwnershipError('原ASR执行归属不符');
      return structuredClone(scope.task.payload as Record<string,unknown>);
    });
  }
  async function resolveFrozenCredential(c:RequestContext,route:FrozenModelRoute,deferAsrPerRequest=false,signal?:AbortSignal,store:typeof db=db):Promise<FrozenModelCredential>{
    if(store===db&&route.source==='official'&&route.readiness==='configured')await ensureOfficialAuthority(c,signal,route.identity.scopeId);
    return resolveFrozenModelCredential(c,route,{
      ...(deferAsrPerRequest?{deferAsrPerRequest:true as const}:{}),
      readSnapshot:()=>captureSelectedModelSnapshot(c,store,[route.source],signal),
      readOfficialPersistent:(_c,identity)=>(store===db?settingsRepo:createSettingsRepository(store,{...deps,masterKey})).getChannelModelCredential(c,identity.scopeId,identity.serviceId),
      // ASR在原prepareSpec持真实音频/intent后经既有租约端口领取，其它能力没有按次Key协议。
      acquireOfficialPerRequest:async()=>{throw new CapabilityModelRoutingError('MODEL_ROUTE_UNSUPPORTED',route.routeKey);},
    },signal);
  }
  async function resolveTranscribeRuntimeSpec(c:RequestContext,owner:TranscribeModelOwner,signal?:AbortSignal):Promise<MultimodalSpec>{
    const runtime=await readOriginalAsrRuntime(c,owner),route=readFrozenModelRoute(runtime,'asr','transcribe.audio');
    if(!route)return resolveTranscribeSpecFn(c,{getModelConfig:(cc,cap)=>settingsService.getModelConfig(cc,cap),env:process.env,getChannelModelConfig,getChannelModelCredential:serviceId=>getChannelModelCredential(c,serviceId),getChannelModelSelection:capability=>getChannelModelSelection(c,capability)});
    if(route.source==='local'||route.readiness==='unavailable')return frozenTranscribeLocalSpec(runtime);
    let value:FrozenModelCredential;
    try{value=await resolveFrozenCredential(c,route,true,signal);}
    catch(error){signal?.throwIfAborted();if(isFrozenAsrRoutingError(error))throw error;return frozenTranscribeLocalSpec(runtime);}

    if(value.kind==='codex')throw new CapabilityModelRoutingError('MODEL_ROUTE_UNSUPPORTED',route.routeKey);
    if(value.kind==='local')return value.spec;
    const spec=value.spec;
    return {kind:'audio',provider:spec.provider,model:spec.model,baseUrl:spec.baseUrl,token:spec.token,settings:spec.settings,apiFormat:spec.apiFormat,...(spec.displayModelKey?{displayModelKey:spec.displayModelKey}:{}),...(spec.serviceId?{serviceId:spec.serviceId}:{}),...(spec.credentialLifecycle?{credentialLifecycle:spec.credentialLifecycle}:{})};
  }
  async function prepareOwnedTranscribeSpec(c:RequestContext,spec:MultimodalSpec,input:{audioBytes:Uint8Array;intentId:string},owner:TranscribeModelOwner,signal?:AbortSignal):Promise<MultimodalSpec>{
    signal?.throwIfAborted();const original=await readOriginalAsrRuntime(c,owner),route=readFrozenModelRoute(original,'asr','transcribe.audio');
    signal?.throwIfAborted();
    const routeKey=route?.routeKey??'asr:transcribe.audio';
    if(spec.provider==='whisper-local')return route?frozenTranscribeLocalSpec(original):spec;
    // 申请短效Key之前再核原选中身份；当前choices/option选择不参与。
    const fresh=await resolveTranscribeRuntimeSpec(c,owner);
    signal?.throwIfAborted();
    // 凭据在两次读取之间丢失时，resolveSpec已经核对原允许的本地安全路径。
    // 远端是否已开始仍由原ASR owner/plan处理，不能在此重发远端或更换来源。
    if(fresh.provider==='whisper-local')return route?frozenTranscribeLocalSpec(original):fresh;
    if(canonical(transcribeConfiguration(fresh))!==canonical(transcribeConfiguration(spec)))throw new CapabilityModelRoutingError('MODEL_ROUTE_IDENTITY_CHANGED',routeKey);
    let requestLease:Parameters<typeof prepareManagedTranscribeSpec>[3];
    if(fresh.credentialLifecycle==='per_request'){
      if(!('ref' in owner))throw new CapabilityModelRoutingError('ASR_EXECUTION_REF_REQUIRED',routeKey);
      const deadlineAt=await createExecutionLeaseService(db,{now:deps.now}).withLease(owner.ref,'admission',async scope=>scope.task.deadlineAt);
      signal?.throwIfAborted();
      const remainingMs=remainingDeadlineMs(deadlineAt===null?null:Date.parse(deadlineAt));
      if(remainingMs===0)throw new CapabilityModelRoutingError('EXECUTION_BUDGET_EXHAUSTED',routeKey);
      // 原绝对期限只创建一次，覆盖票据与租约完整串行，不能由内层两分钟下限续期。
      const deadlineSignal=remainingMs===undefined?undefined:AbortSignal.timeout(remainingMs);
      const originalSignal=signal&&deadlineSignal?AbortSignal.any([signal,deadlineSignal]):signal??deadlineSignal;
      const assertDispatch=async()=>{
        originalSignal?.throwIfAborted();await readOriginalAsrRuntime(c,owner);
        if(route)await resolveFrozenCredential(c,route,true,originalSignal);
        else{
          const current=await resolveTranscribeRuntimeSpec(c,owner);
          if(canonical(transcribeConfiguration(current))!==canonical(transcribeConfiguration(fresh)))throw new CapabilityModelRoutingError('MODEL_ROUTE_IDENTITY_CHANGED',routeKey);
        }
        originalSignal?.throwIfAborted();
      };
      const fetchForOriginal:typeof fetch=async(resource,init)=>{
        await assertDispatch();
        const requestSignal=init?.signal&&originalSignal?AbortSignal.any([init.signal,originalSignal]):init?.signal??originalSignal;
        requestSignal?.throwIfAborted();return fetch(resource,{...init,signal:requestSignal});
      };
      requestLease={requestLease:leaseInput=>requestManagedAsrLease(leaseInput,{
        requestAccess:async()=>{
          await assertDispatch();
          return requestFreshClientConfigAccess({fetchImpl:fetchForOriginal,...(route?.source==='official'&&route.readiness==='configured'?{expectedScopeId:route.identity.scopeId}:{})});
        },
        fetchImpl:fetchForOriginal,
      })};
    }
    signal?.throwIfAborted();
    const prepared=await prepareManagedTranscribeSpec(c,fresh,input,requestLease);signal?.throwIfAborted();
    // Key回复后重核租约与选中身份；迟到回复不会改变原plan或调用权。
    await readOriginalAsrRuntime(c,owner);if(route)await resolveFrozenCredential(c,route,true,signal);signal?.throwIfAborted();
    return route&&prepared.provider==='whisper-local'?frozenTranscribeLocalSpec(original):prepared;
  }
  async function captureAsrConfiguration(c:RequestContext){
    const executionRoute=await resolveRootExecutionRoute(c,db,undefined,'audio');
    let spec:MultimodalSpec;
    try{spec=await resolveTranscribeRuntimeSpec(c,{executionRoute});}
    catch(error){if(isFrozenAsrRoutingError(error))throw error;spec=frozenTranscribeLocalSpec({executionRoute});}
    return {configuration:transcribeConfiguration(spec),executionRoute};
  }
  function createTaskWithFrozenRouting(c:RequestContext,body:Parameters<AiService['createTask']>[1],route?:ExecutionRoute){
    if(!route)return aiService.createTask(c,body);
    return createAiService({...aiOwnerDeps,resolveTaskRuntimeData:(ctx,type,input)=>aiOwnerDeps.resolveTaskRuntimeData!(ctx,type,input,route)}).createTask(c,body);
  }

  const productionExactAsrFile=createProductionAsrExactReader({assets:(_c,tx)=>tx?createAssetsService(createAssetRepository(tx,deps),objectStorageForStore(tx),deps):assetsService,assertProjectAsset:assertProductionEditorAsset});
  const assetAsrOwner=createAssetAsrOwner(db,{...deps,assertProductionReservation:(c,proof,tx)=>productionService.assertAssetAsrReservation(c,proof,tx),budget:workerBudget,objectStorageForCtx,readExactFile:(c,input,signal)=>productionExactAsrFile(c,input,undefined,signal),extractAudio:extractProductionAsrAudio,prepareSpec:async(c,configuration,intentId,audioBytes,owner,signal)=>{const spec=await resolveTranscribeRuntimeSpec(c,owner);if(spec.provider!=='whisper-local'&&canonical(transcribeConfiguration(spec))!==canonical(configuration))throw new ProductionConflictError("冻结转写配置已变化，不能替换原执行");return prepareOwnedTranscribeSpec(c,spec,{intentId,audioBytes},owner,signal);}});
  productionRoughCut=createProductionRoughCutReservations(db,{
    ...deps,prepareModelAuthority:c=>prepareModelAuthority(c,'text'),onVersionSaved:productionOwnerDeps.onVersionSaved,onRecoveryError:()=>console.warn("[T850] 粗剪原预约恢复失败，请核对原请求"),
    readAuthoritativeScript:async(c,projectId,outputId)=>{const script=await outputScriptsService.getSavedScript(c,outputId);if(script&&script.projectId!==projectId)throw new Error("粗剪权威稿归属不符");return script;},
    async assertExactSources(c,projectId,plan,tx){
      const scoped=tx?createAssetsService(createAssetRepository(tx,deps),objectStorageForStore(tx),deps):assetsService;
      for(const source of plan.mainTrack.sources){
        await assertProductionEditorAsset(c,{projectId,assetId:source.assetId,assetFileId:source.assetFileId,fileDigest:source.fileDigest},tx);
        await scoped.readMediaFile(c,source.assetId,source.assetFileId,source.fileDigest);
      }
    },
    createTask:(c,body,tx,protocolVersion)=>tx?createAiService({...aiOwnerDeps,db:tx,
      resolveTaskRuntimeData:createTransactionalTaskRuntimeResolver(tx,{...deps,masterKey,
        resolveExecutionRoute:(c,store)=>resolveRootExecutionRoute(c,store),
        officialSkills:{get:id=>getOfficialSkillBase(id,protocolVersion===3?{protocolVersion:3}:undefined),list:listOfficialSkillBases,platformPolicy:()=>({version:PLATFORM_POLICY_VERSION,text:PLATFORM_POLICY_TEXT})},
        readPinnedAuthority:async()=>pinModelAuthority(await readChannelModelAuthority()),
      }),
    }).createTask(c,body):aiService.createTask(c,body),
    readExactSource:(c,projectId,source,tx)=>productionExactAsrFile(c,{projectId,source:{assetId:source.assetId,assetFileId:source.assetFileId,fileDigest:source.fileDigest}},tx),
    async readTask(c,id,tx){const store=tx??db,task=await(tx?createAiService({...aiOwnerDeps,db:tx}):aiService).getTask(c,id),origin=await store.query.aiTasks.findFirst({where:(row,{and,eq})=>and(eq(row.id,id),eq(row.userId,c.userId))});if(!origin)throw new OwnershipError('原粗剪AI任务不存在');return{...task,accountId:origin.accountId,groupId:origin.groupId,groupVersion:origin.groupVersion,membershipVersion:origin.membershipVersion};},
    readResults:(c,id,tx)=>(tx?createAiService({...aiOwnerDeps,db:tx}):aiService).listResults(c,id),
    async bindExecution(c,id){const bound=await businessExecution.prepare(c,id);if(!stoppingPreparation)modelWorker?.start();return bound;},
  });
  productionTranscripts=createProductionTranscripts(db,{...deps,onVersionSaved:productionOwnerDeps.onVersionSaved,onRecoveryError:()=>console.warn("[T850] 资产转写预约恢复失败，请从原请求核对"),asr:assetAsrOwner,readAiTaskState:(c,id)=>aiService.getTask(c,id),resolveConfiguration:captureAsrConfiguration,readExactFile:productionExactAsrFile,aiCreateTask:createTaskWithFrozenRouting,bindExecution:async(c,id)=>{const actual=await assetAsrOwner.readAggregate(c,id),task=await aiService.getTask(c,id);const bound=await createExecutionAuthorityService(db,{now:deps.now}).bindAiTask(c,id,{requestFingerprint:task.requestFingerprint,modelInput:actual.input,budget:workerBudget});if(!stoppingPreparation)modelWorker?.start();return bound;}});
  const transcribeBusiness=createTranscribeBusinessExecutionService(db,{
    budget:{...workerBudget,deadlineMs:1_800_000},now:deps.now,
    resolveSpec:resolveTranscribeRuntimeSpec,
  });
  async function dispatchTranscribeTask(c:RequestContext,id:string,signal?:AbortSignal){
    if(!modelWorker)throw new Error("转写服务未就绪，请更新应用后重试");
    const prepared=await transcribeBusiness.prepare(c,id,signal);
    if(prepared.legacy)throw new Error("此转写任务已有旧执行记录，请先核对已有逐字稿，再从作品重新发起转写");
    if(!stoppingPreparation)modelWorker.start();
  }
  const coverExecutionPorts={
    async resolveImageSpec(c:RequestContext,capability:"image.generate"|"image.edit",taskId:string,signal?:AbortSignal){
      const runtime=await aiService.getTaskRuntimeData(c,taskId);
      const route=readFrozenModelRoute(runtime,'image',capability);
      if(route)return resolveFrozenAssetSpec(c,route,db,signal);
      if(frozenExecutionEngine(runtime)==="codex"&&(capability==="image.generate"||capability==="image.edit"))return {...codexExecutionSpec(),kind:"image" as const};
      const authority=pinModelAuthority(await readChannelModelAuthority());
      if(!matchesPinnedModelAuthority(runtime,authority))throw new Error("MODEL_AUTHORITY_CHANGED");
      return taskModelAuthorityScope.run(authority,()=>resolveMultimodalSpec(c,capability));
    },
    getReferenceBytes:(c:RequestContext,assetId:string,assetFileId?:string)=>assetFileId?assetsService.readImageReference(c,assetId,assetFileId):assetsService.getAssetBytes(c,assetId),
  };
  const coverBusiness=createExecutionCoverService(db,{...coverExecutionPorts,budget:workerBudget,now:deps.now});
  const assetBusiness=createAssetBusinessExecutionService(db,{
    assertCanvasInput:creativeCanvasRoot.assertCanvasInput,
    getReference:(c,id,file)=>workAssetsFor(db).readImageReference(c,id,file),
    budget:{...workerBudget,deadlineMs:1_800_000},now:deps.now,
    async assertProject(c,id,store,lock){
      if(store)await workProjectsFor(store).getProject(c,id,lock);
      else await projectsService.getProjectOverviewCore(c,id);
    },
    async resolveSpec(c,capability,taskId,signal){
      const runtime=await aiService.getTaskRuntimeData(c,taskId);
      const route=readFrozenModelRoute(runtime,capability==='video.generate'?'video':'image',capability);
      if(route)return resolveFrozenAssetSpec(c,route,db,signal);
      if(frozenExecutionEngine(runtime)==="codex"&&(capability==="image.generate"||capability==="image.edit"))return {...codexExecutionSpec(),kind:"image" as const};
      const authority=pinModelAuthority(await readChannelModelAuthority());
      if(!matchesPinnedModelAuthority(runtime,authority))throw new Error("MODEL_AUTHORITY_CHANGED");
      return taskModelAuthorityScope.run(authority,()=>resolveMultimodalSpec(c,capability));
    },
  });
  async function dispatchAssetTask(c:RequestContext,id:string){
    if(!modelWorker)throw new Error("生成服务未就绪，请修复或更新应用");
    await assetBusiness.prepare(c,id);
    if(stoppingPreparation)return;
    modelWorker.start();
  }
  async function assertReviewableChatScript(ctx:RequestContext,input:{projectId:string}){
      // [T-708] 当前已保存稿面是审核唯一真值。后台新候选即使仍在生成或等待采纳，也不能
      // 反向锁死一份已经可审的稿件；只有稿面为空/过短时，才查看任务状态并解释缺口。
      const currentScript = await makeReviewSubjectReader().getScript(
        ctx,
        input.projectId,
      );
      let taskStatuses: string[] = [];
      if (currentScript.trim().length < MIN_REVIEWABLE_SCRIPT_CHARS) {
        try {
          const { rows } = await aiService.listTasks(ctx, {
            limit: 20,
            offset: 0,
            projectId: input.projectId,
            taskType: "script.draft",
          });
          taskStatuses = rows.map((task) => task.status);
        } catch {
          // 状态探测失败不冒充「仍在生成」；按当前真实稿面给出空稿提示。
        }
      }
      const blockReason = getScriptReviewBlockReason(
        currentScript,
        taskStatuses,
        MIN_REVIEWABLE_SCRIPT_CHARS,
      );
      if (blockReason === "running") {
        throw new Error(
          "当前稿面还没有可审的整稿，新的整稿正在生成中。你可以等它完成，也可以先粘贴并保存现有文案再审核。",
        );
      }
      if (blockReason === "awaiting_adoption") {
        throw new Error(
          "当前稿面还没有可审的整稿，但已有一份候选稿等待确认。采纳候选，或直接粘贴并保存自己的文案后即可审核。",
        );
      }
      if (blockReason === "empty") {
        throw new Error(
          "当前项目还没有可审的整稿（稿面为空或太短）。可以生成候选，也可以直接粘贴并保存文案后审核。",
        );
      }
  }
  const submittedPreparation=createSubmittedTaskPreparationService(db,{
    resolveToolParameters:resolveSubmittedChatToolParameters,
    deadlineMs:workerBudget.deadlineMs,
    async prepare(c,id,signal,inheritedBudget){
      const task=await aiService.getTask(c,id);signal.throwIfAborted();
      if(task.taskType==="asset.generate"){
        const prepared=await assetBusiness.prepare(c,id,signal,inheritedBudget);
        return prepared;
      }
      return businessExecution.prepare(c,id,signal,inheritedBudget);
    },
    fail:(c,id,message)=>aiService.markFailed(c,id,message),
  });
  const generationTaskWake=createGenerationTaskWake({
    readTask:(c,id)=>aiService.getTask(c,id),
    readRuntime:(c,id)=>aiService.getTaskRuntimeData(c,id),
    submitted:submittedPreparation,business:businessExecution,assets:assetBusiness,
    getWorker:()=>modelWorker,isStopping:()=>stoppingPreparation,
  });
  async function wakeBusinessTask(c:RequestContext,id:string,taskType:Parameters<typeof generationTaskWake>[2]){
    await generationTaskWake(c,id,taskType,"business");
  }
  async function wakeSubmittedTask(c:RequestContext,id:string,taskType:Parameters<typeof generationTaskWake>[2]){
    await generationTaskWake(c,id,taskType,"submitted");
  }
  async function readTranscribePostprocessContext(c:RequestContext,awemeId:string,signal?:AbortSignal){
    signal?.throwIfAborted();
    const [positioning,project]=await Promise.allSettled([
      positioningService.readPositioningCenter(c),
      projectsRepo.findImportedByRef(c,{platform:"douyin",externalId:awemeId}),
    ]);
    signal?.throwIfAborted();
    return {
      accountPositioning:positioning.status==="fulfilled"?positioning.value.currentStatement?.oneLiner||undefined:undefined,
      title:project.status==="fulfilled"?project.value?.title||undefined:undefined,
    };
  }
  const modelWorker=workerEntry ? createModelWorkerDispatcher(db,{
    recoverPendingPreparation:async signal=>{await submittedPreparation.recover(signal);await productionTranscripts.recoverPending(signal);await productionRoughCut.recoverPending(signal);},
    dailyTopicPorts:{
      validateRun:(c,input,tx)=>dailyTopicRuns.validateRun(c,input,tx),
      finishRun:(c,input,tx)=>dailyTopicRuns.finishRun(c,input,tx),
      lockAccount:async(c,tx)=>{if(!c.groupId)await lockAccountForSupply(tx,c);await lockCandidateSupply(tx,{userId:c.userId,groupId:c.groupId,accountId:c.accountId});},
      countCandidatesForDay:(c,day,tx)=>countCandidatesForDay(tx,c,day),
      createCandidate:createTopicCandidateInTransaction,
    },
    browserSessions:browserSessionsService,
    assetAsr:assetAsrOwner,
    entryPath:workerEntry,workerId:`model-worker-${process.pid}`,budget:workerBudget,
    resolveModelCredential:resolveWorkerCredential,
    video:{resolveModelSpec},
    assetProcessing:{assets:assetsService},
    transcribePostprocess:{resolveModelSpec,readContext:readTranscribePostprocessContext},
    transcribeAudioStorage:objectStorageForCtx,
    transcribeWorkflow:{
      nextId:deps.nextId,
      hasTranscriptArtifact:(c,awemeId)=>transcriptArtifacts.hasExisting(c,awemeId),
      async onTranscriptReady(c,{projectId}){
        const artifacts=await artifactsService.listProjectArtifacts(c,projectId);
        if(artifacts.some(row=>row.origin==="reconstructed"))return;
        await ai.request(ENDPOINTS.createAITask,{params:undefined,query:undefined,body:{taskType:"reconstruct.project",attemptId:createAiTaskAttemptId(),inputData:{projectId}}},c);
      },
    },
    transcribeSource:{
      resolveProfile:async(c,signal)=>{
        if(!c.accountId)throw new Error("转写登录来源缺少真实账号");
        await platformAccountService.getAccount(c,c.accountId);signal?.throwIfAborted();
        return resolveDouyinProfileIdentity(douyinAuthDirBase,c.accountId,signal);
      },
      async acquireChannel(_c,channel,signal){signal?.throwIfAborted();await douyinGateway.acquire(channel);signal?.throwIfAborted();},
      reportChannel:(_c,channel,result)=>douyinGateway.report(channel,classifyDouyinOutcome(result.kind==="success"?{kind:"ok"}:result)),
    },
    transcribePreparation:{
      resolveSpec:resolveTranscribeRuntimeSpec,
      prepareSpec:prepareOwnedTranscribeSpec,
    },
    cover:coverExecutionPorts,
    readAssetReference:creativeCanvasRoot.readAssetReference,
    assetStorage:objectStorageForCtx,resolveAssetCredential:async(c,owner)=>{
      const task=await aiService.getTask(c,owner.aiTaskId);
      return task.taskType==="cover.generate" || task.taskType==="graphic.card.generate"
        ? coverBusiness.resolveCredential(c,owner):assetBusiness.resolveCredential(c,owner);
    },
    commitProductionRoughCandidate:(c,proof,tx)=>productionRoughCut.commitRoughCandidate(c,proof,tx),
    projectCandidate(_c,input){return businessExecution.projectCandidate(input);},
    onError:code=>console.error(`[execution-worker] ${code}`),
  }) : null;
  const materialWorkerTools=createAgenticMaterialTools({
    async search(c,input,signal){
      signal.throwIfAborted();const result=await assetsService.searchAssets(c,input);signal.throwIfAborted();
      return {items:result.rows.map(row=>({id:row.id,title:row.name,kind:row.assetType})),nextCursor:result.nextCursor};
    },
    stage:(ref,input,signal)=>agenticProposalStaging.stageForExecution(ref,input,signal),
  });
  const researchWorkerTools=createAgenticResearchTools({stage:(ref,input,signal)=>agenticProposalStaging.stageForExecution(ref,input,signal)});
  const collectionWorkerTools=createAgenticCollectionTools({
    forTask:(c,taskId,signal)=>createCollectionToolPorts(c,taskId,intelligenceService,persistentTaskService,
      (ctx,input)=>runIntelligenceSourceTask(ctx,input,sourceRunnerDeps),{
        signal,async isParentCancelled(){
          const parent=await aiService.getTask(c,taskId);
          if(parent.status==="cancelled")return true;
          if(!parent.executionTaskId)return false;
          const execution=await persistentTaskService.get(c,parent.executionTaskId);
          return execution.status==="cancelled" || execution.status==="cancel_requested";
        },
      }),
  });
  const agenticBudget={maxCalls:8,maxTokens:20000,deadlineMs:1_800_000};
  const agenticBusiness=createAgenticBusinessExecutionService(db,{
    definitions:{
      "exec.agentic.collect":{taskType:"agentic.collect",systemPrompt:DEFAULT_AGENTIC_SYSTEM_PROMPT,capability:"agentic.collect",tools:collectionWorkerTools.definitions},
      "exec.agentic.material":{taskType:"agentic.material",systemPrompt:DEFAULT_AGENTIC_SYSTEM_PROMPT,capability:"agentic.material",tools:materialWorkerTools.definitions},
      "exec.agentic.research":{taskType:"agentic.research",systemPrompt:DEFAULT_AGENTIC_SYSTEM_PROMPT,capability:"agentic.research",tools:researchWorkerTools.definitions},
    },
    budget:agenticBudget,maxOutputTokens:4096,now:deps.now,
    async resolveMethodSystem(c,skillId){
      const snapshot=await resolveEffectiveSkillSnapshotForRuntime(c,[skillId]);
      const skill=snapshot.skills.find(row=>row.skillId===skillId);
      if(!skill)throw new Error("自主任务缺少业务 Skill");
      return skill.effective.methodSystem;
    },
    async validateInputs(c,inputs){for(const input of inputs)await assetsService.getAsset(c,input.assetId);},
  });
  supportsAgenticPublicTask = taskType => agenticBusiness.supports(`exec.${taskType}`);
  const agenticEntry=(()=>{try{return resolveAgenticWorkerPath();}catch{console.error("AGENTIC_WORKER_BUILD_MISSING");return null;}})();
  const agenticWorker=agenticEntry ? createAgenticWorkerDispatcher(db,{
    entryPath:agenticEntry,workerId:`agentic-worker-${process.pid}`,budget:agenticBudget,modelConcurrency:1,
    tools:{...materialWorkerTools.tools,...researchWorkerTools.tools,...collectionWorkerTools.tools},browserSessions:browserSessionsService,resolveModelCredential:resolveWorkerCredential,
    onError:code=>console.error(`[agentic-worker] ${code}`),
  }) : null;
  let chatWorker: ReturnType<typeof createChatProductionRuntime> | undefined;
  const localCodexStatus=createLocalCodexStatusService({entryPath:resolveCodexStatusWorkerPath});
  let agenticPreparationRecovery:Promise<void>|undefined;
  let preparationRecovery:Promise<void>|undefined;
  let stoppingPreparation=false;
  const topicPreferenceSubmission=createTopicPreferenceSubmission({
    ai:aiService,listDropReasons:c=>candidateService.listDropReasons(c),
    prepare:(c,id)=>businessExecution.prepare(c,id),
    wake:()=>{if(!modelWorker)throw new Error("生成服务未就绪");modelWorker.start();},
  });
  stopExecutionWorker=async()=>{observabilityHost?.stop();stoppingPreparation=true;assetBusiness.stop();transcribeBusiness.stop();await Promise.all([stopBackground(),recoveryWake?.stop(),accountBindingService.stop(),scheduledFlywheel.stop(),submittedPreparation.stop(),knowledgeSearchRuntime.stop(),modelProbeIo.stop(),localCodexStatus.stop(),videoVisualReviewService.stop(),intelligenceGeneration.stop(),intelligenceTranscriptBridge.stop(),benchmarkTranscription.stop(),modelWorker?.stop(),agenticWorker?.stop(),chatWorker?.stop()]);await Promise.all([preparationRecovery,agenticPreparationRecovery]);await observabilityObserver.drain();observabilityObserver.dispose();};
  globalForPersistence.__creatorosStopExecutionWorker=stopExecutionWorker;

  // 两个审核入口转交同一持久执行权，报告由后端审核端口绑定冻结版本并原子提交。
  const dispatchScriptReview = async (
    ctx: RequestContext,
    task: {id:string;projectId:string|null;inputData:Record<string,unknown>},
  ) => {
    try {
      if(!modelWorker)throw new Error("审核服务未就绪，请修复或更新应用");
      await businessExecution.prepare(ctx,task.id);
      modelWorker.start();
    } catch(error) {
      await aiService.markFailed(ctx,task.id,error instanceof Error ? error.message : String(error)).catch(()=>undefined);
    }
  };

  // 文本/图片连接测试保留原IO；知识搜索已使用关键词，不装配向量凭据或Worker。
  const modelProbeIo = createModelProbeIoService({entryPath:resolveModelProbeWorkerPath});

  // resolveMultimodalSpec — L5 asset.generate 的多模态解析(SPEC 2026-07-01 §2.2 / M2),与文本
  // 层 resolveModelSpec 并列:复用同一套 getModelConfig(settings 拥有 model_configurations)+
  // env,投影成 MultimodalSpec(provider/model/baseUrl/token/kind)。image.generate/video.generate
  // 未配 → 抛 MultimodalConfigError(runner 接住 → cancelTask + 录制页「未配置生图/生视频模型」)。
  const resolveMultimodalSpec = (
    ctx: RequestContext,
    capability: "image.generate" | "image.edit" | "video.generate" | "asset.classify",
    store?:typeof db,
  ) =>
    resolveMultimodalSpecFn(ctx, capability, {
      getModelConfig: (c, cap) => (store?settingsServiceFor(store):settingsService).getModelConfig(c, cap),
      env: process.env,
      getChannelModelConfig,
      getChannelModelCredential: (serviceId) =>
        getChannelModelCredential(ctx, serviceId,store),
      getChannelModelSelection: (selectedCapability) =>
        getChannelModelSelection(ctx, selectedCapability,store),
    });

  // ── [T-084a] 联网检索解析 + registry(SPEC 2026-07-03 §1.1)─────────────────────
  // resolveSearchSpec:与多模态层同一套 getModelConfig(settings 拥有 model_configurations)+ env,
  // 后端投影成 SearchSpec(provider/baseUrl/model/token)；未配置时使用浏览器默认档。
  const resolveSearchSpec = (ctx: RequestContext) =>
    resolveSearchSpecFn(ctx, {
      getModelConfig: (c, cap) => settingsService.getModelConfig(c, cap),
      env: process.env,
      getChannelModelConfig,
      getChannelModelCredential: (serviceId) =>
        getChannelModelCredential(ctx, serviceId),
    });
  // 搜索 provider 注册表(keyed by provider)。三家首发适配器(纯自建 REST,不碰 Agent SDK);
  // 加 provider = 在此注册一个适配器,不改 runner 与业务代码。真检索要真 web.search key(未配 →
  // resolveSearchSpec 抛错、诚实降级);单测装配注 fake fetch,不碰这个真 registry。
  const searchRegistry: SearchProviderRegistry = {
    bocha: createBochaAdapter(),
    tavily: createTavilyAdapter(),
    serpapi: createSerpapiAdapter(),
    // [T-126a] RSS/Atom 免 key 检索 —— provider "rss",baseUrl 填 feed URL(s),无需搜索 API key。
    rss: createRssAdapter(),
    // [T-126b] 浏览器采集 —— provider "browser",真开无头 Chromium 搜(默认 Bing,baseUrl 可换)+ 自截图存证,免 key。
    browser: createBrowserScrapeAdapter(),
  };
  // T-789：当前桌面运行期内共享百度登录墙冷却状态。只跳过已确认的登录墙，
  // 普通断网/鉴权错误不封禁；冷却有上界，到期后会真实重试。
  const browserSearchFallbackState = createBrowserSearchFallbackState();
  const browserSearchFallbackRuntime = { state: browserSearchFallbackState };
  // [T-684] ChatBox 素材搜索固定走随包 Chromium（中国大陆/简体中文默认百度）。
  // 不再读取已经从 UI 下线的 web.search/search.default 配置，也不回落模型记忆。
  const searchWebPort = async (
    _ctx: RequestContext,
    query: string,
    opts?: { count?: number; signal?: AbortSignal },
  ) => {
    return searchBundledBrowserWithFallback(
      query,
      opts,
      (baseUrl, q, options) =>
        searchWebFn(
          { provider: "browser", baseUrl, model: "", token: "" },
          q,
          searchRegistry,
          options,
        ),
      (attempt) => {
        const log = `[browser-search] engine=${attempt.engine} status=${attempt.status} durationMs=${attempt.durationMs} resultCount=${attempt.resultCount} queryLength=${query.trim().length}`;
        if (attempt.status === "error") console.warn(log, attempt.error);
        else console.info(log);
      },
      browserSearchFallbackRuntime,
    );
  };

  // [T-686] 定位前采专用真联网端口。前采 UI 已提供地区/语言选择，服务层会把
  // “中国大陆/简体中文”拼进用户显式关键词并过滤结果；这里固定使用随包 Chromium，
  // 彻底绕开历史 web.search 配置与模型记忆降级。浏览器失败会原样抛给前采页面，
  // 不会伪造没有 URL 的参考。
  const positioningResearchSearchPort = async (
    _ctx: RequestContext,
    query: string,
    opts?: { count?: number },
  ) => {
    const startedAt = Date.now();
    try {
      // 定位前采默认是中国大陆/简体中文语境。Bing 在本机真实旅程中会把
      // “湖南餐饮行业 IP”退化成只搜“湖南”，召回百科/旅游页；百度能保留完整
      // 中文查询并返回真实落地 URL，因此该专用端口以百度为默认引擎。
      const results = await searchBundledBrowserWithFallback(
        query,
        opts,
        (baseUrl, q, options) =>
          searchWebFn(
            { provider: "browser", baseUrl, model: "", token: "" },
            q,
            searchRegistry,
            options,
          ),
        (attempt) => {
          const log = `[positioning-research] provider=browser engine=${attempt.engine} status=${attempt.status} durationMs=${attempt.durationMs} resultCount=${attempt.resultCount} queryLength=${query.trim().length}`;
          if (attempt.status === "error") console.warn(log, attempt.error);
          else console.info(log);
        },
        browserSearchFallbackRuntime,
      );
      console.info(
        `[positioning-research] provider=browser engine=baidu status=ok durationMs=${Date.now() - startedAt} resultCount=${results.length} queryLength=${query.trim().length}`,
      );
      return results;
    } catch (error) {
      console.error(
        `[positioning-research] provider=browser status=error durationMs=${Date.now() - startedAt} queryLength=${query.trim().length}`,
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      );
      throw error;
    }
  };

  // ── [T-377] settings.models.test「测试连接」拦截:各能力现有解析链 + 最小真实调用/
  //    最便宜鉴权探测(策略见 settings-model-test-wrap.ts 头注)。解析器与 registry 都住
  //    组合根 → composition-only op(同 projects.transcribe 约定)。
  const resolveModelTestRoute=async(ctx:RequestContext,testCapability:string)=>{
    const selected=modelTestRoute(testCapability);
    const executionRoute=testCapability==='default'
      ?await (await prepareChatRouting(ctx,{mode:'text'})).freeze(selected.capability,'text')
      :await resolveRootExecutionRoute(ctx,db,undefined,familyForCapability(selected.capability));
    const route=readFrozenModelRoute({executionRoute},selected.mode,selected.capability);
    if(!route)throw new CapabilityModelRoutingError('MODEL_ROUTE_NOT_FROZEN',`${selected.mode}:${selected.capability}`);
    if(route.source==='codex')throw new ModelProbeNotApplicable('codex');
    return route;
  };
  const settingsWithModelTest = createSettingsWithModelTest({
    settings,
    resolveLlm:async(ctx,capability)=>{
      const spec=await resolveFrozenExecutionSpec(ctx,await resolveModelTestRoute(ctx,capability));
      if('engine' in spec)throw new ModelProbeNotApplicable('codex');
      return spec;
    },
    resolveDedicatedLlm:async(ctx,capability)=>{
      const spec=await resolveFrozenExecutionSpec(ctx,await resolveModelTestRoute(ctx,capability));
      if('engine' in spec)throw new ModelProbeNotApplicable('codex');
      return spec;
    },
    resolveMultimodal:async(ctx,capability)=>{
      const spec=await resolveFrozenAssetSpec(ctx,await resolveModelTestRoute(ctx,capability));
      if('engine' in spec)throw new ModelProbeNotApplicable('codex');
      return spec;
    },
    resolveTranscribe:async(ctx)=>{
      const value=await resolveFrozenCredential(ctx,await resolveModelTestRoute(ctx,'transcribe.audio'),true);
      if(value.kind==='codex')throw new ModelProbeNotApplicable('codex');
      if(value.kind==='asr-pending-lease')throw new ModelProbeNotApplicable('audio-task');
      return value.spec;
    },
    resolveEmbed: async () => null,
    resolveSearch: (ctx) => resolveSearchSpec(ctx),
    generateImageMinimal: (spec,c) => modelProbeIo.probeImage(c,spec),
    // 真实最小检索(count=1;bocha/tavily/serpapi 消耗少量额度)。
    searchMinimal: async (_ctx, spec) => {
      const results = await searchWebFn(
        { ...spec, model: spec.model ?? "" },
        "连接测试",
        searchRegistry,
        { count: 1 },
      );
      return results.length;
    },
    probeTextModel: (spec,c,options) => modelProbeIo.probeText(c,spec,undefined,options),
    fetchImpl: fetch,
  });
  const settingsWithChannelModelCredentials =
    createSettingsWithChannelModelCredentials({
      settings: settingsWithModelTest,
      readAuthority: readChannelModelAuthority,
      listCredentials: (ctx, scopeId) =>
        settingsService.listChannelModelCredentials(ctx, scopeId),
      putCredential: (ctx, scopeId, serviceId, secret) =>
        settingsService.setChannelModelCredential(
          ctx,
          scopeId,
          serviceId,
          secret,
        ),
    });
  // 浏览器搜索随包可用，不再探测隐藏的搜索模型配置。
  const probeSearchConfigured = async (_ctx: RequestContext): Promise<boolean> => true;

  // [T-135] canonical Settings 种子已退役(userPreferences + modelConfigurations +
  // agentConfigurations 都是 Zyong Zhu 的预设,含默认 Anthropic model + env key)。
  // 偏好走 service 默认值;AI 能力骨架仍由下方 buildAiModelConfigs/buildAiAgentConfigs
  // seed(去 provider 预设的空占位行),用户 onboarding 自行配置。

  // Seed the AI per-capability catalog (Step 3 seed; design-spec §3): one
  // ModelConfiguration per capability (script.rewrite → fable-5/high, copilot.assist →
  // opus-4-8/medium default, …) and one AgentConfiguration per node (capabilities.skills
  // selects the enabled Skill), all owned by the canonical user. secretReference is
  // "env:ANTHROPIC_API_KEY" (resolved at runtime, never hardcoded). The AI capabilities
  // (`*.*` dotted) are disjoint from the Settings canonical capabilities (`script` /
  // `research`), so the (user_id, capability) unique index never collides. seed* are
  // onConflictDoNothing → a re-built singleton never double-seeds.
  const aiSeedRepo = createAiRepository(db, {
    ...deps,
    userId: localUser.id,
    // [T-332 S2] 本 repo 实例只跑 seedModelConfigs/seedAgentConfigs —— 这两张是 **user 级**
    //   表(model_configurations/agent_configurations,SPEC §3.2「模型配置共享」用户拍板),
    //   行上无 account 维。RepoDeps.accountId 已收紧为必填 string(为 conversations/tasks
    //   的 per-account 门),此处给显式占位哨兵:任何误用本实例走会话/任务读写都只会命中
    //   不存在的号(空集/404),不会串号。
    accountId: "__seed-user-level-only__",
  });
  await aiSeedRepo.seedModelConfigs(
    buildAiModelConfigs(localUser.id, deps.now()),
  );
  await aiSeedRepo.seedAgentConfigs(
    buildAiAgentConfigs(localUser.id, deps.now()),
  );

  // T-086 审核规则种子(SPEC §1)—— 从用户知识库移植的抖音违禁词表(Tier1 官方硬规则确定性
  // 投影 + Tier2 经验限流 + doud+ 投放特有词),幂等 id(rrule-seed-<user>-<slug>)+
  // onConflictDoNothing → 重建单例不双写。规则种子本体在 backend review 模块(review-rules.seed.ts)。
  const reviewGateSeedRepo = createReviewGateRepository(db, {
    ...deps,
    userId: localUser.id,
  });
  await reviewGateSeedRepo.seedRules(
    buildReviewRuleSeedRows(localUser.id, deps.now()),
  );

  // [T-135] canonical positioning 种子已退役(CreatorProfile + statements = Zyong Zhu 人设,
  // 「把前沿 AI 论文工程化的硬核创作者」全是假身份定位)。/positioning 定位中心开箱空;
  // 真实定位由用户在定位中心填写/一键岛 AI 生成后落库(配合 T-131 引导页、T-136 per-account 人设)。

  // [T-052 裁决③] canonical monetization products 种子(module 18)已随变现中心物理删除。

  // [T-135] canonical candidates(选题候选池)种子已退役(cand-canonical-1/2/3 = Zyong Zhu
  // 口吻的假选题「用 RAG 把内部文档变成问答助手」等)。/topics 选题候选池开箱空;真实候选由
  // 用户从热点/需求/想法生成(ChatBox 选题、AI 选题一键岛)后落库。

  // 默认量表由backend同一服务按真实ctx初始化；启动不枚举账号造根。

  // [T-050][T-332 S2] canonical 盲预测/回流结果种子已随 demo 数据整体退役,其残留的
  // calUser/calRubricVer/predDimensions/predMetrics 死代码本次一并清除(calRubricVer 曾
  // 引用旧的系统级 canonicalRubricVersion —— 该常量已被 per-account 默认 rubric 种子取代)。
  // [T-050] canonical 盲预测/回流结果种子已退役(主体 dy-out-* 已随 demo 数据删除;
  // 审计 B30:seed 预测把校准页撕成两个数据世界)。真实预测由用户在校准中心创建。

  // [T-135] canonical platform account 种子已退役(acct-canonical-douyin「@抖音创作者」
  // 是假账号)。账号管理开箱空;新用户自己扫码绑第一个抖音号(T-136 建默认账号)。

  // [T-135] canonical learnings(经验沉淀)种子已退役(canonicalDataset.learnings 是假方法论
  // 示例)。经验中心开箱空;真实经验由用户复盘沉淀写入。

  // [T-135] 复盘飞轮回流 轨B 的 canonical CalibrationRuleSuggestion 种子已退役(它引用被删的
  // 复盘 learning「learning-hook-15s」→ 无来源可回流)。校准中心「复盘回流建议」开箱空;
  // 真实建议由用户复盘结论回流生成。

  // [T-135 补漏 2026-07-05] douyin 金句知识种子(dy-know-*/dy-krev-*)已退役 —— 它是**用户本人**
  // 的真实抖音文案/金句/粉丝画像固化在代码(fixtures/douyin-real.ts),每次启动 seed 会灌进
  // **任何**库 → 部署给新用户时会把私人内容泄漏给每个人,且令「开箱空」不成立。知识改由用户
  // 真实采集(douyin-anchor-transcribe / 知识库录入)进库,不再 seed 固化内容。

  /**
   * T-816：当前 artifact 指针、规范正文、稳定段落引用和内容 hash 的单一读源。
   * context.artifact.text、自然语言 script.patch 与生成任务快照都必须调用这里，避免各自
   * 猜“当前版本”。只走现有 projects/artifacts public service；不写库。
   */
  const readCurrentArtifactTruth = createCurrentArtifactReader({projectsService,artifactsService});

  // T-004 ChatBox runtime — bundle the /api/chat route's needs: persist (aiService),
  // resolve model (resolveModelSpec), and the bound CreativeContext readers (定位/飞轮/
  // 受众信号/知识库 数据层注入). The readers reach peer modules ONLY through their public
  // services (positioning/learnings/candidate/knowledge), mirroring the topic.generate
  // trigger's bindings — no cross-module repo import (SPEC §22). The /api/chat route reads
  // these to assemble the system prompt; AI produces candidates (采纳 gate), never entities.
  const chatTaskSubmissions=createAiTaskSubmissionService({
    findTaskByAttempt:aiService.findTaskByAttempt,
    submit:async(ctx,body)=>{
      if(!body.attemptId)throw new Error("聊天任务提交缺少稳定 attemptId");
      const res=await ai.request(ENDPOINTS.createAITask,{params:undefined,query:undefined,body:{...body,attemptId:body.attemptId}},ctx);
      const task=(res as {data?:Awaited<ReturnType<typeof aiService.createTask>>}).data;
      if(!task?.id)throw new Error("聊天任务提交未返回 taskId");
      return task;
    },
  });
  const creativeCanvasService=creativeCanvasRoot.service;
  const visualMaterialAdoption=createVisualMaterialAdoptionService({
    canvas:creativeCanvasService,publishing:publishingService,
    confirmGeneratedTask:(c,taskId)=>aiService.confirmTask(c,taskId),
    assertFrozenImage:resolveFrozenImage,
    assertOutputProject:async(c,outputId,projectId)=>{await projectsService.getProject(c,projectId);const output=await projectsService.getOutput(c,outputId);if(output.projectId!==projectId)throw new OwnershipError("稿件不属于目标作品");},
  });
  const creativeCanvas=createCreativeCanvasTransport(creativeCanvasService,visualMaterialAdoption);
  const assistantCandidateFor=(store:typeof db)=>createCandidateService({db:store,...deps,
    ensureProjectIntake:(c,id)=>createProjectIntakeApplication(store,deps,{preparation:{reserve:(context,input,tx)=>requireProjectPreparation().reserve(context,input,tx)}}).ensureProject(c,{source:"topic",candidateId:id}),
    projects:{createProject:(c,input)=>workProjectsFor(store).createProject(c,input)},
    topicWorkspace:{assertProject:(c,id)=>workProjectsFor(store).getProject(c,id),currentPositioningVersion:async c=>(await workPositioningFor(store).readPositioningCenter(c)).currentStatement?.id??null},
    resolveCollectedPublication:async(c,id)=>{const row=await workPublishingFor(store).resolveCollectedPublicationById(c,id);return row?{groupId:row.groupId??null,accountId:row.accountId}:null;},
    ingestion:{assertRunExists:async()=>{throw new Error("该有限动作不开放采集信号写入");}},
    positioning:{evaluateFit:async(c,subject)=>{try{return (await workPositioningFor(store).evaluateGate(c,{subjectType:"candidate",subjectId:"candidate-inline",candidate:{title:subject.title,angle:subject.angle,contentRole:subject.contentRole??undefined,productAnchorId:subject.productAnchorId??undefined}})).positioningFit;}catch{return null;}}},
  });
  const assistantActions=createAssistantActionOwners(db,{
    binding:accountBindingService,assetTags:assetTagProposalAdoption,
    forStore:(store,deferred)=>{
      const projects=workProjectsFor(store),artifacts=workArtifactsFor(store,deferred),knowledge=workKnowledgeFor(store),publishing=workPublishingFor(store);
      return {projects,projectIntake:createProjectIntakeApplication(store,deps),artifacts,knowledge,candidates:assistantCandidateFor(store),articles:workArticlesFor(store),graphicPosts:workGraphicFor(store),
        intelligence:store===db?intelligenceService:createIntelligenceService(store,{...deps,tasks:createPersistentTaskService(store,{now:deps.now,resolveRootExecutionRoute:(c,_input,tx)=>resolveRootExecutionRoute(c,tx)})}),
        positioning:workPositioningFor(store),groups:createAccountGroupService({db:store,...deps}),accounts:store===db?platformAccountService:createPlatformAccountService({db:store,...deps}),
        calendar:calendarFor(store),scheduling:createSchedulingService({db:store,...deps}),settings:settingsServiceFor(store),
        writes:{projects:createProjectsTransport(()=>({service:projects,repo:createProjectRepository(store)})),artifacts:createArtifactsTransport(()=>artifacts),knowledge:createKnowledgeTransport(()=>knowledge),publishing:createPublishingTransport(()=>publishing)},
      };
    },
    async afterCommit(c,action,result){
      if(action.kind==="project.create")await indexProjectBestEffort(c,result as Parameters<typeof indexProjectBestEffort>[1]);
      if(action.kind==="topic.promote")await indexProjectBestEffort(c,{id:(result as {projectId?:string}).projectId});
      if(action.kind==="knowledge.create")await knowledgeSearchRuntime.indexKnowledgeDocumentBestEffort(c,(result as {id:string}).id);
    },
  });
  assistantSystemRoot=await createAssistantSystemRoot(db,{canvas:creativeCanvasRoot.service,generation:creativeCanvasRoot.generation,actions:assistantActions,assetTags:assetTagProposalAdoption,
    read:async(c,endpoint,input)=>await compositeTransport.request(endpoint,{params:input.params,query:input.query,body:undefined} as never,c) as {data:unknown;meta?:unknown},
  },deps);
  const fileWorkbenchHost=createNativeFilesWorkbenchHost(db,{now:deps.now});
  const fileRecovery=createNativeFileRecoveryService(db,{now:deps.now,shouldStop:()=>stoppingPreparation,
    afterReconciled:async(taskId,control)=>{
      if(stoppingPreparation||control?.shouldStop())return;
      const report=await persistentTaskService.recoverExpiredLeases({includeSafeUnknownResults:true,taskId});
      if(report.requeued&&!stoppingPreparation&&!control?.shouldStop())chatWorker?.start();
    },
  });
  const workbenchBlobs=createWorkbenchBlobService(objectStorageForCtx);
  const workbenchPreviewRuntime=createWorkbenchArtifactReadService(db,{blobs:workbenchBlobs,now:deps.now});
  const artifactWorkbenchHost=fileWorkbenchHost?createWorkbenchArtifactHost(db,{now:deps.now,blobs:workbenchBlobs}):undefined;
  const artifactReconciler=startWorkbenchArtifactReconciler(db,createWorkbenchArtifactService(db,{blobs:workbenchBlobs,now:deps.now}),{
    afterReconciled:async(taskId)=>{await persistentTaskService.recoverExpiredLeases({includeSafeUnknownResults:true,taskId});recoveryWake?.wake();},
    onError:()=>{},
  });
  stopWorkbenchArtifactReconciler=()=>artifactReconciler.stop();
  const screenshotMedia=createWorkbenchScreenshotMediaService(db,{blobs:createWorkbenchBlobService(objectStorageForCtx),now:deps.now});
  const browserWorkbenchHost=createWorkbenchBrowserHost(db,{now:deps.now,media:screenshotMedia});
  disposeWorkbenchBrowserHost=async()=>{await browserWorkbenchHost?.dispose();};
  const workbenchHosts=[fileWorkbenchHost,artifactWorkbenchHost,browserWorkbenchHost]
    .filter((host):host is NonNullable<ChatProductionCompositionDeps["workbenchHost"]>=>Boolean(host));
  const workbenchHost:ChatProductionCompositionDeps["workbenchHost"]=workbenchHosts.length?{
    catalog:workbenchHosts.flatMap(host=>host.catalog),platform:workbenchHosts[0].platform,
    legacyFrozenCapabilities:workbenchHosts.flatMap(host=>host.legacyFrozenCapabilities??[]),
    capabilities:[...new Set(workbenchHosts.flatMap(host=>host.capabilities))],
    dispatch:(call,options)=>{
      const host=workbenchHosts.find(candidate=>candidate.catalog.some(tool=>tool.name===call.invocation.name));
      if(!host)throw new Error("WORKBENCH_CAPABILITY_UNAVAILABLE");
      return host.dispatch(call,options);
    },
    commitAndSettle:async(call,input)=>{
      const host=workbenchHosts.find(candidate=>candidate.catalog.some(tool=>tool.name===call.invocation.name));
      if(!host?.commitAndSettle)throw new Error("WORKBENCH_ATOMIC_COMMIT_UNAVAILABLE");
      return host.commitAndSettle(call,input);
    },
    markUnknown:async(call,input)=>{
      const host=workbenchHosts.find(candidate=>candidate.catalog.some(tool=>tool.name===call.invocation.name));
      await host?.markUnknown?.(call,input);
    },
  }:undefined;
  workbenchPublic=createWorkbenchPublicTransport({
    tasks:createWorkbenchPublicService(db),stream:createWorkbenchPublicStreamService(db),artifacts:workbenchPreviewRuntime,
    capabilities:()=>({platform:workbenchHost?.platform??null,capabilities:selectBuiltinWorkbenchCapabilities(workbenchHost),builtins:workbenchBuiltins,dependencyLock:workbenchDependencyLock}),
    render:(ctx,taskId,artifactId,version,format)=>createWorkbenchArtifactRepresentation(workbenchPreviewRuntime,ctx,taskId,artifactId,version,format),
    reconcile:artifactReconciler.reconcile,
    reconcileFile:fileRecovery.reconcile,
  });
  const chatRuntime: ChatRuntime = {
    prepareChatRouting,
    assistantSystem:assistantSystemRoot.preparation,

    resolveWritingContext:(c,id,selection)=>workWritingContext.resolve(c,id,selection),
    readCreationTarget:async(c,target)=>(await workCreationRoot.read(c,target)).target,
    readEditorTarget:(c,target)=>workEditorCandidate.readTarget(c,target),
    runKnowledgeGeneration:knowledgeGeneration.runKnowledgeGeneration,
    localCodexStatus:localCodexStatus.read,
    ...(workbenchHost?{workbenchHost}:{}),
    resolveRedfoxCredential: ctx => integrationCredentials.resolve(ctx),
    resolveEveryInfraCredential: ctx => integrationCredentials.resolveEveryInfra(ctx),
    readCurrentScript: async (c,projectId,signal) => {signal?.throwIfAborted();const result=await readConfirmedProjectScript(c,projectId);signal?.throwIfAborted();return result?{projectId:result.projectId,artifactId:result.artifactId,currentVersionId:result.versionId,contentHash:result.sha256,fullText:result.fullText}:null;},
    get durable(){if(!chatWorker)throw new Error("CHAT_RUNTIME_UNAVAILABLE");return chatWorker;},
    ai: aiService,
    resolveEffectiveSkillSnapshot: async (ctx, requiredSkillIds) => {
      if (!resolveEffectiveSkillSnapshotForRuntime) {
        throw new Error(
          "[T-513] Effective Skill snapshot resolver 尚未完成装配",
        );
      }
      return resolveEffectiveSkillSnapshotForRuntime(ctx, requiredSkillIds);
    },
    runWithEffectiveSkills: runWithResolvedEffectiveSkills,
    resolveModelSpec,
    getPositioningDiscovery: (c, sessionId) =>
      positioningService.getDiscoverySession(c, sessionId),
    resolveCurrentScriptSelection: createCurrentScriptSelectionReader({artifactsService,resolveCurrentScriptSelectionFromTruth}),
    readChatAttachment: async (c, assetId) => {
      const asset = await assetsService.getAsset(c, assetId);
      if (!asset.currentFileId) {
        throw new Error("附件尚未完成上传，请重新添加后再试。");
      }
      const [file] = await assetsService.listFilesByIds(c, [asset.currentFileId]);
      const blob = await assetsService.getAssetBytes(c, assetId);
      if (!file || !blob) {
        throw new Error("附件文件暂时不可读取，请重新添加后再试。");
      }
      return {
        assetId: asset.id,
        name: asset.name,
        assetType: asset.assetType,
        mimeType: blob.mimeType || file.mimeType,
        fileSize: file.fileSize,
        extractedText: file.extractedText ?? null,
        bytes: blob.bytes,
      };
    },
    context: {
      positioning: {
        getPositioningCenter: (c: RequestContext) =>
          positioningService.readPositioningCenter(c),
      },
      learnings: {
        getSuggestions: (c: RequestContext, opts: { limit?: number }) =>
          learningsService.getSuggestions(c, opts),
      },
      signals: {
        list: async (c: RequestContext, opts: { limit?: number }) =>
          (
            await candidateService.listSignals(c, {
              limit: opts.limit ?? 30,
              offset: 0,
            })
          ).rows.map((s) => ({
            source: s.source,
            rawText: s.rawText,
            demandTag: s.demandTag,
            // [T-238] 评论按作品锚 → 信号质量画像算覆盖作品数。
            publicationId: s.publicationId ?? null,
          })),
      },
      knowledge: {
        // [T-079c] 与 dispatch 路径的 knowledgeReader 同投影:补战绩/出处字段
        // (usedCount/usedInPublished/sourceNote)→ knowledgeBrief 分段+战绩排序。
        list: async (c: RequestContext, opts: { limit?: number }) =>
          (await knowledgeService.listKnowledge(c))
            .slice(0, opts.limit ?? 40)
            .map((k) => ({
              title: k.title,
              knowledgeType: k.knowledgeType,
              usedCount: k.usedCount,
              usedInPublished: k.usedInPublished,
              sourceNote: k.sourceNote ?? null,
              // [T-238] 新鲜度 → 信号质量画像算近 30 天占比。
              createdAt: k.createdAt ?? null,
            })),
      },
      // T-039b:抖音账号画像 reader —— 定位对话(chatbox.positioning)据此把「这个人在平台上已经
      // 是谁」(平台/账号/粉丝量)注进 system,让定位提案立足真实账号身份。复用 platformAccountService
      // .listAccounts(user-scoped),映射到 runner 的 {platform, accountHandle, followerBaseline} 形状。
      // 与 positioning.generate 一键岛节点同一份读法,不造影子。空/未连账号 → 空数组(诚实降级)。
      accounts: {
        list: async (c: RequestContext) =>
          (
            await groupScopedAccounts.listAccounts(c, {
              limit: 100,
              offset: 0,
            })
          ).rows.map((a) => ({
            // [T-382] 透传账号 id —— 装配层据它与 ctx.accountId(x-account-id 已验属主的
            // 当前选中号)匹配,画像标「⭐当前选中号」+ 渲「当前操作的抖音号」system 块。
            id: a.id,
            platform: a.platform,
            accountHandle: a.accountHandle,
            followerBaseline: a.followerBaseline,
          })),
      },
      // T-039a:复盘对象 reader —— ChatBox 对话复盘(review.analyze)路径据此读「这一条作品」的真
      // 文案/标题/数据/评论(前提是前端带了 projectId → 复盘一键岛以 kind=project 打开时已带)。
      // 与后端复盘 task 共用同一份读法(makeReviewSubjectReader),不造影子。
      reviewSubject: makeReviewSubjectReader(),
      // [T-146c/d] 用户上传素材主权(稿面对话路径)—— 稿面右栏对话里整稿(draftScript)吃硬约束段、
      // 搜素材(gatherMaterials)贴资料搜。与写文案 task / research task 共用同一份读法,不造影子。
      projectMaterials: makeProjectMaterialsReader(),
      // [T-270] 立项 Brief reader(对话路径)—— 项目态对话据此把立项硬锚(核心信息/内容目标含避免X/
      // 内容形式/目标观众)渲进 system(briefHardBlock)+ hooks/整稿子调用,让编导锚定钦定前提、不漂移。
      // 此前对话路径根本没绑 brief → 项目态 chat 的 context.projectBriefHard 恒空(A3 注入落不了地)。
      // 与 dispatch 路径共用 makeBriefReader(单一真值,扩投影全字段)。
      brief: makeBriefReader(),
      // [T-578] 由 route 的 ...runtime.context 自动透传给 chat-runner，和后台 runner
      // 绑定同一个 reader；无需在控制层手枚举新增字段。
      positioningWorks: positioningWorksReader,
    },
    // 只读 context 工具的真数据读端口 —— 全部 user-scoped(经各自 service/repo 用 ctx.userId 收窄),
    // 只读、不写实体。找不到现成的「带 query 搜」读方法时,在此对现成 list 端口做内存过滤(优先复用
    // 现成读端口,不新造 repo 方法)。诚实说明:knowledge 的 query 仍是内存 contains 过滤；materials 已走领域分页检索
    // (list 本身不带全文检索);projects 无真实 publishedAt(那在 publication 上)→ 不塞、留空。
    contextReaders: {
isEveryInfraConfigured: async ctx => Boolean(masterKey) && (await integrationCredentials.statusEveryInfra(ctx)).configured,
getCurrentGroup: async ctx => {
  if(!ctx.groupId)return null;
  const group=await accountGroupService.get(ctx,ctx.groupId);
  return {id:group.id,name:group.name};
},
getArticleForImage: (ctx, {outputId}) => articlesService.getArticle(ctx, outputId),
...createChatProjectsReaders({projectsService,publishingService,artifactsService,listRecentProjects,searchProjects: (c,opts)=>searchProjectsWithPublicationFacts(c,opts,{listProjects: ctx=>projectsService.listProjectsForComposition(ctx),listOutputRefsByProjects: (ctx,ids)=>projectsService.listOutputRefsByProjects(ctx,ids),listPublicationsByOutputIds: (ctx,ids)=>publishingService.listPublicationsByOutputIds(ctx,ids)}),contentRadarDraftSeedOf,extractArtifactText,makeReviewSubjectReader,readProjectRadarDraftSeed,readCurrentArtifactTruth}),
...createChatLifecycleReaders({projectsService,publishingService,analyticsService,assetsService,artifactsService,materialLinksService,reviewGateService,extractArtifactText,isLegacyIncompleteReview}),
...createChatEvidenceReaders({assetsService,knowledgeService}),
...createChatPerformanceReaders({projectsService,publishingService,analyticsService,learningsService,candidateService,platformAccountService:groupScopedAccounts,positioningService,calibrationService})
},
    // [T-084a] 联网检索端口 —— gatherMaterials 前置检索 + honestyBlock/工具动态描述探测。
    probeSearchConfigured,
    searchWeb: searchWebPort,
    // [T-084b] material.screenshot 端口 —— 真无头浏览器截公开页 → createGeneratedAsset 落库
    // (sourceUrl 存证进 mediaMetadata,复用 mergeAiAnnotation 不改 schema)→ 换签名预览 URL。
    // captureUrl 逐类抛错(打不开/HTTP/登录墙),原样上抛给工具 execute 转人话渲错误态。
    captureScreenshot: async (
      ctx: RequestContext,
      input: { url: string; fullPage?: boolean; signal?: AbortSignal },
    ) => {
      // [T-239c] signal 透传进 captureUrl:用户点「停止」→ 关无头浏览器提前退出(AbortError)。
      // [T-390] 素材搜集韧性:媒体站对干净无头 context 常回 403/5xx —— 若该域在保管库有登录态
      // (browser_sessions),带登录态经 profile 池**重试一次**(登录态访问通常能过);没有登录态
      // 则在诚实报错上追加可行动引导(去保管库登录 / material.gather 换路检索),不静默吞。
      let shot;
      try {
        shot = await captureUrl(input.url, {
          fullPage: input.fullPage,
          signal: input.signal,
        });
      } catch (err) {
        if (!isBlockedHttpCaptureError(err)) throw err;
        const blockedErr = err as WebCaptureError;
        const domain = (() => {
          try {
            return webDomainFromUrl(input.url);
          } catch {
            return null;
          }
        })();
        const hasSession = domain
          ? await getWebSessionState(ctx, domain)
              .then((s) => s !== null)
              .catch(() => false)
          : false;
        if (!hasSession || !domain) {
          throw new WebCaptureError(
            `${blockedErr.message}。可在「设置 → 网站登录保管库」登录该网站后重试(带登录态访问通常能过),或用 material.gather 换路检索同主题素材。`,
            { status: blockedErr.status ?? undefined },
          );
        }
        // 带登录态重试(池 context 满足 CaptureCapableContext:newPage + close=回写归还)。
        shot = await captureUrl(
          input.url,
          { fullPage: input.fullPage, signal: input.signal },
          {
            openContext: () =>
              openPooledReaderContext(ctx, domain, {signal: input.signal}) as never,
          },
        );
      }
      const name = `截图·${(shot.title || shot.finalUrl).slice(0, 40)}`;
      // [T-219] 铁律②:AI 写入需人确认。截图落 **pending** asset(素材库 list 按 active 过滤 →
      //   不显示、不进库),对话确认门卡「存入素材库」→ assets.commit 翻 active 才入库。
      //   [T-220] account 归属:ctx 现由 chat route 读 x-account-id 带当前号(见 route.ts),
      //   createGeneratedAsset 据 ctx.accountId stamp → 存量破图根因(NULL 号)在写侧治本。
      const asset = await assetsService.createGeneratedAsset(ctx, {
        assetType: "image",
        name,
        bytes: shot.bytes,
        mimeType: shot.contentType,
        pending: true,
      });
      // sourceUrl 存证:merge 进 asset 文件 mediaMetadata(与 asset-classify 的 aiDescription
      // 同一条 merge 路径,jsonb additive,不改 DB schema —— SPEC §2.2 来源存证)。best-effort:
      // 存证失败不回滚已落的截图字节(截图本身已是真产物)。
      await assetsService
        .mergeAiAnnotation(ctx, asset.id, { sourceUrl: input.url })
        .catch(() => {});
      let previewUrl: string | null = null;
      try {
        const dl = await assetsService.getDownloadUrl(ctx, asset.id);
        previewUrl = dl.url ?? null;
      } catch {
        previewUrl = null; // 换签名 URL 失败 → 卡渲占位,不阻断(asset 已落库)
      }
      return { assetId: asset.id, name: asset.name, previewUrl, sourceUrl: input.url };
    },
    // 读取与备用来源编排由 Worker 所属模块统一维护；本装配只注入既有宿主/领域端口。
    readWebUrl: async (
      context: RequestContext,
      input: { url: string; signal?: AbortSignal; refresh?: boolean },
    ) => {
      const ctx = { ...context };
      return readWebDocument(input, {
        async readCached(url, signal) {
          const prepared = await webDocumentCache.prepare(ctx, url, signal);
          if (!prepared) return null;
          // 确认具体文件仍为当前版本；冲突或修复失败不得转成重新抓取。
          const {assetId, name, previewUrl, fullText} = await webDocumentCache.confirm(ctx, prepared, undefined, signal);
          return {assetId, name, previewUrl, fullText};
        },
        async read(url, signal) {
          const domain = webDomainFromUrl(url);
          return readWebUrlSidecar(url, { authDir: webAuthDirFor(domain), signal }, {
            openContext: () => openPooledReaderContext(ctx, domain, { signal }) as never,
          });
        },
        async searchers(signal) {
          signal?.throwIfAborted();
          const configured = await resolveSearchSpec(ctx).catch(() => null);
          signal?.throwIfAborted();
          const searchers: AlternateSearcher[] = [];
          if (configured && configured.provider !== "rss" && configured.provider !== "browser") {
            searchers.push((query, count, signal) => searchWebFn(configured, query, searchRegistry, { count, signal }));
          }
          for (const baseUrl of [null, "https://www.baidu.com/s?wd={q}"]) {
            searchers.push((query, count, signal) => searchWebFn({ provider: "browser", baseUrl, model: "", token: "" }, query, searchRegistry, { count, signal }));
          }
          return searchers;
        },
        async hasSession(domain, signal) {
          signal?.throwIfAborted();
          return (await getWebSessionState(ctx, domain)) !== null;
        },
        async saveDocument({ name, sourceUrl, fullText }, signal) {
          signal?.throwIfAborted();
          // 旧宿主端口仍待执行账本接入；新 Worker 将绑定持久 pendingDocument 服务。
          const asset = await assetsService.createGeneratedAsset(ctx, {
            assetType: "document", name, bytes: new TextEncoder().encode(fullText), mimeType: "text/plain", pending: true,
          });
          await assetsService.mergeAiAnnotation(ctx, asset.id, { sourceUrl });
          await assetsService.updateFileExtraction(ctx, asset.id, { extractedText: fullText, extractStatus: "done" });
          const previewUrl = await assetsService.getDownloadUrl(ctx, asset.id).then((r) => r.url ?? null).catch(() => null);
          return { assetId: asset.id, name: asset.name, previewUrl };
        },
      });
    },
    // [T-386] 后台任务状态真值端口 —— aiService.listTasks(strict 按当前号)最新 30 条最小投影;
    // 类型筛选/时间窗/格式化在 chat-runner 装配层纯函数做(selectRecentChatTasks)。读失败上抛
    // 由 runner catch 成空(best-effort 增强不阻断对话)。
    listRecentTasks: async (ctx: RequestContext) => {
      const { rows } = await aiService.listTasks(ctx, { limit: 30, offset: 0 });
      return rows.map((r) => ({
        id: r.id,
        taskType: r.taskType,
        status: r.status,
        requestedAt: r.requestedAt,
        completedAt: r.completedAt ?? null,
        errorMessage: r.errorMessage ?? null,
      }));
    },
    ...createLocalReadHost({
      checkGrant: checkLocalReadGrant,
      consumeOnce: consumeLocalReadOnceGrant,
      listAlwaysDirs: listLocalReadAlwaysDirs,
    }),
    // [T-256a] local.tools 端口 —— 探测系统已装工具。安全铁律:工具名一律来自 local-env-probe 白名单
    // 常量(resolveToolsToProbe 已把非法/非白名单请求过滤进 rejected),用**固定 arg 数组** execFile
    // 统一解析绝对路径后执行 `<absolute> --version`，绝不拼 shell 字符串。只读探测、不执行任意命令。
    detectTools: createLocalEnvironmentHost(resolveExecutablePath),
    // [T-256a] local.workspace 端口 —— 列该用户「总是允许该目录」授权过的本地目录根。复用 T-253
    // 授权表(local-read-grants),不新建授权机制;目录内容仍走 readLocalFile 的 listing(不重造)。
    listAuthorizedDirs: async (ctx: RequestContext) => {
      return { dirs: listLocalReadAlwaysDirs(ctx.userId) };
    },
    ...createChatGenerationTasks({aiService,projectsService,reviewGateService,chatTaskSubmissions,readCurrentArtifactTruth,
      getArticleForImage: (ctx, {outputId}) => articlesService.getArticle(ctx, outputId),
      createAiTaskAttemptId,makeReviewSubjectReader,assertReviewableChatScript,ai}),
    ...createChatPreparationTasks({aiService,projectsService,makeReviewSubjectReader,assertReviewableChatScript,readCurrentScriptRefForReview,wakeSubmittedTask,agenticBusiness,getAgenticWorker:()=>agenticWorker,isStopping:()=>stoppingPreparation}),
    ...createChatIngestionTasks({createAiTaskAttemptId,intelligenceService,wakeShareImport:()=>recoveryWake?.wake("share_import"),projectsWithTranscribe}),
    prepareVideoEdit: createVideoEditCandidatePreparer({projectsService,productionService,materialLinksService,assetsService}),
  };

  if(workerEntry){
    chatWorker=composeChatProduction(db,{
      assistantSystem:assistantSystemRoot.host,editor:workEditorPorts,creation:workCreationRoot,
      entryPath:workerEntry,runtime:chatRuntime,now:deps.now,externalImageStorage:objectStorageForCtx,
      topicWorkspace:{getContext:(c,id)=>candidateService.getTopicRecommendationContext(c,id)},
      canvas:{read:(c,id)=>creativeCanvasRoot.service.get(c,id),propose:(c,id,revision,operations)=>creativeCanvasRoot.service.propose(c,id,revision,operations)},
      ...(workbenchHost?{workbenchHost}:{}),
      ...(browserWorkbenchHost?{resolveWorkbenchScreenshot:screenshotMedia.resolve}:{}),
      ...(artifactWorkbenchHost?{verifyWorkbenchArtifacts:artifactWorkbenchHost.verifyArtifacts}:{}),
      assertProject:(c,id)=>projectsService.getProjectOverviewCore(c,id),
      resolveModelCredential:async(c,capability,owner)=>{
        const {engine,runtime}=await readFrozenChatExecutionRuntime(db,c,owner);
        const mode=owner.mode??(runtime.chatModelMode==='vision'?'vision':'text');
        const route=readFrozenModelRoute(runtime,mode,capability);
        if(owner.readonlyCodexRecovery){
          // 该私有标记来自原父工具的精确只读恢复名单，Worker端口不接收此字段。
          if(!owner.chatParentCallId||!route||route.readiness!=='configured'||route.source!=='codex')throw new CapabilityModelRoutingError('MODEL_ROUTE_UNSUPPORTED',`${mode}:${capability}`);
          owner.signal?.throwIfAborted();const status=await localCodexStatus.read(c,owner.signal);owner.signal?.throwIfAborted();
          if(!status.available||status.version!==route.identity.runtimeVersion)throw new CapabilityModelRoutingError(status.errorCode??'CODEX_LOGIN_REQUIRED',route.routeKey);
          return {engine:'codex' as const,...route.identity};
        }
        if(route)return resolveFrozenExecutionSpec(c,route,owner.signal);
        return engine==='codex'?codexExecutionSpec():resolvePiModelSpec(c,capability);
      },
      resolveFallbackModelCredential:resolveChatFallbackCredential,
      prepareTaskCommit:aiService.prepareTaskCommit,
      trend:{
        listEnabledSources:c=>trendSourcesService.listEnabledSources(c),search:searchWebPort,
        readWebSource:(c,source,signal)=>readWebUrlSidecar(source.url,{authDir:webAuthDirFor(source.domain),signal},{openContext:()=>openPooledReaderContext(c,source.domain,{signal}) as never}),
      },
      webRead:{assets:assetsService,objectStorageForCtx,sessions:browserSessionsService,resolveSearch:c=>resolveSearchSpec(c)},
      onError:code=>console.error(`[chat-worker] ${code}`),
    });
    chatWorker.start();
  }

  let lastPlatformCollectionTick = Number.NEGATIVE_INFINITY;
  recoveryWake=createRecoveryWakeCoordinator({
    intervalMs:2000,
    lanes:{
      account_binding:control=>accountBindingService.drainAccountBindingQueue(control,{waitForCompletion:false}),
      async platform_collection(control){
        if(control.shouldStop() || process.env.CREATOROS_DISABLE_SCHEDULER === "1" ||
          process.env.CREATOROS_DISABLE_BACKGROUND_DRIVERS === "1") return;
        const current = Date.parse(deps.now());
        if (!Number.isFinite(current) || current - lastPlatformCollectionTick < 60_000) return;
        lastPlatformCollectionTick = current;
        await periodicPlatformCollection({userId:localUser.id,accountId:null,requestId:"platform-periodic",source:"ingestion"});
      },
      workbench_files:control=>fileRecovery.scan(control),
      project_preparation:control=>requireProjectPreparation().tick(control),
      script_candidate:control=>drainProjectScriptCandidateQueue(projectScriptRunnerDeps,5,control),
      topic_preview:control=>drainIntelligenceTopicPreviewQueue(topicPreviewRunnerDeps,{...control,maxTasks:5}),
      transcribe:control=>intelligenceTranscriptRunnerDeps?drainIntelligenceTranscriptQueue(intelligenceTranscriptRunnerDeps,{...control,maxTasks:4,concurrency:2}):Promise.resolve(0),
      source_sync:control=>drainIntelligenceSourceQueue(sourceRunnerDeps,5,control),
      share_import:control=>drainDouyinShareImportQueue(shareImportRunnerDeps,5,control),
      async benchmark(control){if(control.shouldStop())return;await benchmarkTranscription.recoverQueued();if(!control.shouldStop())await benchmarkTranscription.drain(5);},
      async traffic_queue(control){await recoverTrafficQueues({userId:localUser.id,accountId:null,requestId:"traffic-recovery",source:"ingestion"},{
        listJobs:(ctx,query)=>schedulingService.listJobsSystem(ctx,query),
        listRuns:(ctx,id)=>schedulingService.listRunsByJob(ctx,id,{limit:20,offset:0}),
        hasPending:async ctx=>(await trafficService.pending(ctx,1)).length>0,
        start:ctx=>startTrafficJob(ctx),shouldStop:control.shouldStop,
      });},
      async flywheel(control){if(control.shouldStop())return;await recoverQueuedCollection();if(!control.shouldStop())await scheduledFlywheel.drain(collectFlywheel,5,{waitForCompletion:false});},
    },
    onError:(kind,error)=>console.error(`[recovery-wake] ${kind} 恢复失败`,kind==="flywheel"?error:error instanceof Error?error.name:"UnknownError"),
  });
  if(stoppingPreparation)await recoveryWake.stop();else recoveryWake.start();

  // 所有模型、每日任务回执与恢复消费者装配完成后才启动自动化，避免首轮 tick 读取未初始化服务。
  if (!stoppingPreparation && !backgroundControl.signal.aborted && process.env.CREATOROS_DISABLE_BACKGROUND_DRIVERS !== "1") {
    void startUnifiedAutomationDriver().catch(error =>
      console.error("[automation-driver] 启动失败:", error),
    );
  }

  if(modelWorker)preparationRecovery=Promise.all([
    transcribeBusiness.recoverQueued(
      async(c,id)=>{await aiService.markFailed(c,id,"此转写任务已有旧执行记录，请核对逐字稿后从作品重新发起").catch(()=>{});},
      async(c,id)=>{await aiService.markFailed(c,id,"转写任务准备未完成，请检查模型配置后重试").catch(()=>{});},
      ()=>stoppingPreparation,
    ),
    businessExecution.recoverQueued(async(c,id)=>{await aiService.markFailed(c,id,"任务准备未完成，请重新发起").catch(()=>{});},()=>stoppingPreparation),
    assetBusiness.recoverQueued(async(c,id)=>{await aiService.markFailed(c,id,"素材任务准备未完成，请检查配置与原任务").catch(()=>{});},()=>stoppingPreparation),
  ]).then(()=>{}).catch(()=>console.error("[execution-worker] PREPARATION_RECOVERY_FAILED"));
  if(agenticWorker)agenticPreparationRecovery=agenticBusiness.recoverQueued(async(c,id)=>{
    await aiService.markFailed(c,id,"自主任务准备未完成，请重新发起").catch(()=>{});
  },()=>stoppingPreparation).catch(()=>console.error("[agentic-worker] PREPARATION_RECOVERY_FAILED"));
  agenticWorker?.start();
  modelWorker?.start();

  observabilityHost=createObservabilityHost({ctx:observabilityCtx,collector:observability,ledger:observabilityLedger,
    logDir:process.env.CREATOROS_LOG_DIR??null,appVersion:resolveObservabilityAppVersion(),
    osName:process.platform==="darwin"?"macos":process.platform==="win32"?"windows":"linux",
    online:()=>process.env.CREATOROS_OFFLINE!=="1",
  });
  if(process.env.CREATOROS_DESKTOP==="1"&&process.env.CREATOROS_DISABLE_BACKGROUND_DRIVERS!=="1")observabilityHost.start();
  return {
    observability,observabilityHost,
    reportingLocal,
    readPageRevision: createPageReadRevisionReader(db),
    // 同时覆盖持久执行队列与旧的进程内 AI 任务，仅安装前检查。
    hasUpdateBlockingTasks: async () =>
      (await persistentTaskService.hasActiveTasks(schedulerCtx)) ||
      (await aiService.listRunningTasksSystem(schedulerCtx)).length > 0,
    projectListMetricFacts: (ctx, projectIds) => readProjectListMetricFacts(ctx, projectIds, {
      projects: projectsService, publishing: publishingService, analytics: analyticsService,
    }),
    projectListCoverIds: (ctx, projectIds) => readProjectListCoverIds(ctx, projectIds, { projects: projectsService, publishing: publishingService }),
    cliInvocations,
    projects: projectsWithTranscribe, // wrap:透传 CRUD + 拦 projects.transcribe(T-374)
    taxonomy,
    notifications,
    search,
    // 两层 composition wrap：测试连接 + 当前验签 scope 下的渠道 service Key。
    settings: settingsWithChannelModelCredentials,
    knowledge,
    assets,
    artifacts,
    articles,
    graphicPosts,
    moments,
    workCompositions,
    workSources,
    workReviews,
    creativeCanvas,
    creativeResults,
    assistantActions:assistantSystemRoot.transport,
    production,
    publishing,
    analytics,
    ingestion,
    reviews,
    reviewGate,
    learnings,
    ai,
    execution,
    browserTaskAuthorizationRuntime: {
      async prepare(ctx,taskId) {
        if(!agenticWorker)throw new Error("AGENTIC_WORKER_UNAVAILABLE");
        await createBrowserTaskAuthorizationService(db).requireGrant(ctx,taskId);
        const prepared=await agenticBusiness.prepare(ctx,taskId);
        if(prepared.executionTaskId)agenticWorker.start();
      },
      async grant(ctx,taskId,input) {
        if(!agenticWorker)throw new Error("AGENTIC_WORKER_UNAVAILABLE");
        const result=await createBrowserTaskAuthorizationService(db).grant(ctx,taskId,input);
        const prepared=await agenticBusiness.prepare(ctx,taskId);
        if(prepared.executionTaskId) agenticWorker?.start();
        return result;
      },
    },
    workbenchPreviewRuntime,
    workbenchArtifactRecoveryRuntime:{reconcile:artifactReconciler.reconcile},
    executionPreviewRuntime: {
      readVideo: (ctx, taskId, artifactPath) =>
        executionService.previewArtifact(ctx, taskId, artifactPath),
    },
    intelligence,
    positioning,
    candidate,
    calibration,
    accountGroup,
    accountBinding,
    platformAccount,
    wechatNavigationDiagnosis,
    platformCollection,
    scheduling: schedulingWithRunNow, // wrap:透传 CRUD + 拦 scheduledJobs.runNow(D5)
    contentCalendar,
    contentCalendarService,
    publishingScheduleProjection: (ctx, month, scope) =>
      buildPublishingScheduleProjection(
        {
          calendar: contentCalendarService,
          projects: projectsService,
          publishing: publishingService,
          analytics: analyticsService,
          readRevision: createPageReadRevisionReader(db),
        },
        ctx,
        month,
        scope,
      ),
    materialLinks,
    benchmark: benchmarkWithTranscribe, // wrap:透传 CRUD + 拦 benchmark.works.transcribe(T-349)
    trendSources,
    favoritesFolders,
    topicAttribution,
    queryServices,
    publishingCenter,
    identity,
    accountGroupService,
    workspaceBlobService,
    platformAccountService,
    settingsService,
    activationService,
    chatRuntime,
    localFileRuntime,
    knowledgeSearchRuntime,
    webSessionRuntime,
  };
}

// [T-326 ENG-H02] `next build` 绝不允许触碰持久层。build(预渲染/收集页面数据)是产编译
// 产物的阶段,不是运行时 —— 而 buildPersistence() 一旦执行就会:建 DB 连接 + 跑迁移、seed
// canonical user/课程 + 回填 tag、sweep 僵尸 job_run/ai_task/沙箱、解析 master key(无 keychain
// 即降级告警)、启动统一 automation-driver(审计实录:普通 web build 日志曾出现上述副作
// 用;且多个预渲染 worker 进程并发各建一个连接,还违反 PGlite 单写者)。
//
// 信号选择:`process.env.NEXT_PHASE === "phase-production-build"`。依据(Next 16.2.9 实查):
//   - build 主进程在 `next/dist/build/index.js` 里显式 `process.env.NEXT_PHASE =
//     PHASE_PRODUCTION_BUILD`,预渲染 worker 继承该 env;
//   - Next 自己的运行时代码(`server/web/globals.js`、`server/lib/router-utils/
//     instrumentation-globals.external.js`)判 build 阶段用的正是同一字符串 —— 官方语义信号,
//     非私约猜测。运行时(next dev / next start / 桌面 sidecar)NEXT_PHASE 不为该值,行为不变。
//
// 守卫落点 = 组合根**唯一入口** getBundle():所有 transport/service getter(getProjects/
// getIdentityService/getChatRuntime/…)都经它,buildPersistence 里的 createConfiguredDb/
// seed/sweep/automation-driver 因此一个都不会执行 —— 不是只挡一半。同步 throw(先于单例缓存
// 赋值),不会把 rejected promise 钉进 globalThis。
export class PersistenceUnavailableDuringBuildError extends Error {
  constructor() {
    super(
      "PersistenceUnavailableDuringBuildError: next build(phase-production-build)阶段" +
        "禁止初始化持久层(DB 连接/seed/sweep/cron 都是运行时副作用)。预渲染页面不应读取" +
        "持久层数据;该数据属于请求期动态渲染。",
    );
    this.name = "PersistenceUnavailableDuringBuildError";
  }
}

function getBundle(): Promise<PersistenceBundle> {
  if (process.env.NEXT_PHASE === "phase-production-build") {
    throw new PersistenceUnavailableDuringBuildError();
  }
  if (!globalForPersistence.__creatorosPersistence) {
    globalForPersistence.__creatorosPersistence = buildPersistence();
  }
  return globalForPersistence.__creatorosPersistence;
}

async function getProjects(): Promise<Transport> {
  return (await getBundle()).projects;
}

async function getKnowledge(): Promise<Transport> {
  return (await getBundle()).knowledge;
}

async function getProduction(): Promise<Transport> {
  return (await getBundle()).production;
}

async function getCandidate(): Promise<Transport> {
  return (await getBundle()).candidate;
}

/**
 * The Publishing Center composer (module Q). It has NO dispatch endpoint (SPEC §13
 * has no read path; contract/src/operations/pages.ts:7-10) — the Server Component
 * for `/publishing` calls this server-side to compose `publishingCenterPage` from
 * public services only (touching no repository). Bound to the same pglite store.
 */
export async function getPublishingCenterService(): Promise<PublishingCenterQueryService> {
  return (await getBundle()).publishingCenter;
}

/** T-599 服务端页面组合使用；写侧仍只走公开 calendar operations。 */
export async function getContentCalendarService(): Promise<ContentCalendarService> {
  return (await getBundle()).contentCalendarService;
}

export async function getPublishingScheduleProjection(
  ctx: RequestContext,
  month?: string,
  scope?: import("./publishing-schedule-projection").PublishingTrendScope,
): Promise<PublishingScheduleProjection> {
  const started = performance.now();
  try { return await (await getBundle()).publishingScheduleProjection(ctx, month, scope); }
  finally {
    const durationMs = Math.round(performance.now() - started);
    if (durationMs >= 200) console.info(`[page-read] projection=publishing durationMs=${durationMs}`);
  }
}

/**
 * The shared identity service, bound to the same pglite store as the composite
 * transport. The dispatch route + the three auth routes (Task 9) resolve ctx /
 * mint sessions / read the current user through this — never the db client
 * directly (SPEC §22). Routes go through identity.service or compositeTransport.
 */
export async function getIdentityService(): Promise<IdentityService> {
  return (await getBundle()).identity;
}

/** T-843 CLI Gateway 的唯一持久化端口；route 不直连 Drizzle。 */
export async function getCliInvocationService(): Promise<CliInvocationService> {
  return (await getBundle()).cliInvocations;
}

/**
 * T-147 P5 — 一机一码激活门 service。(creator)/layout gate(RSC)+ /activate 激活页
 * (server action)经此直调 check()/activate();无 dispatch endpoint(同 identity 逃生口)。
 * web/dev 门控前置 isDesktopRuntime 判 false 直接放行,不 check。
 */
export async function getActivationService(): Promise<ActivationService> {
  return (await getBundle()).activationService;
}

/**
 * [T-363] settings service 逃生口(同 identity/activation 姿态:无 dispatch endpoint 的
 * route 直调 service)。模型配置导出/导入 route(/api/v1/settings-transfer/models)用它
 * 走 exportModelConfigs / importModelConfigs —— 导出含密钥密文,绝不能过公开 DTO
 * (listModels 把 secret 掩码成 hasSecret),故不走契约 op。
 */
export async function getSettingsService(): Promise<SettingsService> {
  return (await getBundle()).settingsService;
}

/** 仅供可信服务端故障边界写入已授权的结构化诊断；浏览器无此端口。 */
export async function getObservabilityCollector(){return (await getBundle()).observability;}
export async function setObservabilityConnectivity(online:boolean){(await getBundle()).observabilityHost.setConnectivity(online);}

export async function getReportingLocal() {
  return (await getBundle()).reportingLocal;
}

/**
 * [T-136 切片 a] platform-account service,bound to the same pglite store。
 * `resolveRequestContext` 用它对 x-account-id header 做属主硬校验(gate BLOCKER-1):
 * getAccount(ctx, accountId) 在 ctx.userId 域内查号,不属主 / 不存在 → OwnershipError,
 * 调用侧据此把 accountId 降级为 null(防伪造 header 越权穿透 per-account repo 门)。
 * 与 getIdentityService 同款「无 dispatch endpoint 的 route 直调服务」逃生口。
 */
export async function getPlatformAccountService(): Promise<PlatformAccountService> {
  return (await getBundle()).platformAccountService;
}

/**
 * item B — resolve the request user's absolute media root. The blob route
 * (/api/v1/blob/[...key]) has no dispatch endpoint, so it resolves ctx from the
 * session cookie and calls this to learn WHERE on disk to read/write bytes — the
 * same root the local-fs adapter minted the upload URL against. Bound to the same
 * pglite store as the composite transport.
 */
export async function getStorageRootForRequest(
  ctx: RequestContext,
): Promise<string> {
  const { settingsService } = await getBundle();
  return settingsService.resolveStorageRoot(ctx);
}

/**
 * T-004 ChatBox — the /api/chat route's runtime (aiService + resolveModelSpec + bound
 * CreativeContext readers), bound to the same pglite store as the composite transport.
 * The route streams via the Vercel AI SDK (not the RPC envelope), so it resolves ctx from
 * the session cookie and assembles + persists a turn through this — never the db client
 * directly (SPEC §22). Mirrors getStorageRootForRequest's escape hatch for endpoint-less routes.
 */
export async function getChatRuntime(): Promise<ChatRuntime> {
  return (await getBundle()).chatRuntime;
}

/**
 * [T-055d] Finder / 本地文件 route 的运行时(assetId→storageKey / projectId→目录),
 * 与 getStorageRootForRequest 同款 escape hatch 模式。
 */
export async function getLocalFileRuntime(): Promise<
  PersistenceBundle["localFileRuntime"]
> {
  return (await getBundle()).localFileRuntime;
}

/** T-1009：已登记任务产物的只读预览，复用公共归属和版本校验服务。 */
export async function getWorkbenchPreviewRuntime(): Promise<PersistenceBundle["workbenchPreviewRuntime"]> {
  return (await getBundle()).workbenchPreviewRuntime;
}

/** T-1009：按原 operationId 触发持久对账，不创建新工具调用。 */
export async function getWorkbenchArtifactRecoveryRuntime(): Promise<PersistenceBundle["workbenchArtifactRecoveryRuntime"]> {
  return (await getBundle()).workbenchArtifactRecoveryRuntime;
}

/** T-703：待确认执行产物的只读临时预览，采纳/丢弃后 service 自动返回 404。 */
export async function getExecutionPreviewRuntime(): Promise<
  PersistenceBundle["executionPreviewRuntime"]
> {
  return (await getBundle()).executionPreviewRuntime;
}

/**
 * [T-093] 知识库 AI 搜索运行时(/api/knowledge/search 消费),与 getChatRuntime 同款
 * escape hatch:embedding 走 model-config capability "knowledge.search.embed"(用户可配,
 * 只认专配行,不回退 default 聊天模型);未配 → 纯关键词诚实降级。
 */
export async function getKnowledgeSearchRuntime(): Promise<
  PersistenceBundle["knowledgeSearchRuntime"]
> {
  return (await getBundle()).knowledgeSearchRuntime;
}

/**
 * [T-217a] Web Session Vault 运行时(/api/web-session 消费),与 getLocalFileRuntime 同款
 * escape hatch:登录态保管库无 DB 层(sidecar 浏览器 + `.auth/web/` 文件系统,per-machine 全局),
 * 故不走 dispatch 契约 transport,由专用 route 直调本 runtime。
 */
export async function getWebSessionRuntime(): Promise<
  PersistenceBundle["webSessionRuntime"]
> {
  return (await getBundle()).webSessionRuntime;
}

// 生产复合transport只分发给已登记的真实服务；未实现操作明确拒绝。
// Used by BOTH the server pages (contract-client.server) and the /api/v1 route,
// so server reads and island writes share one pglite store — island mutations
// persist and a router.refresh() reflects them.
const observedApplicationTransport=createApplicationTransport(getBundle);
export const compositeTransport:Transport=withPageReadInvalidation({
  async request(endpoint,input,ctx,controls){
    const exclude=endpoint.id.startsWith("settings.logReporting.")||endpoint.id.startsWith("observability.");
    const start=performance.now();
    if(!exclude&&endpoint.method!=="GET"){
      (await getBundle()).observabilityHost.pause();
    }
    try{
      const result=await (endpoint.id==='accounts.wechatNavigation.diagnose'?observedApplicationTransport.request(endpoint,input,ctx,controls):observedApplicationTransport.request(endpoint,input,ctx));
      if(ctx&&!exclude)void getBundle().then(bundle=>bundle.observability.recordOutcome(ctx,{eventId:crypto.randomUUID(),operationId:endpoint.id,measurement:"request",result:"success",occurredAt:new Date().toISOString(),executionSeconds:(performance.now()-start)/1000})).catch(()=>{});
      return result;
    }catch(error){
      if(ctx&&!exclude)void getBundle().then(bundle=>bundle.observability.recordOutcome(ctx,{eventId:crypto.randomUUID(),operationId:endpoint.id,measurement:"request",result:"failed",occurredAt:new Date().toISOString(),executionSeconds:(performance.now()-start)/1000})).catch(()=>{});
      throw error;
    }
  },
});

// Test hook: drop the pglite singleton so each test starts from a fresh seed.
export function __resetPersistenceForTests(): void {
  void globalForPersistence.__creatorosStopExecutionWorker?.().catch(()=>{});
  globalForPersistence.__creatorosStopExecutionWorker=undefined;
  globalForPersistence.__creatorosPersistence = undefined;
}

export async function getBrowserTaskAuthorizationRuntime(): Promise<PersistenceBundle["browserTaskAuthorizationRuntime"]> {
  return (await getBundle()).browserTaskAuthorizationRuntime;
}

/** 仅用于桌面升级，账号和任务信息不会离开服务进程。 */
export async function hasUpdateBlockingTasks(): Promise<boolean> {
  return (await getBundle()).hasUpdateBlockingTasks();
}

/** 仅展示缓存读取提交版本；业务服务和 AI 不使用展示快照。 */
export async function readPageRevision(): Promise<string> {
  return (await getBundle()).readPageRevision();
}

export async function getProjectListMetricFacts(ctx: RequestContext, projectIds: readonly string[]) {
  return (await getBundle()).projectListMetricFacts(ctx, projectIds);
}

/** 项目列表封面仅经账号隔离的批量业务读取；失败由页面回退占位。 */
export async function getProjectListCoverIds(ctx: RequestContext, projectIds: readonly string[]): Promise<Record<string, string | null>> {
  return (await getBundle()).projectListCoverIds(ctx, projectIds);
}

export async function getAccountGroupService():Promise<AccountGroupService>{return (await getBundle()).accountGroupService;}

export async function getWorkspaceBlobService(){return (await getBundle()).workspaceBlobService;}

/** 同一个backend端口复核CLI缓存，frontend不复制账号/成员判断。 */
export async function getWechatNavigationDiagnosis(){return (await getBundle()).wechatNavigationDiagnosis;}
