// Canonical amoCRM schema for UDirect Logistics (freight/cargo pipelines only).
// Live cattle ("Mol") pipelines are explicitly excluded per product spec.

export const IN_SCOPE_PIPELINES = {
  SALES: 8162226, // Воронка продаж
  TRANSPORT: 8169506, // Воронка перевозки (primary)
  RECEIVABLES: 8169518, // Дебиторские задолженности
};

export const EXCLUDED_PIPELINES = new Set([
  10219830, // Перевозка живого скота (Mol)
  10416842, // Продажа живого скота
]);

export function isPipelineInScope(pipelineId) {
  if (!pipelineId) return true;
  const id = Number(pipelineId);
  if (EXCLUDED_PIPELINES.has(id)) return false;
  return Object.values(IN_SCOPE_PIPELINES).includes(id);
}

// Known custom field IDs from UDirect's live amocrm.ru account.
// Run `npm run sync:schema` to inspect & refresh any unmapped field IDs from live amoCRM.
export const KNOWN_LEAD_FIELDS = {
  INVOICE_LINK: { id: 850183, name: "Ссылка инвойс" },
  EMFY_YD: { id: 851069, name: "Emfy YD" },
  PHOTO_TRUCK_CN: { id: 852633, name: "Фото фуры Китай" },
  VIDEO_TRUCK_CN: { id: 852635, name: "Видео фуры Китай" },
  PHOTO_TRUCK_KG: { id: 852637, name: "Фото фуры Кыргыз" },
  VIDEO_TRUCK_KG: { id: 852639, name: "Видео фуры Кыргыз" },
  PHOTO_RELOAD: { id: 852641, name: "Фото процесса перекидки" },
  VIDEO_RELOAD: { id: 852643, name: "Видео процесса перекидки" },
  CT1_LINK: { id: 853541, name: "СТ1" },
};

// The 5 core shipping documents along China -> Kyrgyzstan -> Uzbekistan
export const CORE_DOC_TYPES = [
  {
    key: "invoice",
    label: "Invoice",
    labelRu: "Инвойс",
    source: "Client (Telegram)",
    formats: ["pdf", "docx", "xlsx"],
    requiredByStage: "На границе Китай-КГ",
    dueAfterDepartureDays: 4,
    amoFieldId: KNOWN_LEAD_FIELDS.INVOICE_LINK.id,
  },
  {
    key: "packing_list",
    label: "Packing List",
    labelRu: "Упаковочный лист",
    source: "Client (Telegram)",
    formats: ["pdf", "docx", "xlsx"],
    requiredByStage: "На границе Китай-КГ",
    dueAfterDepartureDays: 4,
    amoFieldId: null,
  },
  {
    key: "certificate_of_origin",
    label: "Certificate of Origin (CT-1)",
    labelRu: "Сертификат происхождения (СТ-1)",
    source: "China (WeChat: Logistic)",
    formats: ["jpeg", "jpg", "png", "pdf"],
    requiredByStage: "Прошел кг (Эргаштом)",
    dueAfterDepartureDays: null,
    amoFieldId: KNOWN_LEAD_FIELDS.CT1_LINK.id,
  },
  {
    key: "export_declaration",
    label: "Export Declaration",
    labelRu: "Экспортная декларация",
    source: "China Border (WeChat: AZAMAT)",
    formats: ["pdf"],
    requiredByStage: "Пересек границу Китая",
    dueAfterDepartureDays: null,
    amoFieldId: null,
  },
  {
    key: "client_contract",
    label: "Client Contract (Stamped)",
    labelRu: "Контракт клиента (с печатью Китая)",
    source: "Client content + China stamp",
    formats: ["pdf"],
    requiredByStage: "Пересек границу Китая",
    dueAfterDepartureDays: null,
    amoFieldId: null,
  },
];

// Required fields matrix per stage in "Воронка перевозки" (from UDirect's Google Sheet)
export const TRANSPORT_STAGES = [
  { name: "Новая перевозка", required: ["urgent"] },
  { name: "В работе в Китае", required: ["urgent"] },
  {
    name: "Отгрузка подтверждена",
    required: ["urgent", "weight_china_kg", "china_truck_no", "photo_truck_cn", "video_truck_cn"],
  },
  {
    name: "Груз в пути по Китаю",
    required: ["urgent", "weight_china_kg", "china_truck_no", "photo_truck_cn", "video_truck_cn", "export_license"],
  },
  {
    name: "На границе Китай-КГ",
    required: ["china_truck_no", "border_arrival_at", "invoice", "driver_fee_usd"],
  },
  {
    name: "Пересек границу Китая",
    required: [
      "urgent",
      "weight_china_kg",
      "weight_kg_kg",
      "china_truck_no",
      "border_arrival_at",
      "kg_truck_no",
      "cargo_remainder",
      "photo_truck_kg",
      "video_truck_kg",
      "photo_reload",
      "video_reload",
      "export_declaration",
    ],
  },
  {
    name: "Прошел кг (Эргаштом)",
    required: [
      "urgent",
      "weight_china_kg",
      "weight_kg_kg",
      "china_truck_no",
      "border_arrival_at",
      "kg_truck_no",
      "cargo_remainder",
      "photo_truck_kg",
      "video_truck_kg",
      "photo_reload",
      "video_reload",
      "certificate_of_origin",
    ],
  },
  {
    name: "Прошел кг (Ош)",
    required: ["urgent", "weight_china_kg", "weight_kg_kg", "china_truck_no", "border_arrival_at", "kg_truck_no", "cargo_remainder"],
  },
  {
    name: "Пересек границу Уз",
    required: ["urgent", "weight_china_kg", "weight_kg_kg", "china_truck_no", "border_arrival_at", "kg_truck_no", "cargo_remainder", "uz_arrival_at"],
  },
  {
    name: "Ждем оплату остатка",
    required: ["urgent", "weight_china_kg", "weight_kg_kg", "china_truck_no", "border_arrival_at", "kg_truck_no", "cargo_remainder", "uz_arrival_at", "budget"],
  },
  {
    name: "Груз у клиента",
    required: ["urgent", "weight_china_kg", "weight_kg_kg", "china_truck_no", "border_arrival_at", "kg_truck_no", "cargo_remainder", "uz_arrival_at"],
  },
];
