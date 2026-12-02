#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AmoCRMClient, PROJECT_ROOT } from "../src/amocrm/client.js";
import {
  GDRIVE_ROOT_FOLDER_NAME,
  PIPELINES,
  YANDEX_LINK_FIELDS,
  isValidYandexPublicUrl,
  sanitizeFileName,
} from "../src/sync/config.js";
import {
  downloadFileToPath,
  getYandexPublicDownloadUrl,
  getYandexPublicMeta,
} from "../src/sync/yandex-public.js";
import { GDriveCLI } from "../src/sync/gdrive.js";

const STATE_PATH = path.join(PROJECT_ROOT, ".sync-state.json");

function parseArgs(argv) {
  const opts = {
    apply: false,
    limitLeads: 0, // 0 = all matching leads
    pipelineId: null,
    docsOnly: false,
    since: null, // unix seconds
    addNote: true,
    maxPages: 20,
    concurrency: 2,
  };
  for (const arg of argv) {
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.apply = false;
    else if (arg === "--docs-only") opts.docsOnly = true;
    else if (arg === "--no-amocrm-note") opts.addNote = false;
    else if (arg.startsWith("--limit=")) opts.limitLeads = Number(arg.slice(8)) || 0;
    else if (arg.startsWith("--pipeline=")) opts.pipelineId = Number(arg.slice(11)) || null;
    else if (arg.startsWith("--max-pages=")) opts.maxPages = Number(arg.slice(12)) || 20;
    else if (arg.startsWith("--concurrency=")) {
      opts.concurrency = Math.max(1, Math.min(8, Number(arg.slice(14)) || 4));
    } else if (arg.startsWith("--since=")) {
      const ts = Date.parse(arg.slice(8));
      if (!Number.isNaN(ts)) opts.since = Math.floor(ts / 1000);
    }
  }
  return opts;
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { rootFolderId: null, leads: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { rootFolderId: null, leads: {} };
  }
}

function saveState(state) {
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STATE_PATH);
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function withRetry(fn, retries = 2, delayMs = 2000) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || "");
      // Don't retry permanent 404 DiskNotFoundError
      if (msg.includes(" 404:") || msg.includes("DiskNotFoundError")) {
        throw err;
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

async function fetchAllLeads(amo, opts) {
  const leads = [];
  for (let page = 1; page <= opts.maxPages; page++) {
    const query = {
      limit: 250,
      page,
      "order[updated_at]": "desc",
    };
    if (opts.pipelineId) {
      query["filter[pipeline_id][0]"] = opts.pipelineId;
    }
    if (opts.since) {
      query["filter[updated_at][from]"] = opts.since;
    }
    const res = await amo.request("GET", "/leads", { query });
    const batch = res?._embedded?.leads || [];
    if (batch.length === 0) break;
    leads.push(...batch);
    if (batch.length < 250) break;
  }
  return leads;
}

function extractLeadLinks(lead, { docsOnly }) {
  const fieldMap = new Map(YANDEX_LINK_FIELDS.map((f) => [f.id, f]));
  const items = [];
  const seenUrls = new Set();
  for (const cf of lead.custom_fields_values || []) {
    const def = fieldMap.get(cf.field_id);
    if (!def) continue;
    if (docsOnly && def.category === "video") continue;
    for (const v of cf.values || []) {
      if (isValidYandexPublicUrl(v.value)) {
        const url = v.value.trim();
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        items.push({
          fieldId: def.id,
          fieldName: def.name,
          prefix: def.prefix,
          category: def.category,
          url,
        });
      }
    }
  }
  return items;
}

async function runPool(items, concurrency, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const current = index++;
      if (current >= items.length) break;
      await worker(items[current], current);
    }
  });
  await Promise.all(runners);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const amo = new AmoCRMClient();
  const gdrive = new GDriveCLI();
  const state = loadState();

  console.log(
    opts.apply
      ? `🚀 РЕЖИМ: --apply (concurrency=${opts.concurrency}, Google Drive + безопасная заметка в amoCRM)`
      : `🔎 РЕЖИМ: --dry-run (concurrency=${opts.concurrency}, только анализ)`
  );

  const allLeads = await fetchAllLeads(amo, opts);
  const candidateLeads = [];

  for (const lead of allLeads) {
    const links = extractLeadLinks(lead, opts);
    if (links.length > 0) {
      candidateLeads.push({ lead, links });
      if (opts.limitLeads > 0 && candidateLeads.length >= opts.limitLeads) break;
    }
  }

  console.log(
    `Проверено сделок: ${allLeads.length} | Со ссылками Яндекс Диска: ${candidateLeads.length}`
  );

  let totalFiles = 0;
  let totalSkipped = 0;
  let totalErrors = 0;
  let totalBytes = 0;
  let copiedFiles = 0;
  let notesAdded = 0;
  let leadsDone = 0;

  let rootFolderId = state.rootFolderId;
  if (opts.apply && !rootFolderId) {
    rootFolderId = await gdrive.ensureFolder(GDRIVE_ROOT_FOLDER_NAME);
    state.rootFolderId = rootFolderId;
    saveState(state);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "udirect-sync-"));

  async function processLead({ lead, links }) {
    const pipelineName = sanitizeFileName(
      PIPELINES[lead.pipeline_id] || `Pipeline_${lead.pipeline_id}`
    );
    const leadFolderName = sanitizeFileName(`${lead.name} (${lead.id})`);
    const leadState = (state.leads[lead.id] ||= {
      name: lead.name,
      pipeline_id: lead.pipeline_id,
      gdriveFolderId: null,
      gdriveFolderUrl: null,
      amocrmNoteAdded: false,
      files: {},
    });

    let leadFolderId = leadState.gdriveFolderId;

    for (const link of links) {
      totalFiles++;
      if (leadState.files[link.url]?.gdriveFileId) {
        totalSkipped++;
        continue;
      }

      let meta;
      try {
        meta = await withRetry(() => getYandexPublicMeta(link.url));
      } catch (err) {
        totalErrors++;
        console.warn(
          `  ⚠️  [${lead.name} #${lead.id}] ${link.fieldName}: ${err.message}`
        );
        continue;
      }

      if (meta.type !== "file") {
        console.log(
          `  ℹ️  [${lead.name} #${lead.id}] ${link.fieldName}: папка (${meta.name}) — для полных папок используйте rclone`
        );
        continue;
      }

      totalBytes += meta.size;
      const targetName = sanitizeFileName(`${link.prefix}__${meta.name}`);

      if (!opts.apply) {
        console.log(
          `  [DRY] ${pipelineName} / ${leadFolderName} / ${targetName} (${formatMB(meta.size)})`
        );
        continue;
      }

      try {
        if (!leadFolderId) {
          const pipeFolderId = await gdrive.ensureFolder(pipelineName, rootFolderId);
          leadFolderId = await gdrive.ensureFolder(leadFolderName, pipeFolderId);
          leadState.gdriveFolderId = leadFolderId;
          leadState.gdriveFolderUrl = gdrive.getFolderUrl(leadFolderId);
          saveState(state);
        }

        const existing = await gdrive.findChild(targetName, leadFolderId);
        if (existing?.id) {
          leadState.files[link.url] = {
            fieldName: link.fieldName,
            fileName: targetName,
            size: meta.size,
            md5: meta.md5,
            gdriveFileId: existing.id,
            gdriveUrl: `https://drive.google.com/file/d/${existing.id}/view`,
            syncedAt: new Date().toISOString(),
          };
          totalSkipped++;
          saveState(state);
          continue;
        }

        const localPath = path.join(tmpRoot, String(lead.id), targetName);
        await withRetry(async () => {
          const downloadUrl =
            meta.downloadUrl || (await getYandexPublicDownloadUrl(link.url));
          await downloadFileToPath(downloadUrl, localPath);
        });

        const uploaded = await withRetry(() => gdrive.uploadFile(localPath, leadFolderId));
        fs.rmSync(localPath, { force: true });

        leadState.files[link.url] = {
          fieldName: link.fieldName,
          fileName: targetName,
          size: meta.size,
          md5: meta.md5,
          gdriveFileId: uploaded.id,
          gdriveUrl: uploaded.url,
          syncedAt: new Date().toISOString(),
        };
        copiedFiles++;
        saveState(state);
        console.log(
          `  ✅ [${lead.name} #${lead.id}] ${targetName} (${formatMB(meta.size)})`
        );
      } catch (err) {
        totalErrors++;
        console.error(`  ❌ [${lead.name} #${lead.id}] ${targetName}: ${err.message}`);
      }
    }

    if (
      opts.apply &&
      opts.addNote &&
      leadState.gdriveFolderUrl &&
      !leadState.amocrmNoteAdded
    ) {
      try {
        const syncedCount = Object.keys(leadState.files).length;
        const noteText =
          `📁 Документы перенесены в Google Drive (${syncedCount} файл.):\n` +
          `${leadState.gdriveFolderUrl}\n` +
          `(Синхронизация udirect — старые ссылки Яндекс Диска сохранены)`;
        await withRetry(() => amo.addNote("leads", lead.id, noteText));
        leadState.amocrmNoteAdded = true;
        notesAdded++;
        saveState(state);
      } catch (err) {
        console.error(
          `  ⚠️  [${lead.name} #${lead.id}] Не удалось добавить заметку: ${err.message}`
        );
      }
    }

    leadsDone++;
    if (leadsDone % 10 === 0 || leadsDone === candidateLeads.length) {
      console.log(
        `📊 Прогресс: ${leadsDone}/${candidateLeads.length} сделок | загружено: ${copiedFiles} | пропущено: ${totalSkipped} | заметок: ${notesAdded} | ошибок: ${totalErrors} | объём: ${formatMB(totalBytes)}`
      );
    }
  }

  try {
    await runPool(candidateLeads, opts.concurrency, processLead);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log("\n================ ИТОГ ================");
  console.log(`Сделок со ссылками:   ${candidateLeads.length}`);
  console.log(`Найдено ссылок:       ${totalFiles}`);
  console.log(`Уже синхронизировано: ${totalSkipped}`);
  console.log(`Объём обработано:     ${formatMB(totalBytes)}`);
  if (opts.apply) {
    console.log(`Загружено в GDrive:   ${copiedFiles}`);
    console.log(`Заметок в amoCRM:     ${notesAdded}`);
  }
  console.log(`Ошибок:               ${totalErrors}`);
}

main().catch((err) => {
  console.error("Fatal sync error:", err);
  process.exit(1);
});
