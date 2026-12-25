// What Word and Excel files share: an archive whose first relationship names the main part.
import { open, part } from './zip.js';
import { attribute, latin1, scan } from './xml.js';
import { refuse } from './refusal.js';

const SPACES = {
  'http://schemas.openxmlformats.org/package/2006/content-types': 'types',
  'http://schemas.openxmlformats.org/package/2006/relationships': 'rels',
};
const MAIN = /^(?:http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006|http:\/\/purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/officeDocument$/;

export function xmlPart(archive, name) {
  const bytes = part(archive, name);
  return bytes ? latin1(bytes) : refuse();
}
/** Every element of a small part, in order. */
export const records = (archive, name) => {
  const out = [];
  scan(xmlPart(archive, name), SPACES, { enter: (element) => { out.push(element); }, leave() {}, text() {} });
  return out;
};

/** What a part points to inside the archive, by relationship id. */
export function links(archive, name) {
  const cut = name.lastIndexOf('/') + 1, folder = name.slice(0, cut), path = `${folder}_rels/${name.slice(cut)}.rels`;
  if (!archive.members.has(path)) return [];
  return records(archive, path).filter((entry) => entry.name === 'rels:Relationship' && attribute(entry, 'TargetMode') !== 'External').map((entry) => {
    const target = attribute(entry, 'Target') ?? refuse(), steps = target.startsWith('/') ? [] : folder.split('/').slice(0, -1);
    for (const step of target.replace(/^\//, '').split('/')) {
      if (step === '..') { if (!steps.length) refuse(); steps.pop(); } else if (step !== '.') steps.push(step);
    }
    return { id: attribute(entry, 'Id'), type: attribute(entry, 'Type')?.split('/').pop(), name: steps.join('/') };
  });
}

/** The archive, the name of its main part, and whether a signature would break with an edit. */
export function openPackage(bytes, mainType) {
  const archive = open(bytes), names = [...archive.members.keys()];
  // Macros and controls run code. They are refused, never carried into a file this package wrote.
  if (names.some((name) => /vbaproject|(?:^|\/)(?:activex|macrosheets)\//i.test(name))) refuse();
  const main = records(archive, '_rels/.rels').filter((entry) => entry.name === 'rels:Relationship' && MAIN.test(attribute(entry, 'Type')));
  if (main.length !== 1 || attribute(main[0], 'TargetMode') === 'External') refuse();
  const name = (attribute(main[0], 'Target') ?? refuse()).replace(/^\//, '');
  const types = records(archive, '[Content_Types].xml');
  if (types.some((entry) => /macroenabled|vbaproject|activex|macrosheet/i.test(entry.raw))) refuse();
  const type = types.find((entry) => entry.name === 'types:Override' && attribute(entry, 'PartName')?.toLowerCase() === `/${name}`.toLowerCase());
  if (!type || attribute(type, 'ContentType') !== mainType) refuse();
  return { archive, name, signed: names.some((entry) => /^_xmlsignatures\//i.test(entry)) };
}
