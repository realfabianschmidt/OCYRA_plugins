// Reads a PDF once, the same way for import and export, so the units of both are the same.
import './shims.js';
import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFStream } from 'pdf-lib';
import { walk } from './page.js';
import { pageUnits } from './units.js';

globalThis.pdfjsWorker = { WorkerMessageHandler };

export class Refusal extends Error {
  constructor(code, location) { super(code); this.code = code; this.location = location; }
}

const name = (dict, key) => { const value = dict?.lookup?.(PDFName.of(key)); return value instanceof PDFName ? value.decodeText() : ''; };
const dict = (from, key) => { const value = from?.lookup?.(PDFName.of(key)); return value instanceof PDFDict ? value : undefined; };

// Whether anything in the file runs a script, starts a program or sends data. A link may stay.
const ACTS = ['JavaScript', 'Launch', 'ImportData', 'SubmitForm'];
function acts(doc) {
  const open = doc.context.enumerateIndirectObjects().map(([, value]) => value);
  while (open.length) {
    const value = open.pop(), found = value instanceof PDFStream ? value.dict : value;
    if (found instanceof PDFArray) open.push(...found.asArray());
    else if (found instanceof PDFDict) {
      if (found.has(PDFName.of('JS')) || ACTS.includes(name(found, 'S'))) return true;
      open.push(...found.values());
    }
  }
  return false;
}

// Encrypted files and files that act on their own are refused; forms and signed files are only read.
function inspect(doc) {
  const catalog = doc.catalog, form = dict(catalog, 'AcroForm');
  if (acts(doc) || dict(dict(catalog, 'Names'), 'JavaScript') || dict(catalog, 'AA') || form?.has(PDFName.of('XFA')))
    throw new Refusal('unsupported_input');
  const fields = form?.lookup(PDFName.of('Fields')), flags = form?.lookup(PDFName.of('SigFlags'));
  return Boolean((fields instanceof PDFArray && fields.size()) || (flags instanceof PDFNumber && flags.asNumber())
    || dict(catalog, 'Perms'));
}

export async function open(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (!head.includes('%PDF-')) throw new Refusal('unsupported_input');
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true, parseSpeed: Infinity });
  } catch {
    throw new Refusal('unsupported_input');
  }
}

const POSTSCRIPT = /^[\x21-\x7e]{1,128}$/;
const plainName = (value) => {
  const found = String(value ?? '').replace(/^[A-Z]{6}\+/, '');
  return POSTSCRIPT.test(found) ? found : undefined;
};

// `wanted` names the pages to read, counted from 0; without it every page is read.
export async function read(doc, bytes, wanted) {
  const readOnly = inspect(doc);
  let task;
  try {
    task = await getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false, useWorkerFetch: false,
      isEvalSupported: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, enableXfa: false,
      stopAtErrors: true, fontExtraProperties: true, verbosity: 0 }).promise;
  } catch {
    throw new Refusal('unsupported_input');
  }
  if (task.numPages !== doc.getPageCount()) throw new Refusal('unsupported_input');
  const budget = { steps: 2_000_000 }, units = [];
  for (let index = 0; index < task.numPages; index++) {
    if (wanted && !wanted.has(index)) continue;
    const page = await task.getPage(index + 1), view = page.getViewport({ scale: 1 });
    const content = await page.getTextContent({ disableNormalization: true });
    if (!content.items.some((item) => item.str?.trim())) continue;
    const list = await page.getOperatorList({ annotationMode: 0 });
    const fontOf = (id) => (id && page.commonObjs.has(id) ? page.commonObjs.get(id) : undefined);
    const drawn = walk(list, view.transform, fontOf, budget);
    const found = pageUnits(index, content, view.transform, [view.width, view.height], drawn, readOnly);
    found.forEach((unit, at) => units.push({ ...unit, id: `p${index + 1}-${at + 1}`, view: view.transform, ...(wanted ? { texts: drawn.texts } : {}),
      font: plainName(fontOf(unit.font)?.name) }));
    page.cleanup();
  }
  return units;
}
