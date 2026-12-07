// The shared pronunciation dictionary, docs/videos/lexicon.json.
//
// A Mandarin voice reads Chinese well and English acronyms badly: "LLM" or "p95" come out as
// whatever the voice guesses. So every Latin term in the narration must be in the dictionary,
// either with the spoken form to substitute (an SSML <sub alias> at synthesis time) or with
// null, meaning somebody listened and the voice reads it correctly as written. Lint refuses an
// unknown term; the fix is one line in the dictionary, and every later video benefits.
export const LEXICON_VERSION = 1;

// A Latin word, possibly joined by - . + # ' to letters or digits: "GPT-5", "p95", "C#", "Node.js".
const LATIN_TERM = /[A-Za-z][A-Za-z0-9]*(?:[-.+#'][A-Za-z0-9]+)*[+#]*/g;
const JOINERS = /[-.+#']+/;

export function emptyLexicon() {
  return { schema_version: LEXICON_VERSION, terms: {} };
}

/**
 * Whether the dictionary may hold `term`: a term starts with a Latin letter, like the terms
 * latinTerms finds in a narration (it reads "8B" as "B"). validateLexicon refuses any other
 * entry, and since every video shares the dictionary, one such entry fails lint for all of them:
 * whatever writes a term into the file asks here first.
 */
export function isValidTerm(term) {
  return typeof term === "string" && /^[A-Za-z]/.test(term);
}

// What the worker takes from a writer: up to 40 letters, digits and . + # ' _ -
const PROPOSED_TERM = /^[A-Za-z0-9.+#'_-]{1,40}$/;

/**
 * Whether the worker may add a term a writer proposed (lexicon_additions) to the shared
 * dictionary: one validateLexicon accepts, within the worker's own limits. A proposal that is
 * not is left out; a word of the narration that is unknown without it is an ordinary lint error,
 * which the writer's fix answers by rewording or by proposing a term that is.
 */
export function isProposableTerm(term) {
  return isValidTerm(term) && PROPOSED_TERM.test(term);
}

export function validateLexicon(lexicon) {
  const errors = [];
  if (lexicon === null || typeof lexicon !== "object" || Array.isArray(lexicon)) {
    return [{ path: "", message: "lexicon.json must hold a JSON object" }];
  }
  if (lexicon.schema_version !== LEXICON_VERSION) errors.push({ path: "schema_version", message: `must be ${LEXICON_VERSION}` });
  if (lexicon.terms === null || typeof lexicon.terms !== "object" || Array.isArray(lexicon.terms)) {
    errors.push({ path: "terms", message: "must map each term to its spoken form or null" });
    return errors;
  }
  for (const [term, say] of Object.entries(lexicon.terms)) {
    if (!isValidTerm(term)) errors.push({ path: `terms.${term}`, message: "a term starts with a Latin letter" });
    if (say !== null && (typeof say !== "string" || say.trim() === "")) {
      errors.push({ path: `terms.${term}`, message: "must be the spoken form, or null when the voice already reads it right" });
    }
  }
  return errors;
}

/**
 * Bring a working lexicon up to the Drive copy. Both must pass validateLexicon (a Drive edit that
 * does not is refused, since one bad entry fails lint for every video). Drive's readings win, a
 * term only the working copy has is kept (added at run time, not yet pushed to Drive), and keys
 * other than schema_version and terms are dropped. Returns the merged lexicon and what changed.
 */
export function mergeDriveLexicon(working, drive) {
  const problems = validateLexicon(drive);
  if (problems.length) {
    const error = new Error(`Drive lexicon is invalid: ${problems.slice(0, 3).map((problem) => `${problem.path || "(file)"} ${problem.message}`).join("; ")}`);
    error.problems = problems;
    throw error;
  }
  const local = working && validateLexicon(working).length === 0 ? working.terms : {};
  const terms = { ...local, ...drive.terms };
  const added = Object.keys(drive.terms).filter((term) => !Object.hasOwn(local, term));
  const changed = Object.keys(drive.terms).filter((term) => Object.hasOwn(local, term) && local[term] !== drive.terms[term]);
  const localOnly = Object.keys(local).filter((term) => !Object.hasOwn(drive.terms, term));
  return { lexicon: { schema_version: LEXICON_VERSION, terms }, added, changed, localOnly };
}

/** The distinct Latin terms in a piece of narration, in order of appearance. */
export function latinTerms(text) {
  return [...new Set(String(text).match(LATIN_TERM) ?? [])];
}

/**
 * Whether the dictionary covers a term. A single letter is always fine (voices spell letters),
 * and a joined term is covered when every part is: "GPT-5" needs "GPT", "Claude.ai" needs both.
 */
export function isKnownTerm(term, lexicon) {
  const terms = lexicon?.terms ?? {};
  if (Object.hasOwn(terms, term)) return true;
  if (/^[A-Za-z]$/.test(term)) return true;
  const parts = term.split(JOINERS).filter(Boolean);
  if (parts.length <= 1) return false;
  return parts.every((part) => /^\d+$/.test(part) || /^[A-Za-z]$/.test(part) || Object.hasOwn(terms, part));
}

export function unknownTerms(text, lexicon) {
  return latinTerms(text).filter((term) => !isKnownTerm(term, lexicon));
}

// An all-caps part of a term ("SEC", the "GPT" of "GPT-6", "AI"): what an English voice spells
// out or guesses at. Ordinary words it reads as written.
const ACRONYM_PART = /^[A-Z]{2,}[0-9]*$/;

export function hasAcronym(term) {
  return String(term).split(JOINERS).some((part) => ACRONYM_PART.test(part));
}

/**
 * The terms a narration in `locale` needs the dictionary for. A Mandarin voice needs every Latin
 * term (unknownTerms); an English voice reads its own language, so only acronyms are checked.
 */
export function unknownTermsFor(text, lexicon, locale = "zh-TW") {
  const unknown = unknownTerms(text, lexicon);
  return locale === "en" ? unknown.filter(hasAcronym) : unknown;
}

/** Dictionary entries with a spoken form, longest first so "Claude Code" wins over "Claude". */
export function substitutions(lexicon) {
  return Object.entries(lexicon?.terms ?? {})
    .filter(([, say]) => typeof say === "string")
    .sort(([a], [b]) => b.length - a.length);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The pattern that finds substitution terms in a line: whole words only, longest first, so
 * "Claude Code" wins over "Claude" and "API" inside "APIs" is left alone. Null when there are none.
 */
export function termPattern(entries) {
  return entries.length ? new RegExp(`(?<![A-Za-z0-9])(${entries.map(([term]) => escapeRegExp(term)).join("|")})(?![A-Za-z0-9])`, "gu") : null;
}

/**
 * The substitutions some texts actually use, found the way the speech request finds them, sorted
 * by term. The shared dictionary grows with every video, so what a narration depends on is the
 * entries its own lines use, not the whole file.
 */
export function termsUsed(texts, lexicon) {
  const entries = substitutions(lexicon);
  const pattern = termPattern(entries);
  if (!pattern) return [];
  const used = new Set();
  for (const text of texts) for (const match of text.matchAll(pattern)) used.add(match[0]);
  return entries.filter(([term]) => used.has(term)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// The joined term around a dictionary entry's match: "GPT" in "GPT-5.5", "Opus" in "Claude-Opus-5.5".
const JOINED_BEFORE = /(?:[A-Za-z0-9]+[-.+#'])*$/u;
const JOINED_AFTER = /^(?:[-.+#'][A-Za-z0-9]+)*[+#]*/u;

/**
 * Every dictionary entry some texts use, with a spoken form or without one, each with the forms
 * it appears in ("GPT" as "GPT-5.5" and "GPT-6"): the terms a video's translations keep
 * consistent, which the caption translator's glossary is built from. Matched whole-word and
 * longest first like the speech request, so "Claude Code" is its own entry and never a use of
 * "Claude"; sorted by term, forms in order of appearance.
 */
export function entriesUsed(texts, lexicon) {
  const entries = Object.entries(lexicon?.terms ?? {}).sort(([a], [b]) => b.length - a.length);
  const pattern = termPattern(entries);
  if (!pattern) return [];
  const forms = new Map();
  for (const text of texts) {
    for (const match of String(text).matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const form = `${JOINED_BEFORE.exec(text.slice(0, start))[0]}${match[0]}${JOINED_AFTER.exec(text.slice(end))[0]}`;
      if (!forms.has(match[0])) forms.set(match[0], new Set());
      forms.get(match[0]).add(form);
    }
  }
  return entries
    .filter(([term]) => forms.has(term))
    .map(([term, say]) => ({ term, say, forms: [...forms.get(term)] }))
    .sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
}
