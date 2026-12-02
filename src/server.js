import http from "node:http";
import { AmoCRMClient, loadDotEnv } from "./amocrm/client.js";
import { normalizeAmoWebhookEvents, parseNestedForm } from "./amocrm/webhook.js";

loadDotEnv();

const PORT = Number(process.env.PORT || 3000);
const WEBHOOK_SECRET = (process.env.AMO_WEBHOOK_SECRET || "").trim();

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data, null, 2));
}

function readRawBody(req, maxBytes = 2 * 1024 * 1024) {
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

export function createAppServer({ onWebhookEvent } = {}) {
  const amo = new AmoCRMClient();

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const { pathname } = url;

    try {
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, { ok: true, service: "udirect-amocrm" });
      }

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

      // Create contact (if provided) + lead + optional note/task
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
        if (leadId && body.note) {
          noteRes = await amo.addNote("leads", leadId, body.note);
        }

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
        const updated = await amo.updateLead(Number(leadPatchMatch[1]), body);
        return sendJson(res, 200, updated);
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

      // amoCRM incoming webhook receiver
      if (req.method === "POST" && pathname === "/webhooks/amocrm") {
        if (WEBHOOK_SECRET && url.searchParams.get("secret") !== WEBHOOK_SECRET) {
          return sendJson(res, 403, { error: "Invalid webhook secret" });
        }

        const raw = await readRawBody(req);
        const contentType = req.headers["content-type"] || "";
        const payload = contentType.includes("application/json")
          ? JSON.parse(raw || "{}")
          : parseNestedForm(raw);

        const events = normalizeAmoWebhookEvents(payload);

        for (const event of events) {
          console.log(
            `[amoCRM webhook] ${event.entity}.${event.action} id=${event.id} status=${event.old_status_id ?? "-"}->${event.status_id ?? "-"}`
          );
          if (onWebhookEvent) {
            await onWebhookEvent(event);
          }
        }

        return sendJson(res, 200, { ok: true, received: events.length, events });
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const status = err.status || 500;
      return sendJson(res, status, { error: err.message || String(err) });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createAppServer();
  server.listen(PORT, () => {
    console.log(`udirect amoCRM server listening on http://localhost:${PORT}`);
  });
}
