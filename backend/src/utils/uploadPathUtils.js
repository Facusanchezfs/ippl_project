'use strict';

const UPLOADS_PREFIX = '/uploads/';

/**
 * Normalizes a reference to an uploaded file so it is always persisted as a
 * relative path (`/uploads/...`), never as an absolute URL.
 *
 * The frontend prefixes the API host when reading (so the media element can play
 * the file) and some flows send that already-prefixed value back on save. Storing
 * it as-is makes the next read prefix it again, producing an unusable URL. Taking
 * the last `/uploads/` occurrence handles the absolute URL and the doubled-prefix
 * case alike, and heals rows that were already corrupted.
 *
 * @param {unknown} value
 * @returns {string|null} relative path under /uploads/, or null when unusable
 */
function normalizeUploadPath(value) {
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  const start = trimmed.lastIndexOf(UPLOADS_PREFIX);
  if (start === -1) return null;

  const normalized = trimmed.slice(start);
  if (normalized.includes('..')) return null;

  return normalized;
}

module.exports = { normalizeUploadPath };
