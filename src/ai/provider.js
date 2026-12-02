import { loadDotEnv } from "../amocrm/client.js";

/**
 * Model-agnostic AIProvider interface.
 * Primary implementation: GeminiProvider (Gemini 2.5 Flash for fast chat/OCR, Pro for deep checks).
 * Includes HeuristicFallbackProvider so local dev & automated tests run seamlessly without an API key.
 */
export class GeminiProvider {
  constructor({
    apiKey,
    fastModel = process.env.GEMINI_FAST_MODEL || "gemini-2.5-flash",
    reasoningModel = process.env.GEMINI_REASONING_MODEL || "gemini-2.5-pro",
    fetchImpl = fetch,
  } = {}) {
    loadDotEnv();
    this.apiKey = (apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
    this.fastModel = fastModel;
    this.reasoningModel = reasoningModel;
    this.fetchImpl = fetchImpl;
  }

  get isConfigured() {
    return Boolean(this.apiKey && this.apiKey !== "YOUR_GEMINI_API_KEY");
  }

  get name() {
    return "gemini";
  }

  async generateStructured({ systemPrompt, userParts, tier = "fast", temperature = 0.1 }) {
    if (!this.isConfigured) {
      throw new Error("GEMINI_API_KEY is not configured");
    }
    const model = tier === "reasoning" ? this.reasoningModel : this.fastModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const parts = (userParts || []).map((p) => {
      if (typeof p === "string") return { text: p };
      if (p.inlineData) {
        return {
          inline_data: {
            mime_type: p.inlineData.mimeType,
            data: p.inlineData.data,
          },
        };
      }
      return p;
    });

    const body = {
      system_instruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature,
        responseMimeType: "application/json",
      },
    };

    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(`Gemini API ${res.status}: ${JSON.stringify(data)}`);
    }

    const rawText =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "{}";

    return parseJsonLoose(rawText);
  }
}

export function parseJsonLoose(rawText) {
  const cleaned = String(rawText || "{}")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Deterministic fallback provider used when GEMINI_API_KEY is not configured yet
 * (useful for offline unit tests and local UI exploration).
 */
export class HeuristicFallbackProvider {
  get isConfigured() {
    return true;
  }

  get name() {
    return "heuristic-local";
  }

  async generateStructured({ userParts }) {
    const joined = (userParts || [])
      .map((p) => (typeof p === "string" ? p : p.text || ""))
      .join("\n");
    return heuristicAnalyzeText(joined);
  }
}

export function heuristicAnalyzeText(text) {
  const raw = String(text || "");
  const lower = raw.toLowerCase();

  // Order code hint (e.g., ZUBAYR33, CHA14, METAL08)
  const fullCodeMatch = raw.match(/\b([A-Z]{2,12}\d{1,4})\b/);
  const numHintMatch =
    raw.match(/\b(\d{1,3})\s*[- ]?(?:chi|чи)\s*(?:moshina|mashina|машин|заказ|buyurtma)/i) ||
    raw.match(/(?:заказ|order|№|#)\s*(\d{1,3})\b/i);

  // Truck plates
  const cnTruckMatch = raw.match(/\b([A-Z]\d[A-Z]\d{3}|[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{5})\b/);
  const kgTruckMatch = raw.match(/\b(KG\d{2,4}[A-Z]{2,3}|\d{2}KG\d{3}[A-Z]{2,3})\b/i);

  // Phone (+996... or +998...)
  const phoneMatch = raw.match(/(\+?996[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{3}|\+?998[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2})/);

  // Weight in kg or tons
  let weightKg = null;
  const kgMatch = raw.match(/(?:вес|weight|вазн|груз|重量)[^\d]{0,12}(\d{1,3}[ ,.]?\d{3})\s*(?:кг|kg)?/i) ||
    raw.match(/\b(\d{4,5})\s*(?:кг|kg)\b/i);
  if (kgMatch) {
    weightKg = Number(kgMatch[1].replace(/[ ,.]/g, ""));
  } else {
    const tonMatch = raw.match(/\b(\d{1,2}(?:[.,]\d+)?)\s*(?:ton|тонн|т\b)/i);
    if (tonMatch) weightKg = Math.round(Number(tonMatch[1].replace(",", ".")) * 1000);
  }

  // Driver fee
  let driverFeeUsd = null;
  const feeMatch = raw.match(/(?:услуга|водитель|хайдовчи|тулови|driver fee|ставка)[^\d]{0,18}(\d{3,5})\s*\$?/i);
  if (feeMatch) driverFeeUsd = Number(feeMatch[1]);

  // Payment amount
  let paymentUsd = null;
  const payMatch =
    raw.match(/(\d{1,3}(?:[ ,]\d{3})+|\d{3,6})\s*(?:\$|usd|доллар)/i) ||
    raw.match(/(?:berildi|to'landi|оплат|перевел|дал|оплачено)[^\d]{0,15}(\d{1,3}(?:[ ,]\d{3})+|\d{3,6})/i);
  if (payMatch && /(berildi|to'landi|оплат|перевел|остаток|долг|paid|payment)/i.test(raw)) {
    paymentUsd = Number(payMatch[1].replace(/[ ,]/g, ""));
  }

  // Document classification hints
  let docType = null;
  if (/(export[\s_-]*decl|экспортн\w*\s+деклар|报关单)/i.test(raw)) docType = "export_declaration";
  else if (/(certificate[\s_-]*of[\s_-]*origin|ст-?1|ct-?1|产地证|原产地)/i.test(raw)) docType = "certificate_of_origin";
  else if (/(packing[\s_-]*list|pck[\s_-]*list|упаковочн|装箱单)/i.test(raw)) docType = "packing_list";
  else if (/(contract|контракт|договор|合同)/i.test(raw)) docType = "client_contract";
  else if (/(invoice|инвойс|发票)/i.test(raw)) docType = "invoice";

  // Stamp detection hint
  let hasChinaStamp = null;
  if (/(stamp|печать|盖章|已盖章|stamped)/i.test(raw)) {
    hasChinaStamp = !/(no stamp|без печати|未盖章|missing stamp)/i.test(raw);
  }

  // Stage hint (word-boundary safe so Uzbek "moshinadan" does not match "osh")
  let suggestedStage = null;
  if (/(?:^|\s)(?:ошдан|oshdan|osh)(?:\s|$|[.,!])|прошел\s+кг\s*\(?ош/i.test(raw)) suggestedStage = "Прошел кг (Ош)";
  else if (/(?:эргаштом|иркештам|ergashtom|irkeshtam)/i.test(raw)) suggestedStage = "Прошел кг (Эргаштом)";
  else if (/(?:пересек\s+границу\s+уз|узбек\w*\s+чегар|uz\s*border)/i.test(raw)) suggestedStage = "Пересек границу Уз";
  else if (/(?:пересек\s+границу\s+кит|хитой\s+чегар)/i.test(raw)) suggestedStage = "Пересек границу Китая";
  else if (/(?:报关单已出|отгруж|загруж|\bloaded\b|вышел|выехал)/i.test(raw)) suggestedStage = "Груз в пути по Китаю";

  // Intent
  let intent = "status_update";
  if (paymentUsd) intent = "payment_confirmation";
  else if (docType) intent = "document_submission";
  else if (kgTruckMatch || driverFeeUsd) intent = "kg_truck_update";
  else if (cnTruckMatch) intent = "china_truck_update";

  // Simple translation note
  let translation = raw.trim();
  if (/berildi/i.test(raw) && paymentUsd) {
    translation = `Клиент подтвердил оплату $${paymentUsd.toLocaleString("en-US")}${numHintMatch ? ` по заказу #${numHintMatch[1]}` : ""}.`;
  } else if (/报关单/i.test(raw)) {
    translation = `Партнёр в Китае сообщил о выпуске экспортной декларации${cnTruckMatch ? ` (фура Китай: ${cnTruckMatch[1]})` : ""}${hasChinaStamp ? " и подтвердил печать на контракте" : ""}.`;
  } else if (kgTruckMatch) {
    translation = `Склад/водитель КГ: фура ${kgTruckMatch[1].toUpperCase()}${phoneMatch ? `, тел. ${phoneMatch[1]}` : ""}${weightKg ? `, вес ${weightKg} кг` : ""}${driverFeeUsd ? `, услуга водителя $${driverFeeUsd}` : ""}.`;
  }

  return {
    intent,
    translation_ru: translation,
    order_code_hint: fullCodeMatch ? fullCodeMatch[1].toUpperCase() : null,
    order_number_hint: numHintMatch ? Number(numHintMatch[1]) : null,
    doc_type: docType,
    has_china_stamp: hasChinaStamp,
    extracted: {
      china_truck_no: cnTruckMatch ? cnTruckMatch[1].toUpperCase() : null,
      kg_truck_no: kgTruckMatch ? kgTruckMatch[1].toUpperCase() : null,
      kg_driver_phone: phoneMatch ? phoneMatch[1].replace(/\s+/g, " ").trim() : null,
      driver_fee_usd: driverFeeUsd,
      weight_kg: weightKg,
      payment_usd: paymentUsd,
      invoice_no: raw.match(/(?:invoice|инвойс)\s*(?:no\.?|№|#)?\s*([A-Z0-9-]{4,20})/i)?.[1] || null,
      contract_no: raw.match(/(?:contract|контракт)\s*(?:no\.?|№|#)?\s*([A-Z0-9-]{4,20})/i)?.[1] || null,
      total_cost_usd:
        !paymentUsd && raw.match(/(?:total|итого|сумма|cost)[^\d]{0,12}(\d{1,3}(?:[ ,]\d{3})+|\d{3,7})/i)
          ? Number(
              raw
                .match(/(?:total|итого|сумма|cost)[^\d]{0,12}(\d{1,3}(?:[ ,]\d{3})+|\d{3,7})/i)[1]
                .replace(/[ ,]/g, "")
            )
          : null,
    },
    suggested_stage: suggestedStage,
    draft_reply: buildDefaultDraftReply({ intent, orderCode: fullCodeMatch?.[1], numHint: numHintMatch?.[1], paymentUsd, lower }),
  };
}

function buildDefaultDraftReply({ intent, orderCode, numHint, paymentUsd, lower }) {
  if (intent === "payment_confirmation" && paymentUsd) {
    const label = orderCode || (numHint ? `#${numHint}` : "");
    return `Raxmat! ${label ? `${label} bo'yicha ` : ""}$${paymentUsd.toLocaleString("en-US")} to'lov qabul qilindi va hisobga olindi.`;
  }
  if (/[\u4e00-\u9fff]/.test(lower)) {
    return "收到，非常感谢！文件已核对并归档。";
  }
  if (intent === "kg_truck_update") {
    return "Принято, данные по кыргызской фуре и водителю внесли в систему. Спасибо!";
  }
  return null;
}

export function createAIProvider(opts = {}) {
  const gemini = new GeminiProvider(opts);
  if (gemini.isConfigured && opts.forceFallback !== true) {
    return gemini;
  }
  return new HeuristicFallbackProvider();
}
