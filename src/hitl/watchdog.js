/**
 * Proactive Logistics Watchdog.
 * Scans active orders and raises HITL Action Cards for:
 *  - Missing Invoice / Packing List >= 4 days after China departure ("Груз в пути по Китаю")
 *  - Missing China-stamped Client Contract or Export Declaration approaching border
 *  - Overdue remaining balance in "Ждем оплату остатка"
 */
export function evaluateOrderAlerts(orders, { now = new Date() } = {}) {
  const alerts = [];
  const nowMs = now.getTime();

  for (const order of orders || []) {
    const docsByType = new Map((order.documents || []).map((d) => [d.doc_type, d]));

    // 1. 4-day Invoice & Packing List rule
    if (order.shipped_at) {
      const shippedMs = Date.parse(order.shipped_at);
      if (!Number.isNaN(shippedMs)) {
        const daysInTransit = (nowMs - shippedMs) / (1000 * 60 * 60 * 24);
        const inv = docsByType.get("invoice");
        const pck = docsByType.get("packing_list");
        if (daysInTransit >= 4 && (inv?.status === "missing" || pck?.status === "missing")) {
          alerts.push({
            order_id: order.id,
            order_code: order.order_code,
            alert_key: `invoice_overdue_${order.order_code}`,
            severity: "warning",
            title: `${order.order_code} — Invoice / Packing List overdue (${Math.floor(daysInTransit)}d)`,
            summary: `Shipped ${Math.floor(daysInTransit)} days ago, but client has not sent Invoice/Packing List yet.`,
            draft_reply_channel: "telegram",
            draft_reply_chat_id: order.client_chat_id,
            draft_reply_text: `Assalomu alaykum! ${order.order_code} buyurtma bo'yicha Invoys va Packing List hali kelmadi. Iltimos, bugun yuborib bering, chegara hujjatlarini o'z vaqtida tayyorlashimiz kerak.`,
          });
        }
      }
    }

    // 2. Contract pending China stamp or Export Declaration missing near border
    const nearBorderStages = new Set(["На границе Китай-КГ", "Пересек границу Китая"]);
    if (nearBorderStages.has(order.status_name)) {
      const contract = docsByType.get("client_contract");
      const exportDecl = docsByType.get("export_declaration");
      if (contract?.status === "pending_stamp" || exportDecl?.status === "missing") {
        alerts.push({
          order_id: order.id,
          order_code: order.order_code,
          alert_key: `china_docs_${order.order_code}`,
          severity: "warning",
          title: `${order.order_code} — Missing China border docs`,
          summary: `Order is at "${order.status_name}" with missing Export Declaration or China stamp on Contract.`,
          draft_reply_channel: "wechat_azamat",
          draft_reply_chat_id: "AZAMAT",
          draft_reply_text: `你好！请问 ${order.order_code} 的报关单和盖章合同好了吗？货快到口岸了，麻烦尽快发一下，谢谢！`,
        });
      }
    }

    // 3. Unpaid balance in "Ждем оплату остатка"
    if (order.status_name === "Ждем оплату остатка") {
      const balance = Number(order.budget_usd || 0) - Number(order.paid_usd || 0);
      if (balance > 0 && order.payment_due_at && Date.parse(order.payment_due_at) < nowMs) {
        alerts.push({
          order_id: order.id,
          order_code: order.order_code,
          alert_key: `payment_overdue_${order.order_code}`,
          severity: "high",
          title: `${order.order_code} — Balance overdue ($${balance.toLocaleString("en-US")})`,
          summary: `Remaining balance of $${balance.toLocaleString("en-US")} is past due date (${order.payment_due_at}).`,
          draft_reply_channel: "telegram",
          draft_reply_chat_id: order.client_chat_id,
          draft_reply_text: `Assalomu alaykum! ${order.order_code} buyurtma bo'yicha $${balance.toLocaleString("en-US")} qoldiq to'lov muddati yetib keldi. Qachon o'tkazib bera olasiz?`,
        });
      }
    }
  }

  return alerts;
}
