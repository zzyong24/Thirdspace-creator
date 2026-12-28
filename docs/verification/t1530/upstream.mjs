/**
 * T-1530 仅供隔离桌面验收。调用方绑定回环端口、管理服务和测试目录。
 * 独立 CODEX_HOME/config.toml 中的 PORT 替换为本次端口。
 *
 * model_provider="loopback"
 * model="gpt-5.4"
 * [model_providers.loopback]
 * name="Local Test"
 * base_url="http://127.0.0.1:PORT/v1"
 * wire_api="responses"
 * requires_openai_auth=false
 * request_max_retries=0
 * stream_max_retries=0
 */
import { randomUUID } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";

// 当前随包 Codex 0.159.3 的 model/list 默认项。产品按能力快照冻结它，
// 配置文件刻意使用另一项，避免把 config.toml 的偏好误当成本轮请求身份。
const models = { pi: "local-retry-fixture", codex: "gpt-6.1-sol" };
const bearer = /^Bearer [0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const answer = "48 除以 6 等于 8，每组分到 8 条素材。";
const maxBytes = 8 * 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= maxBytes) chunks.push(chunk);
  }
  if (bytes > maxBytes) throw Error("oversize");
  const encoding = req.headers["content-encoding"]?.toLowerCase() ?? "identity";
  let data = Buffer.concat(chunks);
  if (encoding === "zstd") data = zstdDecompressSync(data, { maxOutputLength: maxBytes });
  else if (encoding !== "identity") throw Error("encoding");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
}

// 仅检查最后一条用户消息，避免系统提示、工具定义和历史回复误计为本轮。
function userText(messages) {
  if (typeof messages === "string") return messages;
  const content = Array.isArray(messages) && messages.findLast(m => m?.role === "user")?.content;
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map(part => part?.text ?? "").join("") : "";
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(body));
}

// 两种协议均在同一轮事件循环写出整段正文，仅把结束帧延后 100ms。
function stream(res, engine, text, done) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
  const id = randomUUID();
  let finish;
  if (engine === "pi") {
    const chunk = (delta, finish_reason, usage) => "data: " + JSON.stringify({
      id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: models.pi,
      choices: [{ index: 0, delta, finish_reason }], usage,
    }) + "\n\n";
    res.write(chunk({ role: "assistant", content: text }, null));
    finish = () => res.end(chunk({}, "stop", { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 }) + "data: [DONE]\n\n");
  } else {
    const item = { type: "message", role: "assistant", id: "msg_" + id, phase: "final_answer", content: [] };
    const event = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    const response = { id: "resp_" + id, model: models.codex };
    event("response.created", { response: { ...response, status: "in_progress", output: [] } });
    event("response.output_item.added", { output_index: 0, item });
    event("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: text });
    finish = () => {
      const output = { ...item, status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
      event("response.output_item.done", { output_index: 0, item: output });
      event("response.completed", { response: { ...response, status: "completed", output: [output],
        usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } } });
      res.end();
    };
  }
  const timer = setTimeout(finish, 100);
  res.once("close", () => {
    clearTimeout(timer);
    done(res.writableFinished);
  });
}

export function createUpstream(emit) {
  const state = { pi: 0, codex: 0, errors: [], background: 0, rows: [] };
  let resumed = false;
  function error(code) {
    state.errors.push(code);
    emit("upstream-error", { code });
  }
  function background(kind) {
    state.background++;
    emit("upstream-background", { kind, receivedAt: Date.now() });
  }
  async function handle(req, res) {
    const receivedAt = Date.now();
    // 以请求头到达为准。点击继续时，提前发出的请求可能仍在上传正文。
    const resumedAtArrival = resumed;
    const path = req.url.split("?", 1)[0];
    if (!path.startsWith("/v1/")) return false;
    const engine = path === "/v1/chat/completions" ? "pi" : path === "/v1/responses" ? "codex" : null;
    if (!engine || req.method !== "POST") {
      req.resume();
      if (path === "/v1/models" && req.method === "GET") {
        background("models");
        return json(res, 200, { object: "list", data: Object.values(models).map(id => ({ id, object: "model" })) });
      }
      background("other");
      return res.writeHead(404).end();
    }
    let body;
    try {
      body = await readBody(req);
    } catch {
      error(engine + "_invalid_body");
      if (!res.destroyed) json(res, 400, { error: { message: "invalid_body" } });
      return;
    }
    const text = userText(engine === "pi" ? body?.messages : body?.input);
    const match = text.match(/第(\d+)轮。把 48 条素材平均分给 6 组，每组分到几条？/);
    if (!match) {
      background(engine);
      if (text === "连接测试。请只回复 OK。" && body.stream === true) return stream(res, engine, "OK", () => {});
      return json(res, 400, { error: { message: "unrelated_request" } });
    }
    const round = /^[1-7]$/.test(match[1]) ? Number(match[1]) : 0;
    const attempt = ++state[engine];
    const retryAfter = engine === "pi" ? [3, 1, 1][attempt - 1] ?? 0 : 0;
    let violation;
    if (body.model !== models[engine]) violation = "wrong_model";
    else if (body.stream !== true) violation = "not_streaming";
    else if (engine === "pi" && !bearer.test(req.headers.authorization ?? "")) violation = "invalid_bearer";
    else if (engine === "pi" && round !== Math.max(1, attempt - 3)) violation = "wrong_round";
    else if (engine === "pi" && attempt === 4 && !resumedAtArrival) violation = "before_resume";
    else if (engine === "pi" && attempt > 7) violation = "too_many";
    else if (engine === "codex" && (state.pi !== 7 || round !== attempt + 4 || attempt > 3)) violation = "wrong_round";
    const status = violation ? 400 : retryAfter ? 429 : 200;
    const row = { engine, round, attempt, status, receivedAt, firstAt: Date.now(), retryAfter: status === 429 ? retryAfter : 0,
      model: body.model === models[engine] ? models[engine] : null };
    state.rows.push(row);
    if (violation) {
      error(engine + "_" + violation);
      json(res, status, { error: { message: "fixture_rejected" } });
    } else if (status === 429) {
      json(res, status, { error: { type: "rate_limit_error", code: "rate_limit_exceeded", message: "local-rate-probe" } },
        { "retry-after": String(retryAfter) });
    } else {
      stream(res, engine, answer, finished => {
        if (!finished) return error(engine + "_interrupted");
        row.doneAt = Date.now();
        emit("upstream-done", { engine, round, attempt, doneAt: row.doneAt });
      });
    }
    if (status !== 200) row.doneAt = Date.now();
    emit("upstream", { ...row });
  }
  return { handle, probe: () => structuredClone(state), resume: () => { resumed = true; } };
}
