import { calculateZakat, computeInheritanceShares } from './inheritanceCalc';

/**
 * Client-side implementation of `/api/islamic/*` for the static
 * (GitHub Pages) deployment. Mirrors `server/islamicApiRoutes.ts`:
 * the server routes are thin proxies over public CORS-enabled APIs
 * (Quran.com, AlQuran Cloud, Aladhan, IslamHouse, HadeethEnc,
 * MP3Quran, jsDelivr/GitHub datasets), so the browser can call the
 * same upstreams directly and reshape responses identically.
 * This keeps the GitHub Pages site fully working when the local
 * backend (ports 3000/3002) is stopped.
 */

type FetchFn = typeof fetch;

const cache = new Map<string, { expiresAt: number; data: unknown }>();

async function fetchJsonCached<T>(fetchFn: FetchFn, url: string, ttlMs = 20 * 60 * 1000, timeoutMs = 15000): Promise<T> {
  const now = Date.now();
  const hit = cache.get(url);
  if (hit && hit.expiresAt > now) return hit.data as T;
  const resp = await fetchFn(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${url}`);
  const data = (await resp.json()) as T;
  cache.set(url, { expiresAt: now + ttlMs, data });
  return data;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function normalizeArabic(text: string): string {
  return String(text || '')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const RIWAYA_FAWAZ_MAP: Record<string, { edition: string }> = {
  hafs: { edition: 'ara-quranuthmanihaf' },
  hafs_smart: { edition: 'ara-kingfahadquranc' },
  warsh: { edition: 'ara-quranwarsh' },
  qaloon: { edition: 'ara-quranqaloon' },
  doori: { edition: 'ara-qurandoori' },
  soosi: { edition: 'ara-quransoosi' },
  shouba: { edition: 'ara-quranshouba' },
  bazzi: { edition: 'ara-quranbazzi' },
  qumbul: { edition: 'ara-quranqumbul' },
  indopak: { edition: 'ara-quranindopak' },
  simple: { edition: 'ara-quran-la1' },
};

const MUSHAF_LABELS: Record<string, string> = {
  hafs: 'حفص عن عاصم',
  hafs_smart: 'مصحف المدينة الذكي (حفص)',
  warsh: 'ورش عن نافع',
  qaloon: 'قالون عن نافع',
  doori: 'الدوري عن أبي عمرو',
  soosi: 'السوسي عن أبي عمرو',
  shouba: 'شعبة عن عاصم',
  bazzi: 'البزي عن ابن كثير',
  qumbul: 'قنبل عن ابن كثير',
  indopak: 'المصحف النستعليق (Indopak)',
  simple: 'الرسم الإملائي الميسر',
};

function mushafPageImage(riwaya: string, page: number): { key: string; label: string; imageUrl: string | null } {
  const key = MUSHAF_LABELS[riwaya] ? riwaya : 'hafs';
  let imageUrl: string | null = null;
  if (key === 'hafs' || key === 'hafs_smart') {
    imageUrl = `https://cdn.jsdelivr.net/gh/GovarJabbar/Quran-PNG@master/${String(page).padStart(3, '0')}.png`;
  } else if (key === 'warsh') {
    imageUrl = `https://cdn.jsdelivr.net/gh/QuranHub/quran-pages-images@main/kfgqpc/warsh/${page}.jpg`;
  }
  return { key, label: MUSHAF_LABELS[key], imageUrl };
}

function buildAyahAudioUrl(surah: number, ayah: number, reciterFolder = 'Alafasy_128kbps'): string {
  const s = String(surah).padStart(3, '0');
  const a = String(ayah).padStart(3, '0');
  return `https://everyayah.com/data/${reciterFolder}/${s}${a}.mp3`;
}

const VERIFIED_HARAMAIN_STREAMS = [
  {
    id: 'quran_makkah',
    name: 'قناة القرآن الكريم المباشرة — المسجد الحرام (مكة المكرمة)',
    shortName: 'القرآن الكريم · مكة',
    city: 'مكة المكرمة',
    url: 'https://cdn-globecast.akamaized.net/live/eds/saudi_quran/hls_roku/index.m3u8',
    backupUrl: 'https://media2.streambrothers.com:1936/8122/8122/playlist.m3u8',
    type: 'tv' as const,
  },
  {
    id: 'sunnah_madinah',
    name: 'قناة السنة النبوية المباشرة — المسجد النبوي (المدينة المنورة)',
    shortName: 'السنة النبوية · المدينة',
    city: 'المدينة المنورة',
    url: 'https://cdn-globecast.akamaized.net/live/eds/saudi_sunnah/hls_roku/index.m3u8',
    backupUrl: 'https://cdn-globecast.akamaized.net/live/eds/saudi_sunnah/hls_roku/index.m3u8',
    type: 'tv' as const,
  },
  {
    id: 'quran_radio_tv',
    name: 'إذاعة القرآن الكريم السعودية — البث المباشر',
    shortName: 'إذاعة القرآن (بث مرئي)',
    city: 'الرياض',
    url: 'https://live.kwikmotion.com/sbrksaquranradiolive/srpksaquranradio/playlist.m3u8',
    backupUrl: 'https://live.kwikmotion.com/sbrksaquranradiolive/srpksaquranradio/playlist.m3u8',
    type: 'tv' as const,
  },
];

const GADING_MAP: Record<string, string> = {
  ahmad: 'مسند الإمام أحمد',
  darimi: 'سنن الدارمي',
  bukhari: 'صحيح البخاري',
  muslim: 'صحيح مسلم',
  abudawud: 'سنن أبي داود',
  tirmidhi: 'جامع الترمذي',
  nasai: 'سنن النسائي',
  ibnmajah: 'سنن ابن ماجه',
  malik: 'موطأ مالك',
};

export async function handleStaticIslamic(
  rawPath: string,
  init: RequestInit | undefined,
  fetchFn: FetchFn,
): Promise<Response> {
  const url = new URL(rawPath, 'http://static.local');
  const q = url.searchParams;
  const route = url.pathname.replace(/^\/api\/islamic/, '');
  const F = <T,>(u: string, ttl?: number, timeout?: number) => fetchJsonCached<T>(fetchFn, u, ttl, timeout);

  try {
    if (route === '/quran/surahs') {
      let chapters: any[];
      try {
        const res = await F<{ chapters: any[] }>('https://api.quran.com/api/v4/chapters?language=ar', 60 * 60 * 1000);
        chapters = res.chapters || [];
      } catch {
        const fallback = await F<{ data: any[] }>('https://api.alquran.cloud/v1/surah', 60 * 60 * 1000);
        chapters = (fallback.data || []).map((s: any) => ({
          id: s.number,
          name_arabic: s.name,
          name_simple: s.englishName,
          revelation_place: s.revelationType === 'Meccan' ? 'makkah' : 'madinah',
          verses_count: s.numberOfAyahs,
          translated_name: { name: s.englishNameTranslation },
        }));
      }
      return jsonResponse({ ok: true, count: chapters.length, chapters });
    }

    if (route === '/quran/read') {
      const mode = q.get('mode') === 'page' ? 'page' : q.get('mode') === 'juz' ? 'juz' : 'surah';
      const surah = Math.max(1, Math.min(114, Number(q.get('surah') || 1)));
      const pageNum = Math.max(1, Math.min(604, Number(q.get('page') || 1)));
      const juzNum = Math.max(1, Math.min(30, Number(q.get('juz') || 1)));
      const riwaya = String(q.get('riwaya') || 'hafs').toLowerCase();
      const reciterFolder = String(q.get('reciterFolder') || 'Alafasy_128kbps').replace(/[^a-zA-Z0-9_-]/g, '');
      const fields =
        'text_uthmani,text_uthmani_tajweed,text_indopak,text_imlaei,page_number,juz_number,hizb_number,ruku_number,manzil_number,sajdah_number';

      const chaptersRes = await F<{ chapters: any[] }>('https://api.quran.com/api/v4/chapters?language=ar', 60 * 60 * 1000).catch(
        () => ({ chapters: [] as any[] }),
      );
      const chapters = chaptersRes.chapters || [];
      const chapterLookup = new Map<number, any>(chapters.map((c: any) => [Number(c.id), c]));

      let rawVerses: any[] = [];
      let surahInfo: any = null;
      if (mode === 'surah') {
        let page = 1;
        let totalPages = 1;
        while (page <= totalPages && page <= 10) {
          const res = await F<any>(
            `https://api.quran.com/api/v4/verses/by_chapter/${surah}?language=ar&page=${page}&per_page=50&fields=${fields}`,
            60 * 60 * 1000,
          );
          if (Array.isArray(res.verses)) rawVerses.push(...res.verses);
          totalPages = res.pagination?.total_pages || 1;
          page += 1;
        }
        surahInfo = await F<any>(`https://api.quran.com/api/v4/chapters/${surah}/info?language=ar`, 60 * 60 * 1000)
          .then((r) => ({ ...chapterLookup.get(surah), ...r.chapter_info }))
          .catch(() => chapterLookup.get(surah) || null);
      } else if (mode === 'page') {
        const res = await F<any>(
          `https://api.quran.com/api/v4/verses/by_page/${pageNum}?language=ar&per_page=50&fields=${fields}`,
          60 * 60 * 1000,
        );
        rawVerses = res.verses || [];
      } else {
        let page = 1;
        let totalPages = 1;
        while (page <= totalPages && page <= 14) {
          const res = await F<any>(
            `https://api.quran.com/api/v4/verses/by_juz/${juzNum}?language=ar&page=${page}&per_page=50&fields=${fields}`,
            60 * 60 * 1000,
          );
          if (Array.isArray(res.verses)) rawVerses.push(...res.verses);
          totalPages = res.pagination?.total_pages || 1;
          page += 1;
        }
      }

      const distinctSurahs = Array.from(
        new Set(rawVerses.map((v) => Number(String(v.verse_key || `${surah}:1`).split(':')[0]))),
      );
      const riwayaTextBySurah = new Map<number, Map<number, string>>();
      if (riwaya in RIWAYA_FAWAZ_MAP && riwaya !== 'hafs' && riwaya !== 'indopak' && riwaya !== 'simple') {
        const ed = RIWAYA_FAWAZ_MAP[riwaya].edition;
        await Promise.all(
          distinctSurahs.map(async (sNum) => {
            const m = new Map<number, string>();
            const data = await F<{ chapter?: Array<{ verse: number; text: string }> }>(
              `https://cdn.jsdelivr.net/gh/fawazahmed0/quran-api@1/editions/${encodeURIComponent(ed)}/${sNum}.json`,
              60 * 60 * 1000,
              12000,
            ).catch(() => null);
            for (const row of data?.chapter || []) m.set(Number(row.verse), String(row.text || ''));
            riwayaTextBySurah.set(sNum, m);
          }),
        );
      }

      const verses = rawVerses.map((v: any) => {
        const [sStr, aStr] = String(v.verse_key || `${surah}:${v.verse_number}`).split(':');
        const vSurah = Number(sStr) || surah;
        const vAyah = Number(aStr) || v.verse_number;
        const chMeta = chapterLookup.get(vSurah);
        const fawazText = riwayaTextBySurah.get(vSurah)?.get(vAyah);
        let displayText = v.text_uthmani || '';
        if (fawazText) displayText = fawazText;
        else if (riwaya === 'indopak' && v.text_indopak) displayText = v.text_indopak;
        else if (riwaya === 'simple' && v.text_imlaei) displayText = v.text_imlaei;
        return {
          id: v.id,
          verseKey: v.verse_key || `${vSurah}:${vAyah}`,
          surah: vSurah,
          surahName: chMeta?.name_arabic || `سورة ${vSurah}`,
          ayah: vAyah,
          text: displayText,
          tajweedHtml: v.text_uthmani_tajweed || v.text_uthmani || '',
          uthmaniText: v.text_uthmani || '',
          indopakText: v.text_indopak || '',
          imlaeiText: v.text_imlaei || '',
          pageNumber: v.page_number || pageNum,
          juzNumber: v.juz_number || 1,
          hizbNumber: v.hizb_number || 1,
          sajdahNumber: v.sajdah_number ?? null,
          audioUrl: buildAyahAudioUrl(vSurah, vAyah, reciterFolder),
        };
      });

      const activePage = verses[0]?.pageNumber || pageNum;
      const pageImage = mushafPageImage(riwaya, activePage);
      return jsonResponse({
        ok: true,
        mode,
        riwaya,
        surah: mode === 'surah' ? surah : verses[0]?.surah || surah,
        page: activePage,
        juz: verses[0]?.juzNumber || juzNum,
        pageImageUrl: pageImage.imageUrl,
        pageImageRiwaya: pageImage.key,
        pageImageLabel: pageImage.label,
        pageImageAvailable: Boolean(pageImage.imageUrl),
        surahInfo,
        versesCount: verses.length,
        verses,
      });
    }

    if (route === '/quran/ayah-study') {
      const surah = Math.max(1, Math.min(114, Number(q.get('surah') || 1)));
      const ayah = Math.max(1, Number(q.get('ayah') || 1));
      const tafsirSlug = String(q.get('tafsir') || 'ar-tafsir-ibn-kathir').trim();
      const ref = `${surah}:${ayah}`;
      const tafsirUrl = (slug: string) =>
        `https://cdn.jsdelivr.net/gh/spa5k/tafsir_api@main/tafsir/${encodeURIComponent(slug)}/${surah}/${ayah}.json`;
      const tryTexts = async (slugs: string[]) => {
        for (const slug of slugs) {
          try {
            const r = await F<any>(tafsirUrl(slug), 60 * 60 * 1000, 12000);
            if (r?.text) return r.text as string;
          } catch {
            // try next slug
          }
        }
        return '';
      };
      const riwayatKeys: Array<[string, string]> = [
        ['حفص عن عاصم', 'ara-quranuthmanihaf'],
        ['ورش عن نافع', 'ara-quranwarsh'],
        ['قالون عن نافع', 'ara-quranqaloon'],
        ['الدوري عن أبي عمرو', 'ara-qurandoori'],
        ['السوسي عن أبي عمرو', 'ara-quransoosi'],
        ['شعبة عن عاصم', 'ara-quranshouba'],
      ];
      const [
        catalogRes,
        primaryRes,
        muyassarRes,
        tabariRes,
        irabText,
        gharibText,
        asbabRes,
        durrRes,
        tadabburRes,
        alNashrRes,
        mawsooatRes,
        wordsRes,
        translationsRes,
        readingsRes,
      ] = await Promise.all([
        F<any[]>('https://cdn.jsdelivr.net/gh/spa5k/tafsir_api@main/tafsir/editions.json', 24 * 60 * 60 * 1000).catch(() => []),
        F<any>(tafsirUrl(tafsirSlug)).catch(() => null),
        F<any>(tafsirUrl('ar-tafsir-al-muyassar')).catch(() => null),
        F<any>(tafsirUrl('ar-tafsir-al-tabari')).catch(() => null),
        tryTexts(['al-i-rab-al-muyassar', 'i-rab-al-quran-li-al-darwish', 'al-jadwal-fi-i-rab-al-quran']),
        tryTexts(['asseraj-fi-bayan-gharib-alquran', 'al-siraj-fi-bayan-gharib-al-quran']),
        F<any>(tafsirUrl('ar-asbab-al-nuzul-by-al-wahidi')).catch(() => null),
        F<any>(tafsirUrl('ar-tafsir-al-durr-al-manthur')).catch(() => null),
        F<any>(tafsirUrl('tadabbur-wa-amal')).catch(() => null),
        F<any>(tafsirUrl('al-nashr-li-ibn-al-jazari')).catch(() => null),
        F<any>(tafsirUrl('al-qira-at-al-mawsoo-ah-al-qur-aniyyah')).catch(() => null),
        F<any>(
          `https://api.quran.com/api/v4/verses/by_key/${ref}?language=ar&words=true&word_fields=text_uthmani,text_indopak&fields=text_uthmani,text_uthmani_tajweed`,
        ).catch(() => null),
        F<any>(`https://api.alquran.cloud/v1/ayah/${ref}/editions/en.sahih,fr.hamidullah,id.indonesian,tr.diyanet,ur.jalandhry`, 60 * 60 * 1000).catch(
          () => null,
        ),
        Promise.all(
          riwayatKeys.map(async ([label, edition]) => {
            const data = await F<{ text?: string }>(
              `https://cdn.jsdelivr.net/gh/fawazahmed0/quran-api@1/editions/${edition}/${surah}/${ayah}.json`,
            ).catch(() => null);
            return data?.text ? { riwaya: label, edition, text: data.text } : null;
          }),
        ),
      ]);

      const tafsirsList = Array.isArray(catalogRes)
        ? catalogRes
            .filter((e: any) => String(e.language_name || '').toLowerCase() === 'arabic' || String(e.slug || '').startsWith('ar-'))
            .map((e: any) => ({ slug: e.slug, name: e.name, author: e.author_name }))
        : [];
      const words =
        wordsRes?.verse?.words?.filter((w: any) => w.char_type_name === 'word').map((w: any) => ({
          position: w.position,
          uthmani: w.text_uthmani || w.text,
          indopak: w.text_indopak,
          transliteration: w.transliteration?.text || '',
          translation: w.translation?.text || '',
        })) || [];

      return jsonResponse({
        ok: true,
        reference: ref,
        surah,
        ayah,
        tafsirCatalog: tafsirsList,
        selectedTafsir: { slug: tafsirSlug, text: primaryRes?.text || '' },
        comparativeTafsirs: { muyassar: muyassarRes?.text || '', tabari: tabariRes?.text || '' },
        irabText,
        gharibText,
        asbabWahidi: asbabRes?.text || '',
        durrManthur: durrRes?.text || '',
        tadabburWaAmal: tadabburRes?.text || '',
        qiraatBooks: { alNashr: alNashrRes?.text || '', mawsooat: mawsooatRes?.text || '' },
        riwayatComparison: readingsRes.filter(Boolean),
        translations: Array.isArray(translationsRes?.data)
          ? translationsRes.data.map((t: any) => ({
              language: t.edition?.language || '',
              name: t.edition?.name || t.edition?.englishName || '',
              text: t.text || '',
            }))
          : [],
        words,
      });
    }

    if (route === '/quran/search') {
      const query = String(q.get('q') || '').trim();
      if (!query) return jsonResponse({ ok: true, count: 0, matches: [] });
      const data = await F<any>(
        `https://api.alquran.cloud/v1/search/${encodeURIComponent(query)}/all/quran-simple-clean`,
        15 * 60 * 1000,
      ).catch(() => null);
      const matches = (data?.data?.matches || []).slice(0, 40).map((m: any) => ({
        surah: m.surah?.number,
        surahName: m.surah?.name,
        ayah: m.numberInSurah,
        text: m.text,
      }));
      return jsonResponse({ ok: true, count: data?.data?.count || matches.length, matches });
    }

    if (route === '/quran/audio') {
      const action = String(q.get('action') || 'reciters');
      if (action === 'radios') {
        const radiosRes = await F<any>('https://www.mp3quran.net/api/v3/radios?language=ar', 30 * 60 * 1000);
        return jsonResponse({
          ok: true,
          radios: radiosRes.radios || [],
          liveTv: VERIFIED_HARAMAIN_STREAMS.map((ch, idx) => ({ id: idx + 1, channelKey: ch.id, name: ch.name, url: ch.url })),
        });
      }
      const query = String(q.get('q') || '').trim();
      const riwayaFilter = String(q.get('riwaya') || '').trim();
      const [recRes, riwRes] = await Promise.all([
        F<any>('https://www.mp3quran.net/api/v3/reciters?language=ar', 60 * 60 * 1000),
        F<any>('https://www.mp3quran.net/api/v3/riwayat?language=ar', 60 * 60 * 1000).catch(() => ({ riwayat: [] })),
      ]);
      let list: any[] = recRes.reciters || [];
      if (query) {
        const nq = normalizeArabic(query);
        list = list.filter((r) => normalizeArabic(r.name || '').includes(nq));
      }
      if (riwayaFilter) {
        const nf = normalizeArabic(riwayaFilter);
        list = list.filter((r) => (r.moshaf || []).some((m: any) => normalizeArabic(m.name || '').includes(nf)));
      }
      return jsonResponse({ ok: true, total: list.length, reciters: list.slice(0, 80), riwayatCatalog: riwRes.riwayat || [] });
    }

    if (route === '/live-tv') {
      const probe = async (u: string) => {
        const start = Date.now();
        try {
          const resp = await fetchFn(u, { signal: AbortSignal.timeout(4000) });
          const text = await resp.text();
          return { ok: resp.ok && text.includes('#EXTM3U'), status: resp.status, latencyMs: Date.now() - start };
        } catch {
          return { ok: false, status: 0, latencyMs: Date.now() - start };
        }
      };
      const channels = await Promise.all(
        VERIFIED_HARAMAIN_STREAMS.map(async (ch) => {
          const p = await probe(ch.url);
          if (p.ok) return { ...ch, activeUrl: ch.url, verified: true, status: p.status, latencyMs: p.latencyMs };
          const b = ch.backupUrl !== ch.url ? await probe(ch.backupUrl) : p;
          return { ...ch, activeUrl: b.ok ? ch.backupUrl : ch.url, verified: b.ok, status: b.status, latencyMs: b.latencyMs };
        }),
      );
      return jsonResponse({ ok: true, checkedAt: new Date().toISOString(), channels });
    }

    if (route === '/hls-proxy') {
      return jsonResponse(
        { ok: false, error: 'وكيل البث يعمل على الخادم المحلي فقط؛ في الوضع الثابت يُشغَّل البث مباشرةً.', code: 'backend_required' },
        503,
      );
    }

    if (route === '/prayer') {
      const lat = q.has('latitude') ? Number(q.get('latitude')) : null;
      const lng = q.has('longitude') ? Number(q.get('longitude')) : null;
      const city = String(q.get('city') || 'Makkah').trim();
      const country = String(q.get('country') || 'SA').trim();
      const method = Number(q.get('method') ?? 4);
      const school = Number(q.get('school') ?? 0);
      const now = new Date();
      const month = Number(q.get('month') || now.getMonth() + 1);
      const year = Number(q.get('year') || now.getFullYear());
      const useCoords = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);
      const dailyUrl = useCoords
        ? `https://api.aladhan.com/v1/timings?latitude=${lat}&longitude=${lng}&method=${method}&school=${school}`
        : `https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(city)}&country=${encodeURIComponent(country)}&method=${method}&school=${school}`;
      const calUrl = useCoords
        ? `https://api.aladhan.com/v1/calendar/${year}/${month}?latitude=${lat}&longitude=${lng}&method=${method}&school=${school}`
        : `https://api.aladhan.com/v1/calendarByCity/${year}/${month}?city=${encodeURIComponent(city)}&country=${encodeURIComponent(country)}&method=${method}&school=${school}`;
      const [dailyRes, calRes, methodsRes, holidayRes, specialRes] = await Promise.allSettled([
        F<any>(dailyUrl, 5 * 60 * 1000),
        F<any>(calUrl, 30 * 60 * 1000),
        F<any>('https://api.aladhan.com/v1/methods', 24 * 60 * 60 * 1000),
        F<any>('https://api.aladhan.com/v1/nextHijriHoliday', 60 * 60 * 1000),
        F<any>('https://api.aladhan.com/v1/specialDays', 24 * 60 * 60 * 1000),
      ]);
      const dailyData = dailyRes.status === 'fulfilled' ? dailyRes.value?.data : null;
      const effectiveLat = useCoords ? lat! : Number(dailyData?.meta?.latitude || 21.4225);
      const effectiveLng = useCoords ? lng! : Number(dailyData?.meta?.longitude || 39.8262);
      const qiblaRes = await F<any>(`https://api.aladhan.com/v1/qibla/${effectiveLat}/${effectiveLng}`, 60 * 60 * 1000).catch(() => null);
      return jsonResponse({
        ok: true,
        location: { city, country, latitude: effectiveLat, longitude: effectiveLng },
        daily: dailyData,
        calendar: calRes.status === 'fulfilled' ? calRes.value?.data || [] : [],
        qibla: qiblaRes?.data || null,
        methods: methodsRes.status === 'fulfilled' ? methodsRes.value?.data || {} : {},
        nextHoliday: holidayRes.status === 'fulfilled' ? holidayRes.value?.data || null : null,
        specialDays: specialRes.status === 'fulfilled' ? specialRes.value?.data || [] : [],
      });
    }

    if (route === '/prayer/convert') {
      const mode = q.get('mode') === 'hToG' ? 'hToG' : 'gToH';
      const date = String(q.get('date') || '').trim();
      if (!date) return jsonResponse({ ok: false, error: 'التاريخ مطلوب بصيغة DD-MM-YYYY' }, 400);
      const data = await F<any>(`https://api.aladhan.com/v1/${mode}/${encodeURIComponent(date)}`, 24 * 60 * 60 * 1000);
      return jsonResponse({ ok: true, mode, result: data.data });
    }

    if (route === '/library') {
      const action = String(q.get('action') || 'list');
      const BASE = 'https://api3.islamhouse.com/v3/paV29H2gm56kvLPy';
      if (action === 'categories') {
        const raw = await F<Record<string, any>>(`${BASE}/categories/showall/ar/json`, 60 * 60 * 1000);
        const categories = Object.values(raw || {}).filter((c) => c && typeof c === 'object' && c.title);
        return jsonResponse({ ok: true, count: categories.length, categories });
      }
      if (action === 'subcategories') {
        const sourceId = Number(q.get('categoryId') || 199946);
        const raw = await F<any>(`${BASE}/categories/viewcat/${sourceId}/ar/showall/json`, 60 * 60 * 1000);
        const subs = Array.isArray(raw) ? raw : Object.values(raw || {}).filter((x) => x && typeof x === 'object');
        return jsonResponse({ ok: true, categoryId: sourceId, subcategories: subs });
      }
      if (action === 'item') {
        const itemId = Number(q.get('itemId') || 0);
        if (!itemId) return jsonResponse({ ok: false, error: 'itemId مطلوب' }, 400);
        const item = await F<any>(`${BASE}/main/get-item/${itemId}/ar/json`, 30 * 60 * 1000);
        return jsonResponse({ ok: true, item });
      }
      const type = String(q.get('type') || 'showall').replace(/[^a-z]/g, '');
      const safeType = ['showall', 'books', 'fatwa', 'articles', 'audios', 'videos', 'khotab'].includes(type) ? type : 'showall';
      const categoryId = q.get('categoryId') ? Number(q.get('categoryId')) : 0;
      const page = Math.max(1, Number(q.get('page') || 1));
      const limit = Math.max(5, Math.min(25, Number(q.get('limit') || 20)));
      const query = String(q.get('q') || '').trim();
      if (query) {
        const urls = [1, 2, 3].map((p) =>
          categoryId > 0
            ? `${BASE}/main/get-category-items/${categoryId}/${safeType}/ar/ar/${p}/25/json`
            : `${BASE}/main/${safeType}/ar/ar/${p}/25/json`,
        );
        const pages = await Promise.all(urls.map((u) => F<any>(u, 15 * 60 * 1000).catch(() => ({ data: [] }))));
        const combined: any[] = [];
        const seen = new Set<number>();
        for (const pg of pages) {
          for (const it of pg.data || []) {
            if (!seen.has(it.id)) {
              seen.add(it.id);
              combined.push(it);
            }
          }
        }
        const nq = normalizeArabic(query);
        const filtered = combined.filter(
          (it) =>
            normalizeArabic(it.title || '').includes(nq) ||
            normalizeArabic(it.description || '').includes(nq) ||
            (it.prepared_by || []).some((a: any) => normalizeArabic(a.title || '').includes(nq)),
        );
        return jsonResponse({ ok: true, type: safeType, categoryId, page: 1, totalItems: filtered.length, pagesNumber: 1, items: filtered });
      }
      const listUrl =
        categoryId > 0
          ? `${BASE}/main/get-category-items/${categoryId}/${safeType}/ar/ar/${page}/${limit}/json`
          : `${BASE}/main/${safeType}/ar/ar/${page}/${limit}/json`;
      const payload = await F<any>(listUrl, 15 * 60 * 1000);
      return jsonResponse({
        ok: true,
        type: safeType,
        categoryId,
        page: payload.links?.current_page || page,
        totalItems: payload.links?.total_items || (payload.data || []).length,
        pagesNumber: payload.links?.pages_number || 1,
        items: payload.data || [],
      });
    }

    if (route === '/hadith') {
      const action = String(q.get('action') || 'read');
      if (action === 'hadeethenc_cats') {
        const lang = String(q.get('lang') || 'ar').slice(0, 5);
        const cats = await F<any>(`https://hadeethenc.com/api/v1/categories/list/?language=${encodeURIComponent(lang)}`, 60 * 60 * 1000);
        return jsonResponse({ ok: true, categories: cats });
      }
      if (action === 'hadeethenc_list') {
        const lang = String(q.get('lang') || 'ar').slice(0, 5);
        const categoryId = Number(q.get('categoryId') || 1);
        const page = Math.max(1, Number(q.get('page') || 1));
        const resData = await F<any>(
          `https://hadeethenc.com/api/v1/hadeeths/list/?language=${encodeURIComponent(lang)}&category_id=${categoryId}&page=${page}&per_page=20`,
          20 * 60 * 1000,
        );
        return jsonResponse({ ok: true, ...resData });
      }
      if (action === 'hadeethenc_one') {
        const lang = String(q.get('lang') || 'ar').slice(0, 5);
        const hadeethId = Number(q.get('hadeethId') || 2962);
        const one = await F<any>(`https://hadeethenc.com/api/v1/hadeeths/one/?language=${encodeURIComponent(lang)}&id=${hadeethId}`, 30 * 60 * 1000);
        return jsonResponse({ ok: true, hadeeth: one });
      }

      const fetchFromGading = async (book: string, section: number, hadithNumber?: number) => {
        const arr = await F<Array<{ number: number; arab: string; id?: string }>>(
          `https://raw.githubusercontent.com/gadingnst/hadith-api/master/books/${encodeURIComponent(book)}.json`,
          30 * 60 * 1000,
          20000,
        );
        if (hadithNumber && hadithNumber > 0) {
          const found = arr.find((h) => h.number === hadithNumber);
          if (!found) throw new Error(`الحديث رقم ${hadithNumber} غير موجود في ${GADING_MAP[book]}.`);
          return {
            ok: true,
            source: 'gadingnst/hadith-api',
            book,
            metadata: { name: GADING_MAP[book] },
            hadiths: [{ hadithnumber: found.number, text: found.arab, idTranslation: found.id }],
          };
        }
        const pageSize = 30;
        const startIdx = (section - 1) * pageSize;
        const slice = arr.slice(startIdx, startIdx + pageSize).map((h) => ({ hadithnumber: h.number, text: h.arab }));
        return {
          ok: true,
          source: 'gadingnst/hadith-api',
          book,
          section,
          metadata: { name: GADING_MAP[book], section: { [String(section)]: `مجموعة ${section}` } },
          totalHadithsInBook: arr.length,
          returnedCount: slice.length,
          hasMore: startIdx + pageSize < arr.length,
          hadiths: slice,
        };
      };

      if (action === 'search') {
        const query = String(q.get('q') || '').trim();
        if (!query) return jsonResponse({ ok: true, query, searchedBooks: [], count: 0, matches: [] });
        const normQuery = normalizeArabic(query);
        const booksRaw = String(q.get('books') || 'bukhari,muslim,nawawi,qudsi').toLowerCase();
        const bookList =
          booksRaw === 'all_six'
            ? ['bukhari', 'muslim', 'abudawud', 'tirmidhi', 'nasai', 'ibnmajah']
            : booksRaw === 'all_nine' || booksRaw === 'all'
              ? ['bukhari', 'muslim', 'abudawud', 'tirmidhi', 'nasai', 'ibnmajah', 'malik', 'ahmad', 'darimi']
              : booksRaw.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 9);
        const matches: Array<{ book: string; bookName: string; hadithNumber: number; text: string; grades?: unknown }> = [];
        for (const book of bookList) {
          if (matches.length >= 18) break;
          if (book === 'ahmad' || book === 'darimi') {
            try {
              const arr = await F<Array<{ number: number; arab: string }>>(
                `https://raw.githubusercontent.com/gadingnst/hadith-api/master/books/${encodeURIComponent(book)}.json`,
                30 * 60 * 1000,
                20000,
              );
              for (const h of arr) {
                if (matches.length >= 18) break;
                if (normalizeArabic(h.arab || '').includes(normQuery)) {
                  matches.push({ book, bookName: GADING_MAP[book], hadithNumber: h.number, text: h.arab });
                }
              }
            } catch {
              // continue
            }
            continue;
          }
          try {
            const data = await F<any>(
              `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-${book}.min.json`,
              30 * 60 * 1000,
              18000,
            );
            for (const h of data.hadiths || []) {
              if (matches.length >= 18) break;
              if (normalizeArabic(h.text || '').includes(normQuery)) {
                matches.push({ book, bookName: data.metadata?.name || book, hadithNumber: h.hadithnumber, text: h.text, grades: h.grades });
              }
            }
          } catch {
            // continue
          }
        }
        return jsonResponse({ ok: true, query, searchedBooks: bookList, count: matches.length, matches });
      }

      // action === 'read'
      const book = String(q.get('book') || 'nawawi').toLowerCase();
      const sectionRaw = q.get('section') ?? q.get('sectionNumber');
      const section = sectionRaw !== null && sectionRaw !== '' ? Math.max(1, Number(sectionRaw)) : 1;
      const hadithNumber = q.get('hadithNumber') !== null && q.get('hadithNumber') !== '' ? Number(q.get('hadithNumber')) : undefined;
      if (book === 'ahmad' || book === 'darimi') {
        return jsonResponse(await fetchFromGading(book, section, hadithNumber));
      }
      try {
        if (hadithNumber && hadithNumber > 0) {
          const json = await F<any>(
            `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-${book}/${hadithNumber}.json`,
          );
          return jsonResponse({ ok: true, book, edition: `ara-${book}`, metadata: json.metadata, hadiths: json.hadiths });
        }
        const json = await F<any>(
          `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-${book}/sections/${section}.json`,
        );
        const allHadiths = Array.isArray(json.hadiths) ? json.hadiths : [];
        const detail = json.metadata?.section_details?.[String(section)];
        return jsonResponse({
          ok: true,
          book,
          edition: `ara-${book}`,
          section,
          metadata: json.metadata,
          totalHadithsInSection: allHadiths.length,
          hadithNumberRange: detail
            ? { first: detail.hadithnumber_first, last: detail.hadithnumber_last }
            : allHadiths.length
              ? { first: allHadiths[0]?.hadithnumber, last: allHadiths[allHadiths.length - 1]?.hadithnumber }
              : null,
          returnedCount: allHadiths.length,
          hadiths: allHadiths,
        });
      } catch {
        if (book in GADING_MAP) return jsonResponse(await fetchFromGading(book, section, hadithNumber));
        throw new Error(`تعذر جلب الحديث من ${book}.`);
      }
    }

    if (route === '/azkar') {
      const query = String(q.get('q') || '').trim();
      const source = String(q.get('source') || 'all').toLowerCase();
      const [hisnRes, audioAdhkarRes, rabbanaRes] = await Promise.allSettled([
        F<Record<string, { text?: string[] }>>('https://raw.githubusercontent.com/rn0x/hisn_almuslim_json/main/hisn_almuslim.json', 60 * 60 * 1000, 18000),
        F<any[]>('https://raw.githubusercontent.com/rn0x/Adhkar-json/main/adhkar.json', 60 * 60 * 1000, 18000),
        F<any>(`https://api.alquran.cloud/v1/search/${encodeURIComponent('ربنا')}/all/quran-simple-clean`, 60 * 60 * 1000),
      ]);
      let hisnChapters: Array<{ id: number; title: string; audioUrl?: string; items: Array<{ text: string; repeat: number; audioUrl?: string }> }> = [];
      if (hisnRes.status === 'fulfilled' && hisnRes.value && typeof hisnRes.value === 'object') {
        hisnChapters = Object.entries(hisnRes.value)
          .map(([title, entry], idx) => ({
            id: idx + 1,
            title,
            items: Array.isArray(entry?.text) ? entry.text.map((t) => ({ text: String(t || ''), repeat: 1 })) : [],
          }))
          .filter((c) => c.title && c.items.length > 0);
      }
      let adhkarSections: Array<{ id: number; category: string; audioUrl?: string; items: Array<{ text: string; count: number; audioUrl?: string }> }> = [];
      if (audioAdhkarRes.status === 'fulfilled' && Array.isArray(audioAdhkarRes.value)) {
        const resolveMp3 = (p?: string) =>
          p ? (p.startsWith('http') ? p : `https://raw.githubusercontent.com/rn0x/Adhkar-json/main${p}`) : undefined;
        adhkarSections = audioAdhkarRes.value.map((sec: any, idx: number) => ({
          id: Number(sec.id || idx + 1),
          category: String(sec.category || `قسم ${idx + 1}`),
          audioUrl: resolveMp3(sec.audio),
          items: Array.isArray(sec.array)
            ? sec.array.map((it: any) => ({ text: String(it.text || ''), count: Number(it.count || 1), audioUrl: resolveMp3(it.audio) }))
            : [],
        }));
      }
      const rabbanaDuas =
        rabbanaRes.status === 'fulfilled'
          ? (rabbanaRes.value?.data?.matches || [])
              .filter((m: any) => String(m.text || '').includes('ربنا'))
              .slice(0, 45)
              .map((m: any) => ({ surah: m.surah?.number, surahName: m.surah?.name, ayah: m.numberInSurah, text: m.text }))
          : [];
      if (query) {
        const normQ = normalizeArabic(query);
        hisnChapters = hisnChapters.filter(
          (c) => normalizeArabic(c.title).includes(normQ) || c.items.some((i) => normalizeArabic(i.text).includes(normQ)),
        );
        adhkarSections = adhkarSections.filter(
          (c) => normalizeArabic(c.category).includes(normQ) || c.items.some((i) => normalizeArabic(i.text).includes(normQ)),
        );
      }
      return jsonResponse({
        ok: true,
        hisnCount: hisnChapters.length,
        adhkarCount: adhkarSections.length,
        rabbanaCount: rabbanaDuas.length,
        hisn: source === 'adhkar' || source === 'rabbana' ? [] : hisnChapters,
        adhkar: source === 'hisn' || source === 'rabbana' ? [] : adhkarSections,
        rabbana: source === 'hisn' || source === 'adhkar' ? [] : rabbanaDuas,
      });
    }

    if (route === '/asma') {
      const data = await F<{ data: any[] }>('https://api.aladhan.com/v1/asmaAlHusna', 24 * 60 * 60 * 1000);
      return jsonResponse({ ok: true, count: (data.data || []).length, names: data.data || [] });
    }

    if (route === '/calculate') {
      let body: Record<string, unknown> = {};
      try {
        body = init?.body ? JSON.parse(String(init.body)) : {};
      } catch {
        body = {};
      }
      const calcType = String(body.calculationType || 'zakat').toLowerCase();
      if (calcType === 'inheritance') {
        return jsonResponse({ ok: true, calculationType: 'inheritance', ...computeInheritanceShares(body) });
      }
      return jsonResponse(calculateZakat(body));
    }

    return jsonResponse({ ok: false, error: `مسار إسلامي غير معروف: ${route}` }, 404);
  } catch (err) {
    return jsonResponse({ ok: false, error: err instanceof Error ? err.message : 'تعذر تنفيذ طلب المصحف/الموسوعة.' }, 500);
  }
}
