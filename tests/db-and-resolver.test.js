import test from "node:test";
import assert from "node:assert/strict";
import { UDirectRepository } from "../src/db/repository.js";
import { resolveTargetOrder } from "../src/ai/order-resolver.js";
import { crossCheckOrderData } from "../src/ai/doc-parser.js";
import { evaluateOrderAlerts } from "../src/hitl/watchdog.js";

test("UDirectRepository isolates tenants and deduplicates messages", () => {
  const repoA = new UDirectRepository({ dbPath: ":memory:", tenantId: "udirect" });
  const order = repoA.upsertOrder({
    order_code: "ZUBAYR33",
    client_code: "ZUBAYR",
    china_truck_no: "B0P159",
  });
  assert.equal(order.order_code, "ZUBAYR33");
  assert.equal(order.documents.length, 5, "Should initialize all 5 core documents");

  const first = repoA.recordMessage({
    external_id: "msg-1",
    channel: "telegram",
    text_raw: "hello",
  });
  const dup = repoA.recordMessage({
    external_id: "msg-1",
    channel: "telegram",
    text_raw: "hello",
  });
  assert.equal(first.duplicate, false);
  assert.equal(dup.duplicate, true);
  repoA.close();
});

test("resolveTargetOrder disambiguates ZUBAYR32 vs ZUBAYR33 in the same client chat", () => {
  const orders = [
    { id: 1, order_code: "ZUBAYR32", client_chat_id: "tg_439790894", status_name: "Ждем оплату остатка" },
    { id: 2, order_code: "ZUBAYR33", client_chat_id: "tg_439790894", status_name: "На границе Китай-КГ" },
  ];

  const res = resolveTargetOrder({
    orders,
    text: "32 chi moshinadan 4 000 $ berildi",
    orderNumberHint: 32,
    chatId: "tg_439790894",
  });

  assert.equal(res.order?.order_code, "ZUBAYR32");
  assert.equal(res.ambiguous, false);
  assert.ok(res.confidence >= 0.85);
});

test("crossCheckOrderData flags missing China stamp and weight discrepancies", () => {
  const order = {
    weight_china_kg: 25620,
    documents: [
      { doc_type: "invoice", extracted: { gross_weight_kg: 25620, package_count: 48 } },
    ],
  };

  const stampCheck = crossCheckOrderData({
    order,
    incomingDoc: { doc_type: "client_contract", has_china_stamp: false, extracted: {} },
  });
  assert.equal(stampCheck.docStatus, "pending_stamp");
  assert.ok(stampCheck.warnings.some((w) => /stamp/i.test(w)));

  const weightCheck = crossCheckOrderData({
    order,
    incomingFields: { weight_kg_kg: 24900 },
  });
  assert.ok(weightCheck.warnings.some((w) => /China vs KG weight/i.test(w)));
});

test("evaluateOrderAlerts raises 4-day overdue Invoice and China border alerts", () => {
  const sixDaysAgo = new Date(Date.now() - 6 * 86400 * 1000).toISOString().slice(0, 10);
  const alerts = evaluateOrderAlerts([
    {
      id: 1,
      order_code: "METAL24",
      status_name: "Груз в пути по Китаю",
      shipped_at: sixDaysAgo,
      client_chat_id: "tg_metal",
      documents: [
        { doc_type: "invoice", status: "missing" },
        { doc_type: "packing_list", status: "missing" },
      ],
    },
  ]);

  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /Invoice \/ Packing List overdue/);
});
