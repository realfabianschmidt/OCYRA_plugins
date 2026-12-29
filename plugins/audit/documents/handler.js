// What a program can tell of an accessibility standard, and what is left to a person. No statement of conformity.
const PROFILE = {
  profileId: 'wcag-pdfua', profileName: 'WCAG 2.1 AA and PDF/UA-1', profileVersion: '1.0.0',
  standardsReference: 'WCAG 2.1, level AA; ISO 14289-1 (PDF/UA-1)',
};
const RULES = {
  text: 'A screen reader reads the translation, not the original text underneath (WCAG 1.3.1)',
  structure: 'Headings, lists and tables are marked as what they are (WCAG 1.3.1)',
  order: 'The reading order makes sense (WCAG 1.3.2)',
  title: 'The document has a title that says what it is about (WCAG 2.4.2)',
  shown: 'The window shows the title and not the file name (PDF/UA-1, 7.1)',
  language: 'The file names the language it is written in (WCAG 3.1.1)',
  parts: 'Parts in another language are marked as such; nothing was left untranslated by mistake (WCAG 3.1.2)',
  pictures: 'Pictures are described in words, in the language of the document (WCAG 1.1.1)',
  contrast: 'Text stands out clearly from its background (WCAG 1.4.3)',
  headings: 'Headings and labels say what follows (WCAG 2.4.6)',
  links: 'Links say where they lead (WCAG 2.4.4)',
  outline: 'There are bookmarks or headings to jump to',
};
// From here on both packages of this kind are the same.
const LIMITLESS = 100000; // Neither standard limits reading speed or line length.
const primary = (tag) => tag.toLowerCase().split('-')[0];
// A question nobody can answer from the file is one for a person, never a pass.
const known = (value, answer) => (value === null || value === undefined ? 'manual' : answer(value));
const SOUND = /\[[^\]]+\]|\([^)]+\)|[\u266A\u266B]/u;

const DOCUMENT = {
  // Headers, picture texts and the like can still be in the old language.
  text: () => 'manual',
  title: (d) => known(d.titled, (titled) => (titled ? 'manual' : 'fail')),
  // Without a title there is none to show.
  shown: (d) => known(d.titleShown, (shown) => (shown && d.titled !== false ? 'pass' : 'fail')),
  // The facts are those of the original; an exported translation may name its own language.
  language: (d, locale) => known(d.language, (tag) => (tag && primary(tag) === primary(locale) ? 'pass' : 'manual')),
  // Marks can be there and wrong, and a title or a description can say nothing.
  structure: (d) => known(d.tagged, (tagged) => (tagged ? 'manual' : 'fail')),
  outline: (d) => known(d.outline, (outline) => (outline ? 'pass' : 'warn')),
  pictures: (d) => known(d.picturesWithoutText, (without) => (without > 0 ? 'fail' : 'manual')),
};

function judge(facts) {
  const issues = [];
  const status = {};
  if (facts.scope === 'subtitle-segments') {
    const { segments, hasVideo } = facts;
    for (const { id, text } of segments) if (!text.trim()) issues.push({ itemId: id, ruleId: 'captions', status: 'fail' });
    status.captions = issues.length || !segments.length ? 'fail' : 'manual';
    status.sounds = segments.some(({ text }) => SOUND.test(text)) ? 'manual' : 'warn';
    status.description = status.flashes = hasVideo ? 'manual' : 'na';
    status.player = 'manual';
  } else {
    const { units, locale, document = {} } = facts;
    for (const [rule, answer] of Object.entries(DOCUMENT)) status[rule] = answer(document ?? {}, locale);
    for (const { id, hasTarget } of units) if (!hasTarget) issues.push({ itemId: id, ruleId: 'parts', status: 'warn' });
    status.parts = issues.length ? 'warn' : 'manual';
    for (const rule of ['order', 'headings', 'contrast', 'links']) status[rule] = 'manual';
  }
  return { issues, status };
}

export default async function run({ requestKind, profileId, facts }) {
  if (profileId !== PROFILE.profileId) return { status: 'error', error: { code: 'unsupported_input' } };
  if (requestKind === 'resolve-policy') {
    const policy = {
      ...PROFILE, maxCharsPerSecond: LIMITLESS, maxLineLength: LIMITLESS, maxLines: LIMITLESS,
      checklist: Object.entries(RULES).map(([id, title]) => ({ id, title, appliesToVideo: id === 'description' || id === 'flashes' })),
    };
    return { status: 'ok', artifact: { artifactType: 'PolicyConstraintsArtifact', policy } };
  }
  if (!['subtitle-segments', 'localization-units'].includes(facts.scope)) return { status: 'error', error: { code: 'unsupported_input' } };
  const { issues, status } = judge(facts);
  const own = issues.filter(({ ruleId }) => Object.hasOwn(RULES, ruleId));
  const report = {
    profileId, scope: facts.scope, totalItems: (facts.segments ?? facts.units).length, failCount: own.length,
    checklist: Object.keys(RULES).map((id) => ({ id, status: status[id] ?? 'na' })), issues: own,
  };
  return { status: 'ok', artifact: { artifactType: 'AuditReportArtifact', report } };
}
