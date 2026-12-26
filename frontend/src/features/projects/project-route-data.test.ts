import {describe,expect,it,vi} from 'vitest';
import {resolveProjectRoute} from './project-route-data';

describe('项目路由读取',()=>{
  it('明确ID直接返回已验证的项目，不读取全列表',async()=>{
    const project={id:'project-101',title:'项目',brief:'真实资料'};
    const client={getProject:vi.fn().mockResolvedValue(project),listProjects:vi.fn()};
    expect(await resolveProjectRoute('project-101',client)).toBe(project);
    expect(client.getProject).toHaveBeenCalledOnce();expect(client.listProjects).not.toHaveBeenCalled();
  });
  it('旧slug分页找到后仍按真实ID重新验证，不把列表快照直接当当前项目',async()=>{
    const verified={id:'p101',title:'AI Native Browser 深度解析',brief:'最新详情'};
    const client={getProject:vi.fn().mockRejectedValueOnce(Error('not found')).mockResolvedValue(verified),listProjects:vi.fn().mockImplementation(({query})=>Promise.resolve(query.page===1?Array.from({length:100},(_,n)=>({id:'p'+n,title:'其他'})):[verified]))};
    expect(await resolveProjectRoute('ai-native-browser',client)).toBe(verified);
    expect(client.listProjects).toHaveBeenCalledTimes(2);
    expect(client.getProject).toHaveBeenLastCalledWith({params:{projectId:'p101'},query:undefined,body:undefined});
  });
  it('跨组不可见项目不能通过slug或列表兜底绕过详情校验',async()=>{
    const denied=Error('不属于当前账号组');
    const client={getProject:vi.fn().mockRejectedValue(denied),listProjects:vi.fn().mockResolvedValue([{id:'other',title:'Hidden'}])};
    await expect(resolveProjectRoute('hidden',client)).rejects.toBe(denied);
    expect(client.listProjects).not.toHaveBeenCalled();
  });

  it.each([100, 101])("有总数的全量接口返回 %i 条，旧标题只读一次列表且重新核对详情", async count => {
    const project = { id: "last", title: "Legacy 旧标题" };
    const rows = [...Array.from({ length: count - 1 }, (_, i) => ({ id: "p" + i, title: "其他" })), project];
    const client = {
      getProject: vi.fn().mockRejectedValueOnce(Error("not found")).mockResolvedValue(project),
      listProjects: vi.fn().mockResolvedValue(rows),
      listProjectsWithMeta: vi.fn().mockResolvedValue({ data: rows, meta: { total: count, page: 1, pageSize: 50 } }),
    };
    expect(await resolveProjectRoute("legacy", client)).toBe(project);
    expect(client.listProjects).not.toHaveBeenCalled();
    expect(client.listProjectsWithMeta).toHaveBeenCalledOnce();
    expect(client.getProject).toHaveBeenLastCalledWith({ params: { projectId: project.id }, query: undefined, body: undefined });
  });

  it("缺少总数仍翻过第 100 条，不误把首个同名结果当成唯一项目", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: "p" + i, title: i === 0 ? "Same 甲" : "其他" }));
    const client = {
      getProject: vi.fn().mockRejectedValue(Error("not found")),
      listProjects: vi.fn().mockResolvedValue([]),
      listProjectsWithMeta: vi.fn().mockResolvedValueOnce({ data: rows })
        .mockResolvedValueOnce({ data: [{ id: "last", title: "Same 乙" }] }),
    };
    await expect(resolveProjectRoute("same", client)).rejects.toMatchObject({ name: "AmbiguousProjectTitle" });
    expect(client.listProjectsWithMeta).toHaveBeenCalledTimes(2);
    expect(client.listProjects).not.toHaveBeenCalled();
    expect(client.getProject).toHaveBeenCalledOnce();
  });

  it.each([99,100,101])('旧全量接口返回 %i 项，失效链接有界结束',async count=>{
    const missing=Object.assign(Error('Not found'),{code:'OwnershipError'});
    const client={getProject:vi.fn().mockRejectedValue(missing),listProjects:vi.fn().mockResolvedValue(
      Array.from({length:count},(_,n)=>({id:'p'+n,title:'其他'}))
    )};
    await expect(resolveProjectRoute('missing',client)).rejects.toBe(missing);
    expect(client.listProjects).toHaveBeenCalledTimes(count===100?2:1);
  });

  it.each([
    ['broken-link',Object.assign(Error('Not found'),{status:403})],
    ['broken-link',Error('network')],
    ['project-radar-aabbccdd00112233aabbccdd00112233',Object.assign(Error('Not found'),{code:'OwnershipError'})],
    ['project-intake-aabbccdd00112233aabbccdd00112233',Object.assign(Error('Not found'),{code:'OwnershipError'})],
    ['project-ab120001-8',Object.assign(Error('Not found'),{code:'OwnershipError'})],
  ] as const)('权限、网络和正规 ID 的失败不能碰巧打开同名项目 %s',async(id,err)=>{
    const client={getProject:vi.fn().mockRejectedValueOnce(err).mockResolvedValue({id:'p',title:id}),listProjects:vi.fn().mockResolvedValue([{id:'p',title:id}])};
    await expect(resolveProjectRoute(id,client)).rejects.toBe(err);
    expect(client.listProjects).not.toHaveBeenCalled();
  });

  it('跨页出现同名旧标题时要求选择，不能直接打开第一项',async()=>{
    const client={getProject:vi.fn().mockRejectedValueOnce(Error('not found')).mockResolvedValue({id:'p1',title:'Same'}),
      listProjects:vi.fn().mockResolvedValueOnce(Array.from({length:100},(_,i)=>({id:'p'+i,title:i===1?'Same 甲':'其他'})))
        .mockResolvedValueOnce([{id:'p101',title:'Same 乙'}])};
    await expect(resolveProjectRoute('same',client)).rejects.toMatchObject({
      name:'AmbiguousProjectTitle', choices:[{id:'p1',title:'Same 甲'},{id:'p101',title:'Same 乙'}],
    });
    expect(client.getProject).toHaveBeenCalledOnce();
  });

  it('重新读取时若已切组或改名，不使用过期的列表身份',async()=>{
    const client={getProject:vi.fn().mockRejectedValueOnce(Error('not found')).mockResolvedValue({id:'p1',title:'New'}),
      listProjects:vi.fn().mockResolvedValueOnce([{id:'p1',title:'Old'}])};
    await expect(resolveProjectRoute('old',client)).rejects.toThrow('not found');
  });
});
