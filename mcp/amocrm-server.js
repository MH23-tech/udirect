#!/usr/bin/env node
import readline from "node:readline";
import { AmoCRMClient } from "../src/amocrm/client.js";

const TOOLS = [
  {
    name: "amocrm_account_info",
    description: "Get amoCRM account info and verify API token connectivity.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "amocrm_list_pipelines",
    description: "List all sales pipelines and their stages (statuses) in amoCRM.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "amocrm_list_custom_fields",
    description: "List custom fields for leads, contacts, or companies.",
    inputSchema: {
      type: "object",
      properties: {
        entity_type: {
          type: "string",
          enum: ["leads", "contacts", "companies"],
          description: "Entity type to inspect custom fields for.",
        },
      },
      required: ["entity_type"],
    },
  },
  {
    name: "amocrm_search_leads",
    description: "Search or list leads (deals) in amoCRM.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query string." },
        limit: { type: "integer", description: "Results per page (default 25, max 250)." },
        page: { type: "integer", description: "Page number (default 1)." },
        with: {
          type: "string",
          description: "Comma-separated extra data, e.g. 'contacts,loss_reason'.",
        },
      },
    },
  },
  {
    name: "amocrm_get_lead",
    description: "Get full details of a single lead by ID.",
    inputSchema: {
      type: "object",
      properties: {
        lead_id: { type: "integer", description: "amoCRM lead ID." },
        with: { type: "string", description: "Extra fields, default 'contacts'." },
      },
      required: ["lead_id"],
    },
  },
  {
    name: "amocrm_create_lead",
    description: "Create a new lead (deal) in amoCRM.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Lead title." },
        price: { type: "integer", description: "Deal budget/amount." },
        pipeline_id: { type: "integer", description: "Pipeline ID." },
        status_id: { type: "integer", description: "Stage/status ID." },
        responsible_user_id: { type: "integer", description: "Responsible user ID." },
        contact_id: { type: "integer", description: "Optional existing contact ID to attach." },
        custom_fields_values: {
          type: "array",
          description: "amoCRM API v4 custom_fields_values array.",
          items: { type: "object" },
        },
      },
      required: ["name"],
    },
  },
  {
    name: "amocrm_update_lead",
    description: "Update an existing lead's stage, price, name, or custom fields.",
    inputSchema: {
      type: "object",
      properties: {
        lead_id: { type: "integer", description: "Lead ID to update." },
        name: { type: "string" },
        price: { type: "integer" },
        pipeline_id: { type: "integer" },
        status_id: { type: "integer" },
        responsible_user_id: { type: "integer" },
        custom_fields_values: { type: "array", items: { type: "object" } },
      },
      required: ["lead_id"],
    },
  },
  {
    name: "amocrm_search_contacts",
    description: "Search or list contacts by name, phone, or email.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search string (name, phone, email)." },
        limit: { type: "integer", description: "Results per page (default 25)." },
        page: { type: "integer", description: "Page number (default 1)." },
      },
    },
  },
  {
    name: "amocrm_create_contact",
    description: "Create a new contact in amoCRM (supports phone and email shortcuts).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Full name of the contact." },
        first_name: { type: "string" },
        last_name: { type: "string" },
        phone: { type: "string", description: "Phone number (added as PHONE field)." },
        email: { type: "string", description: "Email address (added as EMAIL field)." },
        responsible_user_id: { type: "integer" },
        custom_fields_values: { type: "array", items: { type: "object" } },
      },
      required: ["name"],
    },
  },
  {
    name: "amocrm_update_contact",
    description: "Update an existing contact in amoCRM.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "integer", description: "Contact ID to update." },
        name: { type: "string" },
        first_name: { type: "string" },
        last_name: { type: "string" },
        custom_fields_values: { type: "array", items: { type: "object" } },
      },
      required: ["contact_id"],
    },
  },
  {
    name: "amocrm_link_contact_to_lead",
    description: "Link an existing contact to an existing lead.",
    inputSchema: {
      type: "object",
      properties: {
        lead_id: { type: "integer" },
        contact_id: { type: "integer" },
        is_main: { type: "boolean", description: "Set as main contact (default true)." },
      },
      required: ["lead_id", "contact_id"],
    },
  },
  {
    name: "amocrm_list_tasks",
    description: "List tasks in amoCRM, optionally filtered by entity or completion status.",
    inputSchema: {
      type: "object",
      properties: {
        entity_type: { type: "string", enum: ["leads", "contacts", "companies"] },
        entity_id: { type: "integer" },
        is_completed: { type: "boolean" },
        limit: { type: "integer" },
        page: { type: "integer" },
      },
    },
  },
  {
    name: "amocrm_create_task",
    description: "Create a task in amoCRM attached to a lead or contact.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Task description." },
        complete_till: {
          type: "integer",
          description: "Unix timestamp (seconds) deadline. Defaults to +24h.",
        },
        entity_id: { type: "integer", description: "Target entity ID." },
        entity_type: { type: "string", enum: ["leads", "contacts", "companies"] },
        task_type_id: { type: "integer", description: "1 = Call, 2 = Meeting, etc." },
        responsible_user_id: { type: "integer" },
      },
      required: ["text"],
    },
  },
  {
    name: "amocrm_list_notes",
    description: "List notes on a lead, contact, or company.",
    inputSchema: {
      type: "object",
      properties: {
        entity_type: { type: "string", enum: ["leads", "contacts", "companies"] },
        entity_id: { type: "integer" },
        limit: { type: "integer" },
      },
      required: ["entity_type", "entity_id"],
    },
  },
  {
    name: "amocrm_add_note",
    description: "Add a common text note to a lead, contact, or company.",
    inputSchema: {
      type: "object",
      properties: {
        entity_type: { type: "string", enum: ["leads", "contacts", "companies"] },
        entity_id: { type: "integer" },
        text: { type: "string", description: "Note text content." },
      },
      required: ["entity_type", "entity_id", "text"],
    },
  },
  {
    name: "amocrm_list_webhooks",
    description: "List configured amoCRM webhooks.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "amocrm_create_webhook",
    description: "Subscribe a destination URL to amoCRM webhook events.",
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", description: "HTTPS webhook receiver URL." },
        settings: {
          type: "array",
          items: { type: "string" },
          description: "Event types, e.g. ['add_lead', 'status_lead', 'update_lead'].",
        },
      },
      required: ["destination", "settings"],
    },
  },
  {
    name: "amocrm_delete_webhook",
    description: "Unsubscribe a webhook destination URL.",
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", description: "HTTPS webhook URL to delete." },
      },
      required: ["destination"],
    },
  },
];

async function handleToolCall(name, args = {}) {
  const amo = new AmoCRMClient();
  switch (name) {
    case "amocrm_account_info":
      return amo.getAccount();
    case "amocrm_list_pipelines":
      return amo.listPipelines();
    case "amocrm_list_custom_fields":
      return amo.listCustomFields(args.entity_type);
    case "amocrm_search_leads":
      return amo.searchLeads({
        query: args.query,
        limit: args.limit,
        page: args.page,
        withFields: args.with,
      });
    case "amocrm_get_lead":
      return amo.getLead(args.lead_id, args.with);
    case "amocrm_create_lead":
      return amo.createLead(args);
    case "amocrm_update_lead": {
      const { lead_id, ...rest } = args;
      return amo.updateLead(lead_id, rest);
    }
    case "amocrm_search_contacts":
      return amo.searchContacts(args);
    case "amocrm_create_contact":
      return amo.createContact(args);
    case "amocrm_update_contact": {
      const { contact_id, ...rest } = args;
      return amo.updateContact(contact_id, rest);
    }
    case "amocrm_link_contact_to_lead":
      return amo.linkContactToLead(args.lead_id, args.contact_id, args.is_main);
    case "amocrm_list_tasks":
      return amo.listTasks(args);
    case "amocrm_create_task":
      return amo.createTask(args);
    case "amocrm_list_notes":
      return amo.listNotes(args.entity_type, args.entity_id, args.limit);
    case "amocrm_add_note":
      return amo.addNote(args.entity_type, args.entity_id, args.text);
    case "amocrm_list_webhooks":
      return amo.listWebhooks();
    case "amocrm_create_webhook":
      return amo.createWebhook(args.destination, args.settings);
    case "amocrm_delete_webhook":
      return amo.deleteWebhook(args.destination);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;
  if (method === "notifications/initialized" || id === undefined) return;

  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "udirect-amocrm-mcp", version: "1.0.0" },
        },
      });
    } else if (method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
    } else if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (method === "tools/call") {
      const result = await handleToolCall(params?.name, params?.arguments);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (method === "tools/call") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err.message || String(err) }],
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err.message || String(err) },
      });
    }
  }
});
