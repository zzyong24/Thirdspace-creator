import React from "react";
import { createRoot } from "react-dom/client";
import { NativeEditorSurface } from "./src/features/reference-editors/native-editor-surface";
const editor = location.pathname.slice(1) === "video" ? "opencut-classic" : "kuaitu";
const owner = {
  groupId: "local",
  accountId: null,
  projectId: "test",
  outputId: "fixture",
  sourceVersionId: "first",
};
function Fixture() {
  const ref = React.useRef(null);
  const [state, set] = React.useState("载入中");
  const error = (e) => set(e?.message ?? String(e));
  async function load() {
    try {
      await ref.current.request("load", {
        document: null,
        title: "跨屏编辑",
        outputId: owner.outputId,
        media: [],
      });
      set("已载入");
    } catch (e) {
      error(e);
    }
  }
  async function compare() {
    try {
      const snapshot = await ref.current.request("snapshot");
      // OpenCut 每次读取都会刷新 metadata.updatedAt，连续读取也如此。
      const documentCopy = structuredClone(snapshot.document);
      if (editor === "opencut-classic") delete documentCopy.metadata.updatedAt;
      const bytes = new TextEncoder().encode(JSON.stringify(documentCopy));
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const output = document.querySelector("output");
      output.dataset.step = String(1 + Number(output.dataset.step || 0));
      set("文档 " + Array.from(hash, (v) => v.toString(16).padStart(2, "0")).join(""));
    } catch (e) {
      error(e);
    }
  }
  return (
    <>
      <header>
        <button onClick={compare}>核对文档</button>
        <output>{state}</output>
      </header>
      <main>
        <NativeEditorSurface
          editor={editor}
          owner={owner}
          ref={ref}
          onReady={load}
          onChanged={() => {}}
          onError={error}
          onImport={async () => {
            throw Error("本次未指定素材");
          }}
        />
      </main>
    </>
  );
}
createRoot(document.getElementById("app")).render(<Fixture />);
