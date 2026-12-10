/**
 * Admin owners: Clerk user ids listed in ADMIN_USER_IDS (comma separated, with or without the "user:" prefix).
 * Admin-only actions: force-redeploying a GPU studio, forced wakes, and reading detailed studio diagnostics.
 */
const parseAdmins = (): Set<string> =>
  new Set(
    String(process.env.ADMIN_USER_IDS || "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => (id.startsWith("user:") ? id : `user:${id}`)),
  );

let cached: { raw: string; ids: Set<string> } | null = null;

export function isAdminOwner(ownerId: string | null | undefined): boolean {
  if (!ownerId || !ownerId.startsWith("user:")) return false;
  const raw = String(process.env.ADMIN_USER_IDS || "");
  if (!cached || cached.raw !== raw) cached = { raw, ids: parseAdmins() };
  return cached.ids.has(ownerId);
}
