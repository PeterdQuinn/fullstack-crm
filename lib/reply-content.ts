const SIGNATURE_MARKER = /^(?:founder(?:\s|$)|owner(?:\s|$)|ceo(?:\s|$)|president(?:\s|$)|phone\s*:|mobile\s*:|email\s*:|website\s*:|location\s*:|our mission\s*$|sent from my\s|_{4,}|-{2,}\s*$)/i;
const NON_REPLY_ONLY = /^(?:reply|forwarded message|thanks?|thank you|best(?: regards)?|regards|sincerely|cheers|sent from my (?:phone|iphone|android))[.!\s]*$/i;

/** Remove common quoted-message and signature tails while preserving the author's text. */
export function cleanReplyContent(input: string): string {
  const lines = String(input || "").replace(/\r/g, "").split("\n");
  let end = lines.length;
  const quote = lines.findIndex((line) => /^\s*(?:On .+ wrote:|From:\s|_{5,}|-{2,}\s*Original Message)/i.test(line));
  if (quote >= 0) end = quote;

  for (let i = 0; i < end; i++) {
    const line = lines[i].trim().replace(/^\*+|\*+$/g, "");
    if (!line) continue;
    if (SIGNATURE_MARKER.test(line)) {
      // A signature commonly starts after a blank line and name. Keep the
      // authored paragraph but discard the name and all signature fields.
      let start = i;
      while (start > 0 && lines[start - 1].trim()) start--;
      end = start < i && start > 0 ? start - 1 : i;
      break;
    }
  }

  return lines.slice(0, end).join("\n").trim();
}

/** A signature or mail-client placeholder is not evidence of buying intent. */
export function hasSubstantiveReplyContent(input: string): boolean {
  const content = cleanReplyContent(input).replace(/[>*_`]/g, "").trim();
  return content.length > 0 && !NON_REPLY_ONLY.test(content);
}
