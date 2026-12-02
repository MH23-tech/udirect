import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class GDriveCLI {
  constructor({ account } = {}) {
    this.account = account || process.env.AGY_ACCOUNT || "";
    this.folderCache = new Map(); // `${parentId || 'root'}::${name}` -> id
  }

  async run(args) {
    const env = { ...process.env };
    if (this.account) env.AGY_ACCOUNT = this.account;
    const { stdout } = await execFileAsync("gdrive", [...args, "--json"], {
      env,
      maxBuffer: 20 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    return JSON.parse(trimmed);
  }

  async findChild(name, parentId, { folderOnly = false } = {}) {
    const args = ["readonly", "search", "--name-exact", name];
    if (parentId) args.push("--parent-id", parentId);
    if (folderOnly) args.push("--type", "folder");
    const res = await this.run(args);
    const files = Array.isArray(res) ? res : res?.files || res?.items || [];
    if (!parentId) {
      // Match items directly in My Drive root when parentId is not specified
      const match = files.find((f) => f.name === name);
      return match || null;
    }
    return files.find((f) => f.name === name) || null;
  }

  async ensureFolder(name, parentId = null) {
    const key = `${parentId || "root"}::${name}`;
    if (this.folderCache.has(key)) return this.folderCache.get(key);

    const existing = await this.findChild(name, parentId, { folderOnly: true });
    if (existing?.id) {
      this.folderCache.set(key, existing.id);
      return existing.id;
    }

    const args = ["mutate", "mkdir", name];
    if (parentId) args.push("--parent", parentId);
    const created = await this.run(args);
    const id = created?.id || created?.file?.id;
    if (!id) {
      throw new Error(`Failed to create Google Drive folder "${name}": ${JSON.stringify(created)}`);
    }
    this.folderCache.set(key, id);
    return id;
  }

  async uploadFile(localPath, parentId) {
    const args = ["mutate", "upload", localPath, "--parent", parentId];
    const uploaded = await this.run(args);
    const id = uploaded?.id || uploaded?.file?.id;
    return {
      id,
      name: uploaded?.name || uploaded?.file?.name,
      url: id ? `https://drive.google.com/file/d/${id}/view` : null,
    };
  }

  getFolderUrl(folderId) {
    return `https://drive.google.com/drive/folders/${folderId}`;
  }
}
