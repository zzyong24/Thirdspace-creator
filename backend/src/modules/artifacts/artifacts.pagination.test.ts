import { describe, expect, it } from "vitest";
import { ENDPOINTS, type RequestContext } from "@creatoros/contract";
import type { ArtifactsService } from "./artifacts.service";
import { createArtifactsTransport } from "./artifacts.transport";

describe("脚本历史分页", () => {
  it("最新版本优先，每次只返回请求的窗口，总数保留且末页后为空", async () => {
    const rows = [1, 2, 3].map(versionNumber => ({
      id: "v" + versionNumber, artifactId: "script", versionNumber,
    }));
    const transport = createArtifactsTransport(() => ({
      listVersions: async () => rows,
    } as unknown as ArtifactsService));
    const ctx: RequestContext = { userId: "user", accountId: "account", requestId: "read", source: "user" };
    for (const page of [1, 2, 3, 4]) {
      const result = await transport.request(ENDPOINTS.listArtifactVersions,
        { params: {artifactId: "script"}, query: {page, pageSize: 1}, body: undefined }, ctx);
      expect(result).toMatchObject({
        data: page > 3 ? [] : [{ id: "v" + (4 - page) }],
        meta: {page, pageSize: 1, total: 3, requestId: "read"},
      });
    }
    expect(rows.map(row => row.id)).toEqual(["v1", "v2", "v3"]);
  });
});
