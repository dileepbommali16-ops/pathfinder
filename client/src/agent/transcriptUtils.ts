export function dedupeLiveTranscript(text: string): string {
  if (!text) return "";

  const cleaned = text
    .split("|||")[0]
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g, " ")
    .replace(/[*_`~#>]/g, " ")
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/\b([A-Za-z]{2,})(?:\s+\1\b)+/gi, "$1");

  const content = cleaned.trimEnd();
  const trailingWhitespace = cleaned.slice(content.length);
  const sentenceParts: string[] = [];
  let partStart = 0;

  let index = 0;
  while (index < content.length) {
    if (
      content[index] !== "." &&
      content[index] !== "!" &&
      content[index] !== "?"
    ) {
      index++;
      continue;
    }

    let partEnd = index + 1;
    while (
      content[partEnd] === "." ||
      content[partEnd] === "!" ||
      content[partEnd] === "?"
    ) {
      partEnd++;
    }

    sentenceParts.push(content.slice(partStart, partEnd));
    partStart = partEnd;
    index = partEnd;
  }

  if (partStart < content.length) {
    sentenceParts.push(content.slice(partStart));
  }

  const deduplicatedParts: string[] = [];

  for (const sentence of sentenceParts) {
    const normalized = sentence.trim();
    const previous = deduplicatedParts.length
      ? deduplicatedParts[deduplicatedParts.length - 1].trim()
      : "";

    if (
      normalized.length >= 7 &&
      previous.toLowerCase() === normalized.toLowerCase()
    ) {
      continue;
    }

    deduplicatedParts.push(sentence);
  }

  return (deduplicatedParts.join("") + trailingWhitespace).trimStart();
}
