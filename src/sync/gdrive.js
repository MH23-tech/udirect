import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function extractDriveIdFromText(text) {
  if (!text) return null;
  // Try JSON first in case CLI version supports --json on mutate
  try {
    const parsed = JSON.parse(text);
    const id = parsed?.id || parsed?.file?.id;
    if (id) return id;
  } catch {
    // Plain text output
  }
  const patterns = [
    /\bID:\s*([A-Za-z0-9_-]{10,})/i,
    /\(ID:\s*([A-Za-z0-9_-]{10,})\)/i,
    /\/(?:folders|d)\/([A-Za-z0-9_-]{10,})/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  return null;
}

export class GDriveCLI {
  constructor({ account } = {}) {
    this.account = account || process.env.AGY_ACCOUNT || "";
    this.folderCache = new Map(); // `${parentId || 'root'}::${name}` -> id
    this.folderInflight = new Map(); // dedupe parallel ensureFolder calls
  }

  async execRaw(args, { retries = 5, delayMs = 2000 } = {}) {
    const env = { ...process.env };
    if (this.account) env.AGY_ACCOUNT = this.account;
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const { stdout } = await execFileAsync("gdrive", args, {
          env,
          maxBuffer: 20 * 1024 * 1024,
        });
        return stdout.trim();
      } catch (err) {
        lastErr = err;
        if (attempt < retries) {
          const msg = `${err?.stderr || ""}\n${err?.message || ""}`;
          const isRateLimit = /rateLimitExceeded|RATE_LIMIT_EXCEEDED|429|Queries.*per.*minute/i.test(
            msg
          );
          const baseDelay = isRateLimit ? 15000 * (attempt + 1) : delayMs * (attempt + 1);
          const jitter = Math.floor(Math.random() * 1000);
          await new Promise((r) => setTimeout(r, baseDelay + jitter));
        }
      }
    }
    throw lastErr;
  }

  async runJson(args) {
    const out = await this.execRaw([...args, "--json"]);
    if (!out) return null;
    return JSON.parse(out);
  }

  async findChild(name, parentId, { folderOnly = false } = {}) {
    const args = ["readonly", "search", "--name-exact", name];
    if (parentId) args.push("--parent-id", parentId);
    if (folderOnly) args.push("--type", "folder");
    const res = await this.runJson(args);
    const files = Array.isArray(res) ? res : res?.files || res?.items || [];
    return files.find((f) => f.name === name) || null;
  }

  async ensureFolder(name, parentId = null) {
    const key = `${parentId || "root"}::${name}`;
    if (this.folderCache.has(key)) return this.folderCache.get(key);
    if (this.folderInflight.has(key)) return this.folderInflight.get(key);

    const task = (async () => {
      const existing = await this.findChild(name, parentId, { folderOnly: true });
      if (existing?.id) {
        this.folderCache.set(key, existing.id);
        return existing.id;
      }

      const args = ["mutate", "mkdir", name];
      if (parentId) args.push("--parent", parentId);
      const out = await this.execRaw(args);
      let id = extractDriveIdFromText(out);
      if (!id) {
        const found = await this.findChild(name, parentId, { folderOnly: true });
        id = found?.id || null;
      }
      if (!id) {
        throw new Error(`Failed to resolve created Google Drive folder "${name}". Output: ${out}`);
      }
      this.folderCache.set(key, id);
      return id;
    })();

    this.folderInflight.set(key, task);
    try {
      return await task;
    } finally {
      this.folderInflight.delete(key);
    }
  }

  async uploadFile(localPath, parentId) {
    const fileName = path.basename(localPath);
    const args = ["mutate", "upload", localPath, "--parent", parentId];
    const out = await this.execRaw(args);
    let id = extractDriveIdFromText(out);
    if (!id) {
      const found = await this.findChild(fileName, parentId);
      id = found?.id || null;
    }
    return {
      id,
      name: fileName,
      url: id ? `https://drive.google.com/file/d/${id}/view` : null,
    };
  }

  async updateFile(fileId, localPath) {
    const fileName = path.basename(localPath);
    await this.execRaw(["mutate", "update", fileId, localPath]);
    return {
      id: fileId,
      name: fileName,
      url: `https://drive.google.com/file/d/${fileId}/view`,
    };
  }

  getFolderUrl(folderId) {
    return `https://drive.google.com/drive/folders/${folderId}`;
  }
}
