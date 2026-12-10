'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * saved    – the server has confirmed the current content
 * unsaved  – there are edits waiting for the debounce
 * saving   – a save is on its way
 * blocked  – the current content can't be saved yet (for example a missing email); kept locally
 * error    – the server refused or could not be reached after retries; kept locally
 * stale    – the draft changed in another tab or device; autosave stops until the page reloads
 */
export type SaveState = 'saved' | 'unsaved' | 'saving' | 'blocked' | 'error' | 'stale';

export type SaveOutcome =
  | { ok: true; version: string }
  | { ok: false; message: string; stale?: boolean };

interface Backup<T> {
  base: string;
  value: T;
  at: number;
  /** Which browser tab wrote it. */
  tab?: string;
}

/** Another open tab may still be working on its own backup; only offer it once it looks abandoned. */
const OTHER_TAB_GRACE_MS = 2 * 60 * 1000;
function tabId() {
  try {
    let id = window.sessionStorage.getItem('st:tab');
    if (!id) {
      id = crypto.randomUUID();
      window.sessionStorage.setItem('st:tab', id);
    }
    return id;
  } catch {
    return 'tab';
  }
}

const RETRY_DELAYS = [1000, 2000, 4000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readBackup<T>(key: string): Backup<T> | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Backup<T>) : null;
  } catch {
    return null;
  }
}
function writeBackup<T>(key: string, b: Backup<T> | null) {
  try {
    if (b) window.localStorage.setItem(key, JSON.stringify(b));
    else window.localStorage.removeItem(key);
  } catch {
    // Private mode or a full quota: the server copy is still the source of truth.
  }
}

/**
 * Saves a draft section automatically. Saves run one at a time, always with the newest content, so a
 * slow response can never overwrite newer edits. Each save names the version it started from; the
 * server refuses it if another tab changed the section (state `stale`). Edits that are not yet
 * confirmed are also kept in localStorage so a crash, refresh or lost connection can offer them back.
 */
export function useAutosave<T>({
  enabled,
  storageKey,
  initialValue,
  initialVersion,
  save,
  validate,
  delay = 800,
}: {
  enabled: boolean;
  storageKey: string;
  initialValue: T;
  initialVersion: string;
  save: (value: T, base: string) => Promise<SaveOutcome>;
  /** Returns why the content can't be saved yet, or null. */
  validate?: (value: T) => string | null;
  delay?: number;
}) {
  const [state, setStateRaw] = useState<SaveState>('saved');
  const [message, setMessage] = useState<string | null>(null);
  const stateRef = useRef<SaveState>('saved');
  const value = useRef(initialValue);
  const savedJson = useRef(JSON.stringify(initialValue));
  const version = useRef(initialVersion);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(save);
  const validateRef = useRef(validate);
  // Kept current after each render; effects in the calling component run after this one.
  useEffect(() => {
    saveRef.current = save;
    validateRef.current = validate;
  });
  const leaving = useRef(false);

  const setState = useCallback((s: SaveState, msg: string | null = null) => {
    stateRef.current = s;
    setStateRaw(s);
    setMessage(msg);
  }, []);

  const [backup, setBackup] = useState<Backup<T> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const b = readBackup<T>(storageKey);
    if (!b) return;
    if (JSON.stringify(b.value) === savedJson.current) return writeBackup(storageKey, null);
    const mine = b.tab === tabId();
    // localStorage only exists in the browser, so this can't be read during the server render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (mine || Date.now() - b.at > OTHER_TAB_GRACE_MS) setBackup(b);
  }, [enabled, storageKey]);

  const saveOnce = useCallback(async () => {
    if (stateRef.current === 'stale') return;
    const snap = value.current;
    const json = JSON.stringify(snap);
    if (json === savedJson.current) {
      setState('saved');
      writeBackup(storageKey, null);
      return;
    }
    const reason = validateRef.current?.(snap) ?? null;
    if (reason) return setState('blocked', reason);
    setState('saving');
    let outcome: SaveOutcome | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        outcome = await saveRef.current(snap, version.current);
        break;
      } catch {
        // Network failure or a server crash: retry a few times, then report it.
        if (attempt >= RETRY_DELAYS.length) break;
        await sleep(RETRY_DELAYS[attempt]!);
      }
    }
    if (!outcome) {
      return setState('error', 'We could not reach the server. Your edits are kept on this device.');
    }
    if (!outcome.ok) {
      return setState(outcome.stale ? 'stale' : 'error', outcome.message);
    }
    version.current = outcome.version;
    savedJson.current = json;
    if (JSON.stringify(value.current) === json) {
      setState('saved');
      writeBackup(storageKey, null);
    } else {
      setState('unsaved');
    }
  }, [setState, storageKey]);

  const kick = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    queue.current = queue.current.then(saveOnce, saveOnce);
    return queue.current;
  }, [saveOnce]);

  /** Call with the full new content after every edit. Structural edits pass `immediate`. */
  const update = useCallback(
    (next: T, opts: { immediate?: boolean } = {}) => {
      value.current = next;
      if (!enabled || stateRef.current === 'stale') return;
      const json = JSON.stringify(next);
      if (json === savedJson.current && stateRef.current !== 'saving') {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        // Only drop a backup this editor wrote (edits undone back to the saved copy). On first
        // render nothing was edited, and a backup from an earlier visit must survive to be offered.
        if (stateRef.current !== 'saved') writeBackup(storageKey, null);
        setState('saved');
        return;
      }
      writeBackup(storageKey, {
        base: version.current,
        value: next,
        at: Date.now(),
        tab: tabId(),
      });
      if (stateRef.current !== 'saving') setState('unsaved');
      if (timer.current) clearTimeout(timer.current);
      if (opts.immediate) void kick();
      else timer.current = setTimeout(() => void kick(), delay);
    },
    [enabled, delay, kick, setState, storageKey],
  );

  /** Saves anything pending now. Resolves true when the server has everything. */
  const flush = useCallback(async () => {
    if (!enabled) return true;
    await kick();
    return stateRef.current === 'saved';
  }, [enabled, kick]);

  const clearBackup = useCallback(() => {
    setBackup(null);
    writeBackup(storageKey, null);
  }, [storageKey]);

  /** Reloads the page without the leave warning (used after a conflict). */
  const reload = useCallback(() => {
    leaving.current = true;
    window.location.reload();
  }, []);

  // Leaving the step (unmount) saves anything still waiting for the debounce.
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        void queue.current.then(saveOnce, saveOnce);
      }
    },
    [saveOnce],
  );

  // Warn before closing or refreshing the tab while something is not saved.
  useEffect(() => {
    if (!enabled || state === 'saved') return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!leaving.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [enabled, state]);

  return {
    state,
    message,
    update,
    flush,
    retry: kick,
    reload,
    backup,
    clearBackup,
    /** The version of the last server-confirmed save. */
    version: () => version.current,
  };
}

export type Autosave<T> = ReturnType<typeof useAutosave<T>>;
