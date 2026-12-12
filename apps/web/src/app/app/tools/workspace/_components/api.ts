'use client';
import type { StepView, WorkflowView } from '@st/core';
import { sendUpload } from '@/lib/upload-client';

export type { StepView, WorkflowView };

/** A step as the browser edits it before autosave. */
export interface DraftStep {
  id: string;
  tool: string;
  settings: Record<string, unknown>;
  input: StepView['input'];
  extraInputIds?: string[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public body?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok)
    throw new ApiError(
      typeof body.error === 'string' ? body.error : 'Something went wrong. Please try again.',
      res.status,
      typeof body.code === 'string' ? body.code : undefined,
      body,
    );
  return body as T;
}

const base = '/api/tools/workflows';

export const fileUrl = (workflowId: string, fileId: string, download = false) =>
  `${base}/${workflowId}/files/${fileId}${download ? '?download=1' : ''}`;

export function createWorkflow(input: {
  tools?: string[];
  presetId?: string;
  documentId?: string;
  title?: string;
}) {
  return fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }).then((r) => json<WorkflowView>(r));
}

export function getWorkflow(id: string) {
  return fetch(`${base}/${id}`, { cache: 'no-store' }).then((r) => json<WorkflowView>(r));
}

export function saveWorkflow(
  id: string,
  body: {
    revision: number;
    title?: string;
    uiState?: Record<string, unknown>;
    steps?: DraftStep[];
  },
) {
  return fetch(`${base}/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<WorkflowView>(r));
}

export function deleteWorkflow(id: string) {
  return fetch(`${base}/${id}`, { method: 'DELETE' }).then((r) => {
    if (!r.ok) return json(r);
  });
}

export async function uploadSource(id: string, file: File, onProgress?: (f: number) => void) {
  return json<WorkflowView>(await sendUpload(`${base}/${id}/sources`, file, {}, onProgress));
}

export function addSourceFromDocument(id: string, documentId: string) {
  return fetch(`${base}/${id}/sources`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId }),
  }).then((r) => json<WorkflowView>(r));
}

export function removeSource(id: string, fileId: string) {
  return fetch(`${base}/${id}/sources?fileId=${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  }).then((r) => json<WorkflowView>(r));
}

export async function uploadStepFile(id: string, stepId: string, file: File) {
  return json<WorkflowView>(await sendUpload(`${base}/${id}/steps/${stepId}/files`, file, {}));
}

export function addStepDocument(id: string, stepId: string, documentId: string) {
  return fetch(`${base}/${id}/steps/${stepId}/files`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId }),
  }).then((r) => json<WorkflowView>(r));
}

export function removeStepFile(id: string, stepId: string, fileId: string) {
  return fetch(`${base}/${id}/steps/${stepId}/files?fileId=${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  }).then((r) => json<WorkflowView>(r));
}

export interface StepRunResult {
  view: WorkflowView;
  stepId: string;
  ok: boolean;
  skipped?: boolean;
  replay?: boolean;
  creditsCharged: number;
  error?: string;
}

export function runStep(
  id: string,
  body: { stepId: string; runId: string; maxCredits?: number; secrets?: Record<string, string> },
) {
  return fetch(`${base}/${id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<StepRunResult>(r));
}

export function saveResult(
  id: string,
  body: { fileId?: string; title?: string; forSigning?: boolean },
) {
  return fetch(`${base}/${id}/save`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<{ documentId: string; created: boolean; href: string }>(r));
}

export function savePreset(id: string, body: { name: string; scope: 'personal' | 'workspace' }) {
  return fetch(`${base}/${id}/preset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<{ id: string; name: string }>(r));
}

export function branchFrom(id: string, fileId: string) {
  return fetch(`${base}/${id}/branch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileId }),
  }).then((r) => json<WorkflowView>(r));
}

/** One id per click: a network retry reuses it, so a step is never processed or charged twice. */
export function newRunId() {
  return `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function toDraft(v: WorkflowView): DraftStep[] {
  return v.steps.map((s) => ({
    id: s.id,
    tool: s.tool,
    settings: s.settings,
    input: s.input,
    extraInputIds: s.extraFiles.map((f) => f.id),
  }));
}

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const fmtCredits = (n: number | null | undefined) =>
  n === null || n === undefined ? 'Price not set' : `${n.toLocaleString('en-US')} Credits`;
