/**
 * Tutor-voice store: the spoken summaries of a chat, in their OWN file
 * (data/tutor-voice/<chatId>.json) — deliberately NOT in the chat record, so
 * the model never sees them and no provider/validator has to know about them.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { TUTOR_SUMMARIES_KEPT, type TutorSummary } from "../core/tutor-voice.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const VERSION = 1;

function fileFor(chatId: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(chatId)) throw new Error(`Invalid chat id: ${chatId}`);
	return path.join(/* turbopackIgnore: true */ PATHS.tutorVoice, `${chatId}.json`);
}

function isSummary(value: unknown): value is TutorSummary {
	if (value === null || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	return typeof v.id === "string" && typeof v.anchorId === "string" && typeof v.text === "string" &&
		typeof v.createdAt === "string" && (v.lang === undefined || typeof v.lang === "string");
}

export interface TutorVoiceStore {
	/** Oldest → newest. Unreadable or malformed files read as empty. */
	list(chatId: string): TutorSummary[];
	append(chatId: string, summary: TutorSummary): void;
	remove(chatId: string): void;
}

export const tutorVoiceStore: TutorVoiceStore = {
	list(chatId) {
		try {
			const raw = JSON.parse(fs.readFileSync(fileFor(chatId), "utf-8")) as { summaries?: unknown };
			return Array.isArray(raw.summaries) ? raw.summaries.filter(isSummary) : [];
		} catch {
			return [];
		}
	},
	append(chatId, summary) {
		const next = [...tutorVoiceStore.list(chatId), summary].slice(-TUTOR_SUMMARIES_KEPT);
		fs.mkdirSync(PATHS.tutorVoice, { recursive: true });
		writeFileAtomicSync(fileFor(chatId), JSON.stringify({ version: VERSION, summaries: next }, null, "\t"), { allowInPlaceFallback: true });
	},
	remove(chatId) {
		try {
			fs.rmSync(fileFor(chatId), { force: true });
		} catch {
			/* nothing to remove */
		}
	},
};
