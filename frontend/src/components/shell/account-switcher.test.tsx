import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const router={refresh:vi.fn(),replace:vi.fn()};
const list=vi.fn();
vi.mock("next/navigation",()=>({useRouter:()=>router}));
const linkReads = vi.hoisted(() => ({ props: [] as Array<{ href?: string; prefetch?: boolean | null }> }));
vi.mock("next/link", async () => {
  const { forwardRef } = await import("react");
  return { default: forwardRef<HTMLAnchorElement, React.ComponentProps<"a"> & { prefetch?: boolean | null }>(
    ({ prefetch, ...props }, ref) => {
      linkReads.props.push({ href: props.href, prefetch });
      return <a {...props} ref={ref} />;
    },
  ) };
});

import { AccountSwitcher, groupSwitchHref } from "./account-switcher";
import {TooltipProvider} from '@/components/ui/tooltip';
import { CURRENT_ACCOUNT_KEY, CURRENT_GROUP_KEY, CURRENT_GROUP_COOKIE } from "@/lib/http-transport";
import { beginForegroundActivity, resetForegroundActivitiesForTest } from "@/lib/foreground-activity";
import { notifyAccountsChanged } from "@/lib/account-events";
const group=(id:string,members:Array<{accountId:string;leftAt:string|null}>=[])=>({id,userId:"u",name:`组${id}`,status:"active",version:1,createdAt:"2026-10-05T00:00:00Z",updatedAt:"2026-10-05T00:00:00Z",members:members.map(member=>({...member,id:`m-${id}`,groupId:id,platform:"douyin",accountHandle:"legacy",status:"active",version:1,joinedAt:"2026-10-05T00:00:00Z"}))});
const fetcher=vi.fn(async(_url:unknown,init?:RequestInit)=>{
 const request=JSON.parse(init?.body as string);const rows=await list(request.input);
 return new Response(JSON.stringify({data:rows,meta:{requestId:"r",page:request.input.query.page,pageSize:100,total:rows.length}}),{status:200});
});
beforeEach(()=>{vi.clearAllMocks();window.history.replaceState(null,"","/");linkReads.props.length=0;vi.stubGlobal("fetch",fetcher);localStorage.clear();document.cookie=`${CURRENT_GROUP_COOKIE}=; Path=/; Max-Age=0`;resetForegroundActivitiesForTest();});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("账号组全局切换",()=>{
 it.each([
  ["/projects/owned/script?projectId=owned&outputId=old&tab=history","/projects?tab=history"],
  ["/projects/owned/outputs/output/image?copilot=open&selId=old","/projects"],
  ["/canvases/owned?projectId=old&tab=assets","/canvases?tab=assets"],
  ["/projects/new?tab=brief","/projects/new?tab=brief"],
  ["/projects/create?tab=brief","/projects/create?tab=brief"],
  ["/accounts/works?tab=all","/accounts/works?tab=all"],
  ["/accounts/works?workId=old&cursor=c&metricCursor=m&accountMetricCursor=a&tab=all","/accounts/works?tab=all"],
  ["/knowledge?workId=keep&cursor=c&metricCursor=m&accountMetricCursor=a","/knowledge?workId=keep&cursor=c&metricCursor=m&accountMetricCursor=a"],
  ["/knowledge?folder=old&item=old&page=3&q=all&type=reference","/knowledge?q=all&type=reference"],
  ["/knowledge?folder=unfiled&item=old&page=2&q=keep","/knowledge?folder=unfiled&q=keep"],
  ["/search?q=keep&type=knowledge&page=2","/search?q=keep&type=knowledge"],
  ["/assets?item=old&project=old&unfiled=1&page=3&returnPage=8&view=byProject&q=keep#details","/assets?view=byProject&q=keep#details"],
  ["/assets?folderPage=4&folderSize=12&returnItem=old&returnPage=2&returnSize=48&view=byProject&pageSize=24&q=keep","/assets?view=byProject&pageSize=24&q=keep"],
  ["/assets?item=old&view=trash&page=5","/assets?view=trash"],
  ["/projects?page=4&sort=recent&status=active","/projects?sort=recent&status=active"],
  ["/projects/old/work?compositionId=old&workContext=old","/projects"],
  ["/canvases/old?workContext=old&compositionId=old&tab=saved","/canvases?tab=saved"],
  ["/topics?copilot=open&selProjectId=old&selOutputId=old&selVersionId=old&source=all","/topics?source=all"],
  ["/intelligence?transcribeScope=old&transcribeTask=old&tab=work","/intelligence?tab=work"],
  ["/settings?project=keep&unfiled=1&page=3&item=keep","/settings?project=keep&unfiled=1&page=3&item=keep"],
  ["/settings?tab=models","/settings?tab=models"],
  ["/canvases?scope=saved&tab=cases","/canvases?scope=saved&tab=cases"],
 ])("切组只清真实实体路由与旧定位 %s",(href,expected)=>expect(groupSwitchHref(href)).toBe(expected));
 it("实体详情获准切组后导航新组列表，不刷新旧实体",async()=>{
  window.history.replaceState(null,"","/projects/owned/script?outputId=old&accountId=old-account&platform=douyin&tab=history");localStorage.setItem(CURRENT_GROUP_KEY,"a");list.mockResolvedValue([group("a"),group("b")]);
  render(<AccountSwitcher collapsed={false}/>);await screen.findByText("组a");const user=userEvent.setup();await user.click(screen.getByTestId("account-switcher-trigger"));await user.click(screen.getByRole("menuitem",{name:"组b"}));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/projects?tab=history"));expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(router.replace.mock.invocationCallOrder[0]).toBeLessThan(router.refresh.mock.invocationCallOrder[0]!);
 });
 it("切组清账号筛选后仍用Next replace提交新URL，不能只改window历史后refresh旧query",async()=>{
  window.history.replaceState(null,"","/accounts/works?accountId=old-account&platform=douyin&tab=all");localStorage.setItem(CURRENT_GROUP_KEY,"a");list.mockResolvedValue([group("a"),group("b")]);
  render(<AccountSwitcher collapsed={false}/>);await screen.findByText("组a");const user=userEvent.setup();await user.click(screen.getByTestId("account-switcher-trigger"));await user.click(screen.getByRole("menuitem",{name:"组b"}));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/accounts/works?tab=all"));expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(router.replace.mock.invocationCallOrder[0]).toBeLessThan(router.refresh.mock.invocationCallOrder[0]!);
 });
 it("账号管理保留真实键盘入口且不预取未打开页面",async()=>{
  const user=userEvent.setup();localStorage.setItem(CURRENT_GROUP_KEY,"a");list.mockResolvedValue([group("a")]);
  render(<AccountSwitcher collapsed={false}/>);const trigger=await screen.findByRole("button",{name:"当前账号组：组a"});
  trigger.focus();await user.keyboard("{Enter}");
  const entry=await screen.findByRole("menuitem",{name:"账号组与绑定账号"});
  expect(entry.tagName).toBe("A");expect(entry).toHaveAttribute("href","/accounts");
  expect(linkReads.props.find(props=>props.href==="/accounts")?.prefetch).toBe(false);
  expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("a");expect(router.refresh).not.toHaveBeenCalled();
 });
 it("窄窗折叠侧栏仍能用鼠标打开并切换真实账号组",async()=>{
  const user=userEvent.setup();localStorage.setItem(CURRENT_GROUP_KEY,'a');list.mockResolvedValue([group('a'),group('b')]);
  render(<TooltipProvider><AccountSwitcher collapsed/></TooltipProvider>);
  const trigger=await screen.findByRole('button',{name:'当前账号组：组a'});
  await user.click(trigger);await user.click(await screen.findByRole('menuitem',{name:'组b'}));
  expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe('b');expect(document.cookie).toContain(`${CURRENT_GROUP_COOKIE}=b`);
 });
 it("读取组而非平台账号，空组也能自动成为工作区",async()=>{
  list.mockResolvedValue([group("a")]);render(<AccountSwitcher collapsed={false}/>);
  await waitFor(()=>expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("a"));
  expect(screen.getByTestId("account-switcher-trigger")).toHaveAttribute("aria-label","当前账号组：组a");
 });
 it("旧平台账号只通过唯一成员关系映射到组",async()=>{
  localStorage.setItem(CURRENT_ACCOUNT_KEY,"legacy");list.mockResolvedValue([group("a"),group("b",[{accountId:"legacy",leftAt:null}])]);
  render(<AccountSwitcher collapsed={false}/>);await waitFor(()=>expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("b"));
  expect(localStorage.getItem(CURRENT_ACCOUNT_KEY)).toBeNull();
 });
 it("切组同步cookie并清理真实账号筛选，广播仅一次，不重复拉列表",async()=>{
  const user=userEvent.setup();localStorage.setItem(CURRENT_GROUP_KEY,"a");list.mockResolvedValue([group("a"),group("b")]);
  render(<AccountSwitcher collapsed={false}/>);await screen.findByText("组a");localStorage.setItem(CURRENT_ACCOUNT_KEY,"filter");
  await user.click(screen.getByTestId("account-switcher-trigger"));await user.click(screen.getByText("组b"));
  expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("b");expect(localStorage.getItem(CURRENT_ACCOUNT_KEY)).toBeNull();
  expect(document.cookie).toContain(`${CURRENT_GROUP_COOKIE}=b`);await waitFor(()=>expect(router.refresh).toHaveBeenCalled());expect(list).toHaveBeenCalledTimes(1);
 });
 it("前台操作未确认不能切组，取消保持原工作区",async()=>{
  const user=userEvent.setup();localStorage.setItem(CURRENT_GROUP_KEY,"a");list.mockResolvedValue([group("a"),group("b")]);
  render(<AccountSwitcher collapsed={false}/>);await screen.findByText("组a");const end=beginForegroundActivity("生成中");
  await user.click(screen.getByTestId("account-switcher-trigger"));await user.click(screen.getByText("组b"));
  expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("a");expect(screen.getByTestId("account-switch-confirm")).toBeVisible();
  fireEvent.click(screen.getByTestId("account-switch-cancel"));expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("a");end();
 });
 it("卸载后的响应不能选择工作区或刷新",async()=>{
  let resolve!:(rows:unknown[])=>void;list.mockReturnValue(new Promise(r=>{resolve=r;}));const mounted=render(<AccountSwitcher collapsed={false}/>);mounted.unmount();resolve([group("late")]);
  await Promise.resolve();expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBeNull();expect(router.refresh).not.toHaveBeenCalled();
 });
 it("列表失效时最多一个在途请求，旧响应不回写",async()=>{
  let resolve!:(rows:unknown[])=>void;list.mockReturnValueOnce(new Promise(r=>{resolve=r;})).mockResolvedValue([group("fresh")]);
  render(<AccountSwitcher collapsed={false}/>);notifyAccountsChanged();notifyAccountsChanged();expect(list).toHaveBeenCalledTimes(1);
  resolve([group("stale")]);await waitFor(()=>expect(localStorage.getItem(CURRENT_GROUP_KEY)).toBe("fresh"));expect(list).toHaveBeenCalledTimes(2);
 });
 it("无组保留真实管理入口，读失败保留重试",async()=>{
  list.mockRejectedValue(new Error("offline"));render(<AccountSwitcher collapsed={false}/>);
  await screen.findByText("账号组列表暂不可用");expect(screen.getByRole("button",{name:"重试"})).toBeVisible();
 });
});
