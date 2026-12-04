// Recognises, without a model, a message that carries something worth keeping.
// It only has to be good enough to decide whether to *ask* the model: the model makes the real call,
// and can answer "nothing to keep" with `nsit skip`.

const RULES = [
  ['decision', /\b(?:we|team|they|i)\s+(?:have\s+)?(?:decided|agreed|chose|settled on|went with|switched|moved|migrated)\b/i],
  ['decision', /\b(?:let'?s|we'?ll|we will|we should|we're going to)\s+(?:use|go with|stick with|keep|switch|stop|always|never)\b/i],
  ['decision', /\b(?:the decision|the plan|the convention|our convention|house rule|team rule|policy) (?:is|was)\b/i],
  // Someone else's preference, reported: "Maria prefers pnpm", "the client wants dates in UTC".
  ['decision', /\b(?:[A-Z][a-z]+|the (?:team|client|lead|tech lead|cto|boss|customer|reviewers?))\s+(?:prefers?|wants|insists|requires|asked (?:us|me|for)|likes|hates|doesn'?t want|won'?t accept)\b/],
  ['rule', /\b(?:here|in this (?:repo|project|codebase|package|folder)),?\s+(?:we|you)\s+(?:use|do|don'?t|never|always|write|keep|put)\b/i],
  ['rule', /\b(?:from now on|going forward|in future|in the future|from here on|next time|every time|each time|whenever)\b/i],
  ['rule', /(?:^|[.!?;,]\s*|\b(?:please|and|but|so)\s+)(?:always|never|don'?t|do not|stop|avoid|make sure(?: to)?|remember to|be sure to)\s+\w+/i],
  ['rule', /\b(?:must|must not|mustn'?t|should never|should always|is not allowed|are not allowed|is forbidden|not allowed to)\b/i],
  ['rule', /\b(?:use|prefer|we use)\s+`?[\w@./-]+`?\s+(?:instead of|not|rather than|over)\s+`?[\w@./-]+/i],
  ['temporary', /\b(?:until|for now|for the time being|temporarily|for this (?:sprint|week|release)|while (?:we|the)|till|unless .{0,40} (?:merged|ships|lands|released))\b/i],
  ['correction', /\b(?:i (?:already )?told you|i said|as i said|how many times|you keep|stop doing|that'?s wrong|not like that|that'?s not how|not again|(?:you|it|that)\s+(?:did|broke|happened|ran|edited|changed|used|forgot)\b.{0,40}\bagain)\b/i],
  ['remember', /\b(?:remember|note that|keep in mind|for (?:the )?future|fyi|heads up|important:)\b/i],
  ['why', /\b(?:because|since|the reason|so that|otherwise)\b/i],
];

// Things that look like cues but are requests for one-off work.
const NOISE = /^\s*(?:can you|could you|please)?\s*(?:fix|explain|show|list|run|what|why|how|where|is|are|does|do you)\b[^.!]*\?\s*$/i;

export function cues(message) {
  const text = String(message || '').slice(0, 4000);
  if (!text.trim() || NOISE.test(text)) return [];
  const kinds = new Set();
  for (const [kind, re] of RULES) if (re.test(text)) kinds.add(kind);
  kinds.delete('why');
  return [...kinds];
}

export const isCorrection = (message) => cues(message).includes('correction');
