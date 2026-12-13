/**
 * Resolves a file from `public/` against the Vite base URL.
 * Hardcoded root-relative paths like `/icon.svg` break under the
 * GitHub Pages sub-path (`/med-loc/icon.svg`), so always use this helper
 * for public assets referenced from React code.
 */
export function publicAsset(path: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const clean = path.replace(/^\/+/, '');
  return `${base.endsWith('/') ? base : `${base}/`}${clean}`;
}
