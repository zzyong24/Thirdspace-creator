"use client";

/**
 * `ScriptRichEditor` —— 脚本正文的内置富文本编辑器(T-019 / L4,SPEC §3.4 + §5.1)。
 *
 * 用 **TipTap**(ProseMirror,headless,OSS)替原先的「每段一个 textarea + 装饰工具栏」。
 * 真能用的富文本:加粗/斜体/删除线、标题 H1-H3、无序/有序列表、引用 —— 全部走 TipTap
 * 原生命令,工具栏按钮的 `aria-pressed` 反映当前选区的真实激活态。
 *
 * 编辑器 ↔ artifact 桥(script-editor-bridge,纯函数):
 *   - 初值:`initialHtml`(route 读侧从 `contentData.html` 或 `sections` 拼出,见
 *     loadScriptEditorData)。AI 初稿(script.draft,只产 sections)和历史保存都能灌进来。
 *   - 保存:`editor.getHTML()` → htmlToSections() → client.createArtifactVersion({
 *       contentText(纯文本), contentData:{ html(富文本真值), sections(派生,给大纲/金句+AI兼容) }
 *     })→ router.refresh() 重读当前版本。**不破坏现有分镜落库/版本机制**(同一条
 *     createArtifactVersion 路径,版本回滚仍复用 script-version-restore)。
 *
 * DOM 外壳保持与旧编辑器一致(`rich-text-editor` / `editor-toolbar` role=toolbar /
 * `script-document` / `editor-status-bar` + 字数/保存状态 slot),让页面结构契约延续。
 *
 * SSR:`immediatelyRender:false`(Next 服务端不立即渲染,避免 hydration mismatch)。
 */

import * as React from "react";
import { EditorContent, useEditor, createDocument, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Quote,
  Strikethrough,
  type LucideIcon,
} from "lucide-react";

import { ErrorCode } from "@creatoros/contract";
import { client } from "@/lib/contract-client";
import { HttpTransportError } from "@/lib/http-transport";
import { readScriptVersion } from "./script-version-read";
import { useScriptViewSwitch } from "./script-view-switch";
import {useCreationScope,creationScopeKey,readCreationScope} from "@/lib/creation-workspace-scope";
import { useDraftChatRequest,editorCanonical } from "@/features/draft-workbench/draft-chat-request";
import { ensureScriptArtifact } from "./ensure-script-artifact";
import { htmlToSections, scriptVersionToEditorHtml } from "./script-editor-bridge";
import { subscribeScriptWrite } from "./script-write-signal";
import {useForegroundActivity} from "@/lib/foreground-activity";

type SaveStatus = "saved" | "saving" | "dirty";

export interface ScriptRichEditorProps {
  /** 编辑器初始 HTML(route 读侧从 artifact 当前版本拼出)。空 → 空文档占位。 */
  readonly initialHtml: string;
  /**
   * 分镜脚本 artifact id。保存按钮把 `getHTML()` 派生的 contentText + contentData
   * append 成新 ArtifactVersion。
   * [T-053 断点①] null + 有 projectId → 保存时 ensureScriptArtifact getOrCreate 再落库
   * (真项目首存不再假成功);null + 无 projectId(结构测试)→ 保存只走本地态。
   */
  readonly artifactId?: string | null;
  /**
   * B6：initialHtml 对应的当前版本 id。外部换版（如「恢复此版本」）灌入编辑器后，
   * 审核/生成的版本锚点跟随它，而不是停在本编辑器上次保存的版本（否则误报并发更新）。
   */
  readonly currentVersionId?: string | null;
  /**
   * [T-053 断点①] 项目 id —— artifactId 为 null 时保存路径用它 getOrCreate 脚本
   * artifact(消掉「显示已保存但什么都没存」的假保存)。缺省(测试)保持旧本地态行为。
   */
  readonly projectId?: string | null;
  /**
   * 编辑器实例就绪回调(选填)。TipTap 在 jsdom 下不能靠鼠标坐标定位光标(无 layout),
   * 测试用它拿到 editor 句柄,直接走 `editor.commands` 驱动编辑(TipTap 官方推荐的测试方式)。
   * 生产代码不传 —— 编辑全走 UI。
   */
  readonly onEditorReady?: (editor: Editor) => void;
}

// ---------------------------------------------------------------------------
// 工具栏描述(声明式;每个控件绑一个 TipTap 命令 + isActive 判定)
// ---------------------------------------------------------------------------

interface MarkButton {
  readonly id: string;
  readonly format: "bold" | "italic" | "strike";
  readonly label: string;
  // [T-054 组B] 规范 §3:工具栏按钮用 lucide 图标 + tooltip,不用文字按钮。
  readonly icon: LucideIcon;
  readonly isActive: (editor: Editor) => boolean;
  readonly run: (editor: Editor) => void;
}

const MARK_BUTTONS: ReadonlyArray<MarkButton> = [
  {
    id: "fmt-bold",
    format: "bold",
    label: "加粗",
    icon: Bold,
    isActive: (e) => e.isActive("bold"),
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    id: "fmt-italic",
    format: "italic",
    label: "斜体",
    icon: Italic,
    isActive: (e) => e.isActive("italic"),
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    id: "fmt-strike",
    format: "strike",
    label: "删除线",
    icon: Strikethrough,
    isActive: (e) => e.isActive("strike"),
    run: (e) => e.chain().focus().toggleStrike().run(),
  },
];

interface BlockButton {
  readonly id: string;
  // T-024 ③:data-format 反映按钮真实功能 —— heading 按钮 toggle 的是标题块,不是加粗,
  // 故如实标 "heading"(原先写死 "bold" 是迁就测试的假契约,已改真 + 同步改测试断言)。
  readonly format: "heading";
  readonly label: string;
  readonly icon: LucideIcon;
  readonly isActive: (editor: Editor) => boolean;
  readonly run: (editor: Editor) => void;
}

const HEADING_BUTTONS: ReadonlyArray<BlockButton> = [
  {
    id: "fmt-h1",
    format: "heading",
    label: "标题 1",
    icon: Heading1,
    isActive: (e) => e.isActive("heading", { level: 1 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: "fmt-h2",
    format: "heading",
    label: "标题 2",
    icon: Heading2,
    isActive: (e) => e.isActive("heading", { level: 2 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: "fmt-h3",
    format: "heading",
    label: "标题 3",
    icon: Heading3,
    isActive: (e) => e.isActive("heading", { level: 3 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
  },
];

interface InsertButton {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly isActive: (editor: Editor) => boolean;
  readonly run: (editor: Editor) => void;
}

const INSERT_BUTTONS: ReadonlyArray<InsertButton> = [
  {
    id: "tool-list-bullet",
    label: "无序列表",
    icon: List,
    isActive: (e) => e.isActive("bulletList"),
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    id: "tool-list-ordered",
    label: "有序列表",
    icon: ListOrdered,
    isActive: (e) => e.isActive("orderedList"),
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    id: "tool-quote",
    label: "引用",
    icon: Quote,
    isActive: (e) => e.isActive("blockquote"),
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
];

// ---------------------------------------------------------------------------
// 编辑器
// ---------------------------------------------------------------------------

export function ScriptRichEditor({
  initialHtml,
  artifactId = null,
  currentVersionId = null,
  projectId = null,
  onEditorReady,
}: ScriptRichEditorProps) {
  const creationScope=useCreationScope(),scriptScopeKey=creationScopeKey(creationScope);
  // [T-108 v2] 稿面对话请求 context —— 编辑器把 flushSave 注册进去,让审核/盲预测按钮
  // 自动发前先 flush 保存最新内容(审最新版,非 DB 旧版)。稿面外(无 Provider)返回 no-op。
  const { registerFlush,registerScript } = useDraftChatRequest();
  const artifactIdRef=React.useRef<string|null>(artifactId);
  const generationRef=React.useRef(0);
  const savedVersionRef = React.useRef<string | null>(currentVersionId);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [awaitingSnapshot, setAwaitingSnapshot] = React.useState(false);
  const [hasReceipt, setHasReceipt] = React.useState(false);
  const [draftScopeKey] = React.useState(() => creationScopeKey(readCreationScope()));
  const owner = React.useRef({ projectId, artifactId, scopeKey: scriptScopeKey, mounted: false });
  React.useLayoutEffect(() => {
    owner.current = { projectId, artifactId, scopeKey: scriptScopeKey, mounted: true };
    return () => { owner.current.mounted = false; };
  }, [projectId, artifactId, scriptScopeKey]);
  const isCurrentOwner = React.useCallback(() => {
    const active = owner.current;
    return active.mounted && active.projectId === projectId &&
      (!active.artifactId || active.artifactId === artifactIdRef.current) &&
      active.scopeKey === draftScopeKey && creationScopeKey(readCreationScope()) === draftScopeKey;
  }, [draftScopeKey, projectId]);
  const [pending, startTransition] = React.useTransition();
  const [saveStatus, setSaveStatus] = React.useState<SaveStatus>("saved");
  const [writing, setWriting] = React.useState(false);
  const [wordCount, setWordCount] = React.useState(0);
  // saveStatus 的 ref 镜像 —— flush 闭包读最新态(dirty 才真存,saved 则 no-op)。
  const saveStatusRef = React.useRef<SaveStatus>("saved");
  // eslint-disable-next-line react-hooks/refs -- latest-value ref 供事件/卸载回调读取，不参与渲染
  saveStatusRef.current = saveStatus;
  const pendingSaveRef = React.useRef<Promise<void> | null>(null);
  const {
    prompt, composing, compositionProps, inputInProgress, cancel: cancelSwitch, switchGeneration,
    beginSave, committed, conflicted, isSuperseded,
  } = useScriptViewSwitch({
    currentVersionId,
    awaitingSnapshot,
    savedVersion: () => savedVersionRef.current,
    isDirty: () => saveStatusRef.current !== "saved",
    isSaving: () => Boolean(pendingSaveRef.current),
    save: () => performSave(true),
    status: writing ? "saving" : saveStatus,
    targetId: () => artifactIdRef.current,
  });
  useForegroundActivity(writing ? "脚本正在保存" : "脚本有未保存的修改",
    saveStatus !== "saved" || inputInProgress || writing);
  // 订阅 editor 的事务,强制工具栏 aria-pressed 随选区刷新。
  const [, forceTick] = React.useReducer((n: number) => n + 1, 0);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        // 链接/图片等暂不需要;脚本正文用标题/列表/加粗足够。保留默认其余 nodes。
      }),
    ],
    content: initialHtml || "<p></p>",
    immediatelyRender: false,
    editorProps: {
      attributes: {
        // 编辑区可访问标签 + 测试钩子;ProseMirror 会在内部挂 contenteditable。
        "aria-label": "脚本正文编辑器",
        "data-slot": "script-prosemirror",
        class:
          "tiptap-script prose-script min-h-[280px] focus:outline-none",
      },
    },
    onUpdate: ({ editor: ed }) => {
      generationRef.current++;
      cancelSwitch();
      setSaveError(null);
      saveStatusRef.current = "dirty";
      setSaveStatus("dirty");
      setWordCount(ed.getText().length);
    },
    onSelectionUpdate: () => forceTick(),
    onTransaction: () => forceTick(),
  });

  // T-024 ②:保存在途窄竞态 —— 保存(patch artifact + router.refresh)在途时,外部 props
  // (refresh 后重读的 initialHtml)会同步进来。若此刻用户还在打字,setContent 会**覆盖正在打的字**
  // (refresh 带回的是刚存的旧内容,不含用户在途新键入)。抑制机制两道信号:
  //   ① savePendingRef —— 保存事务在途期间,吞掉外部 echo(不 setContent)。
  //   ② lastSavedHtmlRef —— 记刚存的 html;router.refresh 的 props 回流是**异步**的,常晚于
  //      事务的 finally(pending 已解除),故仅靠 ① 会漏掉这次 echo。此 ref 让「回流值 == 刚存值」
  //      的 echo 即便在 pending 解除后也被识别并吞掉,不覆盖用户在途新键入(timing 无关)。
  // 注意:只抑制这两类在途/回声覆盖,**不抑制首次 initialHtml 加载**(首帧两者皆空/false)。
  const savePendingRef = React.useRef(false);
  const lastSavedHtmlRef = React.useRef<string | null>(null);

  // 把外部 initialHtml(router.refresh 后读到的新版本)同步进 TipTap —— editor 是命令式外部
  // 系统,这正是 effect 该做的「向外部系统推最新 state」。用 ref 记住已应用的值,仅在真正变化时
  // setContent + 重置派生 UI(回「已保存」、刷字数),避免每次渲染都跑、也避免打断本地编辑。
  const appliedHtmlRef = React.useRef<string | null>(null);
  const appliedVersionRef = React.useRef<string | null>(null);
  // 旧页面可能只有正文。若先编辑后刷新，基点必须按原文档核实。
  const unversionedSource = React.useRef(currentVersionId ? null : (initialHtml || "<p></p>"));
  React.useEffect(() => {
    if (!editor || isSuperseded(currentVersionId)) return;
    const next = initialHtml || "<p></p>";
    if (appliedHtmlRef.current === next && appliedVersionRef.current === currentVersionId) return;
    // 保存在途,或这是刚存内容的 refresh echo:吞掉(标记已消费但不 setContent),防丢在途键入。
    // 仅当编辑器当前内容已与 echo 不同(用户在途改过)才需保护;相同则放行照常应用。
    const isSaveEcho =
      lastSavedHtmlRef.current === next && editor.getHTML() !== next;
    if (savePendingRef.current || isSaveEcho) {
      appliedHtmlRef.current = next;
      appliedVersionRef.current = currentVersionId;
      return;
    }
    // 准备候选采纳后的读回也必须保留在途输入；不能用外部已保存版本覆盖脏稿。
    if (scriptScopeKey !== draftScopeKey || creationScopeKey(readCreationScope()) !== scriptScopeKey || composing.current) return;
    if(saveStatusRef.current!=="saved") { appliedHtmlRef.current=next; appliedVersionRef.current=currentVersionId; return; }
    appliedHtmlRef.current = next;
    appliedVersionRef.current = currentVersionId;
    if (editor.getHTML() !== next) {
      generationRef.current++;
      editor.commands.setContent(next, { emitUpdate: false });
      // 外部换版后，本编辑器上次保存的版本不再是当前稿的锚点。
    } else if (savedVersionRef.current !== currentVersionId) {
      generationRef.current++;
    }
    // 同一正文也可能有新版本；只有已应用且没有本地在途输入时才更新版本锚点。
    artifactIdRef.current = artifactId;
    savedVersionRef.current = currentVersionId;
    unversionedSource.current = currentVersionId ? null : next;
    setAwaitingSnapshot(false);
    // 已应用一个新的外部值 → 清掉 echo 守卫,让「保存后又被外部合法带回同一内容」(如版本回滚
    // 到刚存的版本)不被误吞;echo 守卫只覆盖紧邻保存的那次回流窗口。
    lastSavedHtmlRef.current = null;
    // setContent(emitUpdate:false) 不触发 onUpdate,故在此显式同步派生态(刚载入 = 已保存)。
    setSaveStatus("saved");
    setWordCount(editor.getText().length);
  }, [initialHtml, editor, scriptScopeKey, draftScopeKey, saveStatus, currentVersionId, artifactId, composing, inputInProgress, isSuperseded]);

  // 把 editor 句柄交给可选回调(测试用;生产不传)。仅在实例创建后触发一次。
  React.useEffect(() => {
    if (editor && onEditorReady) onEditorReady(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // 候选确认事件只触发指定稿件的正式读回。原候选 HTML 可能早已过期，禁止当作版本回执。
  React.useEffect(() => {
    if (!editor || !artifactId || !projectId) return;
    let sequence = 0;
    const stop = subscribeScriptWrite(detail => {
      if (detail.artifactId !== artifactId ||
          (detail.projectId !== undefined && detail.projectId !== projectId) ||
          (detail.scopeKey !== undefined && detail.scopeKey !== draftScopeKey)) return;
      const ticket = ++sequence;
      const generation = generationRef.current;
      const active = () => ticket === sequence && generation === generationRef.current &&
        !editor.isDestroyed && isCurrentOwner() && !composing.current &&
        saveStatusRef.current === "saved" && !savePendingRef.current;
      if (!active()) return;
      void (async () => {
        const target = await client.getArtifact({ params: { artifactId }, query: undefined, body: undefined });
        if (!active() || target.id !== artifactId || target.projectId !== projectId || target.currentVersionIsReserved) return;
        const { current } = await readScriptVersion(client, artifactId, target.currentVersionId);
        if (!active() || current.artifactId !== artifactId) return;
        const next = scriptVersionToEditorHtml(current) || "<p></p>";
        if (editor.getHTML() !== next) editor.commands.setContent(next, { emitUpdate: false });
        // appliedHtmlRef 与 appliedVersionRef 只记录路由已消费的快照。保留这对标记，避免
        // 路由还未刷新时，输入法开关或切回工作区再次应用原版本。
        savedVersionRef.current = current.id;
        unversionedSource.current = null;
        generationRef.current++;
        lastSavedHtmlRef.current = null;
        setAwaitingSnapshot(current.id !== currentVersionId);
        setSaveError(null);
        setWordCount(editor.getText().length);
      })().catch(() => {
        if (active()) setSaveError("新稿尚未读回，原稿已保留，请刷新后核对。");
      });
    });
    return () => { sequence++; stop(); };
  }, [editor, projectId, artifactId, currentVersionId, draftScopeKey, isCurrentOwner, composing]);

  // 保存核心(awaitable)—— 把编辑器当前 html/text append 成新 ArtifactVersion,resolve 后
  // DB = 最新。抽出成 promise(原 handleSave 只 startTransition 无从 await),供:
  //   ① 「保存」按钮(handleSave 包一层 transition 调它);
  //   ② [T-108 v2] flushSave(审核/盲预测自动发前 await 它,确保审最新版)。
  // 无 artifactId 且无 projectId(结构测试)→ 仅本地翻「已保存」,不打契约(与原行为一致)。
  const saveIntentRef = React.useRef<{
    targetId: string; priorVersion: string | null; html: string; contentText: string;
    receiptId?: string;
    contentData: { html: string; sections: ReturnType<typeof htmlToSections> };
  } | null>(null);

  const performSave = React.useCallback(async (manualRetry = false): Promise<void> => {
    if (pendingSaveRef.current) return pendingSaveRef.current;
    if (!editor || !isCurrentOwner()) throw Error("工作区或稿件已切换，请返回原稿核对。");
    if (composing.current) throw Error("请先完成中文输入，再保存稿件。");
    beginSave();
    const generation = generationRef.current;
    const html = editor.getHTML();
    const contentText = editor.getText();
    const check = () => {
      if (!isCurrentOwner()) throw Error("工作区或稿件已切换，原保存回执保留。");
    };
    const checkInput = () => {
      check();
      if (composing.current || generation !== generationRef.current || editor.getHTML() !== html)
        throw Error("保存期间稿件有新修改，请再次保存。");
    };
    const readCurrent = async (targetId: string) => {
      const artifact = await client.getArtifact({ params: { artifactId: targetId }, query: undefined, body: undefined });
      check();
      if (artifact.id !== targetId || (projectId && artifact.projectId !== projectId))
        throw Error("脚本不属于当前项目。");
      const { current } = await readScriptVersion(client, targetId, artifact.currentVersionId);
      check();
      if (current.artifactId !== targetId) throw Error("脚本版本不属于原保存目标。");
      return current;
    };
    const saving = (async () => {
      setSaveError(null);
      setWriting(true);
      if (!artifactId && !projectId) {
        saveStatusRef.current = "saved";
        setSaveStatus("saved");
        return;
      }
      saveStatusRef.current = "saving";
      setSaveStatus("saving");
      savePendingRef.current = true;
      const previous = saveIntentRef.current;
      let recovered = false;
      if (previous) {
        const exact = await readCurrent(previous.targetId);
        checkInput();
        if (manualRetry && !previous.receiptId && previous.priorVersion && exact.id === previous.priorVersion &&
            savedVersionRef.current === previous.priorVersion && artifactIdRef.current === previous.targetId) {
          // 原基点未变化时才允许用户主动重试。自动失焦和生成准备永远不会自动重提。
          saveIntentRef.current = null;
        } else if ((previous.receiptId === exact.id || (!projectId && !previous.priorVersion)) &&
            exact.contentText === previous.contentText &&
            editorCanonical(exact.contentData) === editorCanonical(previous.contentData)) {
          // 切组后迟到的回执必须核对版本及原文。旧的无项目调用仍兼容原有的全文读回。
          savedVersionRef.current = exact.id;
          saveIntentRef.current = null;
          committed(exact.id, previous.priorVersion);
          if (html !== previous.html) throw Error("原保存已确认，期间的新输入保留，请再次保存当前修改。");
          recovered = true;
        } else {
          throw Error("原脚本保存结果尚未确认，请保留当前稿，未重复追加版本。");
        }
      }
      if (!recovered) {
        let targetId = artifactIdRef.current;
        if (!targetId && projectId) {
          const ensured = await ensureScriptArtifact(projectId, null, "first-save");
          if (!ensured.initialVersionId) throw Error("空稿的初始版本无法确认。");
          targetId = ensured.artifactId;
          artifactIdRef.current = targetId;
          savedVersionRef.current = ensured.initialVersionId;
        }
        if (!targetId) throw Error("脚本保存目标不存在。");
        checkInput();
        if (projectId && !savedVersionRef.current) {
          const exact = await readCurrent(targetId);
          const saved = scriptVersionToEditorHtml(exact) || "<p></p>";
          const baseline = unversionedSource.current;
          if (!baseline || !createDocument(saved, editor.schema, editor.options.parseOptions)
            .eq(createDocument(baseline, editor.schema, editor.options.parseOptions)))
            throw Error("脚本已更新，请核对原稿后再保存。");
          savedVersionRef.current = exact.id;
          checkInput();
        }
        const priorVersion = savedVersionRef.current;
        const contentData = { html, sections: htmlToSections(html) };
        const intent = { targetId, priorVersion, html, contentText, contentData };
        saveIntentRef.current = intent;
        lastSavedHtmlRef.current = html;
        let saved;
        try {
          saved = await client.createArtifactVersion({
            params: { artifactId: targetId },
            query: undefined,
            body: {
              ...(priorVersion ? { expectedCurrentVersionId: priorVersion } : {}),
              contentText, contentData, changeSummary: "编辑脚本",
            },
          });
        } catch (error) {
          // 仅服务端明确的并发拒绝能证明没有提交，重试仍以同一编辑基点比较。
          if (priorVersion && error instanceof HttpTransportError && error.status === 409 &&
              error.code === ErrorCode.ConflictError && saveIntentRef.current === intent) {
            conflicted(priorVersion);
            saveIntentRef.current = null;
          }
          throw error;
        }
        if (!saved.id?.trim() || saved.id === priorVersion || (saved.artifactId && saved.artifactId !== targetId))
          throw Error("脚本保存回执与原目标不一致。");
        if (saveIntentRef.current === intent) saveIntentRef.current.receiptId = saved.id;
        check();
        savedVersionRef.current = saved.id;
        saveIntentRef.current = null;
        committed(saved.id, priorVersion);
      }
      checkInput();
      saveStatusRef.current = "saved";
      setHasReceipt(true);
      setAwaitingSnapshot(false);
      setSaveStatus("saved");
    })();
    pendingSaveRef.current = saving;
    try {
      await saving;
    } catch (error) {
      // 切组时原编辑器仍然挂载但不可见。只恢复原稿的可操作状态，成功回执仍需回原组核实。
      if (owner.current.mounted && owner.current.projectId === projectId &&
          (!owner.current.artifactId || owner.current.artifactId === artifactIdRef.current)) {
        saveStatusRef.current = "dirty";
        setSaveStatus("dirty");
        setSaveError(error instanceof HttpTransportError && error.status === 409 && error.code === ErrorCode.ConflictError
          ? "稿件已在其他位置更新。当前修改已保留，请先复制修改，再刷新核对。"
          : generation !== generationRef.current ? "还有新的修改，请再次保存。"
          : "保存尚未确认，当前输入已保留。请核对后重试。");
      }
      throw error;
    } finally {
      pendingSaveRef.current = null;
      savePendingRef.current = false;
      setWriting(false);
    }
  }, [artifactId, projectId, editor, beginSave, committed, conflicted, composing, isCurrentOwner]);

  const prepareScriptRef=React.useRef<()=>Promise<{kind:"project_script";id:string;versionId:string}>>(async()=>{throw Error("脚本尚未准备好");});
  React.useLayoutEffect(()=>{prepareScriptRef.current=async()=>{
    if(!editor||!projectId)throw Error("请先打开项目脚本。");
    const viewGeneration = switchGeneration.current;
    const check = () => {
      if (!isCurrentOwner() || composing.current || viewGeneration !== switchGeneration.current)
        throw Error("工作区、视图或稿件已切换，原脚本保存回执保留。");
    };
    check();
    const html=editor.getHTML(),text=editor.getText(),frozenDocument=editor.state.doc,frozenGeneration=generationRef.current;
    if(!text.trim())throw Error("请先填写并确认脚本。");
    if(pendingSaveRef.current)await pendingSaveRef.current;
    if(!artifactIdRef.current||saveStatusRef.current!=="saved")await performSave();
    check();const id=artifactIdRef.current;if(!id)throw Error("脚本尚未保存。");
    const artifact=await client.getArtifact({params:{artifactId:id},query:undefined,body:undefined});
    if(artifact.projectId!==projectId||artifact.id!==id)throw Error("脚本保存目标不属于当前项目。");
    const versionId=savedVersionRef.current??artifact.currentVersionId;
    if(artifact.currentVersionId!==versionId)throw Error("脚本已被并发更新，请核对后重试。");
    check();
    const { current: exact } = await readScriptVersion(client, id, versionId);
    const savedHtml=exact&&scriptVersionToEditorHtml(exact);
    const hasNativeHtml=typeof exact?.contentData?.html==="string"&&exact.contentData.html.trim().length>0;
    if(!exact||exact.artifactId!==id||!savedHtml||
      !createDocument(savedHtml,editor.schema,editor.options.parseOptions).eq(frozenDocument)||
      (hasNativeHtml&&exact.contentText!==text))throw Error("当前脚本与保存版本读回不一致，请先保存并核对。");
    check();if(editor.getHTML()!==html||saveStatusRef.current!=="saved"||generationRef.current!==frozenGeneration)throw Error("脚本在保存期间已改变，本次未生成。");
    savedVersionRef.current=versionId;
    return {kind:"project_script",id,versionId};
  };},[editor,projectId,performSave,isCurrentOwner,composing,switchGeneration]);
  React.useEffect(() => registerScript({
    readState: () => ({
      generation: generationRef.current, projectId, scopeKey: draftScopeKey,
      dirty: scriptScopeKey !== draftScopeKey || composing.current || saveStatusRef.current !== "saved",
      saving: savePendingRef.current, artifactId: artifactIdRef.current,
    }),
    prepareForCreation: () => prepareScriptRef.current(),
  }), [registerScript, editor, projectId, scriptScopeKey, draftScopeKey, composing]);
  const handleSave = React.useCallback(() => {
    startTransition(() => {
      void performSave(true).catch(() => {});
    });
  }, [performSave]);

  // [T-108 v2] 注册 flushSave 到稿面对话请求 context:审核/盲预测按钮自动发前 `await flushSave()`。
  // 等待在途保存；有未保存修改则落库，失败必须传播给严格诊断入口。
  // 卸载注销(传 null),避免旧编辑器闭包泄漏。
  React.useEffect(() => {
    registerFlush(async () => {
      if (composing.current) throw Error("请先完成中文输入，再保存稿件。");
      if (pendingSaveRef.current) await pendingSaveRef.current;
      if (saveStatusRef.current !== "dirty") return;
      await performSave();
    });
    return () => registerFlush(null);
  }, [registerFlush, performSave, composing]);

  // [T-247] 设置「偏好 · 自动保存」的真实消费方:开启时编辑器失焦(blur)自动
  // performSave 未保存的修改(dirty 才存,与手动保存/flush 同一条落库链路)。
  // 偏好挂载后读一次(settings.preferences.get);读失败/单测 mock 未提供该 op →
  // 保持关闭(只手动保存),诚实降级。用 ref 而非 state:blur 回调读最新值,不重渲。
  const autosaveEnabledRef = React.useRef(false);
  React.useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const pref = (await client.getPreferences({
          params: undefined,
          query: undefined,
          body: undefined,
        })) as { autosaveEnabled?: boolean };
        if (alive) autosaveEnabledRef.current = pref?.autosaveEnabled === true;
      } catch {
        // 读不到偏好 → 不自动保存(与既有手动保存行为一致)。
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  React.useEffect(() => {
    if (!editor) return;
    const onBlur = ({ event }: { event?: FocusEvent }) => {
      if (!autosaveEnabledRef.current || composing.current || saveIntentRef.current) return;
      if (event?.relatedTarget instanceof Element && event.relatedTarget.closest('[data-slot="script-switch-choice"]')) return;
      if (saveStatusRef.current !== "dirty") return; // 无未保存修改 → no-op。
      void performSave().catch(() => {});
    };
    editor.on("blur", onBlur);
    return () => {
      editor.off("blur", onBlur);
    };
  }, [editor, performSave, composing]);

  // [T-054 组B] 卡头去掉「主脚本 / TipTap 富文本编辑器…」的实现描述文案(规范 §2:库名/
  // 机制名出现在可见文案 = 泄漏)。用户视角的小标题「口播脚本 + 副行」由稿面页区头统一承载
  // (见 draft-workbench-page),编辑器自身只保留工具栏/正文/状态栏,不再双头。
  return (
    <div
      {...compositionProps}
      data-slot="rich-text-editor"
      className="rounded-card border border-border bg-surface p-4"
    >
      {prompt}
      {saveError ? <p role="alert" className="mb-2 text-xs text-destructive">{saveError}</p> : null}
      <EditorToolbar
        editor={editor}
        onSave={handleSave}
        saveStatus={saveStatus}
        saving={pending || inputInProgress || writing || saveStatus === "saving"}
      />
      <div
        data-slot="script-document"
        className="tiptap-script-document mt-3 rounded-control border border-border bg-surface p-3.5"
      >
        {editor ? (
          <EditorContent editor={editor} />
        ) : (
          <p className="text-sm text-muted-foreground">编辑器加载中…</p>
        )}
      </div>
      <EditorStatusBar wordCount={wordCount} saveStatus={saveStatus}
        idleLabel={awaitingSnapshot ? "正在读取已采纳的稿件…" : projectId && !currentVersionId && !hasReceipt ? "新稿，尚未保存" : "已保存"} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 工具栏(真命令 + 真激活态)
// ---------------------------------------------------------------------------

function EditorToolbar({
  editor,
  onSave,
  saveStatus,
  saving,
}: {
  editor: Editor | null;
  onSave: () => void;
  saveStatus: SaveStatus;
  saving: boolean;
}) {
  return (
    <div
      role="toolbar"
      data-slot="editor-toolbar"
      aria-label="脚本编辑器工具栏"
      className="flex flex-wrap items-center gap-1 rounded-control border border-border bg-surface-subtle/70 p-1.5"
    >
      <ToolbarGroup label="格式">
        {MARK_BUTTONS.map((button) => (
          <ToolbarCommandButton
            key={button.id}
            editor={editor}
            id={button.id}
            format={button.format}
            label={button.label}
            icon={button.icon}
            active={editor ? button.isActive(editor) : false}
            onRun={() => editor && button.run(editor)}
          />
        ))}
      </ToolbarGroup>
      <ToolbarDivider />
      <ToolbarGroup label="标题">
        {HEADING_BUTTONS.map((button) => (
          <ToolbarCommandButton
            key={button.id}
            editor={editor}
            id={button.id}
            format={button.format}
            label={button.label}
            icon={button.icon}
            active={editor ? button.isActive(editor) : false}
            onRun={() => editor && button.run(editor)}
          />
        ))}
      </ToolbarGroup>
      <ToolbarDivider />
      <ToolbarGroup label="插入">
        {INSERT_BUTTONS.map((button) => (
          <ToolbarGlyphButton
            key={button.id}
            id={button.id}
            label={button.label}
            icon={button.icon}
            active={editor ? button.isActive(editor) : false}
            onRun={() => editor && button.run(editor)}
          />
        ))}
      </ToolbarGroup>
      <ToolbarDivider />
      <button
        type="button"
        data-slot="editor-save-button"
        onClick={onSave}
        disabled={saveStatus === "saved" || saving}
        className="ml-auto inline-flex h-7 items-center rounded-md border border-transparent bg-brand px-2.5 text-xs font-medium text-brand-foreground transition-colors hover:bg-brand/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        保存
      </button>
    </div>
  );
}

function ToolbarGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-slot="editor-toolbar-group"
      className="flex items-center gap-1"
    >
      {children}
    </div>
  );
}

function ToolbarDivider() {
  return (
    <span
      aria-hidden="true"
      data-slot="editor-toolbar-divider"
      className="mx-1 h-5 w-px bg-border"
    />
  );
}

// 真富文本命令按钮:aria-pressed = TipTap isActive(选区真实态);点击跑 toggle 命令。
// [T-054 组B] 规范 §3:文字按钮 → lucide 图标 + title tooltip(aria-label 保住可访问名),
// 激活态 brand 底色,尺寸紧凑(size-7 方块)。
function ToolbarCommandButton({
  editor,
  id,
  format,
  label,
  icon: Icon,
  active,
  onRun,
}: {
  editor: Editor | null;
  id: string;
  // mark 按钮(bold/italic/strike)+ heading 按钮(T-024 ③:如实标 "heading")共用此壳。
  format: "bold" | "italic" | "strike" | "heading";
  label: string;
  icon: LucideIcon;
  active: boolean;
  onRun: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="editor-toolbar-button"
      data-format={format}
      data-button-id={id}
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={!editor}
      onMouseDown={(e) => {
        // 防止按钮抢焦点导致选区丢失(富文本工具栏常规处理)。
        e.preventDefault();
      }}
      onClick={onRun}
      className="inline-flex size-7 items-center justify-center rounded-md border border-transparent bg-surface text-foreground transition-colors hover:bg-muted data-[pressed=true]:bg-brand-soft data-[pressed=true]:text-brand disabled:opacity-40"
      data-pressed={active}
    >
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );
}

function ToolbarGlyphButton({
  id,
  label,
  icon: Icon,
  active,
  onRun,
}: {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  onRun: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="editor-toolbar-glyph"
      data-glyph-id={id}
      aria-pressed={active}
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onRun}
      className="inline-flex size-7 items-center justify-center rounded-md border border-transparent bg-surface text-foreground transition-colors hover:bg-muted data-[pressed=true]:bg-brand-soft data-[pressed=true]:text-brand"
      data-pressed={active}
    >
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// 状态栏(字数 + 保存状态;slot 与旧编辑器一致)
// ---------------------------------------------------------------------------

function EditorStatusBar({
  wordCount,
  saveStatus,
  idleLabel,
}: {
  wordCount: number;
  saveStatus: SaveStatus;
  idleLabel: string;
}) {
  return (
    <div
      data-slot="editor-status-bar"
      className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-2 text-xs text-muted-foreground"
    >
      <span data-slot="editor-status-word-count" className="tabular-nums">
        字数 {wordCount.toLocaleString("zh-CN")}
      </span>
      <span
        data-slot="editor-status-save-status"
        data-save-status={saveStatus}
        className={saveStatusToneClass(saveStatus)}
      >
        {saveStatus === "saved" ? idleLabel : saveStatusLabel(saveStatus)}
      </span>
    </div>
  );
}

function saveStatusLabel(status: SaveStatus): string {
  switch (status) {
    case "saved":
      return "已保存";
    case "saving":
      return "保存中…";
    case "dirty":
      return "有未保存的修改";
    default: {
      const _exhaustive: never = status;
      void _exhaustive;
      return "已保存";
    }
  }
}

function saveStatusToneClass(status: SaveStatus): string {
  switch (status) {
    case "saved":
      return "text-success";
    case "saving":
      return "text-warning";
    case "dirty":
      return "text-danger";
    default: {
      const _exhaustive: never = status;
      void _exhaustive;
      return "text-muted-foreground";
    }
  }
}
