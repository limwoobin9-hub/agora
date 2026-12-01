import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { TextContent } from 'pdfjs-dist/types/src/display/api.js';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { MAX_PDF_PAGES } from '../src/attachments.ts';

const file = process.argv[2];
if (!file) throw new Error('PDF path is required.');
const library = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const task = getDocument({
  cMapUrl: join(library, 'cmaps') + '/',
  standardFontDataUrl: join(library, 'standard_fonts') + '/',
  url: pathToFileURL(file).href,
  disableStream: true,
  disableAutoFetch: true,
  disableFontFace: true,
  useSystemFonts: false,
  useWasm: false,
  stopAtErrors: true,
  verbosity: 0,
});
try {
  const pdf = await task.promise;
  for (let number = 1; number <= Math.min(pdf.numPages, MAX_PDF_PAGES); number++) {
    const page = await pdf.getPage(number);
    const reader = page.streamTextContent().getReader();
    try {
      while (true) {
        const batch = await reader.read();
        if (batch.done) break;
        const { items } = batch.value as TextContent;
        const text = items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('');
        if (text && !process.stdout.write(text)) await once(process.stdout, 'drain');
      }
      if (!process.stdout.write('\f')) await once(process.stdout, 'drain');
    } finally {
      reader.releaseLock();
      page.cleanup();
    }
  }
} finally {
  await task.destroy();
}
