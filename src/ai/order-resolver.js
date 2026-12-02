/**
 * Order Disambiguation Engine for UDirect.
 * Solves overlapping orders per repeat client (e.g., ZUBAYR28 / ZUBAYR32 / ZUBAYR33 in one Telegram chat).
 */
export function resolveTargetOrder({
  orders = [],
  text = "",
  extracted = {},
  orderCodeHint = null,
  orderNumberHint = null,
  chatId = null,
  senderPhone = null,
}) {
  if (!orders || orders.length === 0) {
    return {
      order: null,
      confidence: 0,
      ambiguous: false,
      candidates: [],
      reason: "No active orders in local database yet.",
    };
  }

  const scores = new Map();
  const reasons = new Map();
  const addScore = (order, pts, reason) => {
    scores.set(order.id, (scores.get(order.id) || 0) + pts);
    const list = reasons.get(order.id) || [];
    list.push(reason);
    reasons.set(order.id, list);
  };

  const upperText = String(text || "").toUpperCase();
  const normPhone = String(senderPhone || "").replace(/\D/g, "");

  for (const order of orders) {
    const code = String(order.order_code || "").toUpperCase();
    const seqMatch = code.match(/(\d+)$/);
    const seqNum = seqMatch ? Number(seqMatch[1]) : null;

    // 1. Exact order code match in hint or raw text (highest confidence)
    if (orderCodeHint && String(orderCodeHint).toUpperCase() === code) {
      addScore(order, 100, `Exact order code hint (${code})`);
    } else if (code && upperText.includes(code)) {
      addScore(order, 95, `Order code "${code}" mentioned in message`);
    }

    // 2. Same client chat + explicit order sequence number (e.g., "32 chi moshinadan" -> ZUBAYR32)
    const sameChat = chatId && order.client_chat_id && String(order.client_chat_id) === String(chatId);
    if (sameChat) {
      addScore(order, 20, "Matched client chat thread");
    }

    if (orderNumberHint !== null && orderNumberHint !== undefined && seqNum === Number(orderNumberHint)) {
      addScore(order, sameChat ? 85 : 55, `Matched order sequence #${orderNumberHint}`);
    }

    // 3. Truck plate match (China or KG)
    if (
      extracted.china_truck_no &&
      order.china_truck_no &&
      extracted.china_truck_no.toUpperCase() === order.china_truck_no.toUpperCase()
    ) {
      addScore(order, 90, `Matched China truck ${order.china_truck_no}`);
    }
    if (
      extracted.kg_truck_no &&
      order.kg_truck_no &&
      extracted.kg_truck_no.toUpperCase() === order.kg_truck_no.toUpperCase()
    ) {
      addScore(order, 90, `Matched KG truck ${order.kg_truck_no}`);
    }

    // 4. KG driver phone match
    const orderDriverPhone = String(order.kg_driver_phone || "").replace(/\D/g, "");
    const extDriverPhone = String(extracted.kg_driver_phone || "").replace(/\D/g, "");
    if (orderDriverPhone && ((extDriverPhone && orderDriverPhone === extDriverPhone) || (normPhone && orderDriverPhone === normPhone))) {
      addScore(order, 85, `Matched KG driver phone ${order.kg_driver_phone}`);
    }

    // 5. Invoice / Contract number match
    if (extracted.invoice_no && order.invoice_no && extracted.invoice_no.toUpperCase() === order.invoice_no.toUpperCase()) {
      addScore(order, 90, `Matched Invoice № ${order.invoice_no}`);
    }
    if (extracted.contract_no && order.contract_no && extracted.contract_no.toUpperCase() === order.contract_no.toUpperCase()) {
      addScore(order, 90, `Matched Contract № ${order.contract_no}`);
    }
  }

  const ranked = orders
    .map((o) => ({
      order: o,
      score: scores.get(o.id) || 0,
      reasons: reasons.get(o.id) || [],
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.order.id - a.order.id);

  if (ranked.length === 0) {
    // Fallback: list top 3 most recent active orders as manual candidates
    const recent = orders.slice(0, 3).map((o) => ({
      order_id: o.id,
      order_code: o.order_code,
      status_name: o.status_name,
      score: 0,
    }));
    return {
      order: null,
      confidence: 0.25,
      ambiguous: true,
      candidates: recent,
      reason: "No direct order code, truck plate, or chat match found — logistician should choose order.",
    };
  }

  const top = ranked[0];
  const second = ranked[1];
  const gap = second ? top.score - second.score : top.score;

  let confidence = Math.min(0.99, Math.max(0.4, top.score / 110));
  const ambiguous = top.score < 70 || (Boolean(second) && gap < 25);
  if (ambiguous) {
    confidence = Math.min(confidence, 0.68);
  }

  return {
    order: top.order,
    confidence: Number(confidence.toFixed(2)),
    ambiguous,
    candidates: ranked.slice(0, 4).map((r) => ({
      order_id: r.order.id,
      order_code: r.order.order_code,
      status_name: r.order.status_name,
      score: r.score,
    })),
    reason: top.reasons.join("; "),
  };
}
