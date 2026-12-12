import {
  ArrowDownUp,
  Combine,
  EyeOff,
  FileInput,
  FileMinus2,
  FileOutput,
  FilePlus2,
  FileStack,
  FileText,
  FormInput,
  Hash,
  LockKeyhole,
  Minimize2,
  PenLine,
  RotateCw,
  ScanText,
  Scissors,
  Signature,
  Sparkles,
  Stamp,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  ArrowDownUp,
  Combine,
  EyeOff,
  FileInput,
  FileMinus2,
  FileOutput,
  FilePlus2,
  FileStack,
  FileText,
  FormInput,
  Hash,
  LockKeyhole,
  Minimize2,
  PenLine,
  RotateCw,
  ScanText,
  Scissors,
  Signature,
  Sparkles,
  Stamp,
};

/** A tool's own icon in its own accent color (the only multi-colored element). */
export function ToolIcon({
  name,
  color,
  size = 'md',
}: {
  name: string;
  color: string;
  size?: 'sm' | 'md';
}) {
  const Icon = ICONS[name] ?? FileText;
  return (
    <span
      className={
        size === 'sm'
          ? 'flex size-8 shrink-0 items-center justify-center rounded-lg'
          : 'flex size-10 shrink-0 items-center justify-center rounded-xl'
      }
      style={{ backgroundColor: `${color}1A`, color }}
      aria-hidden
    >
      <Icon className={size === 'sm' ? 'size-4' : 'size-5'} />
    </span>
  );
}
