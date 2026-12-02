import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "../..");

export function loadDotEnv(envPath = path.join(PROJECT_ROOT, ".env")) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

export class RateLimiter {
  constructor({ maxPerSecond = 6 } = {}) {
    this.minIntervalMs = Math.ceil(1000 / Math.max(1, maxPerSecond));
    this.nextAvailableAt = 0;
    this.queue = Promise.resolve();
  }

  schedule(fn) {
    const run = async () => {
      const now = Date.now();
      const waitMs = Math.max(0, this.nextAvailableAt - now);
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      this.nextAvailableAt = Date.now() + this.minIntervalMs;
      return fn();
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => {},
      () => {}
    );
    return result;
  }
}

export class AmoCRMClient {
  constructor({
    subdomain,
    accessToken,
    domain = "amocrm.ru",
    maxRequestsPerSecond = 6,
    maxRetries = 3,
    fetchImpl = fetch,
  } = {}) {
    loadDotEnv();
    this.subdomain = (subdomain ?? process.env.AMO_SUBDOMAIN ?? "").trim();
    this.accessToken = (accessToken ?? process.env.AMO_ACCESS_TOKEN ?? "").trim();
    this.domain = (domain ?? process.env.AMO_DOMAIN ?? "amocrm.ru").trim();
    this.maxRetries = maxRetries;
    this.fetchImpl = fetchImpl;
    this.limiter = new RateLimiter({ maxPerSecond: maxRequestsPerSecond });
  }

  assertConfigured() {
    if (!this.subdomain || this.subdomain === "YOUR_SUBDOMAIN") {
      throw new Error(
        "AMO_SUBDOMAIN не задан. Откройте .env и укажите ваш поддомен amoCRM (часть до .amocrm.ru)."
      );
    }
    if (!this.accessToken || this.accessToken === "YOUR_LONG_LIVED_TOKEN") {
      throw new Error(
        "AMO_ACCESS_TOKEN не задан. Откройте .env и вставьте долгосрочный токен из amoCRM."
      );
    }
  }

  get baseUrl() {
    this.assertConfigured();
    return `https://${this.subdomain}.${this.domain}/api/v4`;
  }

  async request(method, endpoint, { query, body } = {}) {
    const url = new URL(`${this.baseUrl}${endpoint}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }

    let lastErr;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.limiter.schedule(() =>
          this.fetchImpl(url, {
            method,
            headers: {
              Authorization: `Bearer ${this.accessToken}`,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
          })
        );

        if (res.status === 204) {
          return { ok: true, status: 204 };
        }

        const text = await res.text();
        let data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = { raw: text };
        }

        const retryable = res.status === 429 || (res.status >= 500 && res.status < 600);
        if (!res.ok) {
          const err = new Error(`amoCRM API ${res.status}: ${JSON.stringify(data)}`);
          err.status = res.status;
          err.details = data;
          if (retryable && attempt < this.maxRetries) {
            lastErr = err;
            const retryAfterSec = Number(res.headers?.get?.("retry-after"));
            const backoffMs =
              Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? retryAfterSec * 1000
                : 400 * Math.pow(2, attempt);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          throw err;
        }

        return data;
      } catch (err) {
        lastErr = err;
        const isNetworkErr = err?.status === undefined;
        if (isNetworkErr && attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  // --- Account & Metadata ---

  getAccount() {
    return this.request("GET", "/account", {
      query: { with: "amojo_id,version,drive_url" },
    });
  }

  listUsers({ limit = 250, page = 1 } = {}) {
    return this.request("GET", "/users", { query: { limit, page } });
  }

  listPipelines() {
    return this.request("GET", "/leads/pipelines");
  }

  listCustomFields(entityType = "leads") {
    return this.request("GET", `/${entityType}/custom_fields`, {
      query: { limit: 250 },
    });
  }

  // --- Leads ---

  listLeadsByPipeline(pipelineId, { limit = 250, page = 1, withFields = "contacts" } = {}) {
    return this.request("GET", "/leads", {
      query: {
        "filter[pipeline_id]": pipelineId,
        limit,
        page,
        with: withFields,
        "order[updated_at]": "desc",
      },
    });
  }

  runSalesbot(botId, entityId, entityType = 2) {
    return this.request("POST", "/bots/run", {
      body: [{ bot_id: Number(botId), entity_id: Number(entityId), entity_type: Number(entityType) }],
    });
  }

  searchLeads({ query, limit = 25, page = 1, withFields = "contacts" } = {}) {
    return this.request("GET", "/leads", {
      query: { query, limit, page, with: withFields },
    });
  }

  getLead(leadId, withFields = "contacts") {
    return this.request("GET", `/leads/${leadId}`, {
      query: { with: withFields },
    });
  }

  createLead({
    name,
    price,
    pipeline_id,
    status_id,
    responsible_user_id,
    contact_id,
    custom_fields_values,
  }) {
    const payload = { name };
    if (price !== undefined) payload.price = price;
    if (pipeline_id !== undefined) payload.pipeline_id = pipeline_id;
    if (status_id !== undefined) payload.status_id = status_id;
    if (responsible_user_id !== undefined) {
      payload.responsible_user_id = responsible_user_id;
    }
    if (custom_fields_values) {
      payload.custom_fields_values = custom_fields_values;
    }
    if (contact_id !== undefined) {
      payload._embedded = { contacts: [{ id: contact_id }] };
    }
    return this.request("POST", "/leads", { body: [payload] });
  }

  updateLead(leadId, fields) {
    return this.request("PATCH", `/leads/${leadId}`, { body: fields });
  }

  // --- Contacts ---

  searchContacts({ query, limit = 25, page = 1 } = {}) {
    return this.request("GET", "/contacts", {
      query: { query, limit, page },
    });
  }

  createContact({
    name,
    first_name,
    last_name,
    phone,
    email,
    responsible_user_id,
    custom_fields_values,
  }) {
    const cfv = Array.isArray(custom_fields_values)
      ? [...custom_fields_values]
      : [];
    if (phone) {
      cfv.push({
        field_code: "PHONE",
        values: [{ value: phone, enum_code: "WORK" }],
      });
    }
    if (email) {
      cfv.push({
        field_code: "EMAIL",
        values: [{ value: email, enum_code: "WORK" }],
      });
    }
    const payload = { name };
    if (first_name) payload.first_name = first_name;
    if (last_name) payload.last_name = last_name;
    if (responsible_user_id !== undefined) {
      payload.responsible_user_id = responsible_user_id;
    }
    if (cfv.length > 0) payload.custom_fields_values = cfv;
    return this.request("POST", "/contacts", { body: [payload] });
  }

  updateContact(contactId, fields) {
    return this.request("PATCH", `/contacts/${contactId}`, { body: fields });
  }

  linkContactToLead(leadId, contactId, isMain = true) {
    return this.request("POST", `/leads/${leadId}/link`, {
      body: [
        {
          to_entity_id: contactId,
          to_entity_type: "contacts",
          metadata: { main_contact: isMain },
        },
      ],
    });
  }

  // --- Tasks ---

  listTasks({ entity_type, entity_id, is_completed, limit = 25, page = 1 } = {}) {
    const query = { limit, page };
    if (entity_type) query["filter[entity_type]"] = entity_type;
    if (entity_id !== undefined) query["filter[entity_id]"] = entity_id;
    if (is_completed !== undefined) {
      query["filter[is_completed]"] = is_completed ? 1 : 0;
    }
    return this.request("GET", "/tasks", { query });
  }

  createTask({
    text,
    complete_till,
    entity_id,
    entity_type,
    task_type_id,
    responsible_user_id,
  }) {
    const payload = {
      text,
      complete_till: complete_till ?? Math.floor(Date.now() / 1000) + 86400,
    };
    if (entity_id !== undefined) payload.entity_id = entity_id;
    if (entity_type) payload.entity_type = entity_type;
    if (task_type_id !== undefined) payload.task_type_id = task_type_id;
    if (responsible_user_id !== undefined) {
      payload.responsible_user_id = responsible_user_id;
    }
    return this.request("POST", "/tasks", { body: [payload] });
  }

  // --- Notes ---

  listNotes(entityType, entityId, limit = 25) {
    return this.request("GET", `/${entityType}/${entityId}/notes`, {
      query: { limit },
    });
  }

  addNote(entityType, entityId, text) {
    return this.request("POST", `/${entityType}/${entityId}/notes`, {
      body: [{ note_type: "common", params: { text } }],
    });
  }

  // --- Webhooks ---

  listWebhooks() {
    return this.request("GET", "/webhooks");
  }

  createWebhook(destination, settings) {
    return this.request("POST", "/webhooks", {
      body: { destination, settings },
    });
  }

  deleteWebhook(destination) {
    return this.request("DELETE", "/webhooks", {
      body: { destination },
    });
  }
}
