import assert from "node:assert/strict";

// 在无凭据的真实页面验证准备和恢复操作。模型首段和最终消息另由 click-round.mjs 验证。
export async function verify({ p, origin, until, go, click, capture }) {
  await p.cdp("Network.enable", { maxPostDataSize: 4096 });
  await p.events();
  const prompt = "[data-slot=prompt-input]";
  const badge = "[data-slot=assistant-engine-status]";
  const history = "[data-slot=ai-copilot-history]";
  const text = (selector) =>
    p.evaluate((s) => document.querySelector(s)?.innerText?.trim(), selector);
  async function ready() {
    await until(
      ({ prompt, badge }) => {
        const field = document.querySelector(prompt);
        const submit = document.querySelector("[data-slot=submit-button]");
        const rect = field?.getBoundingClientRect();
        const send = submit?.getBoundingClientRect();
        return (
          !document.querySelector("[data-slot=route-loading]") &&
          field &&
          !field.disabled &&
          rect.width > 0 &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          send?.width > 0 &&
          send.right <= innerWidth &&
          send.bottom <= innerHeight &&
          document.querySelector(badge)?.innerText.includes("模型设置")
        );
      },
      { prompt, badge },
    );
  }
  await go("/intelligence");
  await until(() => document.querySelector('[aria-label="打开 AI 助手"]'));
  await click('[aria-label="打开 AI 助手"]');
  await ready();
  await capture("engine", "模型未配置提示", [await text(badge)]);
  const draft = "帮我整理选题";
  await p.fill(prompt, draft);
  await click(history);
  const empty = "[data-slot=copilot-history-empty]";
  await until((s) => document.querySelector(s)?.offsetWidth > 0, empty);
  const title = await text(empty);
  await click(history);
  await until(
    ({ prompt, draft, empty }) =>
      !document.querySelector(empty) &&
      document.querySelector(prompt)?.value === draft,
    { prompt, draft, empty },
  );
  await ready();
  await capture("draft", "打开历史后草稿保留", [
    title,
    await p.evaluate((s) => document.querySelector(s).value, prompt),
  ]);
  await p.fill(prompt, "");
  await p.keyboard.press("Escape");
  await until(() => !document.querySelector("[data-slot=overlay-panel]"));
  await go("/positioning?copilot=open&surface=positioning");
  await ready();
  const start =
    '[data-slot="positioning-conversation-start"] [data-mode="scratch"]';
  await until((s) => document.querySelector(s + ":enabled"), start);
  await click(start);
  await until(
    (s) => document.querySelector(s)?.value.includes("我想完全从零开始定位"),
    prompt,
  );
  await ready();
  await capture("positioning", "定位预填", [
    await p.evaluate((s) => document.querySelector(s).value, prompt),
    await text(badge),
  ]);
  const sent = (await p.events()).filter(
    (e) =>
      e.method === "Network.requestWillBeSent" &&
      e.params?.request?.url === origin + "/api/chat" &&
      e.params.request.method === "POST",
  );
  assert.equal(sent.length, 0, "只有显式发送才能发起会话");
  await p.fill(prompt, "");
  await p.keyboard.press("Escape");
}
