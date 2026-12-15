import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { streamBlobToFile } from "./blob-upload";
import { desktopUpdateStop } from "./desktop-update-stop";
import { PUT } from "../app/api/v1/blob/[...key]/route";

describe("streamBlobToFile", () => {
  it("streams a video larger than 10MB to disk without a whole-body buffer", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x5a);
    const chunkCount = 24;
    let emitted = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted >= chunkCount) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        emitted += 1;
      },
    });
    const dir = await mkdtemp(join(tmpdir(), "creatoros-blob-upload-"));
    const target = join(dir, "large.mov");

    try {
      const written = await streamBlobToFile(body, target);

      expect(written).toBe(chunk.byteLength * chunkCount);
      expect((await stat(target)).size).toBe(written);
      expect(
        createHash("sha256").update(await readFile(target)).digest("hex"),
      ).toBe(
        createHash("sha256")
          .update(Buffer.alloc(written, 0x5a))
          .digest("hex"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

it("上传进入鉴权即登记，失败后释放，停机时在读请求体前拒绝", async () => {
  const request = new Request("http://127.0.0.1:31111/api/v1/blob/input.mp4", { method: "PUT" });
  const context = { params: Promise.resolve({ key: ["input.mp4"] }) };
  const upload = PUT(request, context);
  expect(desktopUpdateStop.busy()).toBe(true);
  expect((await upload).status).toBe(403);
  expect(desktopUpdateStop.busy()).toBe(false);
  const closing = desktopUpdateStop.close(
    async () => false,
    async () => {},
  );
  const rejected = PUT(request, context);
  expect((await rejected).status).toBe(503);
  expect(await closing).toBe(false);
});
