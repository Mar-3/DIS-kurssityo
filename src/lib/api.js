import { notifySessionExpired } from '../auth/session-events.js';

export class ApiError extends Error {
  constructor(message, { status, code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * JSON request to the backend. Returns the response's `data`, plus `replayed`
 * when the server answered a retried idempotent request from its stored result.
 */
export async function api(path, { method = 'GET', body, idempotencyKey, query } = {}) {
  const search = query
    ? `?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined && value !== '' && value !== null))}`
    : '';
  const response = await fetch(`/api${path}${search === '?' ? '' : search}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (response.status === 401 && !path.startsWith('/employees/login') && path !== '/employees/session') notifySessionExpired();
  if (!response.ok) {
    const error = payload.error;
    const message = typeof error === 'string' ? error : error?.message ?? `${response.status} ${response.statusText}`;
    const details = Array.isArray(error?.details) ? error.details : [];
    const detailText = details.map(({ field, issue }) => `${field ? `${field}: ` : ''}${issue}`).join(' · ');
    throw new ApiError([message, detailText].filter(Boolean).join(' — '), { status: response.status, code: error?.code, details });
  }
  const data = payload.data ?? payload;
  if (response.headers.get('Idempotency-Replayed') === 'true' && data && typeof data === 'object') {
    return { ...data, replayed: true };
  }
  return data;
}

export const newKey = () => crypto.randomUUID();

export const toMinor = (value) => Math.round(Number(value) * 100);
export const fromMinor = (minor) => (Number(minor ?? 0) / 100).toFixed(2);

export function money(minor, currency = 'EUR') {
  if (minor === undefined || minor === null) return '—';
  try {
    return new Intl.NumberFormat('fi-FI', { style: 'currency', currency }).format(minor / 100);
  } catch {
    return `${fromMinor(minor)} ${currency}`;
  }
}

export function dateTime(value) {
  return value ? new Date(value).toLocaleString('fi-FI', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

export function hasPermission(user, permission) {
  return (user?.permissions ?? []).includes(permission);
}
