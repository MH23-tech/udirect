import { CORE_DOC_TYPES, KNOWN_LEAD_FIELDS } from "../config/amocrm-schema.js";
import { crossCheckOrderData, parseShippingDocument } from "./doc-parser.js";
import { resolveTargetOrder } from "./order-resolver.js";

const CHAT_SYSTEM_PROMPT = `You are UDirect Logistics AI Brain (China -> Kyrgyzstan -> Uzbekistan freight).
Analyze this incoming logistics message (may be in Uzbek Latin/Cyrillic, Russian, Simplified Chinese, or Uyghur).
Return STRICT JSON:
{
  "intent": "payment_confirmation | document_submission | kg_truck_update | china_truck_update | status_update | client_question | other",
  "translation_ru": "Clear, concise Russian translation/summary for the logistician",
  "order_code_hint": "string or null (e.g. ZUBAYR33)",
  "order_number_hint": number or null (e.g. 32 from '32 chi moshinadan'),
  "doc_type": "invoice | packing_list | certificate_of_origin | export_declaration | client_contract | null",
  "has_china_stamp": true | false | null,
  "extracted": {
    "china_truck_no": "string or null",
    "kg_truck_no": "string or null",
    "kg_driver_phone": "string or null",
    "driver_fee_usd": number or null,
    "weight_kg": number or null,
    "payment_usd": number or null,
    "invoice_no": "string or null",
    "contract_no": "string or null",
    "total_cost_usd": number or null
  },
  "suggested_stage": "string or null (exact Russian stage name from Воронка перевозки if clear)",
  "draft_reply": "Polite concise reply in sender's language (Uzbek for UZ clients, Chinese for China WeChat, Russian for KG/RU) or null"
}`;

export class AIBrainOrchestrator {
  constructor({ repo, aiProvider, amoClient, driveStorage, onApprovalCreated, sendOutbound }) {
    this.repo = repo;
    this.ai = aiProvider;
    this.amo = amoClient;
    this.drive = driveStorage;
    this.onApprovalCreated = onApprovalCreated || null;
    this.sendOutbound = sendOutbound || null;
  }

  /**
   * Process a UnifiedMessageEvent from Telegram (Wazzup), WhatsApp (Wazzup), WeChat Bridge, or Web Simulator.
   */
  async ingestEvent(event) {
    const { duplicate, message } = this.repo.recordMessage({
      external_id: event.external_id || `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      channel: event.channel,
      chat_id: event.chat_id || null,
      sender_name: event.sender_name || null,
      sender_phone: event.sender_phone || null,
      direction: event.direction || "inbound",
      text_raw: event.text || "",
      attachments: (event.attachments || []).map((a) => ({
        filename: a.filename,
        mimeType: a.mimeType,
        localPath: a.localPath || null,
        url: a.url || null,
      })),
    });

    if (duplicate) {
      return { duplicate: true, message, approvals: [] };
    }

    const activeOrders = this.repo.listOrders({ limit: 150 });
    const recentMsgs = event.chat_id
      ? this.repo.listRecentMessages({ channel: event.channel, chatId: event.chat_id, limit: 6 })
      : [];

    // 1. Analyze message text via AIProvider
    const contextLines = recentMsgs
      .slice(1)
      .reverse()
      .map((m) => `[${m.sender_name || m.channel}]: ${m.text_raw}`)
      .join("\n");

    const chatAnalysis = await this.ai.generateStructured({
      systemPrompt: CHAT_SYSTEM_PROMPT,
      userParts: [
        `Channel: ${event.channel}`,
        `Sender: ${event.sender_name || "unknown"} (${event.sender_phone || "no phone"})`,
        contextLines ? `Recent chat history:\n${contextLines}` : "",
        `Current message:\n${event.text || "(no text, attachment only)"}`,
        (event.attachments || []).length > 0
          ? `Attached filenames: ${event.attachments.map((a) => a.filename).join(", ")}`
          : "",
      ].filter(Boolean),
      tier: "fast",
    });

    // 2. Parse any attached shipping documents (PDF/DOCX/XLSX/JPEG)
    const parsedDocs = [];
    for (const att of event.attachments || []) {
      const docParsed = await parseShippingDocument({
        aiProvider: this.ai,
        filename: att.filename,
        mimeType: att.mimeType,
        buffer: att.buffer || null,
        localPath: att.localPath || null,
        contextText: event.text || "",
      });
      parsedDocs.push({ ...docParsed, attachment: att });
    }

    const primaryDoc = parsedDocs[0] || null;
    const mergedExtracted = {
      ...(primaryDoc?.extracted || {}),
      ...(chatAnalysis.extracted || {}),
    };
    const orderCodeHint = chatAnalysis.order_code_hint || primaryDoc?.order_code_hint || null;
    const orderNumberHint = chatAnalysis.order_number_hint ?? null;

    // 3. Resolve exact target order (disambiguating ZUBAYR32 vs ZUBAYR33, etc.)
    const resolution = resolveTargetOrder({
      orders: activeOrders,
      text: `${event.text || ""} ${(event.attachments || []).map((a) => a.filename).join(" ")}`,
      extracted: mergedExtracted,
      orderCodeHint,
      orderNumberHint,
      chatId: event.chat_id,
      senderPhone: event.sender_phone,
    });

    this.repo.updateMessageResolution(message.id, {
      text_translated: chatAnalysis.translation_ru || primaryDoc?.translation_ru || null,
      resolved_order_id: resolution.order?.id || null,
    });

    // 4. Cross-check documents & weights
    const incomingOrderFields = buildOrderFieldPatch({
      channel: event.channel,
      extracted: mergedExtracted,
      suggestedStage: chatAnalysis.suggested_stage,
    });

    const { docStatus, warnings } = crossCheckOrderData({
      order: resolution.order,
      incomingDoc: primaryDoc
        ? {
            doc_type: primaryDoc.doc_type,
            has_china_stamp: primaryDoc.has_china_stamp ?? chatAnalysis.has_china_stamp,
            extracted: primaryDoc.extracted,
          }
        : null,
      incomingFields: incomingOrderFields,
    });

    if (resolution.ambiguous) {
      warnings.unshift(
        `Order match needs confirmation (${Math.round(resolution.confidence * 100)}%): ${resolution.reason}`
      );
    }

    // 5. Build structured HITL Approval Action Card
    const actionType =
      chatAnalysis.intent === "payment_confirmation" && mergedExtracted.payment_usd
        ? "payment_record"
        : primaryDoc
          ? "doc_file"
          : chatAnalysis.suggested_stage
            ? "stage_change"
            : "crm_update";

    const orderLabel = resolution.order?.order_code || orderCodeHint || "Unmatched Order";
    const title = buildActionTitle({ actionType, orderLabel, primaryDoc, extracted: mergedExtracted, suggestedStage: chatAnalysis.suggested_stage });

    const proposedPayload = {
      order_fields: incomingOrderFields,
      payment: mergedExtracted.payment_usd
        ? { amount_usd: mergedExtracted.payment_usd, note: chatAnalysis.translation_ru }
        : null,
      documents: parsedDocs.map((d) => ({
        doc_type: d.doc_type,
        status: d.doc_type === primaryDoc?.doc_type ? docStatus : "verified",
        filename: d.attachment.filename,
        localPath: d.attachment.localPath || null,
        mimeType: d.attachment.mimeType || null,
        has_china_stamp: d.has_china_stamp ?? chatAnalysis.has_china_stamp ?? null,
        extracted: d.extracted,
      })),
      amo_note: `[UDirect AI] ${chatAnalysis.translation_ru || event.text || title}`,
      resolution_reason: resolution.reason,
    };

    const approval = this.repo.createApprovalAction({
      order_id: resolution.order?.id || null,
      trigger_message_id: message.id,
      action_type: actionType,
      title,
      summary: chatAnalysis.translation_ru || primaryDoc?.translation_ru || event.text || title,
      confidence: resolution.confidence,
      candidate_orders: resolution.candidates,
      warnings,
      proposed_payload: proposedPayload,
      draft_reply_text: chatAnalysis.draft_reply || null,
      draft_reply_channel: event.channel,
      draft_reply_chat_id: event.chat_id || null,
    });

    this.repo.logAudit("ai_brain", "approval_created", {
      approval_id: approval.id,
      order_code: orderLabel,
      channel: event.channel,
      action_type: actionType,
      warnings,
    });

    if (this.onApprovalCreated) {
      await this.onApprovalCreated(approval);
    }

    return { duplicate: false, message, approval };
  }

  /**
   * Execute an approved HITL Action Card against SQLite, Google Drive, amoCRM, and outbound channel.
   */
  async approveAction(approvalId, { reviewedBy = "logistician", overrideOrderId = null, overrideReply = undefined, sendReply = true } = {}) {
    const action = this.repo.getApprovalById(approvalId);
    if (!action) throw new Error(`Approval action #${approvalId} not found`);
    if (action.status === "executed") return action;

    const targetOrderId = overrideOrderId ?? action.order_id;
    const order = targetOrderId ? this.repo.getOrderById(targetOrderId) : null;
    const payload = action.proposed_payload || {};
    const replyText = overrideReply !== undefined ? overrideReply : action.draft_reply_text;

    const result = {
      order_code: order?.order_code || null,
      drive_uploads: [],
      amocrm_synced: false,
      payment_recorded: false,
      reply_sent: false,
    };

    try {
      // 1. Upload any proposed documents to Google Drive & record in order_documents
      if (order && Array.isArray(payload.documents) && payload.documents.length > 0) {
        const folder = await this.drive.ensureOrderFolder(order.client_code, order.order_code);
        this.repo.upsertOrder({
          order_code: order.order_code,
          gdrive_folder_id: folder.folderId,
          gdrive_folder_url: folder.folderUrl,
        });

        for (const doc of payload.documents) {
          const uploaded = await this.drive.uploadOrderFile({
            localPath: doc.localPath,
            filename: `${order.order_code}_${doc.doc_type}_${doc.filename || "doc.pdf"}`,
            mimeType: doc.mimeType || "application/pdf",
            folderId: folder.folderId,
          });
          result.drive_uploads.push({ doc_type: doc.doc_type, ...uploaded });

          this.repo.upsertOrderDocument(order.id, {
            doc_type: doc.doc_type,
            status: doc.status || "verified",
            source_channel: action.source_channel,
            original_filename: doc.filename,
            gdrive_file_id: uploaded.id,
            gdrive_url: uploaded.url,
            extracted: doc.extracted || {},
            has_china_stamp: doc.has_china_stamp,
            warnings: action.warnings || [],
          });
        }
      }

      // 2. Apply structured order field updates locally
      if (order && payload.order_fields && Object.keys(payload.order_fields).length > 0) {
        this.repo.upsertOrder({
          order_code: order.order_code,
          ...payload.order_fields,
        });
      }

      // 3. Record confirmed payment
      if (order && payload.payment?.amount_usd) {
        this.repo.recordPayment({
          order_id: order.id,
          amount_usd: payload.payment.amount_usd,
          source_message_id: action.trigger_message_id,
          note: payload.payment.note || action.summary,
          confirmed: 1,
        });
        result.payment_recorded = true;
      }

      // 4. Sync to live amocrm.ru (only if lead_id & token are configured)
      if (order?.amo_lead_id && this.amo) {
        try {
          this.amo.assertConfigured();
          const cfv = [];
          for (const up of result.drive_uploads) {
            const meta = CORE_DOC_TYPES.find((c) => c.key === up.doc_type);
            if (meta?.amoFieldId && up.url) {
              cfv.push({ field_id: meta.amoFieldId, values: [{ value: up.url }] });
            }
          }
          if (cfv.length > 0) {
            await this.amo.updateLead(order.amo_lead_id, { custom_fields_values: cfv });
          }
          const noteLines = [payload.amo_note || action.summary];
          for (const up of result.drive_uploads) {
            noteLines.push(`${up.doc_type}: ${up.url}`);
          }
          await this.amo.addNote("leads", order.amo_lead_id, noteLines.join("\n"));
          result.amocrm_synced = true;
        } catch (amoErr) {
          // Keep local execution resilient when running in offline/demo mode
          result.amocrm_note = `Skipped live amoCRM write: ${amoErr.message}`;
        }
      }

      // 5. Send approved outbound reply if configured
      if (sendReply && replyText && this.sendOutbound && action.draft_reply_channel) {
        try {
          await this.sendOutbound({
            channel: action.draft_reply_channel,
            chatId: action.draft_reply_chat_id,
            text: replyText,
            orderCode: order?.order_code || null,
          });
          result.reply_sent = true;
        } catch (replyErr) {
          result.reply_note = `Reply queued/not sent live: ${replyErr.message}`;
        }
      }

      const updated = this.repo.updateApproval(approvalId, {
        order_id: targetOrderId,
        status: "executed",
        draft_reply_text: replyText,
        reviewed_by: reviewedBy,
        reviewed_at: new Date().toISOString(),
        execution_result_json: JSON.stringify(result),
      });
      this.repo.logAudit(reviewedBy, "approval_executed", { approval_id: approvalId, result });
      return updated;
    } catch (err) {
      this.repo.updateApproval(approvalId, {
        status: "failed",
        reviewed_by: reviewedBy,
        reviewed_at: new Date().toISOString(),
        error_text: err.message,
      });
      throw err;
    }
  }

  rejectAction(approvalId, { reviewedBy = "logistician", reason = "" } = {}) {
    const updated = this.repo.updateApproval(approvalId, {
      status: "rejected",
      reviewed_by: reviewedBy,
      reviewed_at: new Date().toISOString(),
      error_text: reason || null,
    });
    this.repo.logAudit(reviewedBy, "approval_rejected", { approval_id: approvalId, reason });
    return updated;
  }
}

function buildOrderFieldPatch({ channel, extracted = {}, suggestedStage = null }) {
  const patch = {};
  if (extracted.china_truck_no) patch.china_truck_no = extracted.china_truck_no;
  if (extracted.kg_truck_no) patch.kg_truck_no = extracted.kg_truck_no;
  if (extracted.kg_driver_phone) patch.kg_driver_phone = extracted.kg_driver_phone;
  if (extracted.driver_fee_usd) patch.driver_fee_usd = Number(extracted.driver_fee_usd);
  if (extracted.invoice_no) patch.invoice_no = extracted.invoice_no;
  if (extracted.contract_no) patch.contract_no = extracted.contract_no;
  if (extracted.volume_m3) patch.volume_m3 = Number(extracted.volume_m3);
  if (extracted.weight_kg || extracted.gross_weight_kg) {
    const w = Number(extracted.weight_kg || extracted.gross_weight_kg);
    if (channel === "whatsapp" || extracted.kg_truck_no) {
      patch.weight_kg_kg = w;
    } else {
      patch.weight_china_kg = w;
    }
  }
  if (suggestedStage) patch.status_name = suggestedStage;
  return patch;
}

function buildActionTitle({ actionType, orderLabel, primaryDoc, extracted, suggestedStage }) {
  if (actionType === "payment_record" && extracted.payment_usd) {
    return `${orderLabel} — Payment $${Number(extracted.payment_usd).toLocaleString("en-US")}`;
  }
  if (primaryDoc) {
    const docMeta = CORE_DOC_TYPES.find((c) => c.key === primaryDoc.doc_type);
    return `${orderLabel} — ${docMeta?.label || primaryDoc.doc_type}`;
  }
  if (suggestedStage) {
    return `${orderLabel} — Move to "${suggestedStage}"`;
  }
  if (extracted.kg_truck_no) {
    return `${orderLabel} — KG Truck ${extracted.kg_truck_no}`;
  }
  return `${orderLabel} — Logistics Update`;
}
