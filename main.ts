// Tiny spreadsheet evaluator (make.fun): the whole SPEC.md formula subset.
// The engine is Brotli-packed in the sibling file `p` (built from the
// evaluator source by build-payload.mjs); this loader unpacks and runs it.
// Local run: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
const W = eval(brotliDecompressSync(readFileSync(new URL('p', import.meta.url))).toString());
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'values.txt'), W(readFileSync(join(I, id, 'workbook.txt'), 'utf8')));
}
