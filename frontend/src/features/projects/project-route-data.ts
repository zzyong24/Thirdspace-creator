import 'server-only';

import {collectAllPages} from '@/lib/complete-pagination';

interface ProjectIdentity { id: string; title: string; updatedAt?: string; brief?: string }
interface ProjectReader<Project> {
  getProject(input:{params:{projectId:string};query:undefined;body:undefined}):Promise<Project>;
  listProjects(input:{params:undefined;query:{page:number;pageSize:number};body:undefined}):Promise<unknown>;
}

export class AmbiguousProjectTitle extends Error {
  constructor(readonly choices: readonly ProjectIdentity[]) {
    super('有多个项目使用这个旧链接，请选择要打开的项目。');
    this.name = 'AmbiguousProjectTitle';
  }
}

function mayBeLegacyTitle(param:string, error:unknown):boolean {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(param) ||
      /^project-(?:(?:[a-f0-9]{8}|p)-\d+|(?:intake|radar)-[a-f0-9]{32})$/i.test(param)) return false;
  // 旧持久化端口对当前范围内不存在的 ID 返回 OwnershipError (404)。
  // 403、登录失效、连接错误和未知异常绝不能触发按标题猜测。
  if (typeof error !== 'object' || error === null) return false;
  const {status, code, message} = error as {status?:number;code?:string;message?:string};
  if (status !== undefined) return status === 404;
  if (code !== undefined) return code === 'OwnershipError' || code === 'NotFound';
  return message === 'Not found' || message === 'not found';
}

/** 明确 ID 先走原归属端口。旧标题需全范围唯一，使用前按真实 ID 重新验证。 */
export async function resolveProjectRoute<Project extends ProjectIdentity>(
  param:string, client:ProjectReader<Project>,
):Promise<Project> {
  const get = (projectId:string) => client.getProject({params:{projectId},query:undefined,body:undefined});
  let project:Project;
  try {
    project = await get(param);
  } catch (originalError) {
    if (!mayBeLegacyTitle(param,originalError)) throw originalError;
    const slug = param.toLowerCase();
    const projects = await collectAllPages<ProjectIdentity>({
      pageSize:100,
      getKey: p => p.id,
      fetchPage: async (page,pageSize) => {
        const rows = await client.listProjects({params:undefined,query:{page,pageSize},body:undefined}) as readonly ProjectIdentity[];
        // 旧版返回授权全集，包括超过 pageSize 的行。恰好满页时由去重保护收尾。
        return {rows,hasNext:rows.length === pageSize};
      },
    });
    const matches = projects.filter(p => slugifyTitle(p.title) === slug);
    if (matches.length > 1) throw new AmbiguousProjectTitle(matches);
    const target = matches[0];
    if (!target) throw originalError;
    const verified = await get(target.id);
    if (verified.id !== target.id || slugifyTitle(verified.title) !== slug) throw originalError;
    return verified;
  }
  if (project.id !== param) throw new Error('项目已变化，请重新打开。');
  return project;
}

// SEMANTIC_BOUNDARY_ALLOW: 仅兼容既有URL标题slug，不判断内容或账号归属。
function slugifyTitle(title:string):string {
  return title.replace(/[^\x20-\x7E]/g,' ').trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
}
