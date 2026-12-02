#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadDotEnv } from "../src/amocrm/client.js";

loadDotEnv();

const SOURCES_ROOT =
  process.env.UDIRECT_SOURCES_DIR ||
  "/Users/uzmacbook/secondbrain TG Obsidian/10_Sources";

const REPORT_DIR = path.join(PROJECT_ROOT, "data", "reports");
const REPORT_PATH = path.join(REPORT_DIR, "udirect-radar-latest.md");

const ORDER_CODE_RE =
  /\b(?:AL|ZUBAYR|SF|DM|ABDU|CHA|METAL|SQUQ|DOS|MF|RV|SHOK|HOLAR|ELEGANT|AGRO|MILKY|HOUSE)\d+\b/gi;
const KG_TRUCK_RE = /\b(?:\d{2})?KG\s?\d{3}[A-Z]{2,3}\b/gi;
const PAYMENT_RE =
  /\b(berildi|to['’`]?lov|тулов|оплат\w*|перевод\w*|долг\w*|остат\w*|pul|avans|аванс)\b|\$\s*\d|\d[\d\s.,]*\s*(?:\$|usd)/i;

const ROUTINE_CATEGORIES = [
  {
    key: "docs",
    label: "Документы (инвойс, СТ1, декларация, packing, PDF)",
    re: /(инвойс|invoice|ст1|ct1|декларац|packing|пакинг|\.pdf|документ)/i,
  },
  {
    key: "border",
    label: "Граница и таможня (чегара, Эргаштом, Ош, Дустлик, Коратой, дозвол)",
    re: /(границ|чегара|chegara|эргаштом|ergashtom|ош\b|osh\b|дустлик|dustlik|коратой|qoratoy|дозвол|razreshen|таможн|bojxona)/i,
  },
  {
    key: "transload",
    label: "Перекидка и вес/объём (перекидк, вес, тон, куб, m3, фура)",
    re: /(перекид|perekid|вес|весит|тонн?|ton\b|куб|kub\b|m\^?3|фур[ауы]|грузовик|moshina)/i,
  },
  {
    key: "payments",
    label: "Оплаты и дебиторка (оплат, berildi, $, usd, тулов, долг, остаток)",
    re: PAYMENT_RE,
  },
  {
    key: "status",
    label: "Запросы статуса «где груз» (где, каерда, qayerda, когда, качон, статус)",
    re: /\b(где|каерда|qayerda|qayerga|когда|качон|qachon|статус|status|yetib|келди|keldi)\b/i,
  },
];

function parseMarkdownTable(content) {
  const lines = content.split(/\r?\n/);
  const rows = [];
  let headers = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) {
      if (headers) break;
      continue;
    }
    const cells = trimmed
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());

    if (!headers) {
      headers = cells;
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;

    const row = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = cells[i] ?? "";
    }
    rows.push(row);
  }
  return rows;
}

function extractOrderCodes(text) {
  if (!text) return [];
  const matches = text.match(ORDER_CODE_RE) || [];
  return [...new Set(matches.map((m) => m.toUpperCase()))];
}

function extractTrucks(text) {
  if (!text) return [];
  const matches = text.match(KG_TRUCK_RE) || [];
  return [...new Set(matches.map((m) => m.replace(/\s+/g, "").toUpperCase()))];
}

function parseChatFile(filePath, sourceFolder) {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);

  const meta = {
    source: sourceFolder,
    fileName: path.basename(filePath),
    chat: path.basename(filePath, ".md"),
    type: "unknown",
    period: "",
    title: path.basename(filePath, ".md"),
  };

  let idx = 0;
  if (lines[0]?.trim() === "---") {
    idx = 1;
    while (idx < lines.length && lines[idx].trim() !== "---") {
      const m = lines[idx].match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (m) {
        const key = m[1];
        const val = m[2].replace(/^["']|["']$/g, "").trim();
        if (key in meta) meta[key] = val;
      }
      idx++;
    }
    idx++;
  }

  for (let i = idx; i < Math.min(lines.length, idx + 10); i++) {
    const h1 = lines[i].match(/^#\s+(.+)$/);
    if (h1) {
      meta.title = h1[1].trim();
      break;
    }
  }

  const messages = [];
  let currentDate = "";
  let currentMsg = null;

  for (let i = idx; i < lines.length; i++) {
    const line = lines[i];
    const dateMatch = line.match(/^##\s+(\d{4}-\d{2}-\d{2})\s*$/);
    if (dateMatch) {
      currentDate = dateMatch[1];
      currentMsg = null;
      continue;
    }

    const msgMatch = line.match(/^\*\*(.+?)\*\*\s+(\d{2}:\d{2}):\s*(.*)$/);
    if (msgMatch) {
      currentMsg = {
        date: currentDate || "1970-01-01",
        time: msgMatch[2],
        sender: msgMatch[1].trim(),
        text: msgMatch[3].trim(),
      };
      messages.push(currentMsg);
    } else if (currentMsg && line.trim()) {
      const cleaned = line.replace(/^>\s?/, "").trim();
      if (cleaned) {
        currentMsg.text = currentMsg.text
          ? `${currentMsg.text} ${cleaned}`
          : cleaned;
      }
    }
  }

  const headerContext = `${meta.fileName} ${meta.chat} ${meta.title}`;
  const orderCodes = new Set(extractOrderCodes(headerContext));
  const trucks = new Set(extractTrucks(headerContext));

  for (const m of messages) {
    for (const code of extractOrderCodes(m.text)) orderCodes.add(code);
    for (const tr of extractTrucks(m.text)) trucks.add(tr);
  }

  const datedMsgs = messages.filter((m) => m.date !== "1970-01-01");
  const lastMsg = datedMsgs[datedMsgs.length - 1] || messages[messages.length - 1] || null;

  return {
    ...meta,
    messages,
    orderCodes: [...orderCodes],
    trucks: [...trucks],
    lastDate: lastMsg?.date || "",
    lastMessages: messages.slice(-2),
  };
}

function truncate(str, max = 160) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function escapePipe(str) {
  return String(str || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function main() {
  const amoDir = path.join(SOURCES_ROOT, "amocrm");
  if (!fs.existsSync(amoDir)) {
    throw new Error(`Папка amoCRM не найдена: ${amoDir}`);
  }

  const pipelineFiles = [
    "Сделки — Воронка перевозки.md",
    "Сделки — Дебиторские задолженности.md",
    "Сделки — Воронка продаж.md",
    "Сделки — Перевозка живого скота.md",
    "Сделки — Продажа живого скота.md",
  ];

  const pipelinesSummary = [];
  const dealsByFile = {};

  for (const fileName of pipelineFiles) {
    const p = path.join(amoDir, fileName);
    if (!fs.existsSync(p)) continue;
    const rows = parseMarkdownTable(fs.readFileSync(p, "utf8"));
    dealsByFile[fileName] = rows;
    pipelinesSummary.push({
      name: fileName.replace(/^Сделки — /, "").replace(/\.md$/, ""),
      count: rows.length,
    });
  }

  const debtorsRows = dealsByFile["Сделки — Дебиторские задолженности.md"] || [];
  const debtorsWithoutAmount = debtorsRows.filter(
    (r) => !r["Сумма"] || r["Сумма"] === "0"
  );

  const overduePath = path.join(amoDir, "Задачи — просроченные.md");
  const overdueRows = fs.existsSync(overduePath)
    ? parseMarkdownTable(fs.readFileSync(overduePath, "utf8"))
    : [];
  const overdueByManager = new Map();
  for (const r of overdueRows) {
    const mgr = r["Менеджер"] || "Без менеджера";
    overdueByManager.set(mgr, (overdueByManager.get(mgr) || 0) + 1);
  }

  // Parse chats from whatsapp-udirect and telegram-udirect
  const chats = [];
  for (const folder of ["whatsapp-udirect", "telegram-udirect"]) {
    const dir = path.join(SOURCES_ROOT, folder);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
      chats.push(parseChatFile(path.join(dir, ent.name), folder));
    }
  }

  // Index chats by order code
  const chatsByOrder = new Map();
  for (const ch of chats) {
    for (const code of ch.orderCodes) {
      if (!chatsByOrder.has(code)) chatsByOrder.set(code, []);
      chatsByOrder.get(code).push(ch);
    }
  }

  // Match active deals from Воронка перевозки & Дебиторские задолженности
  const activeDealRows = [
    ...(dealsByFile["Сделки — Воронка перевозки.md"] || []).map((r) => ({
      ...r,
      pipeline: "Воронка перевозки",
    })),
    ...debtorsRows.map((r) => ({
      ...r,
      pipeline: "Дебиторские задолженности",
    })),
  ];

  const dealMatches = [];
  for (const d of activeDealRows) {
    const orderMatch = (d["Поля"] || "").match(/Номер заказа:\s*([^;]+)/i);
    const rawCode = orderMatch ? orderMatch[1].trim() : d["Сделка"];
    const codes = extractOrderCodes(`${rawCode} ${d["Сделка"]}`);
    if (codes.length === 0) continue;

    const matchedChats = [];
    for (const c of codes) {
      for (const ch of chatsByOrder.get(c) || []) {
        if (!matchedChats.includes(ch)) matchedChats.push(ch);
      }
    }
    if (matchedChats.length === 0) continue;

    matchedChats.sort((a, b) => (b.lastDate || "").localeCompare(a.lastDate || ""));
    const topChat = matchedChats[0];
    const crmUpdated = (d["Обновлена"] || "").slice(0, 10);
    const hasNewerChat = Boolean(topChat.lastDate && crmUpdated && topChat.lastDate > crmUpdated);

    dealMatches.push({
      deal: d["Сделка"],
      code: codes[0],
      pipeline: d.pipeline,
      stage: d["Этап"],
      amount: d["Сумма"] || "—",
      crmUpdated: d["Обновлена"] || "",
      chatName: topChat.title,
      chatSource: topChat.source,
      chatLastDate: topChat.lastDate,
      hasNewerChat,
      snippets: topChat.lastMessages.map((m) =>
        truncate(`[${m.date} ${m.time}] ${m.sender}: ${m.text}`, 140)
      ),
    });
  }

  // Determine newest valid date across all messages (capped cleanly to handle future-dated exports)
  let maxDateStr = "1970-01-01";
  for (const ch of chats) {
    for (const m of ch.messages) {
      if (m.date !== "1970-01-01" && m.date > maxDateStr) {
        maxDateStr = m.date;
      }
    }
  }
  const refDateMs = Date.parse(`${maxDateStr}T00:00:00Z`) || Date.now();
  const cutoffDateStr = new Date(refDateMs - 30 * 86400 * 1000)
    .toISOString()
    .slice(0, 10);

  const paymentMentions = [];
  const routineCounts = Object.fromEntries(ROUTINE_CATEGORIES.map((c) => [c.key, 0]));
  let totalMessages = 0;

  for (const ch of chats) {
    for (const m of ch.messages) {
      totalMessages++;
      for (const cat of ROUTINE_CATEGORIES) {
        if (cat.re.test(m.text)) {
          routineCounts[cat.key]++;
        }
      }
      if (m.date >= cutoffDateStr && PAYMENT_RE.test(m.text)) {
        paymentMentions.push({
          date: m.date,
          time: m.time,
          source: ch.source,
          chat: ch.title,
          sender: m.sender,
          text: truncate(m.text, 160),
        });
      }
    }
  }

  paymentMentions.sort((a, b) =>
    `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)
  );
  const topPayments = paymentMentions.slice(0, 30);

  const allTrucks = new Set();
  for (const ch of chats) {
    for (const t of ch.trucks) allTrucks.add(t);
  }

  // Build Markdown report
  const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
  const lines = [
    `# UDirect Logistics — Радар логиста и бухгалтерии`,
    ``,
    `Сформировано: \`${nowStr} UTC\` | Источник: \`${SOURCES_ROOT}\``,
    ``,
    `## 1. Сводка amoCRM`,
    ``,
    `| Воронка | Активных сделок |`,
    `|---|---:|`,
    ...pipelinesSummary.map((p) => `| ${p.name} | ${p.count} |`),
    ``,
    `- **Дебиторка без суммы (пустое поле \`Сумма\`):** ${debtorsWithoutAmount.length} из ${debtorsRows.length} сделок`,
    `- **Просроченные задачи:** ${overdueRows.length}`,
    ...[...overdueByManager.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([mgr, cnt]) => `  - ${mgr}: ${cnt}`),
    ``,
    `### Сделки в «Дебиторских задолженностях» без указанной суммы`,
    ``,
    `| Сделка | Этап | Менеджер | Обновлена |`,
    `|---|---|---|---|`,
    ...debtorsWithoutAmount
      .slice(0, 25)
      .map(
        (d) =>
          `| ${escapePipe(d["Сделка"])} | ${escapePipe(d["Этап"])} | ${escapePipe(d["Менеджер"])} | ${escapePipe(d["Обновлена"])} |`
      ),
    ``,
    `## 2. Сверка активных сделок с чатами WhatsApp / Telegram (${dealMatches.length} совпадений)`,
    ``,
    `| Сделка | Воронка | Этап | Обновлена CRM | Последнее в чате | Расхождение | Чат / последние сообщения |`,
    `|---|---|---|---|---|---|---|`,
    ...dealMatches.slice(0, 30).map((m) => {
      const flag = m.hasNewerChat ? "⚠️ Чат новее CRM" : "OK";
      const snippetStr = m.snippets.map(escapePipe).join("<br>");
      return `| ${escapePipe(m.deal)} | ${escapePipe(m.pipeline)} | ${escapePipe(m.stage)} | ${escapePipe(m.crmUpdated)} | ${escapePipe(m.chatLastDate)} | ${flag} | **${escapePipe(m.chatName)}** (${m.chatSource})<br>${snippetStr} |`;
    }),
    ``,
    `## 3. Упоминания оплат и долгов за последние 30 дней (с ${cutoffDateStr} по ${maxDateStr}, топ-${topPayments.length} из ${paymentMentions.length})`,
    ``,
    `| Дата | Канал | Чат | Отправитель | Фрагмент сообщения |`,
    `|---|---|---|---|---|`,
    ...topPayments.map(
      (p) =>
        `| ${p.date} ${p.time} | ${p.source} | ${escapePipe(p.chat)} | ${escapePipe(p.sender)} | ${escapePipe(p.text)} |`
    ),
    ``,
    `## 4. Карта рутины логиста по всем чатам (${chats.length} чатов, ${totalMessages} сообщений, ${allTrucks.size} номеров фур КГ)`,
    ``,
    `| Категория рутины | Упоминаний в сообщениях | Доля от всех сообщений |`,
    `|---|---:|---:|`,
    ...ROUTINE_CATEGORIES.map((c) => {
      const cnt = routineCounts[c.key];
      const pct = totalMessages ? ((cnt / totalMessages) * 100).toFixed(1) : "0.0";
      return `| ${c.label} | ${cnt} | ${pct}% |`;
    }),
    ``,
  ];

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.writeFileSync(REPORT_PATH, lines.join("\n"), "utf8");

  console.log(`✅ Отчёт сформирован: ${REPORT_PATH}`);
  console.log(
    `   Чатов проанализировано: ${chats.length} (${totalMessages} сообщений, ${allTrucks.size} фур КГ)`
  );
  console.log(
    `   Воронки amoCRM: ${pipelinesSummary.map((p) => `${p.name}=${p.count}`).join(", ")}`
  );
  console.log(
    `   Дебиторка без суммы: ${debtorsWithoutAmount.length}/${debtorsRows.length} | Просроченных задач: ${overdueRows.length}`
  );
  console.log(
    `   Совпадений сделок с чатами: ${dealMatches.length} | Упоминаний оплат (30д): ${paymentMentions.length}`
  );
}

main();
