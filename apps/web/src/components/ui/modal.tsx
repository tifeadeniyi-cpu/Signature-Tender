'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';

/**
 * Modal built on the native <dialog>: focus stays inside, Escape closes (unless `onCancel`
 * returns false, e.g. to protect unsaved edits) and focus returns to the opener afterwards.
 */
export function Modal({
  open,
  onClose,
  title,
  titleId,
  children,
  size = 'md',
  headerExtra,
  navy = false,
  onCancel,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  titleId?: string;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  headerExtra?: ReactNode;
  /** Midnight-navy title bar (detail views). */
  navy?: boolean;
  /** Return false to keep the dialog open (for example when edits are unsaved). */
  onCancel?: () => boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      d.showModal();
    } else if (!open && d.open) {
      d.close();
      (opener.current as HTMLElement | null)?.focus?.();
    }
  }, [open]);
  const id = titleId ?? 'modal-title';
  const width = {
    sm: 'max-w-md',
    md: 'max-w-2xl',
    lg: 'max-w-5xl',
    xl: 'max-w-[1400px] w-[92vw]',
  }[size];
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        if (onCancel && onCancel() === false) return;
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && (!onCancel || onCancel() !== false)) onClose();
      }}
      className={cn(
        'm-auto max-h-[100dvh] w-full overflow-hidden rounded-none p-0 shadow-2xl backdrop:bg-primary/60 backdrop:backdrop-blur-[2px] sm:max-h-[94vh] sm:rounded-2xl',
        width,
        className,
      )}
    >
      {open ? (
        <div className="flex max-h-[100dvh] flex-col sm:max-h-[94vh]">
          <div
            className={cn(
              'flex shrink-0 items-center justify-between gap-3 px-5 py-3.5 sm:px-6',
              navy ? 'bg-primary text-white' : 'border-b border-border bg-white',
            )}
          >
            <h2
              id={id}
              className={cn('font-display text-2xl', navy ? 'text-white' : 'text-heading')}
            >
              {title}
            </h2>
            <div className="flex items-center gap-2">
              {headerExtra}
              <button
                type="button"
                onClick={() => {
                  if (onCancel && onCancel() === false) return;
                  onClose();
                }}
                aria-label="Close"
                className={cn('rounded-full p-1.5', navy ? 'hover:bg-white/10' : 'hover:bg-cream')}
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto bg-white">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}
