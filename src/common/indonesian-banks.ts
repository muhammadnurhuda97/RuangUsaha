export interface IndonesianBankInfo {
  code: string;
  name: string;
  shortLabel: string;
  group: 'Bank BUMN & Himbara' | 'Bank Swasta Nasional' | 'Bank Digital' | 'Bank Pembangunan Daerah';
  bg: string;
  fg: string;
  accent: string;
}

export const INDONESIAN_BANKS: IndonesianBankInfo[] = [
  // Bank BUMN & Himbara
  { code: 'BCA', name: 'Bank Central Asia (BCA)', shortLabel: 'BCA', group: 'Bank Swasta Nasional', bg: '#003D79', fg: '#FFFFFF', accent: '#60A5FA' },
  { code: 'MANDIRI', name: 'Bank Mandiri', shortLabel: 'MANDIRI', group: 'Bank BUMN & Himbara', bg: '#003D79', fg: '#FFFFFF', accent: '#FFB81C' },
  { code: 'BRI', name: 'Bank Rakyat Indonesia (BRI)', shortLabel: 'BRI', group: 'Bank BUMN & Himbara', bg: '#00529C', fg: '#FFFFFF', accent: '#F59E0B' },
  { code: 'BNI', name: 'Bank Negara Indonesia (BNI)', shortLabel: 'BNI', group: 'Bank BUMN & Himbara', bg: '#005E6A', fg: '#FFFFFF', accent: '#F15A22' },
  { code: 'BTN', name: 'Bank Tabungan Negara (BTN)', shortLabel: 'BTN', group: 'Bank BUMN & Himbara', bg: '#004A8F', fg: '#FFFFFF', accent: '#FBBF24' },
  { code: 'BSI', name: 'Bank Syariah Indonesia (BSI)', shortLabel: 'BSI', group: 'Bank BUMN & Himbara', bg: '#00A39D', fg: '#FFFFFF', accent: '#F59E0B' },

  // Bank Swasta Nasional
  { code: 'CIMB', name: 'CIMB Niaga', shortLabel: 'CIMB', group: 'Bank Swasta Nasional', bg: '#790008', fg: '#FFFFFF', accent: '#EF4444' },
  { code: 'PERMATA', name: 'Bank Permata', shortLabel: 'PERMATA', group: 'Bank Swasta Nasional', bg: '#15803D', fg: '#FFFFFF', accent: '#4ADE80' },
  { code: 'DANAMON', name: 'Bank Danamon', shortLabel: 'DANAMON', group: 'Bank Swasta Nasional', bg: '#EA580C', fg: '#FFFFFF', accent: '#FACC15' },
  { code: 'PANIN', name: 'Bank Panin', shortLabel: 'PANIN', group: 'Bank Swasta Nasional', bg: '#1E3A8A', fg: '#FFFFFF', accent: '#EF4444' },
  { code: 'OCBC', name: 'OCBC Indonesia', shortLabel: 'OCBC', group: 'Bank Swasta Nasional', bg: '#B91C1C', fg: '#FFFFFF', accent: '#FCA5A5' },
  { code: 'MAYBANK', name: 'Maybank Indonesia', shortLabel: 'MAYBANK', group: 'Bank Swasta Nasional', bg: '#FACC15', fg: '#111827', accent: '#111827' },
  { code: 'MEGA', name: 'Bank Mega', shortLabel: 'MEGA', group: 'Bank Swasta Nasional', bg: '#1E293B', fg: '#FFFFFF', accent: '#F59E0B' },
  { code: 'BUKOPIN', name: 'KB Bank (Bukopin)', shortLabel: 'KB BANK', group: 'Bank Swasta Nasional', bg: '#92400E', fg: '#FFFFFF', accent: '#FBBF24' },
  { code: 'SINARMAS', name: 'Bank Sinarmas', shortLabel: 'SINARMAS', group: 'Bank Swasta Nasional', bg: '#991B1B', fg: '#FFFFFF', accent: '#F87171' },
  { code: 'BTPN', name: 'Bank BTPN / SMBC Indonesia', shortLabel: 'BTPN', group: 'Bank Swasta Nasional', bg: '#0F766E', fg: '#FFFFFF', accent: '#5EEAD4' },
  { code: 'UOB', name: 'UOB Indonesia', shortLabel: 'UOB', group: 'Bank Swasta Nasional', bg: '#003087', fg: '#FFFFFF', accent: '#DC2626' },
  { code: 'HSBC', name: 'HSBC Indonesia', shortLabel: 'HSBC', group: 'Bank Swasta Nasional', bg: '#DB0011', fg: '#FFFFFF', accent: '#FFFFFF' },
  { code: 'DBS', name: 'Bank DBS Indonesia', shortLabel: 'DBS', group: 'Bank Swasta Nasional', bg: '#991B1B', fg: '#FFFFFF', accent: '#F87171' },
  { code: 'MUAMALAT', name: 'Bank Muamalat Indonesia', shortLabel: 'MUAMALAT', group: 'Bank Swasta Nasional', bg: '#4C1D95', fg: '#FFFFFF', accent: '#C4B5FD' },
  { code: 'BCA_SYARIAH', name: 'BCA Syariah', shortLabel: 'BCA SYR', group: 'Bank Swasta Nasional', bg: '#0369A1', fg: '#FFFFFF', accent: '#38BDF8' },
  { code: 'MESTIKA', name: 'Bank Mestika Dharma', shortLabel: 'MESTIKA', group: 'Bank Swasta Nasional', bg: '#047857', fg: '#FFFFFF', accent: '#6EE7B7' },
  { code: 'MAYAPADA', name: 'Bank Mayapada', shortLabel: 'MAYAPADA', group: 'Bank Swasta Nasional', bg: '#1D4ED8', fg: '#FFFFFF', accent: '#93C5FD' },
  { code: 'ARTHA', name: 'Bank Artha Graha', shortLabel: 'AG', group: 'Bank Swasta Nasional', bg: '#0F172A', fg: '#FFFFFF', accent: '#38BDF8' },
  { code: 'BUMI_ARTA', name: 'Bank Bumi Arta', shortLabel: 'BBA', group: 'Bank Swasta Nasional', bg: '#1E40AF', fg: '#FFFFFF', accent: '#93C5FD' },

  // Bank Digital
  { code: 'JAGO', name: 'Bank Jago', shortLabel: 'JAGO', group: 'Bank Digital', bg: '#F59E0B', fg: '#111827', accent: '#7C3AED' },
  { code: 'SEABANK', name: 'SeaBank Indonesia', shortLabel: 'SEABANK', group: 'Bank Digital', bg: '#EA580C', fg: '#FFFFFF', accent: '#FED7AA' },
  { code: 'BLU', name: 'blu by BCA Digital', shortLabel: 'BLU', group: 'Bank Digital', bg: '#0284C7', fg: '#FFFFFF', accent: '#38BDF8' },
  { code: 'NEOBANK', name: 'Bank Neo Commerce (BNC)', shortLabel: 'NEO', group: 'Bank Digital', bg: '#FACC15', fg: '#111827', accent: '#111827' },
  { code: 'ALLO', name: 'Allo Bank Indonesia', shortLabel: 'ALLO', group: 'Bank Digital', bg: '#2563EB', fg: '#FFFFFF', accent: '#60A5FA' },
  { code: 'LINEBANK', name: 'LINE Bank by Hana Bank', shortLabel: 'LINE', group: 'Bank Digital', bg: '#16A34A', fg: '#FFFFFF', accent: '#86EFAC' },
  { code: 'SUPERBANK', name: 'Superbank', shortLabel: 'SUPER', group: 'Bank Digital', bg: '#65A30D', fg: '#FFFFFF', accent: '#BEF264' },
  { code: 'KROM', name: 'Krom Bank Indonesia', shortLabel: 'KROM', group: 'Bank Digital', bg: '#4F46E5', fg: '#FFFFFF', accent: '#A5B4FC' },
  { code: 'HIBANK', name: 'hibank', shortLabel: 'HIBANK', group: 'Bank Digital', bg: '#0D9488', fg: '#FFFFFF', accent: '#99F6E4' },

  // Bank Pembangunan Daerah (BPD)
  { code: 'DKI', name: 'Bank DKI', shortLabel: 'DKI', group: 'Bank Pembangunan Daerah', bg: '#DC2626', fg: '#FFFFFF', accent: '#FDBA74' },
  { code: 'BJB', name: 'Bank BJB (Jawa Barat & Banten)', shortLabel: 'BJB', group: 'Bank Pembangunan Daerah', bg: '#0284C7', fg: '#FFFFFF', accent: '#FACC15' },
  { code: 'JATENG', name: 'Bank Jateng', shortLabel: 'JATENG', group: 'Bank Pembangunan Daerah', bg: '#1D4ED8', fg: '#FFFFFF', accent: '#FACC15' },
  { code: 'JATIM', name: 'Bank Jatim', shortLabel: 'JATIM', group: 'Bank Pembangunan Daerah', bg: '#B91C1C', fg: '#FFFFFF', accent: '#FDE047' },
  { code: 'DIY', name: 'Bank BPD DIY', shortLabel: 'BPD DIY', group: 'Bank Pembangunan Daerah', bg: '#0369A1', fg: '#FFFFFF', accent: '#7DD3FC' },
  { code: 'SUMUT', name: 'Bank Sumut', shortLabel: 'SUMUT', group: 'Bank Pembangunan Daerah', bg: '#0F766E', fg: '#FFFFFF', accent: '#FDE047' },
  { code: 'NAGARI', name: 'Bank Nagari (Sumbar)', shortLabel: 'NAGARI', group: 'Bank Pembangunan Daerah', bg: '#1E3A8A', fg: '#FFFFFF', accent: '#F59E0B' },
  { code: 'RIAU_KEPRI', name: 'Bank Riau Kepri Syariah', shortLabel: 'BRK', group: 'Bank Pembangunan Daerah', bg: '#047857', fg: '#FFFFFF', accent: '#FACC15' },
  { code: 'SUMSEL_BABEL', name: 'Bank Sumsel Babel', shortLabel: 'BSB', group: 'Bank Pembangunan Daerah', bg: '#0369A1', fg: '#FFFFFF', accent: '#F59E0B' },
  { code: 'BPD_BALI', name: 'Bank BPD Bali', shortLabel: 'BPD BALI', group: 'Bank Pembangunan Daerah', bg: '#991B1B', fg: '#FFFFFF', accent: '#FBBF24' },
  { code: 'KALTIMTARA', name: 'Bankaltimtara', shortLabel: 'KALTIM', group: 'Bank Pembangunan Daerah', bg: '#15803D', fg: '#FFFFFF', accent: '#FDE047' },
  { code: 'SULSELBAR', name: 'Bank Sulselbar', shortLabel: 'SULSEL', group: 'Bank Pembangunan Daerah', bg: '#004A8F', fg: '#FFFFFF', accent: '#FACC15' },
  { code: 'PAPUA', name: 'Bank Papua', shortLabel: 'PAPUA', group: 'Bank Pembangunan Daerah', bg: '#166534', fg: '#FFFFFF', accent: '#FDE047' },
  { code: 'ACEH', name: 'Bank Aceh Syariah', shortLabel: 'ACEH', group: 'Bank Pembangunan Daerah', bg: '#065F46', fg: '#FFFFFF', accent: '#34D399' },
];

export function findIndonesianBank(bankNameOrCode?: string | null): IndonesianBankInfo | null {
  const q = (bankNameOrCode || '').trim().toLowerCase();
  if (!q) return null;
  const exact = INDONESIAN_BANKS.find(
    (b) => b.name.toLowerCase() === q || b.code.toLowerCase() === q || b.shortLabel.toLowerCase() === q,
  );
  if (exact) return exact;
  return (
    INDONESIAN_BANKS.find(
      (b) => q.includes(b.code.toLowerCase()) || b.name.toLowerCase().includes(q),
    ) || null
  );
}

export function getBankLogoDataUri(bankNameOrCode?: string | null): string {
  const matched = findIndonesianBank(bankNameOrCode);
  const raw = (bankNameOrCode || 'BANK').trim();
  const label = matched
    ? matched.shortLabel
    : raw.replace(/[^a-zA-Z0-9 ]/g, '').trim().slice(0, 6).toUpperCase() || 'BANK';
  const bg = matched ? matched.bg : '#1E293B';
  const fg = matched ? matched.fg : '#FFFFFF';
  const accent = matched ? matched.accent : '#60A5FA';
  const fontSize = label.length >= 7 ? 11 : label.length >= 5 ? 12.5 : 15;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="84" height="40" viewBox="0 0 84 40">`
    + `<rect width="84" height="40" rx="8" fill="${bg}"/>`
    + `<rect x="0" y="34" width="84" height="6" rx="2" fill="${accent}" fill-opacity="0.9"/>`
    + `<text x="42" y="21" text-anchor="middle" dominant-baseline="middle" font-family="Inter,Arial,sans-serif" font-weight="800" font-size="${fontSize}" letter-spacing="0.4" fill="${fg}">${label}</text>`
    + `</svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
