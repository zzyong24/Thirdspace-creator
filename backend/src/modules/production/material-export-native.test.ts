import { expect, it, vi } from "vitest";
import { buildStoreZip, crc32 } from "./material-export";

const state = vi.hoisted(() => ({ native: true, calls: 0 }));
vi.mock("node:zlib", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:zlib")>();
  return {
    get crc32() {
      if (!state.native) return undefined;
      return (bytes: Uint8Array) => {
        state.calls++;
        return real.crc32(bytes);
      };
    },
  };
});

it("内置 CRC 与旧运行时逐字节相同，包含子视图、中文路径和空文件", () => {
  const bytes = new Uint8Array(8195);
  for (let i = 0; i < bytes.length; ++i) bytes[i] = i % 251;
  const entries = [
    { name: "参考/镜头一.mp4", bytes: bytes.subarray(2, 8194) },
    { name: "空白.txt", bytes: new Uint8Array() },
  ];
  const now = "2026-12-25T10:23:54.000Z";
  const native = buildStoreZip(entries, now);
  expect(state.calls).toBe(entries.length);
  state.native = false;
  expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  expect(buildStoreZip(entries, now)).toEqual(native);
});
