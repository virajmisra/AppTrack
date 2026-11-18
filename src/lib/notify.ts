import "server-only";
import type { PostingNotification } from "./feed-alerts";

/** Push notifications to the owner's phone, through ntfy (https://ntfy.sh).
 *
 * ntfy was chosen because it needs no account, no OAuth app and no stored refresh token — the same
 * reason the app has no Gmail credentials of its own. Publishing is one JSON POST, and the free
 * iOS and Android apps subscribe to a topic by name.
 *
 * **The topic name is the secret.** Anyone who knows it can read and publish to it on the public
 * server, so `NTFY_TOPIC` should be long and random (`openssl rand -hex 16`), and it lives in the
 * environment rather than in this repository. Set `NTFY_SERVER` to point at a self-hosted server
 * instead, and `NTFY_TOKEN` if that server requires an access token.
 *
 * Unset `NTFY_TOPIC` disables sending outright, which keeps local development and any deployment
 * that has not opted in silent. */
export function isNotifyConfigured(): boolean {
  return Boolean(process.env.NTFY_TOPIC?.trim());
}

export async function sendNotifications(notifications: PostingNotification[]): Promise<number> {
  const topic = process.env.NTFY_TOPIC?.trim();
  if (!topic || notifications.length === 0) return 0;

  const server = (process.env.NTFY_SERVER?.trim() || "https://ntfy.sh").replace(/\/+$/, "");
  const token = process.env.NTFY_TOKEN?.trim();

  let sent = 0;
  // In order and one at a time, so the phone shows them in the order `selectAlerts` ranked them.
  for (const notification of notifications) {
    const res = await fetch(server, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ topic, ...notification }),
    });
    if (!res.ok) {
      throw new Error(`ntfy publish failed: ${res.status} ${res.statusText}`);
    }
    sent++;
  }
  return sent;
}
