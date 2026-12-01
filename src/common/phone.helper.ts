/**
 * Normalize Indonesian phone numbers to international `+62` format on storage
 * while allowing users to enter local `08...` numbers in forms.
 */
export function normalizeIndonesianPhone(phone?: string | null): string | null {
  const raw = (phone || '').trim();
  if (!raw) return null;

  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('0')) {
    return '+62' + digits.slice(1);
  }
  if (digits.startsWith('62')) {
    return '+' + digits;
  }
  if (digits.startsWith('8')) {
    return '+62' + digits;
  }
  return '+' + digits;
}
