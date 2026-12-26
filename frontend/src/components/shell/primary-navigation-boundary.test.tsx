import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import NavigationLoading from "@/app/(creator)/navigation-loading";
import NavigationTemplate from "@/app/(creator)/template";
import { AppShell } from "./app-shell";
import { NewProjectDialog } from "@/components/overlays/new-project-dialog";
import { ZeroAccountRouteGuard } from "./zero-account-route-guard";

const Route = React.createContext(new URL("https://local.test/"));
const router = { push: vi.fn<(href: string) => void>(), back: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => React.useContext(Route).pathname,
  useSearchParams: () => React.useContext(Route).searchParams,
}));
vi.mock("./top-header", () => ({ TopHeader: () => null }));
vi.mock("./account-switcher", () => ({ AccountSwitcher: () => null }));
vi.mock("./sidebar-storage-card", () => ({ SidebarStorageCard: () => null }));
vi.mock("./issue-feedback-dialog", () => ({ IssueFeedbackDialog: () => null }));
vi.mock("next/link", () => ({
  default: ({ onNavigate, prefetch, ...props }: React.ComponentProps<"a"> & {
    onNavigate?: (event: { preventDefault(): void }) => void;
    prefetch?: boolean;
  }) => <a {...props} data-prefetch={String(prefetch)} onClick={event => { event.preventDefault(); onNavigate?.(event); }} />,
}));

function Modal({ wait }: { wait?: Promise<void> }) {
  if (wait) React.use(wait);
  return <NewProjectDialog />;
}

function Content({ wait }: { wait?: Promise<void> }) {
  const route = React.useContext(Route);
  if (wait) React.use(wait);
  return <input aria-label={route.pathname} defaultValue="未保存" />;
}

// 模拟 Next 按一级路由段挂载 template，查询和同一段内的变化不替换它。
// AppShell、原导航 hook、占位与 React 的过渡/挂起/恢复均使用生产实现。
function Shell({ waits }: { waits: Map<string, Promise<void>> }) {
  const [href, setHref] = React.useState("/");
  const modal = href === "/projects/new";
  const main = modal ? "/assets" : href;
  const url = new URL(href, window.location.origin);
  React.useLayoutEffect(() => {
    router.push.mockImplementation(setHref);
    router.back.mockImplementation(() => setHref("/assets"));
    window.history.replaceState(null, "", href);
  }, [href]);
  return <Route.Provider value={url}>
    <AppShell pathname={url.pathname}>
      <ZeroAccountRouteGuard hasActiveAccount>
        <React.Suspense fallback={<NavigationLoading />}>
          <NavigationTemplate key={main.split(/[/?]/)[1]}>
            <Content wait={waits.get(main)} />
          </NavigationTemplate>
        </React.Suspense>
      </ZeroAccountRouteGuard>
    </AppShell>
    <NavigationTemplate key={modal ? "new" : "default"}>
      {modal && <Modal wait={waits.get(href)} />}
    </NavigationTemplate>
  </Route.Provider>;
}

function setup() {
  const waits = new Map<string, Promise<void>>();
  const suspend = (href: string) => {
    let resume!: () => void;
    waits.set(href, new Promise<void>(resolve => { resume = resolve; }));
    return () => act(async () => { resume(); });
  };
  router.push.mockReset();
  router.back.mockReset();
  render(<Shell waits={waits} />);
  return {
    suspend,
    external: (href: string) => act(async () => React.startTransition(() => router.push(href))),
    click: (name: string) => act(async () => {
      fireEvent.click(screen.getByRole("link", { name: new RegExp("^" + name) }));
    }),
  };
}

const placeholder = () => screen.queryByRole("status", { name: "正在打开页面" });

it("侧栏进入素材中心时只保留原稿和侧栏反馈，完成与翻页不重挂，离开仍有原占位", async () => {
  const { click, external, suspend } = setup();
  const resume = suspend("/assets");
  const draft = screen.getByRole("textbox", { name: "/" });
  expect(screen.getByRole("link", { name: "素材中心" })).toHaveAttribute("data-prefetch", "false");
  await click("素材中心");
  expect(draft).toBeVisible();
  await click("素材中心");
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(screen.getByText("正在打开")).toBeVisible();
  expect(placeholder()).toBeNull();
  await resume();
  const field = screen.getByRole("textbox", { name: "/assets" });
  fireEvent.change(field, { target: { value: "编辑中" } });
  await external("/assets?page=2");
  expect(screen.getByRole("textbox")).toBe(field);
  expect(field).toHaveValue("编辑中");
  const ready = suspend("/projects");
  await click("项目");
  expect(placeholder()).toBeVisible();
  await ready();
  expect(screen.getByRole("textbox", { name: "/projects" })).toBeVisible();
});

it.each(["/assets", "/assets?item=selected"])("普通入口 %s 仍提供可访问的页面占位", async href => {
  const { external, suspend } = setup();
  const resume = suspend(href);
  await external(href);
  expect(placeholder()).toBeVisible();
  await resume();
  expect(screen.getByRole("textbox", { name: "/assets" })).toBeVisible();
});

it("先点侧栏素材再打开外部页面，旧结果不能替换新页或留下错误重试", async () => {
  const { click, external, suspend } = setup();
  const resume = suspend("/assets");
  await click("素材中心");
  await external("/search");
  const search = screen.getByRole("textbox", { name: "/search" });
  expect(screen.queryByText("正在打开")).toBeNull();
  await resume();
  expect(screen.getByRole("textbox")).toBe(search);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("正在打开")).toBeNull();
});

it("慢读 3 秒只在明确重试时再次导航，等待时原草稿仍在", async () => {
  vi.useFakeTimers();
  const { click, suspend } = setup();
  const resume = suspend("/assets");
  const draft = screen.getByRole("textbox");
  await click("素材中心");
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(draft).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重试打开页面" })); });
  expect(router.push).toHaveBeenCalledTimes(2);
  expect(draft).toBeVisible();
  await resume();
  expect(screen.getByRole("textbox", { name: "/assets" })).toBeVisible();
  expect(screen.queryByText("重试打开页面")).toBeNull();
});

it("侧栏意图已取消后，普通素材入口不能沿用它", async () => {
  const { click, external, suspend } = setup();
  const stale = suspend("/assets");
  await click("素材中心");
  await external("/projects");
  await stale();
  const resume = suspend("/assets");
  await external("/assets");
  expect(placeholder()).toBeVisible();
  await resume();
  expect(screen.getByRole("textbox", { name: "/assets" })).toBeVisible();
});

it("素材页上方的并行弹层有独立占位，Esc 返回后原输入保留", async () => {
  const { click, external, suspend } = setup();
  await click("素材中心");
  const field = screen.getByRole("textbox", { name: "/assets" });
  fireEvent.change(field, { target: { value: "素材草稿" } });
  window.history.pushState(null, "", "/assets");
  const resume = suspend("/projects/new");
  await external("/projects/new");
  expect(placeholder()).toBeVisible();
  expect(field).toBeVisible();
  await resume();
  const dialog = screen.getByRole("dialog", { name: "新建项目" });
  expect(dialog).toBeVisible();
  expect(dialog.contains(document.activeElement)).toBe(true);
  await act(async () => { fireEvent.keyDown(dialog, { key: "Escape" }); });
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("textbox", { name: "/assets" })).toBe(field);
  expect(field).toHaveValue("素材草稿");
  expect(placeholder()).toBeNull();
});

it("素材中心读取时改走指定素材深链，保留深链自己的加载提示", async () => {
  const { click, external, suspend } = setup();
  const stale = suspend("/assets");
  const selected = suspend("/assets?item=selected");
  await click("素材中心");
  await external("/assets?item=selected");
  expect(placeholder()).toBeVisible();
  await selected();
  await stale();
  expect(window.location.search).toBe("?item=selected");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("切组立即撤掉旧的侧栏意图，随后普通素材入口使用原占位", async () => {
  const { click, external, suspend } = setup();
  const resume = suspend("/assets");
  await click("素材中心");
  await act(async () => { window.dispatchEvent(new Event("creatoros:accounts-changed")); });
  expect(screen.queryByText("正在打开")).toBeNull();
  await external("/assets");
  expect(placeholder()).toBeVisible();
  await resume();
  expect(screen.getByRole("textbox", { name: "/assets" })).toBeVisible();
});
