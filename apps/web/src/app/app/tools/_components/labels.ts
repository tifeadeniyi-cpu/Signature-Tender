/** Display names for workspace tools and recorded operations. */
export const TOOL_NAMES: Record<string, string> = {
  merge: 'Merge PDF',
  split: 'Split PDF',
  organize: 'Organize Pages',
  compress: 'Compress PDF',
};

const OPERATION_LABELS: Record<string, string> = {
  merge: 'Merged',
  split: 'Split',
  organize: 'Pages organized',
  rotate: 'Pages rotated',
  delete_pages: 'Pages deleted',
  extract_pages: 'Pages extracted',
  compress: 'Compressed',
};

export function activityLabel(operation: string) {
  return OPERATION_LABELS[operation] ?? operation;
}

/** Workspace URL for a tool or catalog slug. */
export function toolHref(slug: string) {
  return `/app/tools/${slug}`;
}
