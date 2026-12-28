// An example, not a product: api.example.com does not exist. It shows a key the plugin never sees, the
// user's settings, the project's terms, and what becomes of an answer that is no answer.
const failed = (code) => ({ status: 'error', error: { code } });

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
        texts: units.map((unit) => unit.source),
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
  if (!Array.isArray(texts) || texts.length !== units.length || !texts.every((text) => typeof text === 'string' && text.trim())) {
    return failed('provider_rejected');
  }
  return { status: 'ok', artifact: { targets: units.map((unit, index) => ({ unitId: unit.id, text: texts[index] })) } };
}
