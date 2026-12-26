/**
 * 行为测试:TipTap 脚本富文本编辑器(T-019 / L4)。
 *
 * 覆盖:
 *  - 编辑器在 jsdom 下真挂载(ProseMirror contenteditable 出现),初值 HTML 灌入;
 *  - 工具栏 role="toolbar" + 每个格式按钮带 aria-pressed(真富文本控件,非装饰);
 *  - 保存(有 artifactId)→ client.createArtifactVersion 带 contentData.html + sections + contentText
 *    → router.refresh();fixture-only(无 artifactId)保存不打契约。
 *
 * TipTap/ProseMirror 在 jsdom 下用 `immediatelyRender:false`,故渲染异步 —— 用 waitFor 等。
 */

import * as React from "react";
import type { client } from "@/lib/contract-client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";

import { DraftChatRequestProvider, useDraftChatRequest } from "@/features/draft-workbench/draft-chat-request";
import { ScriptRichEditor } from "./script-rich-editor";
import { ScriptStructureToggle } from "./script-structure-view";
import { ErrorCode } from "@creatoros/contract";
import { HttpTransportError } from "@/lib/http-transport";
import {AccountSwitcher} from "@/components/shell/account-switcher";
import {beginForegroundActivity,hasForegroundActivity,listForegroundActivities,resetForegroundActivitiesForTest} from "@/lib/foreground-activity";

const mockRouter = {
  refresh: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
};
vi.mock("next/navigation", () => ({ useRouter: () => mockRouter }));

const mockCreateArtifactVersion = vi.fn(
  (input: unknown): Promise<unknown> => Promise.resolve({ id: "av-new", input }),
);
// [T-247] 偏好读(autosaveEnabled → 失焦自动保存)。缺省 false = 不自动保存。
const mockGetArtifact=vi.fn(),mockListArtifactVersions=vi.fn();
const mockReadVersion = vi.fn();
const mockEnsureScript=vi.hoisted(()=>vi.fn());
vi.mock('./ensure-script-artifact',()=>({ensureScriptArtifact:(...args:unknown[])=>mockEnsureScript(...args)}));
const mockGetPreferences = vi.fn(
  (): Promise<unknown> => Promise.resolve({ autosaveEnabled: false }),
);
vi.mock("@/lib/contract-client", () => ({
  client: {
    get getArtifactVersion() { return mockReadVersion.getMockImplementation() ? mockReadVersion : undefined; },
    createArtifactVersion: (input: unknown) =>
      mockCreateArtifactVersion(input),
    getPreferences: () => mockGetPreferences(),
    getArtifact:(input:unknown)=>mockGetArtifact(input),listArtifactVersions:(input:unknown)=>mockListArtifactVersions(input),
  },
}));

afterEach(() => cleanup());
beforeEach(() => {
  resetForegroundActivitiesForTest();
  localStorage.clear();
  mockRouter.refresh.mockClear();
  mockCreateArtifactVersion.mockReset();
  mockCreateArtifactVersion.mockImplementation((input:unknown)=>Promise.resolve({id:"av-new",input}));
  mockGetPreferences.mockClear();
  mockEnsureScript.mockClear();
  mockGetArtifact.mockReset();
  mockListArtifactVersions.mockReset();
  mockReadVersion.mockReset();
  mockGetPreferences.mockResolvedValue({ autosaveEnabled: false });
});

const INITIAL_HTML =
  "<h2>开场 15 秒</h2><p>你有没有想过浏览器也能帮你完成任务？</p><h2>金句</h2><p><strong>AI Native Browser 不是工具，而是同事。</strong></p>";

async function findProseMirror(): Promise<HTMLElement> {
  return await waitFor(() => {
    const el = document.querySelector(
      '[data-slot="script-prosemirror"]',
    ) as HTMLElement | null;
    expect(el).not.toBeNull();
    return el!;
  });
}

it("T-1382 准备候选落库后的外部版本不覆盖尚未保存的本地稿", async () => {
  let editor: Editor | null = null;
  const mounted = render(<ScriptRichEditor projectId="project-real" artifactId="a1" initialHtml="<p>已保存稿</p>" onEditorReady={value => {editor=value;}} />);
  await findProseMirror();
  await act(async () => {editor!.commands.setContent("<p>用户未保存的输入</p>");});
  mounted.rerender(<ScriptRichEditor projectId="project-real" artifactId="a1" initialHtml="<p>准备候选已采纳版本</p>" onEditorReady={value => {editor=value;}} />);
  expect(editor!.getText()).toBe("用户未保存的输入");
  expect(document.querySelector('[data-save-status="dirty"]')).not.toBeNull();
}, 120000);

it("T1382 dirty时到达的外部旧稿在本地保存后也不回灌",async()=>{
 let editor:Editor|null=null;
 const view=(html:string)=><DraftChatRequestProvider><FlushProbe/><ScriptRichEditor projectId="project-real" artifactId="a1" currentVersionId="version-1" initialHtml={html} onEditorReady={value=>{editor=value;}}/></DraftChatRequestProvider>;
 const mounted=render(view("<p>原正式稿</p>"));await findProseMirror();
 await act(async()=>{editor!.commands.setContent("<p>用户本地稿</p>");});mounted.rerender(view("<p>稍早采纳的外部稿</p>"));
 await act(async()=>{await strictFlush();});expect(editor!.getText()).toBe("用户本地稿");expect(document.querySelector('[data-save-status="saved"]')).not.toBeNull();
},120000);

describe("ScriptRichEditor (TipTap)", () => {
  it("dirty与保存在途登记离开保护，保存或卸载只释放自己的活动",async()=>{
    let editor:Editor|null=null,finish!:(value:unknown)=>void;
    mockCreateArtifactVersion.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const mounted=render(<ScriptRichEditor initialHtml="<p>原稿</p>" artifactId="guard-artifact" onEditorReady={value=>{editor=value;}}/>);
    await findProseMirror();await waitFor(()=>expect(editor).not.toBeNull());expect(hasForegroundActivity()).toBe(false);
    act(()=>{editor!.commands.insertContent("新输入");});await waitFor(()=>expect(hasForegroundActivity()).toBe(true));
    const endOther=beginForegroundActivity("另一个操作");await userEvent.setup().click(screen.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(listForegroundActivities()).toContain("脚本正在保存"));
    await act(async()=>finish({id:"guard-saved-version"}));await waitFor(()=>expect(listForegroundActivities()).toEqual(["另一个操作"]));
    act(()=>{editor!.commands.insertContent("继续编辑");});await waitFor(()=>expect(listForegroundActivities()).toHaveLength(2));
    mounted.unmount();expect(listForegroundActivities()).toEqual(["另一个操作"]);endOther();expect(hasForegroundActivity()).toBe(false);
  });
  it("关闭自动保存的真实编辑器切组先确认，取消保原稿原scope且不偷偷保存",async()=>{
    const group=(id:string)=>({id,userId:"u",name:`组${id}`,status:"active",version:1,createdAt:"2026-10-18T00:00:00Z",updatedAt:"2026-10-18T00:00:00Z",members:[]});
    localStorage.setItem("creatoros:current-group","a");window.history.replaceState(null,"","/");
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({data:[group("a"),group("b")],meta:{requestId:"guard",page:1,pageSize:100,total:2}}),{status:200})));
    try{
      let editor:Editor|null=null;render(<><AccountSwitcher collapsed={false}/><ScriptRichEditor initialHtml="<p>原稿</p>" artifactId="guard-artifact" onEditorReady={value=>{editor=value;}}/></>);
      await findProseMirror();await screen.findByRole("button",{name:"当前账号组：组a"});await waitFor(()=>expect(editor).not.toBeNull());
      act(()=>{editor!.commands.insertContent("逐字保留的新输入");});const text=editor!.getText();const user=userEvent.setup();
      await user.click(screen.getByTestId("account-switcher-trigger"));await user.click(screen.getByRole("menuitem",{name:"组b"}));
      expect(screen.getByTestId("account-switch-confirm")).toBeVisible();expect(localStorage.getItem("creatoros:current-group")).toBe("a");
      await user.click(screen.getByTestId("account-switch-cancel"));expect(editor!.getText()).toBe(text);expect(localStorage.getItem("creatoros:current-group")).toBe("a");expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
    }finally{vi.unstubAllGlobals();}
  });
  it("mounts a ProseMirror contenteditable seeded with the initial HTML", async () => {
    render(<ScriptRichEditor initialHtml={INITIAL_HTML} />);
    const pm = await findProseMirror();
    expect(pm.getAttribute("contenteditable")).toBe("true");
    // The seeded heading + body text shows up in the editable document.
    await waitFor(() => {
      expect(pm.textContent ?? "").toContain("开场 15 秒");
      expect(pm.textContent ?? "").toContain("浏览器也能帮你完成任务");
    });
  });

  it("renders a role=toolbar with format buttons carrying aria-pressed", async () => {
    render(<ScriptRichEditor initialHtml={INITIAL_HTML} />);
    await findProseMirror();
    const toolbar = document.querySelector(
      '[data-slot="editor-toolbar"]',
    ) as HTMLElement;
    expect(toolbar).not.toBeNull();
    expect(toolbar.getAttribute("role")).toBe("toolbar");
    const buttons = toolbar.querySelectorAll(
      '[data-slot="editor-toolbar-button"]',
    );
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    buttons.forEach((b) => expect(b.hasAttribute("aria-pressed")).toBe(true));
    // The bold button exists (data-format="bold" — the mark button, truthfully bold).
    expect(
      toolbar.querySelector(
        '[data-slot="editor-toolbar-button"][data-format="bold"]',
      ),
    ).not.toBeNull();
    // T-024 ③:heading 按钮如实标 data-format="heading"(不再谎报 "bold"),
    // 且没有任何 heading 按钮伪装成 bold(H1/H2/H3 三个都在 heading 契约位下)。
    const headingButtons = toolbar.querySelectorAll(
      '[data-slot="editor-toolbar-button"][data-format="heading"]',
    );
    expect(headingButtons.length).toBe(3);
    headingButtons.forEach((b) =>
      expect(b.hasAttribute("aria-pressed")).toBe(true),
    );
    // Exactly one truthful bold button, not four (the 3 headings no longer lie as bold).
    expect(
      toolbar.querySelectorAll(
        '[data-slot="editor-toolbar-button"][data-format="bold"]',
      ).length,
    ).toBe(1);
  });

  it("exposes the editor shell, document slot and status bar (word count + save status)", async () => {
    render(<ScriptRichEditor initialHtml={INITIAL_HTML} />);
    await findProseMirror();
    const shell = document.querySelector('[data-slot="rich-text-editor"]');
    expect(shell).not.toBeNull();
    expect(
      shell!.querySelector('[data-slot="script-document"]'),
    ).not.toBeNull();
    const statusBar = shell!.querySelector('[data-slot="editor-status-bar"]');
    expect(statusBar).not.toBeNull();
    expect(
      statusBar!.querySelector('[data-slot="editor-status-word-count"]'),
    ).not.toBeNull();
    expect(
      statusBar!.querySelector('[data-slot="editor-status-save-status"]'),
    ).not.toBeNull();
  });

  it("toggling bold via a real TipTap command flips the toolbar aria-pressed", async () => {
    // jsdom has no layout → ProseMirror can't resolve a caret from a mouse coord.
    // Drive editing through the editor handle (TipTap's recommended test path).
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml="<p>脚本正文</p>"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    const bold = document.querySelector(
      '[data-slot="editor-toolbar-button"][data-format="bold"]',
    ) as HTMLButtonElement;
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    // Select the whole doc, then toggle bold — the toolbar must reflect the active mark.
    editor!.chain().selectAll().toggleBold().run();
    await waitFor(() =>
      expect(bold.getAttribute("aria-pressed")).toBe("true"),
    );
  });

  it("editing flips save status to dirty", async () => {
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml="<p>开场</p>"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    const status = document.querySelector(
      '[data-slot="editor-status-save-status"]',
    ) as HTMLElement;
    expect(status.getAttribute("data-save-status")).toBe("saved");
    editor!.chain().focus("end").insertContent("补充内容").run();
    await waitFor(() =>
      expect(status.getAttribute("data-save-status")).toBe("dirty"),
    );
  });

  it("real Save (with artifactId) persists html + sections + contentText and refreshes", async () => {
    const user = userEvent.setup();
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml={INITIAL_HTML}
        artifactId="artifact-1"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    editor!.chain().focus("end").insertContent("。").run();
    await waitFor(() => {
      const status = document.querySelector(
        '[data-slot="editor-status-save-status"]',
      ) as HTMLElement;
      expect(status.getAttribute("data-save-status")).toBe("dirty");
    });
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1),
    );
    const call = mockCreateArtifactVersion.mock.calls[0]![0] as {
      params: { artifactId: string };
      body: {
        contentText: string;
        contentData: {
          html: string;
          sections: Array<{ heading: string; body: string }>;
        };
        changeSummary: string;
      };
    };
    expect(call.params).toEqual({ artifactId: "artifact-1" });
    expect(call.body.changeSummary).toBe("编辑脚本");
    // contentData.html carries the rich-text body (faithful round-trip source).
    expect(call.body.contentData.html).toContain("<h2>开场 15 秒</h2>");
    expect(call.body.contentData.html).toContain("<strong>");
    // contentData.sections is the derived structure (outline/golden-quote + AI compat).
    expect(call.body.contentData.sections.length).toBeGreaterThanOrEqual(2);
    expect(call.body.contentData.sections[0]!.heading).toBe("开场 15 秒");
    // contentText is the plain-text projection.
    expect(call.body.contentText).toContain("开场 15 秒");

    await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalled());
    const status = document.querySelector(
      '[data-slot="editor-status-save-status"]',
    ) as HTMLElement;
    await waitFor(() =>
      expect(status.getAttribute("data-save-status")).toBe("saved"),
    );
  });

  // [T-247] 设置「偏好 · 自动保存」的真实消费:开启时失焦自动落库;关闭时失焦不动。
  it("[T-247] autosaveEnabled=true → 编辑后失焦自动 createArtifactVersion", async () => {
    mockGetPreferences.mockResolvedValue({ autosaveEnabled: true });
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml="<p>开场</p>"
        artifactId="artifact-1"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    // 偏好读回(挂载后一次)。
    await waitFor(() => expect(mockGetPreferences).toHaveBeenCalledTimes(1));
    editor!.chain().focus("end").insertContent("补充").run();
    await waitFor(() => {
      const status = document.querySelector(
        '[data-slot="editor-status-save-status"]',
      ) as HTMLElement;
      expect(status.getAttribute("data-save-status")).toBe("dirty");
    });
    editor!.commands.blur();
    await waitFor(() =>
      expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1),
    );
    const call = mockCreateArtifactVersion.mock.calls[0]![0] as {
      params: { artifactId: string };
    };
    expect(call.params).toEqual({ artifactId: "artifact-1" });
  });

  it("[T-247] autosaveEnabled=false → 失焦不自动保存(仍走手动)", async () => {
    mockGetPreferences.mockResolvedValue({ autosaveEnabled: false });
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml="<p>开场</p>"
        artifactId="artifact-1"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    await waitFor(() => expect(mockGetPreferences).toHaveBeenCalledTimes(1));
    editor!.chain().focus("end").insertContent("补充").run();
    await waitFor(() => {
      const status = document.querySelector(
        '[data-slot="editor-status-save-status"]',
      ) as HTMLElement;
      expect(status.getAttribute("data-save-status")).toBe("dirty");
    });
    editor!.commands.blur();
    // 给潜在的错误自动保存一个 flush 窗口再断言(负向断言)。
    await new Promise((r) => setTimeout(r, 50));
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });

  it("suppresses a stale external re-sync that lands after the user has kept editing (T-024 ②)", async () => {
    // Simulate the save race: user edits, then an external initialHtml (the router.refresh
    // echo of the PREVIOUS content) arrives while the user has kept typing. The in-flight
    // keystrokes must NOT be clobbered by the stale re-sync.
    const user = userEvent.setup();
    let editor: Editor | null = null;
    const seeded = "<p>开场白</p>";
    const { rerender } = render(
      <ScriptRichEditor
        initialHtml={seeded}
        artifactId="artifact-race"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    const pm = await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());

    // User types more, then triggers a save (marks last-saved html + pending window).
    editor!.chain().focus("end").insertContent("第一次改动").run();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1),
    );
    const savedHtml = (
      mockCreateArtifactVersion.mock.calls[0]![0] as {
        body: { contentData: { html: string } };
      }
    ).body.contentData.html;

    // User keeps typing AFTER the save fired (post-save in-flight edit).
    editor!.chain().focus("end").insertContent("在途继续打字").run();
    await waitFor(() =>
      expect(pm.textContent ?? "").toContain("在途继续打字"),
    );

    // Now the stale echo lands: the parent re-renders with the html we just saved
    // (which does NOT contain the newest keystrokes). This must be swallowed.
    rerender(
      <ScriptRichEditor
        initialHtml={savedHtml}
        artifactId="artifact-race"
        onEditorReady={(e) => (editor = e)}
      />,
    );

    // The in-flight keystrokes survive — the echo did not reset the editor.
    await waitFor(() =>
      expect(pm.textContent ?? "").toContain("在途继续打字"),
    );
    expect(pm.textContent ?? "").toContain("第一次改动");
  });

  it("still applies a genuinely different external initialHtml (not the save echo) (T-024 ②)", async () => {
    // The suppression must be narrow: a real, different external value (e.g. a version
    // restore) still flows into the editor.
    let editor: Editor | null = null;
    const { rerender } = render(
      <ScriptRichEditor
        initialHtml="<p>原始</p>"
        artifactId="artifact-ext"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    const pm = await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    await waitFor(() => expect(pm.textContent ?? "").toContain("原始"));

    // A different external value arrives (no save in flight) → applied.
    rerender(
      <ScriptRichEditor
        initialHtml="<h2>回滚到的版本</h2><p>新内容</p>"
        artifactId="artifact-ext"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await waitFor(() => expect(pm.textContent ?? "").toContain("回滚到的版本"));
    expect(pm.textContent ?? "").toContain("新内容");
    expect(pm.textContent ?? "").not.toContain("原始");
  });

  it("local-only Save (no artifactId) does NOT call the contract client", async () => {
    const user = userEvent.setup();
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml="<p>开场</p>"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    editor!.chain().focus("end").insertContent("改一下").run();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });

  // [T-268] 对话整稿「采纳写入稿面」的局部刷新:卡片发 SCRIPT_WRITE 信号带新整稿 HTML → 编辑器
  // setContent 直接吃(不 router.refresh 整页重挂)。这是消掉「写入稿面卡顿」的关键路径。
  it("收到 SCRIPT_WRITE 信号 → setContent 局部刷新整稿(不 router.refresh)", async () => {
    let editor: Editor | null = null;
    render(
      <ScriptRichEditor
        initialHtml="<p>旧稿</p>"
        artifactId="art-1"
        projectId="proj-1"
        onEditorReady={(e) => (editor = e)}
      />,
    );
    const pm = await findProseMirror();
    await waitFor(() => expect(editor).not.toBeNull());
    expect(pm.textContent).toContain("旧稿");

    const { emitScriptWrite } = await import("./script-write-signal");
    mockGetArtifact.mockResolvedValue({id:"art-1",projectId:"proj-1",currentVersionId:"formal-v2"});
    mockListArtifactVersions.mockResolvedValue([{
      id:"formal-v2",artifactId:"art-1",contentText:"新整稿口播正文",
      contentData:{html:"<h2>新整稿标题</h2><p>新整稿口播正文</p>"},
    }]);
    emitScriptWrite({artifactId:null,projectId:"proj-1",html:"<p>没有作品编号的稿</p>"});
    emitScriptWrite({artifactId:"other",projectId:"proj-1",html:"<p>其他作品的稿</p>"});
    expect(pm.textContent).toContain("旧稿");
    expect(mockGetArtifact).not.toHaveBeenCalled();
    emitScriptWrite({artifactId:"art-1",projectId:"proj-1",html:"<p>尚未提交的候选内容</p>"});

    await waitFor(() => {
      expect(pm.textContent).toContain("新整稿标题");
      expect(pm.textContent).toContain("新整稿口播正文");
    });
    expect(pm.textContent).not.toContain("旧稿");
    // 局部刷新走 setContent,**不**触发整页 router.refresh。
    expect(mockRouter.refresh).not.toHaveBeenCalled();
  });
});

type RichRequest = Parameters<typeof client.createArtifactVersion>[0];
const strictFlush = vi.fn<ReturnType<typeof useDraftChatRequest>["flushSaveStrict"]>();
const prepareScript = vi.fn<ReturnType<typeof useDraftChatRequest>["prepareScriptForCreation"]>();
const captureAdoption = vi.fn<ReturnType<typeof useDraftChatRequest>["captureScriptAdoption"]>();
function FlushProbe() {
  const port = useDraftChatRequest();
  React.useLayoutEffect(() => {
    strictFlush.mockImplementation(port.flushSaveStrict);
    prepareScript.mockImplementation(port.prepareScriptForCreation);
    captureAdoption.mockImplementation(port.captureScriptAdoption);
  }, [port]);
  return null;
}
describe("真实富文本编辑器严格保存", () => {
  it("保留编辑开始时的版本，冲突后继续编辑也不改用后来版本", async () => {
    let editor: Editor | null = null;
    const view = (version: string) => <ScriptRichEditor projectId="p" artifactId="art" currentVersionId={version}
      initialHtml={"<p>" + version + "</p>"} onEditorReady={value => { editor = value; }}/>;
    const mounted = render(view("v1"));
    await findProseMirror();
    act(() => { editor!.commands.insertContent("本地中文稿"); });
    mounted.rerender(view("v2"));
    mockCreateArtifactVersion.mockRejectedValue(new HttpTransportError("冲突", { status:409,code:ErrorCode.ConflictError }));
    fireEvent.click(screen.getByRole("button", { name:"保存" }));
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledOnce());
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"v1"}});
    expect(await screen.findByRole("alert")).toHaveTextContent(/其他|冲突|更新/);
    expect(editor!.getText()).toContain("本地中文稿");
    fireEvent.click(screen.getByRole("button", { name:"保存" }));
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2));
    expect(mockCreateArtifactVersion.mock.calls[1]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"v1"}});
    expect(mockRouter.refresh).not.toHaveBeenCalled();
  });

  it("纯文本切换前取消保持编辑器和撤销历史，未保存的稿件不被整稿信号覆盖", async () => {
    let editor: Editor | null = null;
    render(<ScriptStructureToggle sections={[]} artifactId="art" currentVersionId="v1" projectId="p">
      <ScriptRichEditor projectId="p" artifactId="art" currentVersionId="v1" initialHtml="<p>原稿</p>"
        onEditorReady={value => { editor = value; }}/>
    </ScriptStructureToggle>);
    await findProseMirror();
    act(() => { editor!.commands.insertContent("保留"); });
    fireEvent.click(screen.getByRole("button", { name:"分镜脚本" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name:"继续编辑" }));
    const { emitScriptWrite } = await import("./script-write-signal");
    act(() => emitScriptWrite({artifactId:"art",html:"<p>外部新稿</p>"}));
    expect(editor!.getText()).toContain("保留");
    act(() => { editor!.commands.undo(); });
    expect(editor!.getText()).toBe("原稿");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("组合输入及切到其他组时不能将原稿当作可采纳的稿面", async () => {
    const props = {projectId:"p", artifactId:"a", currentVersionId:"v1"};
    render(<DraftChatRequestProvider><FlushProbe/><ScriptStructureToggle sections={[]} {...props}>
      <ScriptRichEditor {...props} initialHtml="<p>原稿</p>"/>
    </ScriptStructureToggle></DraftChatRequestProvider>);
    const pm = await findProseMirror();
    const canApply = captureAdoption("p","account:missing");
    expect(canApply()).toBe(true);
    fireEvent.compositionStart(pm);
    expect(canApply()).toBe(false);
    expect(()=>captureAdoption("p","account:missing")).toThrow();
    fireEvent.compositionEnd(pm);
    act(()=>{localStorage.setItem("creatoros:current-group","另一个组");window.dispatchEvent(new Event("creatoros:accounts-changed"));});
    expect(()=>captureAdoption("p","group:另一个组")).toThrow();
  });
  it("中文组合输入期间失焦不自动保存，跨项目采纳信号不能改写当前稿", async () => {
    mockGetPreferences.mockResolvedValue({ autosaveEnabled: true });
    let editor: Editor | null = null;
    render(<ScriptRichEditor projectId="p" artifactId="art" currentVersionId="v1" initialHtml="<p>原稿</p>"
      onEditorReady={value => { editor = value; }} />);
    const pm = await findProseMirror();
    const { emitScriptWrite } = await import("./script-write-signal");
    act(() => emitScriptWrite({projectId:"other",artifactId:null,html:"<p>迟到的其他项目</p>"}));
    expect(editor!.getText()).toBe("原稿");
    fireEvent.compositionStart(pm);
    act(() => { editor!.commands.insertContent("xin"); editor!.emit("blur", {} as never); });
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
    expect(screen.getByRole("button", {name:"保存"})).toBeDisabled();
    fireEvent.compositionEnd(pm);
    act(() => { editor!.commands.setContent("<p>新稿</p>"); editor!.emit("blur", {} as never); });
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledOnce());
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"v1", contentText:"新稿"}});
  });
  it("首次未落库的空白稿不显示已保存，手工保存后等对应版本回流再切换分镜", async () => {
    mockEnsureScript.mockResolvedValueOnce({artifactId:"new-art",initialVersionId:"blank"});
    mockCreateArtifactVersion.mockResolvedValueOnce({artifactId:"new-art",id:"formal"});
    let editor: Editor | null = null;
    const view = (saved: boolean) => {
      const props = {projectId:"p",artifactId:saved?"new-art":null,currentVersionId:saved?"formal":null};
      const sections = saved ? [{id:"s",type:"body" as const,heading:"正文",body:"新稿",emphasis:false,startSeconds:null,endSeconds:null}] : [];
      return <ScriptStructureToggle sections={sections} {...props}>
        <ScriptRichEditor initialHtml={saved ? "<p>新稿</p>" : ""} {...props} onEditorReady={value => {editor=value;}} />
      </ScriptStructureToggle>;
    };
    const page = render(view(false));
    await findProseMirror();
    expect(screen.queryByText("已保存")).toBeNull();
    act(() => { editor!.commands.setContent("<p>新稿</p>"); });
    fireEvent.click(screen.getByRole("button", {name:"分镜脚本"}));
    fireEvent.click(screen.getByRole("button", {name:"保存并切换"}));
    await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledOnce());
    expect(screen.queryByLabelText("第 1 段正文")).toBeNull();
    page.rerender(view(true));
    expect(await screen.findByLabelText("第 1 段正文")).toHaveValue("新稿");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"blank"}});
  });
  it("纯文本首存后放弃在途追加输入，读回正式稿前不能切回空分镜", async () => {
    mockEnsureScript.mockResolvedValueOnce({artifactId:"new-art", initialVersionId:"blank"});
    const pending = Promise.withResolvers<unknown>();
    mockCreateArtifactVersion.mockReturnValueOnce(pending.promise);
    let editor: Editor | null = null;
    const view = (saved: boolean) => {
      const props = {projectId:"p", artifactId:saved ? "new-art" : null, currentVersionId:saved ? "formal" : null};
      const sections = saved ? [{id:"s", type:"body" as const, heading:"", body:"第一笔", emphasis:false, startSeconds:null, endSeconds:null}] : [];
      return <ScriptStructureToggle sections={sections} {...props}>
        <ScriptRichEditor initialHtml={saved ? "<p>第一笔</p>" : ""} {...props} onEditorReady={value => {editor=value;}} />
      </ScriptStructureToggle>;
    };
    const page = render(view(false));
    const pm = await findProseMirror();
    act(() => { editor!.commands.setContent("<p>第一笔</p>"); });
    fireEvent.click(screen.getByRole("button", {name:"保存"}));
    await waitFor(() => expect(mockCreateArtifactVersion).toHaveBeenCalledOnce());
    act(() => { editor!.commands.setContent("<p>第二笔</p>"); });
    await act(async () => pending.resolve({id:"formal", artifactId:"new-art"}));
    fireEvent.click(screen.getByRole("button", {name:"分镜脚本"}));
    fireEvent.click(screen.getByRole("button", {name:"放弃修改并切换"}));
    expect(pm).toBeVisible();
    expect(pm).toHaveTextContent("第二笔");
    expect(mockRouter.refresh).toHaveBeenCalledOnce();
    page.rerender(view(true));
    expect(screen.getByLabelText("第 1 段正文")).toHaveValue("第一笔");
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });

  it("纯文本连续保存时迟到的首笔不能覆盖第二笔，读回第二笔后仍支持恢复第一笔", async () => {
    mockCreateArtifactVersion.mockResolvedValueOnce({id:"v2", artifactId:"art"})
      .mockResolvedValueOnce({id:"v3", artifactId:"art"});
    let editor: Editor | null = null;
    const view = (version: string, text: string) => <ScriptRichEditor projectId="p" artifactId="art"
      initialHtml={"<p>" + text + "</p>"} currentVersionId={version} onEditorReady={value => {editor=value;}} />;
    const mounted = render(view("v1", "原稿"));
    const pm = await findProseMirror();
    for (const [index, text] of ["第一笔", "第二笔"].entries()) {
      act(() => { editor!.commands.setContent("<p>" + text + "</p>"); });
      fireEvent.click(screen.getByRole("button", {name:"保存"}));
      await waitFor(() => expect(mockRouter.refresh).toHaveBeenCalledTimes(index + 1));
    }
    mounted.rerender(view("v2", "第一笔"));
    expect(pm).toHaveTextContent("第二笔");
    mounted.rerender(view("v3", "第二笔"));
    expect(pm).toHaveTextContent("第二笔");
    mounted.rerender(view("v2", "第一笔"));
    expect(pm).toHaveTextContent("第一笔");
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
  });

  it("整稿信号先到时不能切到刷新前的旧分镜", async () => {
    const view = (version: string) => <ScriptStructureToggle sections={[]} projectId="p" artifactId="a" currentVersionId={version}>
      <ScriptRichEditor projectId="p" artifactId="a" currentVersionId={version} initialHtml={version==="v1"?"<p>原稿</p>":"<p>新稿</p>"} />
    </ScriptStructureToggle>;
    const page = render(view("v1"));
    const pm = await findProseMirror();
    const { emitScriptWrite } = await import("./script-write-signal");
    mockGetArtifact.mockResolvedValue({id:"a",projectId:"p",currentVersionId:"v2"});
    mockListArtifactVersions.mockResolvedValue([{id:"v2",artifactId:"a",contentText:"新稿",contentData:{html:"<p>新稿</p>"}}]);
    await act(async () => emitScriptWrite({projectId:"p",artifactId:"a",html:"<p>新稿</p>"}));
    await waitFor(() => expect(pm.textContent).toContain("新稿"));
    fireEvent.click(screen.getByRole("button", {name:"分镜脚本"}));
    expect(pm).toBeVisible();
    page.rerender(view("v2"));
    expect(await screen.findByRole("button", {name:"从钩子开始加第一段"})).toBeVisible();
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("[T-727] 无正文通知只触发一次准确读回，完整正式长稿保留尾部唯一标记", async () => {
    const sourceText = `${"原文段落。".repeat(1_000)}尾部唯一标记`;
    mockGetArtifact.mockResolvedValue({id:"a",projectId:"p",currentVersionId:"v-confirmed"});
    mockReadVersion.mockResolvedValue({
      artifactId:"a",id:"v-confirmed",contentText:sourceText,
      contentData:{sections:[{id:"section",heading:"正文",body:sourceText}]},
    });
    render(<ScriptRichEditor projectId="p" artifactId="a" currentVersionId="v1" initialHtml="<p>原稿</p>"/>);
    const pm = await findProseMirror();
    const { emitScriptWrite } = await import("./script-write-signal");
    await act(async () => emitScriptWrite({projectId:"p",artifactId:"a",scopeKey:"account:missing"}));
    await waitFor(() => expect(pm.textContent).toContain("尾部唯一标记"));
    // 路由还在读新稿，此时用户打开后取消中文输入，不应重灌旧版本。
    fireEvent.compositionStart(pm);
    fireEvent.compositionEnd(pm);
    expect(pm.textContent).toContain("尾部唯一标记");
    expect(pm.textContent).toContain(sourceText);
    expect(mockReadVersion).toHaveBeenCalledOnce();
    expect(mockReadVersion).toHaveBeenCalledWith({params:{artifactId:"a",versionId:"v-confirmed"},query:{},body:undefined});
    expect(mockListArtifactVersions).not.toHaveBeenCalled();
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });

  it("正式稿读回期间输入新字或切组，迟到的确认不能覆盖原稿", async () => {
    let editor:Editor|null=null;
    let release!:(value:unknown)=>void;
    mockGetArtifact.mockResolvedValue({id:"a",projectId:"p",currentVersionId:"v2"});
    mockReadVersion.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
    render(<ScriptRichEditor projectId="p" artifactId="a" currentVersionId="v1" initialHtml="<p>原稿</p>"
      onEditorReady={value=>{editor=value;}}/>);
    const pm = await findProseMirror();
    const { emitScriptWrite } = await import("./script-write-signal");
    await act(async () => emitScriptWrite({projectId:"p",artifactId:"a",scopeKey:"group:other"}));
    expect(mockGetArtifact).not.toHaveBeenCalled();
    await act(async () => emitScriptWrite({projectId:"p",artifactId:"a"}));
    await waitFor(()=>expect(mockReadVersion).toHaveBeenCalledOnce());
    act(()=>{editor!.commands.insertContent("等待时编辑");});
    await act(async()=>release({id:"v2",artifactId:"a",contentText:"别处的正文",contentData:{}}));
    expect(pm.textContent).toContain("等待时编辑");
    expect(pm.textContent).not.toContain("别处的正文");
  });

  it.each(["断网", "已保存"])("富文本在切组后才收到%s结果，原稿隐藏，回到原组时可重新核对保存", async outcome => {
    let finish!: () => void;
    mockCreateArtifactVersion.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => outcome === "断网" ? reject(new Error("断网")) : resolve({id:"v2",artifactId:"a"});
    }));
    let editor:Editor|null=null;
    const props = {projectId:"p",artifactId:"a",currentVersionId:"v1"};
    render(<ScriptStructureToggle {...props} sections={[]}>
      <ScriptRichEditor {...props} initialHtml="<p>原稿</p>" onEditorReady={value=>{editor=value;}}/>
    </ScriptStructureToggle>);
    const pm = await findProseMirror();
    act(()=>{editor!.commands.insertContent("我的输入");});
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    act(()=>{localStorage.setItem("creatoros:current-group","另一个组");window.dispatchEvent(new Event("creatoros:accounts-changed"));});
    await act(async()=>{finish();});
    expect(pm).not.toBeVisible();
    act(()=>{localStorage.removeItem("creatoros:current-group");window.dispatchEvent(new Event("creatoros:accounts-changed"));});
    expect(pm).toBeVisible();
    expect(pm.textContent).toContain("我的输入");
    expect(screen.getByRole("button",{name:"保存"})).toBeEnabled();
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    if (outcome === "已保存") {
      const body = (mockCreateArtifactVersion.mock.calls[0]![0] as RichRequest).body;
      mockGetArtifact.mockResolvedValue({id:"a",projectId:"p",currentVersionId:"v2"});
      mockReadVersion.mockResolvedValue({id:"v2",artifactId:"a",...body});
      fireEvent.click(screen.getByRole("button",{name:"保存"}));
      await waitFor(()=>expect(mockRouter.refresh).toHaveBeenCalledOnce());
      expect(mockReadVersion).toHaveBeenCalledOnce();
      expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    }
  });
  it("富文本响应丢失后只有用户指定重试可沿原版本再写，失焦不重提", async () => {
    mockGetPreferences.mockResolvedValue({autosaveEnabled:true});
    mockGetArtifact.mockResolvedValue({id:"a",projectId:"p",currentVersionId:"v1"});
    mockListArtifactVersions.mockResolvedValue([{id:"v1",artifactId:"a",contentText:"初稿",contentData:{html:"<p>初稿</p>"}}]);
    mockCreateArtifactVersion.mockRejectedValueOnce(Error("断网"));
    let editor:Editor|null=null;
    render(<ScriptRichEditor projectId="p" artifactId="a" currentVersionId="v1" initialHtml="<p>初稿</p>"
      onEditorReady={value=>{editor=value;}}/>);
    await findProseMirror();
    act(()=>{editor!.commands.insertContent("编辑");});
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    await screen.findByRole("alert");
    await act(async()=>{editor!.emit("blur",{} as never);});
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(mockGetArtifact).not.toHaveBeenCalled();
    act(()=>{editor!.commands.insertContent("再次编辑");});
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2));
    expect(mockCreateArtifactVersion.mock.calls[1]?.[0]).toMatchObject({
      params:{artifactId:"a"},body:{expectedCurrentVersionId:"v1",contentText:expect.stringContaining("再次编辑")},
    });
  });
  it("响应未知后发现同文的新版本，保留草稿，不把他人版本当回执或重复追加", async () => {
    let editor:Editor|null=null;
    mockCreateArtifactVersion.mockRejectedValueOnce(Error("未收到响应"));
    render(<ScriptRichEditor projectId="p" artifactId="a" currentVersionId="v1" initialHtml="<p>原稿</p>"
      onEditorReady={value=>{editor=value;}}/>);
    await findProseMirror();
    act(()=>{editor!.commands.insertContent("我的内容");});
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    await screen.findByRole("alert");
    const body = (mockCreateArtifactVersion.mock.calls[0]![0] as RichRequest).body;
    mockGetArtifact.mockResolvedValue({id:"a",projectId:"p",currentVersionId:"v2"});
    mockReadVersion.mockResolvedValue({id:"v2",artifactId:"a",...body});
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(mockReadVersion).toHaveBeenCalledOnce());
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
    expect(editor!.getText()).toContain("我的内容");
    expect(screen.getByText("有未保存的修改")).toBeVisible();
    expect(mockRouter.refresh).not.toHaveBeenCalled();
  });
  it("同项目初次出现正式分镜时保留旧主稿编辑器与撤销栈，明确放弃后再换目标", async () => {
    let editor:Editor|null=null;
    const view=(fresh:boolean)=>{
      const props={projectId:"p",artifactId:fresh?"output":"master",currentVersionId:fresh?"v2":"v1"};
      return <ScriptStructureToggle sections={[]} {...props}>
        <ScriptRichEditor {...props} initialHtml={fresh?"<p>新目标</p>":"<p>主稿</p>"} onEditorReady={value=>{editor=value;}}/>
      </ScriptStructureToggle>;
    };
    const page=render(view(false));
    const pm=await findProseMirror();
    act(()=>{editor!.commands.insertContent("我的修改");});
    page.rerender(view(true));
    expect(pm).toBeVisible();
    fireEvent.click(screen.getByRole("button",{name:"继续编辑原稿"}));
    expect(pm.textContent).toContain("我的修改");
    act(()=>{editor!.commands.undo();});
    expect(editor!.getText()).toBe("主稿");
    fireEvent.click(screen.getByRole("button",{name:"放弃修改并打开新稿"}));
    expect((await findProseMirror()).textContent).toBe("新目标");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("空稿期间别处新建正式稿，当前保存失败原位说明且不借用别处锚点", async () => {
    let editor:Editor|null=null;
    mockEnsureScript.mockRejectedValueOnce(Error("已有正式稿"));
    const view=(fresh:boolean)=>{
      const props={projectId:"p",artifactId:fresh?"output":null,currentVersionId:fresh?"v2":null};
      return <ScriptStructureToggle sections={[]} {...props}>
        <ScriptRichEditor {...props} initialHtml={fresh?"<p>别处新建</p>":""} onEditorReady={value=>{editor=value;}}/>
      </ScriptStructureToggle>;
    };
    const page=render(view(false));
    const pm=await findProseMirror();
    act(()=>{editor!.commands.insertContent("空稿输入");});
    page.rerender(view(true));
    fireEvent.click(screen.getByRole("button",{name:"保存"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("保留");
    expect(pm.textContent).toContain("空稿输入");
    expect(mockCreateArtifactVersion).not.toHaveBeenCalled();
  });
  it("保存回执属于其他稿时保留输入，不报成功也不重复追加", async () => {
    mockCreateArtifactVersion.mockResolvedValueOnce({id:"v2",artifactId:"other"});
    let editor: Editor | null = null;
    render(<ScriptRichEditor projectId="p" artifactId="art" currentVersionId="v1" initialHtml="<p>原稿</p>"
      onEditorReady={value => { editor = value; }} />);
    await findProseMirror();
    act(() => { editor!.commands.insertContent("本地稿"); });
    fireEvent.click(screen.getByRole("button", {name:"保存"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("保留");
    expect(editor!.getText()).toContain("本地稿");
    expect(mockRouter.refresh).not.toHaveBeenCalled();
    expect(mockCreateArtifactVersion).toHaveBeenCalledOnce();
  });
  it('联合按钮首次ensure真实ID保留在ref，每次冻结当前HTML并读回精确版本',async()=>{
    let current="initial-real";
    mockEnsureScript.mockResolvedValue({artifactId:'first-real', initialVersionId:current});
    mockCreateArtifactVersion.mockImplementation(async()=>({id:current=current==="initial-real"?"version-real":"version-next",artifactId:"first-real"}));
    mockGetArtifact.mockImplementation(async()=>({id:'first-real',projectId:'project-real',currentVersionId:current}));
    mockListArtifactVersions.mockImplementation(async()=>{const input=mockCreateArtifactVersion.mock.calls.at(-1)![0] as RichRequest;return [{id:current,artifactId:'first-real',contentText:input.body.contentText,contentData:input.body.contentData}];});
    let editor:Editor|null=null;
    render(<DraftChatRequestProvider><FlushProbe/><ScriptRichEditor projectId="project-real" initialHtml="<p>脚本当前真值</p>" onEditorReady={e=>{editor=e;}}/></DraftChatRequestProvider>);
    await findProseMirror();let source:unknown;
    await act(async()=>{source=await prepareScript();});expect(source).toEqual({kind:'project_script',id:'first-real',versionId:'version-real'});
    await act(async()=>{editor!.commands.insertContent('下一次修改');source=await prepareScript();});
    expect(mockEnsureScript).toHaveBeenCalledOnce();expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
    expect(mockCreateArtifactVersion.mock.calls[0]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"initial-real"}});
    expect(mockCreateArtifactVersion.mock.calls[1]?.[0]).toMatchObject({body:{expectedCurrentVersionId:"version-real"}});
    expect(mockCreateArtifactVersion.mock.calls[1][0]).toMatchObject({params:{artifactId:'first-real'},body:{contentData:{html:editor!.getHTML()},contentText:editor!.getText()}});
    expect(mockGetArtifact).toHaveBeenCalledWith({params:{artifactId:'first-real'},query:undefined,body:undefined});
  });
  it("B6：恢复到v1后编辑器换成v1，审核/生成直接用v1版本，不误报并发更新、不重复追加", async () => {
    mockCreateArtifactVersion.mockImplementation(async()=>({id:'v3'}));
    const rows:Record<string,{id:string;artifactId:string;contentText:string;contentData:Record<string,unknown>}>={v1:{id:'v1',artifactId:'a-b6',contentText:'第一版正文',contentData:{html:'<p>第一版正文</p>'}}};
    let current='v3';
    mockGetArtifact.mockImplementation(async()=>({id:'a-b6',projectId:'project-b6',currentVersionId:current}));
    mockListArtifactVersions.mockImplementation(async()=>{const input=mockCreateArtifactVersion.mock.calls.at(-1)?.[0] as RichRequest;return [...Object.values(rows),...(input?[{id:'v3',artifactId:'a-b6',contentText:input.body.contentText,contentData:input.body.contentData}]:[])];});
    let editor:Editor|null=null;
    const view=(html:string,versionId:string)=><DraftChatRequestProvider><FlushProbe/><ScriptRichEditor projectId="project-b6" artifactId="a-b6" currentVersionId={versionId} initialHtml={html} onEditorReady={e=>{editor=e;}}/></DraftChatRequestProvider>;
    const mounted=render(view("<p>第二版正文</p>","v2"));
    const pm=await findProseMirror();await waitFor(()=>expect(editor).not.toBeNull());
    await act(async()=>{editor!.commands.setContent('<p>第三版正文</p>');await strictFlush();});
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1);
    current='v1';
    mounted.rerender(view("<p>第一版正文</p>","v1"));
    await waitFor(()=>expect(pm.textContent).toBe("第一版正文"));
    let source:unknown;
    await act(async()=>{source=await prepareScript();});
    expect(source).toEqual({kind:'project_script',id:'a-b6',versionId:'v1'});
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1);
  });
  it("落库响应未知保留正文，读取原版本恢复且不重复追加", async () => {
    let editor: Editor | null = null;
    render(<DraftChatRequestProvider><FlushProbe /><ScriptRichEditor artifactId="a1" initialHtml="<p>原稿</p>" onEditorReady={e => { editor = e; }} /></DraftChatRequestProvider>);
    await findProseMirror();
    await act(async () => { editor!.commands.insertContent("尚未保存"); });
    mockCreateArtifactVersion.mockRejectedValueOnce(new Error("写库失败"));
    await act(async () => { await expect(strictFlush()).rejects.toThrow("写库失败"); });
    expect(editor!.getText()).toContain("尚未保存");
    expect(document.querySelector('[data-save-status="dirty"]')).not.toBeNull();
    const frozen=(mockCreateArtifactVersion.mock.calls[0][0] as RichRequest).body;
    mockGetArtifact.mockResolvedValue({id:'a1',currentVersionId:'saved-original'});mockListArtifactVersions.mockResolvedValue([{id:'saved-original',artifactId:'a1',contentText:frozen.contentText,contentData:frozen.contentData}]);
    await act(async () => { await strictFlush(); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-save-status="saved"]')).not.toBeNull();
  });
  it("保存中再次 flush 等待同一次写入，期间新增文字保留且拒绝旧稿诊断", async () => {
    let editor: Editor | null = null;
    render(<DraftChatRequestProvider><FlushProbe /><ScriptRichEditor artifactId="a1" initialHtml="<p>原稿</p>" onEditorReady={e => { editor = e; }} /></DraftChatRequestProvider>);
    await findProseMirror();
    await act(async () => { editor!.commands.insertContent("第一改"); });
    let resolve!: (value: unknown) => void;
    mockCreateArtifactVersion.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    let first!: Promise<unknown>; let second!: Promise<unknown>;
    await act(async () => {
      first = strictFlush().catch(e => e);
      second = strictFlush().catch(e => e);
    });
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(1);
    await act(async () => { editor!.commands.insertContent("第二改"); resolve({ id: "v1" }); });
    expect(await first).toBeInstanceOf(Error); expect(await second).toBeInstanceOf(Error);
    expect(editor!.getText()).toContain("第二改");
    await act(async () => { await strictFlush(); });
    expect(mockCreateArtifactVersion).toHaveBeenCalledTimes(2);
  });
});
