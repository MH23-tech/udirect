import test from "node:test";
import assert from "node:assert/strict";
import { createAppServer } from "../src/server.js";
import { HeuristicFallbackProvider } from "../src/ai/provider.js";
import { GoogleDriveStorage } from "../src/storage/gdrive-storage.js";

test("End-to-end HITL flow: UI serves, simulator ingests 3 channels, approve executes & records payment", async () => {
  const server = createAppServer({
    dbPath: ":memory:",
    aiProvider: new HeuristicFallbackProvider(),
    driveStorage: new GoogleDriveStorage({ mode: "mock" }),
    enableTelegramBot: false,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Minimalistic Apple-style Web UI serves cleanly
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /UDirect — AI Logistician/);

    // 2. Seed sample orders (ZUBAYR33, ZUBAYR32, METAL24)
    const seedRes = await fetch(`${base}/api/seed-demo`, { method: "POST" });
    assert.equal(seedRes.status, 200);
    const seeded = await seedRes.json();
    assert.equal(seeded.orders.length, 3);

    // 3. Simulate Telegram Uzbek payment message for ZUBAYR32 (while ZUBAYR33 is also active!)
    const tgRes = await fetch(`${base}/api/ingest/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        external_id: "test-tg-pay-1",
        channel: "telegram",
        chat_id: "tg_439790894",
        sender_name: "ISLAM",
        text: "32 chi moshinadan 4 000 $ berildi",
      }),
    });
    assert.equal(tgRes.status, 201);
    const tgData = await tgRes.json();
    assert.equal(tgData.approval.order_code, "ZUBAYR32");
    assert.equal(tgData.approval.action_type, "payment_record");
    assert.equal(tgData.approval.proposed_payload.order_fields.status_name, undefined);

    // 4. Approve the payment action card and confirm ZUBAYR32 paid_usd increased by $4,000
    const appRes = await fetch(`${base}/api/approvals/${tgData.approval.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviewed_by: "dilshoda" }),
    });
    assert.equal(appRes.status, 200);
    const approved = await appRes.json();
    assert.equal(approved.approval.status, "executed");
    assert.equal(approved.approval.execution_result.payment_recorded, true);

    const ordersRes = await fetch(`${base}/api/orders?client=ZUBAYR`);
    const ordersJson = await ordersRes.json();
    const z32 = ordersJson.orders.find((o) => o.order_code === "ZUBAYR32");
    assert.equal(z32.paid_usd, 8900); // 4900 initial + 4000 approved payment

    // 5. Verify amoCRM webhook ignores excluded live-cattle ("Mol") pipeline 10219830
    const whRes = await fetch(`${base}/webhooks/amocrm`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "leads[status][0][id]=999&leads[status][0][pipeline_id]=10219830&leads[status][0][status_id]=111",
    });
    assert.equal(whRes.status, 200);
    const whData = await whRes.json();
    assert.equal(whData.received, 0);

    // 6. Verify Wazzup24 v3 webhook queues WhatsApp KG truck message asynchronously
    const wzRes = await fetch(`${base}/webhooks/wazzup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            messageId: "wz-kg-1",
            chatType: "whatsapp",
            chatId: "996995060001",
            contact: { name: "KG Warehouse", phone: "+996995060001" },
            text: "ZUBAYR33 Ошдан утди, фура KG711APM, вес 25100 кг, услуга водителя 7800$",
          },
        ],
      }),
    });
    assert.equal(wzRes.status, 200);
    const wzData = await wzRes.json();
    assert.equal(wzData.queued, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
