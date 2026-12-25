import { isTrustedLocalRequest } from "@/lib/loopback-guard.server";
import { isDesktopRuntime } from "@/server/activation/is-desktop";
import { hasUpdateBlockingTasks } from "@/server/persistence-client";

// 仅在用户确认安装时由桌面壳发起。只返回状态码，跨账号任务从不返回到页面。
export async function POST(req: Request): Promise<Response> {
  if (
    !isDesktopRuntime(process.env) ||
    !process.env.CREATOROS_SIDECAR_HANDSHAKE_TOKEN?.trim() ||
    !isTrustedLocalRequest(req)
  ) {
    return new Response(null, { status: 403 });
  }
  try {
    return new Response(null, { status: (await hasUpdateBlockingTasks()) ? 409 : 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
