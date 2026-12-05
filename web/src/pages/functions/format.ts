/** Formats an mtime from the admin API (epoch ms or ISO string). */
export function formatMtime(mtime: number | string | null | undefined): string {
  if (mtime == null || mtime === '') return '–';
  const date = new Date(mtime);
  return Number.isNaN(date.getTime()) ? String(mtime) : date.toLocaleString();
}
