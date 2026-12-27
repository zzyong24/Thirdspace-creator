import type { z } from "zod";
import { chatToolProviderName, type chatWorkerInputSchema, type externalTaskToolDefinitionSchema } from "@creatoros/contract/execution-worker";
import { buildForcedToolInstruction, buildForcedToolSequenceInstruction } from "../runtime/chat/chat-loop-policy";

type Action = Pick<z.infer<typeof chatWorkerInputSchema>, "forcedTool" | "forcedToolSequence" | "tools">;
type ListedTool = Pick<z.infer<typeof externalTaskToolDefinitionSchema>, "name" | "version">;
type Directory = { native: ReadonlyMap<string, ListedTool | null> } | { mcp: readonly ListedTool[] };

/** 复用本轮的真实注册表。原生动态工具按供应商名称反查，MCP 以宿主原名注册。 */
export function appendExternalChatAction(prompt: string, input: Action, directory: Directory): string {
  const sequence = input.forcedToolSequence?.length ? input.forcedToolSequence : undefined;
  if (!sequence && !input.forcedTool) return prompt;

  const names: string[] = [];
  for (const name of sequence ?? [input.forcedTool!]) {
    const frozen = input.tools.find(tool => tool.name === name);
    const actual = "native" in directory ? chatToolProviderName(name) : name;
    const listed = "native" in directory
      ? directory.native.get(actual)
      : directory.mcp.find(tool => tool.name === name);
    if (!frozen || !listed || listed.name !== name || listed.version !== frozen.version) {
      // 目录在冻结后可能缩减。不能用残缺顺序、旧回执或同名编码代替本轮授权。
      return prompt + "\n\n本轮指定操作缺少必要工具。不要跳过前置步骤或换工具代办，请如实说明指定操作未完成。";
    }
    names.push(actual);
  }
  const instruction = sequence
    ? buildForcedToolSequenceInstruction(names)
    : buildForcedToolInstruction(names[0]!);
  return prompt + "\n\n" + instruction;
}
