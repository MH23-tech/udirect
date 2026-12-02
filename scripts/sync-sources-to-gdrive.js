#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadDotEnv } from "../src/amocrm/client.js";
import { GDriveCLI } from "../src/sync/gdrive.js";

loadDotEnv();

const DEFAULT_SOURCES_ROOT =
  process.env.UDIRECT_SOURCES_DIR ||
  "/Users/uzmacbook/secondbrain TG Obsidian/10_Sources";
const DEFAULT_FOLDERS = ["amocrm", "telegram-udirect", "whatsapp-udirect"];
const GDRIVE_DATA_ROOT = process.env.GDRIVE_DATA_FOLDER_NAME || "Udirect_Data";
const STATE_PATH = path.join(PROJECT_ROOT, ".sources-sync-state.json");

function parseArgs(argv) {
  const opts = {
    apply: false,
    sourcesRoot: DEFAULT_SOURCES_ROOT,
    folders: DEFAULT_FOLDERS,
    concurrency: 2,
  };
  for (const arg of argv) {
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.apply = false;
    else if (arg.startsWith("--only=")) {
      opts.folders = arg
        .slice(7)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith("--sources-dir=")) {
      opts.sourcesRoot = arg.slice(14);
    } else if (arg.startsWith("--concurrency=")) {
      opts.concurrency = Math.max(1, Math.min(4, Number(arg.slice(14)) || 2));
    }
  }
  return opts;
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { rootFolderId: null, folders: {}, files: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { rootFolderId: null, folders: {}, files: {} };
  }
}

function saveState(state) {
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STATE_PATH);
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

export async function syncSourcesToGDrive(opts) {
  const gdrive = new GDriveCLI();
  const state = loadState();

  const tasks = [];
  for (const folder of opts.folders) {
    const dirPath = path.join(opts.sourcesRoot, folder);
    if (!fs.existsSync(dirPath)) {
      console.warn(`⚠️  Папка не найдена, пропускаю: ${dirPath}`);
      continue;
    }
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
      const fullPath = path.join(dirPath, ent.name);
      const stat = fs.statSync(fullPath);
      const key = `${folder}/${ent.name}`;
      const prev = state.files[key];
      const changed =
        !prev?.gdriveFileId ||
        prev.size !== stat.size ||
        Math.floor(prev.mtimeMs) !== Math.floor(stat.mtimeMs);
      tasks.push({
        folder,
        name: ent.name,
        key,
        fullPath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        prev,
        changed,
      });
    }
  }

  // Also include local generated reports if present
  for (const reportName of ["udirect-radar-latest.md", "wechat-files-analysis.md"]) {
    const reportPath = path.join(PROJECT_ROOT, "data", "reports", reportName);
    if (!fs.existsSync(reportPath)) continue;
    const stat = fs.statSync(reportPath);
    const key = `Reports/${reportName}`;
    const prev = state.files[key];
    const changed =
      !prev?.gdriveFileId ||
      prev.size !== stat.size ||
      Math.floor(prev.mtimeMs) !== Math.floor(stat.mtimeMs);
    tasks.push({
      folder: "Reports",
      name: reportName,
      key,
      fullPath: reportPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      prev,
      changed,
    });
  }

  const toSync = tasks.filter((t) => t.changed);
  const unchanged = tasks.length - toSync.length;

  console.log(
    opts.apply
      ? `🚀 Синхронизация UDirect_Data -> Google Drive (concurrency=${opts.concurrency})`
      : `🔎 DRY-RUN синхронизации UDirect_Data -> Google Drive`
  );
  console.log(
    `Всего .md файлов: ${tasks.length} | К загрузке/обновлению: ${toSync.length} | Без изменений: ${unchanged}`
  );

  if (!opts.apply) {
    for (const t of toSync.slice(0, 20)) {
      console.log(
        `  [DRY] ${t.prev?.gdriveFileId ? "UPDATE" : "UPLOAD"} ${t.key} (${(t.size / 1024).toFixed(1)} KB)`
      );
    }
    if (toSync.length > 20) console.log(`  ... и ещё ${toSync.length - 20} файлов`);
    return { total: tasks.length, toSync: toSync.length, unchanged, rootUrl: null };
  }

  if (!state.rootFolderId) {
    state.rootFolderId = await gdrive.ensureFolder(GDRIVE_DATA_ROOT);
    saveState(state);
  }

  const neededFolders = [...new Set(toSync.map((t) => t.folder))];
  for (const f of neededFolders) {
    if (!state.folders[f]) {
      state.folders[f] = await gdrive.ensureFolder(f, state.rootFolderId);
      saveState(state);
    }
  }

  let uploaded = 0;
  let updated = 0;
  let errors = 0;
  let done = 0;

  await runPool(toSync, opts.concurrency, async (t) => {
    try {
      const parentId = state.folders[t.folder];
      let fileId = t.prev?.gdriveFileId || null;

      if (!fileId) {
        const existing = await gdrive.findChild(t.name, parentId);
        if (existing?.id) fileId = existing.id;
      }

      if (fileId) {
        const res = await gdrive.updateFile(fileId, t.fullPath);
        state.files[t.key] = {
          gdriveFileId: res.id,
          gdriveUrl: res.url,
          size: t.size,
          mtimeMs: t.mtimeMs,
          syncedAt: new Date().toISOString(),
        };
        updated++;
      } else {
        const res = await gdrive.uploadFile(t.fullPath, parentId);
        state.files[t.key] = {
          gdriveFileId: res.id,
          gdriveUrl: res.url,
          size: t.size,
          mtimeMs: t.mtimeMs,
          syncedAt: new Date().toISOString(),
        };
        uploaded++;
      }
      saveState(state);
    } catch (err) {
      errors++;
      console.error(`  ❌ ${t.key}: ${err.message}`);
    } finally {
      done++;
      if (done % 25 === 0 || done === toSync.length) {
        console.log(
          `📊 Прогресс UDirect_Data: ${done}/${toSync.length} | новых: ${uploaded} | обновлено: ${updated} | ошибок: ${errors}`
        );
      }
    }
  });

  const rootUrl = gdrive.getFolderUrl(state.rootFolderId);
  console.log(`\n✅ Готово! Папка UDirect_Data: ${rootUrl}`);
  console.log(
    `   Новых: ${uploaded} | Обновлено: ${updated} | Пропущено: ${unchanged} | Ошибок: ${errors}`
  );
  return { total: tasks.length, uploaded, updated, unchanged, errors, rootUrl };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  syncSourcesToGDrive(opts).catch((err) => {
    console.error("Fatal sources sync error:", err);
    process.exit(1);
  });
}
