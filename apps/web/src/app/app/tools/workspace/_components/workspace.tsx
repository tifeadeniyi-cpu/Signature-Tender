'use client';
import Link from 'next/link';
import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Coins,
  Copy,
  Download,
  FastForward,
  FileText,
  GripVertical,
  Info,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Save,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { buyDocumentCreditsAction } from '@/app/app/billing/actions';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';
import {
  ApiError,
  addSourceFromDocument,
  addStepDocument,
  createWorkflow,
  fileUrl,
  fmtBytes,
  fmtCredits,
  getWorkflow,
  newRunId,
  removeSource,
  removeStepFile,
  runStep,
  saveResult,
  savePreset,
  saveWorkflow,
  toDraft,
  uploadSource,
  uploadStepFile,
  type DraftStep,
  type StepView,
  type WorkflowView,
} from './api';
import { ToolIcon } from './icons';
import { DocumentViewer, type Overlay, type ViewerFile } from './viewer';
import {
  ToolSettings,
  defaultSettings,
  type EditObject,
  type Pen,
  type Settings,
} from './settings';

export interface DocOption {
  id: string;
  title: string;
}

interface Preset {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  steps: { tool: string }[];
}

type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'conflict';

const STATE_LABEL: Record<StepView['state'], string> = {
  completed: 'Done',
  stale: 'Needs a new run',
  failed: 'Failed',
  running: 'Processing…',
  ready: 'Ready',
  waiting: 'Waiting',
  needs_selection: 'Choose a file',
  needs_settings: 'Finish settings',
  needs_files: 'Add files',
  incompatible: 'Check order',
  unavailable: 'Unavailable',
};
const STATE_TONE: Record<StepView['state'], string> = {
  completed: 'bg-emerald-50 text-emerald-800',
  stale: 'bg-amber-50 text-amber-800',
  failed: 'bg-red-50 text-red-700',
  running: 'bg-primary-surface text-primary',
  ready: 'bg-soft-gold/50 text-heading',
  waiting: 'bg-slate-100 text-slate-600',
  needs_selection: 'bg-amber-50 text-amber-800',
  needs_settings: 'bg-amber-50 text-amber-800',
  needs_files: 'bg-amber-50 text-amber-800',
  incompatible: 'bg-red-50 text-red-700',
  unavailable: 'bg-slate-100 text-slate-600',
};

const money = (credits: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(credits / 100);

/** Chains each step to the one before it (keeping a chosen output when the link is unchanged). */
function rechain(steps: DraftStep[]): DraftStep[] {
  return steps.map((s, i) => {
    const prev = steps[i - 1];
    if (!prev) return { ...s, input: { from: 'source' } };
    const keep = s.input.from === 'step' && s.input.stepId === prev.id && s.input.parts;
    return {
      ...s,
      input: { from: 'step', stepId: prev.id, ...(keep ? { parts: s.input.parts } : {}) },
    };
  });
}

export function DocumentWorkspace({
  initial,
  initialTool,
  startDocumentId,
  documents,
  maxMb,
}: {
  initial: WorkflowView | null;
  initialTool: string | null;
  /** Opened from a document's page: start a workflow with a copy of that document. */
  startDocumentId?: string | null;
  documents: DocOption[];
  maxMb: number;
}) {
  const router = useRouter();
  const [view, setView] = useState<WorkflowView | null>(initial);
  const [steps, setSteps] = useState<DraftStep[]>(initial ? toDraft(initial) : []);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [activeId, setActiveId] = useState<string | null>(
    () =>
      (initial?.uiState.activeStepId as string | undefined) ??
      initial?.steps.find((s) => s.state !== 'completed')?.id ??
      initial?.steps[0]?.id ??
      null,
  );
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [notice, setNotice] = useState<{ tone: 'info' | 'error' | 'success'; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [pen, setPen] = useState<Pen | null>(null);
  const [selectedObj, setSelectedObj] = useState<number | null>(null);
  const [secrets, setSecrets] = useState<Record<string, Record<string, string>>>({});
  const [preview, setPreview] = useState<string>('auto');
  const [confirm, setConfirm] = useState<null | { kind: 'current' | 'all'; ids: string[] }>(null);
  const [progress, setProgress] = useState<null | {
    ids: string[];
    done: string[];
    current: string | null;
  }>(null);
  const [needCredits, setNeedCredits] = useState<null | { required: number }>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [docPicker, setDocPicker] = useState<null | 'source' | 'merge' | 'replace'>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetOpen, setPresetOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [history, setHistory] = useState<Record<string, { past: Settings[]; future: Settings[] }>>(
    {},
  );

  // ----- Autosave (configuration only: never runs or charges) -----
  const revision = useRef(initial?.revision ?? 1);
  const seq = useRef(0);
  const saving = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ steps, title, activeId });
  useEffect(() => {
    latest.current = { steps, title, activeId };
  }, [steps, title, activeId]);
  const persistRef = useRef<() => Promise<void>>(async () => undefined);

  const schedule = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void persistRef.current(), 700);
  };

  const persist = async (): Promise<void> => {
    if (!view) return;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (saving.current) await saving.current;
    const mySeq = seq.current;
    const { steps: s, title: t, activeId: a } = latest.current;
    setSaveState('saving');
    const p = (async () => {
      try {
        const v = await saveWorkflow(view.id, {
          revision: revision.current,
          ...(t.trim() ? { title: t.trim() } : {}),
          uiState: { activeStepId: a },
          steps: s,
        });
        revision.current = v.revision;
        setView(v);
        if (seq.current === mySeq) {
          setSteps(toDraft(v));
          setSaveState('saved');
        } else setSaveState('pending');
      } catch (e) {
        if (e instanceof ApiError && e.code === 'stale_revision') setSaveState('conflict');
        else {
          setSaveState('error');
          setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Saving failed.' });
        }
      }
    })();
    saving.current = p;
    await p;
    saving.current = null;
    if (seq.current !== mySeq) schedule();
  };
  useEffect(() => {
    persistRef.current = persist;
  });

  const change = (next: DraftStep[], opts: { record?: string } = {}) => {
    if (opts.record) {
      const prev = steps.find((s) => s.id === opts.record);
      const id = opts.record;
      if (prev)
        setHistory((all) => ({
          ...all,
          [id]: { past: [...(all[id]?.past ?? []), prev.settings].slice(-100), future: [] },
        }));
    }
    seq.current++;
    setSteps(next);
    setSaveState('pending');
    schedule();
  };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (saveState === 'pending' || saveState === 'saving' || progress) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveState, progress]);

  useEffect(() => {
    const onNotice = (e: Event) =>
      setNotice({ tone: 'error', text: String((e as CustomEvent).detail) });
    window.addEventListener('ws-notice', onNotice);
    return () => window.removeEventListener('ws-notice', onNotice);
  }, []);

  useEffect(() => {
    if (view) return;
    void fetch('/api/tools/workflow-presets')
      .then((r) => (r.ok ? r.json() : { presets: [] }))
      .then((b: { presets: Preset[] }) => setPresets(b.presets ?? []))
      .catch(() => undefined);
  }, [view]);

  // ----- Derived -----
  const stepView = (id: string | null) => view?.steps.find((s) => s.id === id) ?? null;
  const active = steps.find((s) => s.id === activeId) ?? null;
  const activeView = stepView(activeId);
  const doc = view?.sources[0] ?? null;
  const workSteps = view?.steps.filter((s) => !s.billedBySigning) ?? [];
  const allDone = Boolean(workSteps.length) && workSteps.every((s) => s.state === 'completed');
  const sendStep = view?.steps.find((s) => s.billedBySigning) ?? null;
  const tools = view?.tools ?? [];

  // The file shown: the selected step's input while placing items, otherwise the current result.
  const viewerFiles: { label: string; file: ViewerFile }[] = useMemo(() => {
    if (!view) return [];
    const list: { label: string; file: ViewerFile }[] = view.sources.map((f) => ({
      label: `Original: ${f.name}`,
      file: f,
    }));
    for (const s of view.steps)
      s.outputs.forEach((f, i) =>
        list.push({
          label: `After step ${s.position + 1} (${s.name})${s.outputs.length > 1 ? `, file ${i + 1}` : ''}`,
          file: f,
        }),
      );
    return list;
  }, [view]);
  const autoFile: ViewerFile | null = (() => {
    if (!view) return null;
    const placing =
      activeView &&
      ['edit', 'redact', 'organize', 'split', 'watermark', 'page-numbers'].includes(
        activeView.tool,
      );
    if (placing && activeView?.inputFiles?.[0] && activeView.state !== 'completed')
      return activeView.inputFiles[0];
    return view.current.files[0] ?? null;
  })();
  const shownFile =
    preview === 'auto'
      ? autoFile
      : (viewerFiles.find((f) => f.file.id === preview)?.file ?? autoFile);
  const shownIsActiveInput = Boolean(
    activeView?.inputFiles?.some((f) => f.id === shownFile?.id) && activeView.state !== 'completed',
  );

  // ----- Step editing -----
  const setActiveSettings = (next: Settings) => {
    if (!active) return;
    change(
      steps.map((s) => (s.id === active.id ? { ...s, settings: next } : s)),
      { record: active.id },
    );
  };

  const undo = () => {
    if (!active) return;
    const h = history[active.id];
    const prev = h?.past.at(-1);
    if (!h || !prev) return;
    const id = active.id;
    setHistory((all) => ({
      ...all,
      [id]: { past: h.past.slice(0, -1), future: [...h.future, active.settings] },
    }));
    seq.current++;
    setSteps(steps.map((s) => (s.id === active.id ? { ...s, settings: prev } : s)));
    setSaveState('pending');
    schedule();
  };
  const redo = () => {
    if (!active) return;
    const h = history[active.id];
    const next = h?.future.at(-1);
    if (!h || !next) return;
    const id = active.id;
    setHistory((all) => ({
      ...all,
      [id]: { past: [...h.past, active.settings], future: h.future.slice(0, -1) },
    }));
    seq.current++;
    setSteps(steps.map((s) => (s.id === active.id ? { ...s, settings: next } : s)));
    setSaveState('pending');
    schedule();
  };

  const select = (id: string) => {
    setActiveId(id);
    setPen(null);
    setSelectedObj(null);
    setPreview('auto');
    seq.current++;
    setSaveState('pending');
    schedule();
  };

  const addTool = (slug: string) => {
    const card = tools.find((t) => t.slug === slug);
    if (card && ['unavailable', 'unsupported_format'].includes(card.status)) {
      setNotice({
        tone: 'info',
        text: `${card.name}: ${card.reason ?? 'not available for this file.'}`,
      });
      return;
    }
    const open = steps.find((s) => s.tool === slug && stepView(s.id)?.state !== 'completed');
    if (open) {
      select(open.id);
      return;
    }
    if (steps.length >= 10) {
      setNotice({ tone: 'info', text: 'A workflow can have up to 10 steps.' });
      return;
    }
    const make = (tool: string): DraftStep => ({
      id: crypto.randomUUID(),
      tool,
      settings: defaultSettings(tool),
      input: { from: 'source' },
    });
    const send = steps.findIndex((s) => s.tool === 'send-for-signature');
    let next = [...steps];
    const added: DraftStep[] = [];
    if (card?.status === 'requires_conversion' && !steps.some((s) => s.tool === 'convert-to-pdf')) {
      added.push(make('convert-to-pdf'));
      setNotice({
        tone: 'info',
        text: `${card.name} needs a PDF, so Convert to PDF was added first.`,
      });
    }
    added.push(make(slug));
    if (slug === 'send-for-signature' || send < 0) next.push(...added);
    else next.splice(send, 0, ...added);
    next = rechain(next);
    setActiveId(added[added.length - 1]!.id);
    setPen(null);
    change(next);
  };

  const removeStep = (id: string) => {
    const next = rechain(steps.filter((s) => s.id !== id));
    if (activeId === id) setActiveId(next[0]?.id ?? null);
    change(next);
  };
  const duplicateStep = (id: string) => {
    const i = steps.findIndex((s) => s.id === id);
    const s = steps[i];
    if (!s || s.tool === 'send-for-signature') return;
    const copy = { ...s, id: crypto.randomUUID(), settings: { ...s.settings }, extraInputIds: [] };
    const next = [...steps];
    next.splice(i + 1, 0, copy);
    change(rechain(next));
  };
  const moveStep = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return;
    const next = [...steps];
    const [s] = next.splice(from, 1);
    next.splice(to, 0, s!);
    const sendAt = next.findIndex((x) => x.tool === 'send-for-signature');
    if (sendAt >= 0 && sendAt !== next.length - 1) {
      setNotice({
        tone: 'info',
        text: 'Send for Signature must stay last: it sends the finished document.',
      });
      return;
    }
    change(rechain(next));
  };
  const chooseParts = (id: string, parts: number[]) => {
    change(
      steps.map((s) =>
        s.id === id && s.input.from === 'step' ? { ...s, input: { ...s.input, parts } } : s,
      ),
    );
  };

  // ----- Files -----
  const ensureWorkflow = async (): Promise<WorkflowView> => {
    if (view) return view;
    const v = await createWorkflow(initialTool ? { tools: [initialTool] } : {});
    revision.current = v.revision;
    return v;
  };
  const adopt = (v: WorkflowView, opts: { focus?: boolean } = {}) => {
    revision.current = v.revision;
    setView(v);
    setSteps(toDraft(v));
    setTitle(v.title);
    if (opts.focus || !activeId)
      setActiveId(v.steps.find((s) => s.state !== 'completed')?.id ?? v.steps[0]?.id ?? null);
    if (!view) router.replace(`/app/tools/workspace?w=${v.id}`, { scroll: false });
  };

  const upload = async (file: File, mode: 'source' | 'replace' = 'source') => {
    setBusy('upload');
    setNotice(null);
    setUploadPct(0);
    try {
      if (saving.current) await saving.current;
      let v = await ensureWorkflow();
      const old = mode === 'replace' ? v.sources.map((f) => f.id) : [];
      v = await uploadSource(v.id, file, setUploadPct);
      for (const id of old) v = await removeSource(v.id, id);
      adopt(v, { focus: true });
      setNotice({
        tone: 'success',
        text:
          mode === 'replace'
            ? 'File replaced. Steps that used the old file now show “Needs a new run”.'
            : 'Upload successful. Choose a tool or build a workflow.',
      });
    } catch (e) {
      setNotice({
        tone: 'error',
        text: e instanceof Error ? e.message : 'Upload failed. Try again.',
      });
    } finally {
      setBusy(null);
      setUploadPct(null);
    }
  };

  const pickDocument = async (documentId: string) => {
    const target = docPicker;
    setDocPicker(null);
    setBusy('upload');
    try {
      if (target === 'merge' && view && active) {
        adopt(await addStepDocument(view.id, active.id, documentId));
      } else {
        let v = await ensureWorkflow();
        const old = target === 'replace' ? v.sources.map((f) => f.id) : [];
        v = await addSourceFromDocument(v.id, documentId);
        for (const id of old) v = await removeSource(v.id, id);
        adopt(v, { focus: true });
        setNotice({
          tone: 'success',
          text: 'A copy of the document was added. The original, and any signed copy, stays unchanged.',
        });
      }
    } catch (e) {
      setNotice({
        tone: 'error',
        text: e instanceof Error ? e.message : 'Could not add the document.',
      });
    } finally {
      setBusy(null);
    }
  };

  const started = useRef(false);
  useEffect(() => {
    if (view || !startDocumentId || started.current) return;
    started.current = true;
    void (async () => {
      setBusy('upload');
      try {
        const v = await createWorkflow({
          documentId: startDocumentId,
          ...(initialTool ? { tools: [initialTool] } : {}),
        });
        adopt(v, { focus: true });
        setNotice({
          tone: 'success',
          text: 'A copy of the document was added. The original, and any signed copy, stays unchanged.',
        });
      } catch (e) {
        setNotice({
          tone: 'error',
          text: e instanceof Error ? e.message : 'Could not open the document.',
        });
      } finally {
        setBusy(null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ----- Running (the only place credits are spent) -----
  const flush = async () => {
    if (timer.current || saveState === 'pending') await persist();
    else if (saving.current) await saving.current;
  };

  const openRun = async (kind: 'current' | 'all') => {
    await flush();
    const v = view && (await getWorkflow(view.id).catch(() => view));
    if (!v) return;
    adopt(v);
    if (kind === 'current') {
      const s = v.steps.find((x) => x.id === activeId);
      if (!s) return;
      if (s.billedBySigning) return void sendForSigning();
      if (!['ready', 'stale', 'failed'].includes(s.state)) {
        setNotice({ tone: 'info', text: s.message ?? 'This step cannot run yet.' });
        return;
      }
      setConfirm({ kind, ids: [s.id] });
    } else {
      if (!v.runPlan.length) {
        const blocked = v.steps.find((x) => x.state !== 'completed' && !x.billedBySigning);
        setNotice({
          tone: 'info',
          text: blocked
            ? `Step ${blocked.position + 1} (${blocked.name}): ${blocked.message ?? STATE_LABEL[blocked.state]}`
            : 'Every step is done.',
        });
        return;
      }
      setConfirm({ kind, ids: v.runPlan });
    }
  };

  const execute = async (ids: string[], approved: Record<string, number | null>) => {
    if (!view) return;
    setConfirm(null);
    setProgress({ ids, done: [], current: ids[0] ?? null });
    let charged = 0;
    let v = view;
    for (const id of ids) {
      setProgress((p) => (p ? { ...p, current: id } : p));
      const step = v.steps.find((s) => s.id === id);
      try {
        const res = await runStep(view.id, {
          stepId: id,
          runId: newRunId(),
          ...(v.quote.creditsOn && approved[id] !== null && approved[id] !== undefined
            ? { maxCredits: approved[id]! }
            : {}),
          ...(secrets[id] ? { secrets: secrets[id] } : {}),
        });
        v = res.view;
        adopt(v);
        charged += res.creditsCharged;
        if (!res.ok) {
          setNotice({
            tone: 'error',
            text: `${step?.name ?? 'A step'} failed: ${res.error ?? 'processing error'}. Earlier results are kept and nothing was charged for this step. Fix it and run again.`,
          });
          setActiveId(id);
          break;
        }
        setProgress((p) => (p ? { ...p, done: [...p.done, id] } : p));
        // A step that now needs a choice (after Split) ends the run here.
        const next = ids[ids.indexOf(id) + 1];
        if (next && !v.runPlan.includes(next)) {
          const nv = v.steps.find((s) => s.id === next);
          setNotice({ tone: 'info', text: nv?.message ?? 'The next step needs your input.' });
          setActiveId(next);
          break;
        }
      } catch (e) {
        if (e instanceof ApiError && e.code === 'need_credits') {
          setNeedCredits({ required: v.quote.total });
        } else if (e instanceof ApiError && e.code === 'quote_changed') {
          setNotice({ tone: 'info', text: e.message });
        } else {
          setNotice({
            tone: 'error',
            text: e instanceof Error ? e.message : 'The step could not run.',
          });
        }
        break;
      }
    }
    setProgress(null);
    setSecrets({});
    const fresh = await getWorkflow(view.id).catch(() => v);
    adopt(fresh);
    if (fresh.steps.filter((s) => !s.billedBySigning).every((s) => s.state === 'completed'))
      setNotice({
        tone: 'success',
        text: `Done. ${charged ? `${charged.toLocaleString('en-US')} credits charged.` : 'Nothing was charged.'}`,
      });
  };

  const sendForSigning = async () => {
    if (!view) return;
    setBusy('send');
    try {
      await flush();
      const res = await saveResult(view.id, { forSigning: true });
      router.push(res.href);
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Could not continue.' });
      setBusy(null);
    }
  };

  const saveToDocuments = async (fileId?: string) => {
    if (!view) return;
    setBusy('save');
    try {
      const res = await saveResult(view.id, fileId ? { fileId } : {});
      setNotice({
        tone: 'success',
        text: res.created
          ? 'Saved to Documents as a new, unsigned document.'
          : 'Already saved to Documents.',
      });
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save.' });
    } finally {
      setBusy(null);
    }
  };

  // ----- Overlay on the page view for the active tool -----
  const overlay: Overlay | null =
    active && activeView && shownIsActiveInput
      ? {
          tool: active.tool,
          settings: active.settings,
          pen,
          selected: selectedObj,
          onSelect: setSelectedObj,
          onDraw: (page, box) => {
            if (active.tool === 'redact' && pen === 'redact') {
              const areas = [
                ...((active.settings.areas as EditObject[]) ?? []),
                { type: 'area', page, ...box },
              ];
              setActiveSettings({
                ...active.settings,
                areas: areas.map(({ type: _t, ...a }) => a),
              });
              return;
            }
            if (active.tool !== 'edit' || !pen || pen === 'ink') return;
            const objects = [...((active.settings.objects as EditObject[]) ?? [])];
            const s = active.settings;
            if (pen === 'image') {
              if (!s.pendingImage) return;
              objects.push({ type: 'image', page, ...box, imageBase64: s.pendingImage as string });
              const { pendingImage: _p, ...rest } = s;
              setActiveSettings({ ...rest, objects });
              setPen(null);
            } else {
              objects.push(
                pen === 'text'
                  ? { type: 'text', page, ...box, text: 'Text', size: 12, color: '#0D1B33' }
                  : pen === 'highlight'
                    ? { type: 'highlight', page, ...box }
                    : pen === 'check'
                      ? {
                          type: 'check',
                          page,
                          ...box,
                          width: Math.min(box.width, 0.04),
                          height: Math.min(box.height, 0.04),
                        }
                      : { type: pen, page, ...box },
              );
              setActiveSettings({ ...s, objects });
            }
            setSelectedObj(objects.length - 1);
          },
          onPath: (page, points) => {
            if (active.tool !== 'edit' || pen !== 'ink') return;
            const xs = points.map((p) => p[0]);
            const ys = points.map((p) => p[1]);
            const x = Math.min(...xs);
            const y = Math.min(...ys);
            const objects = [
              ...((active.settings.objects as EditObject[]) ?? []),
              {
                type: 'ink',
                page,
                x,
                y,
                width: Math.max(0.001, Math.max(...xs) - x),
                height: Math.max(0.001, Math.max(...ys) - y),
                points,
              },
            ];
            setActiveSettings({ ...active.settings, objects });
          },
          onTogglePage: (page) => {
            const cur = new Set((active.settings.pages as number[]) ?? []);
            if (cur.has(page)) cur.delete(page);
            else cur.add(page);
            setActiveSettings({ ...active.settings, pages: [...cur].sort((a, b) => a - b) });
          },
          onMovePage: (from, to) => {
            const pageCount = activeView.inputFiles?.[0]?.pageCount ?? 0;
            const pages =
              (active.settings.pages as { page: number; rotate?: number }[] | undefined) ??
              Array.from({ length: pageCount }, (_, i) => ({ page: i }));
            const next = [...pages];
            const [p] = next.splice(from, 1);
            next.splice(to, 0, p!);
            setActiveSettings({ ...active.settings, pages: next });
          },
        }
      : null;

  // ---------------------------------------------------------------------------------------
  if (!view) {
    return (
      <div className="flex flex-col gap-6">
        <Header subtitle="Upload once, then edit, convert, organize, secure and sign your document using multiple tools." />
        {notice ? <Notice notice={notice} onClose={() => setNotice(null)} /> : null}
        <EmptyUpload
          busy={busy === 'upload'}
          pct={uploadPct}
          maxMb={maxMb}
          onFile={(f) => void upload(f)}
          onDocuments={() => setDocPicker('source')}
          hasDocuments={documents.length > 0}
          initialTool={initialTool}
        />
        {presets.length ? (
          <section
            aria-labelledby="presets"
            className="rounded-2xl border border-border bg-white p-5"
          >
            <h2 id="presets" className="font-serif text-xl text-heading">
              Start from a workflow preset
            </h2>
            <p className="text-sm text-slate-500">
              Picks the tools for you; you upload the document next. Nothing is charged until you
              run a tool.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="flex flex-col items-start gap-1 rounded-xl border border-border p-3 text-left hover:border-gold hover:bg-soft-gold/20"
                  onClick={async () => {
                    try {
                      const v = await createWorkflow({ presetId: p.id });
                      adopt(v, { focus: true });
                    } catch (e) {
                      setNotice({
                        tone: 'error',
                        text: e instanceof Error ? e.message : 'Could not start.',
                      });
                    }
                  }}
                >
                  <span className="font-semibold text-heading">{p.name}</span>
                  <span className="text-xs text-slate-500">{p.description}</span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
        <DocPicker
          open={docPicker !== null}
          documents={documents}
          onClose={() => setDocPicker(null)}
          onPick={(id) => void pickDocument(id)}
        />
      </div>
    );
  }

  const quote = view.quote;
  const activeCredits = activeView?.credits ?? null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <Header
          subtitle={
            doc
              ? 'Your uploaded file is ready. Choose one tool or combine multiple tools without re-uploading.'
              : 'Upload once, then edit, convert, organize, secure and sign your document using multiple tools.'
          }
        />
        {view.recommended.length ? (
          <section
            aria-label="Recommended Next Tools"
            className="flex items-stretch gap-2 overflow-x-auto rounded-2xl border border-gold/50 bg-soft-gold/25 p-2"
          >
            <div className="flex items-center gap-2 px-2 text-sm font-semibold text-heading">
              <Sparkles className="size-5 text-gold" aria-hidden /> Recommended
              <br className="hidden xl:block" /> Next Tools
            </div>
            {view.recommended.map((slug) => {
              const t = tools.find((x) => x.slug === slug);
              if (!t) return null;
              return (
                <button
                  key={slug}
                  type="button"
                  onClick={() => addTool(slug)}
                  className="flex min-w-52 items-center gap-2 rounded-xl bg-white px-3 py-2 text-left shadow-sm hover:ring-2 hover:ring-gold/40"
                >
                  <ToolIcon name={t.icon} color={t.iconColor} size="sm" />
                  <span className="text-sm">
                    <span className="block font-semibold text-heading">{t.name}</span>
                    <span className="text-xs text-slate-500">{t.description.slice(0, 48)}</span>
                  </span>
                  <ChevronRight className="ml-auto size-4 text-slate-400" aria-hidden />
                </button>
              );
            })}
          </section>
        ) : null}
      </div>

      {notice ? <Notice notice={notice} onClose={() => setNotice(null)} /> : null}
      {saveState === 'conflict' ? (
        <Notice
          notice={{
            tone: 'error',
            text: 'This workflow was changed in another tab. Reload to see the latest version; nothing was lost there.',
          }}
          action={
            <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
              <RefreshCw className="size-4" aria-hidden /> Reload
            </Button>
          }
        />
      ) : null}

      {/* ---- Document header card ---- */}
      <section
        aria-label="Current document"
        className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4 shadow-sm lg:flex-row lg:items-center"
      >
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <span className="flex size-14 shrink-0 items-center justify-center rounded-xl bg-red-50 text-xs font-bold text-red-600">
            {doc ? (
              doc.group === 'pdf' ? (
                'PDF'
              ) : (
                doc.name.split('.').pop()?.toUpperCase()
              )
            ) : (
              <FileText className="size-6" />
            )}
          </span>
          <div className="min-w-0">
            {renaming ? (
              <input
                autoFocus
                aria-label="Workflow name"
                className="h-9 w-full rounded-lg border border-border px-2 font-serif text-xl text-heading"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  seq.current++;
                  setSaveState('pending');
                  schedule();
                }}
                onBlur={() => setRenaming(false)}
                onKeyDown={(e) => e.key === 'Enter' && setRenaming(false)}
              />
            ) : (
              <h2 className="truncate font-serif text-xl text-heading">
                {doc?.name ?? title ?? 'No document yet'}
              </h2>
            )}
            {doc ? (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
                <span>{doc.group.toUpperCase()}</span>
                <span>{doc.pageCount} pages</span>
                <span>{fmtBytes(doc.sizeBytes)}</span>
                {view.sources.length > 1 ? (
                  <span>+{view.sources.length - 1} more files</span>
                ) : null}
                <span className="flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="size-4" aria-hidden /> Upload successful
                </span>
                <span>Modified {new Date(view.updatedAt).toLocaleString()}</span>
                <span>
                  Version:{' '}
                  {view.current.stepId
                    ? `after step ${(stepView(view.current.stepId)?.position ?? 0) + 1}`
                    : 'original'}
                </span>
              </p>
            ) : (
              <p className="text-sm text-slate-500">Upload a document to start.</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-1 lg:border-l lg:border-border lg:pl-4">
          {doc ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setReplaceOpen(true)}>
                <Repeat className="size-4" aria-hidden /> Replace File
              </Button>
              <a
                className="inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary-surface"
                href={fileUrl(view.id, doc.id, true)}
              >
                <Download className="size-4" aria-hidden /> Download Original
              </a>
              {view.sourceDocumentId ? (
                <Link
                  className="inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary-surface"
                  href={`/app/documents/${view.sourceDocumentId}`}
                >
                  <Info className="size-4" aria-hidden /> View Details
                </Link>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setRenaming(true)}>
                <Pencil className="size-4" aria-hidden /> Rename
              </Button>
            </>
          ) : (
            <UploadButton busy={busy === 'upload'} onFile={(f) => void upload(f)} />
          )}
        </div>
        <SaveBadge state={saveState} />
      </section>

      {/* ---- Available tools ---- */}
      <section aria-labelledby="tools-h" className="flex flex-col gap-2">
        <h2 id="tools-h" className="font-serif text-xl text-heading">
          Available Tools for This Document
        </h2>
        <div className="flex gap-2 overflow-x-auto pb-2" role="list">
          {tools.map((t) => {
            const inFlow = steps.some((s) => s.tool === t.slug);
            const isActive = active?.tool === t.slug;
            const off = t.status === 'unavailable' || t.status === 'unsupported_format';
            return (
              <div role="listitem" key={t.slug} className="shrink-0">
                <button
                  type="button"
                  onClick={() => addTool(t.slug)}
                  aria-pressed={isActive}
                  aria-describedby={t.reason ? `why-${t.slug}` : undefined}
                  className={cn(
                    'flex h-full w-36 flex-col items-center gap-1.5 rounded-2xl border bg-white px-2 py-3 text-center transition',
                    isActive
                      ? 'border-gold ring-2 ring-gold/40'
                      : inFlow
                        ? 'border-gold/50'
                        : 'border-border hover:border-gold/60',
                    off && 'opacity-60',
                  )}
                >
                  <ToolIcon name={t.icon} color={t.iconColor} />
                  <span className="text-sm font-semibold leading-tight text-heading">{t.name}</span>
                  <span className="line-clamp-3 text-[11px] leading-snug text-slate-500">
                    {t.description}
                  </span>
                  <span className="mt-auto rounded-full bg-soft-gold/50 px-2 py-0.5 text-xs font-semibold text-heading">
                    {fmtCredits(t.credits)}
                  </span>
                  {t.reason ? (
                    <span id={`why-${t.slug}`} className="text-[10px] leading-tight text-slate-500">
                      {t.reason}
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* ---- Build Your Workflow ---- */}
      <section
        aria-labelledby="flow-h"
        className="flex flex-col gap-3 rounded-2xl border border-border bg-soft-gold/10 p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <Layers className="size-7 text-gold" aria-hidden />
            <div>
              <h2 id="flow-h" className="font-serif text-xl text-heading">
                Build Your Workflow
              </h2>
              <p className="text-sm text-slate-500">
                Chain multiple tools for this document and run them in sequence.
              </p>
            </div>
          </div>
          <p className="flex items-center gap-1 text-xs text-slate-500">
            <Info className="size-4" aria-hidden /> Charges apply only when you run a tool.
          </p>
        </div>
        {steps.length ? (
          <ol className="flex items-stretch gap-2 overflow-x-auto pb-1" aria-label="Workflow steps">
            {steps.map((s, i) => {
              const sv = stepView(s.id);
              const t = tools.find((x) => x.slug === s.tool);
              return (
                <li
                  key={s.id}
                  className="flex shrink-0 items-center gap-2"
                  draggable={!progress}
                  onDragStart={() => setDragIndex(i)}
                  onDragOver={(e) => dragIndex !== null && e.preventDefault()}
                  onDrop={() => {
                    if (dragIndex !== null) moveStep(dragIndex, i);
                    setDragIndex(null);
                  }}
                >
                  {i > 0 ? (
                    <ArrowRight className="size-5 shrink-0 text-slate-400" aria-hidden />
                  ) : null}
                  <div
                    className={cn(
                      'flex w-72 flex-col gap-2 rounded-xl border bg-white p-3',
                      s.id === activeId ? 'border-gold ring-2 ring-gold/30' : 'border-border',
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <GripVertical
                        className="mt-2 size-4 shrink-0 cursor-grab text-slate-400"
                        aria-hidden
                      />
                      {t ? <ToolIcon name={t.icon} color={t.iconColor} size="sm" /> : null}
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        onClick={() => select(s.id)}
                        aria-label={`Step ${i + 1}: ${t?.name ?? s.tool}. Select to edit settings.`}
                      >
                        <span className="block truncate text-sm font-semibold text-heading">
                          {i + 1}. {t?.name ?? s.tool}
                        </span>
                        <span className="block truncate text-xs text-slate-500">
                          {sv?.message ?? t?.description}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${t?.name ?? 'step'}`}
                        className="rounded p-1 text-slate-500 hover:bg-blush"
                        onClick={() => removeStep(s.id)}
                        disabled={Boolean(progress)}
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {sv ? (
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                            STATE_TONE[sv.state],
                          )}
                        >
                          {progress?.current === s.id ? 'Processing…' : STATE_LABEL[sv.state]}
                        </span>
                      ) : (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                          Saving…
                        </span>
                      )}
                      <span className="rounded-full bg-soft-gold/50 px-2 py-0.5 text-[11px] font-semibold text-heading">
                        {sv?.state === 'completed'
                          ? `${sv.creditsCharged} charged`
                          : fmtCredits(sv?.credits ?? t?.credits)}
                        {sv?.estimate ? ' (est.)' : ''}
                      </span>
                      <span className="ml-auto flex">
                        <button
                          type="button"
                          className="rounded p-1 text-slate-500 hover:bg-blush disabled:opacity-30"
                          aria-label="Move earlier"
                          disabled={i === 0 || Boolean(progress)}
                          onClick={() => moveStep(i, i - 1)}
                        >
                          <ChevronLeft className="size-4" />
                        </button>
                        <button
                          type="button"
                          className="rounded p-1 text-slate-500 hover:bg-blush disabled:opacity-30"
                          aria-label="Move later"
                          disabled={i === steps.length - 1 || Boolean(progress)}
                          onClick={() => moveStep(i, i + 1)}
                        >
                          <ChevronRight className="size-4" />
                        </button>
                        {s.tool !== 'send-for-signature' ? (
                          <button
                            type="button"
                            className="rounded p-1 text-slate-500 hover:bg-blush"
                            aria-label="Duplicate step"
                            onClick={() => duplicateStep(s.id)}
                          >
                            <Copy className="size-4" />
                          </button>
                        ) : null}
                      </span>
                    </div>
                    {sv?.state === 'needs_selection' && s.input.from === 'step' ? (
                      <PartPicker
                        upstream={stepView(s.input.stepId ?? null)}
                        value={s.input.parts}
                        onChange={(parts) => chooseParts(s.id, parts)}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="rounded-xl border border-dashed border-border p-4 text-sm text-slate-500">
            Choose a tool above to start. Add more to run them one after another on the same
            document.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAddOpen((o) => !o)}
              aria-expanded={addOpen}
            >
              <Plus className="size-4" aria-hidden /> Add Another Tool
            </Button>
            {addOpen ? (
              <div className="absolute z-20 mt-1 max-h-72 w-64 overflow-y-auto rounded-xl border border-border bg-white p-1 shadow-lg">
                {tools
                  .filter((t) => t.status !== 'unavailable' && t.status !== 'unsupported_format')
                  .map((t) => (
                    <button
                      key={t.slug}
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-blush"
                      onClick={() => {
                        setAddOpen(false);
                        addTool(t.slug);
                      }}
                    >
                      <ToolIcon name={t.icon} color={t.iconColor} size="sm" />
                      <span className="flex-1">{t.name}</span>
                      <span className="text-xs text-slate-500">{t.credits ?? '–'}</span>
                    </button>
                  ))}
              </div>
            ) : null}
          </div>
          <span className="ml-auto text-sm font-semibold text-heading">Total Estimated Cost:</span>
          <span className="rounded-full bg-soft-gold/60 px-3 py-1 font-serif text-lg text-heading">
            {quote.total.toLocaleString('en-US')} Credits{quote.estimate ? ' (est.)' : ''}
          </span>
          {quote.signingCredits && sendStep ? (
            <span className="text-xs text-slate-500">
              + Send for Signature {quote.signingCredits}, charged when sent
            </span>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => change([])}
            disabled={!steps.length || Boolean(progress)}
          >
            Clear Flow
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void openRun('current')}
            disabled={!activeId || Boolean(progress)}
          >
            <Play className="size-4" aria-hidden /> Run Current Tool
          </Button>
          <Button
            variant="gold"
            size="sm"
            onClick={() => void openRun('all')}
            disabled={!steps.length || Boolean(progress)}
          >
            <FastForward className="size-4" aria-hidden /> Run Entire Workflow
          </Button>
        </div>
        {steps.length ? (
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPresetOpen(true)}>
              <Save className="size-4" aria-hidden /> Save as preset
            </Button>
          </div>
        ) : null}
      </section>

      {/* ---- Working area ---- */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_360px]">
        <div className="flex min-w-0 flex-col gap-2">
          {viewerFiles.length > 1 ? (
            <label className="flex items-center gap-2 text-sm">
              <span className="font-semibold text-heading">Showing</span>
              <select
                className="h-9 rounded-lg border border-border px-2"
                value={preview}
                onChange={(e) => setPreview(e.target.value)}
              >
                <option value="auto">
                  {shownIsActiveInput
                    ? 'Working draft (input of the selected tool)'
                    : 'Last completed version'}
                </option>
                {viewerFiles.map((f) => (
                  <option key={f.file.id} value={f.file.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <DocumentViewer
            workflow={view}
            file={shownFile}
            overlay={overlay}
            heading={shownFile?.name ?? 'No file'}
          />
        </div>

        <aside className="flex flex-col gap-4" aria-label="Tool settings and pricing">
          <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4">
            {active && activeView ? (
              <>
                <div className="flex items-start gap-3">
                  <ToolIcon name={activeView.icon} color={activeView.iconColor} />
                  <div className="min-w-0 flex-1">
                    <h2 className="font-serif text-lg text-heading">{activeView.name} Settings</h2>
                    <p className="text-xs text-slate-500">
                      {tools.find((t) => t.slug === active.tool)?.description}
                    </p>
                  </div>
                  <span className="rounded-full bg-soft-gold/50 px-2 py-0.5 text-[11px] font-semibold text-heading">
                    Current Tool
                  </span>
                </div>
                {activeView.state === 'completed' ? (
                  <p className="rounded-lg bg-emerald-50 p-2 text-xs text-emerald-800">
                    This step is done. Changing a setting below means it (and later steps) will need
                    a new run.
                  </p>
                ) : activeView.message ? (
                  <p className="flex gap-1 rounded-lg bg-blush p-2 text-xs text-heading">
                    <AlertTriangle className="size-4 shrink-0 text-amber-600" aria-hidden />
                    {activeView.message}
                  </p>
                ) : null}
                <ToolSettings
                  step={activeView}
                  settings={active.settings}
                  set={setActiveSettings}
                  pageCount={activeView.inputFiles?.[0]?.pageCount ?? 0}
                  pen={pen}
                  setPen={setPen}
                  undo={undo}
                  redo={redo}
                  canUndo={Boolean(history[active.id]?.past.length)}
                  canRedo={Boolean(history[active.id]?.future.length)}
                  selected={selectedObj}
                  setSelected={setSelectedObj}
                  onAddFile={async (f) => {
                    setBusy('upload');
                    try {
                      await flush();
                      adopt(await uploadStepFile(view.id, active.id, f));
                    } catch (e) {
                      setNotice({
                        tone: 'error',
                        text: e instanceof Error ? e.message : 'Upload failed.',
                      });
                    } finally {
                      setBusy(null);
                    }
                  }}
                  onAddDocument={async () => {
                    await flush();
                    setDocPicker('merge');
                  }}
                  onRemoveFile={async (fileId) => {
                    try {
                      await flush();
                      adopt(await removeStepFile(view.id, active.id, fileId));
                    } catch (e) {
                      setNotice({
                        tone: 'error',
                        text: e instanceof Error ? e.message : 'Could not remove.',
                      });
                    }
                  }}
                  secrets={secrets[active.id] ?? {}}
                  setSecret={(k, v) =>
                    setSecrets((s) => ({ ...s, [active.id]: { ...(s[active.id] ?? {}), [k]: v } }))
                  }
                />
                <div className="flex gap-2 border-t border-border pt-3">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setActiveSettings(defaultSettings(active.tool))}
                  >
                    Reset Configuration
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-500">Select a tool to see its settings here.</p>
            )}
          </section>

          <section
            aria-labelledby="price-h"
            className="flex flex-col gap-2 rounded-2xl border border-gold/50 bg-soft-gold/15 p-4"
          >
            <h2 id="price-h" className="flex items-center gap-2 font-serif text-lg text-heading">
              <Coins className="size-5 text-gold" aria-hidden /> Pricing Summary
            </h2>
            <Row
              k={`Current Tool Cost${activeView ? ` (${activeView.name})` : ''}`}
              v={activeView?.state === 'completed' ? 'Done' : fmtCredits(activeCredits)}
            />
            <Row
              k={`Workflow Total (${workSteps.filter((s) => s.state !== 'completed').length} to run)`}
              v={`${quote.total.toLocaleString('en-US')} Credits${quote.estimate ? ' (est.)' : ''}`}
            />
            {quote.creditsOn ? (
              <>
                <Row
                  k="Available Credits"
                  v={
                    quote.available === null
                      ? 'Ask your admin'
                      : `${quote.available.toLocaleString('en-US')} Credits`
                  }
                  strong
                />
                {quote.shortfall > 0 ? (
                  <Row
                    k="Credits Required"
                    v={`${quote.shortfall.toLocaleString('en-US')} more`}
                    warn
                  />
                ) : null}
              </>
            ) : (
              <p className="text-xs text-slate-500">
                Document Credits are not switched on here, so runs are free.
              </p>
            )}
            {allDone && sendStep ? (
              <Button
                variant="gold"
                className="mt-2 w-full"
                loading={busy === 'send'}
                onClick={() => void sendForSigning()}
              >
                Continue to Send for Signature <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : quote.shortfall > 0 && quote.canSpend ? (
              <Button
                variant="gold"
                className="mt-2 w-full"
                onClick={() => setNeedCredits({ required: quote.total })}
              >
                <Coins className="size-4" aria-hidden /> Buy Credits
              </Button>
            ) : (
              <Button
                variant="gold"
                className="mt-2 w-full"
                disabled={!steps.length || Boolean(progress) || allDone}
                onClick={() => void openRun('all')}
              >
                {allDone ? 'All steps done' : 'Continue'}{' '}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
          </section>

          {allDone ? (
            <Completion
              view={view}
              busy={busy}
              onSave={(id) => void saveToDocuments(id)}
              onRestart={() => router.push('/app/tools/workspace')}
            />
          ) : null}
        </aside>
      </div>

      {/* ---- Dialogs ---- */}
      <RunConfirm
        open={Boolean(confirm)}
        view={view}
        ids={confirm?.ids ?? []}
        secrets={secrets}
        setSecret={(id, k, v) => setSecrets((s) => ({ ...s, [id]: { ...(s[id] ?? {}), [k]: v } }))}
        onCancel={() => setConfirm(null)}
        onRun={(approved) => void execute(confirm!.ids, approved)}
        onBuy={(required) => {
          setConfirm(null);
          setNeedCredits({ required });
        }}
      />
      <RunProgress progress={progress} view={view} />
      <BuyCredits
        open={Boolean(needCredits)}
        onClose={() => setNeedCredits(null)}
        required={needCredits?.required ?? 0}
        available={quote.available}
        returnPath={`/app/tools/workspace?w=${view.id}`}
      />
      <Modal
        open={replaceOpen}
        onClose={() => setReplaceOpen(false)}
        title="Replace the file?"
        size="sm"
      >
        <div className="flex flex-col gap-3 text-sm">
          {view.steps.some((s) => s.state === 'completed') || steps.length ? (
            <p>
              Your workflow is saved. Replacing the file keeps your tools and settings, but results
              made from the old file will need a new run (and its credits).
            </p>
          ) : (
            <p>Choose another file to work on.</p>
          )}
          <UploadButton
            label="Replace and review workflow"
            busy={busy === 'upload'}
            onFile={(f) => {
              setReplaceOpen(false);
              void upload(f, 'replace');
            }}
          />
          {documents.length ? (
            <Button
              variant="secondary"
              onClick={() => {
                setReplaceOpen(false);
                setDocPicker('replace');
              }}
            >
              Use one of my documents instead
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => setReplaceOpen(false)}>
            Cancel
          </Button>
        </div>
      </Modal>
      <PresetDialog
        open={presetOpen}
        onClose={() => setPresetOpen(false)}
        workflowId={view.id}
        onSaved={(n) => setNotice({ tone: 'success', text: `Saved preset “${n}”.` })}
      />
      <DocPicker
        open={docPicker !== null}
        documents={documents}
        onClose={() => setDocPicker(null)}
        onPick={(id) => void pickDocument(id)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function Header({ subtitle }: { subtitle: string }) {
  return (
    <div>
      <h1 className="font-serif text-4xl text-heading">Document Workspace</h1>
      <p className="mt-1 text-sm text-slate-600">{subtitle}</p>
      <Link
        href="/app/tools/workspace/history"
        className="mt-1 inline-block text-sm font-semibold text-primary hover:underline"
      >
        Workflow History
      </Link>
    </div>
  );
}

function Notice({
  notice,
  onClose,
  action,
}: {
  notice: { tone: 'info' | 'error' | 'success'; text: string };
  onClose?: () => void;
  action?: React.ReactNode;
}) {
  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-xl border px-4 py-3 text-sm',
        notice.tone === 'error'
          ? 'border-red-200 bg-red-50 text-red-800'
          : notice.tone === 'success'
            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-gold/40 bg-soft-gold/20 text-heading',
      )}
    >
      {notice.tone === 'error' ? (
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : notice.tone === 'success' ? (
        <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      )}
      <span className="flex-1">{notice.text}</span>
      {action}
      {onClose ? (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onClose}
          className="rounded p-0.5 hover:bg-black/5"
        >
          <X className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

function SaveBadge({ state }: { state: SaveState }) {
  const text = {
    saved: 'All changes saved',
    pending: 'Pending changes',
    saving: 'Saving…',
    error: 'Save failed',
    conflict: 'Changed in another tab',
  }[state];
  return (
    <span
      aria-live="polite"
      className={cn(
        'shrink-0 text-xs',
        state === 'error' || state === 'conflict' ? 'text-red-700' : 'text-slate-500',
      )}
    >
      {text}
    </span>
  );
}

function Row({ k, v, strong, warn }: { k: string; v: string; strong?: boolean; warn?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span className="text-slate-600">{k}</span>
      <span
        className={cn(
          'font-semibold text-heading',
          strong && 'rounded-full bg-emerald-50 px-2 text-emerald-800',
          warn && 'text-red-700',
        )}
      >
        {v}
      </span>
    </div>
  );
}

function UploadButton({
  onFile,
  busy,
  label = 'Upload a document',
}: {
  onFile: (f: File) => void;
  busy: boolean;
  label?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button size="sm" loading={busy} onClick={() => ref.current?.click()}>
        <Upload className="size-4" aria-hidden /> {label}
      </Button>
      <input
        ref={ref}
        type="file"
        className="sr-only"
        aria-label={label}
        accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
    </>
  );
}

function EmptyUpload({
  onFile,
  onDocuments,
  hasDocuments,
  busy,
  pct,
  maxMb,
  initialTool,
}: {
  onFile: (f: File) => void;
  onDocuments: () => void;
  hasDocuments: boolean;
  busy: boolean;
  pct: number | null;
  maxMb: number;
  initialTool: string | null;
}) {
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <section
      aria-labelledby="upload-h"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) onFile(f);
      }}
      className={cn(
        'flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed bg-white px-6 py-14 text-center',
        over ? 'border-gold bg-soft-gold/20' : 'border-border',
      )}
    >
      <span className="flex size-16 items-center justify-center rounded-2xl bg-soft-gold/40">
        <Upload className="size-8 text-heading" aria-hidden />
      </span>
      <h2 id="upload-h" className="font-serif text-2xl text-heading">
        Upload a Document to Get Started
      </h2>
      <p className="max-w-lg text-sm text-slate-600">
        Upload once, then edit, convert, organize, secure, and sign your document using multiple
        tools.
        {initialTool ? ' The tool you chose will be ready when the upload finishes.' : ''}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button loading={busy} onClick={() => ref.current?.click()}>
          <Upload className="size-4" aria-hidden /> Browse device
        </Button>
        {hasDocuments ? (
          <Button variant="secondary" onClick={onDocuments} disabled={busy}>
            Select from My Documents
          </Button>
        ) : null}
      </div>
      {pct !== null ? (
        <div className="w-64" aria-live="polite">
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full bg-gold transition-all"
              style={{ width: `${Math.round(pct * 100)}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {pct < 1 ? `Uploading… ${Math.round(pct * 100)}%` : 'Checking the file…'}
          </p>
        </div>
      ) : null}
      <p className="text-xs text-slate-500">
        PDF, Word, Excel, PowerPoint, JPG or PNG, up to {maxMb} MB. Word, Excel and PowerPoint need
        Convert to PDF before PDF tools.
      </p>
      <input
        ref={ref}
        type="file"
        className="sr-only"
        aria-label="Choose a file to upload"
        accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
    </section>
  );
}

function PartPicker({
  upstream,
  value,
  onChange,
}: {
  upstream: StepView | null;
  value: number[] | undefined;
  onChange: (parts: number[]) => void;
}) {
  if (!upstream?.outputs.length) return null;
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-semibold text-heading">Continue with</span>
      <select
        className="h-8 rounded-lg border border-border px-2"
        value={value?.[0] ?? ''}
        onChange={(e) => onChange([Number(e.target.value)])}
      >
        <option value="" disabled>
          Choose a file…
        </option>
        {upstream.outputs.map((f, i) => (
          <option key={f.id} value={i}>
            {f.name} ({f.pageCount} pp)
          </option>
        ))}
      </select>
    </label>
  );
}

function RunConfirm({
  open,
  view,
  ids,
  secrets,
  setSecret,
  onCancel,
  onRun,
  onBuy,
}: {
  open: boolean;
  view: WorkflowView;
  ids: string[];
  secrets: Record<string, Record<string, string>>;
  setSecret: (id: string, k: string, v: string) => void;
  onCancel: () => void;
  onRun: (approved: Record<string, number | null>) => void;
  onBuy: (required: number) => void;
}) {
  const rows = ids.map((id) => view.steps.find((s) => s.id === id)!).filter(Boolean);
  const total = rows.reduce((n, s) => n + (s.credits ?? 0), 0);
  const q = view.quote;
  const short = q.creditsOn && q.available !== null && total > q.available;
  const missing = rows.some((s) =>
    s.secrets.some((k) => !secrets[s.id]?.[k] && s.settings.mode !== 'unlock'),
  );
  return (
    <Modal open={open} onClose={onCancel} title="Review and authorize" size="sm">
      <div className="flex flex-col gap-3 text-sm">
        <table className="w-full text-left">
          <thead>
            <tr className="text-xs text-slate-500">
              <th className="py-1 font-medium">Step</th>
              <th className="py-1 text-right font-medium">Credits</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-border">
                <td className="py-1.5">
                  {s.position + 1}. {s.name}
                  {s.providerMode === 'mock' ? (
                    <span className="block text-xs text-slate-500">Sample output, not charged</span>
                  ) : null}
                  {s.estimate ? (
                    <span className="block text-xs text-slate-500">
                      Estimate: pages known after earlier steps
                    </span>
                  ) : null}
                </td>
                <td className="py-1.5 text-right font-semibold">
                  {(s.credits ?? 0).toLocaleString('en-US')}
                </td>
              </tr>
            ))}
            <tr className="border-t-2 border-heading">
              <td className="py-1.5 font-semibold">Total</td>
              <td className="py-1.5 text-right font-serif text-lg">
                {total.toLocaleString('en-US')}
              </td>
            </tr>
          </tbody>
        </table>
        {q.creditsOn ? (
          <p className="text-slate-600">
            Available: {q.available?.toLocaleString('en-US') ?? '–'} credits
            {q.available !== null
              ? ` · After: ${(q.available - total).toLocaleString('en-US')}`
              : ''}
          </p>
        ) : (
          <p className="text-slate-600">Document Credits are off here: nothing is charged.</p>
        )}
        {rows
          .filter((s) => s.secrets.length && s.settings.mode !== 'unlock')
          .map((s) => (
            <label key={s.id} className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-heading">Password for {s.name}</span>
              <input
                type="password"
                autoComplete="new-password"
                className="h-9 rounded-lg border border-border px-3"
                value={secrets[s.id]?.password ?? ''}
                onChange={(e) => setSecret(s.id, 'password', e.target.value)}
              />
            </label>
          ))}
        <p className="text-xs text-slate-500">
          Each step is charged only after its result is ready. A failed step is not charged, and a
          price above what you approve here will not be charged without asking you again.
        </p>
        {short ? (
          <Button variant="gold" onClick={() => onBuy(total)}>
            <Coins className="size-4" aria-hidden /> Add Document Credits
          </Button>
        ) : (
          <Button
            variant="gold"
            disabled={missing}
            onClick={() => onRun(Object.fromEntries(rows.map((s) => [s.id, s.credits])))}
          >
            <Play className="size-4" aria-hidden /> Authorize and run
            {q.creditsOn ? ` (${total.toLocaleString('en-US')} credits)` : ''}
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}

function RunProgress({
  progress,
  view,
}: {
  progress: null | { ids: string[]; done: string[]; current: string | null };
  view: WorkflowView;
}) {
  if (!progress) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-40 w-80 rounded-2xl border border-gold/50 bg-white p-4 shadow-xl"
    >
      <p className="mb-2 font-semibold text-heading">Running your workflow</p>
      <ol className="flex flex-col gap-1 text-sm">
        {progress.ids.map((id) => {
          const s = view.steps.find((x) => x.id === id);
          const done = progress.done.includes(id);
          const now = progress.current === id && !done;
          return (
            <li key={id} className="flex items-center gap-2">
              {done ? (
                <CheckCircle2 className="size-4 text-emerald-600" aria-hidden />
              ) : now ? (
                <Loader2
                  className="size-4 animate-spin text-gold motion-reduce:animate-none"
                  aria-hidden
                />
              ) : (
                <span className="size-4 rounded-full border border-border" aria-hidden />
              )}
              <span>{s?.name ?? 'Step'}</span>
              <span className="ml-auto text-xs text-slate-500">
                {done ? 'Done' : now ? 'Processing' : 'Queued'}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-xs text-slate-500">
        You can leave this page; finished results are kept.
      </p>
    </div>
  );
}

function BuyCredits({
  open,
  onClose,
  required,
  available,
  returnPath,
}: {
  open: boolean;
  onClose: () => void;
  required: number;
  available: number | null;
  returnPath: string;
}) {
  const [state, buy, buying] = useActionState(buyDocumentCreditsAction, null);
  const shortfall = Math.max(0, required - (available ?? 0));
  const packs = [500, 1000, 5000, 10000, 50000].filter((p) => p >= shortfall).slice(0, 4);
  const [credits, setCredits] = useState<number | null>(null);
  const chosen = credits ?? packs[0] ?? 500;
  return (
    <Modal open={open} onClose={onClose} title="Add Document Credits" size="sm">
      <form action={buy} className="flex flex-col gap-3 text-sm">
        <input type="hidden" name="returnPath" value={returnPath} />
        <div className="grid grid-cols-3 gap-2 rounded-xl bg-blush p-3 text-center">
          <div>
            <p className="text-xs text-slate-500">Available</p>
            <p className="font-semibold text-heading">{(available ?? 0).toLocaleString('en-US')}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Required</p>
            <p className="font-semibold text-heading">{required.toLocaleString('en-US')}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Shortfall</p>
            <p className="font-semibold text-red-700">{shortfall.toLocaleString('en-US')}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(packs.length ? packs : [Math.max(500, shortfall)]).map((p) => (
            <label
              key={p}
              className={cn(
                'cursor-pointer rounded-xl border p-3 text-center',
                chosen === p ? 'border-gold bg-soft-gold/30' : 'border-border',
              )}
            >
              <input
                type="radio"
                name="credits"
                value={p}
                className="sr-only"
                checked={chosen === p}
                onChange={() => setCredits(p)}
              />
              <span className="block font-semibold text-heading">
                {p.toLocaleString('en-US')} credits
              </span>
              <span className="text-xs text-slate-500">{money(p)} USD before any tax</span>
            </label>
          ))}
        </div>
        <Button type="submit" variant="gold" loading={buying}>
          <Coins className="size-4" aria-hidden /> Continue to payment
        </Button>
        {state && !state.ok ? <p className="text-xs text-red-700">{state.message}</p> : null}
        <p className="text-xs text-slate-500">
          You come back to this workflow with your document, tools and settings as they are. Nothing
          runs until you choose to run it.
        </p>
      </form>
    </Modal>
  );
}

function Completion({
  view,
  busy,
  onSave,
  onRestart,
}: {
  view: WorkflowView;
  busy: string | null;
  onSave: (fileId?: string) => void;
  onRestart: () => void;
}) {
  const work = view.steps.filter((s) => !s.billedBySigning);
  const charged = work.reduce((n, s) => n + s.creditsCharged, 0);
  const files = view.current.files;
  return (
    <section
      aria-labelledby="done-h"
      className="flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4"
    >
      <h2 id="done-h" className="flex items-center gap-2 font-serif text-lg text-heading">
        <CheckCircle2 className="size-5 text-emerald-600" aria-hidden /> Workflow complete
      </h2>
      <p className="text-sm text-slate-600">
        {work.length} tool{work.length === 1 ? '' : 's'} run · {charged.toLocaleString('en-US')}{' '}
        credits charged · {files.length} file{files.length === 1 ? '' : 's'}
      </p>
      <ul className="flex flex-col gap-1 text-sm">
        {files.map((f) => (
          <li key={f.id} className="flex items-center gap-2 rounded-lg bg-white px-2 py-1">
            <FileText className="size-4 text-slate-500" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-xs text-slate-500">
              {f.pageCount ? `${f.pageCount} pp · ` : ''}
              {fmtBytes(f.sizeBytes)}
            </span>
            <a
              className="text-primary"
              aria-label={`Download ${f.name}`}
              href={fileUrl(view.id, f.id, true)}
            >
              <Download className="size-4" />
            </a>
            {f.group === 'pdf' && files.length > 1 ? (
              <button
                type="button"
                className="text-xs text-primary underline"
                onClick={() => onSave(f.id)}
              >
                Save
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {files.length > 1 ? (
          <a
            className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-white px-3 text-sm font-semibold text-heading hover:bg-blush"
            href={`/api/tools/workflows/${view.id}/zip`}
          >
            <Download className="size-4" aria-hidden /> Download all (ZIP)
          </a>
        ) : null}
        {files.length === 1 && files[0]!.group === 'pdf' ? (
          <Button size="sm" variant="secondary" loading={busy === 'save'} onClick={() => onSave()}>
            <Save className="size-4" aria-hidden /> Save to Documents
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onRestart}>
          Start Another Workflow
        </Button>
      </div>
    </section>
  );
}

function PresetDialog({
  open,
  onClose,
  workflowId,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  workflowId: string;
  onSaved: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'personal' | 'workspace'>('personal');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="Save as preset" size="sm">
      <form
        className="flex flex-col gap-3 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await savePreset(workflowId, { name: name.trim(), scope });
            onSaved(name.trim());
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-heading">Name</span>
          <input
            required
            maxLength={80}
            className="h-9 rounded-lg border border-border px-3"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Prepare Contract for Signing"
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            checked={scope === 'personal'}
            onChange={() => setScope('personal')}
          />{' '}
          Just me
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            checked={scope === 'workspace'}
            onChange={() => setScope('workspace')}
          />{' '}
          Everyone in this workspace
        </label>
        <p className="text-xs text-slate-500">
          Saves the tools and settings only: no files and no passwords.
        </p>
        {error ? <p className="text-xs text-red-700">{error}</p> : null}
        <Button type="submit" loading={busy}>
          Save preset
        </Button>
      </form>
    </Modal>
  );
}

function DocPicker({
  open,
  documents,
  onClose,
  onPick,
}: {
  open: boolean;
  documents: DocOption[];
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const list = documents
    .filter((d) => d.title.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 50);
  return (
    <Modal open={open} onClose={onClose} title="Select from My Documents" size="sm">
      <div className="flex flex-col gap-2 text-sm">
        <input
          aria-label="Search documents"
          className="h-9 rounded-lg border border-border px-3"
          placeholder="Search…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {list.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-blush"
                onClick={() => onPick(d.id)}
              >
                <FileText className="size-4 text-slate-500" aria-hidden /> {d.title}
              </button>
            </li>
          ))}
          {!list.length ? <li className="px-2 py-2 text-slate-500">No documents found.</li> : null}
        </ul>
        <p className="text-xs text-slate-500">
          A copy is used. The document itself, and any signed copy, never changes.
        </p>
      </div>
    </Modal>
  );
}
