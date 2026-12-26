import { describe, expect, it, vi } from "vitest";
import { readAllProjects } from "./read-all-projects";

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: "p-" + index, title: "项目" + index,
}));

describe("授权项目列表的读取边界", () => {
  it("Meta 的 pageSize 与请求不符且相邻页重叠时，累计真实的唯一 ID，保留首次顺序", async () => {
    const projects = rows(101);
    const meta = { total: projects.length, pageSize: 50 };
    const client = {
      listProjects: vi.fn(),
      listProjectsWithMeta: vi.fn()
        .mockResolvedValueOnce({ data: projects.slice(0, 50), meta })
        .mockResolvedValueOnce({ data: [{ id: "p-49", title: "重复项" }, ...projects.slice(50, 100)], meta })
        .mockResolvedValueOnce({ data: projects.slice(100), meta }),
    };
    expect(await readAllProjects(client)).toEqual(projects);
    expect(client.listProjectsWithMeta.mock.calls.map(([input]) => input.query)).toEqual([
      { page: 1, pageSize: 100 }, { page: 2, pageSize: 100 }, { page: 3, pageSize: 100 },
    ]);
    expect(client.listProjects).not.toHaveBeenCalled();
  });

  it.each([0, 99, 100, 101])("旧全量读取 %i 项时，只有精确满页才多读一页确认", async count => {
    const projects = rows(count);
    const client = { listProjects: vi.fn().mockResolvedValue(projects) };
    expect(await readAllProjects(client)).toEqual(projects);
    expect(client.listProjects).toHaveBeenCalledTimes(count === 100 ? 2 : 1);
  });

  it.each([
    { reason: "重复页", data: rows(2), total: 3 },
    { reason: "空页", data: [], total: 3 },
    { reason: "总数漂移", data: rows(4), total: 4 },
    { reason: "多于声明的项目数", data: rows(4), total: 3 },
  ])("总数已知时，遇到$reason应停止并报告，不能交出不完整数据", async ({ data, total }) => {
    const client = {
      listProjects: vi.fn(),
      listProjectsWithMeta: vi.fn().mockResolvedValueOnce({ data: rows(2), meta: { total: 3 } })
        .mockResolvedValue({ data, meta: { total } }),
    };
    await expect(readAllProjects(client)).rejects.toThrow(/刷新/);
    expect(client.listProjectsWithMeta).toHaveBeenCalledTimes(2);
    expect(client.listProjects).not.toHaveBeenCalled();
  });

  it("切组或失去权限时传播原失败，不混用普通入口、已取得的前页或其他组", async () => {
    const denied = Object.assign(Error("账号组不可用"), { status: 403 });
    const client = {
      listProjects: vi.fn().mockResolvedValue(rows(101)),
      listProjectsWithMeta: vi.fn().mockResolvedValueOnce({ data: rows(100), meta: { total: 101 } })
        .mockRejectedValue(denied),
    };
    await expect(readAllProjects(client)).rejects.toBe(denied);
    expect(client.listProjectsWithMeta).toHaveBeenCalledTimes(2);
    expect(client.listProjects).not.toHaveBeenCalled();
  });

  it("持续返回陌生 ID 且声明错误总数的接口也受原分页上限保护", async () => {
    let index = 0;
    const listProjectsWithMeta = vi.fn(async () => ({ data: [{ id: String(++index) }], meta: { total: 1001 } }));
    await expect(readAllProjects({ listProjects: vi.fn(), listProjectsWithMeta })).rejects.toThrow("保护上限");
    expect(listProjectsWithMeta).toHaveBeenCalledTimes(1000);
  });
});
