/** Lowercases and removes diacritics, so that "Café" and "cafe" compare equal. */
export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
