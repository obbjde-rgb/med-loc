export interface MushafRiwayaInfo {
  key: string;
  label: string;
  reader: string;
  textEdition: string;
  imageUrl: ((page: number) => string) | null;
  mimeType: string | null;
}

const hafsImage = (page: number) =>
  `https://cdn.jsdelivr.net/gh/GovarJabbar/Quran-PNG@master/${String(page).padStart(3, '0')}.png`;

const warshImage = (page: number) =>
  `https://cdn.jsdelivr.net/gh/QuranHub/quran-pages-images@main/kfgqpc/warsh/${page}.jpg`;

export const MUSHAF_RIWAYAT: Record<string, MushafRiwayaInfo> = {
  hafs: {
    key: 'hafs',
    label: 'حفص عن عاصم',
    reader: 'عاصم الكوفي',
    textEdition: 'quran-uthmani',
    imageUrl: hafsImage,
    mimeType: 'image/png',
  },
  hafs_smart: {
    key: 'hafs_smart',
    label: 'مصحف المدينة الذكي (حفص)',
    reader: 'مجمع الملك فهد',
    textEdition: 'ara-quranuthmanihaf',
    imageUrl: hafsImage,
    mimeType: 'image/png',
  },
  warsh: {
    key: 'warsh',
    label: 'ورش عن نافع',
    reader: 'نافع المدني',
    textEdition: 'ara-quranwarsh',
    imageUrl: warshImage,
    mimeType: 'image/jpeg',
  },
  qaloon: {
    key: 'qaloon',
    label: 'قالون عن نافع',
    reader: 'نافع المدني',
    textEdition: 'ara-quranqaloon',
    imageUrl: null,
    mimeType: null,
  },
  doori: {
    key: 'doori',
    label: 'الدوري عن أبي عمرو',
    reader: 'أبو عمرو البصري',
    textEdition: 'ara-qurandoori',
    imageUrl: null,
    mimeType: null,
  },
  soosi: {
    key: 'soosi',
    label: 'السوسي عن أبي عمرو',
    reader: 'أبو عمرو البصري',
    textEdition: 'ara-quransoosi',
    imageUrl: null,
    mimeType: null,
  },
  shouba: {
    key: 'shouba',
    label: 'شعبة عن عاصم',
    reader: 'عاصم الكوفي',
    textEdition: 'ara-quranshouba',
    imageUrl: null,
    mimeType: null,
  },
  bazzi: {
    key: 'bazzi',
    label: 'البزي عن ابن كثير',
    reader: 'ابن كثير المكي',
    textEdition: 'ara-quranbazzi',
    imageUrl: null,
    mimeType: null,
  },
  qumbul: {
    key: 'qumbul',
    label: 'قنبل عن ابن كثير',
    reader: 'ابن كثير المكي',
    textEdition: 'ara-quranqumbul',
    imageUrl: null,
    mimeType: null,
  },
  indopak: {
    key: 'indopak',
    label: 'المصحف النستعليق (Indopak)',
    reader: 'رسم الهند وباكستان',
    textEdition: 'ara-quranindopak',
    imageUrl: null,
    mimeType: null,
  },
  simple: {
    key: 'simple',
    label: 'الرسم الإملائي الميسر',
    reader: 'إملائي قياسي',
    textEdition: 'ara-quran-la1',
    imageUrl: null,
    mimeType: null,
  },
};

const ALIASES: Record<string, string> = {
  hafs: 'hafs',
  hafs_smart: 'hafs_smart',
  uthmani: 'hafs',
  warsh: 'warsh',
  qaloon: 'qaloon',
  qaaloon: 'qaloon',
  doori: 'doori',
  douri: 'doori',
  duri: 'doori',
  soosi: 'soosi',
  susi: 'soosi',
  shouba: 'shouba',
  shubah: 'shouba',
  bazzi: 'bazzi',
  qumbul: 'qumbul',
  qunbul: 'qumbul',
  indopak: 'indopak',
  simple: 'simple',
};

function normalizeKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
    .trim();
}

const ARABIC_ALIASES: Array<[RegExp, string]> = [
  [/قالون/, 'qaloon'],
  [/ورش/, 'warsh'],
  [/الدوري|دوري/, 'doori'],
  [/السوسي|سوسي/, 'soosi'],
  [/شعبه|شعبة/, 'shouba'],
  [/البزي|بزي/, 'bazzi'],
  [/قنبل/, 'qumbul'],
  [/هند/, 'indopak'],
  [/املائي|املاء/, 'simple'],
  [/حفص|عاصم|عثماني/, 'hafs'],
];

export function detectMushafRiwaya(raw?: string): string {
  const normalized = normalizeKey(raw || 'hafs');
  if (!normalized) return 'hafs';
  if (ALIASES[normalized]) return ALIASES[normalized];
  if (MUSHAF_RIWAYAT[normalized]) return normalized;
  for (const [re, key] of ARABIC_ALIASES) {
    if (re.test(normalized)) return key;
  }
  return 'hafs';
}

export function resolveMushafRiwaya(raw?: string): MushafRiwayaInfo {
  return MUSHAF_RIWAYAT[detectMushafRiwaya(raw)] || MUSHAF_RIWAYAT.hafs;
}

export function mushafPageImage(riwaya: string | undefined, page: number): {
  info: MushafRiwayaInfo;
  imageUrl: string | null;
  mimeType: string | null;
} {
  const info = resolveMushafRiwaya(riwaya);
  const imageUrl = info.imageUrl ? info.imageUrl(page) : null;
  return { info, imageUrl, mimeType: imageUrl ? info.mimeType : null };
}

export function mushafImageRiwayat(): Array<{ key: string; label: string }> {
  return Object.values(MUSHAF_RIWAYAT)
    .filter((r) => Boolean(r.imageUrl))
    .map((r) => ({ key: r.key, label: r.label }));
}
