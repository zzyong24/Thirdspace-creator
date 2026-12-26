/**
 * ScriptStructureToggle(T-070 双视图 → T-072 结构化编辑)。
 *
 * 覆盖:
 *  - 默认视图:有 sections → 结构编辑;无 sections → 编辑(TipTap children);
 *  - 结构编辑交互:换段型徽章 / 改标题正文 / 上移下移 / 删除 / 在下方加段;
 *  - 保存:组装 sections → client.createArtifactVersion(contentText 拼接 +
 *    contentData.sections 全量,金句段强制 emphasis)→ router.refresh;
 *  - artifactId 缺省 + projectId → ensureScriptArtifact getOrCreate 再落库;
 *  - 空态:引导文案 + 「加第一段」起结构稿。
 */

import { useLayoutEffect } from "react";
import type { client } from "@/lib/contract-client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ScriptStructureToggle } from "./script-structure-view";
import {
  DraftChatRequestProvider,
  useDraftChatRequest,
} from "@/features/draft-workbench/draft-chat-request";
import type { ScriptSectionView } from "@/types/view-models";
import { plainTextFromSections } from "./script-editor-bridge";
import { ENDPOINTS, ErrorCode } from "@creatoros/contract";
import { createHttpTransport, HttpTransportError } from "@/lib/http-transport";
import {AccountSwitcher} from "@/components/shell/account-switcher";
import {beginForegroundActivity,hasForegroundActivity,listForegroundActivities,resetForegroundActivitiesForTest} from "@/lib/foreground-activity";

const mockRouter = { refresh: vi.fn(), replace: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => mockRouter }));

const mockCreateArtifactVersion = vi.fn(
  (input: unknown): Promise<unknown> => Promise.resolve({ id: "av-new", input }),
);
const mockListArtifacts = vi.fn<(input: unknown) => Promise<unknown>>(
  () => Promise.resolve([]),
);
const mockCreateArtifact = vi.fn<(input: unknown) => Promise<unknown>>(
  () => Promise.resolve({ id: "art-created", currentVersionId: "blank-1" }),
);
const mockGetArtifact = vi.fn();
const mockListArtifactVersions = vi.fn();
vi.mock("@/lib/contract-client", () => ({
  client: {
    createArtifactVersion: (input: unknown) => mockCreateArtifactVersion(input),
    listArtifacts: (input: unknown) => mockListArtifacts(input),
    createArtifact: (input: unknown) => mockCreateArtifact(input),
    getArtifact: (input: unknown) => mockGetArtifact(input),
    listArtifactVersions: (input: unknown) => mockListArtifactVersions(input),
  },
}));

afterEach(() => cleanup());
beforeEach(() => {
  resetForegroundActivitiesForTest();
  localStorage.clear();
  mockRouter.refresh.mockClear();
  mockCreateArtifactVersion.mockReset();
  mockCreateArtifactVersion.mockImplementation((input:unknown)=>Promise.resolve({id:"av-new",input}));
  mockListArtifacts.mockClear();
  mockCreateArtifact.mockClear();
});

const SECTIONS: ScriptSectionView[] = [
  {
    id: "s-1",
    type: "hook",
    heading: "开场钩子",
    body: "前 3 秒直接放结论:论文能跑起来才算读懂。",
    emphasis: true,
    startSeconds: 0,
    endSeconds: 15,
  },
  {
    id: "s-2",
    type: "body",
    heading: "",
    body: "先把环境锁死,再逐模块复现。",
    emphasis: false,
    startSeconds: null,
    endSeconds: null,
  },
  {
    id: "s-3",
    type: "golden_quote",
    heading: "金句",
    body: "跑不通的 idea 只是感想。",
    emphasis: false,
    startSeconds: null,
    endSeconds: null,
  },
];

function renderToggle(
  sections: ScriptSectionView[],
  props: {
    artifactId?: string | null;
    projectId?: string | null;
    currentVersionId?: string | null;
    assetLabels?: Readonly<Record<string, string>>;
    assetLabelsRead?: Promise<{labels:Readonly<Record<string,string>>;error?:string|null}>;
  } = {},
) {
  return render(
    <ScriptStructureToggle sections={sections} {...props}>
      <div data-testid="editor-stub">编辑器</div>
    </ScriptStructureToggle>,
  );
}

it("未保存分镜切换前保留当前输入，可取消切换或明确放弃", () => {
  renderToggle(SECTIONS, {artifactId:"art-1",currentVersionId:"version-1",projectId:"p"});
  const body = screen.getByLabelText("第 1 段正文");
  fireEvent.change(body, {target:{value:"我要保留这句新输入"}});
  const switchView = () => fireEvent.click(screen.getByRole("button", {name:"纯文本稿"}));
  switchView();
  expect(screen.getByRole("alertdialog")).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name:"继续编辑"}));
  expect(screen.getByLabelText("第 1 段正文")).toHaveValue("我要保留这句新输入");
  expect(screen.getByText("有未保存的修改")).toBeVisible();
  switchView();
  fireEvent.click(screen.getByRole("button", {name:"放弃修改并切换"}));
  expect(screen.getByTestId("editor-stub")).toBeVisible();
  expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
});

it("中文拼音尚未上屏时，不能切换或保存半句", () => {
  renderToggle(SECTIONS, {artifactId:"art-1",currentVersionId:"version-1"});
  const body = screen.getByLabelText("第 1 段正文");
  fireEvent.compositionStart(body);
  fireEvent.change(body, {target:{value:"拼音 zhong"}});
  fireEvent.click(screen.getByRole("button", {name:"纯文本稿"}));
  expect(body).toBeVisible();
  expect(screen.getByRole("button", {name:"保存"})).toBeDisabled();
  fireEvent.compositionEnd(body);
  fireEvent.change(body, {target:{value:"拼音中文"}});
  expect(screen.getByRole("button", {name:"保存"})).toBeEnabled();
  expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
});

it("保存并切换要等页面读回对应版本；若保存期间继续输入，新修改留在原视图", async () => {
  const pending = structureDeferred<unknown>();
  mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
  const view = (version: string) => <ScriptStructureToggle sections={SECTIONS} artifactId="art-1" currentVersionId={version} projectId="p">
    <div data-testid="editor-stub">编辑器 {version}</div>
  </ScriptStructureToggle>;
  const mounted = render(view("v1"));
  const change = (value: string) => fireEvent.change(screen.getByLabelText("第 1 段正文"), {target:{value}});
  const switchAndSave = () => {
    fireEvent.click(screen.getByRole("button",{name:"纯文本稿"}));
    fireEvent.click(screen.getByRole("button",{name:"保存并切换"}));
  };
  change("第一笔"); switchAndSave(); change("又写了一笔");
  await act(async () => pending.resolve({id:"v2", artifactId:"art-1"}));
  mounted.rerender(view("v2"));
  expect(screen.getByLabelText("第 1 段正文")).toHaveValue("又写了一笔");
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  mockCreateArtifactVersion.mockResolvedValueOnce({id:"v3", artifactId:"art-1"});
  switchAndSave();
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalled());
  expect(mockCreateArtifactVersion.mock.calls[1]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"v2", contentText:expect.stringContaining("又写了一笔")}});
  expect(screen.queryByTestId("editor-stub")).toBeNull();
  mounted.rerender(view("v3"));
  await screen.findByText("编辑器 v3");
});

// 已确认的版本和用户仍在写的这一笔必须独立。用真实读回顺序验证切换两端。
function renderSwitchPage() {
  const view = (version: string, body: string) => (
    <ScriptStructureToggle sections={[{...SECTIONS[0]!, body}]} artifactId="art-1" currentVersionId={version} projectId="p">
      <div data-testid="readback">{body}</div>
    </ScriptStructureToggle>
  );
  const mounted = render(view("v1", "旧稿"));
  const click = (name: string) => fireEvent.click(screen.getByRole("button", {name}));
  const change = (value: string) => fireEvent.change(screen.getByLabelText("第 1 段正文"), {target:{value}});
  const refresh = (version: string, body: string) => mounted.rerender(view(version, body));
  return {click, change, refresh};
}

it("分镜回执后只放弃在途追加输入，等页面读回已保存稿再切换", async () => {
  const pending = structureDeferred<unknown>();
  mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
  const {click, change, refresh} = renderSwitchPage();
  change("已写入的第一笔");
  click("纯文本稿"); click("保存并切换");
  change("保存期间追加");
  await act(async () => pending.resolve({id:"v2", artifactId:"art-1"}));
  click("纯文本稿"); click("放弃修改并切换");
  expect(screen.queryByTestId("readback")).toBeNull();
  expect(screen.getByLabelText("第 1 段正文")).toHaveValue("保存期间追加");
  expect(mockRouter.refresh).toHaveBeenCalledOnce();
  refresh("v2", "已写入的第一笔");
  expect(screen.getByTestId("readback")).toHaveTextContent("已写入的第一笔");
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
});

it("分镜放弃在等待读回时仍可撤销，输入法开始和新输入都取消旧切换", async () => {
  mockCreateArtifactVersion.mockResolvedValueOnce({id:"v2", artifactId:"art-1"});
  const {click, change, refresh} = renderSwitchPage();
  change("第一笔"); click("保存");
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledOnce());
  change("第二笔"); click("纯文本稿"); click("放弃修改并切换");
  const body = screen.getByLabelText("第 1 段正文");
  fireEvent.compositionStart(body);
  refresh("v2", "第一笔");
  fireEvent.compositionEnd(body);
  change("第三笔");
  expect(body).toHaveValue("第三笔");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
});

it.each(["之前", "之后"])("分镜连续保存时首笔在第二笔回执%s到达，保留第二笔和它的版本", async (timing) => {
  mockCreateArtifactVersion.mockResolvedValueOnce({id:"v2", artifactId:"art-1"})
    .mockResolvedValueOnce({id:"v3", artifactId:"art-1"});
  const {click, change, refresh} = renderSwitchPage();
  change("第一笔"); click("保存");
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledOnce());
  change("第二笔");
  if (timing === "之前") refresh("v2", "第一笔");
  click("保存");
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledTimes(2));
  if (timing === "之后") refresh("v2", "第一笔");
  expect(screen.getByLabelText("第 1 段正文")).toHaveValue("第二笔");
  click("纯文本稿");
  expect(screen.queryByTestId("readback")).toBeNull();
  refresh("v3", "第二笔");
  expect(screen.getByTestId("readback")).toHaveTextContent("第二笔");
  expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
});

it("等待读回期间改为手工保存，取消先前放弃修改的切换", async () => {
  mockCreateArtifactVersion.mockResolvedValueOnce({id:"v2", artifactId:"art-1"})
    .mockResolvedValueOnce({id:"v3", artifactId:"art-1"});
  const {click, change, refresh} = renderSwitchPage();
  change("第一笔"); click("保存");
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledOnce());
  change("第二笔"); click("纯文本稿"); click("放弃修改并切换");
  click("保存");
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledTimes(2));
  refresh("v2", "第一笔");
  expect(screen.queryByTestId("readback")).toBeNull();
  refresh("v3", "第二笔");
  expect(screen.getByLabelText("第 1 段正文")).toHaveValue("第二笔");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("分镜保存读回直接遇到其他版本时明确提示，不能无限等待或擅自切换", async () => {
  mockCreateArtifactVersion.mockResolvedValueOnce({id:"v2", artifactId:"art-1"});
  const {click, change, refresh} = renderSwitchPage();
  change("已确认保存"); click("纯文本稿"); click("保存并切换");
  await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledOnce());
  refresh("v3", "另一版");
  expect(screen.getByRole("alertdialog")).toHaveTextContent("其他版本");
  expect(screen.queryByTestId("readback")).toBeNull();
  click("打开已读回的稿件");
  expect(screen.getByTestId("readback")).toHaveTextContent("另一版");
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
});

describe("分镜跨窗口回滚", () => {
  const original = { id: "art-1", projectId: "p", currentVersionId: "v1" };
  afterEach(() => { mockGetArtifact.mockReset(); });

  async function waitForReadback() {
    mockCreateArtifactVersion.mockResolvedValueOnce({ id: "v2", artifactId: "art-1" });
    const page = renderSwitchPage();
    page.change("已保存的新稿");
    page.click("纯文本稿");
    page.click("保存并切换");
    await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledOnce());
    page.refresh("v1", "旧稿");
    expect(screen.queryByRole("button", { name: "打开已读回的稿件" })).toBeNull();
    expect(mockGetArtifact).not.toHaveBeenCalled();
    return page;
  }

  it("首次读回前已恢复原版，重新读取核对当前指针后允许明确切换", async () => {
    const { click, refresh } = await waitForReadback();
    mockGetArtifact.mockResolvedValueOnce(original);
    await act(async () => { click("重新读取"); });
    refresh("v1", "旧稿");
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("已保存的新稿");
    expect(screen.getByRole("button", { name: "打开已读回的稿件" })).toBeVisible();
    expect(mockGetArtifact).toHaveBeenCalledExactlyOnceWith({ params: { artifactId: "art-1" }, query: undefined, body: undefined });
    click("打开已读回的稿件");
    expect(screen.getByTestId("readback")).toHaveTextContent("旧稿");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });

  it.each([
    ["仍是已保存版本", { ...original, currentVersionId: "v2" }],
    ["另一稿件", { ...original, id: "another" }],
    ["另一项目", { ...original, projectId: "another" }],
    ["预留稿", { ...original, currentVersionIsReserved: true }],
    ["读取失败", null],
  ] as const)("重复旧页且指针为%s，不开放旧稿并继续等正式回执", async (_, result) => {
    const { click, refresh } = await waitForReadback();
    if (result) mockGetArtifact.mockResolvedValueOnce(result);
    else mockGetArtifact.mockRejectedValueOnce(Error("读取失败"));
    await act(async () => { click("重新读取"); });
    refresh("v1", "旧稿");
    expect(screen.queryByRole("button", { name: "打开已读回的稿件" })).toBeNull();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("已保存的新稿");
    refresh("v2", "已保存的新稿");
    expect(screen.getByTestId("readback")).toHaveTextContent("已保存的新稿");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });

  it("先发的回滚核对晚于第二次读取，不能恢复过期的打开选项", async () => {
    const { click } = await waitForReadback();
    const pending = structureDeferred<unknown>();
    mockGetArtifact.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...original, currentVersionId: "v2" });
    click("重新读取");
    await act(async () => { click("重新读取"); });
    await act(async () => { pending.resolve(original); });
    expect(mockGetArtifact).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "打开已读回的稿件" })).toBeNull();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("已保存的新稿");
  });

  it("核实回滚后仍可继续写，下一次保存沿用自己的新稿基点并保留冲突输入", async () => {
    const { click, change } = await waitForReadback();
    mockGetArtifact.mockResolvedValueOnce(original);
    await act(async () => { click("重新读取"); });
    expect(screen.getByRole("button", { name: "打开已读回的稿件" })).toBeVisible();
    click("继续编辑");
    change("继续写下的修改");
    mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("冲突", { status: 409, code: ErrorCode.ConflictError }));
    click("保存");
    expect(await screen.findByRole("alert")).toHaveTextContent(/其他|冲突|更新/);
    expect(mockCreateArtifactVersion.mock.calls[1]?.[0]).toMatchObject({ body: { expectedCurrentVersionId: "v2" } });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("继续写下的修改");
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
  });

  it("核对期间开始中文输入，迟到的原版指针不能重新打开切换", async () => {
    const { click, change, refresh } = await waitForReadback();
    const pending = structureDeferred<unknown>();
    mockGetArtifact.mockReturnValueOnce(pending.promise);
    click("重新读取");
    const body = screen.getByLabelText("第 1 段正文");
    fireEvent.compositionStart(body);
    change("追加输入");
    await act(async () => { pending.resolve(original); });
    fireEvent.compositionEnd(body);
    refresh("v1", "旧稿");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(body).toHaveValue("追加输入");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });
});

it("分镜发生明确版本冲突后放弃修改，不能切回已知过期的稿件", async () => {
  mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("冲突", {status:409,code:ErrorCode.ConflictError}));
  const {click, change, refresh} = renderSwitchPage();
  change("本地修改"); click("保存");
  await screen.findByRole("alert");
  click("纯文本稿"); click("放弃修改并切换");
  expect(screen.queryByTestId("readback")).toBeNull();
  expect(mockRouter.refresh).toHaveBeenCalledOnce();
  refresh("v2", "其他窗口的修改");
  expect(screen.getByTestId("readback")).toHaveTextContent("其他窗口的修改");
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
});

it("保存并切换遇到冲突保留当前稿和初始版本，不自动重试", async () => {
  mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("冲突",{status:409,code:ErrorCode.ConflictError}));
  renderToggle(SECTIONS, {artifactId:"art-1",currentVersionId:"v1",projectId:"p"});
  fireEvent.change(screen.getByLabelText("第 1 段正文"), {target:{value:"本机新稿"}});
  fireEvent.click(screen.getByRole("button",{name:"纯文本稿"}));
  fireEvent.click(screen.getByRole("button",{name:"保存并切换"}));
  expect(await screen.findByRole("alert")).toHaveTextContent(/其他|冲突|更新/);
  expect(screen.getByLabelText("第 1 段正文")).toHaveValue("本机新稿");
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"v1"}});
});

it('素材名称迟到只补标签，不重建结构编辑器或覆盖当前输入',async()=>{
  let finish!:(value:{labels:Readonly<Record<string,string>>})=>void;
  const labels=new Promise<{labels:Readonly<Record<string,string>>}>(resolve=>{finish=resolve;});
  renderToggle([{...SECTIONS[0]!,visual:{description:'画面',assetRefs:['asset-late'],missing:[]}}],{assetLabelsRead:labels});
  expect(screen.getByText('正在读取素材…')).toBeVisible();
  const body=screen.getByDisplayValue(SECTIONS[0]!.body);
  fireEvent.change(body,{target:{value:'加载期间的未保存输入'}});
  await act(async()=>finish({labels:{'asset-late':'后到的真实素材'}}));
  expect(screen.getByText('后到的真实素材')).toBeVisible();
  expect(screen.getByDisplayValue('加载期间的未保存输入')).toBe(body);
});

it('标签请求失败不把仍引用的素材误报失效，用户输入保留',async()=>{
  let fail!:(error:Error)=>void;
  const labels=new Promise<{labels:Readonly<Record<string,string>>}>((_,reject)=>{fail=reject;});
  renderToggle([{...SECTIONS[0]!,visual:{description:'画面',assetRefs:['asset-late'],missing:[]}}],{assetLabelsRead:labels});
  const body=screen.getByDisplayValue(SECTIONS[0]!.body);
  fireEvent.change(body,{target:{value:'请求失败期间仍保留的正文'}});
  await act(async()=>fail(Error('offline')));
  expect(screen.getByText('素材暂时无法读取')).toBeVisible();
  expect(screen.queryByText('素材已失效')).toBeNull();
  expect(screen.getByDisplayValue('请求失败期间仍保留的正文')).toBe(body);
});

function ChatRequestProbe() {
  const { request } = useDraftChatRequest();
  return (
    <output data-testid="chat-request-probe">
      {request ? JSON.stringify(request) : ""}
    </output>
  );
}

function renderToggleWithChat(
  sections: ScriptSectionView[],
  props: {
    artifactId?: string | null;
    projectId?: string | null;
    currentVersionId?: string | null;
  },
) {
  return render(
    <DraftChatRequestProvider>
      <ScriptStructureToggle sections={sections} {...props}>
        <div data-testid="editor-stub">编辑器</div>
      </ScriptStructureToggle>
      <ChatRequestProbe />
    </DraftChatRequestProvider>,
  );
}

function sectionCards(): NodeListOf<Element> {
  return document.querySelectorAll('[data-slot="script-structure-section"]');
}

describe("ScriptStructureToggle(默认视图)", () => {
  it("结构稿dirty与saving登记离开保护，保存和卸载不误清其它活动",async()=>{
    let finish!:(value:unknown)=>void;mockCreateArtifactVersion.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const mounted=renderToggle(SECTIONS,{artifactId:"guard-structure"});expect(hasForegroundActivity()).toBe(false);
    fireEvent.change(screen.getByLabelText("第 1 段正文"),{target:{value:"结构稿原输入"}});await waitFor(()=>expect(hasForegroundActivity()).toBe(true));
    const endOther=beginForegroundActivity("另一个操作");fireEvent.click(screen.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(listForegroundActivities()).toContain("分镜脚本正在保存"));
    await act(async()=>finish({id:"structure-saved-version"}));await waitFor(()=>expect(listForegroundActivities()).toEqual(["另一个操作"]));
    fireEvent.change(screen.getByLabelText("第 1 段正文"),{target:{value:"新的结构输入"}});await waitFor(()=>expect(listForegroundActivities()).toHaveLength(2));
    mounted.unmount();expect(listForegroundActivities()).toEqual(["另一个操作"]);endOther();
  });
  it("真实结构编辑器切组先确认，取消逐字保留原段且没有保存请求",async()=>{
    const group=(id:string)=>({id,userId:"u",name:`组${id}`,status:"active",version:1,createdAt:"2026-10-18T00:00:00Z",updatedAt:"2026-10-18T00:00:00Z",members:[]});
    localStorage.setItem("creatoros:current-group","a");window.history.replaceState(null,"","/");
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({data:[group("a"),group("b")],meta:{requestId:"guard",page:1,pageSize:100,total:2}}),{status:200})));
    try{
      render(<AccountSwitcher collapsed={false}/>);renderToggle(SECTIONS,{artifactId:"guard-structure"});await screen.findByRole("button",{name:"当前账号组：组a"});
      fireEvent.change(screen.getByLabelText("第 1 段正文"),{target:{value:"需要逐字保留的结构稿"}});
      fireEvent.pointerDown(screen.getByTestId("account-switcher-trigger"),{button:0,ctrlKey:false,pointerType:"mouse"});fireEvent.click(screen.getByRole("menuitem",{name:"组b"}));
      expect(screen.getByTestId("account-switch-confirm")).toBeVisible();expect(localStorage.getItem("creatoros:current-group")).toBe("a");
      fireEvent.click(screen.getByTestId("account-switch-cancel"));expect(screen.getByLabelText("第 1 段正文")).toHaveValue("需要逐字保留的结构稿");expect(mockCreateArtifactVersion).not.toHaveBeenCalled();expect(localStorage.getItem("creatoros:current-group")).toBe("a");
    }finally{vi.unstubAllGlobals();}
  });
  it("有 sections → 默认结构编辑视图(徽章/标题/正文/时间字数可见);切编辑回 TipTap children", () => {
    renderToggle(SECTIONS);
    expect(
      screen.getByRole("button", { name: "纯文本稿" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "分镜脚本" }),
    ).toBeInTheDocument();
    // 默认即结构视图:编辑器 children 不渲,分段卡渲 3 张。
    expect(screen.queryByTestId("editor-stub")).toBeNull();
    expect(sectionCards()).toHaveLength(3);
    // 段型徽章 = select,展示当前段型。
    const typeSelects = document.querySelectorAll(
      '[data-slot="script-section-type"]',
    ) as NodeListOf<HTMLSelectElement>;
    expect(typeSelects[0]!.value).toBe("hook");
    expect(typeSelects[2]!.value).toBe("golden_quote");
    // 标题/正文可编辑控件承载原内容。
    expect(screen.getByDisplayValue("开场钩子")).toBeInTheDocument();
    expect(
      screen.getByDisplayValue(/前 3 秒直接放结论/),
    ).toBeInTheDocument();
    // 时间 + 字数行(第一段 0:00–0:15)。
    expect(screen.getByText(/0:00–0:15/)).toBeInTheDocument();
    // 切回编辑视图 → children 渲染。
    fireEvent.click(document.querySelector('[data-slot="script-view-edit"]')!);
    expect(screen.getByTestId("editor-stub")).toBeInTheDocument();
  });

  it("无 sections → 默认编辑视图;切结构给引导空态 + 可加第一段起结构稿", () => {
    renderToggle([]);
    expect(screen.getByTestId("editor-stub")).toBeInTheDocument();
    fireEvent.click(
      document.querySelector('[data-slot="script-view-structure"]')!,
    );
    expect(
      document.querySelector('[data-slot="script-structure-empty"]'),
    ).not.toBeNull();
    expect(
      screen.getByText(/让编导整稿起草会自动带分段/),
    ).toBeInTheDocument();
    // 「加第一段」→ 出一张钩子段卡,空态消失。
    fireEvent.click(
      document.querySelector('[data-slot="script-structure-add-first"]')!,
    );
    expect(
      document.querySelector('[data-slot="script-structure-empty"]'),
    ).toBeNull();
    expect(sectionCards()).toHaveLength(1);
    const select = document.querySelector(
      '[data-slot="script-section-type"]',
    ) as HTMLSelectElement;
    expect(select.value).toBe("hook");
  });
});

describe("ScriptStructureEditor(交互)", () => {
  it("换段型徽章 / 改标题正文 → 状态翻「有未保存的修改」", () => {
    renderToggle(SECTIONS);
    const typeSelect = document.querySelectorAll(
      '[data-slot="script-section-type"]',
    )[1] as HTMLSelectElement;
    fireEvent.change(typeSelect, { target: { value: "transition" } });
    expect(typeSelect.value).toBe("transition");

    const heading = screen.getByDisplayValue("开场钩子");
    fireEvent.change(heading, { target: { value: "更锋利的钩子" } });
    expect(screen.getByDisplayValue("更锋利的钩子")).toBeInTheDocument();

    const status = document.querySelector(
      '[data-slot="structure-save-status"]',
    )!;
    expect(status.getAttribute("data-save-status")).toBe("dirty");
    expect(screen.getByText("有未保存的修改")).toBeInTheDocument();
  });

  it("上移/下移/删除/在下方加段:段序与段数如实变化", () => {
    renderToggle(SECTIONS);
    // 第二段上移 → 「先把环境锁死…」成为第一段正文。
    const upButtons = document.querySelectorAll('[data-op-id="section-move-up"]');
    fireEvent.click(upButtons[1]!);
    let bodies = document.querySelectorAll(
      '[data-slot="script-section-body"]',
    ) as NodeListOf<HTMLTextAreaElement>;
    expect(bodies[0]!.value).toContain("先把环境锁死");
    // 第一段下移 → 换回去。
    const downButtons = document.querySelectorAll(
      '[data-op-id="section-move-down"]',
    );
    fireEvent.click(downButtons[0]!);
    bodies = document.querySelectorAll(
      '[data-slot="script-section-body"]',
    ) as NodeListOf<HTMLTextAreaElement>;
    expect(bodies[0]!.value).toContain("前 3 秒直接放结论");
    // 首段上移禁用 / 末段下移禁用。
    expect(
      (document.querySelectorAll('[data-op-id="section-move-up"]')[0] as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (document.querySelectorAll('[data-op-id="section-move-down"]')[2] as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // 在第一段下方加段 → 4 张卡,第二张是空的正文段。
    fireEvent.click(
      document.querySelectorAll('[data-op-id="section-insert-below"]')[0]!,
    );
    expect(sectionCards()).toHaveLength(4);
    const newSelect = document.querySelectorAll(
      '[data-slot="script-section-type"]',
    )[1] as HTMLSelectElement;
    expect(newSelect.value).toBe("body");
    // 删除新加的段 → 回 3 张。
    fireEvent.click(
      document.querySelectorAll('[data-op-id="section-remove"]')[1]!,
    );
    expect(sectionCards()).toHaveLength(3);
  });
});

describe("ScriptStructureEditor(保存)", () => {
  it("保存 → createArtifactVersion 带 contentText 拼接 + contentData.sections 全量(金句强制 emphasis)→ refresh", async () => {
    renderToggle(SECTIONS, { artifactId: "art-1" });
    // 改第一段标题制造 dirty,解锁保存。
    fireEvent.change(screen.getByDisplayValue("开场钩子"), {
      target: { value: "v3 钩子" },
    });
    const saveBtn = document.querySelector(
      '[data-slot="structure-save-button"]',
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await screen.findByText("已保存");
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1);
    const input = mockCreateArtifactVersion.mock.calls[0]![0] as {
      params: { artifactId: string };
      body: {
        contentText: string;
        changeSummary: string;
        contentData: { sections: Array<Record<string, unknown>>; html?: unknown };
      };
    };
    expect(input.params.artifactId).toBe("art-1");
    expect(input.body.changeSummary).toBe("结构编辑");
    // 不写 html:读侧从新 sections 重拼,避免结构改动被旧富文本盖掉。
    expect(input.body.contentData.html).toBeUndefined();
    const sections = input.body.contentData.sections;
    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({
      type: "hook",
      heading: "v3 钩子",
      emphasis: true,
      startSeconds: 0,
      endSeconds: 15,
    });
    // 金句段:emphasis 未标也强制 true(段型语义)。
    expect(sections[2]).toMatchObject({ type: "golden_quote", emphasis: true });
    // contentText = heading\nbody 段间双换行拼接。
    expect(input.body.contentText).toContain("v3 钩子\n前 3 秒直接放结论");
    expect(input.body.contentText).toContain("\n\n");
    expect(mockRouter.refresh).toHaveBeenCalledTimes(1);
  });

  it("artifactId 缺省 + projectId → ensureScriptArtifact getOrCreate 再落库(首存不假成功)", async () => {
    renderToggle(SECTIONS, { artifactId: null, projectId: "proj-1" });
    fireEvent.change(screen.getByDisplayValue("开场钩子"), {
      target: { value: "首存钩子" },
    });
    fireEvent.click(
      document.querySelector('[data-slot="structure-save-button"]')!,
    );
    await screen.findByText("已保存");
    // getOrCreate:先 list(空)→ create → 用新建 id 落版本。
    expect(mockListArtifacts).toHaveBeenCalled();
    expect(mockCreateArtifact).toHaveBeenCalled();
    const input = mockCreateArtifactVersion.mock.calls[0]![0] as {
      params: { artifactId: string };
    };
    expect(input.params.artifactId).toBe("art-created");
    expect(input).toMatchObject({body:{expectedCurrentVersionId:"blank-1"}});
  });

  it.each(["丢失响应", "切组后收到响应"])("首存创建已提交但%s，原组手动重试复用预留并提交最新输入", async reason => {
    const pending = structureDeferred<void>();
    const target = {
      id: "project-target", stage: "script", artifactType: "output_script", contentOutputId: null,
      currentVersionId: "initial", currentVersionIsReserved: true,
    };
    mockListArtifacts.mockResolvedValueOnce([]).mockResolvedValueOnce([target]);
    mockCreateArtifact.mockImplementationOnce(async () => {
      await pending.promise;
      if (reason === "丢失响应") throw Error("网络中断");
      return target;
    });
    const changeGroup = (away: boolean) => act(() => {
      if (away) localStorage.setItem("creatoros:current-group", "另一组");
      else localStorage.removeItem("creatoros:current-group");
      window.dispatchEvent(new Event("creatoros:accounts-changed"));
    });
    renderToggle(SECTIONS, { artifactId: null, projectId: "p" });
    const input = screen.getByLabelText("第 1 段正文");
    const save = () => fireEvent.click(screen.getByRole("button", { name: "保存" }));
    fireEvent.change(input, { target: { value: "保留原稿" } });
    save();
    await waitFor(() => expect(mockCreateArtifact).toHaveBeenCalledOnce());
    expect(mockCreateArtifact.mock.calls[0]?.[0]).toMatchObject({ params: { projectId: "p" }, body: { requireNoScript: true } });
    if (reason === "切组后收到响应") changeGroup(true);
    await act(async () => { pending.resolve(); });
    if (reason === "切组后收到响应") {
      expect(input).not.toBeVisible();
      changeGroup(false);
    }
    await screen.findByRole("alert");
    expect(input).toHaveValue("保留原稿");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
    expect(mockRouter.refresh).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "保留原稿，补一句" } });
    save();
    await screen.findByText("已保存");
    expect(mockListArtifacts).toHaveBeenCalledTimes(2);
    expect(mockCreateArtifact).toHaveBeenCalledOnce();
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({
      params: { artifactId: target.id },
      body: { expectedCurrentVersionId: target.currentVersionId, contentText: expect.stringContaining("保留原稿，补一句") },
    });
  });

  it("空白页首次保存复用项目级 AI 预留，但不能拿其他作品的预留当作基点", async () => {
    mockListArtifacts.mockResolvedValueOnce([
      {id:"video",contentOutputId:"other",stage:"script",artifactType:"output_script",currentVersionIsReserved:true,currentVersionId:"v-video"},
      {id:"reserved",contentOutputId:null,stage:"script",artifactType:"output_script",currentVersionIsReserved:true,currentVersionId:"v-reserved"},
    ]);
    renderToggle(SECTIONS, {artifactId:null,projectId:"p"});
    fireEvent.change(screen.getByLabelText("第 1 段正文"), {target:{value:"首份正式稿"}});
    fireEvent.click(screen.getByRole("button", {name:"保存"}));
    await screen.findByText("已保存");
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({params:{artifactId:"reserved"},body:{expectedCurrentVersionId:"v-reserved"}});
    expect(mockCreateArtifact).not.toHaveBeenCalled();
  });

  it("空白页打开后出现正式稿，即使正式稿为空也不能抢用其锚点", async () => {
    mockListArtifacts.mockResolvedValueOnce([{id:"formal",stage:"script",artifactType:"master_script",currentVersionId:"empty"}]);
    renderToggle(SECTIONS, {artifactId:null,projectId:"p"});
    fireEvent.change(screen.getByLabelText("第 1 段正文"), {target:{value:"不要覆盖新正式稿"}});
    fireEvent.click(screen.getByRole("button", {name:"保存"}));
    await screen.findByRole("alert");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
    expect(mockCreateArtifact).not.toHaveBeenCalled();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("不要覆盖新正式稿");
  });

  it("[T-732] 保存携带当前版本并发锚点，禁止旧稿覆盖刚写入的新整稿", async () => {
    renderToggle(SECTIONS, {
      artifactId: "art-1",
      currentVersionId: "version-6",
    });
    fireEvent.change(screen.getByDisplayValue("开场钩子"), {
      target: { value: "基于 v6 的本地修改" },
    });
    fireEvent.click(
      document.querySelector('[data-slot="structure-save-button"]')!,
    );
    await screen.findByText("已保存");

    const input = mockCreateArtifactVersion.mock.calls[0]![0] as {
      body: { expectedCurrentVersionId?: string };
    };
    expect(input.body.expectedCurrentVersionId).toBe("version-6");
  });

  it("全部段清空 → 保存禁用并提示,不产空版本", () => {
    renderToggle([SECTIONS[0]!], { artifactId: "art-1" });
    fireEvent.change(screen.getByDisplayValue("开场钩子"), {
      target: { value: "" },
    });
    fireEvent.change(
      document.querySelector('[data-slot="script-section-body"]')!,
      { target: { value: "" } },
    );
    const saveBtn = document.querySelector(
      '[data-slot="structure-save-button"]',
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(
      screen.getByText(/至少留一段有内容的段落才能保存/),
    ).toBeInTheDocument();
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
});

describe("[T-716] AI 改写本段", () => {
  it("点击按钮自动携带稿件/版本/段落/原文锚点，不让模型或用户补技术 ID", async () => {
    renderToggleWithChat(SECTIONS, {
      artifactId: "artifact-1",
      currentVersionId: "version-6",
    });

    fireEvent.click(screen.getByRole("button", { name: "AI 改写第 2 段" }));

    await waitFor(() => {
      const raw = screen.getByTestId("chat-request-probe").textContent || "";
      expect(raw).not.toBe("");
      const request = JSON.parse(raw) as {
        functionKey: string;
        selection: Record<string, string | number>;
      };
      expect(request.functionKey).toBe("script.patch");
      expect(request.selection).toMatchObject({
        kind: "script_section",
        id: "s-2",
        artifactId: "artifact-1",
        versionId: "version-6",
        sectionIndex: 1,
        excerpt: "先把环境锁死,再逐模块复现。",
      });
    });
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });

  it("[T-732] 整稿换版后段落与版本作为同一快照重绑，再点击只发送新版本正文", async () => {
    const currentSections = SECTIONS.map((section, index) => ({
      ...section,
      id: `current-${index + 1}`,
      body: `当前 v10 第 ${index + 1} 段正文`,
    }));
    const rendered = renderToggleWithChat(SECTIONS, {
      artifactId: "artifact-1",
      currentVersionId: "version-9",
    });

    rendered.rerender(
      <DraftChatRequestProvider>
        <ScriptStructureToggle
          sections={currentSections}
          artifactId="artifact-1"
          currentVersionId="version-10"
        >
          <div data-testid="editor-stub">编辑器</div>
        </ScriptStructureToggle>
        <ChatRequestProbe />
      </DraftChatRequestProvider>,
    );

    await waitFor(() =>
      expect(screen.getByLabelText("第 2 段正文")).toHaveValue(
        "当前 v10 第 2 段正文",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "AI 改写第 2 段" }));

    await waitFor(() => {
      const request = JSON.parse(
        screen.getByTestId("chat-request-probe").textContent || "{}",
      ) as { selection?: Record<string, string | number> };
      expect(request.selection).toMatchObject({
        id: "current-2",
        artifactId: "artifact-1",
        versionId: "version-10",
        sectionIndex: 1,
        excerpt: "当前 v10 第 2 段正文",
      });
    });
  });

  it("本地段落有未保存修改时先自动保存，再用新版本和新原文打开局部改写", async () => {
    renderToggleWithChat(SECTIONS, {
      artifactId: "artifact-1",
      currentVersionId: "version-6",
    });
    fireEvent.change(screen.getByLabelText("第 2 段正文"), {
      target: { value: "这是刚刚在稿面改过、还没手动保存的新原文。" },
    });

    fireEvent.click(screen.getByRole("button", { name: "AI 改写第 2 段" }));

    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1));
    const saved = mockCreateArtifactVersion.mock.calls[0]![0] as {
      body: { changeSummary: string };
    };
    expect(saved.body.changeSummary).toBe("AI 局部改稿前自动保存");

    await waitFor(() => {
      const request = JSON.parse(
        screen.getByTestId("chat-request-probe").textContent || "{}",
      ) as { selection?: Record<string, string | number> };
      expect(request.selection).toMatchObject({
        id: "s-2",
        artifactId: "artifact-1",
        versionId: "av-new",
        sectionIndex: 1,
        excerpt: "这是刚刚在稿面改过、还没手动保存的新原文。",
      });
    });
  });
});

// ── [T-387b] 凝固分镜 visual:渲染 + 保存透传 ─────────────────────────────────

describe("ScriptStructureEditor(凝固分镜 visual)", () => {
  const WITH_VISUAL: ScriptSectionView[] = [
    {
      ...SECTIONS[0]!,
      visual: {
        description: "产品操作录屏特写",
        assetRefs: ["asset-9"],
        missing: ["对比图表"],
      },
    },
    SECTIONS[1]!,
  ];

  it("有 visual 的段渲画面描述/点名素材/缺素材;无 visual 的段不渲(旧稿零回归)", () => {
    renderToggle(WITH_VISUAL, {
      artifactId: "art-1",
      assetLabels: { "asset-9": "选题卡操作录屏.mov" },
    });
    const blocks = document.querySelectorAll(
      '[data-slot="script-section-visual"]',
    );
    expect(blocks).toHaveLength(1); // 只有第一段有
    expect(blocks[0]!.textContent).toContain("产品操作录屏特写");
    expect(blocks[0]!.textContent).toContain("选题卡操作录屏.mov");
    expect(blocks[0]!.textContent).not.toContain("asset-9");
    expect(blocks[0]!.textContent).toContain("对比图表");
  });

  it("结构编辑保存 → visual 原样带回(不洗掉分镜真源);无 visual 的段不带字段", async () => {
    renderToggle(WITH_VISUAL, { artifactId: "art-1" });
    fireEvent.change(screen.getByDisplayValue("开场钩子"), {
      target: { value: "改标题" },
    });
    fireEvent.click(
      document.querySelector('[data-slot="structure-save-button"]')!,
    );
    await screen.findByText("已保存");
    const input = mockCreateArtifactVersion.mock.calls[0]![0] as {
      body: { contentData: { sections: Array<Record<string, unknown>> } };
    };
    const sections = input.body.contentData.sections;
    expect(sections[0]!.visual).toEqual({
      description: "产品操作录屏特写",
      assetRefs: ["asset-9"],
      missing: ["对比图表"],
    });
    expect(sections[1]!.visual).toBeUndefined();
  });
});

const strictStructureFlush = vi.fn<ReturnType<typeof useDraftChatRequest>["flushSaveStrict"]>();
function StructureFlushProbe() {
  const { flushSaveStrict } = useDraftChatRequest();
  useLayoutEffect(() => { strictStructureFlush.mockImplementation(flushSaveStrict); }, [flushSaveStrict]);
  return null;
}
it("结构视图严格 flush 未知不吞掉，保留编辑与原回执而不盲append", async () => {
  mockGetArtifact.mockResolvedValue({ id: "a1", projectId: "p1", currentVersionId: "v1" });
  mockListArtifactVersions.mockResolvedValue([{ id: "v1", artifactId: "a1", contentText: "旧稿", contentData: { sections: SECTIONS } }]);
  render(<DraftChatRequestProvider><StructureFlushProbe /><ScriptStructureToggle sections={SECTIONS} artifactId="a1" projectId="p1" currentVersionId="v1"><div /></ScriptStructureToggle></DraftChatRequestProvider>);
  const input = document.querySelector('textarea')!;
  fireEvent.change(input, { target: { value: "当前新正文" } });
  mockCreateArtifactVersion.mockRejectedValueOnce(new Error("保存失败"));
  await act(async () => { await expect(strictStructureFlush()).rejects.toThrow("保存失败"); });
  expect(input.value).toBe("当前新正文");
  await act(async () => { await expect(strictStructureFlush()).rejects.toThrow("原保存结果未知"); });
  expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({ body: { expectedCurrentVersionId: "v1", contentText: expect.stringContaining("当前新正文") } });
});

const prepareStructure = vi.fn<ReturnType<typeof useDraftChatRequest>["prepareScriptForCreation"]>();
const captureStructureAdoption = vi.fn<ReturnType<typeof useDraftChatRequest>["captureScriptAdoption"]>();
function StructureCreationProbe() {
  const { prepareScriptForCreation, captureScriptAdoption } = useDraftChatRequest();
  useLayoutEffect(() => { prepareStructure.mockImplementation(prepareScriptForCreation); }, [prepareScriptForCreation]);
  useLayoutEffect(() => { captureStructureAdoption.mockImplementation(captureScriptAdoption); }, [captureScriptAdoption]);
  return null;
}
function creationStructure(props: { artifactId?: string | null; sections?: ScriptSectionView[]; versionId?: string } = {}) {
  return <DraftChatRequestProvider><StructureCreationProbe />
    <ScriptStructureToggle sections={props.sections ?? SECTIONS} artifactId={props.artifactId === undefined ? "structure-real" : props.artifactId}
      projectId="structure-project" currentVersionId={props.artifactId === null ? null : props.versionId ?? "version-before"}>
      <div data-testid="rich-view">纯文本视图</div>
    </ScriptStructureToggle>
  </DraftChatRequestProvider>;
}
function structurePayload(sections: ScriptSectionView[]) {
  return sections.map(s => ({ ...s, emphasis: s.type === "golden_quote" ? true : s.emphasis }));
}
type StructureRequest = Parameters<typeof client.createArtifactVersion>[0] & {
  body: { contentData: { sections: ReturnType<typeof structurePayload> }; contentText: string };
};
function structureBoundary(sections = SECTIONS) {
  let current = "version-before";
  const first = structurePayload(sections);
  const versions = [{ id: current, artifactId: "structure-real", contentText: plainTextFromSections(first), contentData: { sections: first } }];
  mockGetArtifact.mockImplementation(async () => ({ id: "structure-real", projectId: "structure-project", currentVersionId: current }));
  mockListArtifactVersions.mockImplementation(async () => versions);
  mockCreateArtifactVersion.mockImplementation(async raw => {
    const input = raw as StructureRequest;
    current = `version-created-${versions.length}`;
    const version = { id: current, artifactId: input.params.artifactId, contentText: input.body.contentText, contentData: input.body.contentData };
    versions.unshift(version);
    return version;
  });
  return { versions, setCurrent: (id: string) => { current = id; } };
}
function structureDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
describe("T-1070 默认分镜严格确认（真实Provider与原client边界）", () => {
  beforeEach(() => {
    mockCreateArtifactVersion.mockReset(); mockGetArtifact.mockReset(); mockListArtifactVersions.mockReset();
    mockListArtifacts.mockReset(); mockCreateArtifact.mockReset();
    localStorage.setItem("creatoros:current-group", "structure-group");
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.removeItem("creatoros:current-group"); });
  it("默认分镜真实注册，已保存全文和版本读回后才给source", async () => {
    structureBoundary(); render(creationStructure());
    expect(screen.queryByTestId("rich-view")).not.toBeInTheDocument();
    await act(async () => expect(await prepareStructure()).toEqual({ kind: "project_script", id: "structure-real", versionId: "version-before" }));
    expect(mockGetArtifact).toHaveBeenCalled(); expect(mockListArtifactVersions).toHaveBeenCalled();
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it.each(["断网", "明确拒绝"])("首个请求%s后，原基点还在，用户手动重试可以保存当前分镜", async reason => {
    structureBoundary();
    render(creationStructure());
    const change = (value: string) => fireEvent.change(screen.getByLabelText("第 1 段正文"), {target:{value}});
    const save = () => fireEvent.click(screen.getByRole("button", {name:"保存"}));
    mockCreateArtifactVersion.mockRejectedValueOnce(reason === "断网" ? Error(reason)
      : new HttpTransportError(reason,{status:400,code:ErrorCode.ValidationError}));
    change("第一稿"); save();
    await screen.findByRole("alert");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    change("继续修改后的分镜");
    save();
    await screen.findByText("已保存");
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
    expect(mockCreateArtifactVersion.mock.calls[1]?.[0]).toMatchObject({
      params:{artifactId:"structure-real"},
      body:{expectedCurrentVersionId:"version-before",contentText:expect.stringContaining("继续修改后的分镜")},
    });
  });
  it("旧主稿分镜保存中出现新目标，原稿继续输入、原目标回执与切换确认互相隔离", async () => {
    const pending = structureDeferred<unknown>();
    mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
    const view = (fresh: boolean) => creationStructure({
      artifactId:fresh?"other-script":"structure-real",versionId:fresh?"other-version":"version-before",
      sections:fresh ? [{...SECTIONS[0]!,body:"新目标正式正文"}] : SECTIONS,
    });
    const page=render(view(false));
    const body=screen.getByLabelText("第 1 段正文");
    fireEvent.change(body,{target:{value:"主稿保存在途"}});
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    page.rerender(view(true));
    expect(body).toBeVisible();
    expect(screen.getByRole("alertdialog")).toBeVisible();
    fireEvent.change(body,{target:{value:"继续输入的主稿"}});
    await act(async()=>pending.resolve({id:"saved-a",artifactId:"structure-real"}));
    expect(body).toHaveValue("继续输入的主稿");
    fireEvent.click(screen.getByRole("button",{name:"放弃修改并打开新稿"}));
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("新目标正式正文");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({params:{artifactId:"structure-real"}});
  });
  it("分镜中文输入时收到新目标，完成组字前不可放弃或切换", async () => {
    const page=render(creationStructure());
    const body=screen.getByLabelText("第 1 段正文");
    const canApply = captureStructureAdoption("structure-project","group:structure-group");
    expect(canApply()).toBe(true);
    fireEvent.compositionStart(body);
    expect(canApply()).toBe(false);
    expect(()=>captureStructureAdoption("structure-project","group:structure-group")).toThrow();
    page.rerender(creationStructure({artifactId:"other",versionId:"v2"}));
    expect(body).toBeVisible();
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(screen.getByRole("button",{name:/打开新稿/})).toBeDisabled();
    fireEvent.compositionEnd(body);
    fireEvent.change(body,{target:{value:"最后一个字"}});
    fireEvent.click(screen.getByRole("button",{name:"继续编辑原稿"}));
    expect(body).toHaveValue("最后一个字");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("当前未保存稿保真实ID、类型、时间与完整visual，旧html不覆盖新sections", async () => {
    const sections = SECTIONS.map((s, i) => i === 0 ? { ...s, visual: { description: "当前画面", assetRefs: ["real-asset"], missing: [], extra: { keep: true } } } : structuredClone(s));
    const server = structureBoundary(sections);
    (server.versions[0]!.contentData as Record<string, unknown>).html = "<p>旧正文</p>";
    render(creationStructure({ sections }));
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "新正文🦊，完整保留。" } });
    await act(async () => expect(await prepareStructure()).toMatchObject({ id: "structure-real", versionId: "version-created-1" }));
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(mockCreateArtifactVersion.mock.calls[0]![0]).toMatchObject({ params: { artifactId: "structure-real" }, body: { expectedCurrentVersionId: "version-before", contentData: { sections: [{ ...structurePayload(sections)[0], body: "新正文🦊，完整保留。" }, ...structurePayload(sections).slice(1)] } } });
    expect((mockCreateArtifactVersion.mock.calls[0]![0] as StructureRequest).body.contentData).not.toHaveProperty("html");
  });
  it("首次ensure真实ID保留，两次明确编辑不再次ensure或猜其它脚本", async () => {
    structureBoundary(); mockListArtifacts.mockResolvedValue([]); mockCreateArtifact.mockResolvedValue({ id: "structure-real", currentVersionId: "version-before" });
    render(creationStructure({ artifactId: null }));
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "首次编辑" } });
    await act(async () => expect(await prepareStructure()).toMatchObject({ id: "structure-real", versionId: "version-created-1" }));
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "二次编辑" } });
    await act(async () => expect(await prepareStructure()).toMatchObject({ id: "structure-real", versionId: "version-created-2" }));
    expect(mockCreateArtifact).toHaveBeenCalledOnce(); expect(mockListArtifacts).toHaveBeenCalledOnce();
    expect((mockCreateArtifactVersion.mock.calls[1]![0] as StructureRequest).body.expectedCurrentVersionId).toBe("version-created-1");
  });
  it("保存期间继续输入拒绝本次确认且保留新稿", async () => {
    structureBoundary(); const pending = structureDeferred<unknown>(); mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
    render(creationStructure());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "正在保存的稿" } });
    let failure!: Promise<void>;
    await act(async () => { failure = expect(prepareStructure()).rejects.toThrow(/改变|修改/); });
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "保存途中新稿" } });
    await act(async () => { pending.resolve({ id: "known-saved", artifactId: "structure-real" }); await failure; });
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("保存途中新稿");
  });
  it("切纯文本视图注销token，迟到原保存不发旧source", async () => {
    structureBoundary(); const pending = structureDeferred<unknown>(); mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
    const mounted = render(creationStructure()); fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "当前结构稿" } });
    let failure!: Promise<void>; await act(async () => { failure = expect(prepareStructure()).rejects.toThrow(/改变|卸载|切换/); });
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "纯文本稿" }));
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("当前结构稿");
    expect(screen.queryByTestId("rich-view")).toBeNull();
    await act(async () => { pending.resolve({ id: "late-known", artifactId: "structure-real" }); await failure; });
    mounted.rerender(creationStructure({versionId:"late-known"}));
    expect(screen.getByTestId("rich-view")).toBeVisible();
    await expect(prepareStructure()).rejects.toThrow("脚本尚未准备好");
  });
  it("无响应ID的UNKNOWN不把同正文旧current当回执，也不盲append", async () => {
    structureBoundary(); render(creationStructure());
    const body = SECTIONS[0]!.body;
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "临时修改" } });
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: body } });
    mockCreateArtifactVersion.mockRejectedValueOnce(Error("保存响应未知"));
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("保存响应未知"); });
    await act(async () => { await expect(prepareStructure()).rejects.toThrow(/未知|原保存|回执/); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue(body);
  });
  it("原公共transport明确409 ConflictError后保dirty和原错误，用户再次确认可沿同base/body保存", async () => {
    structureBoundary(); render(creationStructure());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "未写入的当前稿🦊" } });
    const dispatch = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: {
      code: ErrorCode.ConflictError, message: "内容已在其他页面更新，请刷新后基于当前版本重试", details: {},
    } }), { status: 409, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", dispatch);
    mockCreateArtifactVersion.mockImplementationOnce(input => createHttpTransport().request(ENDPOINTS.createArtifactVersion, input as StructureRequest));
    await act(async () => { await expect(prepareStructure()).rejects.toMatchObject({ status: 409, code: ErrorCode.ConflictError }); });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(JSON.parse(dispatch.mock.calls[0]![1]!.body as string)).toMatchObject({ id: "artifacts.versions.create", input: { params: { artifactId: "structure-real" }, body: { expectedCurrentVersionId: "version-before" } } });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("未写入的当前稿🦊");
    expect(document.querySelector('[data-slot="structure-save-status"]')).toHaveAttribute("data-save-status", "dirty");
    const original = structuredClone(mockCreateArtifactVersion.mock.calls[0]![0]);
    await act(async () => expect(await prepareStructure()).toMatchObject({ versionId: "version-created-1" }));
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
    expect(mockCreateArtifactVersion.mock.calls[1]![0]).toEqual(original);
  });
  it("手工保存收到明确CAS拒绝后下一次严格确认核并发current，不把它换成原base覆盖", async () => {
    const server = structureBoundary(); render(creationStructure());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "保留我的未保存稿" } });
    server.versions.unshift({ ...server.versions[0]!, id: "another-user-version" });
    server.setCurrent("another-user-version");
    mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("原CAS明确拒绝", { status: 409, code: ErrorCode.ConflictError }));
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    await waitFor(() => expect(document.querySelector('[data-slot="structure-save-status"]')).toHaveAttribute("data-save-status", "dirty"));
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("脚本已并发更新"); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("保留我的未保存稿");
    mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("原CAS仍拒绝", { status: 409, code: ErrorCode.ConflictError }));
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2));
    expect((mockCreateArtifactVersion.mock.calls[1]![0] as StructureRequest).body.expectedCurrentVersionId).toBe("version-before");
  });
  it("首次ensure后明确CAS拒绝保真实ID和原prior，后续current变更不自动rebasing", async () => {
    const server = structureBoundary(); mockListArtifacts.mockResolvedValue([]); mockCreateArtifact.mockResolvedValue({ id: "structure-real", currentVersionId: "version-before" });
    render(creationStructure({ artifactId: null }));
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "首份当前稿" } });
    mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("首次CAS明确拒绝", { status: 409, code: ErrorCode.ConflictError }));
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("首次CAS明确拒绝"); });
    server.versions.unshift({ ...server.versions[0]!, id: "another-user-version" });
    server.setCurrent("another-user-version");
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("脚本已并发更新"); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(mockCreateArtifact).toHaveBeenCalledOnce(); expect(mockListArtifacts).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("首份当前稿");
  });
  it.each([
    { status: 503, code: ErrorCode.ConflictError },
    { status: 409, code: "CONFLICT" },
    { status: 409, code: null },
    { status: 400, code: ErrorCode.ValidationError },
  ])("非原明确CAS拒绝 $status/$code 继续保UNKNOWN意图，不再次append", async ({ status, code }) => {
    structureBoundary(); render(creationStructure());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "未知时保留这份稿" } });
    mockCreateArtifactVersion.mockRejectedValueOnce(new HttpTransportError("原请求结果需保守恢复", { status, code }));
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("原请求结果需保守恢复"); });
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("没有唯一版本回执"); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("未知时保留这份稿");
  });
  it("已known版本的读回失败恢复原ID，不再追加；并发current换版明确拒绝", async () => {
    const server = structureBoundary(); render(creationStructure());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "已保存但读回丢失" } });
    mockListArtifactVersions.mockRejectedValueOnce(Error("读回未知"));
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("读回未知"); });
    await act(async () => expect(await prepareStructure()).toMatchObject({ versionId: "version-created-1" }));
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    server.setCurrent("another-user-version");
    await act(async () => { await expect(prepareStructure()).rejects.toThrow(/并发|当前版本|更新/); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });
  it("无响应ID时新current恰好同文也不能冒充这次保存回执", async () => {
    const server = structureBoundary(); render(creationStructure());
    fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "另一用户也可能写的稿" } });
    mockCreateArtifactVersion.mockRejectedValueOnce(Error("网络响应未知"));
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("网络响应未知"); });
    const body = (mockCreateArtifactVersion.mock.calls[0]![0] as StructureRequest).body;
    server.versions.unshift({ id: "another-same-text", artifactId: "structure-real", contentText: body.contentText, contentData: structuredClone(body.contentData) });
    server.setCurrent("another-same-text");
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("没有唯一版本回执"); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });
  it("等待原手工保存超过旧10s仍不提前确认、不启动第二次save", async () => {
    const server = structureBoundary(); const pending = structureDeferred<unknown>(); mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
    render(creationStructure()); fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "慢保存仍等完整回执" } });
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    vi.useFakeTimers(); let settled = false; let prepared!: Promise<unknown>;
    await act(async () => { prepared = prepareStructure().then(value => { settled = true; return value; }); await vi.advanceTimersByTimeAsync(12_000); });
    expect(settled).toBe(false); expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    const body = (mockCreateArtifactVersion.mock.calls[0]![0] as StructureRequest).body;
    const saved = { id: "manual-known", artifactId: "structure-real", contentText: body.contentText, contentData: body.contentData };
    server.versions.unshift(saved); server.setCurrent(saved.id);
    await act(async () => { pending.resolve(saved); expect(await prepared).toEqual({ kind: "project_script", id: "structure-real", versionId: "manual-known" }); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });
  it("工作区切换或卸载后迟到保存只保原回执，不更新新scope或返回source", async () => {
    structureBoundary(); const pending = structureDeferred<unknown>(); mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
    render(creationStructure()); fireEvent.change(screen.getByLabelText("第 1 段正文"), { target: { value: "原工作区的稿" } });
    let failure!: Promise<void>; await act(async () => { failure = expect(prepareStructure()).rejects.toThrow(/工作区|卸载|切换/); });
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledOnce());
    act(() => { localStorage.setItem("creatoros:current-group", "other-group"); window.dispatchEvent(new Event("creatoros:accounts-changed")); });
    await act(async () => { pending.resolve({ id: "old-scope-known", artifactId: "structure-real" }); await failure; });
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("原工作区的稿");
    expect(screen.getByLabelText("第 1 段正文")).not.toBeVisible();
    await act(async () => { await expect(prepareStructure()).rejects.toThrow(/工作区|切换/); });
    act(() => { localStorage.setItem("creatoros:current-group", "structure-group"); window.dispatchEvent(new Event("creatoros:accounts-changed")); });
    expect(screen.getByLabelText("第 1 段正文")).toBeVisible();
    expect(screen.getByRole("button",{name:"保存"})).toBeEnabled();
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });
  it("真实外部props换版时generation使原读回失效，新稿完整保留", async () => {
    const server = structureBoundary(); const pending = structureDeferred<unknown[]>(); mockListArtifactVersions.mockReturnValueOnce(pending.promise);
    const view = render(creationStructure());
    let failure!: Promise<void>; await act(async () => { failure = expect(prepareStructure()).rejects.toThrow(/改变|修改/); });
    await waitFor(() => expect(mockListArtifactVersions).toHaveBeenCalledOnce());
    const sections = SECTIONS.map((s, i) => i === 0 ? { ...s, body: "外部完整新稿" } : s);
    view.rerender(creationStructure({ sections }));
    await act(async () => { pending.resolve(server.versions); await failure; });
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("外部完整新稿");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("artifact/project与exact version artifactId任一错配都拒绝确认", async () => {
    structureBoundary(); render(creationStructure());
    mockGetArtifact.mockResolvedValueOnce({ id: "structure-real", projectId: "foreign-project", currentVersionId: "version-before" });
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("不属于当前项目"); });
    mockListArtifactVersions.mockResolvedValueOnce([{ id: "version-before", artifactId: "foreign-artifact", contentText: "", contentData: {} }]);
    await act(async () => { await expect(prepareStructure()).rejects.toThrow("版本不属于原保存目标"); });
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("原rich的段间空行格式不同仍沿原CAS确认当前结构一次，不阻断默认视图", async () => {
    const server = structureBoundary(); server.versions[0]!.contentText = server.versions[0]!.contentText.replace("\n", "\n\n");
    render(creationStructure());
    await act(async () => expect(await prepareStructure()).toMatchObject({ versionId: "version-created-1" }));
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect((mockCreateArtifactVersion.mock.calls[0]![0] as StructureRequest).body).toMatchObject({ expectedCurrentVersionId: "version-before", contentText: plainTextFromSections(structurePayload(SECTIONS)), contentData: { sections: structurePayload(SECTIONS) } });
  });
});
