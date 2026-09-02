const UPLOADS_PREFIX = '/uploads/';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

/**
 * Extracts the relative `/uploads/...` path from any stored reference.
 *
 * Older rows may hold an absolute URL (or even a doubled host prefix) because the
 * display value used to be sent back on save. Taking the last `/uploads/`
 * occurrence recovers the real path in every case, so those rows render correctly
 * without a data migration.
 */
export const toUploadPath = (value: string | null | undefined): string | undefined => {
  if (typeof value !== 'string') return undefined;

  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const start = trimmed.lastIndexOf(UPLOADS_PREFIX);
  if (start === -1) return undefined;

  return trimmed.slice(start);
};

/**
 * Builds the URL a media element can load from a stored upload reference.
 * Idempotent: passing an already-prefixed URL does not prefix it twice.
 */
export const resolveUploadUrl = (value: string | null | undefined): string | undefined => {
  const path = toUploadPath(value);
  return path ? `${API_URL}${path}` : undefined;
};
