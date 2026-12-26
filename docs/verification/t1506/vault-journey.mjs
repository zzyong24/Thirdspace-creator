import assert from "node:assert/strict";

// 只使用本轮隔离服务为每个视口准备的空目录，不登录网站，不启动任何其他浏览器。
export async function verify({
  p,
  origin,
  size,
  viewports,
  until,
  go,
  click,
  capture,
}) {
  const domain = (width) => `demo${width}.example.org`;
  const current = domain(size.width);
  const rows = viewports
    .slice(viewports.indexOf(size))
    .map((v) => domain(v.width))
    .sort();
  const panel = "[data-slot=web-session-vault]";
  const toggle = "[data-slot=web-session-list-toggle]";
  const row = `[data-slot="web-session-row"][data-domain="${current}"]`;
  await p.cdp("Network.enable", { maxPostDataSize: 4096 });
  await p.events();
  async function waitRows(expected) {
    await until(
      ({ expected, panel }) => {
        const vault = document.querySelector(panel);
        if (!vault?.offsetWidth) return false;
        if (!expected.length)
          return vault.innerText.includes("还没有登录任何网站");
        const actual = [
          ...vault.querySelectorAll("[data-slot=web-session-row]"),
        ]
          .map((el) => el.dataset.domain)
          .sort();
        return JSON.stringify(actual) === JSON.stringify(expected);
      },
      { expected, panel },
    );
  }
  const open = async () => {
    await go("/settings?highlight=web-session-vault");
    await until(
      (selector) => document.querySelector(selector)?.offsetWidth > 0,
      panel,
    );
  };
  await open();
  await waitRows(rows);
  await click(toggle);
  await until((s) => document.querySelector(s)?.offsetWidth > 0, row);
  const label = await p.evaluate(
    (s) => document.querySelector(s + " span")?.innerText,
    row,
  );
  assert.equal(label, current);
  await capture("list", "本机网站列表", [
    label,
    await p.evaluate((s) => document.querySelector(s)?.innerText, toggle),
  ]);
  const button = row + " [data-slot=web-session-remove]";
  await click(button);
  await until(
    (d) =>
      document
        .querySelector("[data-slot=web-session-feedback]")
        ?.innerText.includes("已移除 " + d),
    current,
  );
  const remaining = rows.filter((d) => d !== current);
  await waitRows(remaining);
  await capture("remove", "单站移除回执", [
    await p.evaluate(
      () =>
        document.querySelector("[data-slot=web-session-feedback]").innerText,
    ),
  ]);
  await open();
  await waitRows(remaining);
  const labelAfter = remaining.length
    ? await p.evaluate((s) => document.querySelector(s).innerText, toggle)
    : await p.evaluate(
        (s) => document.querySelector(s + " p").innerText,
        panel,
      );
  const actions = (await p.events()).flatMap((event) => {
    const req = event.params?.request;
    if (
      event.method !== "Network.requestWillBeSent" ||
      req?.url !== origin + "/api/web-session" ||
      !req.postData
    )
      return [];
    return [JSON.parse(req.postData).action];
  });
  assert(actions.filter((x) => x === "list").length >= 2, "未观察到刷新回读");
  assert.deepEqual(
    actions.filter((x) => x !== "list"),
    ["remove"],
  );
  await capture("reload", "刷新后回读", [labelAfter]);
}
