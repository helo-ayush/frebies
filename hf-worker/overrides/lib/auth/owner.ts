// Worker copy of lib/auth/owner.ts: only what the worker's code uses, without Next.js or Clerk's Next SDK.
// Owners are always signed-in users ("user:<clerkUserId>"); there are no guest owners.

const USER_OWNER_RE = /^user:[A-Za-z0-9_-]{3,128}$/;

/** True for an owner id of the only kind that exists: `user:<clerkUserId>`. */
export function isUserOwner(ownerId: string | null | undefined): ownerId is string {
  return typeof ownerId === "string" && USER_OWNER_RE.test(ownerId);
}

/**
 * The storage path segment of an owner ("user:abc" -> "user_abc"). Throws for anything that is not a
 * signed-in user's owner id, so files can never land under a shared or made-up owner.
 */
export function toSafeOwnerSegment(ownerId: string): string {
  if (!isUserOwner(ownerId)) throw new Error("Only signed-in owners (user:<id>) have storage.");
  return ownerId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
}
