// Reads the public Google Calendar named in config.json and writes data/events.json
// plus event images/attachments to data/ for build.mjs to publish.
//
// Repeating events are expanded into individual dates (Google does this for us)
// and described in plain English from the series' RRULE. Files attached to an
// event in Google Calendar (from Google Drive, shared "Anyone with the link")
// are downloaded. Editor-selected header images take priority; legacy events use
// the first image or first PDF page. Other images form the event-detail gallery.
// Banner and Highlights selection is controlled by the independent woFeatured flag.
//
// Env: GOOGLE_API_KEY  API key with the Google Calendar API and Google Drive API enabled
//      GCAL_ID         optional, overrides config.calendarId
//      SITE_URL        optional, deployed site; used to skip work when nothing changed
//      FORCE           "true" to rebuild even if unchanged
//      GITHUB_OUTPUT   set by GitHub Actions; receives changed=true|false
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { describeRecurrence } from './lib/recurrence.mjs';
import { processDescription } from './lib/description.mjs';
import { eventCategory } from './lib/event-category.mjs';
import { eventFeatured } from './lib/featured.mjs';
import { eventImageFocus } from './lib/image-focus.mjs';
import { headerImageTimeline, futureHeaderForDate, futureHeaderPosition } from './lib/future-image.mjs';
import { prepareCalendarOutput } from './lib/output-data.mjs';

const root = path.resolve(import.meta.dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const dataDir = path.join(root, 'data');
const cacheDir = path.join(root, '.cache', 'attachments');
const CAL_API = process.env.GCAL_API_BASE || 'https://www.googleapis.com/calendar/v3';
const DRIVE_API = process.env.GDRIVE_API_BASE || 'https://www.googleapis.com/drive/v3';
const apiKey = process.env.GOOGLE_API_KEY || process.env.GDRIVE_API_KEY;
const calendarId = process.env.GCAL_ID || config.calendarId;
const timeZone = config.timeZone || 'Europe/London';
const siteUrl = process.env.SITE_URL;

function setOutput(key, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

function warn(msg) {
  console.warn(`::warning::${msg}`);
}

if (!apiKey) fail('GOOGLE_API_KEY must be set.');
if (!calendarId) fail('Set calendarId in config.json (or GCAL_ID).');

async function get(base, urlPath, params, { allowFail = false } = {}) {
  const url = new URL(`${base}${urlPath}`);
  for (const [k, v] of Object.entries({ ...params, key: apiKey })) if (v != null) url.searchParams.set(k, v);
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url);
    const throttled = res.status === 429 || res.status >= 500 ||
      (res.status === 403 && /rateLimit|userRateLimit|Sorry/i.test(await res.clone().text()));
    if (!throttled || attempt >= 5) break;
    const wait = 2 ** attempt * 2000;
    console.log(`  Google throttled (${res.status}); retrying in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
  }
  if (!res.ok) {
    const body = (await res.text()).slice(0, 400);
    if (allowFail) return { error: `${res.status} ${body}` };
    fail(`Google API ${res.status} for ${urlPath}: ${body}\n` +
      'Check the API key, that the Google Calendar API is enabled for it, and that the calendar is public.');
  }
  return res;
}

async function listEvents(params) {
  const items = [];
  let pageToken;
  let meta;
  do {
    const res = await get(CAL_API, `/calendars/${encodeURIComponent(calendarId)}/events`,
      { maxResults: '2500', ...params, pageToken });
    const data = await res.json();
    meta = meta || data;
    items.push(...(data.items || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return { meta, items };
}

const now = Date.now();
const DAY = 86400000;
const timeMin = new Date(now - (config.pastDays ?? 62) * DAY).toISOString();
const timeMax = new Date(now + (config.futureDays ?? 400) * DAY).toISOString();

const { meta, items: instances } = await listEvents({ singleEvents: 'true', orderBy: 'startTime', timeMin, timeMax });
const isHidden = (e) => e.status === 'cancelled' ||
  e.visibility === 'private' || e.visibility === 'confidential';
let events = instances.filter((e) => !isHidden(e) && e.start);
console.log(`Calendar "${meta.summary}": ${instances.length} event(s) in range, ${events.length} public`);

// Series (the repeating "master" events) carry the RRULE used for "Every Sunday" etc.
const masters = new Map();
for (const m of (await listEvents({ singleEvents: 'false', timeMin })).items) masters.set(m.id, m);
for (const id of new Set(events.map((e) => e.recurringEventId).filter(Boolean))) {
  if (masters.has(id)) continue;
  const res = await get(CAL_API, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`, {}, { allowFail: true });
  if (!res.error) masters.set(id, await res.json());
}

// A recurring instance can inherit privacy from its master, even when its own
// visibility field says default. Exclude these BEFORE downloading any media.
// If a master cannot be fetched, fail closed; never publish an instance
// whose privacy cannot be established.
events = events.filter(e => !e.recurringEventId ||
  (masters.has(e.recurringEventId) && !isHidden(masters.get(e.recurringEventId))));

// Read all date-effective picture IDs from the recurrence masters. Future
// pictures are stored in Drive but NOT added as Calendar master attachments:
// otherwise Google Calendar displays them on every historical occurrence.
const masterTimelines = new Map();
for (const [id, master] of masters) {
  try {
    masterTimelines.set(id,headerImageTimeline(master.extendedProperties?.shared?.woHeaderTimeline));
  } catch(error) {
    warn('Future-image dates are invalid for '+(master.summary||id)+': '+error.message);
    masterTimelines.set(id,[]);
  }
}
const dateEffectiveMedia = [...new Set([...masterTimelines.values()]
  .flatMap(entries => entries.filter(e => e.id !== 'none').map(e => e.id)))].map(id => ({
    fileId:id,title:'Scheduled event picture',
    fileUrl:'https://drive.google.com/file/d/'+encodeURIComponent(id)+'/view',
  }));

// Attachment metadata (cheap) is fetched up front so a replaced poster counts as a change.
const fileMeta = new Map();
for (const a of [
  ...events.flatMap((e) => e.attachments || []),
  ...[...masters.values()].flatMap((e) => e.attachments || []),
  ...dateEffectiveMedia,
]) {
  if (!a.fileId || fileMeta.has(a.fileId)) continue;
  const res = await get(DRIVE_API, `/files/${encodeURIComponent(a.fileId)}`,
    { fields: 'id,name,mimeType,md5Checksum,modifiedTime,size', supportsAllDrives: 'true' }, { allowFail: true });
  if (res.error) {
    warn(`Attachment "${a.title}" can't be read (${res.error.slice(0, 120)}). ` +
      'In Google Drive, share it as "Anyone with the link" (Viewer).');
    fileMeta.set(a.fileId, null);
  } else {
    fileMeta.set(a.fileId, await res.json());
  }
}

const londonDate = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
const codeVersion = crypto.createHash('sha256')
  .update(['sync-calendar.mjs', 'render-pdf-page.py', 'lib/description.mjs', 'lib/recurrence.mjs', 'lib/featured.mjs', 'lib/image-focus.mjs', 'lib/future-image.mjs']
    .map((f) => fs.readFileSync(path.join(root, 'scripts', f))).join('')).digest('hex').slice(0, 8);
const fingerprint = crypto.createHash('sha256').update(JSON.stringify([
  londonDate, codeVersion, config,
  events.map((e) => [e.id, e.etag]),
  [...masters.values()].map((m) => [m.id, m.etag]),
  [...fileMeta.entries()].map(([id, m]) => [id, m && (m.md5Checksum || m.modifiedTime)]),
])).digest('hex').slice(0, 16);
setOutput('fingerprint', fingerprint);
console.log(`Fingerprint ${fingerprint}`);

if (siteUrl && process.env.FORCE !== 'true') {
  try {
    const res = await fetch(new URL('events.json', siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`), { cache: 'no-store' });
    if (res.ok && (await res.json()).fingerprint === fingerprint) {
      console.log('Deployed site already matches the calendar; nothing to do.');
      setOutput('changed', 'false');
      process.exit(0);
    }
  } catch { /* not deployed yet */ }
}

// Rebuild event output only; the earlier Mailchimp sync writes beside it.
prepareCalendarOutput(dataDir);
fs.mkdirSync(cacheDir, { recursive: true });

const IMAGE_TYPES = /^image\/(jpeg|png|gif|webp|avif|heic|heif|tiff|bmp)$/i;
const pdfPython = process.env.PDF_RENDER_PYTHON || 'python3';
const maxBytes = (config.maxAttachmentMB ?? 25) * 1024 * 1024;

function safeFileName(name) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f#%&{}$!'@+`=]/g, ' ').replace(/\s+/g, ' ').trim() || 'file';
}

// Downloads a Drive file once per version (cached across runs by the workflow).
async function download(fileId) {
  const m = fileMeta.get(fileId);
  if (!m) return null;
  if (/^application\/vnd\.google-apps\./.test(m.mimeType)) return null; // Docs/Sheets can't be downloaded as-is
  if (Number(m.size || 0) > maxBytes) {
    warn(`Attachment "${m.name}" is larger than ${config.maxAttachmentMB ?? 25} MB; linking to Google Drive instead.`);
    return null;
  }
  const version = (m.md5Checksum || m.modifiedTime || '').replace(/[^\w-]/g, '');
  const cached = path.join(cacheDir, `${fileId}-${version}`);
  if (!fs.existsSync(cached)) {
    const res = await get(DRIVE_API, `/files/${encodeURIComponent(fileId)}`, { alt: 'media', supportsAllDrives: 'true' }, { allowFail: true });
    if (res.error) {
      warn(`Couldn't download attachment "${m.name}" (${res.error.slice(0, 120)}).`);
      return null;
    }
    fs.writeFileSync(cached, Buffer.from(await res.arrayBuffer()));
    console.log(`  downloaded ${m.name}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  return { file: cached, meta: m, version };
}

const published = new Map(); // fileId -> published attachment info
async function publishAttachment(att) {
  if (published.has(att.fileId || att.fileUrl)) return published.get(att.fileId || att.fileUrl);
  let info = null;
  const dl = att.fileId ? await download(att.fileId) : null;
  if (dl) {
    const id = `${att.fileId.slice(0, 12)}${dl.version.slice(0, 6)}`;
    const name = safeFileName(dl.meta.name || att.title);
    const rel = `files/${id}/${name}`;
    fs.mkdirSync(path.join(dataDir, 'files', id), { recursive: true });
    fs.copyFileSync(dl.file, path.join(dataDir, rel));
    info = { title: att.title || dl.meta.name, url: rel, mimeType: dl.meta.mimeType, size: Number(dl.meta.size) || null, local: dl.file, id, fileId: att.fileId };
  } else if (att.fileUrl && (!att.fileId || fileMeta.get(att.fileId))) {
    info = { title: att.title || 'Attachment', url: att.fileUrl, mimeType: att.mimeType || '', size: null };
  }
  published.set(att.fileId || att.fileUrl, info);
  return info;
}

const images = new Map();
async function makeImage(att) {
  if (!att.local) return null;
  if (images.has(att.id)) return images.get(att.id);
  let input = att.local;
  let result = null;
  try {
    if (att.mimeType === 'application/pdf') {
      const png = path.join(cacheDir, `${att.id}-page1.png`);
      if (!fs.existsSync(png)) {
        execFileSync(pdfPython,
          [path.join(root, 'scripts', 'render-pdf-page.py'), att.local, png],
          { timeout: 30_000 });
      }
      input = png;
    }
    const base = `media/${att.id}`;
    const img = sharp(input, { animated: false }).rotate();
    const { width, height } = await img.metadata();
    const large = await img.clone().resize({ width: 1200, height: 1600, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toFile(path.join(dataDir, `${base}.webp`));
    await img.clone().resize({ width: 640, height: 900, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 }).toFile(path.join(dataDir, `${base}-sm.webp`));
    result = { src: `${base}.webp`, small: `${base}-sm.webp`, width: large.width || width, height: large.height || height };
  } catch (e) {
    warn(`Couldn't create an image from "${att.title}": ${e.message}`);
  }
  images.set(att.id, result);
  return result;
}

const details = {};
const monthlyNotices = {};
const out = [];
for (const e of events) {
  const master = e.recurringEventId ? masters.get(e.recurringEventId) : null;
  // Future artworks live on the master rather than on every exception.
  // Resolve master media explicitly: expanded Calendar instances do not always
  // expose all master attachments in their own attachment list.
  const timeline = master ? (masterTimelines.get(master.id) || []) : [];
  const scheduledMedia = timeline.filter(entry => entry.id !== 'none').map(entry => ({
    fileId:entry.id,
    fileUrl:'https://drive.google.com/file/d/'+encodeURIComponent(entry.id)+'/view',
    title:fileMeta.get(entry.id)?.name || 'Event picture',
    mimeType:fileMeta.get(entry.id)?.mimeType || '',
  }));
  const uniqueMedia = [...new Map([
    ...(e.attachments || []), ...(master?.attachments || []), ...scheduledMedia,
  ].map(a => [a.fileId || a.fileUrl,a])).values()];
  const attachments = (await Promise.all(uniqueMedia.map(publishAttachment))).filter(Boolean);
  const eventDate = e.start.date ||
    new Intl.DateTimeFormat('en-CA', {timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
      .format(new Date(e.start.dateTime));
  const futureEntry = futureHeaderForDate(timeline,eventDate);
  // Do not hide pictures already used on earlier dates. Only images uploaded
  // specifically for a future date are excluded from older fallback media.
  const futureIds = new Set(timeline.filter(x=>!x.reuse&&x.id!=='none').map(x=>x.id));
  // Explicit editor selection takes priority; legacy events keep the existing
  // first-image (then first-PDF) fallback, independent of featuring.
  const headerFileId = e.extendedProperties?.shared?.woHeaderImageId ||
    master?.extendedProperties?.shared?.woHeaderImageId || '';
  const originalHeader = master?.extendedProperties?.shared?.woHeaderBeforeTimeline;
  const beforeHeader = originalHeader === undefined ? headerFileId : originalHeader;
  const imageCandidates = attachments.filter((a) =>
    IMAGE_TYPES.test(a.mimeType) && a.local && !futureIds.has(a.fileId));
  // Expanded instances may inherit the master's metadata. Only a genuinely
  // different instance-level choice should override date-effective artwork.
  const masterChoice = master?.extendedProperties?.shared?.woHeaderImageId || '';
  const instanceChoice = e.extendedProperties?.shared?.woHeaderImageId || '';
  const occurrenceChoice = instanceChoice !== masterChoice ? instanceChoice : '';
  const futureSource = futureEntry ? attachments.find(a =>
    a.fileId === futureEntry.id && IMAGE_TYPES.test(a.mimeType) && a.local) : null;
  if(futureEntry && futureEntry.id!=='none' && !futureSource)
    warn('Future image unavailable for '+(e.summary||e.id)+' from '+futureEntry.from);
  const monthlyMarker = e.extendedProperties?.shared?.woMonthlyNotice === 'true';
  const monthlyMedia = attachments.filter((a) =>
    a.local && (IMAGE_TYPES.test(a.mimeType) || a.mimeType === 'application/pdf'));
  // Staff may replace a monthly poster multiple times. The most recently
  // attached image/PDF takes precedence without removing the old Drive file.
  const imageSource = monthlyMarker
    ? monthlyMedia.at(-1) || null
    // Date-effective instructions take precedence over instance defaults.
    // They also apply to moved/edited future occurrences without changing
    // any Calendar recurrence rules or exception dates.
    : futureEntry ? futureEntry.id === 'none' ? null : futureSource
    : occurrenceChoice === 'none' ? null :
      beforeHeader === 'none' ? null :
      imageCandidates.find((a) => a.fileId === (occurrenceChoice || beforeHeader)) ||
      (originalHeader === undefined ? imageCandidates[0] ||
        attachments.find((a) => a.mimeType === 'application/pdf' && a.local) : null);
  const image = imageSource ? await makeImage(imageSource) : null;
  const gallery = (await Promise.all(imageCandidates.filter((a) => a !== imageSource)
    .map(async a => {
      const preview = await makeImage(a);
      return preview ? { ...preview, alt: a.title || e.summary || '' } : null;
    }))).filter(Boolean);
  const desc = processDescription(e.description);
  const category = eventCategory(e, master);
  const files = attachments
    .filter((a) => !(IMAGE_TYPES.test(a.mimeType) && a.local))
    .map(({ title, url, mimeType, size }) => ({ title, url, mimeType, size }));
  const detail = {
    html: desc.html,
    summary: desc.summary,
    contacts: desc.contacts,
    image: image && { ...image, alt: imageSource.title || e.summary || '',
      position: futureEntry ? futureHeaderPosition(futureEntry) : eventImageFocus(e, master) },
    gallery,
    attachments: files,
  };
  const key = crypto.createHash('sha1').update(JSON.stringify(detail)).digest('hex').slice(0, 10);
  details[key] = detail;
  // The monthly artwork is managed by the same private editor and attached
  // through Drive, but intentionally is NOT an ordinary event in our public
  // timetable, calendar, search results or Highlights list.
  if (monthlyMarker) {
    const month = String(e.start?.date || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(month) && e.start?.date === month + '-01' &&
        !e.recurringEventId && !e.recurrence && image && imageSource?.url) {
      const candidate = {
        month, title: (e.summary || "What's On this Month").trim(),
        image, file: imageSource.url, mimeType: imageSource.mimeType,
        updated: e.updated || '', id: e.id,
      };
      if (!monthlyNotices[month] || candidate.updated > monthlyNotices[month].updated ||
          (candidate.updated === monthlyNotices[month].updated && candidate.id > monthlyNotices[month].id)) {
        monthlyNotices[month] = candidate;
      }
    } else {
      warn('Monthly notice '+(e.summary || e.id)+' has no usable image/PDF or is not dated on the first day of its month.');
    }
    continue;
  }
  const allDay = !e.start.dateTime;
  out.push({
    id: e.id,
    series: e.recurringEventId || e.id,
    title: (e.summary || 'Untitled event').trim(),
    start: e.start.dateTime || e.start.date,
    end: e.end?.dateTime || e.end?.date || null,
    allDay,
    location: e.location?.trim() || '',
    colorId: e.colorId || null,
    category: category.category,
    categorySource: category.source,
    recurring: Boolean(e.recurringEventId),
    recurrence: master?.recurrence ? describeRecurrence(master.recurrence, master.start?.dateTime || master.start?.date, timeZone) : null,
    featured: eventFeatured(e, master),
    detail: key,
  });
}

fs.writeFileSync(path.join(dataDir, 'events.json'), JSON.stringify({
  generated: new Date().toISOString(),
  fingerprint,
  timeZone,
  calendar: { name: meta.summary || '', description: meta.description || '' },
  range: { from: timeMin, to: timeMax },
  events: out,
  monthlyNotices,
  details,
}));
const featured = out.filter((e) => e.featured).length;
console.log(`Wrote data/events.json: ${out.length} event(s), ${featured} explicitly featured, ${Object.keys(details).length} distinct detail block(s)`);
setOutput('changed', 'true');
