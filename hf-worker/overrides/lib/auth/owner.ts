export function toSafeOwnerSegment(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "guest_anonymous";
}
