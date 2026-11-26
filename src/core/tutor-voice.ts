/**
 * Tutor voice — the pure core (friendly-agent wave, Hito 2).
 *
 * After each settled round the "friendly agent" turns what the tutor produced
 * (lesson text, the questions it asked, the artifacts it built) into a SHORT
 * text meant to be spoken, and the client reads it aloud. This module holds
 * everything that needs no I/O: the stored shape, building the agent's input
 * from a round, cleaning text for speech, and guessing its language.
 *
 * The input builder reads question prompts and option labels ONLY. It never
 * touches `correctAnswer` or `explanation`, so the agent cannot leak a quiz
 * answer by construction.
 */
import type { LhMessage } from "./native-messages.ts";
import { failedOutputCallIds, userFacingTextOf } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";

/** One spoken summary of one round. Stored beside the chat, never in it. */
export interface TutorSummary {
	id: string;
	/** Id of the last record message when the round settled — the round's identity. */
	anchorId: string;
	/** The text to read aloud. */
	text: string;
	/** Language of `text` (BCP-47 base like "es"), when detectable. */
	lang?: string;
	createdAt: string;
}

/** Spoken length budget (owner decision: ~40–80 words). Hard cap with margin. */
export const TUTOR_SUMMARY_TARGET_WORDS = { min: 40, max: 80 } as const;
export const TUTOR_SUMMARY_HARD_CAP_WORDS = 110;
/** How many summaries a chat keeps (oldest dropped). */
export const TUTOR_SUMMARIES_KEPT = 30;

const MAX_LESSON_CHARS = 5000;
const MAX_BRIEF_CHARS = 160;
const MAX_INPUT_CHARS = 7000;

/** Roles of message that begin a round: the learner spoke or answered. */
function isLearnerBoundary(message: LhMessage): boolean {
	if (message.role === "user") return true;
	if (message.role === "toolResult") return (QUESTION_TOOLS as readonly string[]).includes(message.toolName);
	if (message.role === "custom") {
		return ["practice-thinking", "plugin-problem-submission", "practice-next"].includes(message.customType);
	}
	return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/** A question as the learner sees it: the prompt and the option LABELS. */
function describeQuestion(args: Record<string, unknown>): string {
	const question = str(args.question);
	if (!question) return "";
	const details = str(args.details);
	const options = Array.isArray(args.options)
		? args.options
			.map((option) => str(asRecord(option)?.label))
			.filter(Boolean)
		: [];
	const letters = options.map((label, i) => `${String.fromCharCode(65 + i)}) ${label}`).join("; ");
	return [`- ${question}`, details ? `  (${details})` : "", letters ? `  Options: ${letters}` : "  (free-text answer)"]
		.filter(Boolean)
		.join("\n");
}

export interface RoundDigest {
	/** Id of the record's last message — the round's identity for dedup. */
	anchorId: string;
	/** The agent's input text. */
	text: string;
}

/**
 * Digest the round that just settled: everything the tutor produced after the
 * learner's last input. null when there is nothing worth speaking (no prose,
 * no question, no artifact).
 */
export function digestRound(messages: readonly LhMessage[]): RoundDigest | null {
	const last = messages[messages.length - 1];
	if (!last) return null;
	let start = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (isLearnerBoundary(messages[i]!)) {
			start = i + 1;
			break;
		}
	}
	const failed = failedOutputCallIds(messages);
	const prose: string[] = [];
	const questions: string[] = [];
	const made: string[] = [];
	for (const message of messages.slice(start)) {
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		prose.push(...userFacingTextOf(message.content, failed));
		for (const block of message.content) {
			if (block.type !== "toolCall" || failed.has(block.id)) continue;
			const args = asRecord(block.arguments) ?? {};
			if ((QUESTION_TOOLS as readonly string[]).includes(block.name)) {
				const described = describeQuestion(args);
				if (described) questions.push(described);
			} else if (block.name === "demo") {
				made.push(`- An interactive demo: "${str(args.title) || "untitled"}"`);
			} else if (block.name === "visual") {
				made.push(`- A figure: ${str(args.brief).slice(0, MAX_BRIEF_CHARS) || "untitled"}`);
			} else if (block.name === "research") {
				made.push("- A research task running in the background");
			} else if (block.name === "pdf") {
				made.push("- A PDF being read in the background");
			}
		}
	}
	const lesson = prose.join("\n\n").trim().slice(0, MAX_LESSON_CHARS);
	if (!lesson && questions.length === 0 && made.length === 0) return null;
	const sections = [
		lesson ? `LESSON TEXT (what the tutor just wrote):\n${lesson}` : "",
		questions.length ? `QUESTIONS THE LEARNER MUST ANSWER NEXT:\n${questions.join("\n")}` : "",
		made.length ? `ALSO CREATED FOR THE LEARNER:\n${made.join("\n")}` : "",
	].filter(Boolean);
	return { anchorId: last.id, text: sections.join("\n\n").slice(0, MAX_INPUT_CHARS) };
}

/**
 * Make text speakable: no markdown, code, links or math markup. The prompt asks
 * the agent for plain speech already; this is the safety net.
 */
export function plainSpeech(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/https?:\/\/\S+/g, " ")
		.replace(/\$\$[\s\S]*?\$\$/g, " ")
		.replace(/\$([^$\n]+)\$/g, "$1")
		.replace(/^\s{0,3}#{1,6}\s+/gm, "")
		.replace(/^\s*[-*+]\s+/gm, "")
		.replace(/^\s*>\s?/gm, "")
		.replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

export function wordCount(text: string): number {
	const trimmed = text.trim();
	return trimmed ? trimmed.split(/\s+/).length : 0;
}

/** Cut to at most `max` words, preferring to end on a sentence boundary. */
export function limitWords(text: string, max: number): string {
	const words = text.trim().split(/\s+/);
	if (words.length <= max) return text.trim();
	const cut = words.slice(0, max).join(" ");
	const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "), cut.lastIndexOf("… "));
	return lastStop > cut.length * 0.5 ? cut.slice(0, lastStop + 1) : `${cut}…`;
}

const STOPWORDS: Readonly<Record<string, readonly string[]>> = {
	es: ["el", "la", "los", "las", "de", "que", "y", "en", "un", "una", "es", "por", "con", "para", "se", "no", "lo", "del", "al", "como", "más", "pero", "su", "ahora", "qué", "cómo", "tú", "te"],
	en: ["the", "and", "of", "to", "in", "is", "that", "it", "for", "you", "with", "as", "are", "this", "on", "be", "or", "an", "now", "what", "how", "your"],
	pt: ["o", "a", "os", "as", "de", "que", "e", "em", "um", "uma", "é", "por", "com", "para", "não", "do", "da", "como", "mais", "mas", "agora", "você"],
	fr: ["le", "la", "les", "de", "des", "et", "en", "un", "une", "est", "que", "pour", "avec", "pas", "du", "au", "comme", "mais", "vous", "maintenant"],
	de: ["der", "die", "das", "und", "ist", "ein", "eine", "zu", "mit", "nicht", "von", "den", "für", "auf", "wie", "aber", "jetzt", "sie"],
	it: ["il", "lo", "la", "le", "di", "che", "e", "in", "un", "una", "è", "per", "con", "non", "del", "come", "ma", "più", "ora", "tu"],
};

/**
 * Guess the language of spoken text from stopword hits (es/en/pt/fr/de/it).
 * Returns undefined when the evidence is thin or ambiguous — the client then
 * falls back to the app/browser language.
 */
export function guessLanguage(text: string): string | undefined {
	const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
	if (words.length < 4) return undefined;
	const scores = Object.entries(STOPWORDS).map(([lang, list]) => {
		const set = new Set(list);
		return [lang, words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0)] as const;
	});
	scores.sort((a, b) => b[1] - a[1]);
	const [best, second] = scores;
	if (!best || best[1] < 2) return undefined;
	if (second && best[1] < second[1] * 1.3) return undefined;
	return best[0];
}
