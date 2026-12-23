// Deterministic Unicode word and character counting for en-US and pt-BR.

const WORD_REGEX = /\p{L}[\p{L}\p{N}'\u2019-]*|\p{N}+(?:[.,]\p{N}+)*(?:%|x|ms|s|k|m)?/gu;

export function tokenizeWords(text: string): string[] {
  const matches = text.match(WORD_REGEX);
  return matches ?? [];
}

export function countWords(text: string): number {
  return tokenizeWords(text).length;
}

export function countChars(text: string): number {
  const collapsed = text.trim().replace(/\s+/g, " ");
  return [...collapsed].length;
}

export function normalizeWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}
