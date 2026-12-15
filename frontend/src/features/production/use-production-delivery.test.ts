import { desktopUpdateBlocker } from "@/lib/desktop-update-guard";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useProductionDelivery } from "./use-production-delivery";

const client = vi.hoisted(() => ({
  getOutputProduction: vi.fn(), exportProductionMaterials: vi.fn(),
  createProductionExport: vi.fn(), completeExport: vi.fn(), listMaterialLinks: vi.fn(),
}));
const upload = vi.hoisted(() => vi.fn());
vi.mock("./production-resource-operations", () => ({ uploadProductionAsset: upload }));
vi.mock("@/lib/creation-workspace-scope", () => {
  const workspace = {client, capture: () => ({client, assertCurrent() {}})};
  return {useCreationWorkspace: () => workspace, useCreationScope: () => ({})};
});
afterEach(() => {cleanup();vi.clearAllMocks();});

function mount() {
  return renderHook(() => useProductionDelivery({
    projectId:"project", outputId:"output", status:"editing", finalVideoAssetId:null,
    renderOrientation:"portrait", readVideoDuration:async () => 5, ensureOutputId:async () => "output",
    advanceStatus:async () => "production", setFinalVideoAssetId:vi.fn(),
  }));
}

it("成片采用保护到导出登记完成，卸载不提前解除", async () => {
  const pending = Promise.withResolvers<void>();
  upload.mockResolvedValueOnce("asset");
  client.createProductionExport.mockResolvedValueOnce({id:"export"});
  client.completeExport.mockReturnValueOnce(pending.promise);
  const view=mount();
  expect(desktopUpdateBlocker()).toBeNull();
  let job!: Promise<void>;
  act(() => {job=view.result.current.onFinalFile(new File(["x"],"成片.mp4"));});
  await waitFor(() => expect(client.completeExport).toHaveBeenCalledOnce());
  view.unmount();
  const during=desktopUpdateBlocker();
  pending.resolve();
  await job;
  expect(desktopUpdateBlocker()).toBeNull();
  expect(during).toContain("成片");
});

it("导出素材包从开始打包到失败一直保护，失败后立即放行", async () => {
  const pending=Promise.withResolvers<never>();
  client.getOutputProduction.mockResolvedValueOnce({id:"production"});
  client.exportProductionMaterials.mockReturnValueOnce(pending.promise);
  const view=mount();
  let job!:Promise<void>;
  act(() => {job=view.result.current.onExportMaterials();});
  await waitFor(() => expect(client.exportProductionMaterials).toHaveBeenCalledOnce());
  const during=desktopUpdateBlocker();
  await act(async () => {pending.reject(Error("空间不足"));await job;});
  expect(view.result.current.exportError).toBe("空间不足");
  expect(desktopUpdateBlocker()).toBeNull();
  expect(during).toContain("导出");
});
