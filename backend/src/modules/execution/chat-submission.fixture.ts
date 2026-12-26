import { createAiService, type ServiceDeps } from "../ai/ai.service";

/** 通过正式服务创建对话和用户消息。提交夹具不得代替用户采纳或发布候选。 */
export function createChatFixtureService(deps: Pick<ServiceDeps, "db" | "now" | "nextId">) {
  const unexpectedWrite = async (): Promise<never> => {
    throw new Error("提交对话不应触发业务写入");
  };
  return createAiService({
    ...deps,
    artifacts: { createVersion: unexpectedWrite },
    knowledge: { createKnowledge: unexpectedWrite },
    candidate: { createFromAIResult: unexpectedWrite, enrichCard: unexpectedWrite },
    learnings: { createLearning: unexpectedWrite },
    publishing: { createPublicationFromDraft: unexpectedWrite },
    materialLinks: { link: unexpectedWrite },
    positioning: { upsertProfile: unexpectedWrite, createStatementVersion: unexpectedWrite },
    calibration: { createDraftPrediction: unexpectedWrite },
  });
}
