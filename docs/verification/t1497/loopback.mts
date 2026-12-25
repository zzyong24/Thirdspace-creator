/** 仅用于独立进程。锁定版 app-server 使用空 HOME 和本地 Responses 服务。 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  executionRouteV2Schema,
  modelRouteCatalog,
} from "../../../contract/src/internal/execution-worker.ts";

const identity = {
  protocolKind: "codex-app-server",
  runtimeVersion: "0.159.3",
  requestedModel: "gpt-5.4",
};
export const codexSpec = { engine: "codex", ...identity };
export const codexAssembly = {
  executionEngine: "codex",
  chatModelMode: "text",
  executionRoute: executionRouteV2Schema.parse({
    schemaVersion: 2,
    orchestrator: {
      engine: "codex",
      source: "preference",
      protocolKind: identity.protocolKind,
      runtimeVersion: identity.runtimeVersion,
    },
    selectionRevision: 1,
    catalogVersion: 1,
    rootRouteDigest: "sha256:" + "1".repeat(64),
    routes: Object.fromEntries(
      modelRouteCatalog.map(({ family, ...def }) => [
        def.routeKey,
        def.routeKey === "text:copilot.assist"
          ? { ...def, source: "codex", readiness: "configured", identity }
          : {
              ...def,
              source:
                family === "image"
                  ? "self"
                  : family === "audio"
                    ? "local"
                    : family === "video" || family === "embed"
                      ? "official"
                      : "codex",
              readiness: "unavailable",
              reasonCode: "NO_OTHER_MODEL",
            },
      ]),
    ),
  }),
};
export async function isolate(port: number) {
  const home = await mkdtemp(join(tmpdir(), "creatoros-1497-codex-"));
  Object.assign(process.env, {
    HOME: home,
    CODEX_HOME: home,
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
  });
  await writeFile(
    join(home, "config.toml"),
    `model_provider="loopback"
model="gpt-5.4"
[model_providers.loopback]
name="CreatorOS Loopback"
base_url="http://127.0.0.1:${port}/v1"
wire_api="responses"
requires_openai_auth=false
request_max_retries=0
stream_max_retries=0
`,
  );
  // Windows 上 Codex 退出后可能还在释放 SQLite WAL 句柄。只等待本次临时
  // 目录的文件系统操作，达到上限仍抛错，不重跑对话或模型请求。
  return () =>
    rm(home, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 8 : 0,
      retryDelay: 125,
    });
}
export function respond(res, text: string, finish: () => void) {
  const id = "resp_" + Date.now(),
    item = {
      type: "message",
      role: "assistant",
      id: "msg_" + id,
      phase: "final_answer",
      content: [],
    };
  const emit = (type, data) =>
    res.write(
      "event: " +
        type +
        "\ndata: " +
        JSON.stringify({ type, ...data }) +
        "\n\n",
    );
  emit("response.created", {
    response: { id, status: "in_progress", output: [] },
  });
  emit("response.output_item.added", { output_index: 0, item });
  emit("response.output_text.delta", {
    item_id: item.id,
    output_index: 0,
    content_index: 0,
    delta: text,
  });
  setTimeout(() => {
    finish();
    const done = {
      ...item,
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    emit("response.output_item.done", { output_index: 0, item: done });
    emit("response.completed", {
      response: {
        id,
        status: "completed",
        output: [done],
        usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
      },
    });
    res.end();
  }, 550);
}
