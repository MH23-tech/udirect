import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const PUBLIC_API_BASE = "https://cloud-api.yandex.net/v1/disk/public/resources";

export async function getYandexPublicMeta(publicUrl) {
  const url = `${PUBLIC_API_BASE}?public_key=${encodeURIComponent(publicUrl)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Yandex Disk public meta ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return {
    name: data.name,
    type: data.type, // 'file' or 'dir'
    size: data.size || 0,
    mimeType: data.mime_type || "application/octet-stream",
    md5: data.md5 || null,
    downloadUrl: data.file || null,
    items: data._embedded?.items || [],
  };
}

export async function getYandexPublicDownloadUrl(publicUrl, subPath) {
  const params = new URLSearchParams({ public_key: publicUrl });
  if (subPath) params.set("path", subPath);
  const res = await fetch(`${PUBLIC_API_BASE}/download?${params.toString()}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Yandex Disk download link ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.href;
}

export async function downloadFileToPath(downloadUrl, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const res = await fetch(downloadUrl);
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status}) for ${destPath}`);
  }
  const fileStream = fs.createWriteStream(destPath);
  await pipeline(Readable.fromWeb(res.body), fileStream);
  return destPath;
}
