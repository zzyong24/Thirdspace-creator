import {HANDSHAKE_HEADER, isLoopbackRequest, loopbackForbidden} from "@/lib/loopback-guard.server";
import {isDesktopRuntime} from "@/server/activation/is-desktop";
import {isDesktopUpdateIdle} from "@/server/desktop-update-readiness";

export async function POST(request: Request) {
  const token = process.env.CREATOROS_SIDECAR_HANDSHAKE_TOKEN?.trim();
  if (!isDesktopRuntime() || !token || !isLoopbackRequest(request)
      || request.headers.get(HANDSHAKE_HEADER) !== token) return loopbackForbidden();
  const headers = {"cache-control":"no-store"};
  try {
    return Response.json({ready:await isDesktopUpdateIdle()}, {headers});
  } catch {
    return Response.json({ready:false}, {status:503, headers});
  }
}
