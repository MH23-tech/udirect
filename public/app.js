const state = {
  view: "approvals",
  approvalFilter: "pending",
  overview: null,
  approvals: [],
  orders: [],
};

const DOC_LABELS = {
  invoice: "Invoice",
  packing_list: "Packing List",
  certificate_of_origin: "Certificate of Origin (CT-1)",
  export_declaration: "Export Declaration",
  client_contract: "Client Contract (Stamped)",
};

const CHANNEL_LABELS = {
  wechat_azamat: "WeChat · AZAMAT",
  wechat_logistic: "WeChat · Logistic",
  telegram: "Telegram · Client",
  whatsapp: "WhatsApp · KG",
  hitl_inbox: "Telegram · AI Inbox",
  web_simulator: "Test Inbox",
};

const PRESETS = {
  wechat: {
    channel: "wechat_azamat",
    sender: "Border Broker (CN)",
    chatId: "AZAMAT",
    text: "ZUBAYR33 报关单已出，车牌 B0P159，合同已盖章 (Export Declaration + Stamped Contract)",
  },
  telegram: {
    channel: "telegram",
    sender: "ISLAM (@islam97m)",
    chatId: "tg_439790894",
    text: "32 chi moshinadan 4 000 $ berildi",
  },
  whatsapp: {
    channel: "whatsapp",
    sender: "KG Border Warehouse",
    chatId: "wa_996995060001",
    text: "ZUBAYR33 Ошдан утди, фура KG711APM, водитель +996 995 060 001, вес 25100 кг, услуга водителя 7800$",
  },
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("is-open");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("is-open"), 3000);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function refreshAll() {
  const [ov, ap, or] = await Promise.all([
    api("/api/overview"),
    api(`/api/approvals${state.approvalFilter ? `?status=${state.approvalFilter}` : ""}`),
    api("/api/orders"),
  ]);
  state.overview = ov;
  state.approvals = ap.approvals || [];
  state.orders = or.orders || [];
  renderAll();
}

function renderAll() {
  const s = state.overview?.stats || {};
  const rt = state.overview?.runtime || {};

  document.getElementById("stat-pending").textContent = s.pending_approvals ?? 0;
  document.getElementById("stat-orders").textContent = s.active_orders ?? 0;
  document.getElementById("stat-docs").textContent = `${s.docs_verified ?? 0} / ${s.docs_total ?? 0}`;
  document.getElementById("stat-executed").textContent = s.executed_approvals ?? 0;

  const badge = document.getElementById("badge-pending");
  badge.textContent = s.pending_approvals ?? 0;
  badge.classList.toggle("is-zero", !s.pending_approvals);

  document.getElementById("runtime-pill").textContent = `AI: ${rt.ai_provider || "ready"} · Drive: ${rt.gdrive_mode || "mock"}`;

  renderApprovals();
  renderOrders();
}

function renderApprovals() {
  const container = document.getElementById("approvals-list");
  if (!state.approvals.length) {
    container.innerHTML = `
      <div class="empty-state">
        <strong>All clear.</strong><br />
        No ${esc(state.approvalFilter || "")} approval cards right now. Use <b>Test Inbox</b> or <b>Load Sample Orders</b> to try the workflow.
      </div>`;
    return;
  }

  container.innerHTML = state.approvals
    .map((a) => {
      const pct = Math.round((a.confidence || 0) * 100);
      const statusChip =
        a.status === "executed"
          ? `<span class="chip chip-ok">Executed</span>`
          : a.status === "rejected"
            ? `<span class="chip chip-err">Rejected</span>`
            : `<span class="chip chip-warn">Pending · ${pct}% match</span>`;

      const chLabel = CHANNEL_LABELS[a.source_channel] || a.source_channel || "Channel";
      const fields = a.proposed_payload?.order_fields || {};
      const kvItems = Object.entries(fields).map(
        ([k, v]) => `<div class="kv-pill"><span>${esc(k)}:</span><strong>${esc(v)}</strong></div>`
      );
      if (a.proposed_payload?.payment?.amount_usd) {
        kvItems.push(
          `<div class="kv-pill"><span>payment:</span><strong>$${Number(a.proposed_payload.payment.amount_usd).toLocaleString("en-US")}</strong></div>`
        );
      }
      for (const d of a.proposed_payload?.documents || []) {
        kvItems.push(
          `<div class="kv-pill"><span>doc:</span><strong>${esc(DOC_LABELS[d.doc_type] || d.doc_type)}</strong></div>`
        );
      }

      const warningsHtml = (a.warnings || [])
        .map((w) => `<div class="warning-banner">⚠ ${esc(w)}</div>`)
        .join("");

      const candidateButtons =
        a.status === "pending" && (a.candidate_orders || []).length > 1
          ? `<div class="chip-row">${a.candidate_orders
              .map(
                (c) =>
                  `<button class="btn btn-secondary btn-reassign" data-id="${a.id}" data-order-id="${c.order_id}">Use ${esc(c.order_code)}</button>`
              )
              .join("")}</div>`
          : "";

      const footerHtml =
        a.status === "pending"
          ? `
            <div class="card-footer">
              ${candidateButtons || `<span class="caption">Target: <strong>${esc(a.order_code || "Unmatched")}</strong></span>`}
              <div class="chip-row">
                <button class="btn btn-ghost btn-reject" data-id="${a.id}">Reject</button>
                <button class="btn btn-primary btn-approve" data-id="${a.id}">Approve & Execute</button>
              </div>
            </div>`
          : `
            <div class="card-footer">
              <span class="caption">Reviewed by ${esc(a.reviewed_by || "logistician")}</span>
              <span class="caption">${esc(a.execution_result?.amocrm_synced ? "Synced to amoCRM" : "Saved locally")}</span>
            </div>`;

      return `
        <article class="card">
          <div class="card-top">
            <div>
              <div class="chip-row">
                <span class="chip">${esc(chLabel)}</span>
                ${a.order_code ? `<span class="chip">${esc(a.order_code)}</span>` : ""}
                ${statusChip}
              </div>
              <h3 class="card-title">${esc(a.title)}</h3>
            </div>
            <span class="caption">#${a.id}</span>
          </div>

          <div class="source-quote">
            <div>${esc(a.summary)}</div>
            ${a.source_text_raw ? `<div class="raw">Original (${esc(a.source_sender || "sender")}): ${esc(a.source_text_raw)}</div>` : ""}
          </div>

          ${warningsHtml}
          ${kvItems.length ? `<div class="patch-grid">${kvItems.join("")}</div>` : ""}

          ${
            a.draft_reply_text !== null && a.draft_reply_text !== undefined
              ? `<label class="field">
                  <span>Draft Reply (${esc(chLabel)})</span>
                  <textarea class="reply-editor" id="reply-${a.id}" rows="2" ${a.status !== "pending" ? "disabled" : ""}>${esc(a.draft_reply_text)}</textarea>
                </label>`
              : ""
          }
          ${footerHtml}
        </article>`;
    })
    .join("");
}

function renderOrders() {
  const container = document.getElementById("orders-list");
  if (!state.orders.length) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <strong>No shipments loaded yet.</strong><br />
        Click <b>Load Sample Orders</b> above to preview the 5-document checklist right away.
      </div>`;
    return;
  }

  container.innerHTML = state.orders
    .map((o) => {
      const docs = (o.documents || []).filter((d) => DOC_LABELS[d.doc_type]);
      const balance = Math.max(0, Number(o.budget_usd || 0) - Number(o.paid_usd || 0));

      const docRows = docs
        .map((d) => {
          let pill = `<span class="chip">Missing</span>`;
          if (d.status === "verified") pill = `<span class="chip chip-ok">Verified</span>`;
          else if (d.status === "pending_stamp") pill = `<span class="chip chip-warn">Needs Stamp</span>`;
          else if (d.status === "mismatch") pill = `<span class="chip chip-err">Mismatch</span>`;

          const link = d.gdrive_url
            ? `<a href="${esc(d.gdrive_url)}" target="_blank" rel="noreferrer">Drive ↗</a>`
            : "";
          return `<div class="doc-row"><span>${esc(DOC_LABELS[d.doc_type])}</span><div class="chip-row">${link}${pill}</div></div>`;
        })
        .join("");

      return `
        <article class="card">
          <div class="card-top">
            <div>
              <div class="chip-row">
                <span class="chip">${esc(o.client_code)}</span>
                <span class="chip chip-ok">${esc(o.status_name)}</span>
              </div>
              <h3 class="card-title">${esc(o.order_code)}</h3>
            </div>
            ${o.gdrive_folder_url ? `<a class="caption" href="${esc(o.gdrive_folder_url)}" target="_blank" rel="noreferrer">Drive Folder ↗</a>` : ""}
          </div>
          <div class="order-route">${esc(o.origin_city || "China")} → Kyrgyzstan → ${esc(o.destination_city || "Uzbekistan")}</div>
          <div class="order-meta">
            <div><span>Trucks (CN / KG)</span>${esc(o.china_truck_no || "—")} / ${esc(o.kg_truck_no || "—")}</div>
            <div><span>Weight (CN / KG)</span>${o.weight_china_kg ? `${o.weight_china_kg} kg` : "—"} / ${o.weight_kg_kg ? `${o.weight_kg_kg} kg` : "—"}</div>
            <div><span>Driver Fee</span>${o.driver_fee_usd ? `$${o.driver_fee_usd}` : "—"}</div>
            <div><span>Paid / Balance</span>$${Number(o.paid_usd || 0).toLocaleString("en-US")} / $${balance.toLocaleString("en-US")}</div>
          </div>
          <div class="doc-list">${docRows}</div>
        </article>`;
    })
    .join("");
}

// Navigation tabs
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.view = btn.dataset.view;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("is-active", t === btn));
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("is-visible"));
    document.getElementById(`view-${state.view}`).classList.add("is-visible");
  });
});

// Approval filter segmented control
document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    state.approvalFilter = btn.dataset.filter;
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    await refreshAll();
  });
});

// Approval actions (Approve, Reject, Reassign)
document.getElementById("approvals-list").addEventListener("click", async (e) => {
  const approveBtn = e.target.closest(".btn-approve");
  if (approveBtn) {
    const id = approveBtn.dataset.id;
    const replyEl = document.getElementById(`reply-${id}`);
    approveBtn.disabled = true;
    try {
      await api(`/api/approvals/${id}/approve`, {
        method: "POST",
        body: JSON.stringify({
          draft_reply_text: replyEl ? replyEl.value : undefined,
        }),
      });
      showToast(`Approved & executed action #${id}`);
      await refreshAll();
    } catch (err) {
      showToast(err.message);
      approveBtn.disabled = false;
    }
    return;
  }

  const rejectBtn = e.target.closest(".btn-reject");
  if (rejectBtn) {
    const id = rejectBtn.dataset.id;
    await api(`/api/approvals/${id}/reject`, { method: "POST", body: JSON.stringify({}) });
    showToast(`Rejected action #${id}`);
    await refreshAll();
    return;
  }

  const reassignBtn = e.target.closest(".btn-reassign");
  if (reassignBtn) {
    const id = reassignBtn.dataset.id;
    const orderId = reassignBtn.dataset.orderId;
    await api(`/api/approvals/${id}/reassign`, {
      method: "POST",
      body: JSON.stringify({ order_id: Number(orderId) }),
    });
    showToast(`Reassigned action #${id}`);
    await refreshAll();
  }
});

// Seed sample orders & run watchdog
document.getElementById("btn-seed").addEventListener("click", async () => {
  await api("/api/seed-demo", { method: "POST", body: "{}" });
  showToast("Loaded sample UDirect orders (ZUBAYR33, ZUBAYR32, METAL24)");
  await refreshAll();
});

document.getElementById("btn-watchdog").addEventListener("click", async () => {
  const res = await api("/api/watchdog/run", { method: "POST", body: "{}" });
  showToast(`Watchdog checked orders — ${res.created} new alert card(s) queued`);
  await refreshAll();
});

// Simulator presets & submit
document.querySelectorAll(".preset-card").forEach((btn) => {
  btn.addEventListener("click", () => {
    const p = PRESETS[btn.dataset.preset];
    document.getElementById("sim-channel").value = p.channel;
    document.getElementById("sim-sender").value = p.sender;
    document.getElementById("sim-chat-id").value = p.chatId;
    document.getElementById("sim-text").value = p.text;
    showToast("Preset loaded — click Send to AI Brain");
  });
});

document.getElementById("sim-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const channel = document.getElementById("sim-channel").value;
  const sender_name = document.getElementById("sim-sender").value.trim();
  const chat_id = document.getElementById("sim-chat-id").value.trim();
  const text = document.getElementById("sim-text").value.trim();
  const fileInput = document.getElementById("sim-file");
  const attachments = [];

  if (fileInput.files?.[0]) {
    const f = fileInput.files[0];
    const base64 = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] || "");
      r.readAsDataURL(f);
    });
    attachments.push({ filename: f.name, mimeType: f.type, base64 });
  }

  if (!text && attachments.length === 0) {
    showToast("Enter a message or attach a document first");
    return;
  }

  try {
    await api("/api/ingest/simulate", {
      method: "POST",
      body: JSON.stringify({
        external_id: `sim_${Date.now()}`,
        channel,
        chat_id,
        sender_name,
        text,
        attachments,
      }),
    });
    showToast("AI Brain parsed message — Action Card added to Approvals");
    document.getElementById("sim-text").value = "";
    fileInput.value = "";
    // Switch straight to Approvals view
    document.querySelector('.tab[data-view="approvals"]').click();
    await refreshAll();
  } catch (err) {
    showToast(err.message);
  }
});

refreshAll().catch((err) => showToast(err.message));
