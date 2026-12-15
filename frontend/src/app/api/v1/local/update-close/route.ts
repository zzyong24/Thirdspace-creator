import { HANDSHAKE_HEADER, isLoopbackRequest, loopbackForbidden } from "@/lib/loopback-guard.server";
import { isDesktopRuntime } from "@/server/activation/is-desktop";
import { closeForDesktopUpdate } from "@/server/desktop-update-readiness";

export async function POST(request: Request) {
  const handshake = process.env.CREATOROS_SIDECAR_HANDSHAKE_TOKEN?.trim();
  const stop = process.env.CREATOROS_UPDATE_STOP_TOKEN?.trim();
  if (
    !isDesktopRuntime() ||
    !isLoopbackRequest(request) ||
    !handshake ||
    !stop ||
    handshake === stop ||
    request.headers.get(HANDSHAKE_HEADER) !== handshake ||
    request.headers.get("x-creatoros-update-stop") !== stop
  )
    return loopbackForbidden();

  const headers = { "cache-control": "no-store" };
  try {
    const closed = await closeForDesktopUpdate();
    return Response.json({ closed }, { status: closed ? 200 : 409, headers });
  } catch {
    return Response.json({ closed: false }, { status: 503, headers });
  }
}
