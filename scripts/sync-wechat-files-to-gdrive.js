#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadDotEnv } from "../src/amocrm/client.js";
import { GDriveCLI } from "../src/sync/gdrive.js";
import {
  DEFAULT_WECHAT_FILES_DIR,
  collectWeChatFiles,
} from "./analyze-wechat-files.js";

loadDotEnv();

const ALLOWED_EXTS = new Set([
  ".pdf",
  ".xlsx",
  ".xls",
  ".docx",
  ".doc",
  ".csv",
  ".jpg",
  ".jpeg",
  ".png",
]);

const GDRIVE_DATA_ROOT = process.env.GDRIVE_DATA_FOLDER_NAME || "Udirect_Data";
const STATE_PATH = path.join(PROJECT_ROOT, ".wechat-sync-state.json");
const SOURCES_STATE_PATH = path.join(PROJECT_ROOT, ".sources-sync-state.json");

function parseArgs(argv) {
  const opts = {
    apply: false,
    months: null,
    concurrency: 2,
    sourceDir: DEFAULT_WECHAT_FILES_DIR,
  };
  for (const arg of argv) {
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.apply = false;
    else if (arg.startsWith("--months=")) {
      opts.months = new Set(
        arg
          .slice(9)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
    } else if (arg.startsWith("--dir=")) {
      opts.sourceDir = arg.slice(6);
    } else if (arg.startsWith("--concurrency=")) {
      opts.concurrency = Math.max(1, Math.min(4, Number(arg.slice(14)) || 2));
    }
  }
  return opts;
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    let rootFolderId = null;
    if (fs.existsSync(SOURCES_STATE_PATH)) {
      try {
        const src = JSON.parse(fs.readFileSync(SOURCES_STATE_PATH, "utf8"));
        rootFolderId = src.rootFolderId || null;
      } catch {
        // ignore
      }
    }
    return { rootFolderId, wechatFolderId: null, monthFolders: {}, files: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { rootFolderId: null, wechatFolderId: null, monthFolders: {}, files: {} };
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gdrive = new GDriveCLI();
  const state = loadState();

  const { allFiles, uniqueFiles, duplicateCount } = collectWeChatFiles(opts.sourceDir);
  const candidates = uniqueFiles.filter((f) => {
    if (!ALLOWED_EXTS.has(f.ext)) return false;
    if (opts.months && !opts.months.has(f.month)) return false;
    return true;
  });

  const toUpload = candidates.filter((f) => !state.files[f.hash]?.gdriveFileId);
  const skipped = candidates.length - toUpload.length;
  const totalMB = (toUpload.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(2);

  console.log(
    opts.apply
      ? `🚀 Загрузка уникальных документов WeChat -> Google Drive (concurrency=${opts.concurrency})`
      : `🔎 DRY-RUN загрузки уникальных документов WeChat -> Google Drive`
  );
  console.log(
    `Всего в WeChat: ${allFiles.length} | Дубликатов отсеяно: ${duplicateCount} | Подходящих уникальных: ${candidates.length} | К загрузке: ${toUpload.length} (${totalMB} MB) | Уже загружено: ${skipped}`
  );

  if (!opts.apply) {
    for (const f of toUpload.slice(0, 20)) {
      console.log(`  [DRY] ${f.month}/${f.name} (${(f.size / 1024).toFixed(1)} KB)`);
    }
    if (toUpload.length > 20) console.log(`  ... и ещё ${toUpload.length - 20} файлов`);
    return;
  }

  if (!state.rootFolderId) {
    state.rootFolderId = await gdrive.ensureFolder(GDRIVE_DATA_ROOT);
    saveState(state);
  }
  if (!state.wechatFolderId) {
    state.wechatFolderId = await gdrive.ensureFolder("wechat-files", state.rootFolderId);
    saveState(state);
  }

  const neededMonths = [...new Set(toUpload.map((f) => f.month))];
  for (const m of neededMonths) {
    if (!state.monthFolders[m]) {
      state.monthFolders[m] = await gdrive.ensureFolder(m, state.wechatFolderId);
      saveState(state);
    }
  }

  let uploaded = 0;
  let errors = 0;
  let done = 0;

  await runPool(toUpload, opts.concurrency, async (f) => {
    try {
      const parentId = state.monthFolders[f.month];
      const existing = await gdrive.findChild(f.name, parentId);
      if (existing?.id) {
        state.files[f.hash] = {
          name: f.name,
          month: f.month,
          size: f.size,
          gdriveFileId: existing.id,
          gdriveUrl: `https://drive.google.com/file/d/${existing.id}/view`,
          syncedAt: new Date().toISOString(),
        };
      } else {
        const res = await gdrive.uploadFile(f.fullPath, parentId);
        state.files[f.hash] = {
          name: f.name,
          month: f.month,
          size: f.size,
          gdriveFileId: res.id,
          gdriveUrl: res.url,
          syncedAt: new Date().toISOString(),
        };
        uploaded++;
      }
      saveState(state);
    } catch (err) {
      errors++;
      console.error(`  ❌ ${f.month}/${f.name}: ${err.message}`);
    } finally {
      done++;
      if (done % 25 === 0 || done === toUpload.length) {
        console.log(
          `📊 Прогресс WeChat -> GDrive: ${done}/${toUpload.length} | загружено: ${uploaded} | ошибок: ${errors}`
        );
      }
    }
  });

  console.log(`\n✅ Готово! Папка wechat-files: ${gdrive.getFolderUrl(state.wechatFolderId)}`);
  console.log(`   Загружено: ${uploaded} | Пропущено: ${skipped} | Ошибок: ${errors}`);
}

main().catch((err) => {
  console.error("Fatal WeChat sync error:", err);
  process.exit(1);
});
