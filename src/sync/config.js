// Configuration for amoCRM -> Google Drive migration & incremental sync

export const GDRIVE_ROOT_FOLDER_NAME = "Udirect_amoCRM";

export const PIPELINES = {
  8162226: "Воронка продаж",
  8169506: "Воронка перевозки",
  8169518: "Дебиторские задолженности",
  10416842: "Продажа живого скота",
  10219830: "Перевозка живого скота",
};

// Custom fields in amoCRM leads containing Yandex Disk public file links
export const YANDEX_LINK_FIELDS = [
  { id: 850183, name: "Ссылка инвойс", prefix: "Инвойс", category: "doc" },
  { id: 853541, name: "СТ1", prefix: "СТ1", category: "doc" },
  { id: 852633, name: "Фото фуры Китай", prefix: "Фото_фуры_Китай", category: "photo" },
  { id: 852635, name: "Видео фуры Китай", prefix: "Видео_фуры_Китай", category: "video" },
  { id: 852637, name: "Фото фуры Кыргыз", prefix: "Фото_фуры_Кыргыз", category: "photo" },
  { id: 852639, name: "Видео фуры Кыргыз", prefix: "Видео_фуры_Кыргыз", category: "video" },
  { id: 852641, name: "Фото процесса перекидки", prefix: "Фото_перекидки", category: "photo" },
  { id: 852643, name: "Видео процесса перекидки", prefix: "Видео_перекидки", category: "video" },
];

export const EMFY_YD_FIELD_ID = 851069;

export const DOC_EXTENSIONS = new Set([
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".csv",
  ".txt",
  ".rtf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".heic",
]);

export function isValidYandexPublicUrl(raw) {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!/^https?:\/\/(disk\.yandex\.(ru|com)|yadi\.sk)\//i.test(trimmed)) {
    return false;
  }
  // Ignore private client paths like /client/disk/... (handled by rclone)
  if (/\/client\/disk\//i.test(trimmed)) return false;
  return true;
}

export function sanitizeFileName(name) {
  return String(name || "unnamed")
    .replace(/[\/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}
