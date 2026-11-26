/**
 * The FRIENDLY AGENT (tutor voice, Hito 2): one tool-less model call that turns
 * a settled round's digest into a short text meant to be spoken (TTS).
 *
 * It reuses the side-question stream (same provider plumbing, capture and
 * abort behavior; the capture is labelled with that role in diagnostics) and
 * composes its own instructions from friendly/00-base.md. The base is not an
 * editable prompt segment — like the side-chat base, it does not appear in
 * Settings.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { PiEngine } from "./models.ts";
import { streamSideAnswer, type SideAnswerResult } from "./side-chat.ts";

const FRIENDLY_BASE = path.join(PATHS.root, "src", "agent", "prompts", "friendly", "00-base.md");

export function composeFriendlyInstructions(): string {
	try {
		return fs.readFileSync(FRIENDLY_BASE, "utf-8").trim();
	} catch {
		return "";
	}
}

/** Summarize one round for speech. Never throws; the outcome says how it ended. */
export function streamFriendlySummary(opts: {
	engine: PiEngine;
	digest: string;
	signal?: AbortSignal;
	chatId?: string;
}): Promise<SideAnswerResult> {
	return streamSideAnswer({
		engine: opts.engine,
		instructions: composeFriendlyInstructions(),
		turns: [{ role: "user", text: opts.digest }],
		signal: opts.signal,
		chatId: opts.chatId,
	});
}
