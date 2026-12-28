// An example, not a product: api.example.com does not exist. It shows a key the plugin never sees, the
// user's settings, the project's terms, and what becomes of an answer that is no answer.
const failed = (code) => ({ status: 'error', error: { code } });

// A text may hold inline codes, such as the start and the end of bold words. The service gets a mark
// for each, <0/>, and every mark has to come back once: a lost code would change the document.
const escaped = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const plain = (text) => text.replaceAll('&lt;', '<').replaceAll('&amp;', '&');
const codesOf = (unit) => (unit.markup ?? []).filter((token) => token.kind === 'code');

function sent(unit) {
  let next = 0;
  return (unit.markup ?? [{ kind: 'text', text: unit.source }])
    .map((token) => (token.kind === 'code' ? `<${next++}/>` : escaped(token.text))).join('');
}

function received(unit, answer) {
  const codes = codesOf(unit), open = new Set(codes.keys()), markup = [];
  for (const [place, part] of answer.split(/<(\d+)\/>/).entries()) {
    if (place % 2 === 0) {
      if (part.includes('<')) return null;
      if (part) markup.push({ kind: 'text', text: plain(part) });
    } else if (open.delete(Number(part))) markup.push(codes[part]);
    else return null;
  }
  const text = markup.map((token) => (token.kind === 'code' ? token.label : token.text)).join('');
  if (open.size || !markup.some((token) => token.kind === 'text' && token.text.trim())) return null;
  return { unitId: unit.id, text, ...(codes.length ? { markup } : {}) };
}

export default async function translate(request, host) {
  const { sourceLanguage, targetLanguage, units, settings } = request;
  const { terms } = await host.terminology({ sourceLanguage, targetLanguage });
  let answer;
  try {
    answer = await host.http({
      url: 'https://api.example.com/translate',
      method: 'POST',
      credential: 'apiKey', // the name of the setting; the app adds the key itself
      body: JSON.stringify({
        from: sourceLanguage,
        to: targetLanguage,
        tone: settings.tone,
        terms: terms.map(({ term, translation }) => ({ term, translation })),
        texts: units.map(sent),
      }),
    });
  } catch {
    return failed('provider_unavailable'); // nobody answered
  }
  if (answer.status === 429 || answer.status >= 500) return failed('provider_unavailable');
  if (answer.status !== 200) return failed('provider_rejected');
  let texts;
  try {
    ({ texts } = JSON.parse(answer.body));
  } catch {
    return failed('provider_rejected');
  }
  // Every text comes back exactly once. A missing one is an error, never an empty translation.
  if (!Array.isArray(texts) || texts.length !== units.length || !texts.every((text) => typeof text === 'string')) {
    return failed('provider_rejected');
  }
  const targets = units.map((unit, index) => received(unit, texts[index]));
  return targets.includes(null) ? failed('provider_rejected') : { status: 'ok', artifact: { targets } };
}
