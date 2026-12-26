import * as React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WebSessionVaultCard } from "./web-session-vault-card";

const SCOPE_HEADER = "X-CreatorOS-Vault-Scope";
const WINDOW_HEADER = "X-CreatorOS-Vault-Window";
const OWNER_A = "a".repeat(64);
const OWNER_B = "b".repeat(64);
const OLD_STORAGE_KEY = "creatoros.settings.web-session-status.v1";
const cacheKey = (owner: string) => "creatoros.settings.web-session-status.v2." + owner;
const STATUS_STORAGE_KEY = cacheKey(OWNER_A);

const SESSIONS = [
  { domain: "chatgpt.com", lastLoginAt: "2026-07-22T09:19:00.000Z" },
  { domain: "zhihu.com", lastLoginAt: "2026-07-22T09:18:00.000Z" },
];

function jsonResponse(body: unknown, owner: string | null = OWNER_A): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(owner ? {[SCOPE_HEADER]:owner} : {}),
    json: async () => body,
  } as Response;
}

function requestedActions(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((call) => {
    const init = call[1] as RequestInit;
    return (JSON.parse(String(init.body)) as { action: string }).action;
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function delayedResponse() {
  let resolve!: (body: unknown) => void;
  const response = new Promise<Response>(done => { resolve = body => done(jsonResponse(body)); });
  return {response, resolve};
}

describe("T-1506 重新加载网站列表", () => {
  const reload = {name:"重新加载网站列表"};
  const domain = SESSIONS[0]!.domain;

  it.each([0, 2])("首次读取时不假报零个网站，回读 %i 项后再提供对应操作", async (count) => {
    const pending = delayedResponse();
    const fetchMock = vi.fn(() => pending.response);
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard />);
    const input = view.container.querySelector<HTMLInputElement>('[data-slot="web-session-url-input"]')!;
    const expand = { name: "展开网站列表" };
    const login = view.getByRole("button", { name: "登录" });
    expect(view.container.textContent).not.toContain("0 个网站");
    expect(view.container.textContent).not.toContain("还没有登录任何网站");
    expect(view.queryByRole("button", expand)).toBeNull();
    expect(view.queryByRole("button", { name: "刷新全部网站状态" })).toBeNull();
    expect(view.getByRole("status")).toHaveTextContent("正在读取网站列表");
    fireEvent.change(input, { target: { value: "https://" + domain } });
    expect(login).toBeDisabled();
    await act(async () => { pending.resolve({ sessions: SESSIONS.slice(0, count) }); });
    expect(view.container.textContent).not.toContain("正在读取网站列表");
    if (count === 0) {
      expect(view.container.textContent).toContain("还没有登录任何网站");
      expect(view.queryByRole("button", expand)).toBeNull();
    } else {
      expect(view.getByRole("button", expand)).toHaveTextContent("2 个网站");
      expect(view.getByRole("button", { name: "刷新全部网站状态" })).toBeEnabled();
    }
    expect(input).toHaveValue("https://" + domain);
    expect(login).toBeEnabled();
    expect(requestedActions(fetchMock)).toEqual(["list"]);
  });

  it.each([["我登好了","loginConfirm"],["取消","loginCancel"]] as const)("T-1506 窗口过期前后点击%s，普通失败不丢标记，过期只撤下确认条", async (button, action) => {
    const cache = JSON.stringify({[domain]:{loggedIn:true,checkedAt:"2026-07-24T10:00:00.000Z"}});
    window.localStorage.setItem(STATUS_STORAGE_KEY,cache);
    const opened = jsonResponse({domain,pending:true});
    opened.headers.set(WINDOW_HEADER,"window-a");
    const replaced = jsonResponse({domain,pending:true});
    replaced.headers.set(WINDOW_HEADER,"window-b");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({sessions:SESSIONS}))
      .mockResolvedValueOnce(opened)
      .mockResolvedValueOnce(Object.assign(jsonResponse({error:"暂时无法关闭"}),{ok:false,status:500}))
      .mockResolvedValueOnce(Object.assign(jsonResponse({error:"窗口已过期"}),{ok:false,status:412}))
      .mockResolvedValueOnce(replaced)
      .mockResolvedValueOnce(jsonResponse({domain,cancelled:true}));
    vi.stubGlobal("fetch",fetchMock);
    const view = render(<WebSessionVaultCard/>);
    await view.findByText(domain);
    fireEvent.change(view.container.querySelector('[data-slot="web-session-url-input"]')!,{target:{value:"https://" + domain}});
    const click = (name:string) => act(async () => {fireEvent.click(view.getByRole("button",{name}));});
    await click("登录");
    await click(button);
    expect(view.getByRole("button",{name:button})).toBeEnabled();
    await click(button);
    expect(view.queryByRole("button",{name:"我登好了"})).toBeNull();
    expect(view.container.textContent).toContain("重新打开");
    expect(view.container.textContent).toContain("已登录 1");
    expect(view.container.textContent).toContain("zhihu.com");
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBe(cache);
    await click("登录");
    await click("取消");
    expect(requestedActions(fetchMock)).toEqual(["list","login",action,action,"login","loginCancel"]);
    expect(fetchMock.mock.calls.map(([,init]) => new Headers(init.headers).get(WINDOW_HEADER)))
      .toEqual([null,null,"window-a","window-a",null,"window-b"]);
    expect(fetchMock.mock.calls.every(([,init]) => !String(init.body).includes("window-"))).toBe(true);
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBe(cache);
  });

  it("T-1506 窗口过期回执属于另一分区时不操作当前登录栏", async () => {
    const opened = jsonResponse({domain,pending:true});
    opened.headers.set(WINDOW_HEADER,"window-a");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({sessions:SESSIONS}))
      .mockResolvedValueOnce(opened)
      .mockResolvedValueOnce(Object.assign(jsonResponse({error:"窗口过期"},OWNER_B),{ok:false,status:412}));
    vi.stubGlobal("fetch",fetchMock);
    const view = render(<WebSessionVaultCard/>);
    await view.findByText(domain);
    fireEvent.change(view.container.querySelector('[data-slot="web-session-url-input"]')!,{target:{value:"https://" + domain}});
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"登录"}));});
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"取消"}));});
    expect(view.getByRole("button",{name:"取消"})).toBeEnabled();
    expect(view.getByRole("button",reload)).toBeEnabled();
    expect(view.container.textContent).toContain("当前登录身份需要重新核对");
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBeNull();
    expect(requestedActions(fetchMock)).toEqual(["list","login","loginCancel"]);
  });

  it("首次列表失败时可就地重试，重复点击只重读一次列表，不自动探测或打开登录", async () => {
    const pending = delayedResponse();
    const fetchMock = vi.fn(async (_url:string, _init?:RequestInit) => pending.response)
      .mockRejectedValueOnce(new Error("暂时无法读取数据库"));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard/>);
    const button = await view.findByRole("button",reload);
    expect(view.container.textContent).not.toContain("0 个网站");
    expect(view.container.textContent).not.toContain("还没有登录任何网站");
    expect(view.container.textContent).not.toContain("正在读取网站列表");
    expect(view.queryByRole("button", { name: "展开网站列表" })).toBeNull();
    const input = view.container.querySelector('[data-slot="web-session-url-input"]')!;
    fireEvent.change(input,{target:{value:"https://" + domain}});
    const login = view.getByRole("button",{name:"登录"});
    expect(login).toBeDisabled();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(requestedActions(fetchMock)).toEqual(["list","list"]);
    await act(async () => {pending.resolve({sessions:SESSIONS});});
    expect(view.container.textContent).toContain("2 个网站");
    expect(view.container.textContent).not.toContain("未能加载网站列表");
    expect(login).toBeEnabled();
    expect(requestedActions(fetchMock)).toEqual(["list","list"]);
  });

  it("登录已确认但列表暂时失败，保留原站点并允许单独重读列表，不重复确认", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({sessions:[SESSIONS[1]]}))
      .mockResolvedValueOnce(jsonResponse({domain,pending:true}))
      .mockResolvedValueOnce(jsonResponse({domain,loggedIn:true}))
      .mockResolvedValueOnce(Object.assign(jsonResponse({error:"故障"}), {ok:false,status:500}))
      .mockResolvedValueOnce(jsonResponse({sessions:SESSIONS}));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard/>);
    await view.findByText("zhihu.com");
    fireEvent.change(view.container.querySelector('[data-slot="web-session-url-input"]')!,{target:{value:"https://" + domain}});
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"登录"}));});
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"我登好了"}));});
    expect(view.container.textContent).toContain("1 个网站");
    expect(view.container.textContent).toContain("网站列表未更新");
    await act(async () => {fireEvent.click(view.getByRole("button",reload));});
    expect(view.container.textContent).toContain("2 个网站");
    expect(view.container.textContent).toContain("已登录 1");
    expect(view.container.textContent).not.toContain("网站列表未更新");
    expect(requestedActions(fetchMock)).toEqual(["list","login","loginConfirm","list","list"]);
  });

  it("身份变更需本人确定重载，重建视图后旧登录确认不能写缓存或再次取列表", async () => {
    const oldConfirm = delayedResponse();
    const oldCache = JSON.stringify({[domain]:{loggedIn:false,checkedAt:"2026-07-24T10:00:00.000Z"}});
    window.localStorage.setItem(STATUS_STORAGE_KEY,oldCache);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({sessions:SESSIONS}))
      .mockResolvedValueOnce(jsonResponse({domain,pending:true}))
      .mockReturnValueOnce(oldConfirm.response)
      .mockResolvedValueOnce(Object.assign(jsonResponse({error:"用户已变化"},OWNER_B),{ok:false,status:409}))
      .mockResolvedValueOnce(jsonResponse({sessions:[SESSIONS[0]]},OWNER_B))
      .mockResolvedValueOnce(jsonResponse({domain,loggedIn:true},OWNER_B));
    vi.stubGlobal("fetch",fetchMock);
    const view = render(<WebSessionVaultCard/>);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button",{name:"展开网站列表"}));
    fireEvent.change(view.container.querySelector('[data-slot="web-session-url-input"]')!,{target:{value:"https://" + domain}});
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"登录"}));});
    fireEvent.click(view.getByRole("button",{name:"我登好了"}));
    await act(async () => {
      fireEvent.click(view.container.querySelector('[data-domain="zhihu.com"] [data-slot="web-session-remove"]')!);
    });
    expect(requestedActions(fetchMock)).toEqual(["list","login","loginConfirm","remove"]);
    await act(async () => {fireEvent.click(view.getByRole("button",reload));});
    expect(view.container.textContent).toContain("未检查 1");
    expect(view.container.textContent).not.toContain("zhihu.com");
    expect(view.container.querySelector('[data-slot="web-session-login-confirm"]')).toBeNull();
    expect(view.container.querySelector('[data-slot="web-session-url-input"]')).toHaveValue("");
    await act(async () => {oldConfirm.resolve({domain,loggedIn:true});});
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBe(oldCache);
    expect(window.localStorage.getItem(cacheKey(OWNER_B))).toBeNull();
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"刷新全部网站状态"}));});
    expect(requestedActions(fetchMock)).toEqual(["list","login","loginConfirm","remove","list","status"]);
    expect(fetchMock.mock.calls.map(([,init])=>new Headers(init.headers).get(SCOPE_HEADER)))
      .toEqual([null,OWNER_A,OWNER_A,OWNER_A,null,OWNER_B]);
    expect(JSON.parse(window.localStorage.getItem(cacheKey(OWNER_B))!)[domain].loggedIn).toBe(true);
  });

  it("服务端明确拒绝旧用户后立即停止旧检查与操作，手动重载前不再发请求", async () => {
    const status = delayedResponse();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({sessions:SESSIONS}))
      .mockReturnValueOnce(status.response)
      .mockResolvedValueOnce(Object.assign(jsonResponse({},OWNER_B),{ok:false,status:409}));
    vi.stubGlobal("fetch",fetchMock);
    const view = render(<WebSessionVaultCard/>);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button",{name:"展开网站列表"}));
    fireEvent.click(view.getByRole("button",{name:"刷新全部网站状态"}));
    await act(async () => {
      fireEvent.click(view.container.querySelector('[data-domain="zhihu.com"] [data-slot="web-session-remove"]')!);
    });
    await act(async () => {status.resolve({domain,loggedIn:true});});
    expect(view.getByRole("button",reload)).toBeEnabled();
    expect(view.container.textContent).not.toContain(domain);
    expect(view.queryByRole("button",{name:"移除"})).toBeNull();
    expect(requestedActions(fetchMock)).toEqual(["list","status","remove"]);
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBeNull();
  });

  it("移除结果未确认时只重新读取网站列表，不重复移除", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({sessions:[SESSIONS[0]]}))
      .mockResolvedValueOnce(jsonResponse({removed:false}))
      .mockResolvedValueOnce(jsonResponse({sessions:[]}));
    vi.stubGlobal("fetch",fetchMock);
    const view = render(<WebSessionVaultCard/>);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button",{name:"展开网站列表"}));
    await act(async () => {fireEvent.click(view.getByRole("button",{name:"移除"}));});
    await act(async () => {fireEvent.click(view.getByRole("button",reload));});
    expect(view.container.textContent).toContain("还没有登录任何网站");
    expect(view.container.textContent).not.toContain("已移除");
    expect(requestedActions(fetchMock)).toEqual(["list","remove","list"]);
  });
});

describe("T-1506 网站登录取消回执", () => {
  async function openLogin(cancel: () => Promise<Response>) {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      if (action === "list") return jsonResponse({sessions: SESSIONS});
      if (action === "login") return jsonResponse({domain:"chatgpt.com", pending:true});
      if (action === "loginCancel") return cancel();
      throw new Error("意外请求");
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard />);
    await waitFor(() => expect(view.container.textContent).toContain("2 个网站"));
    fireEvent.click(view.getByRole("button", {name:"展开网站列表"}));
    fireEvent.click(view.container.querySelector('[data-domain="chatgpt.com"] [data-slot="web-session-relogin"]')!);
    const button = await view.findByRole("button", {name:"取消"});
    return {...view, button, fetchMock};
  }

  it.each(["HTTP 500", "非 JSON", "cancelled=false", "网络错误"])("%s 不误报已取消，保留按钮供本人重试", async failure => {
    const cancel = vi.fn(async () => jsonResponse({domain:"chatgpt.com", cancelled:true}))
      .mockImplementationOnce(async () => {
        if (failure === "HTTP 500") return Object.assign(jsonResponse({error:"窗口尚未关闭"}), {ok:false, status:500});
        if (failure === "非 JSON") return Object.assign(jsonResponse({}), {json: async () => { throw new SyntaxError(); }});
        if (failure === "网络错误") throw new TypeError("Failed to fetch");
        return jsonResponse({domain:"chatgpt.com", cancelled:false});
      });
    const {button, fetchMock, container, getByRole} = await openLogin(cancel);
    await act(async () => { fireEvent.click(button); });
    expect(container.textContent).not.toContain("已取消登录");
    expect(container.querySelector('[data-slot="web-session-feedback"]')?.textContent).toContain("重试");
    const retry = getByRole("button", {name:"取消"});
    expect(retry.hasAttribute("disabled")).toBe(false);
    await act(async () => { fireEvent.click(retry); });
    expect(container.textContent).toContain("已取消登录");
    expect(container.querySelector('[data-slot="web-session-login-confirm"]')).toBeNull();
    expect(requestedActions(fetchMock)).toEqual(["list","login","loginCancel","loginCancel"]);
    expect(fetchMock.mock.calls.map(([,init]) => new Headers(init?.headers).get(SCOPE_HEADER)))
      .toEqual([null, OWNER_A, OWNER_A, OWNER_A]);
  });

  it("取消在途保持窗口提示，避免同域重复操作，其他网站仍可移除", async () => {
    const waiting = delayedResponse();
    const {button, container, fetchMock} = await openLogin(() => waiting.response);
    fireEvent.click(button);
    expect(container.textContent).not.toContain("已取消登录");
    const disabled = (slot: string) => container.querySelector<HTMLButtonElement>(slot)?.disabled;
    expect(disabled('[data-slot="web-session-login-cancel-btn"]')).toBe(true);
    expect(disabled('[data-slot="web-session-login-confirm-btn"]')).toBe(true);
    expect(disabled('[data-domain="chatgpt.com"] [data-slot="web-session-remove"]')).toBe(true);
    expect(disabled('[data-domain="zhihu.com"] [data-slot="web-session-remove"]')).toBe(false);
    fireEvent.click(button);
    await act(async () => { waiting.resolve({domain:"chatgpt.com", cancelled:true}); });
    expect(container.textContent).toContain("已取消登录");
    expect(requestedActions(fetchMock)).toEqual(["list","login","loginCancel"]);
  });
});

describe("T-1506 网站状态刷新与移除重叠", () => {
  it.each([
    ["已完成移除，跳过未开始的网站", "zhihu.com", true],
    ["已完成移除，忽略迟到的同域状态", "chatgpt.com", true],
    ["移除未确认，保留后续状态检查", "zhihu.com", false],
  ] as const)("%s，其他网站仍继续检查", async (_name, removing, removed) => {
    const first = delayedResponse();
    const sessions = [...SESSIONS, {domain:"other.example.org", lastLoginAt:null}];
    const checked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const {action, domain} = JSON.parse(String(init?.body));
      if (action === "list") return jsonResponse({sessions});
      if (action === "remove") return jsonResponse({removed});
      if (action !== "status") throw new Error("意外请求");
      checked.push(domain);
      return domain === "chatgpt.com" ? first.response : jsonResponse({domain, loggedIn:true});
    }));
    const {container, getByRole} = render(<WebSessionVaultCard />);
    await waitFor(() => expect(container.textContent).toContain("3 个网站"));
    fireEvent.click(getByRole("button", {name:"展开网站列表"}));
    const refresh = getByRole("button", {name:"刷新全部网站状态"});
    fireEvent.click(refresh);
    expect(checked).toEqual(["chatgpt.com"]);
    const row = '[data-domain="' + removing + '"]';
    await act(async () => { fireEvent.click(container.querySelector(row + ' [data-slot="web-session-remove"]')!); });
    expect(!!container.querySelector(row)).toBe(!removed);
    await act(async () => { first.resolve({domain:"chatgpt.com", loggedIn:true}); });
    expect(refresh.hasAttribute("disabled")).toBe(false);
    expect(checked).toEqual(removed && removing === "zhihu.com" ?
      ["chatgpt.com", "other.example.org"] : ["chatgpt.com","zhihu.com","other.example.org"]);
    const stored = JSON.parse(window.localStorage.getItem(STATUS_STORAGE_KEY) ?? "{}");
    expect(stored[removing]?.loggedIn).toBe(removed ? undefined : true);
    expect(stored["other.example.org"]?.loggedIn).toBe(true);
    expect(container.textContent).toContain(removed ? "已移除" : "未能确认移除");
  });
});

describe("T-1506 登录与旧检查回执", () => {
  const domain = SESSIONS[0]!.domain;

  it("首份列表尚未返回时点击登录或按回车，不会发送无分区操作", async () => {
    const list = delayedResponse();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      JSON.parse(String(init?.body)).action === "list" ? list.response : jsonResponse({domain, pending:true}));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard />);
    const input = view.container.querySelector('[data-slot="web-session-url-input"]')!;
    fireEvent.change(input, {target:{value:"https://" + domain}});
    const login = view.getByRole("button", {name:"登录"});
    await act(async () => { fireEvent.click(login); fireEvent.keyDown(input, {key:"Enter"}); });
    expect(requestedActions(fetchMock)).toEqual(["list"]);
    await act(async () => { list.resolve({sessions:[]}); });
    await act(async () => { fireEvent.click(login); });
    expect(requestedActions(fetchMock)).toEqual(["list","login"]);
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get(SCOPE_HEADER)).toBe(OWNER_A);
  });

  it("首份列表解析失败不能当成无分区的正常服务", async () => {
    const fetchMock = vi.fn(async () => Object.assign(jsonResponse({}, null), {
      json: async () => { throw new SyntaxError(); },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard />);
    const input = view.container.querySelector('[data-slot="web-session-url-input"]')!;
    await act(async () => { fireEvent.change(input, {target:{value:"https://" + domain}}); });
    await act(async () => { fireEvent.keyDown(input, {key:"Enter"}); });
    expect(requestedActions(fetchMock)).toEqual(["list"]);
    expect(view.container.textContent).toContain("刷新页面");
  });

  it("等待登录确认时只跳过同域，其他网站继续刷新", async () => {
    const checked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === "list") return jsonResponse({sessions:SESSIONS});
      if (body.action === "login") return jsonResponse({domain, pending:true});
      checked.push(body.domain);
      return jsonResponse({domain:body.domain, loggedIn:false});
    }));
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button", {name:"展开网站列表"}));
    await act(async () => { fireEvent.click(view.getAllByRole("button", {name:"重新登录"})[0]!); });
    await act(async () => { fireEvent.click(view.getByRole("button", {name:"刷新全部网站状态"})); });
    expect(checked).toEqual(["zhihu.com"]);
    expect(view.container.textContent).toContain("未检查 1");
  });

  it("确认后的旧列表迟到，不能带回期间成功移除的其他网站", async () => {
    const afterConfirm = delayedResponse();
    let loaded = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      if (action === "list") {
        if (loaded) return afterConfirm.response;
        loaded = true;
        return jsonResponse({sessions:SESSIONS});
      }
      if (action === "login") return jsonResponse({domain, pending:true});
      if (action === "loginConfirm") return jsonResponse({domain, loggedIn:true});
      return jsonResponse({removed:true});
    }));
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button", {name:"展开网站列表"}));
    await act(async () => { fireEvent.click(view.getAllByRole("button", {name:"重新登录"})[0]!); });
    await act(async () => { fireEvent.click(view.getByRole("button", {name:"我登好了"})); });
    await act(async () => { fireEvent.click(view.getAllByRole("button", {name:"移除"})[1]!); });
    expect(view.queryByText("zhihu.com")).toBeNull();
    await act(async () => { afterConfirm.resolve({sessions:SESSIONS}); });
    expect(view.queryByText("zhihu.com")).toBeNull();
    expect(view.container.textContent).toContain("已登录 1");
  });

  it.each(["直接重登", "移除后重登"])("%s已成功，旧状态迟到不能覆盖新徽标或缓存", async action => {
    const status = delayedResponse();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      switch (JSON.parse(String(init?.body)).action) {
        case "list": return jsonResponse({sessions:[SESSIONS[0]]});
        case "status": return status.response;
        case "remove": return jsonResponse({removed:true});
        case "login": return jsonResponse({domain, pending:true});
        case "loginConfirm": return jsonResponse({domain, loggedIn:true});
        default: throw new Error("意外请求");
      }
    }));
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button", {name:"刷新全部网站状态"}));
    if (action === "移除后重登") {
      fireEvent.click(view.getByRole("button", {name:"展开网站列表"}));
      await act(async () => { fireEvent.click(view.getByRole("button", {name:"移除"})); });
      expect(view.container.textContent).toContain("已移除");
    }
    fireEvent.change(view.container.querySelector('[data-slot="web-session-url-input"]')!, {target:{value:"https://" + domain}});
    await act(async () => { fireEvent.click(view.getByRole("button", {name:"登录"})); });
    await act(async () => { fireEvent.click(view.getByRole("button", {name:"我登好了"})); });
    expect(view.container.textContent).toContain("已登录 1");
    await act(async () => { status.resolve({domain, loggedIn:false}); });
    expect(view.container.textContent).toContain("已登录 1");
    expect(JSON.parse(window.localStorage.getItem(STATUS_STORAGE_KEY)!)[domain].loggedIn).toBe(true);
  });

  it.each(["status","loginConfirm"])("%s 回执缺失、越区或格式异常时保留已有徽标", async operation => {
    const previous = JSON.stringify({[domain]:{loggedIn:true, checkedAt:"2026-07-24T10:00:00.000Z"}});
    window.localStorage.setItem(STATUS_STORAGE_KEY, previous);
    const results = [
      jsonResponse({domain, loggedIn:false}, null),
      jsonResponse({domain, loggedIn:false}, OWNER_B),
      jsonResponse({domain, loggedIn:"false"}),
      Object.assign(jsonResponse({}), {json: async () => { throw new SyntaxError(); }}),
    ];
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      if (action === "list") return jsonResponse({sessions:[SESSIONS[0]]});
      if (action === "login") return jsonResponse({domain, pending:true});
      if (action !== operation) throw new Error("意外请求");
      return results[attempts++]!;
    }));
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    if (operation === "loginConfirm") {
      fireEvent.click(view.getByRole("button", {name:"展开网站列表"}));
      await act(async () => { fireEvent.click(view.getByRole("button", {name:"重新登录"})); });
    }
    const name = operation === "status" ? "刷新全部网站状态" : "我登好了";
    for (let i = 0; i < results.length; i++) {
      await act(async () => { fireEvent.click(view.getByRole("button", {name})); });
      expect(attempts).toBe(i + 1);
      expect(view.container.textContent).toContain("已登录 1");
      expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBe(previous);
    }
  });
});

describe("T-1506 网站徽标按登录用户隔离", () => {
  const domain = SESSIONS[0]!.domain;
  const loggedIn = {[domain]: {loggedIn:true, checkedAt:"2026-07-24T10:00:00.000Z"}};

  it("两个用户访问同一域，刷新和移除带本页分区，只更改自己的徽标", async () => {
    let owner = OWNER_A;
    const requests: Array<[string, string | null]> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      requests.push([action, new Headers(init?.headers).get(SCOPE_HEADER)]);
      if (action === "list") return jsonResponse({sessions:[SESSIONS[0]]}, owner);
      if (action === "remove") return jsonResponse({removed:true}, owner);
      return jsonResponse({domain, loggedIn:owner === OWNER_A}, owner);
    }));
    const a = render(<WebSessionVaultCard />);
    await a.findByText(domain);
    await act(async () => { fireEvent.click(a.getByRole("button", {name:"刷新全部网站状态"})); });
    expect(a.container.textContent).toContain("已登录 1");
    a.unmount();
    owner = OWNER_B;
    const b = render(<WebSessionVaultCard />);
    await b.findByText(domain);
    expect(b.container.textContent).toContain("未检查 1");
    await act(async () => { fireEvent.click(b.getByRole("button", {name:"刷新全部网站状态"})); });
    expect(b.container.textContent).toContain("需重登 1");
    expect(b.container.textContent).not.toContain(OWNER_B);
    fireEvent.click(b.getByRole("button", {name:"展开网站列表"}));
    await act(async () => { fireEvent.click(b.getByRole("button", {name:"移除"})); });
    b.unmount();
    owner = OWNER_A;
    const back = render(<WebSessionVaultCard />);
    await back.findByText(domain);
    expect(back.container.textContent).toContain("已登录 1");
    expect(requests).toEqual([
      ["list", null], ["status", OWNER_A], ["list", null],
      ["status", OWNER_B], ["remove", OWNER_B], ["list", null],
    ]);
  });

  it("旧版无主缓存不能带入已核验分区，挂载只读列表", async () => {
    window.localStorage.setItem(OLD_STORAGE_KEY, JSON.stringify(loggedIn));
    const fetchMock = vi.fn(async () => jsonResponse({sessions:[SESSIONS[0]]}));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    expect(view.container.textContent).toContain("未检查 1");
    expect(requestedActions(fetchMock)).toEqual(["list"]);
  });

  it.each([null, "invalid", "C".repeat(64)])("分区 %s 不可信时只在本页显示刷新结果", async owner => {
    window.localStorage.setItem(OLD_STORAGE_KEY, JSON.stringify(loggedIn));
    window.localStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify(loggedIn));
    const requests: Array<[string, string | null]> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      requests.push([action, new Headers(init?.headers).get(SCOPE_HEADER)]);
      return jsonResponse(action === "list" ? {sessions:[SESSIONS[0]]} : {domain, loggedIn:false}, owner);
    }));
    const initial = render(<WebSessionVaultCard />);
    await initial.findByText(domain);
    expect(initial.container.textContent).toContain("未检查 1");
    await act(async () => { fireEvent.click(initial.getByRole("button", {name:"刷新全部网站状态"})); });
    expect(initial.container.textContent).toContain("需重登 1");
    initial.unmount();
    const next = render(<WebSessionVaultCard />);
    await next.findByText(domain);
    expect(next.container.textContent).toContain("未检查 1");
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBe(JSON.stringify(loggedIn));
    expect(window.localStorage.getItem(OLD_STORAGE_KEY)).toBe(JSON.stringify(loggedIn));
    expect(window.localStorage.length).toBe(2);
    expect(requests).toEqual([["list",null], ["status",null], ["list",null]]);
  });

  it.each(["remove", "status"])("%s 即使返回成功，分区变化也不能更改原页和缓存", async action => {
    window.localStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify(loggedIn));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      if (request.action === "list") return jsonResponse({sessions:[SESSIONS[0]]});
      return jsonResponse(action === "remove" ? {removed:true} : {domain, loggedIn:false}, OWNER_B);
    }));
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    fireEvent.click(view.getByRole("button", {name:"展开网站列表"}));
    await act(async () => {
      fireEvent.click(view.getByRole("button", {name:action === "remove" ? "移除" : "刷新全部网站状态"}));
    });
    expect(view.container.textContent).toContain("已登录 1");
    expect(view.container.textContent).toContain(domain);
    expect(view.container.textContent).not.toContain(OWNER_B);
    expect(window.localStorage.getItem(STATUS_STORAGE_KEY)).toBe(JSON.stringify(loggedIn));
    expect(window.localStorage.getItem(cacheKey(OWNER_B))).toBeNull();
  });

  it("身份已切换的 409 不重复发请求，不展示分区值", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      if (action === "list") return jsonResponse({sessions:SESSIONS});
      return Object.assign(jsonResponse({error:OWNER_B}, OWNER_B), {ok:false, status:409});
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<WebSessionVaultCard />);
    await view.findByText(domain);
    await act(async () => { fireEvent.click(view.getByRole("button", {name:"刷新全部网站状态"})); });
    expect(requestedActions(fetchMock)).toEqual(["list","status"]);
    expect(view.container.textContent).toContain("刷新页面");
    expect(view.container.textContent).not.toContain(OWNER_B);
  });
});

describe("WebSessionVaultCard 状态缓存", () => {
  it.each([false, undefined, true])("移除回执为 %s，只在明确成功时清除显示和缓存", async removed => {
    const cache = { loggedIn: true, checkedAt: "2026-07-24T10:00:00.000Z" };
    window.localStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify({"chatgpt.com":cache, "zhihu.com":cache}));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const {action} = JSON.parse(String(init?.body));
      return jsonResponse(action === "list" ? { sessions: SESSIONS } : { removed });
    });
    vi.stubGlobal("fetch", fetchMock);
    const {container, getByRole} = render(<WebSessionVaultCard />);
    await waitFor(() => expect(container.textContent).toContain("2 个网站"));
    fireEvent.click(getByRole("button", {name:"展开网站列表"}));
    const row = '[data-domain="chatgpt.com"]';
    fireEvent.click(container.querySelector(row + ' [data-slot="web-session-remove"]')!);
    await waitFor(() => expect(container.querySelector('[data-slot="web-session-feedback"]')?.textContent)
      .toContain(removed ? "已移除 chatgpt.com" : "未能确认移除 chatgpt.com"));
    expect(!!container.querySelector(row)).toBe(!removed);
    const stored = JSON.parse(window.localStorage.getItem(STATUS_STORAGE_KEY)!);
    expect(stored["chatgpt.com"]).toEqual(removed ? undefined : cache);
    expect(stored["zhihu.com"]).toEqual(cache);
    expect(requestedActions(fetchMock)).toEqual(["list","remove"]);
  });

  it("重复挂载只读取 list + 本机缓存，不自动逐站调用 status", async () => {
    window.localStorage.setItem(
      STATUS_STORAGE_KEY,
      JSON.stringify({
        "chatgpt.com": {
          loggedIn: true,
          checkedAt: "2026-07-24T10:00:00.000Z",
        },
        "zhihu.com": {
          loggedIn: false,
          checkedAt: "2026-07-24T10:01:00.000Z",
        },
      }),
    );
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const action = (JSON.parse(String(init?.body)) as { action: string }).action;
      if (action === "list") return jsonResponse({ sessions: SESSIONS });
      return jsonResponse({ loggedIn: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = render(<WebSessionVaultCard />);
    await waitFor(() => expect(first.container.textContent).toContain("chatgpt.com"));
    expect(requestedActions(fetchMock)).toEqual(["list"]);
    expect(first.container.textContent).toContain("已登录");
    expect(first.container.textContent).toContain("需重登");

    first.unmount();
    render(<WebSessionVaultCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(requestedActions(fetchMock)).toEqual(["list", "list"]);
  });

  it("点“刷新状态”才逐站探测，并把结果与时间写回本机缓存", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        action: string;
        domain?: string;
      };
      if (body.action === "list") return jsonResponse({ sessions: SESSIONS });
      return jsonResponse({
        domain: body.domain,
        loggedIn: body.domain === "chatgpt.com",
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container, getByRole } = render(<WebSessionVaultCard />);
    await waitFor(() => expect(container.textContent).toContain("2 个网站"));
    expect(container.textContent).toContain("未检查 2");

    fireEvent.click(getByRole("button", { name: "刷新全部网站状态" }));

    await waitFor(() =>
      expect(requestedActions(fetchMock)).toEqual(["list", "status", "status"]),
    );
    const stored = JSON.parse(
      window.localStorage.getItem(STATUS_STORAGE_KEY) ?? "{}",
    ) as Record<string, { loggedIn: boolean; checkedAt: string }>;
    expect(stored["chatgpt.com"]?.loggedIn).toBe(true);
    expect(stored["zhihu.com"]?.loggedIn).toBe(false);
    expect(Date.parse(stored["chatgpt.com"]?.checkedAt ?? "")).not.toBeNaN();
  });
});

describe("WebSessionVaultCard 长列表收纳", () => {
  it("网站列表默认折叠，可手动展开且列表体限高滚动", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ sessions: SESSIONS }));
    vi.stubGlobal("fetch", fetchMock);

    const { container, getByRole } = render(<WebSessionVaultCard />);
    await waitFor(() => expect(container.textContent).toContain("2 个网站"));

    const toggle = getByRole("button", { name: "展开网站列表" });
    const body = container.querySelector<HTMLElement>(
      '[data-slot="web-session-list-body"]',
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(body?.hidden).toBe(true);
    expect(body?.className).toContain("overflow-y-auto");

    fireEvent.click(toggle);
    expect(getByRole("button", { name: "收起网站列表" })).not.toBeNull();
    expect(body?.hidden).toBe(false);
  });
});
