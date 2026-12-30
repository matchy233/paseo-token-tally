// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): redactedPlaceholder of
// apps/web/src/components/settings/RedactedSensitiveText.tsx.

const REDACTED_TEXT_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** T3's placeholder, ported unchanged (lines 7-26 of RedactedSensitiveText.tsx): same length, `@ . - _` kept, the rest scrambled, stable for one value. */
export function redactedPlaceholder(value: string): string {
  let state = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    state ^= value.charCodeAt(index);
    state = Math.imul(state, 0x01000193);
  }

  const nextChar = () => {
    state = Math.imul(state ^ (state >>> 13), 0x85ebca6b);
    state = Math.imul(state ^ (state >>> 16), 0xc2b2ae35);
    return REDACTED_TEXT_ALPHABET[Math.abs(state) % REDACTED_TEXT_ALPHABET.length] ?? "x";
  };

  return Array.from(value, (char) => {
    if (char === "@" || char === "." || char === "-" || char === "_") return char;
    return nextChar();
  }).join("");
}

export interface TextPart {
  readonly text: string;
  readonly sensitive: boolean;
}

const EMAIL = /([^\s()<>,;:"'@]+@[^\s()<>,;:"'@]+)/g;

/** `text` cut into plain runs and email addresses, in order; joining the parts gives `text` back. */
export function sensitiveParts(text: string): TextPart[] {
  // Splitting by a pattern in brackets puts what it matched at every odd place.
  return text
    .split(EMAIL)
    .map((part, index) => ({ text: part, sensitive: index % 2 === 1 }))
    .filter((part) => part.text !== "");
}

/** Replaces every sensitive run (e.g. email addresses) in `text` with a deterministic placeholder. */
export function redactText(text: string): string {
  return text.replace(EMAIL, redactedPlaceholder);
}
