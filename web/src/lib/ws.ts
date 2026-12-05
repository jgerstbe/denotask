import { settingsStore } from '../stores/settingsStore';
import { apiUrl } from './api';

/**
 * Builds a WebSocket URL (e.g. `/ws`, `/logs`) against the configured base URL,
 * switching http(s) to ws(s) and adding the API key as `bearerToken` query param.
 */
export function wsUrl(
  path: string,
  params: Record<string, string> = {},
  token: string = settingsStore.state.apiKey,
): string {
  const url = new URL(apiUrl(path));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (token) url.searchParams.set('bearerToken', token);
  return url.toString();
}
