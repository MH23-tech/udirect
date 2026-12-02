-- Multi-tenant SQLite schema for UDirect AI Logistician (PostgreSQL-portable)
-- Every business table carries tenant_id for future SaaS multi-tenancy.

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  amo_subdomain TEXT,
  amo_domain TEXT NOT NULL DEFAULT 'amocrm.ru',
  gdrive_root_id TEXT,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'udirect',
  amo_lead_id INTEGER,
  order_code TEXT NOT NULL,
  client_code TEXT NOT NULL,
  client_name TEXT,
  client_contact_id INTEGER,
  client_chat_id TEXT,
  pipeline_id INTEGER NOT NULL DEFAULT 8169506,
  status_id INTEGER,
  status_name TEXT NOT NULL DEFAULT 'В работе в Китае',
  origin_city TEXT,
  destination_city TEXT,
  cargo_type TEXT,
  china_truck_no TEXT,
  kg_truck_no TEXT,
  kg_driver_phone TEXT,
  driver_fee_usd REAL,
  budget_usd REAL,
  paid_usd REAL NOT NULL DEFAULT 0,
  weight_china_kg REAL,
  weight_kg_kg REAL,
  volume_m3 REAL,
  invoice_no TEXT,
  contract_no TEXT,
  shipped_at TEXT,
  border_arrival_at TEXT,
  uz_arrival_at TEXT,
  payment_due_at TEXT,
  gdrive_folder_id TEXT,
  gdrive_folder_url TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, order_code)
);

CREATE TABLE IF NOT EXISTS order_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'udirect',
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'missing', -- missing | draft | pending_stamp | verified | mismatch
  source_channel TEXT,
  original_filename TEXT,
  gdrive_file_id TEXT,
  gdrive_url TEXT,
  extracted_json TEXT NOT NULL DEFAULT '{}',
  has_china_stamp INTEGER, -- NULL | 0 | 1
  warnings_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, order_id, doc_type)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'udirect',
  external_id TEXT NOT NULL,
  channel TEXT NOT NULL, -- telegram | whatsapp | wechat_logistic | wechat_azamat | hitl_inbox | web_simulator
  chat_id TEXT,
  sender_name TEXT,
  sender_phone TEXT,
  direction TEXT NOT NULL DEFAULT 'inbound', -- inbound | outbound
  text_raw TEXT,
  text_translated TEXT,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  resolved_order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, channel, external_id)
);

CREATE TABLE IF NOT EXISTS approval_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'udirect',
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  trigger_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  action_type TEXT NOT NULL, -- crm_update | doc_file | stage_change | payment_record | outbound_reply | alert
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.0,
  candidate_orders_json TEXT NOT NULL DEFAULT '[]',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  proposed_payload_json TEXT NOT NULL DEFAULT '{}',
  draft_reply_text TEXT,
  draft_reply_channel TEXT,
  draft_reply_chat_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected | executed | failed
  telegram_message_id TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  execution_result_json TEXT,
  error_text TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'udirect',
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_usd REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  note TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'udirect',
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_orders_tenant_code ON orders(tenant_id, order_code);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_client ON orders(tenant_id, client_code);
CREATE INDEX IF NOT EXISTS idx_messages_tenant_chat ON messages(tenant_id, channel, chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_approvals_tenant_status ON approval_actions(tenant_id, status, created_at);
