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

/**
 * Builds all Indonesian lookup variants (`+628...`, `628...`, `08...`) from any
 * user input (`08xxx`, `628xxx`, `+628xxx`, `8xxx`) so login/lookup matches
 * regardless of whether the stored phone uses `+62`, WA Gateway `62`, or legacy `08`.
 */
export function buildIndonesianPhoneVariants(raw?: string | null): string[] {
  const wa62 = normalizeSinglePhoneTo62(raw);
  if (!wa62) return [];
  if (wa62.includes('@')) return [wa62];
  if (wa62.startsWith('62') && wa62.length >= 9) {
    const bare8 = wa62.slice(2);
    const local0 = `0${bare8}`;
    return Array.from(new Set([`+${wa62}`, wa62, local0, bare8]));
  }
  return [wa62];
}
