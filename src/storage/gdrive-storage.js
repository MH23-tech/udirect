import fs from "node:fs";
import path from "node:path";
import { GDriveCLI } from "../sync/gdrive.js";
import { GDRIVE_ROOT_FOLDER_NAME, sanitizeFileName } from "../sync/config.js";

/**
 * Dual-mode Google Drive storage adapter:
 * - GDRIVE_MODE=api  : Standalone Google Drive v3 REST API (OAuth2 refresh token; works on any VPS)
 * - GDRIVE_MODE=cli  : Delegates to brother's existing GDriveCLI wrapper (Antigravity local dev)
 * - GDRIVE_MODE=mock : Dry-run local folder simulation (default when no credentials are set)
 */
export class GoogleDriveStorage {
  constructor({
    mode = process.env.GDRIVE_MODE || "",
    rootFolderName = process.env.GDRIVE_ROOT_FOLDER || GDRIVE_ROOT_FOLDER_NAME,
    rootFolderId = process.env.GDRIVE_ROOT_FOLDER_ID || null,
    clientId = process.env.GOOGLE_CLIENT_ID || "",
    clientSecret = process.env.GOOGLE_CLIENT_SECRET || "",
    refreshToken = process.env.GOOGLE_REFRESH_TOKEN || "",
    fetchImpl = fetch,
  } = {}) {
    this.rootFolderName = rootFolderName;
    this.rootFolderId = rootFolderId;
    this.clientId = clientId.trim();
    this.clientSecret = clientSecret.trim();
    this.refreshToken = refreshToken.trim();
    this.fetchImpl = fetchImpl;
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    this.folderCache = new Map();

    if (mode) {
      this.mode = mode.toLowerCase();
    } else if (this.clientId && this.clientSecret && this.refreshToken) {
      this.mode = "api";
    } else {
      this.mode = "mock";
    }

    this.cli = this.mode === "cli" ? new GDriveCLI() : null;
  }

  async getAccessToken() {
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt - 60_000) {
      return this.accessToken;
    }
    const res = await this.fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: this.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(`Google OAuth token refresh failed: ${JSON.stringify(data)}`);
    }
    this.accessToken = data.access_token;
    this.accessTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
    return this.accessToken;
  }

  async ensureFolderApi(name, parentId = null) {
    const key = `${parentId || "root"}::${name}`;
    if (this.folderCache.has(key)) return this.folderCache.get(key);

    const token = await this.getAccessToken();
    const safeName = name.replace(/'/g, "\\'");
    const qParts = [
      `name = '${safeName}'`,
      `mimeType = 'application/vnd.google-apps.folder'`,
      "trashed = false",
    ];
    if (parentId) qParts.push(`'${parentId}' in parents`);

    const searchUrl = new URL("https://www.googleapis.com/drive/v3/files");
    searchUrl.searchParams.set("q", qParts.join(" and "));
    searchUrl.searchParams.set("fields", "files(id,name)");
    searchUrl.searchParams.set("pageSize", "5");

    const searchRes = await this.fetchImpl(searchUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const searchData = await searchRes.json();
    if (searchData?.files?.[0]?.id) {
      this.folderCache.set(key, searchData.files[0].id);
      return searchData.files[0].id;
    }

    const createRes = await this.fetchImpl("https://www.googleapis.com/drive/v3/files", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name,
        mimeType: "application/vnd.google-apps.folder",
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    const created = await createRes.json();
    if (!createRes.ok || !created.id) {
      throw new Error(`Google Drive folder creation failed: ${JSON.stringify(created)}`);
    }
    this.folderCache.set(key, created.id);
    return created.id;
  }

  async ensureOrderFolder(clientCode, orderCode) {
    const safeClient = sanitizeFileName(clientCode || "UNKNOWN");
    const safeOrder = sanitizeFileName(orderCode || "UNASSIGNED");

    if (this.mode === "mock") {
      const id = `mock_folder_${safeClient}_${safeOrder}`;
      return {
        folderId: id,
        folderUrl: `https://drive.google.com/drive/folders/${id}`,
        pathLabel: `/${this.rootFolderName}/${safeClient}/${safeOrder}`,
        mode: "mock",
      };
    }

    if (this.mode === "cli") {
      const rootId = this.rootFolderId || (await this.cli.ensureFolder(this.rootFolderName, null));
      const clientId = await this.cli.ensureFolder(safeClient, rootId);
      const orderId = await this.cli.ensureFolder(safeOrder, clientId);
      return {
        folderId: orderId,
        folderUrl: this.cli.getFolderUrl(orderId),
        pathLabel: `/${this.rootFolderName}/${safeClient}/${safeOrder}`,
        mode: "cli",
      };
    }

    const rootId = this.rootFolderId || (await this.ensureFolderApi(this.rootFolderName, null));
    const clientId = await this.ensureFolderApi(safeClient, rootId);
    const orderId = await this.ensureFolderApi(safeOrder, clientId);
    return {
      folderId: orderId,
      folderUrl: `https://drive.google.com/drive/folders/${orderId}`,
      pathLabel: `/${this.rootFolderName}/${safeClient}/${safeOrder}`,
      mode: "api",
    };
  }

  async uploadOrderFile({ localPath, buffer, filename, mimeType = "application/octet-stream", folderId }) {
    const safeName = sanitizeFileName(filename || (localPath ? path.basename(localPath) : "file.bin"));

    if (this.mode === "mock") {
      const id = `mock_file_${Date.now()}_${safeName.replace(/[^a-zA-Z0-9]/g, "")}`;
      return {
        id,
        name: safeName,
        url: `https://drive.google.com/file/d/${id}/view`,
        mode: "mock",
      };
    }

    if (this.mode === "cli") {
      if (!localPath) throw new Error("GDRIVE_MODE=cli requires a localPath");
      const uploaded = await this.cli.uploadFile(localPath, folderId);
      return { ...uploaded, mode: "cli" };
    }

    const token = await this.getAccessToken();
    const contentBuf = buffer || fs.readFileSync(localPath);
    const boundary = `udirect_${Date.now()}`;
    const metadata = JSON.stringify({
      name: safeName,
      ...(folderId ? { parents: [folderId] } : {}),
    });

    const preamble = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      "utf8"
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--`, "utf8");
    const multipartBody = Buffer.concat([preamble, contentBuf, epilogue]);

    const res = await this.fetchImpl(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      }
    );
    const data = await res.json();
    if (!res.ok || !data.id) {
      throw new Error(`Google Drive upload failed: ${JSON.stringify(data)}`);
    }
    return {
      id: data.id,
      name: data.name || safeName,
      url: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
      mode: "api",
    };
  }
}
