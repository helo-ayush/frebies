import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { AUTH_ROUTES, hasClerkServerConfig } from "@/lib/auth/clerk-config";

/**
 * Who owns a server request: always a signed-in Clerk user, as `user:<clerkUserId>`. There are no guest
 * owners (no guest cookie, no `guest:anonymous`): anything without a Clerk sign-in has no owner.
 */
export type OwnerContext = {
  ownerId: string;
  userId: string;
  safeKeySegment: string;
};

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

/** The signed-in Clerk user of a server request, or null (Clerk not configured, or not signed in). */
export async function resolveRequestOwnerAsync(
  _request?: NextRequest | Request | null,
): Promise<OwnerContext | null> {
  if (!hasClerkServerConfig()) return null;
  try {
    const session = await auth();
    if (session?.userId) {
      const ownerId = `user:${session.userId}`;
      if (!isUserOwner(ownerId)) return null;
      return { ownerId, userId: session.userId, safeKeySegment: toSafeOwnerSegment(ownerId) };
    }
  } catch {
    // No auth context: not signed in.
  }
  return null;
}

/** Requires a signed-in Clerk user (restricted tools and generation endpoints); null when there is none. */
export async function requireAuthenticatedOwner(
  request?: NextRequest | Request | null,
): Promise<OwnerContext | null> {
  return resolveRequestOwnerAsync(request);
}

export function authRequiredResponse(
  message = "Please sign in to use this tool and access your private generation history.",
) {
  return NextResponse.json(
    {
      error: message,
      code: "AUTH_REQUIRED",
      signInUrl: AUTH_ROUTES.signIn,
    },
    { status: 401 },
  );
}
