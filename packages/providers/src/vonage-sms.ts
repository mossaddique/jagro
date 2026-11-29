import { loadEnv, getVonageAuthHeader } from "./vonage.ts";

export function vonageSmsStatus(opts: { hosted?: boolean; demo?: boolean; offline?: boolean } = {}): { enabled: boolean; reason: string } {
  loadEnv();
  if (opts.offline || process.env.JAGRO_OFFLINE === "1") {
    return { enabled: false, reason: "Offline mode is active." };
  }
  if (opts.demo || process.env.JAGRO_DEMO === "1") {
    return { enabled: false, reason: "Demo mode is active (read-only)." };
  }
  const key = process.env.VONAGE_API_KEY;
  const secret = process.env.VONAGE_API_SECRET;
  const from = process.env.VONAGE_SMS_FROM;
  if (!key || !secret || !from) {
    return { enabled: false, reason: "VONAGE_API_KEY, VONAGE_API_SECRET, or VONAGE_SMS_FROM is missing." };
  }
  return { enabled: true, reason: "Vonage SMS is enabled." };
}

export async function sendSms(to: string, text: string, cfg?: { baseUrl?: string }): Promise<void> {
  const status = vonageSmsStatus();
  if (!status.enabled) {
    throw new Error(`Vonage SMS is disabled: ${status.reason}`);
  }
  
  const baseUrl = cfg?.baseUrl || process.env.VONAGE_MESSAGES_URL || "https://api.nexmo.com/v1/messages";
  const authHeader = getVonageAuthHeader();
  const from = process.env.VONAGE_SMS_FROM!;
  
  let res: Response;
  try {
    res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept": "application/json",
        "authorization": authHeader,
      },
      body: JSON.stringify({
        message_type: "text",
        text,
        to,
        from,
        channel: "sms"
      })
    });
  } catch (err) {
    throw new Error(`Failed to connect to Vonage Messages API: ${(err as Error).message}`);
  }
  
  if (!res.ok) {
    const errorText = await res.text().catch(() => "");
    if (res.status === 401) {
      throw new Error("Vonage SMS failed: 401 Unauthorized. Check your API credentials.");
    }
    throw new Error(`Vonage SMS failed with status ${res.status}: ${errorText}`);
  }
}
