/** Two-letter initials for avatars (never a photo found elsewhere). */
export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] ?? '?';
  const b = parts.length > 1 ? parts[parts.length - 1]![0] : (parts[0]?.[1] ?? '');
  return (a + b).toUpperCase();
}

const TINTS = ['#172D4D', '#2E4A6F', '#3F5D7D', '#4B6584', '#5A6B7F', '#33475B'];
export function avatarTint(id: string) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length]!;
}
