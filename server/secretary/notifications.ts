import apn from "@parse/node-apn";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { deviceTokens } from "@shared/schema";
import { normalizePem } from "../pushChannels/iosPushChannel";
import { sendPushToUser } from "../pushService";

// A VoIP Services certificate cannot send an ordinary alert push, and a
// secretary report must never be disguised as an incoming call. Provision a
// separate Apple Push Notification Service certificate for the app topic.
let providers: Partial<Record<"sandbox" | "production", apn.Provider>> = {};

function providerFor(environment: string): apn.Provider | null {
  const cert = normalizePem(process.env.APNS_ALERT_CERT_PEM);
  const key = normalizePem(process.env.APNS_ALERT_KEY_PEM);
  if (!cert || !key) return null;
  const sandbox = ["sandbox", "dev", "development"].includes(environment.toLowerCase());
  const name = sandbox ? "sandbox" : "production";
  return providers[name] ??= new apn.Provider({
    cert: Buffer.from(cert),
    key: Buffer.from(key),
    production: !sandbox,
  });
}

export async function notifySecretaryResult(userId: string, taskId: string, incoming = false,
  menu?: { body: string; url: string }): Promise<void> {
  if (!incoming && !menu) {
    try { await (await import("../chat/results")).syncChatSecretaryResults(taskId); }
    catch { console.warn("[Chat] saved Secretary result delivery unavailable; will reconcile on next chat read"); }
  }
  const tokens = await db.select().from(deviceTokens).where(and(
    eq(deviceTokens.userId, userId),
    eq(deviceTokens.platform, "ios_alert"),
    eq(deviceTokens.isActive, true),
  ));
  const errors: string[] = [];
  let sent = 0;
  for (const token of tokens) {
    const provider = providerFor(token.environment ?? "production");
    if (!provider) {
      errors.push("Ordinary APNs alert certificate not configured");
      continue;
    }
    const notification = new apn.Notification();
    notification.topic = token.bundleId || process.env.APNS_BUNDLE_ID || "app.talkhint";
    notification.pushType = "alert";
    notification.priority = 10;
    notification.expiry = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    notification.alert = {
      title: "TalkHint Secretary",
      body: menu?.body ?? (incoming ? "An incoming request needs your review. No appointment is confirmed." : "Your call report is ready. Open TalkHint to read it."),
    };
    notification.payload = menu ? { type: "secretary_result", taskId, menuUrl: menu.url } :
      incoming ? { type: "incoming_secretary_request", requestId: taskId } : { type: "secretary_result", taskId };
    if (incoming) notification.collapseId = `incoming-${taskId}`;
    try {
      const result = await provider.send(notification, token.token);
      if (result.failed.length) {
        const reason = result.failed[0].response?.reason ?? result.failed[0].error?.message ?? "APNs rejected alert";
        if (["Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic"].includes(reason)) {
          await db.update(deviceTokens).set({ isActive: false }).where(eq(deviceTokens.id, token.id));
        }
        errors.push(reason);
      } else {
        sent++;
      }
    } catch (e: any) {
      errors.push(e?.message ?? "APNs request failed");
    }
  }
  const webSent = await sendPushToUser(userId, {
    title: "TalkHint Secretary",
    body: menu?.body ?? (incoming ? "An incoming request needs your review. No appointment is confirmed." : "Your call report is ready. Open TalkHint to read it."),
    tag: `secretary-${taskId}`,
    data: menu ? { type: "secretary_result", taskId, url: menu.url } :
      incoming ? { type: "incoming_secretary_request", requestId: taskId, url: "/incoming-secretary" } :
      { type: "secretary_result", taskId, url: `/app?secretaryTask=${encodeURIComponent(taskId)}` },
  });
  // The report is already persisted and remains visible in the app. A missing
  // standard APNs setup is surfaced as a delivery failure, never fake success.
  // The worker retains an unknown outcome without automatic replay.
  if (sent + webSent === 0) {
    throw new Error(errors.length ? errors.join("; ") : "No registered alert device or web subscription for this owner");
  }
}

export async function notifySecretaryOwnerQuestion(
  userId: string,
  taskId: string,
  questionId: string,
  questionRu: string,
): Promise<void> {
  const body = questionRu.trim().slice(0, 220) || "Катя просит уточнить ответ во время звонка.";
  const tokens = await db.select().from(deviceTokens).where(and(
    eq(deviceTokens.userId, userId),
    eq(deviceTokens.platform, "ios_alert"),
    eq(deviceTokens.isActive, true),
  ));
  for (const token of tokens) {
    const provider = providerFor(token.environment ?? "production");
    if (!provider) continue;
    const notification = new apn.Notification();
    notification.topic = token.bundleId || process.env.APNS_BUNDLE_ID || "app.talkhint";
    notification.pushType = "alert";
    notification.priority = 10;
    notification.expiry = Math.floor(Date.now() / 1000) + 120;
    notification.alert = {
      title: "Катя спрашивает",
      body,
    };
    notification.payload = {
      type: "secretary_owner_question",
      taskId,
      questionId,
    };
    notification.collapseId = `sec-q-${questionId.slice(0, 32)}`;
    try {
      const result = await provider.send(notification, token.token);
      if (result.failed.length) {
        const reason = result.failed[0].response?.reason ?? "";
        if (["Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic"].includes(reason)) {
          await db.update(deviceTokens).set({ isActive: false }).where(eq(deviceTokens.id, token.id));
        }
      }
    } catch {
      // Never fail a live call if push delivery is unavailable.
    }
  }
  await sendPushToUser(userId, {
    title: "Катя спрашивает",
    body,
    tag: `sec-q-${questionId}`,
    data: {
      type: "secretary_owner_question",
      taskId,
      questionId,
      url: `/app?secretaryTask=${encodeURIComponent(taskId)}&questionId=${encodeURIComponent(questionId)}`,
    },
  }).catch(() => {});
}