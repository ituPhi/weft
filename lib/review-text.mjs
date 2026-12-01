// First-pass masking only; review is still required before upload.
export function redactReviewText(text) {
  return text
    .replace(/https?:\/\/[^\s)]+/gi, "[URL omitted]")
    .replace(
      /\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,})\b/g,
      "[credential omitted]",
    );
}
