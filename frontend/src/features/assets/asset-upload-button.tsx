"use client";
import { beginDesktopUpdateGuard } from "@/lib/desktop-update-guard";
import {useCreationWorkspace,useCreationScope} from "@/lib/creation-workspace-scope";

/**
 * `AssetUploadButton` — the "＋上传素材" control (module 07 E2 + Plan D1). A
 * Client island button mounted inside the (otherwise Server-Component)
 * AssetToolbar.
 *
 * P3: it takes a REAL file and ships its REAL bytes. The button opens a hidden
 * `<input type="file">`; on selection it runs the two-phase upload through the
 * typed client:
 *   1. assets.uploads.create (POST /assets/uploads, body { assetType, mimeType,
 *      fileSize }) → { uploadId, storageKey, uploadUrl, expiresAt }.
 *   1b. PUT the file's bytes to `uploadUrl` (the presigned URL). Real S3/MinIO
 *      stores the object; the in-memory mock returns a `mock://` URL and records
 *      metadata at create-time, so only http(s) URLs get a byte PUT.
 *   2. assets.uploads.complete (POST /assets/uploads/:uploadId/complete, body
 *      { name }) → the service headObjects the stored bytes and creates the asset.
 * Then `router.refresh()` re-runs the server read so the new asset appears.
 */

import * as React from "react";
import { useRouter } from "next/navigation";

import { client } from "@/lib/contract-client";
import { describeUserError } from "@/lib/ai-error-humanize";
import { createAiTaskAttemptId } from "@/lib/ai-task-attempt";
import type { AssetType } from "@/types/domain";

// Map a File's MIME type to the contract `assetType` enum
// (image | video | audio | document | subtitle).
function assetTypeForFile(file: File): AssetType {
  const mime = file.type.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/x-subrip" || /\.(srt|vtt|ass)$/i.test(file.name)) {
    return "subtitle";
  }
  return "document";
}

export function AssetUploadButton({onUploaded,accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.md,.txt,.srt,.vtt"}:{onUploaded?:()=>void;accept?:string}={}) {
 const workspace=useCreationWorkspace(useCreationScope());
 const alive=React.useRef(false);React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);

  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const inputRef = React.useRef<HTMLInputElement>(null);
  // Upload feedback: P3 ships the real bytes (PUT to the presigned URL), so the
  // success line confirms the file was stored.
  const [uploadStatus, setUploadStatus] = React.useState<string>("");

  const handleFile = React.useCallback(
    (file: File) => {
      // The File may have an empty `type`; this same value goes to createUpload AND (for
      // real storage) the PUT's Content-Type header — they MUST match the signed value.
      const mimeType = file.type || "application/octet-stream";
      const assetType = assetTypeForFile(file);
      // [T-146 切片 a · gate 大文件兜底] 文档前端 accept 提示上限(20MB;后端 createUpload 硬拒
      // 兜底不可信前端)。超限直接给可见反馈,不发起上传。
      if (assetType === "document" && file.size > 20 * 1024 * 1024) {
        setUploadStatus(
          `文档「${file.name}」超过 20MB 上限,无法自动解析,请拆分后再传。`,
        );
        return;
      }
      const operation=workspace.capture(),client=operation.client;
      const current=()=>{if(!alive.current)return false;try{operation.assertCurrent();return true;}catch{return false;}};
      startTransition(async () => {
        const release = beginDesktopUpdateGuard("正在上传素材");
        try {
          operation.assertCurrent();
          const upload = (await client.createUpload({
            params: undefined,
            query: undefined,
            body: {
              assetType,
              mimeType,
              // `fileSize.positive()` — clamp 0-byte files to 1.
              fileSize: Math.max(1, file.size),
              // [T-055d SPEC §7.1] 原名保真;全局上传不带 projectId → 落 inbox/。
              fileName: file.name,
            },
          })) as unknown as { uploadId: string; uploadUrl: string };
          // Phase 1: PUT the real bytes to the upload URL。[T-049 B5] 旧判断只对
          // ^https?:// 才 PUT —— 默认 local-fs 后端签发的是**相对路径**(/api/v1/blob/…),
          // 被跳过 → 字节从没落盘 → completeUpload headObject ENOENT 整链静默失败。
          // 唯一不需要字节 PUT 的是 in-memory mock 的 mock:// URL。
          if (!upload.uploadUrl.startsWith("mock://")) {
            const put = await fetch(upload.uploadUrl, {
              method: "PUT",
              headers: { "content-type": mimeType },
              body: file,signal:operation.signal,
            });
            operation.assertCurrent();
            if (!put.ok) {
              setUploadStatus(`上传失败「${file.name}」(${put.status})。`);
              return;
            }
          }
          // Phase 2: finalize — the service headObjects the stored bytes and creates the asset.
          const asset = (await client.completeUpload({
            params: { uploadId: upload.uploadId },
            query: undefined,
            body: { name: file.name },
          })) as unknown as { id?: string };
          // [T-146 切片 a] document 上传完成 → fire-and-forget 文档抽取(抽全文 + AI 要点卡)。
          if (assetType === "document" && asset?.id) {
            void client
              .createAITask({
                params: undefined,
                query: undefined,
                body: {
                  taskType: "material.extract",
                  attemptId: createAiTaskAttemptId(),
                  inputData: { assetId: asset.id, fileName: file.name },
                },
              })
              .catch(() => undefined);
          }
          operation.assertCurrent();if(!alive.current)return;
          setUploadStatus(`已上传素材「${file.name}」。`);
          onUploaded?.();
          router.refresh();
        } catch (err) {
          if(!current())return;
          // [T-049 B5] 全链兜底:任一步抛错都给用户可见反馈,不再静默吞掉。
          // [T-133] 走人话收口,绝不把裸 err.message 截给用户(dev 会进 console 排查)。
          setUploadStatus(
            `上传失败「${file.name}」：${describeUserError(err, "请重试。")}`,
          );
        } finally {
          release();
        }
      });
    },
    [router,onUploaded,workspace],
  );

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        data-slot="assets-upload-input"
        aria-hidden="true"
        className="hidden"
        // 过滤到弹药库支持的素材类型(图/视频/音频/文档/字幕),不让用户误选不支持的文件。
        accept={accept}
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset so re-selecting the same file fires `change` again.
          e.target.value = "";
          if (file) handleFile(file);
        }}
      />
      <button
        type="button"
        data-slot="assets-upload-button"
        aria-label="上传素材"
        title="上传素材文件"
        disabled={pending}
        onClick={() => inputRef.current?.click()}
        className="inline-flex h-8 items-center gap-1.5 rounded-control bg-brand px-3 text-xs font-medium text-brand-foreground hover:bg-brand/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
      >
        <span aria-hidden="true">＋</span>
        <span>上传素材</span>
      </button>
      <span
        data-slot="assets-upload-status"
        role="status"
        aria-live="polite"
        className={uploadStatus ? "text-[11px] text-muted-foreground" : "sr-only"}
      >
        {uploadStatus}
      </span>
    </>
  );
}
