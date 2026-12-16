import { UsageError } from './errors.mjs';

const EXAMPLE = 'https://apps.newzensite.com/organization-12/projects/1234/files';

/**
 * Accepts a project ID ("1234") or any NewZenSite dashboard URL of the project
 * (".../organization-12/projects/1234/files", ".../projects/1234/pages", ...).
 */
export function parseProjectRef(input) {
  const text = input == null ? '' : String(input).trim();
  if (!text) throw new UsageError(`Thiếu project. Truyền URL (vd ${EXAMPLE}) hoặc ID (vd 1234).`);
  if (/^\d+$/.test(text)) return { projectId: Number(text), orgId: null, url: null };

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(`Không hiểu "${text}". Truyền URL dạng ${EXAMPLE} hoặc ID 1234.`);
  }
  const full = url.pathname.match(/\/organization-(\d+)\/projects\/(\d+)(?:\/|$)/);
  if (full) return { projectId: Number(full[2]), orgId: Number(full[1]), url: url.href };
  const short = url.pathname.match(/\/projects\/(\d+)(?:\/|$)/);
  if (short) return { projectId: Number(short[1]), orgId: null, url: url.href };
  throw new UsageError(`URL không chứa ID project: ${text}. Ví dụ đúng: ${EXAMPLE}`);
}
