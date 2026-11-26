/**
 * Tutor-voice service: when a turn settles and tutor mode is on, summarize the
 * round for speech with the friendly agent, store it beside the chat and tell
 * the client (notify-then-fetch).
 *
 * Fire-and-forget by contract: it never throws into the turn's settlement, a
 * missing model/key just means no summary, and a round already summarized (same
 * anchor) or superseded by a newer turn is skipped/discarded. Everything it
 * touches is injected, so tests need no network.
 */
import { randomUUID } from "node:crypto";
import type { PiEngine } from "../agent/models.ts";
import type { SideAnswerResult } from "../agent/side-chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import {
	TUTOR_SUMMARY_HARD_CAP_WORDS, digestRound, guessLanguage, limitWords, plainSpeech, type TutorSummary,
} from "../core/tutor-voice.ts";
import type { TutorVoiceStore } from "../store/tutor-voice.ts";

export interface TutorVoiceDeps {
	store: TutorVoiceStore;
	/** The record's messages right now, or null when the chat is gone. */
	readMessages: (chatId: string) => readonly LhMessage[] | null;
	/** Read fresh each time: a toggle between rounds must land. */
	tutorModeOn: () => boolean;
	/** The friendly role's engine, or undefined when no model is configured. */
	resolveEngine: () => PiEngine | undefined;
	summarize: (opts: { engine: PiEngine; digest: string; chatId: string }) => Promise<SideAnswerResult>;
	/** Announce a stored summary (the events bus in production). */
	notify: (chatId: string) => void;
	log?: (message: string) => void;
}

export interface TutorVoiceService {
	/** Call after a turn's messages are persisted. Resolves when done; never rejects. */
	onTurnSettled(chatId: string): Promise<void>;
}

export function createTutorVoiceService(deps: TutorVoiceDeps): TutorVoiceService {
	const inFlight = new Set<string>();
	const log = deps.log ?? ((message: string) => console.warn(`[tutor-voice] ${message}`));

	async function run(chatId: string): Promise<void> {
		if (!deps.tutorModeOn()) return;
		const messages = deps.readMessages(chatId);
		if (!messages) return;
		const digest = digestRound(messages);
		if (!digest) return;
		if (deps.store.list(chatId).some((s) => s.anchorId === digest.anchorId)) return;
		const engine = deps.resolveEngine();
		if (!engine) {
			log(`no usable model for the tutor voice (chat ${chatId}): set the Cheap model slot, and for a subscription turn on its "allow background use"`);
			return;
		}
		const result = await deps.summarize({ engine, digest: digest.text, chatId });
		if (result.outcome !== "done") {
			if (result.outcome === "error") log(`summary failed (chat ${chatId}): ${result.errorMessage ?? "unknown error"}`);
			return;
		}
		const text = limitWords(plainSpeech(result.text), TUTOR_SUMMARY_HARD_CAP_WORDS);
		if (!text) return;
		// Stale checks: tutor mode switched off, the chat deleted, or a newer turn
		// already landed while the model was talking — speaking an old round now
		// would be wrong.
		if (!deps.tutorModeOn()) return;
		const latest = deps.readMessages(chatId);
		if (!latest || latest[latest.length - 1]?.id !== digest.anchorId) return;
		const lang = guessLanguage(text);
		const summary: TutorSummary = {
			id: `tv_${randomUUID().slice(0, 12)}`,
			anchorId: digest.anchorId,
			text,
			...(lang ? { lang } : {}),
			createdAt: new Date().toISOString(),
		};
		deps.store.append(chatId, summary);
		deps.notify(chatId);
	}

	return {
		async onTurnSettled(chatId) {
			// One summary at a time per chat: a settle burst must not stack model calls.
			if (inFlight.has(chatId)) return;
			inFlight.add(chatId);
			try {
				await run(chatId);
			} catch (error) {
				log(`unexpected failure (chat ${chatId}): ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				inFlight.delete(chatId);
			}
		},
	};
}
