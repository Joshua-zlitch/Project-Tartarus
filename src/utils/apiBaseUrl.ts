/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Resolves the REST API base URL for Project Tartarus:
 * - Inside a packaged Tauri v2 desktop .exe (`tauri://localhost`, `https://tauri.localhost`,
 *   or `__TAURI_INTERNALS__` present on `window`), points directly to the local Python
 *   FastAPI sidecar at `http://127.0.0.1:8000`.
 * - In standard web / Vite + Express dev mode, uses relative paths (`''`) so `/api/...`
 *   routes hit the active origin server.
 */
export function isTauriDesktopRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const win = window as unknown as Record<string, unknown>;
  if ('__TAURI_INTERNALS__' in win || '__TAURI__' in win) {
    return true;
  }
  const protocol = window.location?.protocol || '';
  const hostname = window.location?.hostname || '';
  return (
    protocol === 'tauri:' ||
    hostname === 'tauri.localhost' ||
    (protocol === 'https:' && hostname === 'tauri.localhost')
  );
}

export const API_BASE_URL: string = isTauriDesktopRuntime()
  ? 'http://127.0.0.1:8000'
  : '';

export function resolveApiUrl(apiPath: string): string {
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const base = isTauriDesktopRuntime() ? 'http://127.0.0.1:8000' : API_BASE_URL;
  return `${base}${normalizedPath}`;
}
