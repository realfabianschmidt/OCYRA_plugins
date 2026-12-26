// The codes inside a sentence of a Word file. A translator places them; the paragraph is then written
// anew from the runs, links and objects it had, each at the place of its code. `f1` to `/f1` is a
// formatting, `l1` to `/l1` a link, `o1` a thing without words. The app's own checker knows these names.

/** A formatting of a mere space that one can see. */
const SEEN = /<(?:[^\s/>:]+:)?(?:u|strike|dstrike|highlight|shd|bdr|em|effect|rStyle)[\s/>]/;
const LABELS = { b: 'b', bCs: 'b', i: 'i', iCs: 'i', u: 'u', strike: 's', superscript: 'sup', subscript: 'sub' };

/** `<b>` where bold is all that sets the text apart from the text around it. */
function labelOf(properties, around) {
  const added = properties.filter((one) => !around.includes(one)), lost = around.filter((one) => !properties.includes(one));
  const names = new Set(added.map((one) => LABELS[one.split(' ', 1)[0]]));
  return lost.length || names.size !== 1 || names.has(undefined) ? 'font' : [...names][0];
}

/** The style most of these texts have, by length. */
function usual(texts) {
  const weight = new Map();
  for (const { style, text } of texts) weight.set(style, (weight.get(style) ?? 0) + text.trim().length);
  const most = Math.max(...weight.values());
  return texts.find(({ style }) => weight.get(style) === most);
}

/** Drops what means nothing, and joins what is one thing: a range without words, a comment's end and its sign. */
function tidy(flow) {
  const gone = new Set(flow.filter((event) => event.name === '_GoBack').map((event) => event.key)), out = [];
  for (const event of flow) {
    if (event.key !== undefined && gone.has(event.key)) continue;
    const last = out[out.length - 1];
    if (event.closes && last?.opens === event.closes) {
      out[out.length - 1] = { parts: [...last.parts, ...event.parts], label: `${last.label}/`, ended: event.closes };
    } else if (event.signs && last?.ended === event.signs) {
      out[out.length - 1] = { ...last, parts: [...last.parts, ...event.parts], ended: undefined };
    } else out.push(event.closes ? { ...event, ended: event.closes } : event);
  }
  return out;
}

/** Whether what begins in these also ends in them. */
export const balanced = (events) => {
  const open = new Set();
  for (const { opens, closes } of events) { if (opens) open.add(opens); if (closes && !open.delete(closes)) return false; }
  return !open.size;
};

/** A link without words is a thing like a picture. Nothing comes back if half a range is hidden in one. */
function joinLinks(flow) {
  const out = [];
  for (const event of flow) {
    out.push(event);
    if (!event.shut) continue;
    const from = out.findLastIndex((one) => one.link);
    const inside = out.slice(from);
    if (inside.some((one) => one.text)) continue;
    if (!balanced(inside)) return undefined;
    out.splice(from, out.length, { parts: [event.whole], label: 'link/', linked: true });
  }
  return out;
}

/**
 * The codes of one paragraph, or undefined if it needs none. `flow` is all it holds, in order: a text
 * `{ text, style, properties, open, format, close }`, a thing `{ parts, label }`, the beginning of a link
 * `{ link }` and its end `{ shut }`.
 */
export function codesOf(all) {
  const joined = joinLinks(all), flow = joined && tidy(joined);
  if (!flow?.some((event) => event.text)) return undefined;
  // A picture before or after all the words stays there; a number a field shows is part of the sentence.
  const speaks = (event) => event.text || event.label === 'field';
  let from = flow.findIndex(speaks), to = flow.findLastIndex(speaks);
  // Of a comment on some of the words both ends have a code, or none.
  const [begins, ends] = [new Map(), new Map()];
  flow.forEach((event, i) => { if (event.opens) begins.set(event.opens, i); if (event.closes) ends.set(event.closes, i); });
  const [head, tail] = [from, to];
  for (const [range, begin] of begins) {
    const end = ends.get(range);
    if (begin < head && end > head && end < tail) from = Math.min(from, begin);
    if (end > tail && begin > head && begin < tail) to = Math.max(to, end);
  }
  const linkAt = (at) => { const open = flow.slice(0, at + 1).findLastIndex((one) => one.link || one.shut); return flow[open]?.link ? open : -1; };
  const [first, last] = [linkAt(from), linkAt(to)];
  // One link around all the words needs no code. Any other is part of what the codes describe.
  const around = first >= 0 && first === last ? flow[first] : undefined;
  if (!around && first >= 0) from = first;
  if (!around && last >= 0) to = flow.findIndex((one, i) => i > to && one.shut);
  const inner = flow.slice(from, to + 1), texts = inner.filter((event) => event.text);

  // The formatting most of the text has needs no code; inside a link that is the link's own.
  const base = new Map(), groups = new Map([[undefined, []]]);
  let link;
  for (const event of inner) {
    if (event.link) { link = event; groups.set(link, []); } else if (event.shut) link = undefined;
    else if (event.text) groups.get(link).push(event);
  }
  for (const [key, group] of groups) base.set(key, usual(group.length ? group : texts));

  const markup = [], samples = new Map(), things = new Map(), counts = { f: 0, l: 0, o: 0 };
  const put = (id, label) => markup.push({ kind: 'code', id, label });
  let open, linkId, at = -1;
  const shut = () => { if (open) put(`/${open.id}`, `</${open.label}>`); open = undefined; };
  link = undefined;
  inner.forEach((event) => {
    if (event.link) {
      shut();
      link = event;
      linkId = `l${++counts.l}`;
      things.set(linkId, event);
      samples.set(linkId, base.get(event));
      put(linkId, '<link>');
    } else if (event.shut) {
      shut();
      put(`/${linkId}`, '</link>');
      things.set(`/${linkId}`, event);
      link = undefined;
    } else if (event.text) {
      at++;
      const usualHere = base.get(link), silent = !/\S/.test(event.text) && !SEEN.test(event.style);
      // A space nobody can see the formatting of parts nothing, and it closes one that ends here.
      if (silent && event.style === usualHere.style && texts[at + 1]?.style !== open?.style) shut();
      if (!silent && event.style !== (open?.style ?? usualHere.style)) {
        shut();
        if (event.style !== usualHere.style) {
          open = { id: `f${++counts.f}`, label: labelOf(event.properties, usualHere.properties), style: event.style };
          samples.set(open.id, event);
          put(open.id, `<${open.label}>`);
        }
      }
      const before = markup[markup.length - 1];
      if (before?.kind === 'text') before.text += event.text; else markup.push({ kind: 'text', text: event.text });
    } else {
      const id = `o${++counts.o}`;
      things.set(id, event);
      put(id, `<${event.label}>`);
    }
  });
  shut();
  if (!markup.some((token) => token.kind === 'code')) return undefined;
  return { markup, samples, things, base: base.get(undefined), before: flow.slice(0, from), after: flow.slice(to + 1) };
}

const written = (event) => event.link ? event.link : event.shut ?? event.parts?.join('') ?? '';

/**
 * The paragraph's inside with a translation in it, or undefined if its codes cannot stand like this: every
 * link and thing comes once, a link holds words and no other link, and what begins also ends. A formatting
 * holds no other and no link: each is all of a look, so one of the two would be lost.
 */
export function compose({ samples, things, base, before, after }, markup, render) {
  const used = new Set(), stack = [], out = before.map(written), order = [...before];
  let link, words = false;
  for (const token of markup) {
    if (token.kind === 'text') {
      if (!token.text) continue;
      words = true;
      const sample = stack.length ? samples.get(stack[stack.length - 1]) : base;
      out.push(`${sample.open}${sample.format}${render(token.text, sample.tag)}${sample.close}`);
      continue;
    }
    const closes = token.id[0] === '/', id = closes ? token.id.slice(1) : token.id, thing = things.get(token.id);
    if (thing) {
      if (used.has(token.id) || (thing.linked && link !== undefined)) return undefined;
      used.add(token.id);
      out.push(written(thing));
      order.push(thing);
    }
    if (id[0] === 'l') {
      if (closes ? link !== id || !words : link !== undefined) return undefined;
      words = false;
      link = closes ? undefined : id;
    }
    if (id[0] === 'o') continue;
    const at = stack.indexOf(id);
    if (closes ? at !== stack.length - 1 || at < 0 : stack[stack.length - 1]?.[0] === 'f') return undefined;
    if (closes) stack.pop(); else stack.push(id);
  }
  if (stack.length || used.size !== things.size) return undefined;
  // A comment or a bookmark that would end before it begins, or a comment's sign before its end.
  const all = [...order, ...after], begun = new Set(), ended = new Set();
  const begins = new Set(all.map((event) => event.opens)), ends = new Set(all.map((event) => event.closes));
  for (const { opens, closes, signs } of all) {
    if ((closes && begins.has(closes) && !begun.has(closes)) || (signs && ends.has(signs) && !ended.has(signs))) return undefined;
    begun.add(opens);
    ended.add(closes);
  }
  return [...out, ...after.map(written)].join('');
}

