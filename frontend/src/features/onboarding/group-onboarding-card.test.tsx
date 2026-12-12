import * as React from 'react';import {beforeEach,afterEach,expect,it,vi} from 'vitest';import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
const scope=vi.hoisted(()=>({group:'g' as string|null}));const api=vi.hoisted(()=>({loadState:vi.fn(),saveGroupOnboarding:vi.fn(),saveOnboarding:vi.fn()}));
vi.mock('./onboarding-data',()=>api);vi.mock('@/lib/http-transport',()=>({readCurrentGroupId:()=>scope.group,readCurrentAccountId:()=>null}));vi.mock('next/link',()=>({default:({children,...props}:React.AnchorHTMLAttributes<HTMLAnchorElement>)=><a {...props}>{children}</a>}));
import {OnboardingCard,requestOnboardingReopen} from './onboarding-card';
const record=(id='g')=>({groupId:id,accountId:null,origin:null,hidden:false,collapsed:true,completedSteps:[],updatedAt:null});
beforeEach(()=>{vi.clearAllMocks();scope.group='g';api.loadState.mockImplementation(async()=>({groupId:scope.group,accountId:null,memberCount:0,origin:null,preferences:record(scope.group!)}));api.saveGroupOnboarding.mockImplementation(async(id,patch)=>({...record(id),...patch}));});afterEach(cleanup);
it('空组可展开和保存确认起点，使用真实group PATCH而非临时账号状态',async()=>{render(<OnboardingCard/>);const toggle=await screen.findByRole('button',{name:/上手引导/});expect(toggle).not.toBeDisabled();fireEvent.click(toggle);await waitFor(()=>expect(api.saveGroupOnboarding).toHaveBeenCalledWith('g',{collapsed:false}));fireEvent.click(await screen.findByRole('button',{name:'从零开始'}));await waitFor(()=>expect(api.saveGroupOnboarding).toHaveBeenCalledWith('g',{origin:'fresh',completedSteps:['confirm-origin']}));expect(api.saveOnboarding).not.toHaveBeenCalled();});
it('空组结束和重开均实际持久保存，不依赖任何成员accountId',async()=>{render(<OnboardingCard/>);fireEvent.click(await screen.findByRole('button',{name:'结束引导'}));await waitFor(()=>expect(api.saveGroupOnboarding).toHaveBeenCalledWith('g',{hidden:true}));await requestOnboardingReopen();expect(api.saveGroupOnboarding).toHaveBeenCalledWith('g',{hidden:false,collapsed:false});});
it('首次挂载就换组时只读新组，保留新组的真实引导',async()=>{
 const groups:(string|null)[]=[];
 api.loadState.mockImplementation(async()=>{
  groups.push(scope.group);
  return {groupId:scope.group,accountId:null,memberCount:0,origin:null,preferences:record(scope.group!)};
 });
 render(<OnboardingCard/>);
 scope.group='h';
 window.dispatchEvent(new CustomEvent('creatoros:accounts-changed',{detail:{groupId:'h'}}));
 await screen.findByText('上手引导');
 expect(groups).toEqual(['h']);
 expect(api.saveGroupOnboarding).not.toHaveBeenCalled();
});
it('成员仍null时切组，迟到引导不能盖到新组；其它组失效事件不刷新当前组',async()=>{let resolve!:(v:unknown)=>void;api.loadState.mockReturnValueOnce(new Promise(done=>{resolve=done;}));render(<OnboardingCard/>);await waitFor(()=>expect(api.loadState).toHaveBeenCalledOnce());scope.group='h';window.dispatchEvent(new CustomEvent('creatoros:accounts-changed',{detail:{groupId:'h'}}));await waitFor(()=>expect(api.loadState).toHaveBeenCalledTimes(2));resolve({groupId:'g',accountId:null,origin:'existing',preferences:{...record(),hidden:true}});await screen.findByText('上手引导');window.dispatchEvent(new CustomEvent('creatoros:accounts-changed',{detail:{groupId:'g'}}));await Promise.resolve();expect(api.loadState).toHaveBeenCalledTimes(2);});
it('同组失效事件合并到一次待刷新，不并行读取；卸载后不写入完成状态',async()=>{let resolve!:(v:unknown)=>void;api.loadState.mockReturnValueOnce(new Promise(done=>{resolve=done;}));const view=render(<OnboardingCard/>);window.dispatchEvent(new CustomEvent('creatoros:accounts-changed',{detail:{groupId:'g'}}));window.dispatchEvent(new CustomEvent('creatoros:accounts-changed',{detail:{groupId:'g'}}));expect(api.loadState).toHaveBeenCalledOnce();resolve({groupId:'g',accountId:null,memberCount:0,origin:null,preferences:record()});await waitFor(()=>expect(api.loadState).toHaveBeenCalledTimes(2));await screen.findByText('上手引导');view.unmount();expect(api.saveGroupOnboarding).not.toHaveBeenCalled();});
it('旧组保存悬挂不锁住新组，迟到保存回执不能重新展示已关闭的新组引导',async()=>{let resolve!:(v:unknown)=>void;api.saveGroupOnboarding.mockReturnValueOnce(new Promise(done=>{resolve=done;}));render(<OnboardingCard/>);fireEvent.click(await screen.findByRole('button',{name:'结束引导'}));scope.group='h';window.dispatchEvent(new CustomEvent('creatoros:accounts-changed',{detail:{groupId:'h'}}));await waitFor(()=>expect(screen.getByRole('button',{name:'结束引导'})).not.toBeDisabled());fireEvent.click(screen.getByRole('button',{name:'结束引导'}));await waitFor(()=>expect(api.saveGroupOnboarding).toHaveBeenCalledWith('h',{hidden:true}));resolve({...record(),hidden:false});await waitFor(()=>expect(screen.queryByText('上手引导')).toBeNull());});
