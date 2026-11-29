import { randomBytes } from "node:crypto";
import { getVonageAuthHeader, loadEnv } from "./vonage.ts";

export type MessageChannel = "sms" | "whatsapp";

export type SendHomeownerMessageOptions = {
  channel: MessageChannel;
  to: string;
  text: string;
  from?: string;
  baseUrl?: string;
  offline?: boolean;
};

export type SendHomeownerMessageResult = {
  ok: boolean;
  provider: "vonage" | "mock";
  messageUuid?: string;
  error?: string;
  text?: string;
  message?: string;
};

export type MockOutboxMessage = {
  channel: MessageChannel;
  to: string;
  text: string;
  timestamp: string;
  messageUuid: string;
};

export const mockOutbox: MockOutboxMessage[] = [];

export function clearMockOutbox(): void {
  mockOutbox.length = 0;
}

export function homeownerMessagingStatus(opts: { offline?: boolean } = {}): {
  enabled: boolean;
  provider: "vonage" | "mock";
  reason: string;
} {
  loadEnv();
  if (opts.offline || process.env.JAGRO_OFFLINE === "1") {
    return { enabled: false, provider: "mock", reason: "Offline mode is active." };
  }
  if (process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING !== "1") {
    return {
      enabled: false,
      provider: "mock",
      reason: "Homeowner messaging is not enabled (JAGRO_ENABLE_HOMEOWNER_MESSAGING is not 1).",
    };
  }
  const key = process.env.VONAGE_API_KEY;
  const secret = process.env.VONAGE_API_SECRET;
  if (!key || !secret) {
    return {
      enabled: false,
      provider: "mock",
      reason: "VONAGE_API_KEY or VONAGE_API_SECRET is missing.",
    };
  }
  return { enabled: true, provider: "vonage", reason: "Vonage Messages API is active." };
}

export async function sendHomeownerMessage(
  opts: SendHomeownerMessageOptions,
): Promise<SendHomeownerMessageResult> {
  const status = homeownerMessagingStatus({ offline: opts.offline });

  if (status.provider === "mock" || !status.enabled) {
    const messageUuid = `mock-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const outboxEntry: MockOutboxMessage = {
      channel: opts.channel,
      to: opts.to,
      text: opts.text,
      timestamp: new Date().toISOString(),
      messageUuid,
    };
    mockOutbox.push(outboxEntry);
    return {
      ok: true,
      provider: "mock",
      messageUuid,
      text: opts.text,
      message: opts.text,
    };
  }

  const baseUrl =
    opts.baseUrl || process.env.VONAGE_MESSAGES_URL || "https://api.nexmo.com/v1/messages";
  const authHeader = getVonageAuthHeader();
  const from =
    opts.from ||
    (opts.channel === "sms"
      ? process.env.VONAGE_SMS_FROM || "Jagro"
      : process.env.VONAGE_WHATSAPP_FROM || "Jagro");

  const payload = {
    message_type: "text",
    text: opts.text,
    to: opts.to,
    from,
    channel: opts.channel,
  };

  let res: Response;
  try {
    res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: authHeader,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return {
      ok: false,
      provider: "vonage",
      error: `Failed to connect to Vonage Messages API: ${(err as Error).message}`,
      text: opts.text,
    };
  }

  if (!res.ok) {
    const errorText = await res.text().catch(() => "");
    return {
      ok: false,
      provider: "vonage",
      error: `Vonage Messages API failed with status ${res.status}: ${errorText}`,
      text: opts.text,
    };
  }

  const data = (await res.json().catch(() => ({}))) as {
    message_uuid?: string;
    messageUuid?: string;
  };
  const messageUuid = data.message_uuid || data.messageUuid;
  return {
    ok: true,
    provider: "vonage",
    messageUuid,
    text: opts.text,
    message: opts.text,
  };
}
