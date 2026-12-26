import { describe, it, expect, vi } from "vitest";
import type { ExclusiveBrowserSession } from "@creatoros/ai-worker/browser/shared-read-browser-session";
import {
  parseWorkList,
  parseSelfIdentity,
  parseCreatorProfileIdentity,
  parseDetail,
  toMetricRecords,
  deriveWorkTitle,
  parseCommentList,
  ingestComments,
  fetchDouyinComments,
  fetchDouyinCommentsForWorks,
  fetchDouyinMetrics,
  fetchDouyinIdentity,
  fetchDouyinUserPosts,
  loginDouyin,
  locatePlaywrightCli,
  launchWithBrowser,
  DouyinNotLoggedInError,
  DouyinFavoritesBrowserLockedError,
  DouyinFavoritesCaptchaError,
  DouyinFavoritesInvalidResponseError,
  DouyinFavoritesNetworkError,
  DouyinFavoritesSessionExpiredError,
  DouyinNoValidResponseError,
  DouyinResponseShapeChangedError,
  parseDouyinVideoUrl,
  extractDouyinShareUrl,
  resolveDouyinShareTarget,
  parseDouyinSharedItem,
  streamAudioFromVideo,
  DouyinAudioFetchError,
  fetchDouyinWorkListExport,
  gotoWithRetry,
  isXlsxBytes,
  DouyinExportError,
  type DouyinDetail,
  type CommentRecord,
  type CommentIngestPorts,
} from "./douyin-cdp";
// [T-232] 额度截断即停:撞冷却 → 立即停剩余作品,带回部分结果。
import {
  DouyinCooldownActiveError,
  type DouyinChannelGate,
} from "./douyin-request-gateway";

// 真实 work_list XHR 形状的 fixture(对齐 cheat-on-content 抓到的字段)。

describe("[T-567/T-571] 抖音重新登录以页面内服务端会话为准", () => {
  function makeLoginContext(probes: Array<"active" | "expired" | "unknown">) {
    const calls = {
      goto: 0,
      gotoUrls: [] as string[],
      cookieUrls: [] as string[],
      probe: 0,
      probeUrls: [] as string[],
      /** 每次向抖音确认会话时处在第几秒（按 waitForTimeout 次数计）。 */
      probeTicks: [] as number[],
      ticks: 0,
      authDirs: [] as string[],
      clearCookies: 0,
      close: 0,
    };
    let hasCookie = true;
    let session = "original";
    let scannedAfterClear = false;
    const page = {
      async goto(url: string) {
        calls.goto += 1;
        calls.gotoUrls.push(url);
      },
      async evaluate(_fn: unknown, url: string) {
        calls.probeUrls.push(url);
        calls.probeTicks.push(calls.ticks);
        const result = probes[calls.probe] ?? probes.at(-1) ?? "unknown";
        calls.probe += 1;
        return result === "active"
          ? { statusCode: 0, statusMessage: "" }
          : result === "expired"
            ? { statusCode: 8, statusMessage: "登录已失效" }
            // 成功解析但服务端未确认会话。网络或 JSON 异常由页面探针返回 null。
            : { statusCode: null, statusMessage: "" };
      },
      async waitForTimeout() {
        calls.ticks += 1;
        if (!hasCookie && calls.clearCookies > 0 && !scannedAfterClear) {
          // 模拟用户在二维码出现后完成扫码，浏览器写入新 sessionid。
          hasCookie = true;
          scannedAfterClear = true;
        }
      },
    };
    const context = {
      pages: () => [page],
      async newPage() {
        return page;
      },
      async cookies(url: string) {
        calls.cookieUrls.push(url);
        return hasCookie ? [{ name: "sessionid", value: session }] : [];
      },
      async clearCookies() {
        calls.clearCookies += 1;
        hasCookie = false;
      },
      request: {
        async get() {
          // 普通抖音登录页与收藏接口同源；登录成功判定必须消费页面内 fetch 的结果。
          // BrowserContext.request 脱离页面反爬环境时可能只有未知响应，不能再作为唯一证据。
          return {
            async json() {
              return {};
            },
          };
        },
      },
      async close() {
        calls.close += 1;
      },
    };
    type OpenContext = NonNullable<
      NonNullable<Parameters<typeof loginDouyin>[1]>["openContext"]
    >;
    const openContext: OpenContext = async (authDir) => {
      calls.authDirs.push(authDir);
      return context as unknown as ExclusiveBrowserSession;
    };
    return { calls, openContext, context, page, scan: () => { session = "scanned"; } };
  }

  it("[T-1506] 首次导航失败先恢复页面，不在失败页探测或清除旧会话", async () => {
    const { calls, openContext, page } = makeLoginContext(["active"]);
    const navigate = vi.spyOn(page, "goto").mockRejectedValueOnce(new Error("net::ERR_TIMED_OUT"));

    await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).resolves.toBe(true);
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(calls).toMatchObject({ probe: 1, clearCookies: 0, close: 1 });
  });

  it("[T-1506] 初始导航用尽原有等待预算后不重置预算或继续重试", async () => {
    const { calls, openContext, page } = makeLoginContext(["active"]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const navigate = vi.spyOn(page, "goto").mockImplementationOnce(async () => {
      clock.mockReturnValue(120_000);
      throw new Error("导航超时");
    });
    try {
      await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).rejects.toThrow("导航超时");
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(calls).toMatchObject({ ticks: 0, probe: 0, clearCookies: 0, close: 1 });
    } finally {
      clock.mockRestore();
    }
  });

  it("[T-1506] 临时异常恢复后仍可为未确认的旧会话重新出码", async () => {
    const { calls, openContext, page } = makeLoginContext(["unknown", "active"]);
    vi.spyOn(page, "evaluate").mockRejectedValueOnce(new Error("暂时不可用"));

    await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).resolves.toBe(true);
    expect(calls).toMatchObject({ goto: 2, clearCookies: 1, probeTicks: [3, 4], close: 1 });
  });

  it("[T-1506] 探针执行异常后按原间隔恢复，不清 Cookie 或重开二维码", async () => {
    const { calls, openContext, page } = makeLoginContext(["active"]);
    vi.spyOn(page, "evaluate").mockRejectedValueOnce(new Error("context unavailable"));

    await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).resolves.toBe(true);
    expect(calls).toMatchObject({ goto: 1, clearCookies: 0, probeTicks: [3], close: 1 });
  });

  it.each(["到期", "主动取消"])("[T-1506] 扫码探针挂起时%s只关闭一次，迟到结果不得清 Cookie", async mode => {
    vi.useFakeTimers();
    const { calls, openContext, page } = makeLoginContext(["active"]);
    const controller = new AbortController();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(page, "evaluate").mockImplementationOnce(async () => {
      await held;
      return { statusCode: 8, statusMessage: "登录已失效" };
    });
    const settled = vi.fn();
    const login = loginDouyin({
      authDir: "/fake/.auth", timeoutSec: 1, signal: mode === "主动取消" ? controller.signal : undefined,
    }, { openContext }).then(settled, settled);
    try {
      // timeoutSec 仍受 LED-053 的 120 秒下限保护。
      await vi.advanceTimersByTimeAsync(119_999);
      expect(calls.close).toBe(0);
      if (mode === "主动取消") controller.abort();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledWith(mode === "主动取消" ? controller.signal.reason : false);
      expect(calls.close).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toMatchObject({ goto: 1, clearCookies: 0, ticks: 0, close: 1 });
    } finally {
      release();
      await login;
      vi.useRealTimers();
    }
  });

  it("[T-1506] 多次慢探针共用扫码总时限，截止后的成功不能确认登录", async () => {
    vi.useFakeTimers();
    const { calls, openContext, page } = makeLoginContext(["active"]);
    const probe = vi.spyOn(page, "evaluate")
      .mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 115_000); throw new Error("响应中断"); })
      .mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 5_000);
        return { statusCode: 0, statusMessage: "" };
      });
    try {
      await expect(loginDouyin({ authDir: "/fake/.auth", timeoutSec: 120 }, {openContext})).resolves.toBe(false);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(calls).toMatchObject({ goto: 1, clearCookies: 0, close: 1 });
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("[T-1506] 会话已确认但归还窗口期间取消，仍等待关闭回执并优先返回取消", async () => {
    const { openContext, context } = makeLoginContext(["active"]);
    const controller = new AbortController();
    const close = vi.spyOn(context, "close").mockImplementationOnce(async () => { controller.abort(); });
    await expect(loginDouyin({ authDir: "/fake/.auth", signal: controller.signal }, {openContext}))
      .rejects.toMatchObject({name: "AbortError"});
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    [200, "<html>no response body</html>"],
    [429, '{"status_code":8}'],
  ] as const)("[T-1506] 探针收到 %i 异常响应时保留会话", async (status, body) => {
    const { calls, openContext, page } = makeLoginContext(["active"]);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status }));
    try {
      vi.spyOn(page, "evaluate").mockImplementationOnce(async (fn, url) => {
        const probe = fn as (url: string) => ReturnType<typeof page.evaluate>;
        return probe(url);
      });
      await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(calls).toMatchObject({ goto: 1, clearCookies: 0, probeTicks: [3], close: 1 });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("[T-1506] 导航期间已换扫码会话，首次未确认也不清理新会话", async () => {
    const { calls, openContext, page, scan } = makeLoginContext(["unknown", "active"]);
    vi.spyOn(page, "goto").mockImplementationOnce(async () => scan());
    await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).resolves.toBe(true);
    expect(calls).toMatchObject({ clearCookies: 0, probeTicks: [0, 3], close: 1 });
  });

  it.each(["expired", "active"] as const)("[T-1506] 探测中换了扫码会话，丢弃旧 %s 结果", async (old) => {
    const { calls, openContext, page, scan } = makeLoginContext(["active"]);
    vi.spyOn(page, "evaluate").mockImplementationOnce(async () => {
      scan();
      return { statusCode: old === "expired" ? 8 : 0, statusMessage: "" };
    });

    await expect(loginDouyin({ authDir: "/fake/.auth" }, { openContext })).resolves.toBe(true);
    expect(calls).toMatchObject({ goto: 1, clearCookies: 0, probeTicks: [1], close: 1 });
  });

  it("[T-1506] 旧会话失效结果返回时已经取消，不清 Cookie 或重新导航", async () => {
    const { calls, openContext, page } = makeLoginContext(["active"]);
    const controller = new AbortController();
    vi.spyOn(page, "evaluate").mockImplementationOnce(async () => {
      controller.abort();
      return { statusCode: 8, statusMessage: "" };
    });

    await expect(loginDouyin({ authDir: "/fake/.auth", signal: controller.signal }, { openContext }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toMatchObject({ goto: 1, clearCookies: 0, ticks: 0, close: 1 });
  });

  it("[T-1506] 清理明确失效的 Cookie 期间取消，不再导航或等待扫码", async () => {
    const { calls, openContext, context } = makeLoginContext(["expired"]);
    const controller = new AbortController();
    vi.spyOn(context, "clearCookies").mockImplementationOnce(async () => controller.abort());

    await expect(loginDouyin({ authDir: "/fake/.auth", signal: controller.signal }, { openContext }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toMatchObject({ goto: 1, ticks: 0, close: 1 });
  });

  it("已有 Cookie 但服务端拒绝时清掉旧会话，扫码后的新会话被接受才关窗", async () => {
    const { calls, openContext } = makeLoginContext(["expired", "active"]);
    await expect(
      loginDouyin(
        { authDir: "/fake/.auth", timeoutSec: 3 },
        { openContext },
      ),
    ).resolves.toBe(true);
    expect(calls.clearCookies).toBe(1);
    expect(calls.goto).toBe(2);
    expect(calls.gotoUrls).toEqual([
      "https://creator.douyin.com/creator-micro/home",
      "https://creator.douyin.com/creator-micro/home",
    ]);
    // 导航前读一次，两个会话在服务端探测前后各核对一次。
    expect(calls.cookieUrls).toEqual(Array(5).fill("https://creator.douyin.com/creator-micro/home"));
    expect(calls.probeUrls).toEqual([
      "https://creator.douyin.com/aweme/v1/creator/user/info/",
      "https://creator.douyin.com/aweme/v1/creator/user/info/",
    ]);
    expect(calls.probe).toBe(2);
    expect(calls.close).toBe(1);
  });

  it("已有 Cookie 且服务端确认有效时可直接成功，不破坏会话", async () => {
    const { calls, openContext } = makeLoginContext(["active"]);
    await expect(
      loginDouyin(
        { authDir: "/fake/.auth", timeoutSec: 1 },
        { openContext },
      ),
    ).resolves.toBe(true);
    expect(calls.clearCookies).toBe(0);
    expect(calls.goto).toBe(1);
    expect(calls.close).toBe(1);
  });

  it("创作者中心已登录时使用同源页面探针确认，不被脱离页面环境的未知响应误报未登录", async () => {
    const { calls, openContext } = makeLoginContext(["active"]);
    await expect(
      loginDouyin(
        { authDir: "/fake/.auth", timeoutSec: 1 },
        { openContext },
      ),
    ).resolves.toBe(true);
    expect(calls.probe).toBe(1);
    expect(calls.clearCookies).toBe(0);
  });

  it("打开窗口时已有的旧会话得不到确认（如被风控）时也清掉，让页面重新显示二维码", async () => {
    const { calls, openContext } = makeLoginContext(["unknown", "active"]);
    await expect(
      loginDouyin(
        { authDir: "/fake/.auth", timeoutSec: 3 },
        { openContext },
      ),
    ).resolves.toBe(true);
    expect(calls.clearCookies).toBe(1);
    expect(calls.goto).toBe(2);
    expect(calls.probe).toBe(2);
  });

  it("同一会话一直得不到确认时按退避间隔请求，不每秒访问抖音接口", async () => {
    const { calls, openContext } = makeLoginContext(["unknown"]);
    await expect(
      loginDouyin(
        // 单次执行预算有 2 分钟下限（MIN_EXECUTION_TIMEOUT_MS），更小的值也会按 120 秒跑。
        { authDir: "/fake/.auth", timeoutSec: 120 },
        { openContext },
      ),
    ).resolves.toBe(false);
    // 本机 Cookie 每秒读一次；向抖音确认：第 0 秒确认旧会话并清理，第 1 秒确认扫码后的新会话，
    // 之后同一会话按 3、6、12 秒退避，最长 15 秒一次。旧实现每秒确认，这里会是 120 次。
    // 另有导航前和清理前两次本机读取，不额外访问网络。
    expect(calls.cookieUrls).toHaveLength(122);
    expect(calls.probeTicks).toEqual([0, 1, 4, 10, 22, 37, 52, 67, 82, 97, 112]);
    expect(calls.clearCookies).toBe(1);
  });

  it("[T-636] 创作者中心扫码与内容雷达收藏采集复用同一 profile，但各自访问正确域名", async () => {
    const authDir = "/fake/shared-account-profile";
    const login = makeLoginContext(["active"]);
    await expect(
      loginDouyin(
        { authDir, timeoutSec: 1 },
        { openContext: login.openContext },
      ),
    ).resolves.toBe(true);

    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx, calls } = makeCollectsContext({ loggedIn: true });
    const collectAuthDirs: string[] = [];
    await fetchDouyinCollectsFolders(
      { authDir },
      {
        openContext: async (receivedAuthDir) => {
          collectAuthDirs.push(receivedAuthDir);
          return ctx;
        },
      },
    );

    expect(login.calls.authDirs).toEqual([authDir]);
    expect(login.calls.gotoUrls[0]).toBe(
      "https://creator.douyin.com/creator-micro/home",
    );
    expect(collectAuthDirs).toEqual([authDir]);
    expect(calls.cookieUrls).toEqual(["https://www.douyin.com"]);
    expect(calls.urls[0]).toContain(
      "https://www.douyin.com/user/self?showTab=favorite_collection",
    );
  });

  it("用户主动关闭登录窗口时返回未登录，不把 Playwright TargetClosedError 包成 HTTP 400", async () => {
    const calls = { close: 0 };
    const page = {
      async goto() {},
      async waitForTimeout() {
        throw new Error(
          "page.waitForTimeout: Target page, context or browser has been closed",
        );
      },
    };
    const context = {
      pages: () => [page],
      async newPage() {
        return page;
      },
      async cookies() {
        return [];
      },
      async clearCookies() {},
      request: {
        async get() {
          throw new Error("session probe should not run without cookies");
        },
      },
      async close() {
        calls.close += 1;
      },
    };
    type OpenContext = NonNullable<
      NonNullable<Parameters<typeof loginDouyin>[1]>["openContext"]
    >;
    const openContext: OpenContext = async () =>
      context as unknown as ExclusiveBrowserSession;

    await expect(
      loginDouyin(
        { authDir: "/fake/.auth", timeoutSec: 2 },
        { openContext },
      ),
    ).resolves.toBe(false);
    expect(calls.close).toBe(1);
  });
});
const WORK_LIST = {
  aweme_list: [
    {
      aweme_id: "7400000000000000001",
      desc: "为什么你的 Agent 总跑偏",
      create_time: 1717000000,
      video: { duration: 185000 },
      statistics: {
        play_count: 128000,
        digg_count: 5400,
        comment_count: 320,
        share_count: 210,
        collect_count: 1800,
      },
    },
    {
      // 字段缺失 / 字符串数字 → 兜底取 0 / 解析。
      item_id: "7400000000000000002",
      title: "RAG 最小实现",
      statistics: { play_count: "86,000", digg_count: 3100 },
    },
    { desc: "无 id 的脏数据应被丢弃" },
  ],
  has_more: false,
};

describe("[T-482] 抖音分享文本单条建档解析", () => {
  it("从任意分享话术中抽 URL，并安全跟随短链得到 aweme id", async () => {
    expect(
      extractDouyinShareUrl(
        "3.14 复制打开抖音，看看【某博主】 https://v.douyin.com/iFooBar/  测试",
      ),
    ).toBe("https://v.douyin.com/iFooBar/");

    const target = await resolveDouyinShareTarget(
      "复制此链接 https://v.douyin.com/iFooBar/ 打开抖音",
      {
        fetch: async () =>
          new Response(null, {
            status: 302,
            headers: {
              location:
                "https://www.douyin.com/video/7350000000000000000?previous_page=app_code_link",
            },
          }),
      },
    );
    expect(target).toEqual({
      shareUrl: "https://v.douyin.com/iFooBar/",
      resolvedUrl:
        "https://www.douyin.com/video/7350000000000000000?previous_page=app_code_link",
      awemeId: "7350000000000000000",
      canonicalUrl:
        "https://www.douyin.com/video/7350000000000000000",
    });
  });

  it("拒绝非抖音域跳转，不把分享链接变成任意 URL 请求器", async () => {
    await expect(
      resolveDouyinShareTarget("https://v.douyin.com/iUnsafe/", {
        fetch: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:3000/admin" },
          }),
      }),
    ).rejects.toThrow(/非抖音域名/);
  });

  it("detail JSON 解析真实作品、作者和公开指标，缺失计数保持 null", () => {
    const parsed = parseDouyinSharedItem(
      {
        aweme_detail: {
          aweme_id: "7350000000000000000",
          desc: "这是完整作品文案",
          create_time: 1_720_000_000,
          author: {
            sec_uid: "MS4wLjABAAAA-real",
            nickname: "真实博主",
          },
          video: {
            duration: 42_000,
            cover: { url_list: ["https://p.example/cover.jpg"] },
          },
          statistics: {
            digg_count: 1288,
            comment_count: 36,
            collect_count: 208,
          },
        },
      },
      "https://www.douyin.com/video/7350000000000000000",
      "2026-07-23T18:00:00.000Z",
    );
    expect(parsed.item.authorName).toBe("真实博主");
    expect(parsed.item.externalId).toBe("7350000000000000000");
    expect(parsed.item.metrics?.commentCount).toBe(36);
    expect(parsed.item.metrics?.shareCount).toBeNull();
    expect(parsed.item.snapshot?.finalUrl).toBe(
      "https://www.douyin.com/video/7350000000000000000",
    );
  });
});

describe("[T-469] Playwright CLI 确定性定位", () => {
  it.each(["posix", "win32"] as const)("%s 从 cwd 父级的 pnpm 隔离目录找到 cli.js，不依赖 require.resolve", async platform => {
    const pathApi = (await import("node:path"))[platform];
    const root = platform === "win32" ? "D:\\app" : "/app";
    const pnpm = pathApi.join(root, "node_modules", ".pnpm");
    const cli = pathApi.join(pnpm, "playwright@1.60.0", "node_modules", "playwright", "cli.js");
    await expect(
      locatePlaywrightCli(pathApi.join(root, "frontend"), {
        pathApi,
        isFile: async candidate => candidate === cli,
        readDir: async dir => dir === pnpm ? ["playwright@1.60.0"] : [],
      }),
    ).resolves.toBe(cli);
  });

  it("直连与 pnpm 路径都不存在时返回 null，交给调用方报可诊断错误", async () => {
    await expect(
      locatePlaywrightCli("/app/frontend", {
        isFile: async () => false,
        readDir: async () => [],
      }),
    ).resolves.toBeNull();
  });

  it("Windows 少文件 runtime 能从 browser vendor 找到 CLI，不假定存在 node_modules", async () => {
    const runtimeRoot =
      "C:\\Users\\测试用户\\AppData\\Local\\CreatorOS\\runtime-images\\0.2.1-beta.3\\sidecar";
    const cli = `${runtimeRoot}\\layers\\browser\\vendor\\playwright\\cli.js`;
    const { win32 } = await import("node:path");

    await expect(
      locatePlaywrightCli(`${runtimeRoot}\\frontend`, {
        runtimeRoot,
        pathApi: win32,
        isFile: async (candidate) => candidate === cli,
        readDir: async () => [],
      }),
    ).resolves.toBe(cli);
  });
});

describe("[T-734] 桌面端浏览器选择不再被 Playwright CLI 前置阻断", () => {
  it("本机 Chrome 可启动时直接使用，不检查或下载随包 Chromium", async () => {
    const selections: Array<{ channel?: string; executablePath?: string }> = [];
    const resolveBundledExecutable = vi.fn(async () => "C:\\CreatorOS\\chrome.exe");

    await expect(
      launchWithBrowser(
        async (selection) => {
          selections.push(selection);
          return "chrome-ok";
        },
        { desktop: true, resolveBundledExecutable },
      ),
    ).resolves.toBe("chrome-ok");
    expect(selections).toEqual([{ channel: "chrome" }]);
    expect(resolveBundledExecutable).not.toHaveBeenCalled();
  });

  it("本机 Chrome 失败后只回落到已验证的随包 Chromium", async () => {
    const selections: Array<{ channel?: string; executablePath?: string }> = [];
    await expect(
      launchWithBrowser(
        async (selection) => {
          selections.push(selection);
          if (selection.channel === "chrome") throw new Error("Chrome 未安装");
          return "bundled-ok";
        },
        {
          desktop: true,
          resolveBundledExecutable: async () =>
            "C:\\Program Files\\CreatorOS 内置\\chrome.exe",
        },
      ),
    ).resolves.toBe("bundled-ok");
    expect(selections).toEqual([
      { channel: "chrome" },
      { executablePath: "C:\\Program Files\\CreatorOS 内置\\chrome.exe" },
    ]);
  });

  it("正式桌面端两套浏览器均不可用时人话失败，不尝试默认缓存或 CLI", async () => {
    const selections: Array<{ channel?: string; executablePath?: string }> = [];
    await expect(
      launchWithBrowser(
        async (selection) => {
          selections.push(selection);
          throw new Error("Chrome 未安装");
        },
        { desktop: true, resolveBundledExecutable: async () => undefined },
      ),
    ).rejects.toThrow(/本机 Chrome 与 CreatorOS 内置浏览器均不可用.*重新安装.*诊断日志/);
    expect(selections).toEqual([{ channel: "chrome" }]);
  });
});

describe("douyin-cdp 纯函数", () => {
  it("parseWorkList 抽取作品 + 字段兜底 + 丢弃无 id", () => {
    const works = parseWorkList(WORK_LIST);
    expect(works).toHaveLength(2); // 第三条无 id 被丢
    const [a, b] = works;
    expect(a.awemeId).toBe("7400000000000000001");
    expect(a.stats.views).toBe(128000);
    expect(a.stats.favorites).toBe(1800);
    expect(a.durationSec).toBe(185); // 185000ms → 185s
    // 第二条:item_id 兜底 + 字符串 "86,000" → 86000 + 缺失字段 → 0
    expect(b.awemeId).toBe("7400000000000000002");
    expect(b.stats.views).toBe(86000);
    expect(b.stats.comments).toBe(0);
  });

  it("parseWorkList 对空/脏 JSON 容错(返回 [])", () => {
    expect(parseWorkList(null)).toEqual([]);
    expect(parseWorkList({})).toEqual([]);
    expect(parseWorkList({ aweme_list: "not-an-array" })).toEqual([]);
  });

  // [T-136 §D] 从作品列表 XHR 抽登录用户**自己**的身份(登录用户的作品列表,每条作品的
  //   author 就是自己):昵称 + sec_uid(兜底 uid)+ 抖音号(unique_id)。抓不到给 null。
  it("parseSelfIdentity 从作品 author 抽自己身份(nickname/secUid/douyinId)", () => {
    const json = {
      aweme_list: [
        {
          aweme_id: "7400000000000000001",
          desc: "x",
          author: {
            nickname: "月色创作者",
            sec_uid: "MS4wLjABAAAAsecuid1234",
            uid: "98765432100",
            unique_id: "moonlit_creator",
            follower_count: 88888, // [T-214] 总粉丝数
          },
        },
      ],
    };
    const id = parseSelfIdentity(json);
    expect(id).not.toBeNull();
    expect(id!.nickname).toBe("月色创作者");
    expect(id!.secUid).toBe("MS4wLjABAAAAsecuid1234");
    expect(id!.douyinId).toBe("moonlit_creator"); // unique_id 优先(抖音号),兜底 uid
    expect(id!.followerCount).toBe(88888); // [T-214] follower_count 取到
  });

  it("[T-214] parseSelfIdentity 粉丝数:mplatform_followers_count 兜底 / 无字段 → null", () => {
    // follower_count 缺 → 退 mplatform_followers_count。
    const withMplatform = parseSelfIdentity({
      aweme_list: [
        { author: { nickname: "作者A", mplatform_followers_count: 5230 } },
      ],
    });
    expect(withMplatform!.followerCount).toBe(5230);
    // author 完全无粉丝字段 → null(诚实降级,不写 0 冒充)。这条对应真机日志会打
    //   「followerCount=null(author 无粉丝字段,需改主页抓取)」。
    const noFollower = parseSelfIdentity({
      aweme_list: [{ author: { nickname: "作者B", sec_uid: "s" } }],
    });
    expect(noFollower!.followerCount).toBeNull();
  });

  it("parseSelfIdentity 兜底:无 unique_id 用 uid、user 键、sec_user_id", () => {
    const json = {
      aweme_list: [
        {
          user: {
            nickname: "备用作者",
            sec_user_id: "MS4wLjABsecuser",
            uid: "111222333",
          },
        },
      ],
    };
    const id = parseSelfIdentity(json);
    expect(id!.nickname).toBe("备用作者");
    expect(id!.secUid).toBe("MS4wLjABsecuser");
    expect(id!.douyinId).toBe("111222333"); // 无 unique_id → 退化 uid
  });

  it("parseSelfIdentity 无 author / 无 nickname / 脏 JSON → null(诚实降级,不硬造)", () => {
    expect(parseSelfIdentity(null)).toBeNull();
    expect(parseSelfIdentity({})).toBeNull();
    expect(parseSelfIdentity({ aweme_list: [] })).toBeNull();
    // 有作品但无 author 身份字段 → null(不编造)。
    expect(parseSelfIdentity({ aweme_list: [{ aweme_id: "7", desc: "x" }] })).toBeNull();
    // author 存在但 nickname 空 → null(昵称是身份最小充分条件)。
    expect(
      parseSelfIdentity({ aweme_list: [{ author: { sec_uid: "s", nickname: "" } }] }),
    ).toBeNull();
  });

  it("[T-490] parseCreatorProfileIdentity 可从账号资料响应识别零作品账号", () => {
    expect(
      parseCreatorProfileIdentity({
        data: {
          user_info: {
            nickname: "刚注册的空号",
            sec_uid: "MS4wLjABempty",
            unique_id: "empty_creator",
            follower_count: 0,
          },
        },
      }),
    ).toEqual({
      nickname: "刚注册的空号",
      secUid: "MS4wLjABempty",
      douyinId: "empty_creator",
      followerCount: 0,
    });
  });

  it("parseDetail 抽完播/转粉 + 缺字段记 null", () => {
    const d1 = parseDetail(
      { data: { finish_rate: 0.42, fans_increment: 120 } },
      "7400000000000000001",
    );
    expect(d1.finishRate).toBe(0.42);
    expect(d1.followerGain).toBe(120);
    const d2 = parseDetail({}, "x");
    expect(d2.finishRate).toBeNull();
    expect(d2.followerGain).toBeNull();
  });

  it("toMetricRecords 映射成 MetricRecord(键名对齐 seed,detail 可选合并)", () => {
    const works = parseWorkList(WORK_LIST);
    const details = new Map<string, DouyinDetail>([
      [
        "7400000000000000001",
        { awemeId: "7400000000000000001", finishRate: 0.42, followerGain: 120 },
      ],
    ]);
    const records = toMetricRecords(works, details, "2026-06-29T00:00:00.000Z");
    expect(records).toHaveLength(2);
    const r0 = records[0];
    expect(r0.platform).toBe("douyin");
    expect(r0.externalId).toBe("7400000000000000001");
    expect(r0.capturedAt).toBe("2026-06-29T00:00:00.000Z");
    expect(r0.metrics).toMatchObject({
      views: 128000,
      likes: 5400,
      comments: 320,
      shares: 210,
      favorites: 1800,
      finish_rate: 0.42,
      follower_gain: 120,
    });
    // 第二条无 detail → 不含 finish_rate/follower_gain 键。
    expect(records[1].metrics.finish_rate).toBeUndefined();
    expect(records[1].metrics.views).toBe(86000);
  });

  // [T-089] title 取真:官方 title 优先;空则 desc 首行截 40 字;desc 全文另存
  // (→ 项目 brief 存证)。整篇文案不再当标题(旧 bug:desc||title 混用)。
  it("deriveWorkTitle 官方 title 优先,空则 desc 首行截 40(按码点)", () => {
    expect(deriveWorkTitle("RAG 最小实现", "整篇文案\n第二行")).toBe(
      "RAG 最小实现",
    );
    const longFirstLine = "一".repeat(50);
    expect(deriveWorkTitle("", `${longFirstLine}\n第二行`)).toBe(
      "一".repeat(40),
    );
    // emoji(代理对)不被劈半:39 个汉字 + 🎯 = 40 码点整。
    expect(deriveWorkTitle("", `${"字".repeat(39)}🎯多余`)).toBe(
      `${"字".repeat(39)}🎯`,
    );
    expect(deriveWorkTitle("  ", "")).toBe("");
  });

  it("toMetricRecords [T-089] title=短标题、desc=文案全文分离携带", () => {
    const works = parseWorkList({
      aweme_list: [
        {
          aweme_id: "740003",
          // 无官方 title,desc 多行超 40 字 → title 取首行截 40,desc 带全文。
          desc: `${"超长首行".repeat(15)}\n第二行文案`,
          create_time: 1717000000,
        },
        {
          aweme_id: "740004",
          title: "官方短标题",
          desc: "整篇文案全文",
        },
      ],
    });
    const records = toMetricRecords(works, new Map(), "2026-07-03T00:00:00.000Z");
    expect(records[0].title).toBe("超长首行".repeat(10)); // 60 字首行 → 40 字
    expect(records[0].desc).toBe(`${"超长首行".repeat(15)}\n第二行文案`);
    expect(records[1].title).toBe("官方短标题");
    expect(records[1].desc).toBe("整篇文案全文");
  });
});

// 真实创作者中心评论 list XHR 形状的 fixture(对齐 cheat-on-content
// `_normalize_comment_creator`:cid / text / digg_count / create_time / user.nickname)。
const COMMENT_LIST = {
  comments: [
    {
      cid: "7500000000000000001",
      aweme_id: "7400000000000000001",
      text: "这个 Agent 教程太实用了,求一期 RAG 落地",
      digg_count: 42,
      reply_comment_total: 3,
      create_time: 1717001000,
      user: { uid: "u-1", nickname: "小明产品笔记" },
      ip_label: "浙江",
    },
    {
      // 字段缺失 / 别名键(comment_id / content / like_count)→ 兜底解析。
      comment_id: "7500000000000000002",
      item_id: "7400000000000000001",
      content: "第二条评论用 content 字段",
      like_count: 7,
      user_info: { user_id: "u-2", name: "阿强" },
    },
    { cid: "", text: "无 cid 脏数据丢弃" }, // 无 commentId → 丢
    { cid: "7500000000000000003", text: "   " }, // 正文空白 → 丢(rawText 不能空)
  ],
};

describe("parseCommentList 纯函数(评论解析,T-007 D2)", () => {
  it("抽取评论 + 字段兜底 + 丢弃无 id/空正文", () => {
    const comments = parseCommentList(COMMENT_LIST);
    expect(comments).toHaveLength(2); // 后两条脏数据被丢
    const [a, b] = comments;
    expect(a.commentId).toBe("7500000000000000001");
    expect(a.awemeId).toBe("7400000000000000001");
    expect(a.text).toContain("Agent 教程");
    expect(a.likeCount).toBe(42);
    expect(a.replyCount).toBe(3);
    expect(a.createTime).toBe(1717001000);
    expect(a.userId).toBe("u-1");
    expect(a.userName).toBe("小明产品笔记");
    expect(a.ipLabel).toBe("浙江");
    // 第二条:comment_id / content / like_count / user_info 别名键兜底 + 缺失字段 → 0/""
    expect(b.commentId).toBe("7500000000000000002");
    expect(b.text).toBe("第二条评论用 content 字段");
    expect(b.likeCount).toBe(7);
    expect(b.replyCount).toBe(0);
    expect(b.createTime).toBe(0);
    expect(b.userName).toBe("阿强");
    expect(b.ipLabel).toBe("");
  });

  it("defaultAwemeId 兜底(评论体无 aweme_id/item_id 时)", () => {
    const comments = parseCommentList(
      { comments: [{ cid: "c9", text: "无作品 id 的评论" }] },
      "7400000000000000009",
    );
    expect(comments[0].awemeId).toBe("7400000000000000009");
  });

  it("对空/脏 JSON 容错(返回 []),并支持 comment_list / data.comments 键", () => {
    expect(parseCommentList(null)).toEqual([]);
    expect(parseCommentList({})).toEqual([]);
    expect(parseCommentList({ comments: "not-an-array" })).toEqual([]);
    // comment_list 别名键
    expect(
      parseCommentList({ comment_list: [{ cid: "c1", text: "x" }] }),
    ).toHaveLength(1);
    // data.comments 嵌套键
    expect(
      parseCommentList({ data: { comments: [{ cid: "c2", text: "y" }] } }),
    ).toHaveLength(1);
  });
});

// fake CommentIngestPorts:内存模拟 run + ux_ingestion_records_run_key 去重 + 信号写。
// resolveMap(可选):aweme_id → publicationId(命中回填,未命中 null)。省略则不装
// resolvePublicationId port(D2 纯落库口径,publication_id 全留空)。
function makeFakePorts(resolveMap?: Record<string, string | null>) {
  const signals: Array<{
    source: string;
    rawText: string;
    runId: string;
    publicationId: string | null;
    externalId: string | null;
  }> = [];
  const ledger = new Set<string>(); // `${runId}::${recordKey}` = ux 去重锚
  const uniqueByExternal = new Set<string>(); // 模拟 ux_audience_signals_user_source_external(T-065)
  const runs = new Map<string, string>(); // idempotencyKey → runId(建 run 幂等)
  let runSeq = 0;
  const calls = {
    createRun: 0,
    ingestSignal: 0,
    completeRun: 0,
    resolvePublicationId: 0,
  };
  const ports: CommentIngestPorts = {
    async createRun(input) {
      calls.createRun += 1;
      const existing = runs.get(input.idempotencyKey);
      if (existing) return { id: existing }; // 同幂等键取回原 run
      const id = `run-${++runSeq}`;
      runs.set(input.idempotencyKey, id);
      return { id };
    },
    async recordExists(runId, recordKey) {
      return ledger.has(`${runId}::${recordKey}`);
    },
    async markRecordWritten(runId, recordKey) {
      ledger.add(`${runId}::${recordKey}`);
    },
    async ingestSignal(input) {
      calls.ingestSignal += 1;
      // 模拟跨 run 唯一锚(user+source+external_id 部分唯一索引,T-065):
      // 已存在 → onConflictDoNothing,不新写,inserted=false。
      if (input.externalId) {
        const key = `${input.source}::${input.externalId}`;
        if (uniqueByExternal.has(key)) return { inserted: false };
        uniqueByExternal.add(key);
      }
      signals.push({
        source: input.source,
        rawText: input.rawText,
        runId: input.ingestionRunId,
        publicationId: input.publicationId,
        externalId: input.externalId,
      });
      return { inserted: true };
    },
    async completeRun() {
      calls.completeRun += 1;
    },
    // 只有传入 resolveMap 时才装该 port(否则保持 D2 纯落库口径)。
    ...(resolveMap
      ? {
          async resolvePublicationId(awemeId: string) {
            calls.resolvePublicationId += 1;
            return resolveMap[awemeId] ?? null;
          },
        }
      : {}),
  };
  return { ports, signals, calls };
}

const CMT_FIXTURE: CommentRecord[] = [
  {
    commentId: "c-1",
    awemeId: "7400",
    text: "求 RAG 落地教程",
    likeCount: 42,
    replyCount: 3,
    createTime: 1717001000,
    userId: "u-1",
    userName: "小明",
    ipLabel: "浙江",
  },
  {
    commentId: "c-2",
    awemeId: "7400",
    text: "这条能变现吗",
    likeCount: 7,
    replyCount: 0,
    createTime: 1717002000,
    userId: "u-2",
    userName: "阿强",
    ipLabel: "",
  },
];

describe("ingestComments 落库 helper(fake ports,T-007 D2)", () => {
  it("建 run → 逐条评论写 audience_signal(source=comment) → completeRun", async () => {
    const { ports, signals, calls } = makeFakePorts();
    const res = await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(res.received).toBe(2);
    expect(res.written).toBe(2);
    expect(res.skipped).toBe(0);
    expect(signals).toHaveLength(2);
    // C-4:每条信号 source=comment 且带真 run id。
    expect(signals.every((s) => s.source === "comment")).toBe(true);
    expect(signals.every((s) => s.runId === res.runId)).toBe(true);
    expect(signals[0].rawText).toBe("求 RAG 落地教程");
    expect(calls.completeRun).toBe(1);
  });

  it("幂等:同评论(同 run 幂等键)跑两次只写一次(record_key 去重锚)", async () => {
    const { ports, signals } = makeFakePorts();
    const deps = {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    };
    const first = await ingestComments("7400", CMT_FIXTURE, deps);
    expect(first.written).toBe(2);
    // 第二次同源同刻 → 取回同一 run,record_key 全命中 → 全跳过,不重复写信号。
    const second = await ingestComments("7400", CMT_FIXTURE, deps);
    expect(second.runId).toBe(first.runId); // 同一 run(建 run 幂等)
    expect(second.written).toBe(0);
    expect(second.skipped).toBe(2);
    expect(signals).toHaveLength(2); // 总信号数仍为 2,未翻倍
  });

  it("部分重复:混入 1 条新评论 → 只写新的那条", async () => {
    const { ports, signals } = makeFakePorts();
    const deps = {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    };
    await ingestComments("7400", CMT_FIXTURE, deps);
    const withNew: CommentRecord[] = [
      ...CMT_FIXTURE,
      { ...CMT_FIXTURE[0], commentId: "c-3", text: "全新评论" },
    ];
    const res = await ingestComments("7400", withNew, deps);
    expect(res.written).toBe(1); // 只有 c-3 是新的
    expect(res.skipped).toBe(2); // c-1 / c-2 命中已写
    expect(signals).toHaveLength(3); // 累计 3 条(2 原 + 1 新)
    expect(signals[2].rawText).toBe("全新评论");
  });
});

describe("ingestComments 跨 run 幂等(external_id 锚,T-065)", () => {
  it("换 capturedAt(新 run)重采同 cid → 第二次全 skipped,信号不翻倍", async () => {
    const { ports, signals } = makeFakePorts();
    const first = await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(first.written).toBe(2);
    // 旧 bug 复现路径:每次采集 capturedAt 变 → 新 run → run 内 record_key 锚失效。
    // 现在 external_id 跨 run 唯一 → 第二次 inserted=false 全跳过。
    const second = await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-07-01T00:00:00.000Z",
    });
    expect(second.runId).not.toBe(first.runId); // 确实是新 run
    expect(second.written).toBe(0);
    expect(second.skipped).toBe(2);
    expect(signals).toHaveLength(2); // 库内仍 2 条,未翻倍
    // 信号带评论粒度幂等锚(cid 路径)。
    expect(signals[0].externalId).toBe("douyin:comment:c-1");
  });

  it("同一全局评论列表被多个作品导航重复拦到(item_id 过滤失效)→ 只落一次", async () => {
    const { ports, signals } = makeFakePorts({ "7400": "pub-A", "7500": "pub-B" });
    // 作品 A 采到全局列表(含 c-1/c-2)。
    await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    // 作品 B 导航同一评论管理页,又拦到同一份列表 → 全部 skipped,不产生 B 归属的重复行。
    const res = await ingestComments("7500", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:01.000Z",
    });
    expect(res.written).toBe(0);
    expect(res.skipped).toBe(2);
    expect(signals).toHaveLength(2);
  });
});

describe("ingestComments 按 aweme_id 回填 publication_id(T-030 D6,F3)", () => {
  it("命中 imported 作品 publication → 每条信号带 publication_id(一次解析复用整批)", async () => {
    // aweme_id=7400 → publication pub-P(模拟 publications.externalId=aweme_id 命中)。
    const { ports, signals, calls } = makeFakePorts({ "7400": "pub-P" });
    const res = await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(res.written).toBe(2);
    expect(signals).toHaveLength(2);
    // 两条评论都回填同一 publication_id。
    expect(signals.every((s) => s.publicationId === "pub-P")).toBe(true);
    // 一次解析复用整批(按 aweme 而非按评论 resolve)。
    expect(calls.resolvePublicationId).toBe(1);
  });

  it("评论带自己的 aweme_id(≠目标作品)→ 按评论自身 aweme 归属(T-065 修 73 作品误归属)", async () => {
    // 目标作品 7400,但列表混入别的作品(7500)的评论(item_id 过滤失效的真实形态)。
    const mixed: CommentRecord[] = [
      CMT_FIXTURE[0], // awemeId=7400
      { ...CMT_FIXTURE[1], commentId: "c-9", awemeId: "7500" },
    ];
    const { ports, signals, calls } = makeFakePorts({
      "7400": "pub-A",
      "7500": "pub-B",
    });
    await ingestComments("7400", mixed, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    // 各归各的 publication,不再整批按目标 awemeId 一刀切。
    expect(signals.map((s) => s.publicationId)).toEqual(["pub-A", "pub-B"]);
    // 按 aweme 缓存解析(2 个不同 aweme → 2 次)。
    expect(calls.resolvePublicationId).toBe(2);
  });

  it("无匹配作品(未导入/未发布)→ publication_id 空,评论仍落库,不报错(F3)", async () => {
    // resolveMap 无该 aweme → 返回 null。评论照常写,只是不绑作品。
    const { ports, signals, calls } = makeFakePorts({ "9999": "pub-Q" });
    const res = await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(res.written).toBe(2); // 落库不受影响
    expect(signals.every((s) => s.publicationId === null)).toBe(true);
    expect(calls.resolvePublicationId).toBe(1);
  });

  it("未装 resolvePublicationId port(D2 纯落库口径)→ publication_id 全空,向后兼容", async () => {
    const { ports, signals, calls } = makeFakePorts(); // 不传 resolveMap
    const res = await ingestComments("7400", CMT_FIXTURE, {
      ports,
      externalSourceId: "src-douyin",
      capturedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(res.written).toBe(2);
    expect(signals.every((s) => s.publicationId === null)).toBe(true);
    expect(calls.resolvePublicationId).toBe(0); // port 未装 → 不调用
  });
});

// —— 逐字稿取音频通路(T-030-D2,SPEC §5.2)——
// 真实 iesdouyin 分享页把视频信息挂在 `window._ROUTER_DATA = {...}</script>`。这里喂一段
// canned HTML(结构对齐 skill fetch_metadata 抽取的 loaderData → item_list[0] → play_addr),
// 断言 parseDouyinVideoUrl 抽出 playUrl 且已 playwm→play 去水印。纯函数,不走网络/不跑 ffmpeg。

function routerDataHtml(inner: unknown): string {
  return (
    "<!doctype html><html><head></head><body>" +
    `<script>window._ROUTER_DATA = ${JSON.stringify(inner)}</script>` +
    "</body></html>"
  );
}

describe("parseDouyinVideoUrl 纯函数(iesdouyin 取直链,T-030-D2)", () => {
  it("抽 play_addr 直链并 playwm→play 去水印 + 带封面", () => {
    const html = routerDataHtml({
      loaderData: {
        "video_(id)/page": {
          videoInfoRes: {
            item_list: [
              {
                aweme_id: "7400000000000000001",
                desc: "上下文工程",
                video: {
                  play_addr: {
                    url_list: [
                      "https://v3.douyinvod.com/xxx/?a=1&playwm=1&ratio=720p",
                    ],
                  },
                  cover: {
                    url_list: ["https://p3.douyinpic.com/cover.jpeg"],
                  },
                },
              },
            ],
          },
        },
      },
    });
    const out = parseDouyinVideoUrl(html);
    // 去水印:playwm → play(不留 playwm 子串)。
    expect(out.playUrl).toContain("play=1"); // "playwm=1" → "play=1"
    expect(out.playUrl).not.toContain("playwm");
    expect(out.playUrl.startsWith("https://")).toBe(true);
    expect(out.coverUrl).toBe("https://p3.douyinpic.com/cover.jpeg");
  });

  it("play_addr 为空时回退 download_addr", () => {
    const html = routerDataHtml({
      loaderData: {
        "video_(id)/page": {
          videoInfoRes: {
            item_list: [
              {
                video: {
                  play_addr: { url_list: [] },
                  download_addr: {
                    url_list: ["https://v3.douyinvod.com/dl/?playwm=2"],
                  },
                },
              },
            ],
          },
        },
      },
    });
    const out = parseDouyinVideoUrl(html);
    expect(out.playUrl).toContain("play=2");
    expect(out.playUrl).not.toContain("playwm");
    expect(out.coverUrl).toBeUndefined();
  });

  it("[T-610] 分享页把完整 CDN URL 装进 video_id 时先解包再交给 ffmpeg", () => {
    const cdn =
      "https://sf11-cdn-tos.douyinstatic.com/obj/tos-cn-ve-2774/audio-source";
    const html = routerDataHtml({
      loaderData: {
        "video_(id)/page": {
          videoInfoRes: {
            item_list: [
              {
                video: {
                  play_addr: {
                    url_list: [
                      `https://aweme.snssdk.com/aweme/v1/play/?video_id=${cdn}&ratio=720p&line=0`,
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    });
    expect(parseDouyinVideoUrl(html).playUrl).toBe(cdn);
  });

  it("无 _ROUTER_DATA / item_list 空 → 抛 DouyinAudioFetchError", () => {
    expect(() => parseDouyinVideoUrl("<html>no router data</html>")).toThrow(
      DouyinAudioFetchError,
    );
    const emptyHtml = routerDataHtml({
      loaderData: { "video_(id)/page": { videoInfoRes: { item_list: [] } } },
    });
    expect(() => parseDouyinVideoUrl(emptyHtml)).toThrow(DouyinAudioFetchError);
  });
});

// —— streamAudioFromVideo 的 ffmpeg 路径解析(T-326 RT-H09)——
// fake spawn + fake 解析器,不跑真 ffmpeg:①未注 ffmpegPath → 用注入 resolveFfmpeg 的结果
// 当 spawn 命令;②解析链抛错(全 miss)→ 归一成 DouyinAudioFetchError(信息保留安装引导,
// runner 标该 aweme 失败时用户能看到怎么修),且绝不 spawn。
describe("streamAudioFromVideo —— ffmpeg 路径解析链(fake spawn,RT-H09)", () => {
  /** fake ffmpeg 进程:stdin→stdout 不模拟,直接吐 bytes 后 close(0)。 */
  const makeFakeSpawn = (onCmd: (cmd: string) => void) => (cmd: string) => {
    onCmd(cmd);
    const handlers: Record<string, ((arg: unknown) => void)[]> = {};
    queueMicrotask(() => {
      for (const cb of handlers["stdout:data"] || []) cb(new Uint8Array([7]));
      for (const cb of handlers["close"] || []) cb(0 as never);
    });
    return {
      stdout: {
        on: (ev: string, cb: (c: Uint8Array) => void) => {
          (handlers[`stdout:${ev}`] ||= []).push(cb as never);
        },
      },
      stderr: { on: () => {} },
      on: (ev: string, cb: (arg: unknown) => void) => {
        (handlers[ev] ||= []).push(cb);
      },
    } as never;
  };

  it("未注 ffmpegPath → 用注入 resolveFfmpeg 的结果当 spawn 命令", async () => {
    let capturedCmd = "";
    const out = await streamAudioFromVideo("https://cdn.example/play", {
      spawn: makeFakeSpawn((cmd) => {
        capturedCmd = cmd;
      }),
      resolveFfmpeg: () => "/bundled/bin/ffmpeg",
    });
    expect(capturedCmd).toBe("/bundled/bin/ffmpeg");
    expect(Array.from(out)).toEqual([7]);
  });

  it("显式 ffmpegPath 短路解析链(resolveFfmpeg 不被调)", async () => {
    let resolved = false;
    let capturedCmd = "";
    await streamAudioFromVideo("https://cdn.example/play", {
      spawn: makeFakeSpawn((cmd) => {
        capturedCmd = cmd;
      }),
      ffmpegPath: "/explicit/ffmpeg",
      resolveFfmpeg: () => {
        resolved = true;
        return "/should/not/be/used";
      },
    });
    expect(capturedCmd).toBe("/explicit/ffmpeg");
    expect(resolved).toBe(false);
  });

  it("解析链全 miss → DouyinAudioFetchError(保留安装/配置引导),且不 spawn", async () => {
    let spawned = false;
    const p = streamAudioFromVideo("https://cdn.example/play", {
      spawn: () => {
        spawned = true;
        throw new Error("不该走到 spawn");
      },
      resolveFfmpeg: () => {
        throw new Error(
          "未找到 ffmpeg(转录/抽音频必需)。请安装 ffmpeg(brew install ffmpeg),或设置环境变量 CREATOROS_FFMPEG_PATH",
        );
      },
    });
    await expect(p).rejects.toBeInstanceOf(DouyinAudioFetchError);
    await expect(
      streamAudioFromVideo("https://cdn.example/play", {
        spawn: () => {
          throw new Error("不该走到 spawn");
        },
        resolveFfmpeg: () => {
          throw new Error("未找到 ffmpeg…CREATOROS_FFMPEG_PATH");
        },
      }),
    ).rejects.toThrow(/streamAudioFromVideo: 未找到 ffmpeg/);
    expect(spawned).toBe(false);
  });
});

// —— 多作品复用单 context 抓评论(T-033b:72作品×独立浏览器 → 单 context 循环)——
// fake context/page:openContext 只应被调 1 次、close 1 次,循环内逐 awemeId 在同一 page 上
// 导航(goto)并触发一次评论 list XHR(response handler),parseCommentList 解析。断言不碰真抖音。

type FakeResponse = { url(): string; json(): Promise<unknown> };
type FakeResponseHandler = (resp: FakeResponse) => void;

/**
 * 建 fake context 工厂 + page:
 *  - 记录 openContext / close 调用次数(断言开一次、关一次);
 *  - page.goto 从 url 的 item_id 取出当前 awemeId → 触发一次评论 list XHR(命中
 *    COMMENT_LIST_HINTS 的 `/aweme/v1/web/comment/list/`),payload 每作品一条评论(cid/text
 *    按 aweme 派生),供 scrapeCommentsForWork 的 response handler 解析;
 *  - page.off 摘监听(模拟真 Page.off,验证逐作品清理监听不复用旧 handler);
 *  - loggedIn=false 时 cookies 返空 → 触发 DouyinNotLoggedInError。
 */
function makeFakeCommentContext(loggedIn: boolean,options:{payload?:unknown;noResponse?:boolean;invalidJson?:boolean;pendingJson?:boolean;responses?:Array<{url?:string;payload:unknown}>;responseQuery?:string}={}) {
  const calls = { openContext: 0, close: 0, goto: 0 };
  const gotoUrls: string[] = [];
  let handlers: FakeResponseHandler[] = [];
  let responseIndex=0,currentAweme='';
  const emitNext=()=>{
    const next=options.responses?.[responseIndex++];if(!next)return;
    const resp:FakeResponse={url:()=>next.url??`https://x/aweme/v1/web/comment/list/?item_id=${currentAweme}`,json:async()=>next.payload};
    for(const h of handlers)h(resp);
  };

  const page = {
    on(_event: "response", cb: FakeResponseHandler) {
      handlers.push(cb);
    },
    off(_event: "response", cb: FakeResponseHandler) {
      handlers = handlers.filter((h) => h !== cb);
    },
    async goto(url: string) {
      calls.goto += 1;
      gotoUrls.push(url);
      // 从 ?item_id=<aweme> 取当前作品 id(评论管理页每作品 item_id 过滤)。
      const m = /item_id=([^&]+)/.exec(url);
      const aweme = m ? decodeURIComponent(m[1]!) : "";
      currentAweme=aweme;responseIndex=0;
      if(options.responses){emitNext();return;}
      // 触发一次评论 list XHR(命中 hint),payload 每作品一条评论(cid/text 按 aweme 派生)。
      const payload = {
        comments: [
          {
            cid: `cmt-${aweme}`,
            aweme_id: aweme,
            text: `评论-${aweme}`,
            digg_count: 1,
          },
        ],
      };
      const resp: FakeResponse = {
        url: () => `https://x/aweme/v1/web/comment/list/?count=20&${options.responseQuery??`item_id=${aweme}`}`,
        json: () => options.pendingJson?new Promise<unknown>(()=>{}):options.invalidJson?Promise.reject(new Error('PRIVATE_COOKIE_OR_BODY')):Promise.resolve(options.payload??payload),
      };
      // 只喂给当前注册的 handler(off 后旧 handler 不在册 → 不会被重复喂)。
      if(!options.noResponse)for (const h of handlers) h(resp);
      return undefined;
    },
    async waitForTimeout() {
      // 立即 resolve;让 response handler 里的 async 解析(microtask)在此 await 时结算。
      return undefined;
    },
    async evaluate() {
      emitNext();
      return undefined as unknown;
    },
    mouse: {
      async wheel() {
        return undefined;
      },
    },
  };

  const ctx = {
    pages() {
      return [page];
    },
    async newPage() {
      return page;
    },
    async cookies(_url: string) {
      return loggedIn ? [{ name: "sessionid" }] : [];
    },
    async close() {
      calls.close += 1;
    },
  };

  // 注入的 openContext 签名(从 fetchDouyinCommentsForWorks 第 3 参数 deps 提取,含内部
  // CommentCapableContext 返回类型;内部类型不导出,故经此提取拿到精确形状)。
  type InjectedOpenContext = NonNullable<
    Parameters<typeof fetchDouyinCommentsForWorks>[2]
  >["openContext"];
  type InjectedContext = Awaited<ReturnType<NonNullable<InjectedOpenContext>>>;

  const openContext: NonNullable<InjectedOpenContext> = async (
    _authDir,
    _headless,
  ) => {
    calls.openContext += 1;
    return ctx as unknown as InjectedContext;
  };

  return { calls, gotoUrls, openContext };
}

it('历史错误响应不压制后续明确分页结束，保留错误计数',async()=>{
 const f=makeFakeCommentContext(true,{responses:[{payload:{status_code:8,comments:[]}},{payload:{status_code:0,comments:[],has_more:0}}]});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]).toMatchObject({complete:true,diagnostics:{matchedResponses:2,invalidResponses:1,validResponses:1,reason:'pagination_exhausted'}});
});

it('has_more=1 的空页即便连续稳定也不能确认为读完',async()=>{
 const f=makeFakeCommentContext(true,{payload:{status_code:0,comments:[],has_more:1}});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]).toMatchObject({complete:false,diagnostics:{validResponses:1,reason:'more_pages_pending'}});
});

it('复用页面迟到A响应不可default归属B，也不作为B的完成证据',async()=>{
 const f=makeFakeCommentContext(true,{responseQuery:'item_id=A',payload:{status_code:0,comments:[{cid:'a-comment',text:'A的评论'}],has_more:0}});
 const result=await fetchDouyinCommentsForWorks(['A','B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]?.records[0]?.awemeId).toBe('A');
 expect(result.works[1]).toMatchObject({complete:false,records:[],diagnostics:{validResponses:0,parsedComments:0,ignoredResponses:1,reason:'response_identity_unverified'}});
});

it('无请求作品ID且空列表不可证明当前作品完成',async()=>{
 const f=makeFakeCommentContext(true,{responseQuery:'count=20',payload:{status_code:0,comments:[],has_more:0}});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]).toMatchObject({complete:false,diagnostics:{validResponses:0,reason:'response_identity_unverified'}});
});

it('后页成功不能清除前页尚未恢复的失败',async()=>{
 const url=(cursor:number)=>`https://x/aweme/v1/web/comment/list/?item_id=B&cursor=${cursor}`;
 const f=makeFakeCommentContext(true,{responses:[{url:url(0),payload:{status_code:8,comments:[]}},{url:url(20),payload:{status_code:0,comments:[],has_more:0}}]});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]).toMatchObject({complete:false,diagnostics:{invalidResponses:1,validResponses:1,reason:'invalid_response'}});
});

it.each([false,true])('已验证首屏后的混合归属页必须同页恢复，恢复=%s',async(recover)=>{
 const url=(cursor:number)=>`https://x/aweme/v1/web/comment/list/?item_id=B&cursor=${cursor}`;
 const own={cid:'b20',aweme_id:'B',text:'own'};
 const f=makeFakeCommentContext(true,{responses:[
  {url:url(0),payload:{status_code:0,comments:[{cid:'b0',aweme_id:'B',text:'first'}]}},
  {url:url(20),payload:{status_code:0,comments:[own,{cid:'a20',aweme_id:'A',text:'foreign'}],has_more:1}},
  ...(recover?[{url:url(20),payload:{status_code:0,comments:[own],has_more:0}}]:[]),
 ]});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:5},{openContext:f.openContext});
 expect(result.works[0]?.records.map(record=>record.commentId)).toEqual(['b0','b20']);
 expect(result.works[0]).toMatchObject({complete:recover,diagnostics:{ignoredResponses:1,reason:recover?'pagination_exhausted':'response_identity_unverified'}});
});

it('请求无作品ID时保留记录明确归属的数据，冲突或无归属记录不补猜',async()=>{
 const f=makeFakeCommentContext(true,{responseQuery:'count=20',payload:{status_code:0,comments:[
  {cid:'own',aweme_id:'B',text:'自己的'},
  {cid:'foreign',aweme_id:'A',text:'其他作品'},
  {cid:'conflict',aweme_id:'B',item_id:'A',text:'冲突'},
  {cid:'unknown',text:'无作品ID'},
 ],has_more:0}});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]?.records.map(record=>record.commentId)).toEqual(['own']);
 expect(result.works[0]).toMatchObject({complete:false,diagnostics:{validResponses:0,parsedComments:1,reason:'response_identity_unverified'}});
});

it('请求无作品ID但每条记录明确属于当前作品时仍保留合法结果',async()=>{
 const f=makeFakeCommentContext(true,{responseQuery:'count=20',payload:{status_code:0,comments:[{cid:'own',aweme_id:'B',text:'自己的'}],has_more:0}});
 const result=await fetchDouyinCommentsForWorks(['B'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]).toMatchObject({complete:true,records:[{awemeId:'B',commentId:'own'}],diagnostics:{validResponses:1,reason:'pagination_exhausted'}});
});

it('A的迟到JSON及旧请求response都不能污染B，新handler仍可接受B自己的成功响应',async()=>{
 let handlers:FakeResponseHandler[]=[];
 let resolveA!:(payload:unknown)=>void;
 const delayedA=new Promise<unknown>(resolve=>{resolveA=resolve;});
 const aResponse={url:()=> 'https://x/aweme/v1/web/comment/list/?item_id=A',json:()=>delayedA};
 const page={on:(_event:string,h:FakeResponseHandler)=>{handlers.push(h);},off:(_event:string,h:FakeResponseHandler)=>{handlers=handlers.filter(item=>item!==h);},
  goto:async(url:string)=>{
   if(new URL(url).searchParams.get('item_id')==='A'){for(const h of handlers)h(aResponse);return;}
   resolveA({status_code:0,comments:[{cid:'A-comment',text:'A'}],has_more:0});
   await Promise.resolve();
   for(const h of handlers)h(aResponse);
   await Promise.resolve();
   for(const h of handlers)h({url:()=> 'https://x/aweme/v1/web/comment/list/?aweme_id=B',json:async()=>({status_code:0,comments:[{cid:'B-comment',text:'B'}],has_more:0})});
  },waitForTimeout:async()=>{},evaluate:async<R>()=>undefined as R,mouse:{wheel:async()=>{}}};
 const close=vi.fn(async()=>{});
 const result=await fetchDouyinCommentsForWorks(['A','B'],{authDir:'/fake/.auth',maxPages:4},{openContext:async()=>({pages:()=>[page],newPage:async()=>page,cookies:async()=>[{name:'sessionid'}],close})});
 expect(result.works[0]).toMatchObject({complete:false,records:[],diagnostics:{reason:'response_pending'}});
 expect(result.works[1]).toMatchObject({complete:true,records:[{awemeId:'B',commentId:'B-comment'}],diagnostics:{matchedResponses:2,ignoredResponses:1,validResponses:1,parsedComments:1,reason:'pagination_exhausted'}});
 expect(handlers).toHaveLength(0);expect(close).toHaveBeenCalledOnce();
});

it("评论翻页上限不能冒充读完；稳定结束才返回complete",async()=>{
 const short=makeFakeCommentContext(true);
 const limited=await fetchDouyinCommentsForWorks(["7401"],{authDir:"/fake/.auth",maxPages:1},{openContext:short.openContext});
 expect(limited.works[0]?.complete).toBe(false);expect(limited.works[0]?.records).toHaveLength(1);
 const full=makeFakeCommentContext(true);
 const completed=await fetchDouyinCommentsForWorks(["7401"],{authDir:"/fake/.auth",maxPages:4},{openContext:full.openContext});
 expect(completed.works[0]?.complete).toBe(true);
});

it.each([
 {options:{noResponse:true},complete:false,reason:'no_matching_response',matchedResponses:0,validResponses:0,invalidResponses:0,parsedComments:0,pendingResponses:0},
 {options:{payload:{status_code:0,comments:[]}},complete:true,reason:'stable_end',matchedResponses:1,validResponses:1,invalidResponses:0,parsedComments:0,pendingResponses:0},
 {options:{payload:{status_code:8,comments:[],message:'PRIVATE_COOKIE_OR_BODY'}},complete:false,reason:'no_valid_response',matchedResponses:1,validResponses:0,invalidResponses:1,parsedComments:0,pendingResponses:0},
 {options:{payload:{status_code:0,message:'PRIVATE_COOKIE_OR_BODY'}},complete:false,reason:'no_valid_response',matchedResponses:1,validResponses:0,invalidResponses:1,parsedComments:0,pendingResponses:0},
 {options:{invalidJson:true},complete:false,reason:'no_valid_response',matchedResponses:1,validResponses:0,invalidResponses:1,parsedComments:0,pendingResponses:0},
 {options:{pendingJson:true},complete:false,reason:'response_pending',matchedResponses:1,validResponses:0,invalidResponses:0,parsedComments:0,pendingResponses:1},
 {options:{payload:{comments:[{cid:'broken',text:''}]}},complete:false,reason:'unparseable_records',matchedResponses:1,validResponses:1,invalidResponses:0,parsedComments:0,pendingResponses:0},
])('评论读取诊断 $reason：区分完整空结果与未确认响应',async({options,complete,reason,...counts})=>{
 const f=makeFakeCommentContext(true,options);
 const result=await fetchDouyinCommentsForWorks(['7401'],{authDir:'/fake/.auth',maxPages:4},{openContext:f.openContext});
 expect(result.works[0]).toMatchObject({complete,diagnostics:{...counts,reason}});
 expect(JSON.stringify(result.works[0]?.diagnostics)).not.toContain('PRIVATE_COOKIE_OR_BODY');
 expect(f.calls).toMatchObject({openContext:1,close:1,goto:1});
});

it('评论解析与翻页上限诊断逐作品独立，保留已经取得的正文',async()=>{
 const f=makeFakeCommentContext(true);
 const result=await fetchDouyinCommentsForWorks(['7401','7402'],{authDir:'/fake/.auth',maxPages:1},{openContext:f.openContext});
 for(const work of result.works){
  expect(work).toMatchObject({complete:false,diagnostics:{matchedResponses:1,validResponses:1,parsedComments:1,reason:'page_limit'}});
  expect(work.records).toHaveLength(1);expect(work.records[0]?.awemeId).toBe(work.awemeId);
 }
 expect(f.calls).toMatchObject({openContext:1,close:1,goto:2});
});

describe("fetchDouyinCommentsForWorks 复用单 context 跨作品(T-033b)", () => {
  it("openContext 开一次 → 循环 N 作品各 parse → close 一次", async () => {
    const { calls, gotoUrls, openContext } = makeFakeCommentContext(true);
    const awemeIds = ["7401", "7402", "7403"];
    const onWorkComplete = vi.fn(async () => undefined);
    const batch = await fetchDouyinCommentsForWorks(
      awemeIds,
      { authDir: "/fake/.auth", maxPages: 1 },
      { openContext, onWorkComplete },
    );
    // 核心断言:整批只开一次浏览器、只关一次(取代 N 作品 × 独立浏览器)。
    expect(calls.openContext).toBe(1);
    expect(calls.close).toBe(1);
    // 每作品各导航一次(同一 context/page,goto 换页)。
    expect(calls.goto).toBe(awemeIds.length);
    // T-041:评论页 URL 从旧 content/comment-manage 改到 interactive/comment(旧的被重定向到 upload)。
    expect(gotoUrls.every((u) => u.includes("interactive/comment"))).toBe(true);
    // [T-232] 全量完成 → 不截断。
    expect(batch.truncated).toBe(false);
    expect(batch.cooldownRemainMs).toBe(0);
    // 逐作品 parse 出各自评论(按 aweme 派生的 cid/text,证明用对了每作品的 item_id)。
    const results = batch.works;
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.awemeId)).toEqual(awemeIds);
    for (const { awemeId, records } of results) {
      expect(records).toHaveLength(1);
      expect(records[0].commentId).toBe(`cmt-${awemeId}`);
      expect(records[0].awemeId).toBe(awemeId);
      expect(records[0].text).toBe(`评论-${awemeId}`);
    }
    expect(onWorkComplete).toHaveBeenCalledTimes(3);
    expect(onWorkComplete).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ awemeId: "7401" }),
      { processed: 1, total: 3 },
    );
    expect(onWorkComplete).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ awemeId: "7403" }),
      { processed: 3, total: 3 },
    );
  });

  it("空作品列表 → 仍开一次做登录校验、关一次,返回空", async () => {
    const { calls, openContext } = makeFakeCommentContext(true);
    const batch = await fetchDouyinCommentsForWorks(
      [],
      { authDir: "/fake/.auth" },
      { openContext },
    );
    expect(batch.works).toEqual([]);
    expect(batch.truncated).toBe(false);
    expect(calls.openContext).toBe(1);
    expect(calls.close).toBe(1);
    expect(calls.goto).toBe(0); // 无作品 → 不导航
  });

  it("未登录 → 一次性抛 DouyinNotLoggedInError(不是每作品抛),仍 close 一次", async () => {
    const { calls, openContext } = makeFakeCommentContext(false);
    await expect(
      fetchDouyinCommentsForWorks(
        ["7401", "7402"],
        { authDir: "/fake/.auth" },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
    expect(calls.openContext).toBe(1);
    expect(calls.close).toBe(1); // finally 仍关一次
    expect(calls.goto).toBe(0); // 登录校验先于任何作品导航 → 未抓任何作品
  });

  // [T-232] 额度截断即停:第 3 个作品的作品级 acquire 撞 DouyinCooldownActiveError →
  // 立即停止剩余作品(不逐个白撞),返回已抓到的 2 个作品 + truncated=true + 剩余冷却。
  it("[T-232] 撞限流冷却 → 立即停剩余作品,返回部分结果 + truncated", async () => {
    const { calls, openContext } = makeFakeCommentContext(true);
    let acquires = 0;
    const gateway: DouyinChannelGate = {
      async acquire() {
        acquires += 1;
        // maxPages=0 → 无翻页级 acquire,只剩作品级:第 3 个作品撞冷却。
        if (acquires >= 3) {
          throw new DouyinCooldownActiveError("creator-center", 960_000);
        }
      },
      report() {
        /* no-op */
      },
    };
    const batch = await fetchDouyinCommentsForWorks(
      ["7401", "7402", "7403", "7404"],
      { authDir: "/fake/.auth", maxPages: 0 },
      { openContext, gateway },
    );
    expect(batch.truncated).toBe(true);
    expect(batch.cooldownRemainMs).toBe(960_000);
    // 前 2 个采到;第 3 个撞冷却记未采;第 4 个**没再去撞**(acquire 恰 3 次,立即停)。
    expect(batch.works.map((w) => w.awemeId)).toEqual(["7401", "7402"]);
    expect(acquires).toBe(3);
    expect(calls.goto).toBe(2); // 撞冷却发生在 acquire,第 3 个作品未导航
    expect(calls.close).toBe(1); // finally 仍关一次
  });
});

describe("fetchDouyinComments 单作品复用注入 openContext(T-033b)", () => {
  it("单作品:openContext 一次 + goto 一次 + close 一次,parse 出该作品评论", async () => {
    const { calls, gotoUrls, openContext } = makeFakeCommentContext(true);
    const records = await fetchDouyinComments(
      { awemeId: "7409", authDir: "/fake/.auth", maxPages: 1 },
      { openContext },
    );
    expect(calls.openContext).toBe(1);
    expect(calls.close).toBe(1);
    expect(calls.goto).toBe(1);
    expect(gotoUrls[0]).toContain("item_id=7409");
    expect(records).toHaveLength(1);
    expect(records[0].commentId).toBe("cmt-7409");
  });
});

// ---------------------------------------------------------------------------
// [T-177 增量化] 采集 early-break —— 用 fake 多页分页响应,验证:
//   ① 评论:有 watermark 时某页评论全 ≤ watermark(全已抓过)→ 提前停翻页(1 轮滚动,不滚到 staleRounds);
//   ② 评论:无 watermark(首次)→ 退化为原全量滚动(滚到连续 3 轮无新评论 staleRounds);
//   ③ 作品:传 knownAwemeIds 且首屏作品全已知 → 提前停翻页(0 轮滚动,不受 has_more=true 影响)。
// fake 每轮 mouse.wheel 吐下一页,记 wheel 次数当"翻页深度"标尺。
// ---------------------------------------------------------------------------

type FakeComment = {
  cid: string;
  aweme_id?: string;
  text?: string;
  digg_count?: number;
};

/**
 * 建一个"多页评论"fake context:goto 吐第 0 页(首屏),之后**每次 mouse.wheel 吐下一页**
 * (pages[wheelCalls]);翻完(下标越界)则该轮不吐 → seenIds 不增长(驱动 staleRounds 兜底)。
 * calls.wheel = 翻页深度标尺(watermark early-break vs 全量 staleRounds 的对照量)。
 */
function makeFakePagingCommentContext(pages: FakeComment[][], loggedIn = true) {
  const calls = { openContext: 0, close: 0, goto: 0, wheel: 0 };
  let handlers: FakeResponseHandler[] = [];
  let targetId='';
  const emit = (comments: FakeComment[]) => {
    const resp: FakeResponse = {
      url: () => `https://x/aweme/v1/web/comment/list/?count=20&item_id=${targetId}&cursor=${calls.wheel}`,
      json: () => Promise.resolve({ comments }),
    };
    for (const h of handlers) h(resp);
  };
  const page = {
    on(_event: "response", cb: FakeResponseHandler) {
      handlers.push(cb);
    },
    off(_event: "response", cb: FakeResponseHandler) {
      handlers = handlers.filter((h) => h !== cb);
    },
    async goto(url:string) {
      calls.goto += 1;
      targetId=new URL(url).searchParams.get('item_id')??'';
      if (pages[0]) emit(pages[0]); // 首屏(第 0 页)
      return undefined;
    },
    async waitForTimeout() {
      return undefined; // 立即 resolve,让 handler 的 async 解析(microtask)结算
    },
    async evaluate() {
      return undefined as unknown;
    },
    mouse: {
      async wheel() {
        calls.wheel += 1;
        const next = pages[calls.wheel]; // 第 wheel 页(pages[1],pages[2]…)
        if (next) emit(next);
        return undefined;
      },
    },
  };
  const ctx = {
    pages() {
      return [page];
    },
    async newPage() {
      return page;
    },
    async cookies(_url: string) {
      return loggedIn ? [{ name: "sessionid" }] : [];
    },
    async close() {
      calls.close += 1;
    },
  };
  type InjectedOpenContext = NonNullable<
    Parameters<typeof fetchDouyinCommentsForWorks>[2]
  >["openContext"];
  type InjectedContext = Awaited<ReturnType<NonNullable<InjectedOpenContext>>>;
  const openContext: NonNullable<InjectedOpenContext> = async () => {
    calls.openContext += 1;
    return ctx as unknown as InjectedContext;
  };
  return { calls, openContext };
}

describe("[T-177] 评论增量 watermark early-break", () => {
  // 两页评论:第 0 页含 1 条新评论 + 1 条老评论;第 1 页全是老评论(∈ watermark)。
  const PAGES: FakeComment[][] = [
    [
      { cid: "new1", text: "新评论" },
      { cid: "old1", text: "老评论1" },
    ],
    [
      { cid: "old2", text: "老评论2" },
      { cid: "old3", text: "老评论3" },
    ],
  ];
  // watermark = 库里已知评论 externalId 集(`douyin:comment:<cid>`),含全部老评论。
  const WATERMARK = new Set([
    "douyin:comment:old1",
    "douyin:comment:old2",
    "douyin:comment:old3",
  ]);

  it("①有 watermark:某页评论全 ≤ watermark → 1 轮滚动即停(不滚到 staleRounds)", async () => {
    const { calls, openContext } = makeFakePagingCommentContext(PAGES);
    const records = await fetchDouyinComments(
      { awemeId: "7401", authDir: "/fake/.auth", maxPages: 10 },
      {
        openContext,
        commentWatermark: async () => WATERMARK,
      },
    );
    // 首屏(new1 未知)不停;第 1 轮滚动吐第 1 页(old2/old3 全已知)→ reachedWatermark → break。
    expect(calls.wheel).toBe(1);
    // 仍抓全本轮加载到的评论(新 + 老,去重)。
    expect(records.map((r) => r.commentId).sort()).toEqual([
      "new1",
      "old1",
      "old2",
      "old3",
    ]);
  });

  it("②无 watermark(首次)→ 退化为全量滚动(滚到 staleRounds=3)", async () => {
    const { calls, openContext } = makeFakePagingCommentContext(PAGES);
    const records = await fetchDouyinComments(
      { awemeId: "7401", authDir: "/fake/.auth", maxPages: 10 },
      { openContext }, // 不注入 commentWatermark → watermark 空集
    );
    // 无 early-break:第 1 轮吐第 1 页(新增),之后 3 轮无新评论 → staleRounds 到 3 才停 → 4 轮滚动。
    expect(calls.wheel).toBe(4);
    expect(records.map((r) => r.commentId).sort()).toEqual([
      "new1",
      "old1",
      "old2",
      "old3",
    ]);
  });
});

// —— 作品列表 early-stop(fake 指标 context)——
function makeFakeMetricsContext(
  pages: Array<Array<{ aweme_id: string }>>,
  loggedIn = true,
  options: {decodeDelayMs?:number;completeAfterLast?:boolean} = {},
) {
  const calls = { openContext: 0, close: 0, goto: 0, wheel: 0 };
  type MetricsResp = { url(): string; json(): Promise<unknown> };
  const handlers: Array<(resp: MetricsResp) => void> = [];
  const emit = (works: Array<{ aweme_id: string }>) => {
    const resp: MetricsResp = {
      url: () => "https://creator.douyin.com/aweme/v1/creator/item/list?count=12",
      // has_more:true 故意保持 —— 证明停翻页来自 knownAwemeIds early-stop 而非 has_more=false。
      json: async () => { if(options.decodeDelayMs)await new Promise(resolve=>setTimeout(resolve,options.decodeDelayMs));return {aweme_list:works,has_more:options.completeAfterLast ? works!==pages.at(-1) : true}; },
    };
    for (const h of handlers) h(resp);
  };
  const page = {
    on(_event: "response", cb: (resp: MetricsResp) => void) {
      handlers.push(cb);
    },
    async goto() {
      calls.goto += 1;
      if (pages[0]) emit(pages[0]);
      return undefined;
    },
    async waitForTimeout() {
      return undefined;
    },
    async evaluate() {
      return undefined as unknown;
    },
    keyboard: {
      async press() {
        return undefined;
      },
    },
    mouse: {
      async wheel() {
        calls.wheel += 1;
        const next = pages[calls.wheel];
        if (next) emit(next);
        return undefined;
      },
    },
  };
  const ctx = {
    pages() {
      return [page];
    },
    async newPage() {
      return page;
    },
    async cookies(_url: string) {
      return loggedIn ? [{ name: "sessionid" }] : [];
    },
    async close() {
      calls.close += 1;
    },
  };
  type InjectedOpenContext = NonNullable<
    Parameters<typeof fetchDouyinMetrics>[1]
  >["openContext"];
  type InjectedContext = Awaited<ReturnType<NonNullable<InjectedOpenContext>>>;
  const openContext: NonNullable<InjectedOpenContext> = async () => {
    calls.openContext += 1;
    return ctx as unknown as InjectedContext;
  };
  return { calls, openContext };
}

describe("[T-490] 零作品账号身份读取", () => {
  it("优先从创作者主页账号资料响应取身份，不依赖作品列表", async () => {
    const calls = { close: 0, goto: [] as string[] };
    type IdentityResp = { url(): string; json(): Promise<unknown> };
    const handlers: Array<(resp: IdentityResp) => void> = [];
    const page = {
      on(_event: "response", cb: (resp: IdentityResp) => void) {
        handlers.push(cb);
      },
      async goto(url: string) {
        calls.goto.push(url);
        const resp: IdentityResp = {
          url: () =>
            "https://creator.douyin.com/aweme/v1/creator/user/info/",
          json: () =>
            Promise.resolve({
              data: {
                user_info: {
                  nickname: "零作品账号",
                  sec_uid: "MS4wLjABzero",
                  unique_id: "zero_creator",
                  follower_count: 0,
                },
              },
            }),
        };
        for (const handler of handlers) handler(resp);
      },
      async waitForTimeout() {
        return undefined;
      },
    };
    const ctx = {
      pages: () => [page],
      async newPage() {
        return page;
      },
      async cookies() {
        return [{ name: "sessionid" }];
      },
      async close() {
        calls.close += 1;
      },
    };
    type IdentityOpenContext = NonNullable<
      Parameters<typeof fetchDouyinIdentity>[1]
    >["openContext"];
    type IdentityContext = Awaited<
      ReturnType<NonNullable<IdentityOpenContext>>
    >;
    const openContext: NonNullable<IdentityOpenContext> = async () =>
      ctx as unknown as IdentityContext;

    await expect(
      fetchDouyinIdentity(
        { authDir: "/fake/.auth" },
        { openContext },
      ),
    ).resolves.toEqual({
      nickname: "零作品账号",
      secUid: "MS4wLjABzero",
      douyinId: "zero_creator",
      followerCount: 0,
    });
    expect(calls.goto[0]).toContain("creator-micro/home");
    expect(calls.close).toBe(1);
  });
});

describe("[T-514] 对标博主作品数的证据边界", () => {
  function makeProfileContext(
    responsePayload?: unknown,
    pageState: {
      url?: string;
      title?: string;
      body?: string;
      responseDelayMs?: number;
      responseEventDelayMs?: number;
      responsePayloads?: unknown[];
      responseRawBodies?: string[];
      sessionProbeResponse?: {
        statusCode: number | null;
        statusMessage: string;
      } | null;
    } = {},
  ) {
    type ProfileResp = {
      url(): string;
      json(): Promise<unknown>;
      text?(): Promise<string>;
    };
    const handlers: Array<(response: ProfileResp) => void> = [];
    let profileVisit = 0;
    const page = {
      on(_event: "response", handler: (response: ProfileResp) => void) {
        handlers.push(handler);
      },
      async goto() {
        const visitIndex = profileVisit++;
        const visitPayload =
          pageState.responsePayloads?.[visitIndex] ?? responsePayload;
        if (visitPayload !== undefined || pageState.responseRawBodies) {
          const rawBody =
            pageState.responseRawBodies?.[visitIndex] ??
            JSON.stringify(visitPayload);
          const response: ProfileResp = {
            url: () =>
              "https://www.douyin.com/aweme/v1/web/aweme/post/?count=18",
            json: () =>
              new Promise((resolve) =>
                setTimeout(
                  () => resolve(visitPayload),
                  pageState.responseDelayMs ?? 0,
                ),
              ),
            text: () =>
              new Promise((resolve) =>
                setTimeout(
                  () => resolve(rawBody),
                  pageState.responseDelayMs ?? 0,
                ),
              ),
          };
          if (pageState.responseEventDelayMs) {
            setTimeout(() => {
              for (const handler of handlers) handler(response);
            }, pageState.responseEventDelayMs);
          } else {
            for (const handler of handlers) handler(response);
          }
        }
      },
      async waitForTimeout() {
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
      url() {
        return pageState.url ?? "https://www.douyin.com/user/sec-test";
      },
      async title() {
        return pageState.title ?? "抖音博主主页";
      },
      async evaluate(_fn: unknown, arg?: unknown) {
        if (typeof arg === "string") {
          return pageState.sessionProbeResponse ?? null;
        }
        return pageState.body ?? "";
      },
      keyboard: { async press() {} },
      mouse: { async wheel() {} },
    };
    const context = {
      pages: () => [page],
      async newPage() {
        return page;
      },
      async cookies() {
        return [{ name: "sessionid" }];
      },
      async close() {},
    };
    type OpenContext = NonNullable<
      Parameters<typeof fetchDouyinUserPosts>[1]
    >["openContext"];
    type Context = Awaited<ReturnType<NonNullable<OpenContext>>>;
    const openContext: NonNullable<OpenContext> = async () =>
      context as unknown as Context;
    return { openContext };
  }

  it("没有捕获到作品列表响应时不得伪装成真实 0 条", async () => {
    const { openContext } = makeProfileContext();
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-no-response",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinNoValidResponseError);
  });

  it("本地 Cookie 尚在但主页跳转到登录/授权页时明确要求重新登录", async () => {
    const { openContext } = makeProfileContext(undefined, {
      url: "https://open.douyin.com/platform/oauth/pc/auth?client_key=redacted",
      title: "抖音授权",
      body: "使用抖音账号登录",
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-expired-session",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
  });

  it("作品接口明确返回未登录时不再误报为响应结构变化", async () => {
    const { openContext } = makeProfileContext({
      status_code: 8,
      status_msg: "用户未登录",
      aweme_list: null,
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-upstream-rejected",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
  });

  it("命中作品接口但返回结构变化时不得伪装成真实 0 条", async () => {
    const { openContext } = makeProfileContext({
      status_code: 0,
      unexpected_items: [],
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-shape-changed",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinResponseShapeChangedError);
  });

  it("只有结构有效且列表确实为空时才返回真实 0 条", async () => {
    const { openContext } = makeProfileContext({
      aweme_list: [],
      has_more: false,
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-real-zero",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).resolves.toEqual([]);
  });

  it("大响应异步解析未完成时必须等待，不能抢先误判为 0 条", async () => {
    const { openContext } = makeProfileContext(
      {
        status_code: 0,
        aweme_list: [
          {
            aweme_id: "work-delayed",
            desc: "延迟返回的真实作品",
            statistics: { digg_count: 12 },
          },
        ],
        has_more: false,
      },
      { responseEventDelayMs: 10, responseDelayMs: 10 },
    );
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-delayed-response",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).resolves.toMatchObject([
      {
        awemeId: "work-delayed",
        description: "延迟返回的真实作品",
      },
    ]);
  });

  it("首个作品响应为空时只重载一次，并以第二次真实列表为准", async () => {
    const valid = {
      status_code: 0,
      aweme_list: [
        {
          aweme_id: "work-after-reload",
          desc: "重载后取得的真实作品",
          statistics: { digg_count: 18 },
        },
      ],
      has_more: false,
    };
    const { openContext } = makeProfileContext(undefined, {
      responsePayloads: [undefined, valid],
      responseRawBodies: ["", JSON.stringify(valid)],
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-empty-then-valid",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).resolves.toMatchObject([
      {
        awemeId: "work-after-reload",
        description: "重载后取得的真实作品",
      },
    ]);
  });

  it("[T-567] 两轮作品接口空响应且旁证接口明确拒绝会话时要求重新登录", async () => {
    const { openContext } = makeProfileContext(undefined, {
      responseRawBodies: ["", ""],
      sessionProbeResponse: {
        statusCode: 8,
        statusMessage: "登录已失效",
      },
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-stale-cookie",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
  });

  it("[T-567] 两轮作品接口空响应但旁证登录有效时仍诚实保留上游空响应错误", async () => {
    const { openContext } = makeProfileContext(undefined, {
      responseRawBodies: ["", ""],
      sessionProbeResponse: {
        statusCode: 0,
        statusMessage: "",
      },
    });
    await expect(
      fetchDouyinUserPosts(
        {
          authDir: "/fake/.auth",
          secUid: "sec-transient-empty",
          maxPages: 1,
          strictEvidence: true,
        },
        { openContext },
      ),
    ).rejects.toBeInstanceOf(DouyinNoValidResponseError);
  });
});

describe("[T-177] 作品列表 knownAwemeIds 翻页 early-stop", () => {
  it("③首屏作品全已知 → 0 轮滚动即停(即便 has_more=true)", async () => {
    const { calls, openContext } = makeFakeMetricsContext([
      [{ aweme_id: "w1" }, { aweme_id: "w2" }],
    ]);
    const { records } = await fetchDouyinMetrics(
      {
        authDir: "/fake/.auth",
        capturedAt: "2026-07-10T00:00:00.000Z",
        maxPages: 40,
        knownAwemeIds: new Set(["w1", "w2"]),
      },
      { openContext },
    );
    // 首屏两条作品全在 knownAwemeIds → reachedKnown → 循环入口即 break,不滚动。
    expect(calls.wheel).toBe(0);
    expect(records.map((r) => r.externalId).sort()).toEqual(["w1", "w2"]);
  });

  it("③对照:不传 knownAwemeIds → 不 early-stop(照常滚到 staleRounds)", async () => {
    const { calls, openContext } = makeFakeMetricsContext([
      [{ aweme_id: "w1" }, { aweme_id: "w2" }],
    ]);
    await fetchDouyinMetrics(
      {
        authDir: "/fake/.auth",
        capturedAt: "2026-07-10T00:00:00.000Z",
        maxPages: 40,
      },
      { openContext },
    );
    // 无 knownAwemeIds:首屏后每轮无新作品 → staleRounds 到 3 才停 → 3 轮滚动(> 0,证明对照生效)。
    expect(calls.wheel).toBe(3);
  });
});

describe("isXlsxBytes(PK 头校验,T-030-D8a)", () => {
  it("PK\\x03\\x04 开头 → true;JSON/HTML → false", () => {
    expect(isXlsxBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]))).toBe(
      true,
    );
    // 登录态过期返 JSON `{` → 头不符。
    expect(isXlsxBytes(new Uint8Array([0x7b, 0x22, 0x6f, 0x6b]))).toBe(false);
    expect(isXlsxBytes(new Uint8Array([0x50, 0x4b]))).toBe(false); // 太短
  });
});

// fetchDouyinWorkListExport 的 fake page/context —— 建模 DATA-2 真机流程:导出**只有在**已切到
// 「投稿列表」子tab 后点「导出数据」才触发 download(默认落在直播场次 tab → 那的导出永不下载,
// 正是旧超时真因)。charCode marking → locator 可信点击的装配也一并覆盖。
const CODE_TAB_POSTS = [25237, 31295, 20316, 21697].join(",");
const CODE_SUBTAB_LIST = [25237, 31295, 21015, 34920].join(",");
const CODE_BTN_EXPORT = [23548, 20986, 25968, 25454].join(",");
// [T-036] 发布时间 range picker(present key "datepicker")+ 快捷选择「全部」preset。
const CODE_QUICK_ALL = [20840, 37096].join(",");
const KEY_DATEPICKER = "datepicker";

function makeFakeExportContext(config: {
  loggedIn: boolean;
  // 页面上"存在"的 charCode 目标(缺失的 evaluate 返回 0 命中,模拟"没这个控件/tab")。
  present: Set<string>;
  // xlsx 下载内容(默认真 PK 头 xlsx bytes)。
  downloadBytes?: Uint8Array;
}) {
  const calls = {
    goto: [] as string[],
    marked: [] as string[], // 每次 evaluate 命中并标记的 charCode key
    clicked: [] as string[], // 每次 locator click 点掉的 charCode key
    close: 0,
    waitForEventDownload: 0,
  };
  const state = {
    onPostsTab: false, // 点了投稿作品 tab 后,投稿列表子tab 才"出现"(真机:子tab 随视图渲染)
    onListSubtab: false,
    exportClicked: false,
    // [T-036] 发布时间 picker:点开容器 → 快捷选择面板可交互;点「全部」→ 范围全量并收面板。
    pickerOpen: false,
    rangeAll: false,
  };
  let lastMarkedKey: string | null = null;
  // download 事件的"信箱":waitForEvent 先挂 pending promise,导出点击时若在列表子tab 则 resolve;
  // 否则由 downloadTimeoutMs 触发 reject(真机:落错 tab → 永不下载 → 超时,正是旧 bug)。
  let fireDownload: (() => void) | null = null;

  // 某 charCode 集当前是否"可见"(建模真机:投稿列表子tab 只有点了投稿作品 tab 才渲染出来)。
  const isPresent = (key: string): boolean => {
    if (!config.present.has(key)) return false;
    if (key === CODE_SUBTAB_LIST && !state.onPostsTab) return false;
    return true;
  };

  const page = {
    async goto(url: string) {
      calls.goto.push(url);
      return undefined;
    },
    async waitForTimeout() {
      return undefined;
    },
    // 建模三种页内函数(按 arg 形状分派):
    //   ① number[]  → markElementByCharCodesInPage / hasVisibleByCharCodesInPage(靠调用位置区分不了,
    //      统一:present 里有 → 命中;mark 语义额外记 lastMarkedKey;hasVisible 语义只读)。为区分 mark
    //      与 hasVisible,用返回类型:生产 waitForVisible 只读 boolean、markAndClick 读 number —— 两者
    //      都靠 present 判定,这里 mark 时才置 lastMarkedKey(hasVisible 不置)。用 fn.name 区分。
    //   ② {exportCodes,refreshCodes} → markExportNearRefreshInPage(锚定投稿列表导出)。
    async evaluate(
      fn: ((codes: number[]) => number | boolean) | ((a: unknown) => number),
      arg: number[] | { exportCodes: number[]; refreshCodes: number[] } | null,
    ): Promise<number | boolean> {
      // [T-036] 发布时间 picker 语义(fn.name 分派,先于 arg 形状判断 —— markDatePickerInPage
      // 的 arg 是 null,落到 number[] 分支会炸)。
      if (fn.name === "markDatePickerInPage") {
        if (isPresent(KEY_DATEPICKER)) {
          lastMarkedKey = KEY_DATEPICKER;
          calls.marked.push(KEY_DATEPICKER);
          return 1;
        }
        lastMarkedKey = null;
        return 0;
      }
      if (fn.name === "markQuickPresetInPage") {
        const key = (arg as number[]).join(",");
        // 真机:快捷选择面板只有点开 picker 后才存在。
        if (state.pickerOpen && isPresent(key)) {
          lastMarkedKey = key;
          calls.marked.push(key);
          return 1;
        }
        lastMarkedKey = null;
        return 0;
      }
      // 导出就近锚点:{exportCodes,refreshCodes}
      if (arg && !Array.isArray(arg)) {
        const key = arg.exportCodes.join(",");
        // 只有在投稿列表视图(点了子tab)才认为锚到刷新旁的导出。
        if (state.onListSubtab && isPresent(key)) {
          lastMarkedKey = key;
          calls.marked.push(key);
          return 1;
        }
        lastMarkedKey = null;
        return 0;
      }
      const codes = arg as number[];
      const key = codes.join(",");
      const present = isPresent(key);
      // hasVisibleByCharCodesInPage(只读探针,不标记):靠函数名判定。
      if (fn.name === "hasVisibleByCharCodesInPage") {
        return present;
      }
      // markElementByCharCodesInPage(标记):present → 记 lastMarkedKey 返回 1。
      if (!present) {
        lastMarkedKey = null;
        return 0;
      }
      lastMarkedKey = key;
      calls.marked.push(key);
      return 1;
    },
    // 建模 locator('[data-cos-export-target]').click():点掉"上次被标记"的目标。
    locator(_selector: string) {
      const keyAtBind = lastMarkedKey;
      return {
        async count() {
          return keyAtBind ? 1 : 0;
        },
        async click() {
          if (!keyAtBind) throw new Error("no marked element to click");
          calls.clicked.push(keyAtBind);
          if (keyAtBind === CODE_TAB_POSTS) state.onPostsTab = true;
          if (keyAtBind === CODE_SUBTAB_LIST) state.onListSubtab = true;
          // [T-036] 点 picker 容器开面板;点「全部」应用全量范围并收面板(真机行为)。
          if (keyAtBind === KEY_DATEPICKER) state.pickerOpen = true;
          if (keyAtBind === CODE_QUICK_ALL) {
            state.rangeAll = true;
            state.pickerOpen = false;
          }
          if (keyAtBind === CODE_BTN_EXPORT) {
            state.exportClicked = true;
            // 真机:在投稿列表子tab 点导出才真触发 download 事件 → resolve 之前挂的 waitForEvent。
            if (state.onListSubtab && fireDownload) fireDownload();
          }
        },
      };
    },
    async waitForEvent(
      _event: "download",
      opts?: { timeout?: number },
    ): Promise<{ path(): Promise<string> }> {
      calls.waitForEventDownload += 1;
      // 挂 pending:导出点击(在列表子tab)时才 resolve;否则超时 reject。
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              'page.waitForEvent: Timeout exceeded while waiting for event "download"',
            ),
          );
        }, opts?.timeout ?? 1000);
        fireDownload = () => {
          clearTimeout(timer);
          resolve({ async path() { return "/tmp/fake/作品列表.xlsx"; } });
        };
      });
    },
    // 真 page 有 screenshot;这里也给一个(不影响,debugShot 受 env 门控默认不落图)。
    async screenshot() {
      return undefined;
    },
  };

  const ctx = {
    pages() {
      return [page];
    },
    async newPage() {
      return page;
    },
    async cookies(_url: string) {
      return config.loggedIn ? [{ name: "sessionid" }] : [];
    },
    async close() {
      calls.close += 1;
    },
  };

  type InjectedOpenCtx = NonNullable<
    Parameters<typeof fetchDouyinWorkListExport>[1]
  >["openContext"];
  type InjectedCtx = Awaited<ReturnType<NonNullable<InjectedOpenCtx>>>;
  const openContext: NonNullable<InjectedOpenCtx> = async () => {
    return ctx as unknown as InjectedCtx;
  };
  const readFile = async () =>
    config.downloadBytes ?? new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]);

  return { calls, state, openContext, readFile };
}

describe("fetchDouyinWorkListExport 导航到投稿列表再导出(T-033a,DATA-2 真机流程)", () => {
  it("完整流程:切投稿作品 tab → 投稿列表子tab → 可信点导出 → 截 xlsx bytes(PK 头过)", async () => {
    const { calls, openContext, readFile } = makeFakeExportContext({
      loggedIn: true,
      present: new Set([CODE_TAB_POSTS, CODE_SUBTAB_LIST, CODE_BTN_EXPORT]),
    });
    const bytes = await fetchDouyinWorkListExport(
      { authDir: "/fake/.auth" },
      { openContext, readFile, downloadTimeoutMs: 1000 },
    );
    expect(isXlsxBytes(bytes)).toBe(true);
    // 关键:导出前必须先点了投稿列表子tab(不然导出永不下载 —— 旧 bug)。
    expect(calls.clicked).toContain(CODE_SUBTAB_LIST);
    expect(calls.clicked).toContain(CODE_BTN_EXPORT);
    // 顺序:投稿列表子tab 的点击在导出点击之前。
    expect(calls.clicked.indexOf(CODE_SUBTAB_LIST)).toBeLessThan(
      calls.clicked.indexOf(CODE_BTN_EXPORT),
    );
    // 导航到旧版数据中心 URL(Garfish)。
    expect(calls.goto[0]).toContain("data-center/content");
    expect(calls.close).toBe(1);
  });

  it("[T-036] 带发布时间 picker 时:点开 → 快捷选择「全部」→ 才点导出(默认近90天只导 ~38/73)", async () => {
    const { calls, state, openContext, readFile } = makeFakeExportContext({
      loggedIn: true,
      present: new Set([
        CODE_TAB_POSTS,
        CODE_SUBTAB_LIST,
        CODE_BTN_EXPORT,
        KEY_DATEPICKER,
        CODE_QUICK_ALL,
      ]),
    });
    const bytes = await fetchDouyinWorkListExport(
      { authDir: "/fake/.auth" },
      { openContext, readFile, downloadTimeoutMs: 1000 },
    );
    expect(isXlsxBytes(bytes)).toBe(true);
    // 范围设成了全量(点了快捷选择「全部」)。
    expect(state.rangeAll).toBe(true);
    // 顺序:先设范围(picker → 全部)再点导出 —— 反了导的还是默认近90天。
    expect(calls.clicked.indexOf(KEY_DATEPICKER)).toBeLessThan(
      calls.clicked.indexOf(CODE_QUICK_ALL),
    );
    expect(calls.clicked.indexOf(CODE_QUICK_ALL)).toBeLessThan(
      calls.clicked.indexOf(CODE_BTN_EXPORT),
    );
  });

  it("[T-036] 页面没有发布时间 picker(版式变化)→ silent 跳过设范围,仍按默认范围导出成功", async () => {
    const { calls, state, openContext, readFile } = makeFakeExportContext({
      loggedIn: true,
      // 无 KEY_DATEPICKER / CODE_QUICK_ALL —— 设范围整段跳过,导出不受影响。
      present: new Set([CODE_TAB_POSTS, CODE_SUBTAB_LIST, CODE_BTN_EXPORT]),
    });
    const bytes = await fetchDouyinWorkListExport(
      { authDir: "/fake/.auth" },
      { openContext, readFile, downloadTimeoutMs: 1000 },
    );
    expect(isXlsxBytes(bytes)).toBe(true);
    expect(state.rangeAll).toBe(false);
    expect(calls.clicked).toContain(CODE_BTN_EXPORT);
  });

  it("找不到「投稿列表」子tab → 抛 DouyinExportError(不会盲点直播场次导出干等超时),仍 close 一次", async () => {
    const { calls, openContext, readFile } = makeFakeExportContext({
      loggedIn: true,
      // 缺投稿列表子tab(present 无 CODE_SUBTAB_LIST)。
      present: new Set([CODE_TAB_POSTS, CODE_BTN_EXPORT]),
    });
    await expect(
      fetchDouyinWorkListExport(
        { authDir: "/fake/.auth" },
        { openContext, readFile, downloadTimeoutMs: 1000 },
      ),
    ).rejects.toBeInstanceOf(DouyinExportError);
    expect(calls.close).toBe(1);
    // 未进列表视图 → 绝不点导出干等 download 超时。
    expect(calls.clicked).not.toContain(CODE_BTN_EXPORT);
  });

  it("下载内容非 xlsx(PK 头缺失,登录态过期返 JSON/HTML)→ 抛 DouyinExportError", async () => {
    const { openContext } = makeFakeExportContext({
      loggedIn: true,
      present: new Set([CODE_TAB_POSTS, CODE_SUBTAB_LIST, CODE_BTN_EXPORT]),
    });
    // readFile 返 JSON `{` 头 → isXlsxBytes false。
    const readFile = async () => new Uint8Array([0x7b, 0x22, 0x6f, 0x6b]);
    await expect(
      fetchDouyinWorkListExport(
        { authDir: "/fake/.auth" },
        { openContext, readFile, downloadTimeoutMs: 1000 },
      ),
    ).rejects.toBeInstanceOf(DouyinExportError);
  });

  it("未登录 → 抛 DouyinNotLoggedInError(runner catch → needs_reconnect),仍 close 一次", async () => {
    const { calls, openContext, readFile } = makeFakeExportContext({
      loggedIn: false,
      present: new Set([CODE_TAB_POSTS, CODE_SUBTAB_LIST, CODE_BTN_EXPORT]),
    });
    await expect(
      fetchDouyinWorkListExport(
        { authDir: "/fake/.auth" },
        { openContext, readFile },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
    expect(calls.close).toBe(1);
    expect(calls.goto).toHaveLength(0); // 登录校验先于任何导航
  });
});

// —— [T-202] gotoWithRetry:导航退避重试 —— //
// fake page:goto 按预设脚本(每次 resolve/reject),waitForTimeout 记录退避调用(不真等)。
function makeGotoPage(outcomes: Array<"ok" | "fail">) {
  const gotoCalls: Array<{ url: string; opts: unknown }> = [];
  const waits: number[] = [];
  let i = 0;
  const page = {
    async goto(url: string, opts?: unknown) {
      gotoCalls.push({ url, opts });
      const outcome = outcomes[i++] ?? "ok";
      if (outcome === "fail") {
        throw new Error("page.goto: Timeout 60000ms exceeded navigating to X");
      }
      return undefined;
    },
    async waitForTimeout(ms: number) {
      waits.push(ms);
    },
  };
  return { page, gotoCalls, waits };
}

describe("[T-202] gotoWithRetry 导航退避重试", () => {
  it("首次成功 → 只 goto 一次,不退避", async () => {
    const { page, gotoCalls, waits } = makeGotoPage(["ok"]);
    await gotoWithRetry(page, "https://creator.douyin.com/x", { retries: 3 });
    expect(gotoCalls).toHaveLength(1);
    expect(waits).toHaveLength(0);
    // 透传 waitUntil/timeout 到底层 goto(默认 domcontentloaded / 120000)。
    expect(gotoCalls[0]!.opts).toMatchObject({
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
  });

  it("瞬时超时 → 退避重试 → 后续成功(不抛)", async () => {
    const { page, gotoCalls, waits } = makeGotoPage(["fail", "fail", "ok"]);
    await gotoWithRetry(page, "https://creator.douyin.com/x", {
      retries: 3,
      backoffMs: [2000, 5000, 10000],
    });
    expect(gotoCalls).toHaveLength(3); // 2 次失败 + 1 次成功
    expect(waits).toEqual([2000, 5000]); // 每次失败后各退避一次(末次成功不退避)
  });

  it("全部失败(用尽重试)→ 抛最后一次原错(保留 Timeout 语义)", async () => {
    const { page, gotoCalls, waits } = makeGotoPage(["fail", "fail", "fail", "fail"]);
    await expect(
      gotoWithRetry(page, "https://creator.douyin.com/x", {
        retries: 3,
        backoffMs: [2000, 5000, 10000],
      }),
    ).rejects.toThrow(/Timeout 60000ms exceeded/);
    expect(gotoCalls).toHaveLength(4); // 首次 + 3 次重试
    expect(waits).toEqual([2000, 5000, 10000]); // 3 次失败各退避一次,末次失败后不再等直接抛
  });

  it("退避序列比重试次数短 → 复用末位退避值", async () => {
    const { page, waits } = makeGotoPage(["fail", "fail", "fail", "ok"]);
    await gotoWithRetry(page, "https://creator.douyin.com/x", {
      retries: 3,
      backoffMs: [1000], // 只给一档 → 后续复用末位
    });
    expect(waits).toEqual([1000, 1000, 1000]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// [T-235b] 黑马雷达搜索:parseSearchVideoList 纯函数 + fetchDouyinSearchVideos
//   (fake context:登录校验 / 验证码跳过 / 页内 fetch 解析)。
// ═══════════════════════════════════════════════════════════════════════════

// 真实 search/item API 形状 fixture(darkhorse.py 消费的同款字段:aweme_info 包裹 +
// statistics + author.follower_count + video.duration)。
const SEARCH_ITEM_JSON = {
  data: [
    {
      aweme_info: {
        aweme_id: "7500000000000000001",
        desc: " 孕晚期必看的三件事 ",
        create_time: 1_799_990_000,
        statistics: { digg_count: 2400, comment_count: 120, collect_count: 300, share_count: 45 },
        author: { sec_uid: "MS4wLjABxx", nickname: "小鱼妈妈", follower_count: 800 },
        video: { duration: 45_000 },
      },
    },
    // 非视频条目(无 aweme_id 的用户卡)→ 跳过。
    { card_info: { type: "user" } },
    // 不带 aweme_info 包裹的条目本体(兜底路径)。
    {
      aweme_id: "7500000000000000002",
      desc: "直出条目",
      create_time: 1_799_991_111,
      statistics: { digg_count: "1,200" },
      author: { follower_count: 0 },
    },
  ],
};

describe("[T-235b] parseSearchVideoList 纯函数", () => {
  it("解析 aweme_info 包裹条目:统计/作者粉丝/时长/发布时间齐活", async () => {
    const { parseSearchVideoList } = await import("./douyin-cdp");
    const out = parseSearchVideoList(SEARCH_ITEM_JSON);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      awemeId: "7500000000000000001",
      description: "孕晚期必看的三件事",
      diggCount: 2400,
      commentCount: 120,
      collectCount: 300,
      shareCount: 45,
      durationMs: 45_000,
      createTime: 1_799_990_000,
      authorSecUid: "MS4wLjABxx",
      authorNickname: "小鱼妈妈",
      authorFollowerCount: 800,
    });
    // 兜底路径:直出条目 + 字符串数字归一 + 缺字段取 0/空串。
    expect(out[1]!.diggCount).toBe(1200);
    expect(out[1]!.authorSecUid).toBe("");
    expect(out[1]!.durationMs).toBe(0);
  });

  it("脏 JSON / 空 data → [](诚实空,不抛)", async () => {
    const { parseSearchVideoList } = await import("./douyin-cdp");
    expect(parseSearchVideoList(null)).toEqual([]);
    expect(parseSearchVideoList({ error: "x" })).toEqual([]);
    expect(parseSearchVideoList({ data: [] })).toEqual([]);
  });
});

// fake 搜索 context:cookies 控登录态;evaluate 无参调用返 body 文本(验证码检测),
// 带参调用返 SEARCH_ITEM_JSON(页内 fetch)。
function makeSearchContext(opts: { loggedIn: boolean; bodyText?: string; fetchJson?: unknown }) {
  const calls = { goto: 0, close: 0 };
  const page = {
    async goto() {
      calls.goto += 1;
      return null;
    },
    async waitForTimeout() {},
    async evaluate(fn: unknown, arg?: unknown) {
      // 带参 = 页内 fetch;无参 = 验证码检测读 body。
      if (arg !== undefined) return opts.fetchJson ?? SEARCH_ITEM_JSON;
      void fn;
      return opts.bodyText ?? "正常搜索结果页";
    },
  };
  const ctx = {
    pages: () => [page],
    newPage: async () => page,
    cookies: async () =>
      opts.loggedIn ? [{ name: "sessionid" }] : [{ name: "other" }],
    close: async () => {
      calls.close += 1;
    },
  };
  return { ctx, calls };
}

describe("[T-235b] fetchDouyinSearchVideos(fake context)", () => {
  it("登录态在 → 导航 + 页内 fetch → 解析候选;context 关一次", async () => {
    const { fetchDouyinSearchVideos } = await import("./douyin-cdp");
    const { ctx, calls } = makeSearchContext({ loggedIn: true });
    const out = await fetchDouyinSearchVideos(
      { authDir: "/fake/.auth", keyword: "孕晚期" },
      { openContext: async () => ctx },
    );
    expect(out).toHaveLength(2);
    expect(out[0]!.authorFollowerCount).toBe(800);
    expect(calls.goto).toBe(1);
    expect(calls.close).toBe(1);
  });

  it("未登录 → DouyinNotLoggedInError(context 仍关闭)", async () => {
    const { fetchDouyinSearchVideos } = await import("./douyin-cdp");
    const { ctx, calls } = makeSearchContext({ loggedIn: false });
    await expect(
      fetchDouyinSearchVideos(
        { authDir: "/fake/.auth", keyword: "孕晚期" },
        { openContext: async () => ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
    expect(calls.close).toBe(1);
  });

  it("验证码命中(body 含「验证」)→ 返 [] 跳过,不硬闯", async () => {
    const { fetchDouyinSearchVideos } = await import("./douyin-cdp");
    const { ctx } = makeSearchContext({
      loggedIn: true,
      bodyText: "请完成安全验证后继续访问",
    });
    const out = await fetchDouyinSearchVideos(
      { authDir: "/fake/.auth", keyword: "孕晚期" },
      { openContext: async () => ctx },
    );
    expect(out).toEqual([]);
  });

  it("页内 fetch 返回错误对象/脏 JSON → [](诚实空)", async () => {
    const { fetchDouyinSearchVideos } = await import("./douyin-cdp");
    const { ctx } = makeSearchContext({
      loggedIn: true,
      fetchJson: { error: "Failed to fetch" },
    });
    const out = await fetchDouyinSearchVideos(
      { authDir: "/fake/.auth", keyword: "孕晚期" },
      { openContext: async () => ctx },
    );
    expect(out).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// [T-243] 逐字稿覆盖率修复:parseAwemeDetail 纯函数 + fetchDouyinVideoUrlViaDetail
//   (fake context:登录校验 / 验证码 / detail 解析)+ fetchDouyinVideoSource 回落编排。
// ═══════════════════════════════════════════════════════════════════════════

// 真实 aweme/detail API 形状 fixture(video.play_addr.url_list + cover)。
const AWEME_DETAIL_VIDEO_JSON = {
  aweme_detail: {
    aweme_id: "7600000000000000001",
    aweme_type: 0,
    video: {
      play_addr: {
        url_list: ["https://v.douyin.example/playwm/abc?sig=1"],
      },
      download_addr: { url_list: [] },
      cover: { url_list: ["https://p.douyin.example/cover.jpg"] },
    },
  },
};

// 图集作品 fixture(images 非空;aweme_type=68)。
const AWEME_DETAIL_ALBUM_JSON = {
  aweme_detail: {
    aweme_id: "7600000000000000002",
    aweme_type: 68,
    images: [{ url_list: ["https://p.douyin.example/img1.jpg"] }],
    video: null,
  },
};

describe("[T-243] parseAwemeDetail 纯函数", () => {
  it("视频作品:play_addr 直链 + playwm→play 去水印 + cover", async () => {
    const { parseAwemeDetail } = await import("./douyin-cdp");
    const out = parseAwemeDetail(AWEME_DETAIL_VIDEO_JSON);
    expect(out).toEqual({
      kind: "video",
      playUrl: "https://v.douyin.example/play/abc?sig=1",
      coverUrl: "https://p.douyin.example/cover.jpg",
    });
  });

  it("[T-610] detail API 的 video_id=<完整 CDN URL> 会解包为真实媒体地址", async () => {
    const { parseAwemeDetail } = await import("./douyin-cdp");
    const cdn =
      "https://sf6-cdn-tos.douyinstatic.com/obj/tos-cn-ve-2774/audio-source";
    expect(
      parseAwemeDetail({
        aweme_detail: {
          aweme_type: 0,
          video: {
            play_addr: {
              url_list: [
                `https://aweme.snssdk.com/aweme/v1/play/?video_id=${cdn}&ratio=720p&line=0`,
              ],
            },
          },
        },
      }),
    ).toEqual({ kind: "video", playUrl: cdn });
  });

  it("图集作品(images 非空 / aweme_type=68)→ { kind:'image-album' }(结构化非视频,不抛)", async () => {
    const { parseAwemeDetail } = await import("./douyin-cdp");
    expect(parseAwemeDetail(AWEME_DETAIL_ALBUM_JSON)).toEqual({
      kind: "image-album",
    });
    // 无 video 字段也判图集(任务判据:images 非空/无 video)。
    expect(
      parseAwemeDetail({ aweme_detail: { aweme_id: "x", aweme_type: 0 } }),
    ).toEqual({ kind: "image-album" });
  });

  it("aweme_detail 缺失 → DouyinAudioFetchError(作品不存在/不可见/风控)", async () => {
    const { parseAwemeDetail } = await import("./douyin-cdp");
    expect(() => parseAwemeDetail(null)).toThrow(DouyinAudioFetchError);
    expect(() => parseAwemeDetail({ status_code: 2053 })).toThrow(
      /aweme_detail 为空/,
    );
  });

  it("有 video 但 play_addr/download_addr 皆空 → DouyinAudioFetchError", async () => {
    const { parseAwemeDetail } = await import("./douyin-cdp");
    expect(() =>
      parseAwemeDetail({
        aweme_detail: { aweme_type: 0, video: { play_addr: { url_list: [] } } },
      }),
    ).toThrow(/未找到视频播放地址/);
  });
});

describe("[T-243] fetchDouyinVideoUrlViaDetail(fake context)", () => {
  it("登录态在 → 导航作品页 + 页内 fetch detail → 解析直链;context 关一次", async () => {
    const { fetchDouyinVideoUrlViaDetail } = await import("./douyin-cdp");
    const { ctx, calls } = makeSearchContext({
      loggedIn: true,
      fetchJson: AWEME_DETAIL_VIDEO_JSON,
    });
    const out = await fetchDouyinVideoUrlViaDetail(
      { awemeId: "7600000000000000001", authDir: "/fake/.auth" },
      { openContext: async () => ctx },
    );
    expect(out).toEqual({
      kind: "video",
      playUrl: "https://v.douyin.example/play/abc?sig=1",
      coverUrl: "https://p.douyin.example/cover.jpg",
    });
    expect(calls.goto).toBe(1);
    expect(calls.close).toBe(1);
  });

  it("图集作品 → { kind:'image-album' }(结构化返回,调用方诚实跳过)", async () => {
    const { fetchDouyinVideoUrlViaDetail } = await import("./douyin-cdp");
    const { ctx } = makeSearchContext({
      loggedIn: true,
      fetchJson: AWEME_DETAIL_ALBUM_JSON,
    });
    const out = await fetchDouyinVideoUrlViaDetail(
      { awemeId: "7600000000000000002", authDir: "/fake/.auth" },
      { openContext: async () => ctx },
    );
    expect(out).toEqual({ kind: "image-album" });
  });

  it("未登录 → DouyinNotLoggedInError(context 仍关闭)", async () => {
    const { fetchDouyinVideoUrlViaDetail } = await import("./douyin-cdp");
    const { ctx, calls } = makeSearchContext({ loggedIn: false });
    await expect(
      fetchDouyinVideoUrlViaDetail(
        { awemeId: "x", authDir: "/fake/.auth" },
        { openContext: async () => ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
    expect(calls.close).toBe(1);
  });

  it("验证码命中(body 含「验证」)→ 抛 DouyinAudioFetchError(消息含「验证码」),不硬闯", async () => {
    const { fetchDouyinVideoUrlViaDetail } = await import("./douyin-cdp");
    const { ctx } = makeSearchContext({
      loggedIn: true,
      bodyText: "请完成安全验证后继续访问",
    });
    await expect(
      fetchDouyinVideoUrlViaDetail(
        { awemeId: "x", authDir: "/fake/.auth" },
        { openContext: async () => ctx },
      ),
    ).rejects.toThrow(/验证码/);
  });
});

describe("[T-243] fetchDouyinVideoSource(iesdouyin → detail 回落编排)", () => {
  it("iesdouyin 成功 → 直接返回 video,不触发回落", async () => {
    const { fetchDouyinVideoSource } = await import("./douyin-cdp");
    let detailCalled = 0;
    const out = await fetchDouyinVideoSource(
      { awemeId: "a1", authDir: "/fake/.auth" },
      {
        fetchIesdouyin: async () => ({ playUrl: "https://v/play/a1" }),
        fetchViaDetail: async () => {
          detailCalled += 1;
          return { kind: "image-album" };
        },
      },
    );
    expect(out).toEqual({ kind: "video", playUrl: "https://v/play/a1" });
    expect(detailCalled).toBe(0);
  });

  it("iesdouyin 解析失败(item_list 空)→ 回落 detail 路径拿到直链", async () => {
    const { fetchDouyinVideoSource } = await import("./douyin-cdp");
    const out = await fetchDouyinVideoSource(
      { awemeId: "a2", authDir: "/fake/.auth" },
      {
        fetchIesdouyin: async () => {
          throw new DouyinAudioFetchError(
            "parseDouyinVideoUrl: 无法从 _ROUTER_DATA 中解析视频信息(item_list 为空)",
          );
        },
        fetchViaDetail: async (o) => {
          expect(o.awemeId).toBe("a2");
          expect(o.authDir).toBe("/fake/.auth");
          return { kind: "video", playUrl: "https://v/play/a2-detail" };
        },
      },
    );
    expect(out).toEqual({ kind: "video", playUrl: "https://v/play/a2-detail" });
  });

  it("iesdouyin 网络/HTTP 类失败(非解析)→ 不回落,原错向上(避免双倍撞风控)", async () => {
    const { fetchDouyinVideoSource } = await import("./douyin-cdp");
    let detailCalled = 0;
    await expect(
      fetchDouyinVideoSource(
        { awemeId: "a3", authDir: "/fake/.auth" },
        {
          fetchIesdouyin: async () => {
            throw new DouyinAudioFetchError(
              "fetchDouyinVideoUrl: iesdouyin HTTP 503 (aweme a3)",
            );
          },
          fetchViaDetail: async () => {
            detailCalled += 1;
            return { kind: "image-album" };
          },
        },
      ),
    ).rejects.toThrow(/HTTP 503/);
    expect(detailCalled).toBe(0);
  });

  it("回落路径识别出图集 → 透传 { kind:'image-album' }", async () => {
    const { fetchDouyinVideoSource } = await import("./douyin-cdp");
    const out = await fetchDouyinVideoSource(
      { awemeId: "a4", authDir: "/fake/.auth" },
      {
        fetchIesdouyin: async () => {
          throw new DouyinAudioFetchError(
            "parseDouyinVideoUrl: 无法从 _ROUTER_DATA 中解析视频信息(item_list 为空)",
          );
        },
        fetchViaDetail: async () => ({ kind: "image-album" }),
      },
    );
    expect(out).toEqual({ kind: "image-album" });
  });
});

describe("[T-862 RED] fetchDouyinCoverUrl(封面匿名页 → 当前账号 detail 回落)", () => {
  it("匿名页 item_list 为空时使用当前账号 authDir 回落，并返回 detail 的 coverUrl", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { fetchDouyinCoverUrl } = await import("./douyin-cdp");
    const out = await fetchDouyinCoverUrl(
      {
        awemeId: "cover-1",
        authDir: "/accounts/acct-A/.auth/douyin",
      },
      {
        fetchIesdouyin: async () => {
          throw new DouyinAudioFetchError(
            "parseDouyinVideoUrl: 无法从 _ROUTER_DATA 中解析视频信息(item_list 为空)",
          );
        },
        fetchViaDetail: async (opts) => {
          expect(opts.authDir).toBe("/accounts/acct-A/.auth/douyin");
          expect(opts.awemeId).toBe("cover-1");
          return {
            kind: "video",
            playUrl: "https://v/detail/cover-1",
            coverUrl: "https://img/detail/cover-1.jpg",
          };
        },
      },
    );

    expect(out).toEqual({ coverUrl: "https://img/detail/cover-1.jpg" });
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("[douyin-cover-backfill]"),
    );
  });

  it("网络或 HTTP 失败不盲目切登录态，保留原错误交给网关退避", async () => {
    const { fetchDouyinCoverUrl } = await import("./douyin-cdp");
    let detailCalls = 0;

    await expect(
      fetchDouyinCoverUrl(
        { awemeId: "cover-2", authDir: "/accounts/acct-A/.auth/douyin" },
        {
          fetchIesdouyin: async () => {
            throw new DouyinAudioFetchError(
              "fetchDouyinVideoUrl: iesdouyin HTTP 503 (aweme cover-2)",
            );
          },
          fetchViaDetail: async () => {
            detailCalls += 1;
            return { kind: "image-album" };
          },
        },
      ),
    ).rejects.toThrow(/HTTP 503/);
    expect(detailCalls).toBe(0);
  });

  it("登录态识别为图集时诚实返回无 coverUrl，由回填层跳过", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { fetchDouyinCoverUrl } = await import("./douyin-cdp");
    const out = await fetchDouyinCoverUrl(
      { awemeId: "cover-3", authDir: "/accounts/acct-A/.auth/douyin" },
      {
        fetchIesdouyin: async () => {
          throw new DouyinAudioFetchError(
            "parseDouyinVideoUrl: 未在页面中找到 window._ROUTER_DATA",
          );
        },
        fetchViaDetail: async () => ({ kind: "image-album" }),
      },
    );

    expect(out).toEqual({});
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// [T-235c] 指定收藏夹采集:parseCollectsList / parseCollectsVideoList 纯函数 +
//   fetchDouyinCollectsFolders / fetchDouyinCollectsVideos(fake context:
//   登录校验 / 验证码跳过 / cursor 分页聚合 / maxItems 截断)。
// ═══════════════════════════════════════════════════════════════════════════

// 真实 collects/list API 形状 fixture(collects_list[] + cursor/has_more/total_number)。
// collects_id 数字版是 19 位大整数 —— JSON 数字精度丢失,**必须用 collects_id_str**。
const COLLECTS_LIST_JSON = {
  status_code: 0,
  collects_list: [
    {
      collects_id: 7372169017362909000, // 数字版已精度丢失(...909000 ≠ 真 id)
      collects_id_str: "7372169017362909234",
      collects_name: "选题库",
      total_number: 12,
      last_collect_time: 1_799_990_000,
    },
    {
      // 缺 collects_id_str 的兜底路径 → String(collects_id)。
      collects_id: 123456,
      collects_name: "美食",
      total_number: 3,
    },
    // 无 id 的脏条目 → 跳过。
    { collects_name: "脏数据" },
  ],
  cursor: 20,
  has_more: 0,
  total_number: 2,
};

describe("[T-235c] parseCollectsList 纯函数", () => {
  it("collects_id_str 优先(数字版精度丢失);缺则 String(collects_id);无 id 跳过", async () => {
    const { parseCollectsList } = await import("./douyin-cdp");
    const out = parseCollectsList(COLLECTS_LIST_JSON);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      collectsId: "7372169017362909234", // _str 原值,不是精度丢失的 ...909000
      name: "选题库",
      totalCount: 12,
      lastCollectTime: 1_799_990_000,
    });
    expect(out[1]!.collectsId).toBe("123456");
    expect(out[1]!.lastCollectTime).toBe(0); // 缺字段兜底 0
  });

  it("脏 JSON / 空 collects_list → [](诚实空,不抛)", async () => {
    const { parseCollectsList } = await import("./douyin-cdp");
    expect(parseCollectsList(null)).toEqual([]);
    expect(parseCollectsList({ error: "x" })).toEqual([]);
    expect(parseCollectsList({ collects_list: [] })).toEqual([]);
  });
});

// 真实 collects/video/list API 形状 fixture(aweme_list[] + cursor/has_more)。
const COLLECTS_VIDEO_JSON = {
  status_code: 0,
  aweme_list: [
    {
      aweme_id: "7510000000000000001",
      desc: " 三个月涨粉 10 万的钩子公式 ",
      create_time: 1_799_992_000,
      statistics: { digg_count: 5600, comment_count: 210, collect_count: 890, share_count: 77 },
      author: { sec_uid: "MS4wLjAByy", nickname: "运营老王" },
      duration: 62_000,
    },
    // 字符串数字 + 缺字段兜底路径。
    {
      aweme_id: "7510000000000000002",
      desc: "直出条目",
      statistics: { digg_count: "3,400" },
      video: { duration: 30_000 }, // 顶层 duration 缺 → video.duration 兜底
    },
    // 无 aweme_id 脏条目 → 跳过。
    { desc: "脏数据" },
  ],
  cursor: 20,
  has_more: 1,
};

describe("[T-235c] parseCollectsVideoList 纯函数", () => {
  it("解析统计/作者/时长/发布时间;字符串数字归一;缺字段兜底 0/空串", async () => {
    const { parseCollectsVideoList } = await import("./douyin-cdp");
    const out = parseCollectsVideoList(COLLECTS_VIDEO_JSON);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      awemeId: "7510000000000000001",
      description: "三个月涨粉 10 万的钩子公式",
      diggCount: 5600,
      commentCount: 210,
      collectCount: 890,
      shareCount: 77,
      durationMs: 62_000,
      createTime: 1_799_992_000,
      authorSecUid: "MS4wLjAByy",
      authorNickname: "运营老王",
    });
    expect(out[1]!.diggCount).toBe(3400);
    expect(out[1]!.durationMs).toBe(30_000); // video.duration 兜底
    expect(out[1]!.authorNickname).toBe("");
  });

  it("脏 JSON / 空 aweme_list → [](诚实空,不抛)", async () => {
    const { parseCollectsVideoList } = await import("./douyin-cdp");
    expect(parseCollectsVideoList(null)).toEqual([]);
    expect(parseCollectsVideoList({ aweme_list: [] })).toEqual([]);
  });
});

// fake collects context:cookies 控登录态;evaluate 无参调用返 body 文本(验证码检测),
// 带参调用按序出队 fetchPages(cursor 分页;队列耗尽返最后一页)。照 makeSearchContext 范式。
function makeCollectsContext(opts: {
  loggedIn: boolean;
  bodyText?: string;
  fetchPages?: unknown[];
}) {
  const calls = {
    goto: 0,
    close: 0,
    fetch: 0,
    urls: [] as string[],
    cookieUrls: [] as string[],
  };
  const pages = opts.fetchPages ?? [COLLECTS_LIST_JSON];
  const page = {
    async goto(url: string) {
      calls.goto += 1;
      calls.urls.push(url);
      return null;
    },
    async waitForTimeout() {},
    async evaluate(fn: unknown, arg?: unknown) {
      // 带参 = 页内 fetch(记录请求 URL,按序出队);无参 = 验证码检测读 body。
      if (arg !== undefined) {
        calls.urls.push(String(arg));
        const idx = Math.min(calls.fetch, pages.length - 1);
        calls.fetch += 1;
        return pages[idx];
      }
      void fn;
      return opts.bodyText ?? "正常收藏页";
    },
  };
  const ctx = {
    pages: () => [page],
    newPage: async () => page,
    cookies: async (url: string) => {
      calls.cookieUrls.push(url);
      return opts.loggedIn ? [{ name: "sessionid" }] : [{ name: "other" }];
    },
    close: async () => {
      calls.close += 1;
    },
  };
  return { ctx, calls };
}

describe("[T-235c] fetchDouyinCollectsFolders(fake context)", () => {
  it("登录态在 → 导航收藏 tab + 页内 fetch → 解析收藏夹;context 关一次", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx, calls } = makeCollectsContext({ loggedIn: true });
    const out = await fetchDouyinCollectsFolders(
      { authDir: "/fake/.auth" },
      { openContext: async () => ctx },
    );
    expect(out).toHaveLength(2);
    expect(out[0]!.collectsId).toBe("7372169017362909234");
    expect(calls.goto).toBe(1);
    expect(calls.urls[0]).toContain("showTab=favorite_collection"); // 先导航建上下文
    expect(calls.close).toBe(1);
  });

  it("cursor 分页聚合:has_more=1 翻页,同夹去重,has_more=0 停", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const page1 = {
      status_code: 0,
      collects_list: [
        { collects_id_str: "f-1", collects_name: "选题库", total_number: 12 },
      ],
      cursor: 20,
      has_more: 1,
    };
    const page2 = {
      status_code: 0,
      collects_list: [
        { collects_id_str: "f-1", collects_name: "选题库", total_number: 12 }, // 重复 → 去重
        { collects_id_str: "f-2", collects_name: "灵感夹", total_number: 5 },
      ],
      cursor: 40,
      has_more: 0,
    };
    const { ctx, calls } = makeCollectsContext({
      loggedIn: true,
      fetchPages: [page1, page2],
    });
    const out = await fetchDouyinCollectsFolders(
      { authDir: "/fake/.auth" },
      { openContext: async () => ctx },
    );
    expect(out.map((f) => f.collectsId)).toEqual(["f-1", "f-2"]);
    expect(calls.fetch).toBe(2); // 恰好两页(has_more=0 即停)
    // 第二页带上第一页返回的 cursor。
    expect(calls.urls.some((u) => u.includes("cursor=20"))).toBe(true);
  });

  it("[T-520] 未登录 → 结构化 session-expired code(context 仍关闭)", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx, calls } = makeCollectsContext({ loggedIn: false });
    await expect(
      fetchDouyinCollectsFolders(
        { authDir: "/fake/.auth" },
        { openContext: async () => ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinFavoritesSessionExpiredError);
    expect(calls.close).toBe(1);
  });

  it("验证码命中(body 含「验证」)→ 返 [] 跳过,不硬闯", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx, calls } = makeCollectsContext({
      loggedIn: true,
      bodyText: "请完成安全验证后继续访问",
    });
    const out = await fetchDouyinCollectsFolders(
      { authDir: "/fake/.auth" },
      { openContext: async () => ctx },
    );
    expect(out).toEqual([]);
    expect(calls.fetch).toBe(0); // 验证码即停,不再打接口
  });

  it("[T-520] 严格读取命中验证码时抛结构化验证码错误", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx } = makeCollectsContext({
      loggedIn: true,
      bodyText: "请完成安全验证后继续访问",
    });
    await expect(
      fetchDouyinCollectsFolders(
        { authDir: "/fake/.auth", strictEvidence: true },
        { openContext: async () => ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinFavoritesCaptchaError);
  });

  it.each([
    ["缺 status_code", { collects_list: [] }],
    ["非数字 status_code", { status_code: "0", collects_list: [] }],
    ["非法列表结构", { status_code: 0, collects_list: null }],
    [
      "非空列表全部是无 id 脏条目",
      { status_code: 0, collects_list: [{ collects_name: "脏条目" }] },
    ],
  ])("[T-520] %s 必须失败，不能伪装真 0", async (_label, payload) => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx } = makeCollectsContext({
      loggedIn: true,
      fetchPages: [payload],
    });
    await expect(
      fetchDouyinCollectsFolders(
        { authDir: "/fake/.auth", strictEvidence: true },
        { openContext: async () => ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinFavoritesInvalidResponseError);
  });

  it("[T-520] 只有 status_code=0 + 合法空列表才是真 0", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const { ctx } = makeCollectsContext({
      loggedIn: true,
      fetchPages: [
        { status_code: 0, collects_list: [], cursor: 0, has_more: 0 },
      ],
    });
    await expect(
      fetchDouyinCollectsFolders(
        { authDir: "/fake/.auth", strictEvidence: true },
        { openContext: async () => ctx },
      ),
    ).resolves.toEqual([]);
  });

  it("[T-520] HTTP 200 内的登录业务码和其他非零业务码分别结构化", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const expired = makeCollectsContext({
      loggedIn: true,
      fetchPages: [
        { status_code: 8, status_msg: "用户未登录", collects_list: [] },
      ],
    });
    await expect(
      fetchDouyinCollectsFolders(
        { authDir: "/fake/.auth", strictEvidence: true },
        { openContext: async () => expired.ctx },
      ),
    ).rejects.toMatchObject({
      name: "DouyinFavoritesSessionExpiredError",
      code: "DOUYIN_FAVORITES_SESSION_EXPIRED",
      details: { upstreamStatusCode: 8 },
    });

    const upstream = makeCollectsContext({
      loggedIn: true,
      fetchPages: [
        {
          status_code: 2190008,
          status_msg: "service rejected",
          collects_list: [],
        },
      ],
    });
    await expect(
      fetchDouyinCollectsFolders(
        { authDir: "/fake/.auth", strictEvidence: true },
        { openContext: async () => upstream.ctx },
      ),
    ).rejects.toMatchObject({
      code: "DOUYIN_FAVORITES_UPSTREAM",
      details: { upstreamStatusCode: 2190008 },
    });
  });

  it("[T-520] 页内网络失败与浏览器档案锁分别结构化，日志不带原始错误", async () => {
    const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const network = makeCollectsContext({
      loggedIn: true,
      fetchPages: [
        {
          __creatorosFavoritesError: "network",
          raw: "cookie=sessionid-secret token=do-not-log",
        },
      ],
    });
    await expect(
      fetchDouyinCollectsFolders(
        {
          authDir: "/fake/.auth",
          strictEvidence: true,
          diagnostics: { requestId: "request-520", accountId: "account-1" },
        },
        { openContext: async () => network.ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinFavoritesNetworkError);

    await expect(
      fetchDouyinCollectsFolders(
        {
          authDir: "/fake/.auth",
          strictEvidence: true,
          diagnostics: { requestId: "request-521", accountId: "account-1" },
        },
        {
          openContext: async () => {
            throw new Error(
              "browserType.launchPersistentContext: SingletonLock profile in use secret-cookie",
            );
          },
        },
      ),
    ).rejects.toBeInstanceOf(DouyinFavoritesBrowserLockedError);

    const log = warn.mock.calls.flat().join(" ");
    expect(log).toContain("request-520");
    expect(log).toContain("request-521");
    expect(log).not.toContain("sessionid-secret");
    expect(log).not.toContain("do-not-log");
    expect(log).not.toContain("secret-cookie");
    warn.mockRestore();
  });

  it.each([
    [
      "登录失效",
      {
        name: "DouyinFavoritesSessionExpiredError",
        code: "DOUYIN_FAVORITES_SESSION_EXPIRED",
        details: { upstreamStatusCode: 8 },
      },
      "DOUYIN_FAVORITES_SESSION_EXPIRED",
    ],
    [
      "浏览器锁",
      {
        name: "BrowserLaunchError",
        code: "CHROMIUM_PROFILE_LOCKED",
      },
      "DOUYIN_FAVORITES_BROWSER_LOCKED",
    ],
    [
      "验证码",
      {
        name: "DouyinFavoritesCaptchaError",
        code: "DOUYIN_FAVORITES_CAPTCHA",
      },
      "DOUYIN_FAVORITES_CAPTCHA",
    ],
    [
      "网络",
      {
        name: "DouyinFavoritesNetworkError",
        code: "DOUYIN_FAVORITES_NETWORK",
      },
      "DOUYIN_FAVORITES_NETWORK",
    ],
    [
      "上游拒绝",
      {
        name: "DouyinFavoritesUpstreamError",
        code: "DOUYIN_FAVORITES_UPSTREAM",
        details: { upstreamStatusCode: 2190008 },
      },
      "DOUYIN_FAVORITES_UPSTREAM",
    ],
    [
      "响应非法",
      {
        name: "DouyinFavoritesInvalidResponseError",
        code: "DOUYIN_FAVORITES_INVALID_RESPONSE",
        details: { reason: "folders" },
      },
      "DOUYIN_FAVORITES_INVALID_RESPONSE",
    ],
  ])(
    "[T-536] 跨 chunk/序列化的%s错误按稳定 code 恢复，不降级 UnexpectedError",
    async (_label, serialized, expectedCode) => {
      const { fetchDouyinCollectsFolders } = await import("./douyin-cdp");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const wrapped = Object.assign(new Error("外层包装，不包含可猜测文案"), {
        cause: serialized,
      });
      const error = await fetchDouyinCollectsFolders(
        {
          authDir: "/fake/.auth",
          strictEvidence: true,
          diagnostics: {
            requestId: "request-536",
            traceId: "trace-536",
            accountId: "account-536",
          },
        },
        {
          openContext: async () => {
            throw wrapped;
          },
        },
      ).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: expectedCode });
      const log = warn.mock.calls.flat().join(" ");
      expect(log).toContain(`"code":"${expectedCode}"`);
      expect(log).toContain(`"name":"${(error as Error).name}"`);
      expect(log).toContain(`"requestId":"request-536"`);
      expect(log).toContain(`"traceId":"trace-536"`);
      expect(log).toContain(`"accountId":"account-536"`);
      expect(log).not.toContain("外层包装");
      warn.mockRestore();
    },
  );
});

describe("[T-235c] fetchDouyinCollectsVideos(fake context)", () => {
  // 造一页 n 条视频(awemeId 前缀区分页)。
  function videoPage(prefix: string, n: number, over: Record<string, unknown> = {}) {
    return {
      status_code: 0,
      aweme_list: Array.from({ length: n }, (_, i) => ({
        aweme_id: `${prefix}-${i}`,
        desc: `视频 ${prefix}-${i}`,
        statistics: { digg_count: 100 + i },
      })),
      cursor: 20,
      has_more: 1,
      ...over,
    };
  }

  it("[T-520] 视频列表同样要求数字 status_code 与合法 aweme_list", async () => {
    const { fetchDouyinCollectsVideos } = await import("./douyin-cdp");
    const { ctx } = makeCollectsContext({
      loggedIn: true,
      fetchPages: [{ status_code: 0, aweme_list: null, has_more: 0 }],
    });
    await expect(
      fetchDouyinCollectsVideos(
        {
          authDir: "/fake/.auth",
          collectsId: "folder-1",
          strictEvidence: true,
        },
        { openContext: async () => ctx },
      ),
    ).rejects.toMatchObject({
      code: "DOUYIN_FAVORITES_INVALID_RESPONSE",
      details: { reason: "videos" },
    });
  });

  it("分页聚合直到 has_more 假;请求 URL 带 collects_id", async () => {
    const { fetchDouyinCollectsVideos } = await import("./douyin-cdp");
    const { ctx, calls } = makeCollectsContext({
      loggedIn: true,
      fetchPages: [
        videoPage("p1", 20, { cursor: 20, has_more: 1 }),
        videoPage("p2", 5, { cursor: 40, has_more: 0 }),
      ],
    });
    const out = await fetchDouyinCollectsVideos(
      { authDir: "/fake/.auth", collectsId: "7372169017362909234" },
      { openContext: async () => ctx },
    );
    expect(out).toHaveLength(25);
    expect(calls.fetch).toBe(2);
    expect(
      calls.urls.some((u) => u.includes("collects_id=7372169017362909234")),
    ).toBe(true);
  });

  it("maxItems 截断:两页 40 条,maxItems=30 → 30 条即停", async () => {
    const { fetchDouyinCollectsVideos } = await import("./douyin-cdp");
    const { ctx } = makeCollectsContext({
      loggedIn: true,
      fetchPages: [
        videoPage("p1", 20, { cursor: 20, has_more: 1 }),
        videoPage("p2", 20, { cursor: 40, has_more: 1 }),
        videoPage("p3", 20, { cursor: 60, has_more: 1 }),
      ],
    });
    const out = await fetchDouyinCollectsVideos(
      { authDir: "/fake/.auth", collectsId: "f-1", maxItems: 30 },
      { openContext: async () => ctx },
    );
    expect(out).toHaveLength(30);
  });

  it("未登录 → DouyinNotLoggedInError;验证码 → 返 []", async () => {
    const { fetchDouyinCollectsVideos } = await import("./douyin-cdp");
    const notLogged = makeCollectsContext({ loggedIn: false });
    await expect(
      fetchDouyinCollectsVideos(
        { authDir: "/fake/.auth", collectsId: "f-1" },
        { openContext: async () => notLogged.ctx },
      ),
    ).rejects.toBeInstanceOf(DouyinNotLoggedInError);
    const captcha = makeCollectsContext({
      loggedIn: true,
      bodyText: "安全验证",
    });
    const out = await fetchDouyinCollectsVideos(
      { authDir: "/fake/.auth", collectsId: "f-1" },
      { openContext: async () => captcha.ctx },
    );
    expect(out).toEqual([]);
  });
});

describe('T-951 大账号作品目录',()=>{
 it('默认翻页能读取1200条而非40轮截断',async()=>{
  const pages=Array.from({length:100},(_,p)=>Array.from({length:12},(_,i)=>({aweme_id:`large-${p*12+i}`})));
  const f=makeFakeMetricsContext(pages,true,{completeAfterLast:true});const result=await fetchDouyinMetrics({authDir:'/isolated-fake',capturedAt:'2026-09-11T00:00:00.000Z'},{openContext:f.openContext});
  expect(result.records).toHaveLength(1200);expect(result.incomplete).toBeUndefined();expect(f.calls.close).toBe(1);
 });
 it('人为翻页预算到顶仍返回已有记录，并明确未完成',async()=>{
  const f=makeFakeMetricsContext([[{aweme_id:'a'}],[{aweme_id:'b'}],[{aweme_id:'c'}]]);
  const result=await fetchDouyinMetrics({authDir:'/isolated-fake',capturedAt:'2026-09-11T00:00:00.000Z',maxPages:1},{openContext:f.openContext});
  expect(result.records).toHaveLength(2);expect(result).toMatchObject({incomplete:true});
 });
});

it('T-951 等待延迟响应体解析完成才判断无新页或关闭浏览器',async()=>{
 const f=makeFakeMetricsContext([[{aweme_id:'slow-a'}],[{aweme_id:'slow-b'}]],true,{decodeDelayMs:20,completeAfterLast:true});
 const result=await fetchDouyinMetrics({authDir:'/isolated-fake',capturedAt:'2026-09-11T00:00:00.000Z'},{openContext:f.openContext});
 expect(result.records).toHaveLength(2);expect(result.incomplete).toBeUndefined();expect(f.calls.close).toBe(1);
});
