// What a program can tell of an accessibility standard, and what is left to a person. No statement of conformity.
const PROFILE = {
  profileId: 'en-301549-content', profileName: 'European Accessibility Act (EN 301 549)', profileVersion: '1.0.0',
  standardsReference: 'EN 301 549 V3.2.1 (2021-03), clauses 7 and 10',
};
const RULES = {
  captions: 'Everything that is said is in the subtitles (EN 301 549, 10.1.2.2)',
  sounds: 'Subtitles also say who speaks and which sounds matter (EN 301 549, 10.1.2.2)',
  description: 'An audio description says what can only be seen (EN 301 549, 10.1.2.5)',
  flashes: 'Nothing flashes more than three times a second (EN 301 549, 10.2.3.1)',
  player: 'The player shows subtitles in time, and viewers can adapt them (EN 301 549, 7.1)',
  text: 'A screen reader reads the translation, not the original text underneath (EN 301 549, 10.1.3.1)',
  structure: 'Headings, lists and tables are marked as what they are (EN 301 549, 10.1.3.1)',
  order: 'The reading order makes sense (EN 301 549, 10.1.3.2)',
  title: 'The document has a title that says what it is about (EN 301 549, 10.2.4.2)',
  language: 'The file names the language it is written in (EN 301 549, 10.3.1.1)',
  parts: 'Parts in another language are marked as such; nothing was left untranslated by mistake (EN 301 549, 10.3.1.2)',
  pictures: 'Pictures are described in words, in the language of the document (EN 301 549, 10.1.1.1)',
  contrast: 'Text stands out clearly from its background (EN 301 549, 10.1.4.3)',
  headings: 'Headings and labels say what follows (EN 301 549, 10.2.4.6)',
  links: 'Links say where they lead (EN 301 549, 10.2.4.4)',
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
