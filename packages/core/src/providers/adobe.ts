import { AppError } from '../errors';

/**
 * Adobe PDF Services REST client (server-side only). Credentials come from the environment
 * (PDF_SERVICES_CLIENT_ID / PDF_SERVICES_CLIENT_SECRET) and are never sent to the browser or
 * logged. Each call uploads one asset, starts one operation, polls it and downloads the result;
 * Adobe counts this as one or more document transactions.
 */

const BASE = 'https://pdf-services.adobe.io';
type Fetch = typeof fetch;

export interface AdobeCreds {
  clientId: string;
  clientSecret: string;
}

export type AdobeExportFormat = 'docx' | 'xlsx' | 'pptx' | 'rtf';

let cachedToken: { key: string; token: string; expires: number } | null = null;

export class AdobePdfServices {
  constructor(
    private creds: AdobeCreds,
    private f: Fetch = fetch,
    private opts: { pollMs?: number; timeoutMs?: number } = {},
  ) {}

  private async token(): Promise<string> {
    const key = this.creds.clientId;
    if (cachedToken && cachedToken.key === key && cachedToken.expires > Date.now() + 60_000)
      return cachedToken.token;
    const res = await this.f(`${BASE}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.creds.clientId,
        client_secret: this.creds.clientSecret,
      }),
    });
    if (!res.ok) throw new ProviderError('auth_failed', res.status);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    cachedToken = { key, token: j.access_token, expires: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }

  private async headers() {
    return {
      authorization: `Bearer ${await this.token()}`,
      'x-api-key': this.creds.clientId,
      'content-type': 'application/json',
    };
  }

  /** Confirms the credentials work (token only; no document transaction). */
  async testConnection(): Promise<void> {
    cachedToken = null;
    await this.token();
  }

  private async upload(bytes: Uint8Array, mediaType: string): Promise<string> {
    const res = await this.f(`${BASE}/assets`, {
      method: 'POST',
      headers: await this.headers(),
      body: JSON.stringify({ mediaType }),
    });
    if (!res.ok) throw new ProviderError('upload_failed', res.status);
    const j = (await res.json()) as { uploadUri: string; assetID: string };
    const put = await this.f(j.uploadUri, {
      method: 'PUT',
      headers: { 'content-type': mediaType },
      body: bytes as unknown as BodyInit,
    });
    if (!put.ok) throw new ProviderError('upload_failed', put.status);
    return j.assetID;
  }

  private async operate(path: string, body: Record<string, unknown>): Promise<Uint8Array> {
    const res = await this.f(`${BASE}/operation/${path}`, {
      method: 'POST',
      headers: await this.headers(),
      body: JSON.stringify(body),
    });
    if (res.status !== 201) throw new ProviderError('operation_failed', res.status);
    const location = res.headers.get('location');
    if (!location) throw new ProviderError('operation_failed', res.status);
    const deadline = Date.now() + (this.opts.timeoutMs ?? 120_000);
    while (Date.now() < deadline) {
      const st = await this.f(location, { headers: await this.headers() });
      if (!st.ok) throw new ProviderError('status_failed', st.status);
      const j = (await st.json()) as {
        status: 'in progress' | 'done' | 'failed';
        asset?: { downloadUri: string };
        error?: { code?: string };
      };
      if (j.status === 'done' && j.asset) {
        const dl = await this.f(j.asset.downloadUri);
        if (!dl.ok) throw new ProviderError('download_failed', dl.status);
        return new Uint8Array(await dl.arrayBuffer());
      }
      if (j.status === 'failed') throw new ProviderError(j.error?.code ?? 'operation_failed', 200);
      await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 1500));
    }
    throw new ProviderError('timeout', 0);
  }

  async createPdf(bytes: Uint8Array, mediaType: string) {
    const assetID = await this.upload(bytes, mediaType);
    return this.operate('createpdf', { assetID });
  }

  async exportPdf(bytes: Uint8Array, targetFormat: AdobeExportFormat) {
    const assetID = await this.upload(bytes, 'application/pdf');
    return this.operate('exportpdf', { assetID, targetFormat });
  }

  async ocr(bytes: Uint8Array, lang = 'en-US') {
    const assetID = await this.upload(bytes, 'application/pdf');
    return this.operate('ocr', { assetID, ocrLang: lang, ocrType: 'searchable_image' });
  }
}

/** A provider failure with a code safe to store (never document content or credentials). */
export class ProviderError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(`Provider error ${code} (${status})`);
  }
}

export function providerFailure(): AppError {
  return new AppError(
    'invalid',
    'The conversion service could not process this file. Nothing was charged.',
  );
}
