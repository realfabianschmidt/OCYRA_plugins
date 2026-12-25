// Synthetic test adapter only; no accessibility or standards claim.
const PROFILE = 'foundation-tidy';
const MAX_ITEMS = 3600;
const invalid = () => ({ status: 'error', error: { code: 'invalid_input' } });
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, required, optional = []) => required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

/** Nothing to say about most texts, so most items get no suggestion. */
function suggest({ id, text }) {
  // Only plain spaces inside a line: a no-break space or an indent is there on purpose.
  const spaced = text.replace(/(\S) {2,}(?=\S)/g, '$1 ');
  // Whether several marks mean more than one is for a person to say.
  const calm = spaced.replace(/([!?])\1+/g, '$1');
  const reasons = [];
  if (spaced !== text) reasons.push('Several spaces in a row.');
  if (calm !== spaced) reasons.push('A repeated punctuation mark.');
  return reasons.length === 0 ? [] : [{
    itemId: id, text: calm, reason: reasons.join(' '),
    confidence: calm === spaced ? 10000 : 6000, safe: calm === spaced,
  }];
}

export default async function run(request) {
  if (!plain(request) || !only(request, ['profileId', 'language', 'items']) ||
      request.profileId !== PROFILE || typeof request.language !== 'string' ||
      !Array.isArray(request.items) || request.items.length === 0 ||
      request.items.length > MAX_ITEMS) return invalid();
  for (const item of request.items) {
    if (!plain(item) || !only(item, ['id', 'text'], ['durationTicks', 'maxLength']) ||
        typeof item.id !== 'string' || typeof item.text !== 'string') return invalid();
  }
  return {
    status: 'ok',
    artifact: { profileId: PROFILE, suggestions: request.items.flatMap(suggest) },
  };
}
