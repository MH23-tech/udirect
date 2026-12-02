import zlib from "node:zlib";

/**
 * Minimal zero-dependency ZIP reader + OOXML text extractor for .docx and .xlsx buffers.
 * Allows UDirect AI Brain to parse Word invoices/contracts and Excel packing lists
 * without requiring native npm build tools on Windows or macOS.
 */
export function readZipEntries(buffer) {
  const entries = new Map();
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP/Office archive (EOCD signature not found)");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const compression = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");

    cursor += 46 + nameLen + extraLen + commentLen;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buffer.subarray(dataStart, dataStart + compressedSize);

    if (compression === 0) {
      entries.set(name, rawSlice);
    } else if (compression === 8) {
      try {
        entries.set(name, zlib.inflateRawSync(rawSlice));
      } catch {
        // Skip corrupt entry gracefully
      }
    }
  }
  return entries;
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function extractDocxText(buffer) {
  const entries = readZipEntries(buffer);
  const docXml = entries.get("word/document.xml")?.toString("utf8") || "";
  if (!docXml) return "";
  return decodeXmlEntities(
    docXml
      .replace(/<\/w:p>/g, "\n")
      .replace(/<\/w:tc>/g, " | ")
      .replace(/<[^>]+>/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

export function extractXlsxText(buffer) {
  const entries = readZipEntries(buffer);
  const sharedStringsXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const sharedStrings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRegex.exec(sharedStringsXml)) !== null) {
    const text = decodeXmlEntities(m[1].replace(/<[^>]+>/g, ""));
    sharedStrings.push(text);
  }

  const sheetNames = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort();

  const lines = [];
  for (const sheetName of sheetNames) {
    const xml = entries.get(sheetName)?.toString("utf8") || "";
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRegex.exec(xml)) !== null) {
      const cells = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cellRegex.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const body = cm[2];
        const isShared = /\bt="s"/.test(attrs);
        const valMatch = body.match(/<v>([\s\S]*?)<\/v>/) || body.match(/<t[^>]*>([\s\S]*?)<\/t>/);
        if (!valMatch) continue;
        const rawVal = valMatch[1];
        const resolved = isShared ? sharedStrings[Number(rawVal)] ?? rawVal : rawVal;
        cells.push(decodeXmlEntities(String(resolved).trim()));
      }
      if (cells.length > 0) lines.push(cells.join(" | "));
    }
  }
  return lines.join("\n").trim();
}
