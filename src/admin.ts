/**
 * Admin Telegram user gating for live-stats commands.
 */

export function parseAdminUserId(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new Error(
      `ADMIN_USER_ID must be a numeric Telegram user id, got: ${JSON.stringify(value)}`,
    );
  }
  return value;
}

export function isAdminUser(
  fromUserId: number | string | undefined,
  adminUserId: string | undefined,
): boolean {
  if (!adminUserId || fromUserId === undefined || fromUserId === null) return false;
  return String(fromUserId) === adminUserId;
}

export const ADMIN_HELP_TEXT =
  "Admin commands (only your Telegram user id):\n" +
  "/start — bot status + today's open/settled signals, pips, +/−\n" +
  "/stats or /statistika — same live day snapshot (no wait for 22:00)\n" +
  "/settle_today — settle today and post the VIP report now\n" +
  "/help — this list\n" +
  "/ping — liveness check";
