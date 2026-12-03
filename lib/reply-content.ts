const NON_REPLY_ONLY = /^(?:reply|forwarded message|thanks?|thank you|best(?: regards)?|regards|sincerely|cheers|sent from my (?:phone|iphone|android))[.!\s]*$/i;
const QUOTE_START = /^\s*(?:On .+ wrote:|From:\s|_{5,}|-{2,}\s*Original Message|Begin forwarded message:)/i;
const SIGNATURE_LINE = /^\s*(?:founder(?:\s|$)|owner(?:\s|$)|ceo(?:\s|$)|president(?:\s|$)|phone\s*:|mobile\s*:|email\s*:|website\s*:|location\s*:|our mission\s*$|sent from my\s|regards[,!]?$|sincerely[,!]?$|_{4,}|-{2,}\s*$)/i;
const SIGNATURE_LABEL = /\b(?:phone|mobile|email|website|location)\s*:/i;

function plainText(input: string): string {
  return String(input || "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<blockquote\b[^>]*>/gi, "\n> ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ");
}

function inlineSignatureStart(line: string): number {
  const labeledContact = SIGNATURE_LABEL.exec(line);
  if (labeledContact && labeledContact.index > 0) return labeledContact.index;

  // Inline signatures often follow the authored sentence without a blank
  // line, for example: "Please send pricing. — Peter Quinn | Founder & CEO".
  const role = /\b(?:Founder(?:\s*&\s*CEO)?|Owner|CEO|President)\b/.exec(line);
  if (!role || role.index === 0) return -1;
  const prefix = line.slice(0, role.index);
  const separators = [prefix.indexOf(" | "), prefix.indexOf(" — "), prefix.indexOf(" – "), prefix.indexOf(" - ")].filter(index => index >= 0);
  if (separators.length) {
    const separator = Math.min(...separators);
    const tail = line.slice(separator).trim();
    return /(?:\||—|–|-).{0,80}\b(?:Founder|Owner|CEO|President)\b/.test(tail) ? separator : -1;
  }
  return -1;
}

/** Return only text authored by the sender; remove quoted history and signatures. */
export function cleanReplyContent(input: string): string {
  const lines = plainText(input).replace(/\r/g, "").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim().replace(/^\*+|\*+$/g, "");
    if (QUOTE_START.test(line) || /^\s*>/.test(line)) {
      end = i;
      break;
    }
    if (!line) continue;

    const inline = inlineSignatureStart(line);
    if (inline >= 0) {
      lines[i] = line.slice(0, inline).trimEnd();
      end = i + (lines[i] ? 1 : 0);
      break;
    }

    if (SIGNATURE_LINE.test(line)) {
      // If the signature is glued to preceding lines, retain those lines.
      // Walk back only through the signature's name block, stopping at a
      // blank separator; never erase the sender's preceding sentence.
      let start = i;
      while (start > 0 && lines[start - 1].trim()) start--;
      const priorLine = lines[i - 1]?.trim() || "";
      const priorLooksLikeName = /^[A-Z][\p{L}.'-]+(?:\s+[A-Z][\p{L}.'-]+){1,2}$/u.test(priorLine);
      end = start < i && start > 0 ? start - 1 : priorLooksLikeName ? i - 1 : i;
      break;
    }
  }
  return lines.slice(0, end).join("\n").trim();
}

export function isExplicitOptOutReply(input: string): boolean {
  const content = cleanReplyContent(input);
  return /\b(?:unsubscribe\s+me|(?:do not|don't|never)\s+(?:email|contact|message)\s+me|stop\s+(?:emailing|contacting|messaging)\s+me|remove\s+(?:me|my\s+(?:email|address)))\b/i.test(content)
    || /^\s*unsubscribe[.!\s]*$/i.test(content);
}

/** Keep model guesses from triggering sales actions without clear words from the sender. */
export function hasClearReplyIntent(input: string, category: string): boolean {
  const content = cleanReplyContent(input).toLowerCase();
  const explicitNegative = /\b(?:not interested|no thanks|no thank you|not a fit|not for us|not looking|no need|don't want|do not want|don't send|do not send|please stop|not asking|not looking for)\b/i.test(content);
  // A model's positive label must never override an explicit rejection. Mixed
  // responses go to manual review rather than triggering a booking/info email.
  if (explicitNegative && ["Interested", "Asked Price", "Send Info"].includes(category)) return false;
  const phrases: Record<string, RegExp> = {
    Interested: /\b(?:interested|sounds good|let'?s talk|schedule (?:a )?(?:call|meeting)|book (?:a )?(?:call|meeting)|call me|meet with me|yes[,! ]+(?:i'?m|we'?re) interested)\b/i,
    "Asked Price": /\b(?:price|pricing|cost|how much|quote|estimate|budget)\b/i,
    "Send Info": /\b(?:send|share|provide|email me|tell me more|more information|more info|details|brochure|proposal)\b/i,
    "Not Interested": /\b(?:not interested|no thanks|no thank you|not a fit|not for us|not looking|no need)\b/i,
    "Wrong Person": /\b(?:wrong person|not the right person|not responsible for|doesn't handle|does not handle|contact [\w.'-]+ instead)\b/i,
    "Too Busy": /\b(?:too busy|busy right now|not a good time|bad time|reach back|check back|follow up (?:in|after|next))\b/i,
    Stop: /\b(?:unsubscribe me|(?:do not|don't|never) (?:email|contact|message) me|stop (?:emailing|contacting|messaging) me|remove me)\b/i,
  };
  const matcher = phrases[category];
  return matcher ? matcher.test(content) : false;
}

/** A signature or mail-client placeholder is not evidence of buying intent. */
export function hasSubstantiveReplyContent(input: string): boolean {
  const content = cleanReplyContent(input).replace(/[>*_`]/g, "").trim();
  return content.length > 0 && !NON_REPLY_ONLY.test(content);
}
