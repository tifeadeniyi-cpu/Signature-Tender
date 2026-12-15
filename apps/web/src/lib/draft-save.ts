import type { SectionVersions } from '@st/core';

/** What an autosave server action returns. Thrown errors (network, server crash) are retried. */
export type DraftSaveResult =
  | { ok: true; versions: SectionVersions }
  | {
      ok: false;
      message: string;
      /** The section changed in another tab or device since this editor loaded it. */
      stale?: boolean;
    };
