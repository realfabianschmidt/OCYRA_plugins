// API v1: the only network access is host.http; the host adds the key, the plugin never sees it.
// ---- shared provider prelude (identical in every provider package; a test enforces it) ----
class Rejection extends Error {
  constructor(code, location) {
    super();
    this.result = { status: 'error', error: { code, ...(location ? { location } : {}) } };
  }
}
function reject(code = 'invalid_input', location) { throw new Rejection(code, location); }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function shape(value, required, optional = []) {
  return isObject(value) && required.every((key) => Object.hasOwn(value, key))
    && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}
const filled = (value) => typeof value === 'string' && value.trim() !== '';
// A status becomes one of the closed codes. Neither the body nor anything sent is ever repeated.
function statusCode(status) {
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'unsupported_input';
  if (status === 408 || status === 429 || status >= 500) return 'provider_unavailable';
  return 'provider_rejected';
}
// The promise rejects when the provider cannot be reached.
async function send(host, request) {
  let response;
  try { response = await host.http(request); } catch { reject('provider_unavailable'); }
  if (!isObject(response) || !Number.isInteger(response.status) || typeof response.body !== 'string') reject('provider_rejected');
  if (request.credential && (response.status === 401 || response.status === 403)) reject('key_refused');
  return response;
}
function parseBody(body) {
  try { return JSON.parse(body); } catch { return null; }
}
// `check` is the plugin's own test: it gets the settings and never a text or a sound.
function answer(work, check) {
  return async function run(request, host) {
    try {
      if (request?.operation === 'test') {
        if (!shape(request, ['operation', 'settings']) || !isObject(request.settings)) reject();
        await check(request.settings, host);
        return { status: 'ok', artifact: {} };
      }
      return { status: 'ok', artifact: await work(request, host) };
    } catch (error) {
      if (error instanceof Rejection) return error.result;
      throw error;
    }
  };
}
// ---- end of shared prelude ----
// DeepL API, POST /v2/translate. Terms go as custom_instructions, unit context as `context`,
// inline codes as XML placeholders that must all come back.
const HOSTS = { free: 'https://api-free.deepl.com', pro: 'https://api.deepl.com' };
const FORMALITY = ['default', 'more', 'less', 'prefer_more', 'prefer_less'];
const MAX_TEXTS = 50;
const MAX_BODY_BYTES = 128 * 1024;
const MAX_INSTRUCTIONS = 10;
const MAX_INSTRUCTION_CHARS = 300;
const INSTRUCTION_TARGETS = ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'zh'];
const VARIANTS = ['de-CH', 'de-DE', 'en-GB', 'en-US', 'es-419', 'es-ES', 'fr-CA', 'fr-FR', 'pt-BR', 'pt-PT'];

const subtags = (tag) => tag.toLowerCase().split('-');
const primaryOf = (tag) => (subtags(tag)[0] === 'no' ? 'nb' : subtags(tag)[0]);
function sourceCode(tag) {
  return primaryOf(tag).toUpperCase();
}
function targetCode(tag) {
  const primary = primaryOf(tag), rest = subtags(tag).slice(1);
  if (primary === 'zh') {
    if (rest.some((part) => ['hant', 'tw', 'hk', 'mo'].includes(part)) && !rest.includes('hans')) return 'ZH-HANT';
    return rest.some((part) => ['hans', 'cn', 'sg'].includes(part)) ? 'ZH-HANS' : 'ZH';
  }
  const variant = VARIANTS.find((code) => {
    const [language, region] = code.toLowerCase().split('-');
    return language === primary && rest.includes(region);
  });
  return (variant ?? primary).toUpperCase();
}
function utf8Length(text) {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0);
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]+);/g, (whole, name) => {
    if (name[0] !== '#') return Object.hasOwn(NAMED, name) ? NAMED[name] : whole;
    const point = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point > 0x10ffff ? whole : String.fromCodePoint(point);
  });
}

// An opening code `<1>` directly matched by `</1>` travels as a pair around its text, every other
// code as an empty element. `codes` keeps the original tokens by number.
function encode(markup) {
  const codes = markup.filter((token) => token.kind === 'code');
  const open = [], partner = new Map();
  codes.forEach((code, index) => {
    if (code.label.startsWith('</')) {
      const top = open[open.length - 1];
      if (top !== undefined && codes[top].label === code.label.replace('</', '<')) {
        partner.set(open.pop(), index);
        partner.set(index, -1);
      }
    } else if (code.label.startsWith('<')) open.push(index);
  });
  let next = 0;
  const text = markup.map((token) => {
    if (token.kind === 'text') return escapeXml(token.text);
    const index = next++;
    if (!partner.has(index)) return `<x i="${index}"/>`;
    return partner.get(index) < 0 ? '</g>' : `<g i="${index}">`;
  }).join('');
  return { text, codes, partner };
}
// Null when a code is missing, doubled, foreign or wrongly nested.
function decode(translated, { codes, partner }) {
  const markup = [], open = [], seen = new Set();
  const pattern = /<g i=(?:"(\d+)"|'(\d+)')\s*(\/?)>|<\/g\s*>|<x i=(?:"(\d+)"|'(\d+)')\s*(?:\/>|>\s*<\/x\s*>)/g;
  let at = 0, broken = false;
  const text = (end) => {
    const part = translated.slice(at, end);
    if (part.includes('<')) broken = true;
    if (part) markup.push({ kind: 'text', text: unescapeXml(part) });
  };
  const code = (index) => {
    if (seen.has(index) || !codes[index]) broken = true;
    else markup.push(codes[index]);
    seen.add(index);
  };
  for (const match of translated.matchAll(pattern)) {
    text(match.index);
    at = match.index + match[0].length;
    if (match[0].startsWith('</g')) {
      const index = open.pop();
      if (index === undefined) return null;
      code(partner.get(index));
    } else if (match[0].startsWith('<g')) {
      const index = Number(match[1] ?? match[2]);
      if (!(partner.get(index) >= 0)) return null;
      code(index);
      if (match[3]) code(partner.get(index));
      else open.push(index);
    } else {
      const index = Number(match[4] ?? match[5]);
      if (partner.has(index)) return null;
      code(index);
    }
  }
  text(translated.length);
  return broken || open.length || seen.size !== codes.length ? null : markup;
}

function checkRequest(request) {
  if (!shape(request, ['sourceLanguage', 'targetLanguage', 'units', 'settings'])) reject();
  const { sourceLanguage, targetLanguage, units, settings } = request;
  if (!filled(sourceLanguage) || !filled(targetLanguage) || !isObject(settings)
      || !Array.isArray(units) || !units.length) reject();
  units.forEach((unit, index) => {
    const item = index + 1;
    if (!shape(unit, ['id', 'source'], ['markup', 'context', 'maxLength']) || !filled(unit.id)
        || !filled(unit.source) || (unit.context !== undefined && typeof unit.context !== 'string')
        || (unit.markup !== undefined && !(Array.isArray(unit.markup) && unit.markup.every((token) => isObject(token)
          && (token.kind === 'text' ? typeof token.text === 'string'
            : token.kind === 'code' && typeof token.id === 'string' && typeof token.label === 'string'))))) {
      reject('invalid_input', { item });
    }
  });
}

function instructionsFor(terms, texts) {
  const joined = texts.join('\n'), lower = joined.toLowerCase();
  const found = terms.filter((term) => (term.caseSensitive
    ? joined.includes(term.term) : lower.includes(term.term.toLowerCase())));
  const lines = [];
  for (const { term, translation, forbidden } of found) {
    const avoid = forbidden.length ? ` Never write ${forbidden.map((word) => JSON.stringify(word)).join(', ')}.` : '';
    const line = `Translate ${JSON.stringify(term)} as ${JSON.stringify(translation)}.${avoid}`;
    if (line.length > MAX_INSTRUCTION_CHARS) continue;
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + 1 + line.length <= MAX_INSTRUCTION_CHARS) lines[last] += ` ${line}`;
    else if (lines.length < MAX_INSTRUCTIONS) lines.push(line);
  }
  return lines;
}

// One request has one context and one tag handling; within that, DeepL's size limits apply.
function batchesOf(items, base, terms) {
  const groups = new Map();
  for (const item of items) {
    const key = JSON.stringify([item.coded !== null, item.context]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const bodyOf = (group) => {
    const instructions = instructionsFor(terms, group.map((item) => item.source));
    return JSON.stringify({
      text: group.map((item) => (item.coded ? item.coded.text : item.source)),
      ...base,
      ...(group[0].context ? { context: group[0].context } : {}),
      ...(instructions.length ? { custom_instructions: instructions } : {}),
      ...(group[0].coded ? { tag_handling: 'xml', tag_handling_version: 'v2' } : {}),
    });
  };
  const batches = [];
  for (const group of groups.values()) {
    let part = [], body = '';
    for (const item of group) {
      const larger = bodyOf([...part, item]);
      if (part.length < MAX_TEXTS && utf8Length(larger) <= MAX_BODY_BYTES) {
        part.push(item);
        body = larger;
        continue;
      }
      if (part.length) batches.push({ items: part, body });
      part = [item];
      body = bodyOf(part);
      if (utf8Length(body) > MAX_BODY_BYTES) reject('unsupported_input', { item: item.number });
    }
    batches.push({ items: part, body });
  }
  return batches;
}

async function translate(request, host) {
  checkRequest(request);
  const { plan = 'free', formality = 'default', terminology = true } = request.settings;
  if (!Object.hasOwn(HOSTS, plan) || !FORMALITY.includes(formality) || typeof terminology !== 'boolean') reject();
  let terms = [];
  if (terminology && INSTRUCTION_TARGETS.includes(primaryOf(request.targetLanguage))) {
    const found = await host.terminology({ sourceLanguage: request.sourceLanguage, targetLanguage: request.targetLanguage });
    terms = found.terms;
  }
  const items = request.units.map((unit, index) => ({
    number: index + 1, id: unit.id, source: unit.source, context: unit.context?.trim() ?? '',
    coded: unit.markup?.some((token) => token.kind === 'code') ? encode(unit.markup) : null,
  }));
  const base = {
    source_lang: sourceCode(request.sourceLanguage),
    target_lang: targetCode(request.targetLanguage),
    ...(formality === 'default' ? {} : { formality }),
    split_sentences: 'nonewlines',
    preserve_formatting: true,
  };
  const targets = [];
  for (const batch of batchesOf(items, base, terms)) {
    const response = await send(host, {
      url: `${HOSTS[plan]}/v2/translate`, method: 'POST', credential: 'apiKey', body: batch.body,
    });
    if (response.status !== 200) reject(statusCode(response.status));
    const translations = parseBody(response.body)?.translations;
    if (!Array.isArray(translations) || translations.length !== batch.items.length) reject('provider_rejected');
    batch.items.forEach((item, index) => {
      const translated = translations[index]?.text;
      const failed = () => reject('provider_rejected', { item: item.number });
      if (!filled(translated)) failed();
      if (!item.coded) {
        targets.push({ unitId: item.id, text: translated });
        return;
      }
      const markup = decode(translated, item.coded);
      if (!markup) failed();
      const text = markup.map((token) => (token.kind === 'text' ? token.text : token.label)).join('');
      if (!filled(text)) failed();
      targets.push({ unitId: item.id, text, markup });
    });
  }
  return { targets };
}

// The usage of the key costs nothing and says both: whether the plan knows the key, and whether anything is left.
async function check({ plan = 'free' }, host) {
  if (!Object.hasOwn(HOSTS, plan)) reject();
  const response = await send(host, { url: `${HOSTS[plan]}/v2/usage`, method: 'GET', credential: 'apiKey' });
  if (response.status !== 200) reject(statusCode(response.status));
  const usage = parseBody(response.body);
  if (!isObject(usage) || usage.character_count >= usage.character_limit) reject('provider_rejected');
}

export default answer(translate, check);
