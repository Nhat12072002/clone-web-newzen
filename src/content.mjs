import path from 'node:path';
import { envelopeMessage, errorEnvelopeIn } from './api.mjs';

/** Extensions the NewZenSite editor itself opens through get-public-asset (its isImage check). */
export const ASSET_EXT = new Set(['jpg', 'jpeg', 'gif', 'png', 'webp', 'svg', 'ico']);

/** Other binary formats. read-file is built for text, so these try get-public-asset first too. */
export const BINARY_EXT = new Set([
  'avif', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'cur',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'mp3', 'm4a', 'wav', 'ogg', 'oga', 'ogv',
  'pdf', 'zip', 'gz', 'tgz', 'rar', '7z', 'wasm', 'psd',
]);

export const extOf = (filePath) => path.posix.extname(String(filePath)).slice(1).toLowerCase();
export const isBinaryPath = (filePath) => {
  const ext = extOf(filePath);
  return ASSET_EXT.has(ext) || BINARY_EXT.has(ext);
};

const asciiAt = (buf, offset, text) => buf.length >= offset + text.length && buf.toString('latin1', offset, offset + text.length) === text;
const bytesAt = (buf, offset, list) => buf.length >= offset + list.length && list.every((byte, i) => buf[offset + i] === byte);

/** Checks a file's magic bytes against its extension: true = matches, false = clearly does not, null = no rule. */
export function sniff(ext, buf) {
  switch (ext) {
    case 'png':
      return bytesAt(buf, 0, [0x89, 0x50, 0x4e, 0x47]);
    case 'jpg':
    case 'jpeg':
      return bytesAt(buf, 0, [0xff, 0xd8, 0xff]);
    case 'gif':
      return asciiAt(buf, 0, 'GIF8');
    case 'webp':
      return asciiAt(buf, 0, 'RIFF') && asciiAt(buf, 8, 'WEBP');
    case 'ico':
    case 'cur':
      // Real icon headers, plus PNG files that were simply renamed to .ico (browsers accept those).
      return bytesAt(buf, 0, [0, 0, 1, 0]) || bytesAt(buf, 0, [0, 0, 2, 0]) || bytesAt(buf, 0, [0x89, 0x50, 0x4e, 0x47]);
    case 'bmp':
      return asciiAt(buf, 0, 'BM');
    case 'tif':
    case 'tiff':
      return bytesAt(buf, 0, [0x49, 0x49, 0x2a, 0x00]) || bytesAt(buf, 0, [0x4d, 0x4d, 0x00, 0x2a]);
    case 'psd':
      return asciiAt(buf, 0, '8BPS');
    case 'eot':
      return bytesAt(buf, 34, [0x4c, 0x50]);
    case 'rar':
      return asciiAt(buf, 0, 'Rar!');
    case '7z':
      return bytesAt(buf, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
    case 'svg': {
      // The root element must be <svg>: only a BOM, whitespace, an XML declaration, comments and a
      // DOCTYPE may come first. An HTML error page with an inline icon is not an SVG file.
      const head = buf
        .toString('utf8', 0, Math.min(buf.length, 65536))
        .replace(/^\uFEFF/, '')
        .replace(/^(?:\s+|<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>)*/i, '');
      return /^<svg[\s>/]/i.test(head);
    }
    case 'avif':
    case 'heic':
    case 'heif':
    case 'mp4':
    case 'm4v':
    case 'm4a':
    case 'mov':
      return asciiAt(buf, 4, 'ftyp');
    case 'webm':
    case 'mkv':
      return bytesAt(buf, 0, [0x1a, 0x45, 0xdf, 0xa3]);
    case 'mp3':
      return asciiAt(buf, 0, 'ID3') || (buf.length > 1 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
    case 'wav':
      return asciiAt(buf, 0, 'RIFF') && asciiAt(buf, 8, 'WAVE');
    case 'ogg':
    case 'oga':
    case 'ogv':
      return asciiAt(buf, 0, 'OggS');
    case 'pdf':
      return asciiAt(buf, 0, '%PDF');
    case 'woff':
      return asciiAt(buf, 0, 'wOFF');
    case 'woff2':
      return asciiAt(buf, 0, 'wOF2');
    case 'ttf':
    case 'otf':
      return bytesAt(buf, 0, [0, 1, 0, 0]) || asciiAt(buf, 0, 'OTTO') || asciiAt(buf, 0, 'true');
    case 'zip':
      return asciiAt(buf, 0, 'PK');
    case 'gz':
    case 'tgz':
      return bytesAt(buf, 0, [0x1f, 0x8b]);
    case 'wasm':
      return bytesAt(buf, 0, [0x00, 0x61, 0x73, 0x6d]);
    default:
      return null;
  }
}

/** Formats told apart by their first bytes, to recognise a real file saved under the wrong extension. */
const KNOWN_FORMATS = ['png', 'jpg', 'gif', 'webp', 'bmp', 'tif', 'psd', 'mp4', 'webm', 'ogg', 'wav', 'mp3', 'pdf', 'woff', 'woff2', 'ttf', 'zip', 'gz', 'wasm', 'rar', '7z', 'ico'];

export function detectFormat(buf) {
  return KNOWN_FORMATS.find((ext) => sniff(ext, buf)) ?? null;
}

/**
 * Whether bytes that fail the extension's check can still be kept: yes for a real file in another
 * format (a PNG named .jpg is common on websites), never for something that reads as HTML, XML or
 * JSON (an error page or API message), and never for .svg.
 */
export function keepMismatch(ext, buf) {
  if (ext === 'svg' || !buf.length) return false;
  if (detectFormat(buf)) return true;
  const head = buf.toString('latin1', 0, Math.min(buf.length, 512)).replace(/^\xEF\xBB\xBF/, '').trimStart();
  if (/^[<{[]/.test(head)) return false;
  return buf.subarray(0, 4096).includes(0);
}

const TEXT_ENVELOPE_KEYS = new Set(['status', 'code', 'data', 'message', 'messages']);

/**
 * read-file returns text. Accept both a raw body and a JSON-encoded one: a JSON string
 * ("...") or a success envelope {"status":true,"data":"..."} is unwrapped to the text inside.
 * Any other body (including a .json file served as application/json) is kept byte for byte.
 */
export function decodeReadFile({ bytes, contentType }) {
  if (!/\bjson\b/i.test(contentType || '')) return bytes;
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return bytes;
  }
  if (typeof parsed === 'string') return Buffer.from(parsed, 'utf8');
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    parsed.status === true &&
    typeof parsed.data === 'string' &&
    Object.keys(parsed).every((key) => TEXT_ENVELOPE_KEYS.has(key))
  ) {
    return Buffer.from(parsed.data, 'utf8');
  }
  return bytes;
}

/** Which mismatching body to keep when no source passes the check: the API's own endpoints first. */
const MISMATCH_PREFERENCE = ['get-public-asset', 'read-file', 'public_url', 'get-public-asset (dự phòng)'];

/**
 * Downloads one file the way the dashboard opens it:
 *   1. its public CDN URL, when the listing gives one (no token sent);
 *   2. get-public-asset, for images and other binary files;
 *   3. read-file, for everything else (and as the last resort for binaries);
 *   4. get-public-asset again for any other file read-file could not serve (unlisted binary types).
 * Binary results are checked against the extension's magic bytes, so an error page never ends up
 * saved as an image. Returns { bytes, via, warning? }. `signal` aborts the transfer.
 */
export async function downloadItem(api, projectId, item, { signal } = {}) {
  const remotePath = item.path;
  const ext = extOf(remotePath);
  const binary = ASSET_EXT.has(ext) || BINARY_EXT.has(ext);
  const notes = [];
  const mismatches = [];

  const attempt = async (via, run) => {
    try {
      const res = await run();
      const envelope = errorEnvelopeIn(res.bytes, res.contentType);
      if (envelope) {
        notes.push(`${via}: ${envelopeMessage(envelope) || 'API báo lỗi'}`);
        return null;
      }
      // read-file may wrap text in JSON; decodeReadFile leaves anything else byte for byte.
      const bytes = via === 'read-file' ? decodeReadFile(res) : res.bytes;
      if (binary && sniff(ext, bytes) === false) {
        notes.push(`${via}: nội dung không khớp định dạng .${ext}`);
        if (keepMismatch(ext, bytes)) mismatches.push({ bytes, via });
        return null;
      }
      return { bytes, via };
    } catch (err) {
      if (err?.code === 'UNAUTHORIZED' || err?.code === 'ABORTED') throw err;
      notes.push(`${via}: ${err?.message || err}`);
      return null;
    }
  };

  let result = null;
  if (typeof item.public_url === 'string' && /^https?:\/\//i.test(item.public_url)) {
    result = await attempt('public_url', () => api.fetchPublic(item.public_url, { signal }));
  }
  if (!result && binary) {
    result = await attempt('get-public-asset', () => api.getPublicAsset(projectId, remotePath, { signal }));
  }
  if (!result) {
    result = await attempt('read-file', () => api.readFile(projectId, remotePath, { signal }));
  }
  if (!result && !binary) {
    result = await attempt('get-public-asset (dự phòng)', () => api.getPublicAsset(projectId, remotePath, { signal }));
  }
  if (result) return result;
  mismatches.sort((a, b) => MISMATCH_PREFERENCE.indexOf(a.via) - MISMATCH_PREFERENCE.indexOf(b.via));
  if (mismatches.length) {
    const found = detectFormat(mismatches[0].bytes);
    return {
      ...mismatches[0],
      warning: found ? `nội dung là file .${found} nhưng tên có đuôi .${ext} — vẫn lưu nguyên bản` : `nội dung có thể không đúng định dạng .${ext} (${notes.join('; ')})`,
    };
  }
  throw new Error(notes.join(' | ') || 'không tải được');
}
