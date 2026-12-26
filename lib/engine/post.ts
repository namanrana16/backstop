const MESSAGE_TIMEOUT_MS = 10_000;

/** Sends one text to a message address, in the shape Slack takes. Returns what went wrong, or null. */
export async function post(address: string, text: string): Promise<string | null> {
  try {
    const response = await fetch(address, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      redirect: 'manual',
      signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok ? null : `Answered ${response.status}`;
  } catch (error) {
    return (error as Error).name === 'TimeoutError' ? 'No answer within 10 seconds' : 'Could not be reached';
  }
}

export interface Recipient {
  token: string;
  practice: boolean;
  alert_url: string | null;
  workspace: string;
}

/** Her link is the only key to the page, and a channel has many readers. So a message says where to look, and gives no link. */
export const signed = ({ workspace }: Recipient, text: string) => `Backstop, ${workspace}: ${text}`;

/** A practice store has its own inbox, on the Practice panel. */
export const addressOf = ({ token, practice, alert_url }: Recipient, publicUrl: string) =>
  practice ? `${publicUrl}/practice/inbox/${token}` : alert_url!;
