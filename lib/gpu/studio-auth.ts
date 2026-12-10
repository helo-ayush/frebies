/**
 * Shared-secret header every request to our own ModelScope GPU studios carries.
 *
 * The studios' public app domains (*.ms.fun) are reachable without ModelScope's API token, so each studio
 * checks this header itself (constant-time compare against its own FREBIES_STUDIO_KEY secret) and rejects
 * anything without it. Set MODELSCOPE_STUDIO_KEY on the worker to the same value. While it is unset the
 * header is simply not sent, so the worker keeps working against studios that do not check it yet.
 */
export const STUDIO_KEY_HEADER = "x-frebies-studio-key";

export function studioAuthHeaders(): Record<string, string> {
  const key = String(process.env.MODELSCOPE_STUDIO_KEY || "").trim();
  return key ? { [STUDIO_KEY_HEADER]: key } : {};
}
