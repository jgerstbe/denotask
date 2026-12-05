const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** `HH:mm:ss.SSS` in local time. */
export function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
