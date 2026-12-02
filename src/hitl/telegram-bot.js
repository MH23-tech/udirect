/**
 * Private Human-in-the-Loop (HITL) Telegram Control Bot for UDirect's logistician & founder.
 * Zero external dependencies — uses native Node.js 22 fetch + long polling (works locally with no public URL).
 */
export class TelegramHITLBot {
  constructor({
    token = process.env.TELEGRAM_BOT_TOKEN || "",
    adminChatIds = process.env.TELEGRAM_ADMIN_CHAT_IDS || "",
    orchestrator,
    repo,
    fetchImpl = fetch,
  }) {
    this.token = token.trim();
    this.adminIds = new Set(
      String(adminChatIds)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    this.orchestrator = orchestrator;
    this.repo = repo;
    this.fetchImpl = fetchImpl;
    this.offset = 0;
    this.running = false;
  }

  get isConfigured() {
    return Boolean(this.token && this.token !== "YOUR_TELEGRAM_BOT_TOKEN");
  }

  async api(method, body = {}) {
    if (!this.isConfigured) return null;
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(`Telegram API ${method} failed: ${JSON.stringify(data)}`);
    }
    return data.result;
  }

  formatApprovalCard(approval) {
    const pct = Math.round((approval.confidence || 0) * 100);
    const lines = [
      `📦 *${escapeMd(approval.title)}*`,
      `Channel: \`${approval.source_channel || "unknown"}\` • Match: *${pct}%*`,
      "",
      `📝 ${escapeMd(approval.summary)}`,
    ];

    if (approval.warnings?.length) {
      lines.push("", "⚠️ *Warnings:*");
      for (const w of approval.warnings) {
        lines.push(`• ${escapeMd(w)}`);
      }
    }

    if (approval.draft_reply_text) {
      lines.push("", `💬 *Draft reply:*\n_${escapeMd(approval.draft_reply_text)}_`);
    }

    const buttons = [
      [
        { text: "✅ Approve", callback_data: `approve:${approval.id}` },
        { text: "❌ Reject", callback_data: `reject:${approval.id}` },
      ],
    ];

    if (approval.candidate_orders?.length > 1) {
      buttons.push(
        approval.candidate_orders.slice(0, 3).map((c) => ({
          text: `↪ ${c.order_code}`,
          callback_data: `reassign:${approval.id}:${c.order_id}`,
        }))
      );
    }

    return {
      text: lines.join("\n"),
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: buttons },
    };
  }

  async notifyApproval(approval) {
    if (!this.isConfigured || this.adminIds.size === 0) return;
    const card = this.formatApprovalCard(approval);
    for (const chatId of this.adminIds) {
      try {
        const sent = await this.api("sendMessage", { chat_id: chatId, ...card });
        if (sent?.message_id) {
          this.repo.updateApproval(approval.id, { telegram_message_id: String(sent.message_id) });
        }
      } catch (err) {
        console.error(`[TelegramHITLBot] Failed to notify chat ${chatId}:`, err.message);
      }
    }
  }

  async handleUpdate(update) {
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message?.chat?.id || "");
      if (this.adminIds.size > 0 && !this.adminIds.has(chatId)) return;

      const [cmd, idStr, extra] = String(cb.data || "").split(":");
      const actionId = Number(idStr);
      const reviewer = cb.from?.username ? `@${cb.from.username}` : cb.from?.first_name || "logistician";

      if (cmd === "approve") {
        const updated = await this.orchestrator.approveAction(actionId, { reviewedBy: reviewer });
        await this.api("answerCallbackQuery", { callback_query_id: cb.id, text: "Approved & executed!" });
        await this.api("sendMessage", {
          chat_id: chatId,
          text: `✅ Executed #${actionId} (${updated.order_code || "order"}).`,
        });
      } else if (cmd === "reject") {
        this.orchestrator.rejectAction(actionId, { reviewedBy: reviewer });
        await this.api("answerCallbackQuery", { callback_query_id: cb.id, text: "Rejected." });
        await this.api("sendMessage", { chat_id: chatId, text: `❌ Rejected #${actionId}.` });
      } else if (cmd === "reassign" && extra) {
        const updated = this.repo.updateApproval(actionId, { order_id: Number(extra) });
        await this.api("answerCallbackQuery", {
          callback_query_id: cb.id,
          text: `Reassigned to ${updated.order_code}`,
        });
        await this.notifyApproval(updated);
      }
      return;
    }

    const msg = update.message;
    if (!msg) return;
    const chatId = String(msg.chat?.id || "");
    if (this.adminIds.size > 0 && !this.adminIds.has(chatId)) {
      await this.api("sendMessage", {
        chat_id: chatId,
        text: `Unauthorized chat (${chatId}). Add this ID to TELEGRAM_ADMIN_CHAT_IDS in .env.`,
      });
      return;
    }

    const text = String(msg.text || msg.caption || "").trim();

    if (text === "/orders") {
      const orders = this.repo.listOrders({ limit: 15 });
      const summary = orders.length
        ? orders
            .map((o) => {
              const verified = (o.documents || []).filter((d) => d.status === "verified").length;
              return `• *${o.order_code}* — ${o.status_name} (${verified}/5 docs)`;
            })
            .join("\n")
        : "No active orders yet.";
      await this.api("sendMessage", { chat_id: chatId, text: summary, parse_mode: "Markdown" });
      return;
    }

    if (text === "/pending") {
      const pending = this.repo.listApprovals({ status: "pending", limit: 10 });
      if (!pending.length) {
        await this.api("sendMessage", { chat_id: chatId, text: "All clear — no pending approvals." });
        return;
      }
      for (const p of pending) {
        await this.api("sendMessage", { chat_id: chatId, ...this.formatApprovalCard(p) });
      }
      return;
    }

    // Any other message or forwarded document acts as an instant "AI Inbox"
    if (text || msg.document || msg.photo) {
      const attachments = [];
      if (msg.document) {
        attachments.push({
          filename: msg.document.file_name || "telegram_doc.pdf",
          mimeType: msg.document.mime_type || "application/pdf",
        });
      } else if (msg.photo?.length) {
        attachments.push({
          filename: `telegram_photo_${msg.message_id}.jpg`,
          mimeType: "image/jpeg",
        });
      }

      await this.orchestrator.ingestEvent({
        external_id: `tg_inbox_${msg.message_id}`,
        channel: "hitl_inbox",
        chat_id: chatId,
        sender_name: msg.from?.first_name || "Logistician",
        text,
        attachments,
      });
    }
  }

  startPolling() {
    if (!this.isConfigured || this.running) return;
    this.running = true;
    const loop = async () => {
      while (this.running) {
        try {
          const updates = await this.api("getUpdates", {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ["message", "callback_query"],
          });
          for (const u of updates || []) {
            this.offset = u.update_id + 1;
            await this.handleUpdate(u);
          }
        } catch (err) {
          console.error("[TelegramHITLBot] Poll error:", err.message);
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    loop();
  }

  stop() {
    this.running = false;
  }
}

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}
