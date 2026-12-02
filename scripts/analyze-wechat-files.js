#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadDotEnv } from "../src/amocrm/client.js";

loadDotEnv();

export const DEFAULT_WECHAT_FILES_DIR =
  process.env.WECHAT_FILES_DIR ||
  "/Users/uzmacbook/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_18jrhf6dldd112_6385/msg/file";

const REPORT_DIR = path.join(PROJECT_ROOT, "data", "reports");
const REPORT_PATH = path.join(REPORT_DIR, "wechat-files-analysis.md");

const ORDER_CODE_RE =
  /\b(?:AL|ZUBAYR|SF|DM|ABDU|CHA|METAL|SQUQ|DOS|MF|RV|SHOK|HOLAR|ELEGANT|AGRO|MILKY|HOUSE)\d+\b/gi;
const KG_TRUCK_RE = /\b(?:\d{2})?KG\s?\d{3}[A-Z]{2,3}\b/gi;
const CN_TRUCK_RE = /[\u4e00-\u9fa5][A-Z][A-Z0-9]{4,5}/g;

const DOC_CATEGORIES = [
  {
    key: "invoices",
    label: "Инвойсы и Packing List",
    re: /invoice|инвойс|packing|пакинг|账单|价格|清单/i,
  },
  {
    key: "customs",
    label: "Таможенные декларации",
    re: /报关|放行|随车|декларац|customs|gtd/i,
  },
  {
    key: "certificates",
    label: "Сертификаты СТ1 и происхождения",
    re: /ст1|ct1|产地证|正本|certificate|truck/i,
  },
  {
    key: "livestock",
    label: "Живой скот и ветеринария",
    re: /牛|cow|动物卫生|ветеринар|farming|diyor|yuksalish|milky/i,
  },
  {
    key: "spreadsheets",
    label: "Таблицы и отчёты (Excel/Word)",
    re: /\.(xlsx|xls|csv|docx|doc)$/i,
  },
];

export function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function cleanDuplicateScore(fileName) {
  // Lower score = cleaner filename (no "(1)", "(2)" suffixes)
  const copyMatches = fileName.match(/\(\d+\)/g);
  return (copyMatches ? copyMatches.length * 100 : 0) + fileName.length;
}

export function collectWeChatFiles(rootDir = DEFAULT_WECHAT_FILES_DIR) {
  if (!fs.existsSync(rootDir)) {
    throw new Error(`Папка WeChat не найдена: ${rootDir}`);
  }

  const allFiles = [];

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith(".")) continue;
      const fullPath = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(fullPath);
      } else if (ent.isFile()) {
        const relPath = path.relative(rootDir, fullPath);
        const stat = fs.statSync(fullPath);
        const ext = path.extname(ent.name).toLowerCase() || "(без расширения)";
        const monthMatch = relPath.match(/^(\d{4}-\d{2})[\/\\]/);
        const month = monthMatch ? monthMatch[1] : "unknown";
        allFiles.push({
          name: ent.name,
          relPath,
          fullPath,
          month,
          ext,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          hash: sha256File(fullPath),
        });
      }
    }
  }

  walk(rootDir);

  const byHash = new Map();
  for (const f of allFiles) {
    if (!byHash.has(f.hash)) byHash.set(f.hash, []);
    byHash.get(f.hash).push(f);
  }

  const uniqueFiles = [];
  let duplicateCount = 0;
  let duplicateBytes = 0;

  for (const group of byHash.values()) {
    group.sort(
      (a, b) =>
        cleanDuplicateScore(a.name) - cleanDuplicateScore(b.name) ||
        a.month.localeCompare(b.month)
    );
    uniqueFiles.push(group[0]);
    for (let i = 1; i < group.length; i++) {
      duplicateCount++;
      duplicateBytes += group[i].size;
    }
  }

  return { allFiles, uniqueFiles, duplicateCount, duplicateBytes };
}

function classifyFile(file) {
  for (const cat of DOC_CATEGORIES) {
    if (cat.re.test(file.name)) return cat.label;
  }
  return "Прочие документы и медиа";
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function formatKB(bytes) {
  return (bytes / 1024).toFixed(1);
}

function escapePipe(str) {
  return String(str || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function main() {
  const { allFiles, uniqueFiles, duplicateCount, duplicateBytes } =
    collectWeChatFiles(DEFAULT_WECHAT_FILES_DIR);

  const totalBytes = allFiles.reduce((s, f) => s + f.size, 0);
  const uniqueBytes = uniqueFiles.reduce((s, f) => s + f.size, 0);

  const monthsMap = new Map();
  const categoriesMap = new Map();
  const extMap = new Map();
  const spreadsheets = [];
  const kgTrucks = new Set();
  const cnTrucks = new Set();
  const orderCodes = new Set();

  for (const f of uniqueFiles) {
    const mEntry = monthsMap.get(f.month) || { count: 0, bytes: 0 };
    mEntry.count++;
    mEntry.bytes += f.size;
    monthsMap.set(f.month, mEntry);

    const cat = classifyFile(f);
    const cEntry = categoriesMap.get(cat) || { count: 0, bytes: 0 };
    cEntry.count++;
    cEntry.bytes += f.size;
    categoriesMap.set(cat, cEntry);

    const eEntry = extMap.get(f.ext) || { count: 0, bytes: 0 };
    eEntry.count++;
    eEntry.bytes += f.size;
    extMap.set(f.ext, eEntry);

    if (/\.(xlsx|xls|csv|docx|doc)$/i.test(f.ext)) {
      spreadsheets.push(f);
    }

    for (const m of f.name.match(ORDER_CODE_RE) || []) {
      orderCodes.add(m.toUpperCase());
    }
    for (const m of f.name.match(KG_TRUCK_RE) || []) {
      kgTrucks.add(m.replace(/\s+/g, "").toUpperCase());
    }
    for (const m of f.name.match(CN_TRUCK_RE) || []) {
      cnTrucks.add(m);
    }
  }

  const monthsSorted = [...monthsMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const monthNames = monthsSorted.map(([m]) => m).filter((m) => m !== "unknown");
  const periodRange =
    monthNames.length > 0
      ? `${monthNames[0]} — ${monthNames[monthNames.length - 1]}`
      : "н/д";

  spreadsheets.sort(
    (a, b) => b.month.localeCompare(a.month) || b.mtimeMs - a.mtimeMs
  );

  const latestUnique = [...uniqueFiles]
    .sort((a, b) => b.month.localeCompare(a.month) || b.mtimeMs - a.mtimeMs)
    .slice(0, 30);

  const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
  const lines = [
    `# Анализ открытых документов WeChat (UDirect)`,
    ``,
    `Сформировано: \`${nowStr} UTC\` | Папка: \`${DEFAULT_WECHAT_FILES_DIR}\``,
    ``,
    `## 1. Общая сводка`,
    ``,
    `- **Период месяцев:** ${periodRange}`,
    `- **Всего файлов в \`msg/file\`:** ${allFiles.length} (${formatMB(totalBytes)} MB)`,
    `- **Уникальных файлов (по SHA-256):** ${uniqueFiles.length} (${formatMB(uniqueBytes)} MB)`,
    `- **Точных дубликатов WeChat (\`(1)\`, \`(2)\`, ...):** ${duplicateCount} (${formatMB(duplicateBytes)} MB лишних копий)`,
    `- **Распознано в именах файлов:** кодов заказов — ${orderCodes.size}, фур КГ — ${kgTrucks.size}, китайских номеров — ${cnTrucks.size}`,
    ``,
    `## 2. Распределение по месяцам (уникальные файлы)`,
    ``,
    `| Месяц | Уникальных файлов | Объём (MB) |`,
    `|---|---:|---:|`,
    ...monthsSorted.map(
      ([month, st]) => `| ${month} | ${st.count} | ${formatMB(st.bytes)} |`
    ),
    ``,
    `## 3. Категории документов и форматы файлов`,
    ``,
    `### По категориям`,
    ``,
    `| Категория | Уникальных файлов | Объём (MB) |`,
    `|---|---:|---:|`,
    ...[...categoriesMap.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .map(([cat, st]) => `| ${cat} | ${st.count} | ${formatMB(st.bytes)} |`),
    ``,
    `### По расширениям`,
    ``,
    `| Расширение | Уникальных файлов | Объём (MB) |`,
    `|---|---:|---:|`,
    ...[...extMap.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .map(([ext, st]) => `| \`${ext}\` | ${st.count} | ${formatMB(st.bytes)} |`),
    ``,
    `## 4. Таблицы Excel и документы Word (${spreadsheets.length} уник. файлов)`,
    ``,
    `| Месяц | Файл | Размер (KB) |`,
    `|---|---|---:|`,
    ...spreadsheets.map(
      (f) => `| ${f.month} | ${escapePipe(f.name)} | ${formatKB(f.size)} |`
    ),
    ``,
    `## 5. Найденные в названиях коды заказов и номера фур`,
    ``,
    `- **Коды заказов (${orderCodes.size}, топ-40):** ${[...orderCodes].sort().slice(0, 40).join(", ") || "—"}`,
    `- **Номера фур КГ (${kgTrucks.size}, топ-40):** ${[...kgTrucks].sort().slice(0, 40).join(", ") || "—"}`,
    `- **Китайские номера (${cnTrucks.size}, топ-40):** ${[...cnTrucks].sort().slice(0, 40).join(", ") || "—"}`,
    ``,
    `## 6. Последние 30 уникальных документов`,
    ``,
    `| Месяц | Категория | Файл | Размер (KB) |`,
    `|---|---|---|---:|`,
    ...latestUnique.map(
      (f) =>
        `| ${f.month} | ${classifyFile(f)} | ${escapePipe(f.name)} | ${formatKB(f.size)} |`
    ),
    ``,
  ];

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.writeFileSync(REPORT_PATH, lines.join("\n"), "utf8");

  console.log(`✅ Анализ WeChat завершён: ${REPORT_PATH}`);
  console.log(
    `   Всего файлов: ${allFiles.length} (${formatMB(totalBytes)} MB) | Уникальных: ${uniqueFiles.length} (${formatMB(uniqueBytes)} MB) | Дубликатов: ${duplicateCount} (${formatMB(duplicateBytes)} MB)`
  );
  console.log(
    `   Период: ${periodRange} | Таблиц Excel/Word: ${spreadsheets.length} | Кодов заказов: ${orderCodes.size} | Фур КГ: ${kgTrucks.size} | Китайских номеров: ${cnTrucks.size}`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
