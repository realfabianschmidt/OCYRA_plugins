// A text made of pieces, each at its place in the file and in one formatting.

/** Pieces in one formatting are one group, however often the program cut them. */
export function groupsOf(pieces) {
  const groups = [];
  let at = 0;
  for (const piece of pieces) {
    const open = groups[groups.length - 1];
    // A tab or a break looks the same in any formatting.
    if (open && (piece.style === open.style || piece.sign)) open.pieces.push(piece);
    else if (open?.signs) { open.pieces.push(piece); open.style = piece.style; open.signs = false; }
    else groups.push({ start: at, style: piece.style, signs: piece.sign, pieces: [piece] });
    at += piece.text.length;
    groups[groups.length - 1].end = at;
  }
  return groups;
}

const word = (character) => character !== undefined && /[\p{L}\p{M}\p{N}\uD800-\uDFFF]/u.test(character);
/**
 * Which part of a translation stands in which formatting. What is the same at the beginning and at the
 * end keeps its own, in whole words. The rest takes the formatting most of the text it replaces has.
 */
export function share({ text: source, groups }, text) {
  if (text === source) return groups.map(({ start, end }) => [start, end]);
  const most = Math.min(source.length, text.length);
  let head = 0, tail = 0;
  while (head < most && source[head] === text[head]) head++;
  const inWord = (at) => [source, text].some((value) => word(value[at - 1]) && word(value[at]));
  while (head > 0 && inWord(head)) head--;
  while (tail < most - head && source[source.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
  const cut = () => [source, text].some((value) => word(value[value.length - tail - 1]) && word(value[value.length - tail]));
  while (tail > 0 && cut()) tail--;
  const from = head, to = source.length - tail, moved = text.length - source.length;
  const overlaps = groups.map(({ start, end }) => Math.min(end, to) - Math.max(start, from));
  const weight = new Map();
  groups.forEach(({ style }, i) => weight.set(style, (weight.get(style) ?? 0) + Math.max(overlaps[i], 0)));
  // A new word between two formattings touches both and replaces none: the one before it takes it.
  let taker = overlaps.findIndex((overlap) => overlap >= 0);
  groups.forEach(({ style }, i) => {
    const [mine, best] = [weight.get(style), weight.get(groups[taker].style)];
    if (overlaps[i] > 0 && (mine > best || (mine === best && overlaps[i] > overlaps[taker]))) taker = i;
  });
  let at = 0;
  return groups.map(({ end }, i) => {
    const start = at;
    // A group before the taker keeps what is left of its beginning, one after it what is left of its end.
    at = i === groups.length - 1 ? text.length : i < taker ? Math.min(end, from) : Math.max(end, to) + moved;
    return [start, at];
  });
}

/** The places an edit touches: a group whose text changes is written into its first piece. */
export const changesOf = ({ unit, text, slices }, render) => unit.groups.flatMap((group, i) => {
  const next = text.slice(...slices[i]);
  if (next === unit.text.slice(group.start, group.end)) return [];
  return group.pieces.map(({ start, end, tag }, k) => ({ start, end, text: k || !next ? '' : render(next, tag) }));
});

/** `source` between `from` and `to` with those places written anew. */
export function splice(source, changes, from = 0, to = source.length) {
  const parts = [];
  let at = from;
  for (const change of [...changes].sort((a, b) => a.start - b.start)) {
    parts.push(source.slice(at, change.start), change.text);
    at = change.end;
  }
  return parts.join('') + source.slice(at, to);
}
export const prefixOf = (tag) => (tag.includes(':') ? tag.slice(0, tag.indexOf(':') + 1) : '');
