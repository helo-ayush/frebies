import { NextRequest } from "next/server";
import { authRequiredResponse, requireAuthenticatedOwner } from "@/lib/auth/owner";
import { proxyToHfWorker } from "@/lib/worker/hf-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

/** Changes the words of some lines of a finished dub; the worker voices just those lines again. */
export async function POST(request: NextRequest, context: RouteContext) {
  const owner = await requireAuthenticatedOwner(request);
  if (!owner) return authRequiredResponse();
  const { id } = await context.params;
  return proxyToHfWorker(request, {
    path: `/api/video/dub/jobs/${encodeURIComponent(id)}/lines`,
    ownerId: owner.ownerId,
    isAuthenticated: true,
    timeoutMs: 45_000,
  });
}
