// Future-effective event header images. Pure helpers for the public publisher.
// A date-bound artwork change must never alter RRULEs or calendar exceptions.
export function headerImageTimeline(raw) {
  if (!raw) return [];
  let data;
  try { data=JSON.parse(raw); } catch { throw new Error('Malformed future-header image timeline'); }
  if (!Array.isArray(data) || data.length > 10 ||
      data.some(e=>!e||typeof e.from!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(e.from)||
        typeof e.id!=='string'||(e.id!=='none'&&!(/^[A-Za-z0-9_-]{10,}$/.test(e.id)))||
        (e.reuse!==undefined&&e.reuse!==true))) {
    throw new Error('Invalid future-header image timeline');
  }
  return data.slice().sort((a,b)=>a.from.localeCompare(b.from));
}

export function futureHeaderForDate(entries, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return entries.filter(e=>e.from<=date).at(-1)||null;
}
