const INVISIBLE_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Normalizes a single phone number into digits starting with `62` (e.g. `6282212345678`)
 * for WhatsApp Gateway and `wa.me/` links. Preserves WhatsApp JIDs containing `@`.
 */
export function normalizeSinglePhoneTo62(raw?: string | null): string {
  const cleaned = String(raw || '').replace(INVISIBLE_BIDI_RE, '').trim();
  if (!cleaned) return '';
  if (cleaned.includes('@')) return cleaned;

  let digits = cleaned.replace(/\D/g, '');
  if (!digits) return '';

  if (digits.startsWith('0062')) {
    digits = '62' + digits.slice(4);
  }
  if (digits.startsWith('620')) {
    digits = digits.replace(/^620+/, '62');
  } else if (digits.startsWith('0')) {
    digits = digits.replace(/^0+/, '62');
  } else if (digits.startsWith('8')) {
    digits = '62' + digits;
  }

  return digits;
}

/**
 * Normalizes one or multiple `|`-separated phone numbers into `628...` digits
 * so WA Gateway always receives a valid Indonesian international format.
 */
export function normalizePhoneTo62(raw?: string | null): string {
  return String(raw || '')
    .split('|')
    .map((part) => normalizeSinglePhoneTo62(part))
    .filter(Boolean)
    .join('|');
}

/**
 * Formats one or multiple `|`-separated phone numbers for display/storage as `+628...`.
 */
export function formatPhonePlus62(raw?: string | null): string {
  return String(raw || '')
    .split('|')
    .map((part) => {
      const normalized = normalizeSinglePhoneTo62(part);
      if (!normalized) return '';
      if (normalized.includes('@')) return normalized;
      return normalized.startsWith('62') ? `+${normalized}` : normalized;
    })
    .filter(Boolean)
    .join('|');
}

/**
 * Backward-compatible alias returning `+628...` or `null` when empty.
 */
export function normalizeIndonesianPhone(phone?: string | null): string | null {
  const formatted = formatPhonePlus62(phone);
  return formatted || null;
}
