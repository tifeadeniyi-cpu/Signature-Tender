import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { AppError } from '../errors';
import { openPdf } from './render';

/**
 * Password protection with qpdf (Apache-2.0), compiled to WebAssembly so it runs in the same
 * process on any host. AES-256 encryption. Passwords exist only for the duration of the call:
 * they are never stored, logged or written to the operation record.
 */

const require_ = createRequire(import.meta.url);
type Qpdf = {
  callMain: (args: string[]) => number;
  FS: {
    writeFile: (p: string, d: Uint8Array) => void;
    readFile: (p: string) => Uint8Array;
    unlink: (p: string) => void;
  };
};
let wasm: Promise<WebAssembly.Module> | null = null;

async function qpdf(): Promise<{ q: Qpdf; out: string[] }> {
  // Resolved from the package root so bundlers do not try to load the .wasm as a module.
  const pkg = '@neslinesli93/qpdf-wasm';
  const path = join(dirname(require_.resolve(`${pkg}/package.json`)), 'dist', 'qpdf.wasm');
  wasm ??= readFile(path).then((b) => WebAssembly.compile(b));
  const mod = await wasm;
  const createModule = require_('@neslinesli93/qpdf-wasm') as (
    o: Record<string, unknown>,
  ) => Promise<Qpdf>;
  const out: string[] = [];
  // A fresh instance per call: qpdf keeps global state between runs.
  const q = await createModule({
    noInitialRun: true,
    print: (s: string) => out.push(s),
    printErr: (s: string) => out.push(s),
    instantiateWasm: (
      imports: WebAssembly.Imports,
      done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void,
    ) => {
      void WebAssembly.instantiate(mod, imports).then((i) => done(i, mod));
      return {};
    },
  });
  return { q, out };
}

async function run(args: string[], input: Uint8Array): Promise<Uint8Array> {
  const { q, out } = await qpdf();
  q.FS.writeFile('/in.pdf', input);
  let code: number;
  try {
    code = q.callMain([
      ...args.map((a) => (a === '{in}' ? '/in.pdf' : a === '{out}' ? '/out.pdf' : a)),
    ]);
  } catch (e) {
    // emscripten exits by throwing; the status is on the error.
    code =
      typeof (e as { status?: number }).status === 'number' ? (e as { status: number }).status : 2;
  }
  // qpdf: 0 ok, 3 ok with warnings.
  if (code !== 0 && code !== 3) {
    const msg = out.join(' ');
    if (/invalid password/i.test(msg))
      throw new AppError('invalid', 'That password is not correct.');
    throw new AppError('invalid', 'This PDF could not be processed. It may be damaged.');
  }
  return q.FS.readFile('/out.pdf');
}

export const protectSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('protect'),
    password: z.string().min(6, 'Use at least 6 characters.').max(128),
    /** Separate owner password; generated when empty so permissions cannot be lifted with the open password. */
    ownerPassword: z.string().max(128).optional(),
    allowPrint: z.boolean().default(true),
    allowCopy: z.boolean().default(false),
    allowModify: z.boolean().default(false),
    allowAnnotate: z.boolean().default(false),
  }),
  z.object({ mode: z.literal('unlock'), password: z.string().min(1).max(128) }),
]);
export type ProtectOptions = z.input<typeof protectSchema>;

export async function isEncrypted(bytes: Uint8Array): Promise<boolean> {
  try {
    await PDFDocument.load(bytes, { updateMetadata: false });
    return false;
  } catch (e) {
    return e instanceof Error && /encrypt/i.test(e.message);
  }
}

/** Whether a password opens a protected PDF (checked with PDF.js before decrypting). */
async function passwordOpens(bytes: Uint8Array, password: string): Promise<boolean> {
  try {
    const doc = await openPdf(bytes, password);
    await doc.destroy();
    return true;
  } catch (e) {
    if ((e as { name?: string }).name === 'PasswordException') return false;
    return true; // other problems are reported by qpdf
  }
}

export async function protectPdf(bytes: Uint8Array, raw: ProtectOptions) {
  const o = protectSchema.parse(raw);
  if (o.mode === 'unlock') {
    if (!(await isEncrypted(bytes)))
      throw new AppError('invalid', 'This PDF is not password-protected.');
    if (!(await passwordOpens(bytes, o.password)))
      throw new AppError('invalid', 'That password is not correct.');
    const out = await run([`--password=${o.password}`, '--decrypt', '{in}', '{out}'], bytes);
    const pages = (await PDFDocument.load(out)).getPageCount();
    return { bytes: out, pageCount: pages, encrypted: false };
  }
  if (await isEncrypted(bytes))
    throw new AppError('invalid', 'This PDF is already protected. Unlock it first.');
  const pageCount = (await PDFDocument.load(bytes)).getPageCount();
  const owner = o.ownerPassword || crypto.randomUUID() + crypto.randomUUID();
  const out = await run(
    [
      '--encrypt',
      o.password,
      owner,
      '256',
      `--print=${o.allowPrint ? 'full' : 'none'}`,
      `--extract=${o.allowCopy ? 'y' : 'n'}`,
      `--modify=${o.allowModify ? 'all' : 'none'}`,
      `--annotate=${o.allowAnnotate ? 'y' : 'n'}`,
      '--',
      '{in}',
      '{out}',
    ],
    bytes,
  );
  // Verify: the result must actually be encrypted.
  if (!(await isEncrypted(out))) throw new Error('Encryption did not apply');
  return { bytes: out, pageCount, encrypted: true };
}

/** Lossless optimization (object streams) used as an extra compression step. */
export async function optimizeStreams(bytes: Uint8Array): Promise<Uint8Array> {
  return run(['--object-streams=generate', '--compress-streams=y', '{in}', '{out}'], bytes);
}
