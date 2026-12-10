import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import type { AssetCategory } from "@extractor/shared";

interface AssetFormat {
  category: AssetCategory;
  extensions: string[];
  mimeTypes: string[];
}

const ASSET_FORMATS: AssetFormat[] = [
  { category: "image", extensions: ["apng", "avif", "bmp", "gif", "ico", "jng", "jxl", "png", "jpg", "jpeg", "svg", "svgz", "tif", "tiff", "webp"], mimeTypes: ["image/"] },
  { category: "font", extensions: ["eot", "otf", "ttf", "woff", "woff2"], mimeTypes: ["font/", "application/font-woff", "application/x-font-"] },
  { category: "stylesheet", extensions: ["css"], mimeTypes: ["text/css"] },
  { category: "script", extensions: ["cjs", "js", "mjs", "map"], mimeTypes: ["text/javascript", "application/javascript", "application/x-javascript", "text/ecmascript", "application/ecmascript"] },
  { category: "media", extensions: ["aac", "aiff", "avi", "flac", "flv", "m4a", "m4b", "m4s", "m4v", "midi", "mid", "mkv", "mov", "mp3", "mp4", "mpeg", "mpg", "mpd", "m3u8", "oga", "ogg", "ogv", "opus", "ts", "wav", "webm"], mimeTypes: ["audio/", "video/", "application/vnd.apple.mpegurl", "application/x-mpegurl", "application/dash+xml"] },
  { category: "data", extensions: ["json", "lottie", "xml", "webmanifest"], mimeTypes: ["application/json", "application/manifest+json", "application/xml", "text/xml"] },
  { category: "model", extensions: ["3ds", "basis", "bin", "dae", "exr", "fbx", "glb", "gltf", "hdr", "ktx", "ktx2", "mtl", "obj", "ply", "stl", "usdz"], mimeTypes: ["model/"] },
  { category: "document", extensions: ["pdf"], mimeTypes: ["application/pdf"] },
  { category: "other", extensions: ["txt", "wasm"], mimeTypes: ["text/plain", "application/wasm"] }
];

export function normalizeAssetUrl(input: string, baseUrl?: string): string | null {
  try {
    const url = baseUrl ? new URL(input, baseUrl) : new URL(input);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function identifyAsset(url: string, contentType = ""): {
  category: AssetCategory;
  filename: string | null;
  extension: string | null;
  mimeType: string | null;
} {
  const parsed = new URL(url);
  const extension = path.posix.extname(parsed.pathname).slice(1).toLowerCase() || null;
  const mimeType = contentType.split(";")[0]?.trim().toLowerCase() || null;
  const mimeFormat = ASSET_FORMATS.find(({ mimeTypes }) =>
    mimeType !== null && mimeTypes.some((type) =>
      type.endsWith("/") || type.endsWith("-") ? mimeType.startsWith(type) : mimeType === type
    )
  ) ?? (mimeType?.endsWith("+json") || mimeType?.endsWith("+xml")
    ? ASSET_FORMATS.find(({ category }) => category === "data")
    : undefined);
  const genericMime = !mimeType || ["application/octet-stream", "binary/octet-stream", "text/plain"].includes(mimeType);
  const format = mimeFormat ?? (genericMime
    ? ASSET_FORMATS.find(({ extensions }) => extension !== null && extensions.includes(extension))
    : undefined);
  let filename: string | null = null;
  try {
    filename = decodeURIComponent(path.posix.basename(parsed.pathname)) || null;
  } catch {
    filename = path.posix.basename(parsed.pathname) || null;
  }
  return { category: format?.category ?? "unknown", filename, extension, mimeType };
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk: string | Buffer) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function extractImageDimensions(data: Uint8Array, mimeType: string | null, extension: string | null): {
  width: number;
  height: number;
} | null {
  const buffer = Buffer.from(data);
  const format = `${mimeType ?? ""} ${extension ?? ""}`.toLowerCase();
  if (format.includes("png") && buffer.length >= 24 && buffer.toString("hex", 0, 8) === "89504e470d0a1a0a") {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if ((format.includes("gif")) && buffer.length >= 10 && buffer.toString("ascii", 0, 3) === "GIF") {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (format.includes("webp") && buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3)
      };
    }
    if (chunk === "VP8 " && buffer.length >= 30) {
      return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === "VP8L" && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
  if (format.includes("jpeg") || format.includes("jpg")) {
    let offset = 2;
    while (offset + 8 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1]!;
      offset += 2;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { height: buffer.readUInt16BE(offset + 3), width: buffer.readUInt16BE(offset + 5) };
      }
      if (marker === 0xd8 || marker === 0xd9) continue;
      if (offset + 2 > buffer.length) break;
      offset += buffer.readUInt16BE(offset);
    }
  }
  return null;
}

export function validateAssetContent(
  data: Uint8Array,
  category: AssetCategory,
  mimeType: string | null,
  extension: string | null
): string | null {
  const buffer = Buffer.from(data);
  const mime = mimeType?.toLowerCase() ?? "";
  const ext = extension?.toLowerCase() ?? "";
  const genericMime = !mime || ["application/octet-stream", "binary/octet-stream", "text/plain"].includes(mime);
  if (category === "image") {
    const format = genericMime ? ext : mime;
    if (format.includes("png") && buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
      return "INVALID_IMAGE_SIGNATURE";
    }
    if ((format.includes("jpeg") || format.includes("jpg")) &&
      !(buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)) {
      return "INVALID_IMAGE_SIGNATURE";
    }
    if (format.includes("gif") && !["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6))) {
      return "INVALID_IMAGE_SIGNATURE";
    }
    if (format.includes("webp") &&
      (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WEBP")) {
      return "INVALID_IMAGE_SIGNATURE";
    }
    if (format.includes("svg")) {
      const prefix = buffer.toString("utf8", 0, Math.min(buffer.length, 4096))
        .replace(/^\uFEFF?\s*/, "")
        .replace(/^(?:<\?xml\b[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg\b(?:[^>]*\[[\s\S]*?\]\s*)?[^>]*>\s*)?/i, "");
      if (!/^<svg\b/i.test(prefix)) return "INVALID_IMAGE_SIGNATURE";
    }
  }
  if (category === "font") {
    const signature = buffer.toString("ascii", 0, 4);
    if ((mime.includes("woff2") || ext === "woff2") && signature !== "wOF2") return "INVALID_FONT_SIGNATURE";
    if (((mime.includes("woff") && !mime.includes("woff2")) || ext === "woff") && signature !== "wOFF") {
      return "INVALID_FONT_SIGNATURE";
    }
    if ((mime.includes("otf") || ext === "otf") && signature !== "OTTO") return "INVALID_FONT_SIGNATURE";
    if ((mime.includes("ttf") || ext === "ttf") && buffer.subarray(0, 4).toString("hex") !== "00010000") {
      return "INVALID_FONT_SIGNATURE";
    }
  }
  return null;
}

export function isSupportedAsset(category: AssetCategory): boolean {
  return category !== "unknown";
}

export function createAssetByteLimitTransform(maxBytes: number, onChunk: (chunk: Buffer) => void): Transform {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        callback(new Error("ASSET_SIZE_LIMIT_EXCEEDED"));
        return;
      }
      onChunk(chunk);
      callback(null, chunk);
    }
  });
}
