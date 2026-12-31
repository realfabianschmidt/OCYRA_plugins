// Generated from sources/office by build.mjs. Contains fflate: see NOTICES.txt.
// src/codes.js
/** A formatting of a mere space that one can see. */
var SEEN = /<(?:[^\s/>:]+:)?(?:u|strike|dstrike|highlight|shd|bdr|em|effect|rStyle)[\s/>]/;
var LABELS = {
	b: "b",
	bCs: "b",
	i: "i",
	iCs: "i",
	u: "u",
	strike: "s",
	superscript: "sup",
	subscript: "sub"
};
/** `<b>` where bold is all that sets the text apart from the text around it. */
function labelOf(properties, around) {
	const added = properties.filter((one) => !around.includes(one)), lost = around.filter((one) => !properties.includes(one));
	const names = new Set(added.map((one) => LABELS[one.split(" ", 1)[0]]));
	return lost.length || names.size !== 1 || names.has(void 0) ? "font" : [...names][0];
}
/** The style most of these texts have, by length. */
function usual(texts) {
	const weight = /* @__PURE__ */ new Map();
	for (const { style, text } of texts) weight.set(style, (weight.get(style) ?? 0) + text.trim().length);
	const most = Math.max(...weight.values());
	return texts.find(({ style }) => weight.get(style) === most);
}
/** Drops what means nothing, and joins what is one thing: a range without words, a comment's end and its sign. */
function tidy(flow) {
	const gone = new Set(flow.filter((event) => event.name === "_GoBack").map((event) => event.key)), out = [];
	for (const event of flow) {
		if (event.key !== void 0 && gone.has(event.key)) continue;
		const last = out[out.length - 1];
		if (event.closes && last?.opens === event.closes) out[out.length - 1] = {
			parts: [...last.parts, ...event.parts],
			label: `${last.label}/`,
			ended: event.closes
		};
		else if (event.signs && last?.ended === event.signs) out[out.length - 1] = {
			...last,
			parts: [...last.parts, ...event.parts],
			ended: void 0
		};
		else out.push(event.closes ? {
			...event,
			ended: event.closes
		} : event);
	}
	return out;
}
/** Whether what begins in these also ends in them. */
var balanced = (events) => {
	const open = /* @__PURE__ */ new Set();
	for (const { opens, closes } of events) {
		if (opens) open.add(opens);
		if (closes && !open.delete(closes)) return false;
	}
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
		if (!balanced(inside)) return void 0;
		out.splice(from, out.length, {
			parts: [event.whole],
			label: "link/",
			linked: true
		});
	}
	return out;
}
/**
* The codes of one paragraph, or undefined if it needs none. `flow` is all it holds, in order: a text
* `{ text, style, properties, open, format, close }`, a thing `{ parts, label }`, the beginning of a link
* `{ link }` and its end `{ shut }`.
*/
function codesOf(all) {
	const joined = joinLinks(all), flow = joined && tidy(joined);
	if (!flow?.some((event) => event.text)) return void 0;
	const speaks = (event) => event.text || event.label === "field";
	let from = flow.findIndex(speaks), to = flow.findLastIndex(speaks);
	const [begins, ends] = [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Map()];
	flow.forEach((event, i) => {
		if (event.opens) begins.set(event.opens, i);
		if (event.closes) ends.set(event.closes, i);
	});
	const [head, tail] = [from, to];
	for (const [range, begin] of begins) {
		const end = ends.get(range);
		if (begin < head && end > head && end < tail) from = Math.min(from, begin);
		if (end > tail && begin > head && begin < tail) to = Math.max(to, end);
	}
	const linkAt = (at) => {
		const open = flow.slice(0, at + 1).findLastIndex((one) => one.link || one.shut);
		return flow[open]?.link ? open : -1;
	};
	const [first, last] = [linkAt(from), linkAt(to)];
	const around = first >= 0 && first === last ? flow[first] : void 0;
	if (!around && first >= 0) from = first;
	if (!around && last >= 0) to = flow.findIndex((one, i) => i > to && one.shut);
	const inner = flow.slice(from, to + 1), texts = inner.filter((event) => event.text);
	const base = /* @__PURE__ */ new Map(), groups = /* @__PURE__ */ new Map([[void 0, []]]);
	let link;
	for (const event of inner) if (event.link) {
		link = event;
		groups.set(link, []);
	} else if (event.shut) link = void 0;
	else if (event.text) groups.get(link).push(event);
	for (const [key, group] of groups) base.set(key, usual(group.length ? group : texts));
	const markup = [], samples = /* @__PURE__ */ new Map(), things = /* @__PURE__ */ new Map(), counts = {
		f: 0,
		l: 0,
		o: 0
	};
	const put = (id, label) => markup.push({
		kind: "code",
		id,
		label
	});
	let open, linkId, at = -1;
	const shut = () => {
		if (open) put(`/${open.id}`, `</${open.label}>`);
		open = void 0;
	};
	link = void 0;
	inner.forEach((event) => {
		if (event.link) {
			shut();
			link = event;
			linkId = `l${++counts.l}`;
			things.set(linkId, event);
			samples.set(linkId, base.get(event));
			put(linkId, "<link>");
		} else if (event.shut) {
			shut();
			put(`/${linkId}`, "</link>");
			things.set(`/${linkId}`, event);
			link = void 0;
		} else if (event.text) {
			at++;
			const usualHere = base.get(link), silent = !/\S/.test(event.text) && !SEEN.test(event.style);
			if (silent && event.style === usualHere.style && texts[at + 1]?.style !== open?.style) shut();
			if (!silent && event.style !== (open?.style ?? usualHere.style)) {
				shut();
				if (event.style !== usualHere.style) {
					open = {
						id: `f${++counts.f}`,
						label: labelOf(event.properties, usualHere.properties),
						style: event.style
					};
					samples.set(open.id, event);
					put(open.id, `<${open.label}>`);
				}
			}
			const before = markup[markup.length - 1];
			if (before?.kind === "text") before.text += event.text;
			else markup.push({
				kind: "text",
				text: event.text
			});
		} else {
			const id = `o${++counts.o}`;
			things.set(id, event);
			put(id, `<${event.label}>`);
		}
	});
	shut();
	if (!markup.some((token) => token.kind === "code")) return void 0;
	return {
		markup,
		samples,
		things,
		base: base.get(void 0),
		before: flow.slice(0, from),
		after: flow.slice(to + 1)
	};
}
var written = (event) => event.link ? event.link : event.shut ?? event.parts?.join("") ?? "";
/**
* The paragraph's inside with a translation in it, or undefined if its codes cannot stand like this: every
* link and thing comes once, a link holds words and no other link, and what begins also ends. A formatting
* holds no other and no link: each is all of a look, so one of the two would be lost.
*/
function compose({ samples, things, base, before, after }, markup, render) {
	const used = /* @__PURE__ */ new Set(), stack = [], out = before.map(written), order = [...before];
	let link, words = false;
	for (const token of markup) {
		if (token.kind === "text") {
			if (!token.text) continue;
			words = true;
			const sample = stack.length ? samples.get(stack[stack.length - 1]) : base;
			out.push(`${sample.open}${sample.format}${render(token.text, sample.tag)}${sample.close}`);
			continue;
		}
		const closes = token.id[0] === "/", id = closes ? token.id.slice(1) : token.id, thing = things.get(token.id);
		if (thing) {
			if (used.has(token.id) || thing.linked && link !== void 0) return void 0;
			used.add(token.id);
			out.push(written(thing));
			order.push(thing);
		}
		if (id[0] === "l") {
			if (closes ? link !== id || !words : link !== void 0) return void 0;
			words = false;
			link = closes ? void 0 : id;
		}
		if (id[0] === "o") continue;
		const at = stack.indexOf(id);
		if (closes ? at !== stack.length - 1 || at < 0 : stack[stack.length - 1]?.[0] === "f") return void 0;
		if (closes) stack.pop();
		else stack.push(id);
	}
	if (stack.length || used.size !== things.size) return void 0;
	const all = [...order, ...after], begun = /* @__PURE__ */ new Set(), ended = /* @__PURE__ */ new Set();
	const begins = new Set(all.map((event) => event.opens)), ends = new Set(all.map((event) => event.closes));
	for (const { opens, closes, signs } of all) {
		if (closes && begins.has(closes) && !begun.has(closes) || signs && ends.has(signs) && !ended.has(signs)) return void 0;
		begun.add(opens);
		ended.add(closes);
	}
	return [...out, ...after.map(written)].join("");
}
// node_modules/fflate/esm/browser.js
var u8 = Uint8Array;
var u16$1 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	1,
	1,
	1,
	1,
	2,
	2,
	2,
	2,
	3,
	3,
	3,
	3,
	4,
	4,
	4,
	4,
	5,
	5,
	5,
	5,
	0,
	0,
	0,
	0
]);
var fdeb = new u8([
	0,
	0,
	0,
	0,
	1,
	1,
	2,
	2,
	3,
	3,
	4,
	4,
	5,
	5,
	6,
	6,
	7,
	7,
	8,
	8,
	9,
	9,
	10,
	10,
	11,
	11,
	12,
	12,
	13,
	13,
	0,
	0
]);
var clim = new u8([
	16,
	17,
	18,
	0,
	8,
	7,
	9,
	6,
	10,
	5,
	11,
	4,
	12,
	3,
	13,
	2,
	14,
	1,
	15
]);
var freb = function(eb, start) {
	var b = new u16$1(31);
	for (var i = 0; i < 31; ++i) b[i] = start += 1 << eb[i - 1];
	var r = new i32(b[30]);
	for (var i = 1; i < 30; ++i) for (var j = b[i]; j < b[i + 1]; ++j) r[j] = j - b[i] << 5 | i;
	return {
		b,
		r
	};
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
var fd = _b.b;
var revfd = _b.r;
var rev = new u16$1(32768);
for (var i = 0; i < 32768; ++i) {
	var x = (i & 43690) >> 1 | (i & 21845) << 1;
	x = (x & 52428) >> 2 | (x & 13107) << 2;
	x = (x & 61680) >> 4 | (x & 3855) << 4;
	rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var hMap = (function(cd, mb, r) {
	var s = cd.length;
	var i = 0;
	var l = new u16$1(mb);
	for (; i < s; ++i) if (cd[i]) ++l[cd[i] - 1];
	var le = new u16$1(mb);
	for (i = 1; i < mb; ++i) le[i] = le[i - 1] + l[i - 1] << 1;
	var co;
	if (r) {
		co = new u16$1(1 << mb);
		var rvb = 15 - mb;
		for (i = 0; i < s; ++i) if (cd[i]) {
			var sv = i << 4 | cd[i];
			var r_1 = mb - cd[i];
			var v = le[cd[i] - 1]++ << r_1;
			for (var m = v | (1 << r_1) - 1; v <= m; ++v) co[rev[v] >> rvb] = sv;
		}
	} else {
		co = new u16$1(s);
		for (i = 0; i < s; ++i) if (cd[i]) co[i] = rev[le[cd[i] - 1]++] >> 15 - cd[i];
	}
	return co;
});
var flt = new u8(288);
for (var i = 0; i < 144; ++i) flt[i] = 8;
for (var i = 144; i < 256; ++i) flt[i] = 9;
for (var i = 256; i < 280; ++i) flt[i] = 7;
for (var i = 280; i < 288; ++i) flt[i] = 8;
var fdt = new u8(32);
for (var i = 0; i < 32; ++i) fdt[i] = 5;
var flm = /*#__PURE__*/ hMap(flt, 9, 0);
var flrm = /*#__PURE__*/ hMap(flt, 9, 1);
var fdm = /*#__PURE__*/ hMap(fdt, 5, 0);
var fdrm = /*#__PURE__*/ hMap(fdt, 5, 1);
var max = function(a) {
	var m = a[0];
	for (var i = 1; i < a.length; ++i) if (a[i] > m) m = a[i];
	return m;
};
var bits = function(d, p, m) {
	var o = p / 8 | 0;
	return (d[o] | d[o + 1] << 8) >> (p & 7) & m;
};
var bits16 = function(d, p) {
	var o = p / 8 | 0;
	return (d[o] | d[o + 1] << 8 | d[o + 2] << 16) >> (p & 7);
};
var shft = function(p) {
	return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
	if (s == null || s < 0) s = 0;
	if (e == null || e > v.length) e = v.length;
	return new u8(v.subarray(s, e));
};
var ec = [
	"unexpected EOF",
	"invalid block type",
	"invalid length/literal",
	"invalid distance",
	"stream finished",
	"no stream handler",
	,
	"no callback",
	"invalid UTF-8 data",
	"extra field too long",
	"date not in range 1980-2099",
	"filename too long",
	"stream finishing",
	"invalid zip data"
];
var err = function(ind, msg, nt) {
	var e = new Error(msg || ec[ind]);
	e.code = ind;
	if (Error.captureStackTrace) Error.captureStackTrace(e, err);
	if (!nt) throw e;
	return e;
};
var inflt = function(dat, st, buf, dict) {
	var sl = dat.length, dl = dict ? dict.length : 0;
	if (!sl || st.f && !st.l) return buf || new u8(0);
	var noBuf = !buf;
	var resize = noBuf || st.i != 2;
	var noSt = st.i;
	if (noBuf) buf = new u8(sl * 3);
	var cbuf = function(l) {
		var bl = buf.length;
		if (l > bl) {
			var nbuf = new u8(Math.max(bl * 2, l));
			nbuf.set(buf);
			buf = nbuf;
		}
	};
	var final = st.f || 0, pos = st.p || 0, bt = st.b || 0, lm = st.l, dm = st.d, lbt = st.m, dbt = st.n;
	var tbts = sl * 8;
	do {
		if (!lm) {
			final = bits(dat, pos, 1);
			var type = bits(dat, pos + 1, 3);
			pos += 3;
			if (!type) {
				var s = shft(pos) + 4, l = dat[s - 4] | dat[s - 3] << 8, t = s + l;
				if (t > sl) {
					if (noSt) err(0);
					break;
				}
				if (resize) cbuf(bt + l);
				buf.set(dat.subarray(s, t), bt);
				st.b = bt += l, st.p = pos = t * 8, st.f = final;
				continue;
			} else if (type == 1) lm = flrm, dm = fdrm, lbt = 9, dbt = 5;
			else if (type == 2) {
				var hLit = bits(dat, pos, 31) + 257, hcLen = bits(dat, pos + 10, 15) + 4;
				var tl = hLit + bits(dat, pos + 5, 31) + 1;
				pos += 14;
				var ldt = new u8(tl);
				var clt = new u8(19);
				for (var i = 0; i < hcLen; ++i) clt[clim[i]] = bits(dat, pos + i * 3, 7);
				pos += hcLen * 3;
				var clb = max(clt), clbmsk = (1 << clb) - 1;
				var clm = hMap(clt, clb, 1);
				for (var i = 0; i < tl;) {
					var r = clm[bits(dat, pos, clbmsk)];
					pos += r & 15;
					var s = r >> 4;
					if (s < 16) ldt[i++] = s;
					else {
						var c = 0, n = 0;
						if (s == 16) n = 3 + bits(dat, pos, 3), pos += 2, c = ldt[i - 1];
						else if (s == 17) n = 3 + bits(dat, pos, 7), pos += 3;
						else if (s == 18) n = 11 + bits(dat, pos, 127), pos += 7;
						while (n--) ldt[i++] = c;
					}
				}
				var lt = ldt.subarray(0, hLit), dt = ldt.subarray(hLit);
				lbt = max(lt);
				dbt = max(dt);
				lm = hMap(lt, lbt, 1);
				dm = hMap(dt, dbt, 1);
			} else err(1);
			if (pos > tbts) {
				if (noSt) err(0);
				break;
			}
		}
		if (resize) cbuf(bt + 131072);
		var lms = (1 << lbt) - 1, dms = (1 << dbt) - 1;
		var lpos = pos;
		for (;; lpos = pos) {
			var c = lm[bits16(dat, pos) & lms], sym = c >> 4;
			pos += c & 15;
			if (pos > tbts) {
				if (noSt) err(0);
				break;
			}
			if (!c) err(2);
			if (sym < 256) buf[bt++] = sym;
			else if (sym == 256) {
				lpos = pos, lm = null;
				break;
			} else {
				var add = sym - 254;
				if (sym > 264) {
					var i = sym - 257, b = fleb[i];
					add = bits(dat, pos, (1 << b) - 1) + fl[i];
					pos += b;
				}
				var d = dm[bits16(dat, pos) & dms], dsym = d >> 4;
				if (!d) err(3);
				pos += d & 15;
				var dt = fd[dsym];
				if (dsym > 3) {
					var b = fdeb[dsym];
					dt += bits16(dat, pos) & (1 << b) - 1, pos += b;
				}
				if (pos > tbts) {
					if (noSt) err(0);
					break;
				}
				if (resize) cbuf(bt + 131072);
				var end = bt + add;
				if (bt < dt) {
					var shift = dl - dt, dend = Math.min(dt, end);
					if (shift + bt < 0) err(3);
					for (; bt < dend; ++bt) buf[bt] = dict[shift + bt];
				}
				for (; bt < end; ++bt) buf[bt] = buf[bt - dt];
			}
		}
		st.l = lm, st.p = lpos, st.b = bt, st.f = final;
		if (lm) final = 1, st.m = lbt, st.d = dm, st.n = dbt;
	} while (!final);
	return bt != buf.length && noBuf ? slc(buf, 0, bt) : buf.subarray(0, bt);
};
var wbits = function(d, p, v) {
	v <<= p & 7;
	var o = p / 8 | 0;
	d[o] |= v;
	d[o + 1] |= v >> 8;
};
var wbits16 = function(d, p, v) {
	v <<= p & 7;
	var o = p / 8 | 0;
	d[o] |= v;
	d[o + 1] |= v >> 8;
	d[o + 2] |= v >> 16;
};
var hTree = function(d, mb) {
	var t = [];
	for (var i = 0; i < d.length; ++i) if (d[i]) t.push({
		s: i,
		f: d[i]
	});
	var s = t.length;
	var t2 = t.slice();
	if (!s) return {
		t: et,
		l: 0
	};
	if (s == 1) {
		var v = new u8(t[0].s + 1);
		v[t[0].s] = 1;
		return {
			t: v,
			l: 1
		};
	}
	t.sort(function(a, b) {
		return a.f - b.f;
	});
	t.push({
		s: -1,
		f: 25001
	});
	var l = t[0], r = t[1], i0 = 0, i1 = 1, i2 = 2;
	t[0] = {
		s: -1,
		f: l.f + r.f,
		l,
		r
	};
	while (i1 != s - 1) {
		l = t[t[i0].f < t[i2].f ? i0++ : i2++];
		r = t[i0 != i1 && t[i0].f < t[i2].f ? i0++ : i2++];
		t[i1++] = {
			s: -1,
			f: l.f + r.f,
			l,
			r
		};
	}
	var maxSym = t2[0].s;
	for (var i = 1; i < s; ++i) if (t2[i].s > maxSym) maxSym = t2[i].s;
	var tr = new u16$1(maxSym + 1);
	var mbt = ln(t[i1 - 1], tr, 0);
	if (mbt > mb) {
		var i = 0, dt = 0;
		var lft = mbt - mb, cst = 1 << lft;
		t2.sort(function(a, b) {
			return tr[b.s] - tr[a.s] || a.f - b.f;
		});
		for (; i < s; ++i) {
			var i2_1 = t2[i].s;
			if (tr[i2_1] > mb) {
				dt += cst - (1 << mbt - tr[i2_1]);
				tr[i2_1] = mb;
			} else break;
		}
		dt >>= lft;
		while (dt > 0) {
			var i2_2 = t2[i].s;
			if (tr[i2_2] < mb) dt -= 1 << mb - tr[i2_2]++ - 1;
			else ++i;
		}
		for (; i >= 0 && dt; --i) {
			var i2_3 = t2[i].s;
			if (tr[i2_3] == mb) {
				--tr[i2_3];
				++dt;
			}
		}
		mbt = mb;
	}
	return {
		t: new u8(tr),
		l: mbt
	};
};
var ln = function(n, l, d) {
	return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
};
var lc = function(c) {
	var s = c.length;
	while (s && !c[--s]);
	var cl = new u16$1(++s);
	var cli = 0, cln = c[0], cls = 1;
	var w = function(v) {
		cl[cli++] = v;
	};
	for (var i = 1; i <= s; ++i) if (c[i] == cln && i != s) ++cls;
	else {
		if (!cln && cls > 2) {
			for (; cls > 138; cls -= 138) w(32754);
			if (cls > 2) {
				w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
				cls = 0;
			}
		} else if (cls > 3) {
			w(cln), --cls;
			for (; cls > 6; cls -= 6) w(8304);
			if (cls > 2) w(cls - 3 << 5 | 8208), cls = 0;
		}
		while (cls--) w(cln);
		cls = 1;
		cln = c[i];
	}
	return {
		c: cl.subarray(0, cli),
		n: s
	};
};
var clen = function(cf, cl) {
	var l = 0;
	for (var i = 0; i < cl.length; ++i) l += cf[i] * cl[i];
	return l;
};
var wfblk = function(out, pos, dat) {
	var s = dat.length;
	var o = shft(pos + 2);
	out[o] = s & 255;
	out[o + 1] = s >> 8;
	out[o + 2] = out[o] ^ 255;
	out[o + 3] = out[o + 1] ^ 255;
	for (var i = 0; i < s; ++i) out[o + i + 4] = dat[i];
	return (o + 4 + s) * 8;
};
var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
	wbits(out, p++, final);
	++lf[256];
	var _a = hTree(lf, 15), dlt = _a.t, mlb = _a.l;
	var _b = hTree(df, 15), ddt = _b.t, mdb = _b.l;
	var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
	var _d = lc(ddt), lcdt = _d.c, ndc = _d.n;
	var lcfreq = new u16$1(19);
	for (var i = 0; i < lclt.length; ++i) ++lcfreq[lclt[i] & 31];
	for (var i = 0; i < lcdt.length; ++i) ++lcfreq[lcdt[i] & 31];
	var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
	var nlcc = 19;
	for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc);
	var flen = bl + 5 << 3;
	var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
	var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
	if (bs >= 0 && flen <= ftlen && flen <= dtlen) return wfblk(out, p, dat.subarray(bs, bs + bl));
	var lm, ll, dm, dl;
	wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
	if (dtlen < ftlen) {
		lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
		var llm = hMap(lct, mlcb, 0);
		wbits(out, p, nlc - 257);
		wbits(out, p + 5, ndc - 1);
		wbits(out, p + 10, nlcc - 4);
		p += 14;
		for (var i = 0; i < nlcc; ++i) wbits(out, p + 3 * i, lct[clim[i]]);
		p += 3 * nlcc;
		var lcts = [lclt, lcdt];
		for (var it = 0; it < 2; ++it) {
			var clct = lcts[it];
			for (var i = 0; i < clct.length; ++i) {
				var len = clct[i] & 31;
				wbits(out, p, llm[len]), p += lct[len];
				if (len > 15) wbits(out, p, clct[i] >> 5 & 127), p += clct[i] >> 12;
			}
		}
	} else lm = flm, ll = flt, dm = fdm, dl = fdt;
	for (var i = 0; i < li; ++i) {
		var sym = syms[i];
		if (sym > 255) {
			var len = sym >> 18 & 31;
			wbits16(out, p, lm[len + 257]), p += ll[len + 257];
			if (len > 7) wbits(out, p, sym >> 23 & 31), p += fleb[len];
			var dst = sym & 31;
			wbits16(out, p, dm[dst]), p += dl[dst];
			if (dst > 3) wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
		} else wbits16(out, p, lm[sym]), p += ll[sym];
	}
	wbits16(out, p, lm[256]);
	return p + ll[256];
};
var deo = /*#__PURE__*/ new i32([
	65540,
	131080,
	131088,
	131104,
	262176,
	1048704,
	1048832,
	2114560,
	2117632
]);
var et = /*#__PURE__*/ new u8(0);
var dflt = function(dat, lvl, plvl, pre, post, st) {
	var s = st.z || dat.length;
	var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
	var w = o.subarray(pre, o.length - post);
	var lst = st.l;
	var pos = (st.r || 0) & 7;
	if (lvl) {
		if (pos) w[0] = st.r >> 3;
		var opt = deo[lvl - 1];
		var n = opt >> 13, c = opt & 8191;
		var msk_1 = (1 << plvl) - 1;
		var prev = st.p || new u16$1(32768), head = st.h || new u16$1(msk_1 + 1);
		var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
		var hsh = function(i) {
			return (dat[i] ^ dat[i + 1] << bs1_1 ^ dat[i + 2] << bs2_1) & msk_1;
		};
		var syms = new i32(25e3);
		var lf = new u16$1(288), df = new u16$1(32);
		var lc_1 = 0, eb = 0, i = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
		for (; i + 2 < s; ++i) {
			var hv = hsh(i);
			var imod = i & 32767, pimod = head[hv];
			prev[imod] = pimod;
			head[hv] = imod;
			if (wi <= i) {
				var rem = s - i;
				if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
					pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i - bs, pos);
					li = lc_1 = eb = 0, bs = i;
					for (var j = 0; j < 286; ++j) lf[j] = 0;
					for (var j = 0; j < 30; ++j) df[j] = 0;
				}
				var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
				if (rem > 2 && hv == hsh(i - dif)) {
					var maxn = Math.min(n, rem) - 1;
					var maxd = Math.min(32767, i);
					var ml = Math.min(258, rem);
					while (dif <= maxd && --ch_1 && imod != pimod) {
						if (dat[i + l] == dat[i + l - dif]) {
							var nl = 0;
							for (; nl < ml && dat[i + nl] == dat[i + nl - dif]; ++nl);
							if (nl > l) {
								l = nl, d = dif;
								if (nl > maxn) break;
								var mmd = Math.min(dif, nl - 2);
								var md = 0;
								for (var j = 0; j < mmd; ++j) {
									var ti = i - dif + j & 32767;
									var cd = ti - prev[ti] & 32767;
									if (cd > md) md = cd, pimod = ti;
								}
							}
						}
						imod = pimod, pimod = prev[imod];
						dif += imod - pimod & 32767;
					}
				}
				if (d) {
					syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
					var lin = revfl[l] & 31, din = revfd[d] & 31;
					eb += fleb[lin] + fdeb[din];
					++lf[257 + lin];
					++df[din];
					wi = i + l;
					++lc_1;
				} else {
					syms[li++] = dat[i];
					++lf[dat[i]];
				}
			}
		}
		for (i = Math.max(i, wi); i < s; ++i) {
			syms[li++] = dat[i];
			++lf[dat[i]];
		}
		pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i - bs, pos);
		if (!lst) {
			st.r = pos & 7 | w[pos / 8 | 0] << 3;
			pos -= 7;
			st.h = head, st.p = prev, st.i = i, st.w = wi;
		}
	} else {
		for (var i = st.w || 0; i < s + lst; i += 65535) {
			var e = i + 65535;
			if (e >= s) {
				w[pos / 8 | 0] = lst;
				e = s;
			}
			pos = wfblk(w, pos + 1, dat.subarray(i, e));
		}
		st.i = s;
	}
	return slc(o, 0, pre + shft(pos) + post);
};
var dopt = function(dat, opt, pre, post, st) {
	if (!st) {
		st = { l: 1 };
		if (opt.dictionary) {
			var dict = opt.dictionary.subarray(-32768);
			var newDat = new u8(dict.length + dat.length);
			newDat.set(dict);
			newDat.set(dat, dict.length);
			dat = newDat;
			st.w = dict.length;
		}
	}
	return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
};
/**
* Compresses data with DEFLATE without any wrapper
* @param data The data to compress
* @param opts The compression options
* @returns The deflated version of the data
*/
function deflateSync(data, opts) {
	return dopt(data, opts || {}, 0, 0);
}
function inflateSync(data, opts) {
	return inflt(data, { i: 2 }, opts && opts.out, opts && opts.dictionary);
}
var td = typeof TextDecoder != "undefined" && /*#__PURE__*/ new TextDecoder();
try {
	td.decode(et, { stream: true });
} catch (e) {}
// src/refusal.js
var Refusal = class extends Error {
	constructor(code, location) {
		super(code);
		this.code = code;
		this.location = location;
	}
};
var refuse = (code = "unsupported_input", location) => {
	throw new Refusal(code, location);
};
// src/zip.js
var MAX_MEMBERS = 4096;
/** Everything the archive says it holds, and one part that is read. */
var MAX_EXPANDED = 268435456;
var MAX_PART = 33554432;
var STORED = 0;
var DEFLATED = 8;
var TABLE = (/* @__PURE__ */ new Int32Array(256)).map((_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? n >>> 1 ^ 3988292384 : n >>> 1;
	return n;
});
var crc32 = (bytes) => {
	let crc = -1;
	for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ crc >>> 8;
	return (crc ^ -1) >>> 0;
};
var u16 = (b, at) => b[at] | b[at + 1] << 8;
var u32 = (b, at) => (u16(b, at) | u16(b, at + 2) << 16) >>> 0;
var put = (b, at, size, value) => {
	for (let i = 0; i < size; i++) b[at + i] = value >>> 8 * i & 255;
};
var ascii = (b, start, length) => {
	let out = "";
	for (let i = start; i < start + length; i++) out += String.fromCharCode(b[i]);
	return out;
};
/** A member name is one relative path. A name outside ASCII stays as raw bytes: no part has one. */
var safe = (name) => name !== "" && !/[\\:\0]/.test(name) && name.replace(/\/$/, "").split("/").every((step) => step !== "" && step !== "." && step !== "..");
function directory(b) {
	for (let at = b.length - 22; at >= Math.max(0, b.length - 65557); at--) if (u32(b, at) === 101010256 && at + 22 + u16(b, at + 20) === b.length) return at;
	return refuse();
}
function open(bytes) {
	const end = directory(bytes), count = u16(bytes, end + 10), start = u32(bytes, end + 16);
	if (u32(bytes, end + 4) !== 0 || u16(bytes, end + 8) !== count || !count || start + u32(bytes, end + 12) !== end) refuse();
	if (count > MAX_MEMBERS) refuse("resource_limit");
	const members = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set();
	let at = start, expanded = 0;
	for (let i = 0; i < count; i++) {
		if (at + 46 > end || u32(bytes, at) !== 33639248) refuse();
		const flags = u16(bytes, at + 8), method = u16(bytes, at + 10), length = u16(bytes, at + 28);
		const next = at + 46 + length + u16(bytes, at + 30) + u16(bytes, at + 32);
		const name = ascii(bytes, at + 46, length), key = name.toLowerCase();
		const member = {
			name,
			central: at,
			method,
			crc: u32(bytes, at + 16),
			packed: u32(bytes, at + 20),
			size: u32(bytes, at + 24),
			local: u32(bytes, at + 42)
		};
		if (next > end || flags & 8257 || method !== STORED && method !== DEFLATED || !safe(name) || seen.has(key) || method === STORED && member.packed !== member.size) refuse();
		seen.add(key);
		expanded += member.size;
		if (expanded > MAX_EXPANDED) refuse("resource_limit");
		members.set(name, member);
		at = next;
	}
	if (at !== end) refuse();
	const order = [...members.values()].sort((a, b) => a.local - b.local);
	order.forEach((member, i) => {
		const { local } = member, limit = order[i + 1]?.local ?? start;
		if (local + 30 > limit || u32(bytes, local) !== 67324752 || i === 0 && local !== 0) refuse();
		const length = u16(bytes, local + 26);
		member.data = local + 30 + length + u16(bytes, local + 28);
		member.limit = limit;
		if (u16(bytes, local + 8) !== member.method || member.data + member.packed > limit || ascii(bytes, local + 30, length) !== member.name) refuse();
	});
	return {
		bytes,
		members,
		order,
		start,
		end
	};
}
function part(archive, name) {
	const member = archive.members.get(name);
	if (!member) return void 0;
	if (member.size > MAX_PART) refuse("resource_limit");
	const raw = archive.bytes.subarray(member.data, member.data + member.packed);
	let out = raw;
	if (member.method === DEFLATED) try {
		out = inflateSync(raw, { out: new Uint8Array(member.size) });
	} catch {
		refuse();
	}
	if (out.length !== member.size || crc32(out) !== member.crc) refuse();
	return out;
}
/** The same archive with other content in some parts. */
function replace(archive, parts) {
	const { bytes, order, start, end } = archive, chunks = [], tail = bytes.slice(start);
	let at = 0;
	for (const member of order) {
		const content = parts.get(member.name), central = member.central - start;
		put(tail, central + 42, 4, at);
		if (!content) chunks.push(bytes.subarray(member.local, member.limit));
		else {
			const head = bytes.slice(member.local, member.data);
			const packed = member.method === DEFLATED ? deflateSync(content, { level: 6 }) : content;
			const flags = u16(head, 6) & -9, crc = crc32(content);
			for (const [b, base] of [[head, 6], [tail, central + 8]]) {
				put(b, base, 2, flags);
				put(b, base + 8, 4, crc);
				put(b, base + 12, 4, packed.length);
				put(b, base + 16, 4, content.length);
			}
			chunks.push(head, packed);
		}
		at = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	}
	put(tail, end - start + 16, 4, at);
	const out = new Uint8Array(at + tail.length);
	let to = 0;
	for (const chunk of [...chunks, tail]) {
		out.set(chunk, to);
		to += chunk.length;
	}
	return out;
}
// src/xml.js
var NAME = "[^\\s/>=<\"'&!?]+";
var OPEN = new RegExp(`<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`, "y");
var CLOSE = new RegExp(`</(${NAME})\\s*>`, "y");
var ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "g");
var ENTITIES = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: "\"",
	apos: "'"
};
var MAX_DEPTH = 256;
function latin1(bytes) {
	const parts = [];
	for (let at = 0; at < bytes.length; at += 8192) parts.push(String.fromCharCode.apply(null, bytes.subarray(at, at + 8192)));
	return parts.join("");
}
function toBytes(content) {
	const bytes = new Uint8Array(content.length);
	for (let i = 0; i < content.length; i++) bytes[i] = content.charCodeAt(i);
	return bytes;
}
/** Strict UTF-8: overlong forms, surrogates and cut characters refuse the file. */
function utf8(raw) {
	if (/^[\0-\x7F]*$/.test(raw)) return raw;
	let out = "";
	for (let at = 0; at < raw.length;) {
		const lead = raw.charCodeAt(at++);
		if (lead < 128) {
			out += String.fromCharCode(lead);
			continue;
		}
		const extra = lead >= 194 && lead <= 223 ? 1 : lead >= 224 && lead <= 239 ? 2 : lead >= 240 && lead <= 244 ? 3 : refuse();
		let point = lead & 63 >> extra;
		for (let k = 0; k < extra; k++) {
			const next = raw.charCodeAt(at++);
			if (!(next >= 128 && next <= 191)) refuse();
			point = point << 6 | next & 63;
		}
		if (point < [
			0,
			128,
			2048,
			65536
		][extra] || point > 1114111 || point >= 55296 && point <= 57343) refuse();
		out += String.fromCodePoint(point);
	}
	return out;
}
/** UTF-8 of a text, one character per byte. */
function bytesOf(text) {
	let out = "";
	for (const character of text) {
		const point = character.codePointAt(0);
		if (point < 128) out += character;
		else if (point < 2048) out += String.fromCharCode(192 | point >> 6, 128 | point & 63);
		else if (point < 65536) out += String.fromCharCode(224 | point >> 12, 128 | point >> 6 & 63, 128 | point & 63);
		else out += String.fromCharCode(240 | point >> 18, 128 | point >> 12 & 63, 128 | point >> 6 & 63, 128 | point & 63);
	}
	return out;
}
var legal = (point) => point === 9 || point === 10 || point === 13 || point >= 32 && point <= 55295 || point >= 57344 && point <= 65533 || point >= 65536 && point <= 1114111;
var legalText = (text) => {
	for (const c of text) if (!legal(c.codePointAt(0))) return false;
	return true;
};
var expand = (raw) => raw.includes("&") ? raw.replace(/&(?:(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[a-z]+);)?/g, (_, body) => {
	if (!body) return refuse();
	if (body[0] !== "#") return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : refuse();
	const point = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
	return legal(point) ? String.fromCodePoint(point) : refuse();
}) : raw;
var escapeText = (text) => bytesOf(text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;"));
function attributes(raw) {
	const out = {};
	for (const [, name, double, single] of raw.matchAll(ATTRIBUTE)) {
		if (Object.hasOwn(out, name)) refuse();
		out[name] = utf8(expand(double ?? single));
	}
	return out;
}
/** `prefix:local` with the short name of the prefix's namespace. */
function resolve(name, scope) {
	const colon = name.indexOf(":"), prefix = colon < 0 ? "" : name.slice(0, colon);
	return `${Object.hasOwn(scope, prefix) ? scope[prefix] : prefix === "xml" ? "xml" : prefix === "" ? "?" : refuse()}:${name.slice(colon + 1)}`;
}
/** An attribute without a prefix has none here either. */
function attribute(element, wanted) {
	for (const [name, value] of Object.entries(attributes(element.raw))) if (!name.startsWith("xmlns") && (name.includes(":") ? resolve(name, element.scope) : name) === wanted) return value;
}
/**
* Walks the elements of `source`. `spaces` gives the short name of a namespace; an element of another
* one is called `?:local`. `enter(element, parent)` may return true to be told of the text inside.
* `enter` and `leave` may return a number instead: the place to go on at, over whole elements between.
* An element has `name`, `raw` (its attributes as written), `start`, `inner`, `close` and `end`.
*/
function scan(source, spaces, { enter, leave, text }) {
	let at = source.startsWith("ï»¿") ? 3 : 0, root = false;
	const stack = [];
	if (source.startsWith("<?xml", at)) {
		const end = source.indexOf("?>", at), encoding = /encoding\s*=\s*["']([^"']+)["']/.exec(source.slice(at, end));
		if (end < 0 || encoding && !/^(?:utf-8|us-ascii)$/i.test(encoding[1])) refuse();
		at = end + 2;
	}
	while (at < source.length) {
		const parent = stack[stack.length - 1];
		if (source.charCodeAt(at) !== 60) {
			const next = source.indexOf("<", at), end = next < 0 ? source.length : next;
			if (!parent) {
				if (/[^ \t\r\n]/.test(source.slice(at, end))) refuse();
			} else if (parent.wants) text(expand(utf8(source.slice(at, end)).replace(/\r\n?/g, "\n")), parent);
			at = end;
		} else if (source.charCodeAt(at + 1) === 47) {
			CLOSE.lastIndex = at;
			const match = CLOSE.exec(source);
			if (!match || !parent || parent.tag !== match[1]) refuse();
			stack.pop();
			parent.close = at;
			at = parent.end = CLOSE.lastIndex;
			at = leave(parent, stack[stack.length - 1]) ?? at;
		} else if (source.startsWith("<!--", at)) {
			const end = source.indexOf("-->", at + 4);
			if (end < 0) refuse();
			at = end + 3;
		} else if (source.startsWith("<![CDATA[", at)) {
			const end = source.indexOf("]]>", at);
			if (end < 0 || !parent) refuse();
			if (parent.wants) text(utf8(source.slice(at + 9, end)), parent);
			at = end + 3;
		} else if (source.startsWith("<?", at)) {
			const end = source.indexOf("?>", at);
			if (end < 0) refuse();
			at = end + 2;
		} else {
			OPEN.lastIndex = at;
			const match = OPEN.exec(source);
			if (!match || !parent && root || stack.length >= MAX_DEPTH) refuse();
			root = true;
			let scope = parent?.scope ?? {};
			if (match[2].includes("xmlns")) {
				scope = { ...scope };
				for (const [name, value] of Object.entries(attributes(match[2]))) if (name === "xmlns") scope[""] = spaces[value] ?? "?";
				else if (name.startsWith("xmlns:")) scope[name.slice(6)] = spaces[value] ?? "?";
			}
			const element = {
				tag: match[1],
				name: resolve(match[1], scope),
				raw: match[2],
				scope,
				start: at,
				inner: OPEN.lastIndex,
				wants: false
			};
			at = OPEN.lastIndex;
			const answer = enter(element, parent);
			element.wants = answer === true;
			if (match[3]) {
				element.close = element.end = at;
				element.empty = true;
				at = leave(element, parent) ?? at;
			} else {
				stack.push(element);
				if (typeof answer === "number") at = answer;
			}
		}
	}
	if (stack.length || !root) refuse();
}
// src/package.js
var SPACES$1 = {
	"http://schemas.openxmlformats.org/package/2006/content-types": "types",
	"http://schemas.openxmlformats.org/package/2006/relationships": "rels"
};
var MAIN = /^(?:http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006|http:\/\/purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/officeDocument$/;
function xmlPart(archive, name) {
	const bytes = part(archive, name);
	return bytes ? latin1(bytes) : refuse();
}
/** Every element of a small part, in order. */
var records = (archive, name) => {
	const out = [];
	scan(xmlPart(archive, name), SPACES$1, {
		enter: (element) => {
			out.push(element);
		},
		leave() {},
		text() {}
	});
	return out;
};
/** The archive, the name of its main part, and whether a signature would break with an edit. */
function openPackage(bytes, mainType) {
	const archive = open(bytes), names = [...archive.members.keys()];
	if (names.some((name) => /vbaproject|(?:^|\/)(?:activex|macrosheets)\//i.test(name))) refuse();
	const main = records(archive, "_rels/.rels").filter((entry) => entry.name === "rels:Relationship" && MAIN.test(attribute(entry, "Type")));
	if (main.length !== 1 || attribute(main[0], "TargetMode") === "External") refuse();
	const name = (attribute(main[0], "Target") ?? refuse()).replace(/^\//, "");
	const types = records(archive, "[Content_Types].xml");
	if (types.some((entry) => /macroenabled|vbaproject|activex|macrosheet/i.test(entry.raw))) refuse();
	const type = types.find((entry) => entry.name === "types:Override" && attribute(entry, "PartName")?.toLowerCase() === `/${name}`.toLowerCase());
	if (!type || attribute(type, "ContentType") !== mainType) refuse();
	return {
		archive,
		name,
		signed: names.some((entry) => /^_xmlsignatures\//i.test(entry))
	};
}
// src/pieces.js
/**
* Pieces in one formatting are one group, however often the program cut them. A mark between two pieces
* (a picture, the end of a comment) parts them, so no text has to cross it to stay with its neighbour.
*/
function groupsOf(pieces) {
	const groups = [];
	let at = 0;
	for (const piece of pieces) {
		const open = groups[groups.length - 1];
		if (open?.speaks && open.part === piece.part && (piece.style === open.style || piece.sign)) open.pieces.push(piece);
		else if (open && !open.speaks && open.part === piece.part && piece.style === open.style) open.pieces.push(piece);
		else groups.push({
			start: at,
			style: piece.style,
			part: piece.part,
			ranged: piece.ranged,
			speaks: false,
			pieces: [piece]
		});
		at += piece.text.length;
		const group = groups[groups.length - 1];
		group.speaks ||= /\S/.test(piece.text);
		group.end = at;
	}
	return groups;
}
var word = (character) => character !== void 0 && /[\p{L}\p{M}\p{N}\uD800-\uDFFF]/u.test(character);
/**
* Which part of a translation stands in which formatting. What is the same at the beginning and at the
* end keeps its own, in whole words. The rest takes the formatting most of the text it replaces has, and
* never that of a mere space or tab. With a comment on some of it, the comment then covers the new text.
*/
function share({ text: source, groups }, text) {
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
	const weight = /* @__PURE__ */ new Map();
	groups.forEach(({ style }, i) => weight.set(style, (weight.get(style) ?? 0) + Math.max(overlaps[i], 0)));
	const claim = (i) => [
		Math.max(Math.sign(overlaps[i]), 0),
		overlaps[i] > 0 ? weight.get(groups[i].style) : 0,
		overlaps[i] > 0 && groups[i].ranged ? 1 : 0,
		overlaps[i]
	];
	let taker = groups.findIndex((group) => group.speaks);
	groups.forEach((group, i) => {
		if (!group.speaks) return;
		const mine = claim(i), best = claim(taker), at = mine.findIndex((value, k) => value !== best[k]);
		if (at >= 0 && mine[at] > best[at]) taker = i;
	});
	let at = 0;
	return groups.map(({ end }, i) => {
		const start = at;
		at = i === groups.length - 1 ? text.length : i < taker ? Math.min(end, from) : Math.max(end, to) + moved;
		return [start, at];
	});
}
/** The places an edit touches: a group whose text changes is written into its first piece. */
var changesOf = ({ unit, text, slices }, render) => unit.groups.flatMap((group, i) => {
	const next = text.slice(...slices[i]);
	if (next === unit.text.slice(group.start, group.end)) return [];
	return group.pieces.map(({ start, end, tag, run }, k) => k || !next ? {
		start: run?.start ?? start,
		end: run?.end ?? end,
		text: ""
	} : {
		start,
		end,
		text: render(next, tag)
	});
});
/** `source` between `from` and `to` with those places written anew. */
function splice(source, changes, from = 0, to = source.length) {
	const parts = [];
	let at = from;
	for (const change of [...changes].sort((a, b) => a.start - b.start)) {
		parts.push(source.slice(at, change.start), change.text);
		at = change.end;
	}
	return parts.join("") + source.slice(at, to);
}
var prefixOf = (tag) => tag.includes(":") ? tag.slice(0, tag.indexOf(":") + 1) : "";
// ../pdf/src/bytes.js
var ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var DIGIT = (/* @__PURE__ */ new Uint8Array(128)).fill(255);
for (let i = 0; i < 64; i++) DIGIT[ALPHABET.charCodeAt(i)] = i;
function decode(value) {
	if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
	const pad = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0, end = value.length - pad;
	const bytes = new Uint8Array(value.length / 4 * 3 - pad), digit = DIGIT, whole = end - end % 4;
	let at = 0;
	for (let i = 0; i < whole; i += 4) {
		const four = digit[value.charCodeAt(i)] << 18 | digit[value.charCodeAt(i + 1)] << 12 | digit[value.charCodeAt(i + 2)] << 6 | digit[value.charCodeAt(i + 3)];
		bytes[at++] = four >> 16;
		bytes[at++] = four >> 8;
		bytes[at++] = four;
	}
	if (whole < end) {
		const last = digit[value.charCodeAt(whole)] << 18 | digit[value.charCodeAt(whole + 1)] << 12 | (whole + 2 < end ? digit[value.charCodeAt(whole + 2)] << 6 : 0);
		bytes[at++] = last >> 16;
		if (whole + 2 < end) bytes[at++] = last >> 8;
	}
	return bytes;
}
function encode(bytes) {
	if (bytes.toBase64) return bytes.toBase64();
	const parts = [];
	for (let start = 0; start < bytes.length; start += 24576) {
		let part = "";
		for (let i = start; i < Math.min(start + 24576, bytes.length); i += 3) {
			const left = bytes.length - i, three = bytes[i] << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0);
			part += ALPHABET[three >> 18] + ALPHABET[three >> 12 & 63] + (left > 1 ? ALPHABET[three >> 6 & 63] : "=") + (left > 2 ? ALPHABET[three & 63] : "=");
		}
		parts.push(part);
	}
	return parts.join("");
}
var K = [];
var START = [];
for (let n = 2; K.length < 64; n++) {
	let prime = true;
	for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
	if (!prime) continue;
	const part = (root) => Math.floor((root - Math.floor(root)) * 4294967296) | 0;
	if (START.length < 8) START.push(part(Math.sqrt(n)));
	K.push(part(Math.cbrt(n)));
}
function sha256(bytes) {
	const k = Int32Array.from(K), h = Int32Array.from(START), w = /* @__PURE__ */ new Int32Array(64);
	const full = bytes.length - bytes.length % 64, tail = new Uint8Array(bytes.length % 64 < 56 ? 64 : 128);
	tail.set(bytes.subarray(full));
	tail[bytes.length % 64] = 128;
	const bits = new DataView(tail.buffer);
	bits.setUint32(tail.length - 8, Math.floor(bytes.length / 536870912));
	bits.setUint32(tail.length - 4, bytes.length * 8 >>> 0);
	let h0 = h[0], h1 = h[1], h2 = h[2], h3 = h[3], h4 = h[4], h5 = h[5], h6 = h[6], h7 = h[7];
	for (const [data, end] of [[bytes, full], [tail, tail.length]]) for (let at = 0; at < end;) {
		let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, l = h7;
		for (let i = 0; i < 64; i++) {
			let word;
			if (i < 16) {
				word = data[at] << 24 | data[at + 1] << 16 | data[at + 2] << 8 | data[at + 3];
				at += 4;
			} else {
				const x = w[i - 15], y = w[i - 2];
				word = w[i - 16] + w[i - 7] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10) | 0;
			}
			w[i] = word;
			const s = l + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (g ^ e & (f ^ g)) + k[i] + word | 0;
			const t = s + ((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b | c & (a | b)) | 0;
			l = g;
			g = f;
			f = e;
			e = d + s | 0;
			d = c;
			c = b;
			b = a;
			a = t;
		}
		h0 = h0 + a | 0;
		h1 = h1 + b | 0;
		h2 = h2 + c | 0;
		h3 = h3 + d | 0;
		h4 = h4 + e | 0;
		h5 = h5 + f | 0;
		h6 = h6 + g | 0;
		h7 = h7 + l | 0;
	}
	return [
		h0,
		h1,
		h2,
		h3,
		h4,
		h5,
		h6,
		h7
	].map((part) => (part >>> 0).toString(16).padStart(8, "0")).join("");
}
// src/host.js
var MAX_UNITS = 4096;
var file = ({ data }) => data?.encoding === "base64" ? decode(data.bytes_base64) : refuse("invalid_input");
var textOf = (markup) => markup.map((token) => token.text ?? token.label).join("");
var codes = (markup) => JSON.stringify(markup?.map((token) => [
	token.kind,
	token.id,
	token.text ?? token.label
]));
/** The codes of a text say more than its runs could. */
var runsOf = (unit) => unit.markup ? [{
	start: 0,
	end: unit.shown.length,
	kind: "editable"
}] : unit.locked ? [{
	start: 0,
	end: unit.text.length,
	kind: "protected"
}] : unit.groups.map(({ start, end }) => ({
	start,
	end,
	kind: "editable"
}));
function plugin({ mediaType, read, write }) {
	const importFile = (request) => {
		if (request.target !== "document-paged") refuse("invalid_input");
		const bytes = file(request.file), { units } = read(bytes);
		if (!units.length) refuse("empty_input");
		if (units.length > MAX_UNITS) refuse("resource_limit");
		return {
			target: "document-paged",
			track: {
				sourceLanguage: request.sourceLanguage,
				sourceSha256: sha256(bytes),
				units: units.map((unit) => ({
					id: unit.id,
					source: unit.shown ?? unit.text,
					anchor: {
						story: unit.id,
						runs: runsOf(unit)
					},
					...unit.markup && { markup: unit.markup }
				}))
			}
		};
	};
	const exportFile = ({ artifact, language, write: job }) => {
		if (artifact?.target !== "document-paged") refuse("invalid_input");
		const bytes = file(job.original), document = read(bytes);
		const units = new Map(document.units.map((unit) => [unit.id, unit]));
		const known = new Map(artifact.track.units.map((unit) => [unit.id, unit]));
		const edits = [], ranges = [];
		job.translations.forEach(({ id, text, markup }, item) => {
			const unit = units.get(id), stored = known.get(id);
			if (!(unit && stored && (stored.markup ? stored.source === unit.shown && codes(stored.markup) === codes(unit.markup) : stored.source === unit.text))) refuse("unsupported_version", { item });
			if (markup?.length) {
				if (!stored.markup) refuse("unsupported_input", { item });
				if (codes(markup) !== codes(unit.markup)) edits.push({
					unit,
					text: textOf(markup),
					markup,
					item
				});
				ranges.push({
					id,
					story: id,
					run: 0,
					start: 0,
					end: textOf(markup).length
				});
				return;
			}
			if (stored.markup?.some((token) => token.kind === "code" && text.includes(token.label))) refuse("unsupported_input", { item });
			if (unit.locked && (stored.markup || text !== unit.text)) refuse("unsupported_input", { item });
			const slices = unit.locked ? [[0, text.length]] : share(unit, text);
			if (text !== unit.text) edits.push({
				unit,
				text,
				slices,
				item
			});
			const used = slices.map(([start, end], run) => ({
				id,
				story: id,
				run,
				start,
				end
			})).filter(({ start, end }) => end > start);
			ranges.push(...stored.markup ? [{
				id,
				story: id,
				run: 0,
				start: 0,
				end: text.length
			}] : used.length ? used : [{
				id,
				story: id,
				run: 0,
				start: 0,
				end: 0
			}]);
		});
		const output = edits.length ? write(document, edits, language ?? "") : bytes;
		return {
			revision: job.revision,
			sourceSha256: artifact.track.sourceSha256,
			file: {
				filename: job.original.filename,
				mediaType,
				data: {
					encoding: "base64",
					bytes_base64: encode(output)
				}
			},
			ranges
		};
	};
	return async function run(request) {
		try {
			return {
				status: "ok",
				artifact: request?.write ? exportFile(request) : importFile(request)
			};
		} catch (error) {
			if (error instanceof Refusal) return {
				status: "error",
				error: {
					code: error.code,
					...error.location ? { location: error.location } : {}
				}
			};
			throw error;
		}
	};
}
// src/docx.js
var MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
var SPACES = {
	"http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w",
	"http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
	"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing": "wp",
	"http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing": "wp"
};
var set = (names) => new Set(names.split(" ").map((name) => `w:${name}`));
var BLOCKS = set("tbl tr tc sdt sdtContent customXml");
var INLINE = set("hyperlink smartTag customXml dir bdo sdt sdtContent");
/** Text may not leave or enter one of these. */
var HOLDS = set("hyperlink dir bdo sdt");
var TRACKED = set("ins moveTo");
var GONE = set("del moveFrom");
/** Where something begins or ends that lies around words. */
var RANGES = {
	"w:bookmarkStart": 1,
	"w:bookmarkEnd": -1,
	"w:commentRangeStart": 1,
	"w:commentRangeEnd": -1,
	"w:permStart": 1,
	"w:permEnd": -1
};
/** Marks without a width: they stay where they stand. */
var NEUTRAL = set("proofErr moveFromRangeStart moveFromRangeEnd moveToRangeStart moveToRangeEnd customXmlInsRangeStart customXmlInsRangeEnd customXmlDelRangeStart customXmlDelRangeEnd customXmlMoveFromRangeStart customXmlMoveFromRangeEnd customXmlMoveToRangeStart customXmlMoveToRangeEnd lastRenderedPageBreak commentReference delText delInstrText");
var CHARACTERS = {
	"w:tab": "	",
	"w:br": "\n",
	"w:cr": "\n",
	"w:noBreakHyphen": "‑",
	"w:softHyphen": "­"
};
/** What only steers the spelling check, or how the text looked before a tracked change. */
var SILENT = set("lang noProof rPrChange");
var off = (value) => value === "0" || value === "false" || value === "off";
/** What a thing between the words is called. */
var THINGS = {
	"w:commentRangeStart": "comment",
	"w:commentRangeEnd": "/comment",
	"w:bookmarkStart": "bookmark",
	"w:bookmarkEnd": "/bookmark",
	"w:drawing": "image",
	"w:pict": "image",
	"w:object": "object",
	"w:footnoteReference": "footnote",
	"w:endnoteReference": "endnote",
	"w:sym": "symbol",
	"w:commentReference": "comment/",
	"w:br": "break"
};
/** Containers a paragraph is not written anew with. */
var FIRM = set("smartTag customXml dir bdo sdt ins moveTo del moveFrom");
/** A field whose words are the document's own: a code would hide them. */
var LINKS = /(?:^|\s)HYPERLINK\b/i;
function paragraph(id, all, locked) {
	const pieces = [];
	for (const piece of all) if (piece.range === -1 && pieces.at(-1)?.range === 1) pieces.pop();
	else pieces.push(piece);
	let part = 0, depth = 0;
	for (const piece of pieces) if (piece.text === void 0) {
		part++;
		depth = Math.max(depth + (piece.range ?? 0), 0);
	} else Object.assign(piece, {
		part,
		ranged: depth > 0
	});
	const words = pieces.filter((piece) => piece.text !== void 0 && piece.text !== "");
	const text = words.map((piece) => piece.text).join("");
	if (!/[^\s\u00AD]/.test(text)) return void 0;
	const speaks = (piece) => piece.text !== void 0 && /\S/.test(piece.text);
	const first = pieces.findIndex(speaks), last = pieces.findLastIndex(speaks);
	if (pieces.some((piece, i) => piece.object && i > first && i < last) || words.some((piece) => piece.hold !== words[0].hold)) locked = true;
	const names = [], ends = new Map(pieces.flatMap((piece, i) => piece.closes === void 0 ? [] : [[piece.closes, i]]));
	pieces.forEach((piece, i) => {
		const until = ends.get(piece.closing) ?? pieces.length;
		if (piece.name !== void 0 && first < until && last > i && (first < i || last > until)) names.push(piece.name);
	});
	return {
		id,
		text,
		locked,
		names,
		groups: groupsOf(words)
	};
}
/** What the reader noted down in a paragraph, as text the codes can be made of. */
function flowOf(source, notes) {
	const sideOf = ({ name, raw, scope }) => {
		const key = Object.hasOwn(RANGES, name) && `${name.replace(/(?:Start|End)$/, "")} ${attribute({
			raw,
			scope
		}, "w:id")}`;
		return key ? {
			key,
			[RANGES[name] > 0 ? "opens" : "closes"]: key
		} : {};
	};
	const whole = ({ element, run }) => {
		const raw = source.slice(element.start, element.end);
		return run ? `${source.slice(run.element.start, run.element.inner)}${run.format}${raw}</${run.element.tag}>` : raw;
	};
	return notes.map((note) => {
		if (note.text !== void 0) return {
			text: note.text,
			style: note.run.style,
			properties: note.run.properties,
			format: note.run.format,
			tag: note.tag,
			open: source.slice(note.run.element.start, note.run.element.inner),
			close: `</${note.run.element.tag}>`
		};
		if (note.link) return { link: source.slice(note.link.start, note.link.inner) };
		if (note.shut) return {
			shut: source.slice(note.shut.close, note.shut.end),
			whole: source.slice(note.shut.start, note.shut.end)
		};
		if (note.field) return {
			parts: note.field.map(whole),
			label: "field",
			torn: !balanced(note.field.map(({ element }) => sideOf(element)))
		};
		const { name } = note.element;
		return {
			parts: [whole(note)],
			label: note.hidden ? "hidden" : THINGS[name] ?? "object",
			...sideOf(note.element),
			...name === "w:commentReference" && { signs: `w:commentRange ${attribute(note.element, "w:id")}` },
			...name === "w:bookmarkStart" && { name: attribute(note.element, "w:name") }
		};
	});
}
function read(bytes) {
	const { archive, name, signed } = openPackage(bytes, `${MEDIA_TYPE}.main+xml`), source = xmlPart(archive, name);
	return {
		archive,
		name,
		source,
		signed,
		units: paragraphs(source, signed)
	};
}
function paragraphs(source, signed) {
	const units = [];
	let count = 0, open = null, run = null, fields = 0, instructions = "";
	/** Notes what stands next in the paragraph. All of a field is one thing. */
	const note = (what) => {
		if (open.mute) {
			if (what.link || Object.hasOwn(RANGES, what.element?.name ?? "")) open.firm = true;
			return;
		}
		if (open.field) {
			if (what.element) open.field.push(what);
			else open.firm = true;
		} else open.notes.push(what);
	};
	const object = (element) => {
		const piece = { object: true };
		element.object = piece;
		open.pieces.push(piece);
		return "object";
	};
	/** What an element is, seen from its parent. */
	const place = (element, parent) => {
		const { name: kind } = element;
		switch (parent?.role) {
			case void 0: return kind === "w:document" ? "document" : refuse();
			case "document": return kind === "w:body" ? "blocks" : "skip";
			case "blocks":
				if (kind === "w:p") {
					open = {
						id: `p${++count}`,
						element,
						pieces: [],
						notes: [],
						runs: /* @__PURE__ */ new Set(),
						locked: signed || parent.bound || fields > 0
					};
					open.firm = open.locked;
					return "paragraph";
				}
				if (kind === "w:sdtPr") return "control";
				return BLOCKS.has(kind) ? "blocks" : "skip";
			case "control":
				if (kind.endsWith(":dataBinding")) {
					if (open) open.locked = open.firm = true;
					else element.control.bound = true;
				}
				return "control";
			case "paragraph":
				if (kind === "w:r") {
					run = {
						element,
						style: "",
						format: "",
						properties: [],
						hidden: false,
						silent: [],
						children: []
					};
					return "run";
				}
				if (kind === "w:pPr") {
					open.head = element;
					return "format";
				}
				if (kind === "w:sdtPr") return "control";
				if (FIRM.has(kind)) open.firm = true;
				if (kind === "w:hyperlink") {
					if (element.within) open.firm = true;
					note({ link: element });
				}
				if (kind === "w:fldSimple") {
					const command = attribute(element, "w:instr") ?? "";
					instructions += ` ${command} `;
					if (LINKS.test(command)) open.firm = true;
					note({ field: [{ element }] });
					open.mute ??= element;
				}
				if (kind === "w:fldSimple" || TRACKED.has(kind)) {
					open.locked = true;
					return "paragraph";
				}
				if (GONE.has(kind)) {
					open.locked = true;
					return "skip";
				}
				if (INLINE.has(kind)) return "paragraph";
				if (kind !== "w:proofErr") note({ element });
				if (Object.hasOwn(RANGES, kind)) {
					const key = attribute(element, "w:id");
					open.pieces.push({
						range: RANGES[kind],
						...kind === "w:bookmarkStart" && {
							name: attribute(element, "w:name") ?? "",
							closing: key
						},
						...kind === "w:bookmarkEnd" && { closes: key }
					});
					return "skip";
				}
				return NEUTRAL.has(kind) ? "skip" : object(element);
			case "format":
				if (GONE.has(kind)) open.locked = open.firm = true;
				return "format";
			case "style":
				run.sheet = parent;
				run.children.push(element);
				if (kind === "w:vanish" && !off(attribute(element, "w:val"))) run.hidden = true;
				if (kind === "w:rPrChange") open.firm = true;
				if (SILENT.has(kind)) run.silent.push(element);
				else run.properties.push(`${kind === "w:vertAlign" ? attribute(element, "w:val") : kind.slice(2)} ${element.raw}`);
				return "skip";
			case "run": {
				if (kind === "w:rPr") {
					run.sheet = element;
					return "style";
				}
				if (kind === "w:t") return "text";
				if (kind === "w:instrText") {
					note({
						element,
						run
					});
					return "instruction";
				}
				if (kind === "w:fldChar") {
					const step = attribute(element, "w:fldCharType");
					if (step === "begin") {
						if (!fields++ && !open.mute) {
							open.field = [];
							open.command = "";
							open.fieldIn = element.within;
						}
					}
					note({
						element,
						run
					});
					if (step === "end") {
						if (--fields < 0) refuse();
						if (!fields && !open.mute) {
							if (!open.field || LINKS.test(open.command) || open.fieldIn !== element.within) open.firm = true;
							else open.notes.push({ field: open.field });
							open.field = null;
						}
					}
					open.locked = true;
					return "skip";
				}
				const breaks = kind === "w:br" ? attribute(element, "w:type") ?? "textWrapping" : "textWrapping";
				const clears = kind === "w:br" && attribute(element, "w:clear") !== void 0;
				if (Object.hasOwn(CHARACTERS, kind) && breaks === "textWrapping" && !clears) return "sign";
				if (kind !== "w:lastRenderedPageBreak") note({
					element,
					run
				});
				return NEUTRAL.has(kind) ? "skip" : object(element);
			}
			case "object":
				element.object = parent.object;
				if (parent.object.object && kind === "wp:anchor") parent.object.object = false;
				return kind === "wp:anchor" || kind === "wp:inline" ? "skip" : "object";
			default: return "skip";
		}
	};
	const add = (element, text, sign) => {
		if (run.hidden || open.field) note({
			element,
			run,
			hidden: run.hidden
		});
		else if (text) note({
			text,
			run,
			tag: element.tag
		});
		if (!run.hidden && !open.field && !open.mute && !sign && /\S/.test(text)) open.runs.add(run);
		if (!run.hidden) open.pieces.push({
			text,
			sign,
			style: run.style,
			hold: element.hold,
			start: element.start,
			end: element.end,
			tag: element.tag
		});
	};
	scan(source, SPACES, {
		enter(element, parent) {
			element.control = parent?.name === "w:sdt" ? parent : parent?.control;
			element.hold = HOLDS.has(element.name) ? element.start : parent?.hold;
			element.bound = parent?.bound;
			element.within = parent?.name === "w:hyperlink" ? parent : parent?.within;
			element.role = place(element, parent);
			element.text = "";
			return element.role === "text" || element.role === "instruction";
		},
		text(value, element) {
			element.text += value;
		},
		leave(element) {
			const { role } = element;
			if (role === "style") {
				const silent = run.silent.map(({ start, end }) => ({
					start,
					end,
					text: ""
				}));
				run.format = source.slice(element.start, element.end);
				run.style = splice(source, silent, element.inner, element.close).replace(/\s(?:[^\s/>:=]+:)?hint="[^"]*"/g, "");
			} else if (role === "instruction") {
				instructions += element.text;
				open.command += element.text;
			} else if (role === "text") {
				const kept = attribute(element, "xml:space") === "preserve" ? element.text : element.text.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
				add(element, kept.replace(/[\t\n\r]/g, " "), false);
			} else if (role === "sign") add(element, CHARACTERS[element.name], true);
			else if (role === "paragraph" && element.name === "w:hyperlink") note({ shut: element });
			else if (role === "paragraph" && element === open.mute) open.mute = void 0;
			else if (role === "paragraph" && element.name === "w:p") {
				const unit = paragraph(open.id, open.pieces, open.locked), { head } = open;
				const flow = unit && !open.firm && !open.field ? flowOf(source, open.notes) : void 0;
				const codes = flow && !flow.some((event) => event.torn) ? codesOf(flow) : void 0;
				if (codes) Object.assign(unit, {
					codes: {
						...codes,
						start: head?.end ?? element.inner,
						end: element.close
					},
					markup: codes.markup,
					shown: textOf(codes.markup)
				});
				if (unit) units.push(Object.assign(unit, { runs: open.runs }));
				open = null;
			}
		}
	});
	const named = new Set(instructions.split(/[\s"]+/));
	for (const unit of units) unit.locked ||= unit.names.some((name) => named.has(name));
	return units;
}
/** Plain text as Word writes it: breaks, tabs and hyphens are elements of their own. */
function render(text, tag) {
	const prefix = prefixOf(tag);
	return text.split(/(\r\n?|[\n\t\u2011\u00AD])/).map((part) => {
		if (part === "") return "";
		const sign = part[0] === "\r" ? "br" : {
			"\n": "br",
			"	": "tab",
			"‑": "noBreakHyphen",
			"­": "softHyphen"
		}[part];
		return sign ? `<${prefix}${sign}/>` : `<${prefix}t xml:space="preserve">${escapeText(part)}</${prefix}t>`;
	}).join("");
}
/** Which attribute of Word's names the language of this one's letters. */
var EAST = /^(?:zh|ja|ko)(?:-|$)/i;
var COMPLEX = /^(?:ar|he|fa|ur|yi|ps|sd|ug|dv|ckb|syr|th|lo|km|my|bo|dz|hi|mr|ne|sa|kok|bn|as|or|pa|gu|ta|te|kn|ml|si)(?:-|$)/i;
var nameOf = (language) => EAST.test(language) ? "eastAsia" : COMPLEX.test(language) ? "bidi" : "val";
/** What Word wants behind the language of a run. Anything of another vocabulary comes later still. */
var LATER = set("eastAsianLayout specVanish oMath rPrChange");
/** The one change that lets a run name the language of its new words. */
function speaking(source, { element, sheet, children }, language) {
	const prefix = prefixOf(element.tag), what = nameOf(language), attributed = `${prefix}${what}="${language}"`;
	const mark = `<${prefix}lang ${attributed}/>`;
	if (!sheet) return {
		start: element.inner,
		end: element.inner,
		text: `<${prefix}rPr>${mark}</${prefix}rPr>`
	};
	if (sheet.empty) return {
		start: sheet.start,
		end: sheet.end,
		text: `<${sheet.tag}>${mark}</${sheet.tag}>`
	};
	const own = children.find((child) => child.name === "w:lang");
	if (!own) {
		const at = children.find((child) => LATER.has(child.name) || !child.name.startsWith("w:"))?.start ?? sheet.close;
		return {
			start: at,
			end: at,
			text: mark
		};
	}
	const tag = source.slice(own.start, own.inner), old = new RegExp(`(\\s)(?:[^\\s=:]+:)?${what}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
	return {
		start: own.start,
		end: own.inner,
		text: old.test(tag) ? tag.replace(old, `$1${attributed}`) : tag.replace(/\s*\/?>$/, (end) => ` ${attributed}${end.trim()}`)
	};
}
function write({ archive, name, source, signed }, edits, language) {
	const written = splice(source, edits.flatMap((edit) => {
		if (!legalText(edit.text)) refuse("invalid_input", { item: edit.item });
		if (!edit.markup) return changesOf(edit, render);
		const { codes } = edit.unit, text = compose(codes, edit.markup, render);
		return [{
			start: codes.start,
			end: codes.end,
			text: text ?? refuse("unsupported_input", { item: edit.item })
		}];
	})), edited = new Set(edits.map((edit) => edit.unit.id));
	const spoken = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(language) ? paragraphs(written, signed).filter((unit) => edited.has(unit.id)).flatMap((unit) => [...unit.runs].map((run) => speaking(written, run, language))) : [];
	return replace(archive, /* @__PURE__ */ new Map([[name, toBytes(splice(written, spoken))]]));
}
var docx_default = plugin({
	mediaType: MEDIA_TYPE,
	read,
	write
});
export { docx_default as default };
