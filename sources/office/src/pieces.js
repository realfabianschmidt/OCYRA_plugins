// A text made of pieces, each at its place in the file and in one formatting.

/**
 * Pieces in one formatting are one group, however often the program cut them. A mark between two pieces
 * (a picture, the end of a comment) parts them, so no text has to cross it to stay with its neighbour.
 */
export function groupsOf(pieces) {
  const groups = [];
  let at = 0;
  for (const piece of pieces) {
    const open = groups[groups.length - 1];
    // A tab or a break looks the same in any formatting.
    if (open?.speaks && open.part === piece.part && (piece.style === open.style || piece.sign)) open.pieces.push(piece);
    else if (open && !open.speaks && open.part === piece.part && piece.style === open.style) open.pieces.push(piece);
    else groups.push({ start: at, style: piece.style, part: piece.part, ranged: piece.ranged, speaks: false, pieces: [piece] });
    at += piece.text.length;
    const group = groups[groups.length - 1];
    group.speaks ||= /\S/.test(piece.text);
    group.end = at;
  }
  return groups;
}

const word = (character) => character !== undefined && /[\p{L}\p{M}\p{N}\uD800-\uDFFF]/u.test(character);
/**
 * Which part of a translation stands in which formatting. What is the same at the beginning and at the
 * end keeps its own, in whole words. The rest takes the formatting most of the text it replaces has, and
 * never that of a mere space or tab. With a comment on some of it, the comment then covers the new text.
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
  const claim = (i) => [Math.max(Math.sign(overlaps[i]), 0), overlaps[i] > 0 ? weight.get(groups[i].style) : 0,
    overlaps[i] > 0 && groups[i].ranged ? 1 : 0, overlaps[i]];
  let taker = groups.findIndex((group) => group.speaks);
  groups.forEach((group, i) => {
    if (!group.speaks) return;
    const mine = claim(i), best = claim(taker), at = mine.findIndex((value, k) => value !== best[k]);
    if (at >= 0 && mine[at] > best[at]) taker = i;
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
  // A formatted run of a cell may not stand without a text, so it goes as a whole.
  return group.pieces.map(({ start, end, tag, run }, k) => (k || !next ? { start: run?.start ?? start, end: run?.end ?? end, text: '' }
    : { start, end, text: render(next, tag) }));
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
