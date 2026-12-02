import fs from "node:fs";
import path from "node:path";
import { extractDocxText, extractXlsxText } from "./office-extract.js";

const MULTIMODAL_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export function inferMimeType(filename = "") {
  const ext = path.extname(filename).toLowerCase();
  const map = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".csv": "text/csv",
    ".txt": "text/plain",
  };
  return map[ext] || "application/octet-stream";
}

const DOC_SYSTEM_PROMPT = `You are UDirect Logistics AI Document Inspector (China -> Kyrgyzstan -> Uzbekistan freight).
Analyze the attached shipping document (Invoice, Packing List, Certificate of Origin / CT-1, Export Declaration, Client Contract, or Truck/Border Photo).
Return STRICT JSON with this shape:
{
  "doc_type": "invoice | packing_list | certificate_of_origin | export_declaration | client_contract | truck_photo | payment_receipt | other",
  "confidence": 0.0 to 1.0,
  "order_code_hint": "string or null (e.g. ZUBAYR33)",
  "client_name_hint": "string or null",
  "has_china_stamp": true | false | null (REQUIRED for client_contract: inspect visually for red/official Chinese company seal/stamp),
  "stamp_entity_name": "string or null",
  "translation_ru": "Concise 1-2 sentence Russian summary of what this document is",
  "extracted": {
    "invoice_no": "string or null",
    "contract_no": "string or null",
    "goods_description": "string or null",
    "total_cost_usd": number or null,
    "gross_weight_kg": number or null,
    "net_weight_kg": number or null,
    "volume_m3": number or null,
    "package_count": number or null,
    "china_truck_no": "string or null",
    "kg_truck_no": "string or null",
    "origin_city": "string or null",
    "destination_city": "string or null"
  }
}`;

export async function parseShippingDocument({
  aiProvider,
  filename,
  mimeType,
  buffer,
  localPath,
  contextText = "",
}) {
  const resolvedMime = mimeType || inferMimeType(filename);
  const fileBuf = buffer || (localPath && fs.existsSync(localPath) ? fs.readFileSync(localPath) : null);

  const userParts = [
    `Filename: ${filename || "unknown"}`,
    `MIME: ${resolvedMime}`,
    contextText ? `Surrounding message context:\n${contextText}` : "",
  ].filter(Boolean);

  if (fileBuf) {
    const ext = path.extname(filename || "").toLowerCase();
    if (ext === ".docx") {
      try {
        const text = extractDocxText(fileBuf);
        if (text) userParts.push(`Extracted DOCX content:\n${text.slice(0, 18000)}`);
      } catch (err) {
        userParts.push(`DOCX extraction note: ${err.message}`);
      }
    } else if (ext === ".xlsx") {
      try {
        const text = extractXlsxText(fileBuf);
        if (text) userParts.push(`Extracted XLSX rows:\n${text.slice(0, 18000)}`);
      } catch (err) {
        userParts.push(`XLSX extraction note: ${err.message}`);
      }
    } else if (ext === ".txt" || ext === ".csv") {
      userParts.push(`Text file content:\n${fileBuf.toString("utf8").slice(0, 18000)}`);
    } else if (MULTIMODAL_MIMES.has(resolvedMime) && aiProvider.name === "gemini") {
      userParts.push({
        inlineData: {
          mimeType: resolvedMime === "image/jpg" ? "image/jpeg" : resolvedMime,
          data: fileBuf.toString("base64"),
        },
      });
    }
  }

  const parsed = await aiProvider.generateStructured({
    systemPrompt: DOC_SYSTEM_PROMPT,
    userParts,
    tier: "fast",
  });

  return {
    doc_type: parsed.doc_type || "other",
    confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.85,
    order_code_hint: parsed.order_code_hint || null,
    client_name_hint: parsed.client_name_hint || null,
    has_china_stamp: parsed.has_china_stamp ?? null,
    stamp_entity_name: parsed.stamp_entity_name || null,
    translation_ru: parsed.translation_ru || `Документ: ${filename}`,
    extracted: parsed.extracted || {},
  };
}

/**
 * Cross-checks document consistency & weight discrepancies for an order.
 * Returns { status, warnings[] } to surface directly on the HITL Action Card.
 */
export function crossCheckOrderData({ order, incomingDoc = null, incomingFields = {}, weightTolerancePct = 2.0 }) {
  const warnings = [];
  let docStatus = "verified";

  // 1. Client Contract China-stamp verification
  if (incomingDoc?.doc_type === "client_contract") {
    if (incomingDoc.has_china_stamp === false) {
      docStatus = "pending_stamp";
      warnings.push("Client Contract is missing the Chinese factory/partner stamp — send to China WeChat group for stamping.");
    } else if (incomingDoc.has_china_stamp === null) {
      docStatus = "pending_stamp";
      warnings.push("Could not visually confirm China stamp on Client Contract — logistician should double-check.");
    }
  }

  // 2. Invoice vs Packing List weight/quantity consistency
  const existingDocs = new Map((order?.documents || []).map((d) => [d.doc_type, d]));
  const invoiceDoc = incomingDoc?.doc_type === "invoice" ? incomingDoc : existingDocs.get("invoice");
  const pckDoc = incomingDoc?.doc_type === "packing_list" ? incomingDoc : existingDocs.get("packing_list");

  const invWeight = Number(invoiceDoc?.extracted?.gross_weight_kg || 0);
  const pckWeight = Number(pckDoc?.extracted?.gross_weight_kg || 0);
  if (invWeight > 0 && pckWeight > 0) {
    const diff = Math.abs(invWeight - pckWeight);
    const pct = (diff / Math.max(invWeight, pckWeight)) * 100;
    if (pct > weightTolerancePct) {
      docStatus = "mismatch";
      warnings.push(
        `Invoice vs Packing List weight mismatch: Invoice ${invWeight} kg vs Packing List ${pckWeight} kg (${pct.toFixed(1)}% delta).`
      );
    }
  }

  const invQty = Number(invoiceDoc?.extracted?.package_count || 0);
  const pckQty = Number(pckDoc?.extracted?.package_count || 0);
  if (invQty > 0 && pckQty > 0 && invQty !== pckQty) {
    docStatus = "mismatch";
    warnings.push(`Package count mismatch: Invoice (${invQty}) vs Packing List (${pckQty}).`);
  }

  // 3. China weight vs Kyrgyzstan reloading weight discrepancy
  const weightCn = Number(incomingFields.weight_china_kg ?? order?.weight_china_kg ?? 0);
  const weightKg = Number(incomingFields.weight_kg_kg ?? order?.weight_kg_kg ?? 0);
  if (weightCn > 0 && weightKg > 0) {
    const diff = weightKg - weightCn;
    const pct = (Math.abs(diff) / weightCn) * 100;
    if (pct >= weightTolerancePct || Math.abs(diff) >= 400) {
      warnings.push(
        `China vs KG weight discrepancy: China ${weightCn} kg vs KG ${weightKg} kg (${diff > 0 ? "+" : ""}${diff} kg / ${pct.toFixed(1)}%). Verify cargo remainder!`
      );
    }
  }

  return { docStatus, warnings };
}
