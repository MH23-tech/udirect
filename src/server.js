import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AmoCRMClient, PROJECT_ROOT, loadDotEnv } from "./amocrm/client.js";
import { normalizeAmoWebhookEvents, parseNestedForm } from "./amocrm/webhook.js";
import { createAIProvider } from "./ai/provider.js";
import { AIBrainOrchestrator } from "./ai/orchestrator.js";
import { WazzupClient, normalizeWazzupWebhook } from "./channels/wazzup.js";
import { CORE_DOC_TYPES, IN_SCOPE_PIPELINES, isPipelineInScope } from "./config/amocrm-schema.js";
import { UDirectRepository } from "./db/repository.js";
import { TelegramHITLBot } from "./hitl/telegram-bot.js";
import { evaluateOrderAlerts } from "./hitl/watchdog.js";
import { GoogleDriveStorage } from "./storage/gdrive-storage.js";

loadDotEnv();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");
const PORT = Number(process.env.PORT || 3000);
const WEBHOOK_SECRET = (process.env.AMO_WEBHOOK_SECRET || "").trim();
const WECHAT_BRIDGE_SECRET = (process.env.WECHAT_BRIDGE_SECRET || "").trim();

const STATIC_MIMES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data, null, 2));
}

function readRawBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function parseJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function serveStaticFile(res, pathname) {
  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return false;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, { "Content-Type": STATIC_MIMES[ext] || "application/octet-stream" });
  fs.createReadStream(fullPath).pipe(res);
  return true;
}

export function seedDemoOrders(repo) {
  const fourDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const z33 = repo.upsertOrder({
    amo_lead_id: 30161099,
    order_code: "ZUBAYR33",
    client_code: "ZUBAYR",
    client_name: "ISLAM (@islam97m)",
    client_chat_id: "tg_439790894",
    pipeline_id: IN_SCOPE_PIPELINES.TRANSPORT,
    status_name: "На границе Китай-КГ",
    origin_city: "Foshan City",
    destination_city: "Margilan",
    cargo_type: "Нержавейка (сырьё)",
    china_truck_no: "B0P159",
    weight_china_kg: 25620,
    volume_m3: 50,
    budget_usd: 9400,
    paid_usd: 3000,
    shipped_at: fourDaysAgo,
  });

  repo.upsertOrderDocument(z33.id, {
    doc_type: "invoice",
    status: "verified",
    source_channel: "telegram",
    original_filename: "Invoice_ZUBAYR33.pdf",
    gdrive_url: "https://drive.google.com/file/d/demo_inv_z33/view",
    extracted: { invoice_no: "INV-2026-33", gross_weight_kg: 25620, total_cost_usd: 42000 },
  });
  repo.upsertOrderDocument(z33.id, {
    doc_type: "packing_list",
    status: "verified",
    source_channel: "telegram",
    original_filename: "PackingList_ZUBAYR33.xlsx",
    gdrive_url: "https://drive.google.com/file/d/demo_pck_z33/view",
    extracted: { gross_weight_kg: 25620, package_count: 48 },
  });
  repo.upsertOrderDocument(z33.id, {
    doc_type: "client_contract",
    status: "pending_stamp",
    source_channel: "telegram",
    original_filename: "Contract_ZUBAYR33_draft.pdf",
    has_china_stamp: false,
    warnings: ["Awaiting Chinese factory stamp via WeChat"],
  });

  const z32 = repo.upsertOrder({
    amo_lead_id: 30161082,
    order_code: "ZUBAYR32",
    client_code: "ZUBAYR",
    client_name: "ISLAM (@islam97m)",
    client_chat_id: "tg_439790894",
    pipeline_id: IN_SCOPE_PIPELINES.RECEIVABLES,
    status_name: "Ждем оплату остатка",
    origin_city: "Wenzhou",
    destination_city: "Andijon",
    cargo_type: "Сырьё для завода",
    china_truck_no: "A8K410",
    kg_truck_no: "KG110ABG",
    kg_driver_phone: "+996 771 111 130",
    driver_fee_usd: 6700,
    weight_china_kg: 26100,
    weight_kg_kg: 26050,
    budget_usd: 8900,
    paid_usd: 4900,
    payment_due_at: fourDaysAgo,
  });
  for (const d of CORE_DOC_TYPES) {
    repo.upsertOrderDocument(z32.id, {
      doc_type: d.key,
      status: "verified",
      has_china_stamp: d.key === "client_contract" ? true : null,
      gdrive_url: `https://drive.google.com/file/d/demo_${d.key}_z32/view`,
    });
  }

  repo.upsertOrder({
    amo_lead_id: 30161115,
    order_code: "METAL24",
    client_code: "METAL",
    client_name: "Metal Zavod",
    client_chat_id: "tg_metal_01",
    pipeline_id: IN_SCOPE_PIPELINES.TRANSPORT,
    status_name: "Груз в пути по Китаю",
    origin_city: "Guangzhou",
    destination_city: "Tashkent",
    cargo_type: "Промышленный металл",
    china_truck_no: "C5M902",
    weight_china_kg: 27800,
    budget_usd: 9800,
    paid_usd: 0,
    shipped_at: fourDaysAgo,
  });

  return repo.listOrders({ limit: 50 });
}

export function createAppServer({
  onWebhookEvent,
  dbPath = path.join(PROJECT_ROOT, "data", "udirect.sqlite"),
  aiProvider,
  amoClient,
  driveStorage,
  wazzupClient,
  enableTelegramBot = false,
} = {}) {
  const amo = amoClient || new AmoCRMClient();
  const repo = new UDirectRepository({ dbPath });
  const ai = aiProvider || createAIProvider();
  const drive = driveStorage || new GoogleDriveStorage();
  const wazzup = wazzupClient || new WazzupClient();

  let bot = null;
  const orchestrator = new AIBrainOrchestrator({
    repo,
    aiProvider: ai,
    amoClient: amo,
    driveStorage: drive,
    onApprovalCreated: async (approval) => {
      if (bot) await bot.notifyApproval(approval);
    },
    sendOutbound: async ({ channel, chatId, text }) => {
      if ((channel === "telegram" || channel === "whatsapp") && wazzup.isConfigured) {
        const channelId =
          channel === "whatsapp"
            ? process.env.WAZZUP_WHATSAPP_CHANNEL_ID
            : process.env.WAZZUP_TELEGRAM_CHANNEL_ID;
        if (channelId && chatId) {
          await wazzup.sendMessage({ channelId, chatType: channel, chatId, text });
        }
      }
    },
  });

  bot = new TelegramHITLBot({ orchestrator, repo });
  if (enableTelegramBot && bot.isConfigured) {
    bot.startPolling();
  }

  // Lightweight in-process async queue so webhooks always return 200 OK immediately
  const asyncQueue = [];
  let draining = false;
  const enqueue = (taskFn) => {
    asyncQueue.push(taskFn);
    if (draining) return;
    draining = true;
    setImmediate(async () => {
      while (asyncQueue.length > 0) {
        const job = asyncQueue.shift();
        try {
          await job();
        } catch (err) {
          console.error("[AsyncQueue] Job failed:", err.message);
        }
      }
      draining = false;
    });
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const { pathname } = url;

    try {
      // --- Health & Runtime Status ---
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          ok: true,
          service: "udirect-ai-brain",
          ai_provider: ai.name,
          gdrive_mode: drive.mode,
          telegram_bot_configured: bot.isConfigured,
          wazzup_configured: wazzup.isConfigured,
        });
      }

      // --- UDirect AI Brain & HITL Web API ---
      if (req.method === "GET" && pathname === "/api/overview") {
        const orders = repo.listOrders({ limit: 100 });
        return sendJson(res, 200, {
          ok: true,
          runtime: {
            ai_provider: ai.name,
            gdrive_mode: drive.mode,
            telegram_bot: bot.isConfigured,
            wazzup: wazzup.isConfigured,
          },
          stats: repo.getDashboardStats(),
          alerts: evaluateOrderAlerts(orders),
          core_docs: CORE_DOC_TYPES,
        });
      }

      if (req.method === "GET" && pathname === "/api/orders") {
        const clientCode = url.searchParams.get("client") || undefined;
        return sendJson(res, 200, { ok: true, orders: repo.listOrders({ clientCode, limit: 200 }) });
      }

      if (req.method === "POST" && pathname === "/api/orders") {
        const body = await parseJsonBody(req);
        const order = repo.upsertOrder(body);
        return sendJson(res, 201, { ok: true, order });
      }

      if (req.method === "POST" && pathname === "/api/seed-demo") {
        const orders = seedDemoOrders(repo);
        return sendJson(res, 200, { ok: true, orders });
      }

      if (req.method === "POST" && pathname === "/api/orders/sync-amocrm") {
        const resLeads = await amo.listLeadsByPipeline(IN_SCOPE_PIPELINES.TRANSPORT, { limit: 100 });
        const leads = resLeads?._embedded?.leads || [];
        let synced = 0;
        for (const lead of leads) {
          if (!isPipelineInScope(lead.pipeline_id)) continue;
          const code = String(lead.name || `LEAD${lead.id}`).trim().toUpperCase();
          repo.upsertOrder({
            amo_lead_id: lead.id,
            order_code: code,
            pipeline_id: lead.pipeline_id,
            status_id: lead.status_id,
            budget_usd: lead.price || null,
          });
          synced++;
        }
        return sendJson(res, 200, { ok: true, synced });
      }

      if (req.method === "GET" && pathname === "/api/approvals") {
        const status = url.searchParams.get("status") || undefined;
        return sendJson(res, 200, { ok: true, approvals: repo.listApprovals({ status, limit: 100 }) });
      }

      const approveMatch = pathname.match(/^\/api\/approvals\/(\d+)\/approve$/);
      if (req.method === "POST" && approveMatch) {
        const body = await parseJsonBody(req);
        const updated = await orchestrator.approveAction(Number(approveMatch[1]), {
          reviewedBy: body.reviewed_by || "web_logistician",
          overrideOrderId: body.order_id ? Number(body.order_id) : null,
          overrideReply: body.draft_reply_text,
          sendReply: body.send_reply !== false,
        });
        return sendJson(res, 200, { ok: true, approval: updated });
      }

      const rejectMatch = pathname.match(/^\/api\/approvals\/(\d+)\/reject$/);
      if (req.method === "POST" && rejectMatch) {
        const body = await parseJsonBody(req);
        const updated = orchestrator.rejectAction(Number(rejectMatch[1]), {
          reviewedBy: body.reviewed_by || "web_logistician",
          reason: body.reason || "",
        });
        return sendJson(res, 200, { ok: true, approval: updated });
      }

      const reassignMatch = pathname.match(/^\/api\/approvals\/(\d+)\/reassign$/);
      if (req.method === "POST" && reassignMatch) {
        const body = await parseJsonBody(req);
        const updated = repo.updateApproval(Number(reassignMatch[1]), {
          order_id: Number(body.order_id),
        });
        return sendJson(res, 200, { ok: true, approval: updated });
      }

      if (req.method === "POST" && pathname === "/api/watchdog/run") {
        const orders = repo.listOrders({ limit: 200 });
        const alerts = evaluateOrderAlerts(orders);
        const created = [];
        for (const a of alerts) {
          const existing = repo
            .listApprovals({ status: "pending", limit: 100 })
            .find((p) => p.title === a.title);
          if (existing) continue;
          const card = repo.createApprovalAction({
            order_id: a.order_id,
            action_type: "alert",
            title: a.title,
            summary: a.summary,
            confidence: 0.99,
            warnings: [a.summary],
            proposed_payload: { alert_key: a.alert_key },
            draft_reply_text: a.draft_reply_text,
            draft_reply_channel: a.draft_reply_channel,
            draft_reply_chat_id: a.draft_reply_chat_id,
          });
          created.push(card);
        }
        return sendJson(res, 200, { ok: true, found: alerts.length, created: created.length, alerts });
      }

      // Direct ingest / simulator endpoint (for web UI testing or WeChat Windows laptop bridge)
      if (req.method === "POST" && (pathname === "/api/ingest/wechat" || pathname === "/api/ingest/simulate")) {
        if (pathname === "/api/ingest/wechat" && WECHAT_BRIDGE_SECRET) {
          if (req.headers["x-bridge-secret"] !== WECHAT_BRIDGE_SECRET) {
            return sendJson(res, 403, { error: "Invalid WeChat bridge secret" });
          }
        }
        const body = await parseJsonBody(req);
        const attachments = Array.isArray(body.attachments)
          ? body.attachments.map((att) => ({
              filename: att.filename,
              mimeType: att.mimeType,
              localPath: att.localPath || null,
              buffer: att.base64 ? Buffer.from(att.base64, "base64") : null,
            }))
          : [];
        const out = await orchestrator.ingestEvent({
          external_id: body.external_id,
          channel: body.channel || (pathname.endsWith("wechat") ? "wechat_logistic" : "web_simulator"),
          chat_id: body.chat_id || null,
          sender_name: body.sender_name || "Partner",
          sender_phone: body.sender_phone || null,
          text: body.text || "",
          attachments,
        });
        return sendJson(res, 201, { ok: true, ...out });
      }

      // Wazzup24 v3 incoming webhook (Telegram clients + WhatsApp KG warehouse/drivers)
      if (req.method === "POST" && pathname === "/webhooks/wazzup") {
        const body = await parseJsonBody(req);
        const events = normalizeWazzupWebhook(body);
        for (const evt of events) {
          enqueue(async () => {
            for (const att of evt.attachments || []) {
              if (att.url) {
                try {
                  const downloaded = await wazzup.downloadAttachment(att.url, att.filename);
                  att.localPath = downloaded.localPath;
                  att.buffer = downloaded.buffer;
                } catch (err) {
                  console.error("[Wazzup] Attachment download failed:", err.message);
                }
              }
            }
            await orchestrator.ingestEvent(evt);
          });
        }
        return sendJson(res, 200, { ok: true, queued: events.length });
      }

      // --- Existing amoCRM REST Proxy Endpoints (preserved for brother's tools) ---
      if (req.method === "GET" && pathname === "/api/amocrm/account") {
        return sendJson(res, 200, await amo.getAccount());
      }

      if (req.method === "GET" && pathname === "/api/amocrm/pipelines") {
        return sendJson(res, 200, await amo.listPipelines());
      }

      const cfMatch = pathname.match(/^\/api\/amocrm\/custom-fields\/(leads|contacts|companies)$/);
      if (req.method === "GET" && cfMatch) {
        return sendJson(res, 200, await amo.listCustomFields(cfMatch[1]));
      }

      if (req.method === "POST" && pathname === "/api/amocrm/leads") {
        const body = await parseJsonBody(req);
        let contactId = body.contact_id;
        if (!contactId && body.contact?.name) {
          const contactRes = await amo.createContact(body.contact);
          contactId = contactRes?._embedded?.contacts?.[0]?.id;
        }
        const leadRes = await amo.createLead({
          name: body.name || "Новая заявка udirect",
          price: body.price,
          pipeline_id: body.pipeline_id,
          status_id: body.status_id,
          responsible_user_id: body.responsible_user_id,
          custom_fields_values: body.custom_fields_values,
          contact_id: contactId,
        });
        const leadId = leadRes?._embedded?.leads?.[0]?.id;
        let noteRes = null;
        if (leadId && body.note) noteRes = await amo.addNote("leads", leadId, body.note);
        let taskRes = null;
        if (leadId && body.task?.text) {
          taskRes = await amo.createTask({
            entity_type: "leads",
            entity_id: leadId,
            text: body.task.text,
            complete_till: body.task.complete_till,
            task_type_id: body.task.task_type_id,
            responsible_user_id: body.task.responsible_user_id,
          });
        }
        return sendJson(res, 201, {
          ok: true,
          lead_id: leadId,
          contact_id: contactId ?? null,
          lead: leadRes,
          note: noteRes,
          task: taskRes,
        });
      }

      const leadPatchMatch = pathname.match(/^\/api\/amocrm\/leads\/(\d+)$/);
      if (req.method === "PATCH" && leadPatchMatch) {
        const body = await parseJsonBody(req);
        return sendJson(res, 200, await amo.updateLead(Number(leadPatchMatch[1]), body));
      }

      if (req.method === "POST" && pathname === "/api/amocrm/tasks") {
        const body = await parseJsonBody(req);
        return sendJson(res, 201, await amo.createTask(body));
      }

      if (req.method === "POST" && pathname === "/api/amocrm/notes") {
        const body = await parseJsonBody(req);
        return sendJson(
          res,
          201,
          await amo.addNote(body.entity_type || "leads", body.entity_id, body.text)
        );
      }

      // amoCRM incoming webhook receiver (returns 200 OK immediately, processes async)
      if (req.method === "POST" && pathname === "/webhooks/amocrm") {
        if (WEBHOOK_SECRET && url.searchParams.get("secret") !== WEBHOOK_SECRET) {
          return sendJson(res, 403, { error: "Invalid webhook secret" });
        }
        const raw = await readRawBody(req);
        const contentType = req.headers["content-type"] || "";
        const payload = contentType.includes("application/json")
          ? JSON.parse(raw || "{}")
          : parseNestedForm(raw);
        const events = normalizeAmoWebhookEvents(payload).filter((e) =>
          isPipelineInScope(e.pipeline_id)
        );

        for (const event of events) {
          enqueue(async () => {
            console.log(
              `[amoCRM webhook] ${event.entity}.${event.action} id=${event.id} status=${event.old_status_id ?? "-"}->${event.status_id ?? "-"}`
            );
            if (onWebhookEvent) await onWebhookEvent(event);
          });
        }
        return sendJson(res, 200, { ok: true, received: events.length, events });
      }

      // --- Static Apple-Style Web Interface ---
      if (req.method === "GET" && serveStaticFile(res, pathname)) {
        return;
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const status = err.status || 500;
      return sendJson(res, status, { error: err.message || String(err) });
    }
  });

  server.repo = repo;
  server.orchestrator = orchestrator;
  server.bot = bot;
  server.on("close", () => {
    bot?.stop();
    try {
      repo.close();
    } catch {
      // ignore double close
    }
  });
  return server;
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const server = createAppServer({ enableTelegramBot: true });
  server.listen(PORT, () => {
    console.log(`UDirect AI Logistician running at http://localhost:${PORT}`);
  });
}
