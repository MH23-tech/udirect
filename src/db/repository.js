import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { CORE_DOC_TYPES } from "../config/amocrm-schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export class UDirectRepository {
  constructor({ dbPath = ":memory:", tenantId = "udirect" } = {}) {
    this.tenantId = tenantId;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec(SCHEMA_SQL);
    this.ensureTenant(tenantId, "UDirect Logistics");
  }

  close() {
    this.db.close();
  }

  ensureTenant(id, name = id) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO tenants (id, name, amo_subdomain, amo_domain)
         VALUES (?, ?, ?, ?)`
      )
      .run(id, name, process.env.AMO_SUBDOMAIN || null, process.env.AMO_DOMAIN || "amocrm.ru");
  }

  // --- Orders ---

  upsertOrder(order) {
    const orderCode = String(order.order_code || "").trim().toUpperCase();
    if (!orderCode) throw new Error("order_code is required");
    const clientCode =
      String(order.client_code || orderCode.replace(/\d+$/, "") || "UNKNOWN")
        .trim()
        .toUpperCase();

    const existing = this.getOrderByCode(orderCode);
    if (!existing) {
      const info = this.db
        .prepare(
          `INSERT INTO orders (
            tenant_id, amo_lead_id, order_code, client_code, client_name, client_contact_id,
            client_chat_id, pipeline_id, status_id, status_name, origin_city, destination_city,
            cargo_type, china_truck_no, kg_truck_no, kg_driver_phone, driver_fee_usd, budget_usd,
            paid_usd, weight_china_kg, weight_kg_kg, volume_m3, invoice_no, contract_no,
            shipped_at, border_arrival_at, uz_arrival_at, payment_due_at, gdrive_folder_id, gdrive_folder_url
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          this.tenantId,
          order.amo_lead_id ?? null,
          orderCode,
          clientCode,
          order.client_name ?? null,
          order.client_contact_id ?? null,
          order.client_chat_id ?? null,
          order.pipeline_id ?? 8169506,
          order.status_id ?? null,
          order.status_name ?? "В работе в Китае",
          order.origin_city ?? null,
          order.destination_city ?? null,
          order.cargo_type ?? null,
          order.china_truck_no ?? null,
          order.kg_truck_no ?? null,
          order.kg_driver_phone ?? null,
          order.driver_fee_usd ?? null,
          order.budget_usd ?? null,
          order.paid_usd ?? 0,
          order.weight_china_kg ?? null,
          order.weight_kg_kg ?? null,
          order.volume_m3 ?? null,
          order.invoice_no ?? null,
          order.contract_no ?? null,
          order.shipped_at ?? null,
          order.border_arrival_at ?? null,
          order.uz_arrival_at ?? null,
          order.payment_due_at ?? null,
          order.gdrive_folder_id ?? null,
          order.gdrive_folder_url ?? null
        );
      const orderId = Number(info.lastInsertRowid);
      this.ensureDefaultDocs(orderId);
      return this.getOrderById(orderId);
    }

    const fields = [
      "amo_lead_id",
      "client_name",
      "client_contact_id",
      "client_chat_id",
      "pipeline_id",
      "status_id",
      "status_name",
      "origin_city",
      "destination_city",
      "cargo_type",
      "china_truck_no",
      "kg_truck_no",
      "kg_driver_phone",
      "driver_fee_usd",
      "budget_usd",
      "paid_usd",
      "weight_china_kg",
      "weight_kg_kg",
      "volume_m3",
      "invoice_no",
      "contract_no",
      "shipped_at",
      "border_arrival_at",
      "uz_arrival_at",
      "payment_due_at",
      "gdrive_folder_id",
      "gdrive_folder_url",
    ];
    const sets = [];
    const vals = [];
    for (const f of fields) {
      if (order[f] !== undefined) {
        sets.push(`${f} = ?`);
        vals.push(order[f]);
      }
    }
    if (sets.length > 0) {
      sets.push("updated_at = datetime('now')");
      vals.push(this.tenantId, existing.id);
      this.db
        .prepare(`UPDATE orders SET ${sets.join(", ")} WHERE tenant_id = ? AND id = ?`)
        .run(...vals);
    }
    this.ensureDefaultDocs(existing.id);
    return this.getOrderById(existing.id);
  }

  ensureDefaultDocs(orderId) {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO order_documents (tenant_id, order_id, doc_type, status)
       VALUES (?, ?, ?, 'missing')`
    );
    for (const d of CORE_DOC_TYPES) {
      stmt.run(this.tenantId, orderId, d.key);
    }
  }

  hydrateOrder(row) {
    if (!row) return null;
    const docs = this.db
      .prepare(
        `SELECT * FROM order_documents WHERE tenant_id = ? AND order_id = ? ORDER BY id ASC`
      )
      .all(this.tenantId, row.id)
      .map((d) => ({
        ...d,
        extracted: safeJsonParse(d.extracted_json, {}),
        warnings: safeJsonParse(d.warnings_json, []),
        has_china_stamp:
          d.has_china_stamp === null ? null : Boolean(d.has_china_stamp),
      }));

    const payments = this.db
      .prepare(`SELECT * FROM payments WHERE tenant_id = ? AND order_id = ? ORDER BY id DESC`)
      .all(this.tenantId, row.id);

    return { ...row, documents: docs, payments };
  }

  getOrderById(id) {
    const row = this.db
      .prepare(`SELECT * FROM orders WHERE tenant_id = ? AND id = ?`)
      .get(this.tenantId, id);
    return this.hydrateOrder(row);
  }

  getOrderByCode(orderCode) {
    const row = this.db
      .prepare(`SELECT * FROM orders WHERE tenant_id = ? AND UPPER(order_code) = UPPER(?)`)
      .get(this.tenantId, String(orderCode || "").trim());
    return this.hydrateOrder(row);
  }

  listOrders({ clientCode, statusName, limit = 100 } = {}) {
    const clauses = ["tenant_id = ?"];
    const params = [this.tenantId];
    if (clientCode) {
      clauses.push("UPPER(client_code) = UPPER(?)");
      params.push(clientCode);
    }
    if (statusName) {
      clauses.push("status_name = ?");
      params.push(statusName);
    }
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM orders WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT ?`
      )
      .all(...params);
    return rows.map((r) => this.hydrateOrder(r));
  }

  // --- Documents ---

  upsertOrderDocument(orderId, doc) {
    const docType = String(doc.doc_type || "other");
    this.db
      .prepare(
        `INSERT INTO order_documents (
          tenant_id, order_id, doc_type, status, source_channel, original_filename,
          gdrive_file_id, gdrive_url, extracted_json, has_china_stamp, warnings_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(tenant_id, order_id, doc_type) DO UPDATE SET
          status = excluded.status,
          source_channel = COALESCE(excluded.source_channel, order_documents.source_channel),
          original_filename = COALESCE(excluded.original_filename, order_documents.original_filename),
          gdrive_file_id = COALESCE(excluded.gdrive_file_id, order_documents.gdrive_file_id),
          gdrive_url = COALESCE(excluded.gdrive_url, order_documents.gdrive_url),
          extracted_json = excluded.extracted_json,
          has_china_stamp = COALESCE(excluded.has_china_stamp, order_documents.has_china_stamp),
          warnings_json = excluded.warnings_json,
          updated_at = datetime('now')`
      )
      .run(
        this.tenantId,
        orderId,
        docType,
        doc.status || "verified",
        doc.source_channel ?? null,
        doc.original_filename ?? null,
        doc.gdrive_file_id ?? null,
        doc.gdrive_url ?? null,
        JSON.stringify(doc.extracted || {}),
        doc.has_china_stamp === undefined || doc.has_china_stamp === null
          ? null
          : doc.has_china_stamp
            ? 1
            : 0,
        JSON.stringify(doc.warnings || [])
      );
    return this.getOrderById(orderId);
  }

  // --- Messages (Idempotent) ---

  recordMessage(msg) {
    const existing = this.db
      .prepare(
        `SELECT * FROM messages WHERE tenant_id = ? AND channel = ? AND external_id = ?`
      )
      .get(this.tenantId, msg.channel, msg.external_id);
    if (existing) {
      return {
        duplicate: true,
        message: {
          ...existing,
          attachments: safeJsonParse(existing.attachments_json, []),
        },
      };
    }

    const info = this.db
      .prepare(
        `INSERT INTO messages (
          tenant_id, external_id, channel, chat_id, sender_name, sender_phone,
          direction, text_raw, text_translated, attachments_json, resolved_order_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        this.tenantId,
        msg.external_id,
        msg.channel,
        msg.chat_id ?? null,
        msg.sender_name ?? null,
        msg.sender_phone ?? null,
        msg.direction || "inbound",
        msg.text_raw ?? null,
        msg.text_translated ?? null,
        JSON.stringify(msg.attachments || []),
        msg.resolved_order_id ?? null
      );
    const saved = this.db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(Number(info.lastInsertRowid));
    return {
      duplicate: false,
      message: {
        ...saved,
        attachments: safeJsonParse(saved.attachments_json, []),
      },
    };
  }

  updateMessageResolution(messageId, { text_translated, resolved_order_id }) {
    this.db
      .prepare(
        `UPDATE messages
         SET text_translated = COALESCE(?, text_translated),
             resolved_order_id = COALESCE(?, resolved_order_id)
         WHERE tenant_id = ? AND id = ?`
      )
      .run(text_translated ?? null, resolved_order_id ?? null, this.tenantId, messageId);
  }

  listRecentMessages({ channel, chatId, limit = 10 } = {}) {
    const clauses = ["tenant_id = ?"];
    const params = [this.tenantId];
    if (channel) {
      clauses.push("channel = ?");
      params.push(channel);
    }
    if (chatId) {
      clauses.push("chat_id = ?");
      params.push(chatId);
    }
    params.push(limit);
    return this.db
      .prepare(
        `SELECT * FROM messages WHERE ${clauses.join(" AND ")} ORDER BY id DESC LIMIT ?`
      )
      .all(...params)
      .map((m) => ({
        ...m,
        attachments: safeJsonParse(m.attachments_json, []),
      }));
  }

  // --- HITL Approval Actions ---

  hydrateApproval(row) {
    if (!row) return null;
    const order = row.order_id ? this.getOrderById(row.order_id) : null;
    const msg = row.trigger_message_id
      ? this.db
          .prepare(`SELECT * FROM messages WHERE tenant_id = ? AND id = ?`)
          .get(this.tenantId, row.trigger_message_id)
      : null;

    return {
      ...row,
      candidate_orders: safeJsonParse(row.candidate_orders_json, []),
      warnings: safeJsonParse(row.warnings_json, []),
      proposed_payload: safeJsonParse(row.proposed_payload_json, {}),
      execution_result: safeJsonParse(row.execution_result_json, null),
      order_code: order?.order_code || null,
      client_code: order?.client_code || null,
      source_channel: msg?.channel || row.draft_reply_channel || null,
      source_sender: msg?.sender_name || msg?.sender_phone || null,
      source_text_raw: msg?.text_raw || null,
      source_text_translated: msg?.text_translated || null,
    };
  }

  createApprovalAction(action) {
    const info = this.db
      .prepare(
        `INSERT INTO approval_actions (
          tenant_id, order_id, trigger_message_id, action_type, title, summary,
          confidence, candidate_orders_json, warnings_json, proposed_payload_json,
          draft_reply_text, draft_reply_channel, draft_reply_chat_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
      .run(
        this.tenantId,
        action.order_id ?? null,
        action.trigger_message_id ?? null,
        action.action_type || "crm_update",
        action.title,
        action.summary,
        action.confidence ?? 0.9,
        JSON.stringify(action.candidate_orders || []),
        JSON.stringify(action.warnings || []),
        JSON.stringify(action.proposed_payload || {}),
        action.draft_reply_text ?? null,
        action.draft_reply_channel ?? null,
        action.draft_reply_chat_id ?? null
      );
    return this.getApprovalById(Number(info.lastInsertRowid));
  }

  getApprovalById(id) {
    const row = this.db
      .prepare(`SELECT * FROM approval_actions WHERE tenant_id = ? AND id = ?`)
      .get(this.tenantId, id);
    return this.hydrateApproval(row);
  }

  listApprovals({ status, limit = 50 } = {}) {
    const clauses = ["tenant_id = ?"];
    const params = [this.tenantId];
    if (status) {
      clauses.push("status = ?");
      params.push(status);
    }
    params.push(limit);
    return this.db
      .prepare(
        `SELECT * FROM approval_actions WHERE ${clauses.join(" AND ")} ORDER BY id DESC LIMIT ?`
      )
      .all(...params)
      .map((r) => this.hydrateApproval(r));
  }

  updateApproval(id, patch) {
    const allowed = [
      "order_id",
      "status",
      "draft_reply_text",
      "proposed_payload_json",
      "telegram_message_id",
      "reviewed_by",
      "reviewed_at",
      "execution_result_json",
      "error_text",
    ];
    const sets = [];
    const vals = [];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        sets.push(`${k} = ?`);
        vals.push(patch[k]);
      }
    }
    if (sets.length === 0) return this.getApprovalById(id);
    vals.push(this.tenantId, id);
    this.db
      .prepare(`UPDATE approval_actions SET ${sets.join(", ")} WHERE tenant_id = ? AND id = ?`)
      .run(...vals);
    return this.getApprovalById(id);
  }

  // --- Payments & Audit ---

  recordPayment({ order_id, amount_usd, currency = "USD", source_message_id = null, note = "", confirmed = 1 }) {
    const info = this.db
      .prepare(
        `INSERT INTO payments (tenant_id, order_id, amount_usd, currency, source_message_id, note, confirmed)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(this.tenantId, order_id, Number(amount_usd), currency, source_message_id, note, confirmed ? 1 : 0);

    if (confirmed) {
      this.db
        .prepare(
          `UPDATE orders
           SET paid_usd = COALESCE(paid_usd, 0) + ?, updated_at = datetime('now')
           WHERE tenant_id = ? AND id = ?`
        )
        .run(Number(amount_usd), this.tenantId, order_id);
    }
    return Number(info.lastInsertRowid);
  }

  logAudit(actor, eventType, payload = {}) {
    this.db
      .prepare(
        `INSERT INTO audit_log (tenant_id, actor, event_type, payload_json)
         VALUES (?, ?, ?, ?)`
      )
      .run(this.tenantId, actor, eventType, JSON.stringify(payload));
  }

  listAudit(limit = 50) {
    return this.db
      .prepare(`SELECT * FROM audit_log WHERE tenant_id = ? ORDER BY id DESC LIMIT ?`)
      .all(this.tenantId, limit)
      .map((r) => ({ ...r, payload: safeJsonParse(r.payload_json, {}) }));
  }

  getDashboardStats() {
    const orders = this.listOrders({ limit: 500 });
    const pendingApprovals = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM approval_actions WHERE tenant_id = ? AND status = 'pending'`)
      .get(this.tenantId).cnt;
    const executedApprovals = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM approval_actions WHERE tenant_id = ? AND status = 'executed'`)
      .get(this.tenantId).cnt;

    let docsVerified = 0;
    let docsTotal = 0;
    let docsWarnings = 0;
    for (const o of orders) {
      for (const d of o.documents || []) {
        if (CORE_DOC_TYPES.some((c) => c.key === d.doc_type)) {
          docsTotal++;
          if (d.status === "verified") docsVerified++;
          if (d.status === "mismatch" || d.status === "pending_stamp") docsWarnings++;
        }
      }
    }

    return {
      active_orders: orders.length,
      pending_approvals: pendingApprovals,
      executed_approvals: executedApprovals,
      docs_verified: docsVerified,
      docs_total: docsTotal,
      docs_warnings: docsWarnings,
    };
  }
}
