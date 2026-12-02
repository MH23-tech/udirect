#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { AmoCRMClient, PROJECT_ROOT } from "../src/amocrm/client.js";
import { isPipelineInScope } from "../src/config/amocrm-schema.js";

async function main() {
  const amo = new AmoCRMClient();
  const [pipelinesRes, fieldsRes] = await Promise.all([
    amo.listPipelines(),
    amo.listCustomFields("leads"),
  ]);

  const pipelines = (pipelinesRes?._embedded?.pipelines || [])
    .filter((p) => isPipelineInScope(p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      statuses: (p._embedded?.statuses || []).map((s) => ({
        id: s.id,
        name: s.name,
        sort: s.sort,
      })),
    }));

  const fields = (fieldsRes?._embedded?.custom_fields || []).map((f) => ({
    id: f.id,
    name: f.name,
    type: f.type,
    code: f.code || null,
  }));

  const snapshot = {
    fetched_at: new Date().toISOString(),
    pipelines,
    lead_custom_fields: fields,
  };

  const outPath = path.join(PROJECT_ROOT, ".amocrm-schema.json");
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2));
  console.log(`Saved live amoCRM schema snapshot to ${outPath}`);
  console.log(`In-scope pipelines: ${pipelines.map((p) => `${p.name} (${p.id})`).join(", ")}`);
  console.log(`Lead custom fields: ${fields.length}`);
}

main().catch((err) => {
  console.error("Failed to sync amoCRM schema:", err.message);
  process.exit(1);
});
