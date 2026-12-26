import * as React from "react";
import { PrimaryNavigationProvider } from "@/components/shell/primary-navigation-boundary";
import { usePrimaryNavigation } from "@/components/shell/use-primary-navigation";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickCreateWork } from "./quick-create-work";
import { ProjectOutputHome } from "./project-output-home";

const mocks = vi.hoisted(() => ({
  push: vi.fn(), refresh: vi.fn(),
  ensureProject: vi.fn(), createProject: vi.fn(), createOutput: vi.fn(), getAccount: vi.fn(), getIntelligenceItem: vi.fn(),
  graphic: vi.fn(), video: vi.fn(), listCreativeCapabilities: vi.fn(), generateResult: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({push: mocks.push, refresh: mocks.refresh}),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/contract-client", () => ({client: {ensureProject:mocks.ensureProject, createProject: mocks.createProject, createOutput: mocks.createOutput, getAccount: mocks.getAccount, getIntelligenceItem: mocks.getIntelligenceItem,
  listCreativeCapabilities: mocks.listCreativeCapabilities, generateResult: mocks.generateResult}}));
vi.mock("./project-output-home", async importOriginal => ({...await importOriginal<typeof import("./project-output-home")>(),
  submitInitialGraphicBody: mocks.graphic, submitInitialVideoScript: mocks.video}));
beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.setItem("creatoros:current-account", "account-a");
  mocks.getAccount.mockResolvedValue({status: "active"});
  mocks.createProject.mockResolvedValue({id: "project-a", title: "主题"});
  mocks.ensureProject.mockResolvedValue({project:{id:"project-a",title:"主题"},sourceReferences:[],preparationTaskId:null,reused:false});
  mocks.createOutput.mockImplementation(async ({body}) => ({id: `${body.contentType}-a`, ...body}));
  mocks.graphic.mockResolvedValue("submitted");
  mocks.video.mockResolvedValue("submitted");
});
afterEach(() => {cleanup();window.localStorage.clear();});

function AssetsPage({ wait }: { wait: Promise<void> }) {
  React.use(wait);
  return <h2>素材列表</h2>;
}

// 与侧栏相同的 hook 和 React 过渡。只在路由端口控制到达顺序。
function SourcePage({ wait, children }: { wait?: Promise<void>; children: React.ReactNode }) {
  const { navigate, pendingHref, error, retry } = usePrimaryNavigation();
  const [leaving, setLeaving] = React.useState(false);
  return <>
    <button onClick={() => {
      if (wait) mocks.push.mockImplementationOnce(() => setLeaving(true));
      navigate("/assets");
    }}>素材中心</button>
    {pendingHref && <span>正在打开</span>}
    {error && <button onClick={retry}>重试导航</button>}
    <React.Suspense fallback="读取中">
      {leaving && wait ? <AssetsPage wait={wait} /> : children}
    </React.Suspense>
  </>;
}

describe("T-1502 写入中的侧栏导航", () => {
  it.each([true, false])("快速创建结果晚于点击素材中心时保留回执，进入工作区=%s", async enter => {
    const route = Promise.withResolvers<void>();
    const write = Promise.withResolvers<unknown>();
    mocks.createOutput.mockReturnValueOnce(write.promise);
    render(<PrimaryNavigationProvider><SourcePage wait={route.promise}>
      <QuickCreateWork sourceTitle="主题" />
    </SourcePage></PrimaryNavigationProvider>);
    if (!enter) await userEvent.click(screen.getByRole("checkbox", {name: "创建后进入工作区"}));
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.createOutput).toHaveBeenCalledOnce());
    await act(async () => { fireEvent.click(screen.getByRole("button", {name: "素材中心"})); });
    expect(screen.getByText("正在打开")).toBeVisible();
    await act(async () => write.resolve({id: "article-a", title: "主题", contentType: "article"}));
    expect(mocks.push.mock.calls).toEqual([["/assets"]]);
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("已创建作品：主题");
    expect(screen.getByRole("link", {name: "打开项目"})).toHaveAttribute("href", "/projects/project-a");
    expect(screen.queryByText(/重试会补齐/)).toBeNull();
    await act(async () => route.resolve());
    expect(screen.getByText("素材列表")).toBeVisible();
    expect(mocks.ensureProject).toHaveBeenCalledOnce();
    expect(mocks.createOutput).toHaveBeenCalledOnce();
  });

  it("导航未成功时仍保留部分失败和原请求，重试补齐后按新决定进入", async () => {
    const write = Promise.withResolvers<unknown>();
    mocks.createOutput.mockReturnValueOnce(write.promise);
    render(<PrimaryNavigationProvider><SourcePage><QuickCreateWork sourceTitle="主题" /></SourcePage></PrimaryNavigationProvider>);
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.createOutput).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByRole("button", {name: "素材中心"}));
    await screen.findByRole("button", {name: "重试导航"});
    await act(async () => write.reject(new TypeError("Failed to fetch")));
    expect(screen.getByRole("alert")).toHaveTextContent("文章未完成");
    expect(screen.getByText(/重试会补齐/)).toBeVisible();
    expect(mocks.refresh).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.push.mock.calls).toEqual([["/assets"], ["/projects/project-a"]]));
    expect(mocks.ensureProject).toHaveBeenCalledOnce();
    expect(mocks.createOutput).toHaveBeenCalledTimes(2);
    expect(mocks.createOutput.mock.calls[1]).toEqual(mocks.createOutput.mock.calls[0]);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText(/重试会补齐/)).toBeNull();
  });

  it("新建图文后首稿状态未知，晚到回执保留原提示且不重复提交生成", async () => {
    const generation = Promise.withResolvers<unknown>();
    mocks.listCreativeCapabilities.mockResolvedValueOnce({items: [{outputType: "image", kind: "body", platform: null, state: "supported"}]});
    mocks.generateResult.mockReturnValueOnce(generation.promise);
    render(<PrimaryNavigationProvider><SourcePage>
      <ProjectOutputHome projectId="project-a" projectTitle="主题" accountId="account-a" initialOutputs={[]} initialType="image" />
    </SourcePage></PrimaryNavigationProvider>);
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.generateResult).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByRole("button", {name: "素材中心"}));
    await screen.findByRole("button", {name: "重试导航"});
    await act(async () => generation.reject(new TypeError("Failed to fetch")));
    expect(screen.getByRole("link", {name: /打开作品/})).toHaveAttribute("href", "/projects/project-a/outputs/image-a/image?start=unknown");
    expect(mocks.push.mock.calls).toEqual([["/assets"]]);
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.generateResult).toHaveBeenCalledOnce();
    expect(mocks.createOutput).toHaveBeenCalledOnce();
  });

  it("旧回执不影响用户主动重试导航和取消创建，原请求不重复发起", async () => {
    const write = Promise.withResolvers<unknown>();
    mocks.createOutput.mockReturnValueOnce(write.promise);
    render(<PrimaryNavigationProvider><SourcePage><QuickCreateWork sourceTitle="主题" /></SourcePage></PrimaryNavigationProvider>);
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.createOutput).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByRole("button", {name: "素材中心"}));
    await userEvent.click(await screen.findByRole("button", {name: "重试导航"}));
    await act(async () => write.resolve({id: "article-a", title: "主题", contentType: "article"}));
    expect(screen.getByRole("link", {name: "打开项目"})).toBeVisible();
    await userEvent.click(screen.getByRole("button", {name: "取消"}));
    expect(mocks.push.mock.calls).toEqual([["/assets"], ["/assets"], ["/projects"]]);
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.createOutput).toHaveBeenCalledOnce();
  });

  it("在途创建后先导航再切组，迟到的回执不可展示或触发跳转", async () => {
    const write = Promise.withResolvers<unknown>();
    mocks.createOutput.mockReturnValueOnce(write.promise);
    render(<PrimaryNavigationProvider><SourcePage><QuickCreateWork sourceTitle="主题" /></SourcePage></PrimaryNavigationProvider>);
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.createOutput).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByRole("button", {name: "素材中心"}));
    await act(async () => {
      localStorage.setItem("creatoros:current-group", "group-b");
      window.dispatchEvent(new Event("creatoros:accounts-changed"));
    });
    await act(async () => write.resolve({id: "article-a", title: "原组作品", contentType: "article"}));
    expect(screen.queryByRole("link", {name: "打开项目"})).toBeNull();
    expect(screen.queryByText(/已创建作品/)).toBeNull();
    expect(mocks.push.mock.calls).toEqual([["/assets"]]);
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.createOutput).toHaveBeenCalledOnce();
  });

  it.each([true, false])("项目内新作品保留真实入口，只有无后续导航时自动进入，切页=%s", async leave => {
    const write = Promise.withResolvers<unknown>();
    mocks.createOutput.mockReturnValueOnce(write.promise);
    render(<PrimaryNavigationProvider><SourcePage>
      <ProjectOutputHome projectId="project-a" projectTitle="主题" initialOutputs={[]} />
    </SourcePage></PrimaryNavigationProvider>);
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    expect(mocks.createOutput).toHaveBeenCalledOnce();
    if (leave) {
      await userEvent.click(screen.getByRole("button", {name: "素材中心"}));
      await screen.findByRole("button", {name: "重试导航"});
    }
    await act(async () => write.resolve({id: "article-a", title: "主题", contentType: "article"}));
    const href = "/projects/project-a/article?outputId=article-a";
    expect(screen.getByRole("link", {name: /打开作品/})).toHaveAttribute("href", href);
    expect(mocks.push.mock.calls).toEqual([[leave ? "/assets" : href]]);
    expect(mocks.refresh).toHaveBeenCalledTimes(leave ? 0 : 1);
    expect(mocks.createOutput).toHaveBeenCalledOnce();
  });
});

describe("T-1050 直接创作入口", () => {
  it("T1464 视频来源仍建档转写，但新作品只默认文章，不创建视频", async () => {
    render(<QuickCreateWork sourceItemId="source-video-real" sourceType="video" sourceTitle="视频参考主题" />);
    expect(screen.queryByRole("checkbox", {name: /^视频/})).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", {name: /^文章/})).toBeChecked();
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/projects/project-a"));
    expect(mocks.ensureProject.mock.calls[0]![0].body).toMatchObject({source:"quick_create",sourceItemId:"source-video-real"});
    expect(mocks.createOutput.mock.calls.map(([input]) => input.body.contentType)).toEqual(["article"]);
    expect(mocks.graphic).not.toHaveBeenCalled();expect(mocks.video).not.toHaveBeenCalled();
  });

  it("文章图文多选创建真实作品，进入主脚本，不启动其他形式的模型", async () => {
    render(<QuickCreateWork accountId="account-a" />);
    await userEvent.type(screen.getByRole("textbox", {name: "作品主题"}), "主题");
    await userEvent.click(screen.getByRole("checkbox", {name: /^图文/}));
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/projects/project-a"));
    expect(mocks.ensureProject).toHaveBeenCalledOnce();expect(mocks.createProject).not.toHaveBeenCalled();
    expect(mocks.createOutput.mock.calls.map(([input]) => input.body.contentType)).toEqual(["article", "image"]);
    expect(mocks.graphic).not.toHaveBeenCalled();
    expect(mocks.video).not.toHaveBeenCalled();
  });
  it("文章和图文部分失败保留成功作品，重试后进入主脚本并保留选定来源", async () => {
    mocks.createOutput.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<QuickCreateWork accountId="account-a" />);
    await userEvent.type(screen.getByRole("textbox", {name: "作品主题"}), "主题");
    await userEvent.click(screen.getByRole("checkbox", {name: /^图文/}));
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("文章未完成");
    expect(mocks.push).not.toHaveBeenCalled();
    const pendingBody = mocks.createOutput.mock.calls[0]![0].body;
    await userEvent.click(screen.getByRole("button", {name: "开始创作"}));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/projects/project-a"));
    expect(mocks.ensureProject).toHaveBeenCalledOnce();expect(mocks.createProject).not.toHaveBeenCalled();
    expect(mocks.createOutput).toHaveBeenCalledTimes(3);
    expect(mocks.createOutput.mock.calls[2]![0].body).toEqual(pendingBody);
    expect(mocks.graphic).not.toHaveBeenCalled();
    expect(mocks.video).not.toHaveBeenCalled();
  });
  it("来源只传真实ID，用户简介不拼素材正文，不提前生成其他形式",async()=>{
    mocks.getIntelligenceItem.mockResolvedValue({item:{title:"选中的原文"},snapshots:[{capturedAt:"2026-10-03",safeExtract:"明确选中的参考正文"}],transcript:{status:"not_requested",text:null}});
    render(<QuickCreateWork sourceItemId="source-a" sourceType="article" sourceTitle="选中的原文" />);
    await userEvent.click(screen.getByRole("button",{name:"开始创作"}));
    await waitFor(()=>expect(mocks.push).toHaveBeenCalledWith("/projects/project-a"));
    expect(mocks.ensureProject.mock.calls[0]![0].body).toMatchObject({source:"quick_create",sourceItemId:"source-a",idempotencyKey:expect.any(String)});
    expect(mocks.ensureProject.mock.calls[0]![0].body.brief).not.toContain("明确选中的参考正文");expect(mocks.getIntelligenceItem).not.toHaveBeenCalled();
    expect(mocks.graphic).not.toHaveBeenCalled();expect(mocks.video).not.toHaveBeenCalled();
  });

  it("来源不可读时必须明确选择不附来源，不静默丢弃",async()=>{
    render(<QuickCreateWork sourceNotice="所选来源无权读取"/>);await userEvent.type(screen.getByRole("textbox",{name:"作品主题"}),"自写主题");
    await userEvent.click(screen.getByRole("button",{name:"开始创作"}));expect(mocks.ensureProject).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button",{name:"不附来源继续创作"}));await userEvent.click(screen.getByRole("button",{name:"开始创作"}));
    await waitFor(()=>expect(mocks.ensureProject).toHaveBeenCalledOnce());expect(mocks.ensureProject.mock.calls[0]![0].body).not.toHaveProperty("sourceItemId");
  });

});

// T1062_COMPONENT_PORT_SEAM: 仅本文件既有业务spies；真实scope/epoch/signal/lifecycle不替换。
vi.mock("@/lib/creation-workspace-scope", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/creation-workspace-scope")>();
  const {client: componentPorts} = await import("@/lib/contract-client");
  type Workspace = ReturnType<typeof actual.createCreationWorkspace>;
  type Operation = ReturnType<Workspace["capture"]>;
  const views = new WeakMap<Workspace, Workspace>();
  function portClient(base: Operation["client"], capture: () => Operation): Operation["client"] {
    const methods = new Map<PropertyKey, unknown>();
    return new Proxy(base, {
      get(target, key, receiver) {
        const port = Reflect.get(componentPorts, key);
        const original = Reflect.get(target, key, receiver);
        if (typeof port !== "function") return original;
        if (!methods.has(key)) methods.set(key, async (...args: unknown[]) => {
          const operation = capture();
          operation.assertCurrent();
          try { return await Reflect.apply(Reflect.get(componentPorts, key), componentPorts, args); }
          finally { operation.assertCurrent(); }
        });
        return methods.get(key);
      },
    });
  }
  function view(workspace: Workspace): Workspace {
    const cached = views.get(workspace);
    if (cached) return cached;
    const client = portClient(workspace.client, () => workspace.capture());
    const capture = (): Operation => {
      const operation = workspace.capture();
      return Object.freeze({...operation, client: portClient(operation.client, () => operation)});
    };
    const proxy = new Proxy(workspace, {
      get(target, key) {
        if (key === "client") return client;
        if (key === "capture") return capture;
        // Reflect读取原对象getter，signal/epoch始终是原factory当前值；不spread workspace。
        return Reflect.get(target, key, target);
      },
    });
    views.set(workspace, proxy);
    return proxy;
  }
  return {
    ...actual,
    createCreationWorkspace: (...args: Parameters<typeof actual.createCreationWorkspace>) => view(actual.createCreationWorkspace(...args)),
    useCreationWorkspace: (scope: Parameters<typeof actual.useCreationWorkspace>[0]) => view(actual.useCreationWorkspace(scope)),
    useCreationClient: () => view(actual.useCreationWorkspace(actual.useCreationScope())).client,
  };
});
// T1062_COMPONENT_PORT_SEAM_END


// T1246 显式本例选择；不替换真实scope/epoch或生产default。
import {beforeEach as scopeBeforeEach,afterEach as scopeAfterEach} from "vitest";
scopeBeforeEach(()=>{localStorage.removeItem("creatoros:current-group");localStorage.setItem("creatoros:current-account","account-a");});
scopeAfterEach(()=>{localStorage.removeItem("creatoros:current-group");localStorage.removeItem("creatoros:current-account");});

it('创建回执只在原scope显示，切组不串原项目链接',async()=>{
 render(<QuickCreateWork/>);await userEvent.type(screen.getByRole('textbox',{name:'作品主题'}),'原组作品');await userEvent.click(screen.getByRole('checkbox',{name:'创建后进入工作区'}));await userEvent.click(screen.getByRole('button',{name:'开始创作'}));
 await screen.findByRole('link',{name:'打开项目'});await act(async()=>{localStorage.setItem('creatoros:current-group','another-group');window.dispatchEvent(new Event('creatoros:accounts-changed'));});
 expect(screen.queryByRole('link',{name:'打开项目'})).toBeNull();expect(screen.queryByText(/打开稿面/)).toBeNull();
});
