import { ReplitConnectors } from "@replit/connectors-sdk";
import { renderProcessLetter } from "./processReport";

export interface MailBinding { recipient: string; connection_id: string }
export class GmailLabMail {
  constructor(private sdk = new ReplitConnectors()) {}

  async profile(connectionId?: string): Promise<string> {
    const response = await this.sdk.proxy("google-mail", "/gmail/v1/users/me/profile",
      { method: "GET", connectionId });
    if (!response.ok) throw new Error(`LAB_GMAIL_PROFILE_${response.status}`);
    const value = await response.json();
    if (typeof value.emailAddress !== "string" || !/^[^\s<>@]+@[^\s<>@]+$/.test(value.emailAddress)) {
      throw new Error("LAB_GMAIL_PROFILE_INVALID");
    }
    return value.emailAddress.toLowerCase();
  }

  async bindingFor(email: string): Promise<MailBinding> {
    const connections = await this.sdk.listConnections({ connector_names: "google-mail" });
    for (const connection of connections) {
      if (await this.profile(connection.id) === email.toLowerCase()) {
        return { recipient: email.toLowerCase(), connection_id: connection.id };
      }
    }
    throw new Error("LAB_GMAIL_OWNER_MISMATCH");
  }

  async verify(binding: MailBinding) {
    if (await this.profile(binding.connection_id) !== binding.recipient.toLowerCase()) {
      throw new Error("LAB_GMAIL_ACCOUNT_CHANGED");
    }
  }

  async sent(binding: MailBinding, messageId: string, providerId?: string | null): Promise<string | null> {
    if (!/^[a-f0-9]+@talkhint-lab\.invalid$/.test(messageId)) throw new Error("LAB_BAD_MESSAGE_ID");
    await this.verify(binding);
    // The tested Gmail transport rewrote our RFC Message-ID. An acknowledged
    // Gmail ID is stronger evidence than a search index or a custom header.
    if (providerId) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(providerId)) throw new Error("LAB_BAD_PROVIDER_ID");
      const response = await this.sdk.proxy("google-mail",
        `/gmail/v1/users/me/messages/${encodeURIComponent(providerId)}?format=metadata&fields=id,labelIds,payload%2Fheaders`,
        { method: "GET", connectionId: binding.connection_id });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`LAB_GMAIL_LOOKUP_${response.status}`);
      const value = await response.json();
      const to = value.payload?.headers?.find((h: any) => String(h.name).toLowerCase() === "to")?.value;
      return value.id === providerId && value.labelIds?.includes("SENT") &&
        typeof to === "string" && to.trim().toLowerCase() === binding.recipient.toLowerCase() ? providerId : null;
    }
    const q = encodeURIComponent(`in:sent rfc822msgid:${messageId}`);
    const response = await this.sdk.proxy("google-mail", `/gmail/v1/users/me/messages?q=${q}&maxResults=2`,
      { method: "GET", connectionId: binding.connection_id });
    if (!response.ok) throw new Error(`LAB_GMAIL_LOOKUP_${response.status}`);
    const data = await response.json();
    return data.messages?.[0]?.id ?? null;
  }

  async send(binding: MailBinding, messageId: string, report: any, canSend?: () => Promise<boolean>): Promise<string> {
    const letter = renderProcessLetter(report);
    return this.sendNotice(binding, messageId, letter.subject, letter.body, canSend);
  }

  /** Only the owner's own SENT reply to this exact known message may approve.
   * A forged inbound From header, another thread or quoted "да" has no authority. */
  async ownerDecision(binding: MailBinding, gmailId: string): Promise<{ approved: boolean; reference: string } | null> {
    return this.readVerifiedReply(binding, gmailId, text =>
      /^(да|нет)[.!]?$/.test(text) ? { approved: /^да/.test(text) } : null);
  }

  async ownerBudgetReply(binding: MailBinding, gmailId: string): Promise<{ dollars: number; reference: string; sentAt: string } | null> {
    return this.readVerifiedReply(binding, gmailId, (text, message) => {
      const answer = parseBudgetReply(text), sentAt = Number(message.internalDate);
      if (!answer || !Number.isSafeInteger(sentAt) || sentAt < 0 || !Number.isFinite(new Date(sentAt).getTime())) return null;
      return { ...answer, sentAt: new Date(sentAt).toISOString() };
    });
  }

  private async readVerifiedReply<T extends object>(binding: MailBinding, gmailId: string,
    parse: (text: string, message: any) => T | null): Promise<(T & { reference: string }) | null> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(gmailId)) throw Error("LAB_BAD_PROVIDER_ID");
    await this.verify(binding);
    const original = await this.sdk.proxy("google-mail",
      `/gmail/v1/users/me/messages/${encodeURIComponent(gmailId)}?format=metadata`,
      { method: "GET", connectionId: binding.connection_id });
    if (!original.ok) throw Error("OWNER_REPLY_ORIGINAL_UNAVAILABLE");
    const sent: any = await original.json();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sent.threadId ?? "")) throw Error("OWNER_REPLY_THREAD_INVALID");
    const rfcId = singleMailHeader(sent.payload?.headers, "message-id");
    if (!rfcId) throw Error("OWNER_REPLY_MESSAGE_ID_MISSING");
    const response = await this.sdk.proxy("google-mail",
      `/gmail/v1/users/me/threads/${encodeURIComponent(sent.threadId)}?format=full`,
      { method: "GET", connectionId: binding.connection_id });
    if (!response.ok) throw Error("OWNER_REPLY_UNAVAILABLE");
    const thread: any = await response.json();
    for (const message of (thread.messages ?? []).slice().reverse()) {
      const own = verifiedReplyText(message, sent, binding.recipient, rfcId);
      const answer = own === null ? null : parse(own, message);
      if (answer) return { ...answer, reference: `gmail:${message.id}:reply-to:${gmailId}` };
    }
    return null;
  }

  async sendNotice(binding: MailBinding, messageId: string, subject: string, body: string,
    canSend?: () => Promise<boolean>): Promise<string> {
    await this.verify(binding);
    if (canSend && !await canSend()) throw new Error("LAB_MAIL_PAUSED");
    const response = await this.sdk.proxy("google-mail", "/gmail/v1/users/me/messages/send", {
      connectionId: binding.connection_id, method: "POST",
      body: { raw: encodeTextLetter(binding.recipient, messageId, subject, body) },
    });
    if (!response.ok) throw new Error(`LAB_GMAIL_SEND_${response.status}`);
    const data = await response.json();
    if (typeof data.id !== "string") throw new Error("LAB_GMAIL_SEND_RESPONSE_UNKNOWN");
    return data.id;
  }
}

function singleMailHeader(headers: any, key: string): string | null {
  const values = Array.isArray(headers) ? headers.filter(h => String(h?.name).toLowerCase() === key) : [];
  return values.length === 1 && typeof values[0].value === "string" ? values[0].value : null;
}
function plainReply(part: any): string | null {
  if (part?.mimeType === "text/plain" && typeof part.body?.data === "string" && part.body.data.length < 180000)
    return Buffer.from(part.body.data, "base64url").toString("utf8");
  if (part?.mimeType === "multipart/alternative" || part?.mimeType === "multipart/mixed") {
    for (const p of (part.parts ?? []).slice(0, 20)) { const text = plainReply(p); if (text !== null) return text; }
  }
  return null;
}
export function verifiedReply(message: any, sent: any, recipient: string, rfcId: string) {
  const own = verifiedReplyText(message, sent, recipient, rfcId);
  if (own === null || !/^(да|нет)[.!]?$/.test(own)) return null;
  return { approved: /^да/.test(own) };
}

export function parseBudgetReply(text: string): { dollars: number } | null {
  const match = /^(?:да\s+)?(?:\+\s*|добавь\s+)(10|20)[.!]?$/.exec(text.trim().toLowerCase());
  return match ? { dollars: Number(match[1]) } : null;
}

export function verifiedReplyText(message: any, sent: any, recipient: string, rfcId: string) {
  if (message?.id === sent.id || message?.threadId !== sent.threadId ||
      !message?.labelIds?.includes("SENT") || !(Number(message.internalDate) > Number(sent.internalDate))) return null;
  const from = singleMailHeader(message.payload?.headers, "from");
  const address = from?.match(/<([^<>]+)>$/)?.[1] ?? from;
  if (address?.toLowerCase().trim() !== recipient.toLowerCase() ||
      singleMailHeader(message.payload?.headers, "in-reply-to")?.trim() !== rfcId.trim()) return null;
  const text = plainReply(message.payload);
  if (text === null) return null;
  const own = text.replace(/^\s*>.*$/gm, "")
    .split(/\n(?:On .{1,300}wrote:|.{1,300}написал[аи]?:|--\s*$)/im)[0].trim().toLowerCase();
  return own;
}

export function encodeLetter(recipient: string, messageId: string, report: any) {
  const rendered = renderProcessLetter(report);
  return encodeTextLetter(recipient, messageId, rendered.subject, rendered.body);
}

function encodeTextLetter(recipient: string, messageId: string, title: string, body: string) {
  if (!/^[^\s\r\n<>@]+@[^\s\r\n<>@]+$/.test(recipient) || !/^[a-f0-9]+@talkhint-lab\.invalid$/.test(messageId)) {
    throw new Error("LAB_BAD_MAIL_HEADER");
  }
  const safe = (v: unknown) => String(v || "неизвестно").replace(/[\r\n]/g, " ").slice(0, 220);
  const subject = safe(title);
  const encodedBody = Buffer.from(body).toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
  // RFC2047 words are folded to remain below header line limits.
  const words = Array.from(subject).reduce((a, c) => {
    if (Buffer.byteLength(a[a.length - 1] + c) > 36) a.push(c); else a[a.length - 1] += c;
    return a;
  }, [""]).map(s => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`).join("\r\n ");
  return Buffer.from([
    `From: ${recipient}`, `To: ${recipient}`, `Message-ID: <${messageId}>`,
    `Subject: ${words}`, `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", encodedBody, "",
  ].join("\r\n")).toString("base64url");
}
