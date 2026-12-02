import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inferMimeType } from "../ai/doc-parser.js";

/**
 * Wazzup24 API v3 adapter for both Telegram (UZ/RU clients) and WhatsApp (KG warehouse & drivers).
 */
export function normalizeWazzupWebhook(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const events = [];

  for (const m of messages) {
    // Ignore outbound echo messages from UDirect itself
    if (m.isEcho === true) continue;

    const chatType = String(m.chatType || "").toLowerCase();
    const channel =
      chatType === "whatsapp"
        ? "whatsapp"
        : chatType === "telegram"
          ? "telegram"
          : chatType || "telegram";

    const attachments = [];
    if (m.contentUri) {
      const guessedName = extractFilenameFromUrl(m.contentUri, m.type || "file");
      attachments.push({
        filename: guessedName,
        mimeType: inferMimeType(guessedName),
        url: m.contentUri,
      });
    }

    events.push({
      external_id: String(m.messageId || `wz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
      channel,
      channel_id: m.channelId || null,
      chat_id: String(m.chatId || ""),
      sender_name: m.contact?.name || m.authorName || null,
      sender_phone: m.contact?.phone || (chatType === "whatsapp" ? m.chatId : null),
      direction: "inbound",
      text: String(m.text || "").trim(),
      attachments,
      raw: m,
    });
  }

  return events;
}

function extractFilenameFromUrl(rawUrl, fallbackType = "file") {
  try {
    const u = new URL(rawUrl);
    const base = path.basename(u.pathname);
    if (base && base.includes(".")) return decodeURIComponent(base);
  } catch {
    // fallback below
  }
  const ext = fallbackType === "image" ? ".jpg" : fallbackType === "document" ? ".pdf" : ".bin";
  return `wazzup_${Date.now()}${ext}`;
}

export class WazzupClient {
  constructor({ apiKey = process.env.WAZZUP_API_KEY || "", fetchImpl = fetch } = {}) {
    this.apiKey = apiKey.trim();
    this.fetchImpl = fetchImpl;
  }

  get isConfigured() {
    return Boolean(this.apiKey && this.apiKey !== "YOUR_WAZZUP_API_KEY");
  }

  async downloadAttachment(url, filename) {
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new Error(`Failed to download Wazzup media (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    const tmpDir = path.join(os.tmpdir(), "udirect-media");
    fs.mkdirSync(tmpDir, { recursive: true });
    const localPath = path.join(tmpDir, `${Date.now()}_${path.basename(filename || "file.bin")}`);
    fs.writeFileSync(localPath, buf);
    return { localPath, buffer: buf };
  }

  async sendMessage({ channelId, chatType, chatId, text }) {
    if (!this.isConfigured) {
      throw new Error("WAZZUP_API_KEY is not configured");
    }
    const res = await this.fetchImpl("https://api.wazzup24.com/v3/message", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        channelId,
        chatType,
        chatId: String(chatId),
        text,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Wazzup API ${res.status}: ${JSON.stringify(data)}`);
    }
    return data;
  }
}
