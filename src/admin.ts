/**
 * Admin Telegram user gating for live-stats commands.
 * ADMIN_USER_ID may be a single id or a comma/space-separated list.
 */

export function parseAdminUserIds(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  const parts = value.split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      throw new Error(
        `ADMIN_USER_ID must be numeric Telegram user id(s), got: ${JSON.stringify(part)}`,
      );
    }
  }
  return [...new Set(parts)];
}

/** @deprecated Prefer parseAdminUserIds — kept for single-id call sites/tests. */
export function parseAdminUserId(raw: string | undefined): string | undefined {
  const ids = parseAdminUserIds(raw);
  return ids[0];
}

export function isAdminUser(
  fromUserId: number | string | undefined,
  adminUserIds: string | string[] | undefined,
): boolean {
  if (fromUserId === undefined || fromUserId === null) return false;
  const ids = Array.isArray(adminUserIds)
    ? adminUserIds
    : adminUserIds
      ? [adminUserIds]
      : [];
  if (ids.length === 0) return false;
  const needle = String(fromUserId);
  return ids.includes(needle);
}

export const ADMIN_HELP_TEXT =
  "Admin commands (only your Telegram user id):\n" +
  "/start — bot status + rich day report preview (deposit %)\n" +
  "/stats or /statistika — same rich preview as the daily DM report\n" +
  "/settle_today — settle today and DM the report now\n" +
  "/help — this list\n" +
  "/ping — liveness check\n" +
  "\nReports and alerts go only to the report DM — never to the VIP channel.";
