import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { HeaderGlobalSearch } from "./header-global-search";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams("q=旧词&type=assets&page=3"),
}));

it("重新检索从第一页开始，保留分面和新搜索词", () => {
  render(<HeaderGlobalSearch placeholder="输入搜索词" />);
  const input = screen.getByPlaceholderText("输入搜索词");
  fireEvent.change(input, { target: { value: " 新词 " } });
  fireEvent.submit(input.closest("form")!);
  const params = new URL(push.mock.calls[0]![0], "http://localhost").searchParams;
  expect(Object.fromEntries(params)).toEqual({ q: "新词", type: "assets" });
});
