import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	digestRound, guessLanguage, limitWords, plainSpeech, wordCount, TUTOR_SUMMARIES_KEPT, type TutorSummary,
} from "../src/core/tutor-voice.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { FACTORY_SETTINGS, resolveRoleSpec, sanitizeUserSettings } from "../src/core/index.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseVoiceSettingsBody } from "../src/server/settings-body.ts";
import { createTutorVoiceService, type TutorVoiceDeps } from "../src/server/tutor-voice.ts";
import type { PiEngine } from "../src/agent/models.ts";

let n = 0;
const id = () => `m${++n}`;
const user = (text: string): LhMessage => ({ id: id(), role: "user", content: text, timestamp: 1 }) as LhMessage;
const assistant = (content: unknown[], stopReason = "toolUse"): LhMessage =>
	({ id: id(), role: "assistant", content, stopReason, api: "x", provider: "p", model: "m", usage: {}, timestamp: 1 }) as unknown as LhMessage;
const text = (t: string) => ({ type: "text", text: t });
const call = (name: string, args: Record<string, unknown>) => ({ type: "toolCall", id: `c${++n}`, name, arguments: args });
const answer = (toolName: string): LhMessage =>
	({ id: id(), role: "toolResult", toolCallId: "x", toolName, content: [], isError: false, timestamp: 1 }) as unknown as LhMessage;

const SECRET_ANSWER = "ZULU-SECRET-ANSWER";
const SECRET_EXPLANATION = "ZULU-SECRET-EXPLANATION";

describe("digestRound", () => {
	it("keeps the lesson text, the question and the option labels — and NEVER the answer or explanation", () => {
		const messages = [
			user("teach me about tides"),
			assistant([
				text("Tides come from the Moon's gravity pulling on the oceans."),
				call("quiz", {
					type: "predict", nodeId: "n1", question: "Which pulls harder on the sea: Moon or Sun?",
					options: [{ label: "The Moon", value: "a" }, { label: "The Sun", value: "b" }],
					correctAnswer: SECRET_ANSWER, explanation: SECRET_EXPLANATION,
				}),
			]),
		];
		const digest = digestRound(messages)!;
		assert.match(digest.text, /Moon's gravity/);
		assert.match(digest.text, /Which pulls harder on the sea/);
		assert.match(digest.text, /A\) The Moon; B\) The Sun/);
		assert.ok(!digest.text.includes(SECRET_ANSWER));
		assert.ok(!digest.text.includes(SECRET_EXPLANATION));
		assert.equal(digest.anchorId, messages[1]!.id, "the round is identified by the record's last message");
	});

	it("covers every question tool, free-text questions, details, and the send_to_user output tool", () => {
		const digest = digestRound([
			user("go"),
			assistant([
				call("send_to_user", { message: "Here is the idea in prose." }),
				call("ask_user_question", { question: "What do you already know?", details: "Be honest" }),
				call("explain", { type: "check", nodeId: "n", question: "Explain it back.", correctAnswer: SECRET_ANSWER }),
			]),
		])!;
		assert.match(digest.text, /Here is the idea in prose\./);
		assert.match(digest.text, /What do you already know\?\n\s+\(Be honest\)\n\s+\(free-text answer\)/);
		assert.match(digest.text, /Explain it back\./);
		assert.ok(!digest.text.includes(SECRET_ANSWER));
	});

	it("mentions built artifacts by title/brief and background work", () => {
		const digest = digestRound([
			user("go"),
			assistant([call("demo", { title: "Damped oscillator", brief: "x".repeat(500) }), call("visual", { brief: "A".repeat(400) }), call("research", { query: "q" })]),
		])!;
		assert.match(digest.text, /interactive demo: "Damped oscillator"/);
		assert.ok(!digest.text.includes("x".repeat(100)), "the demo brief is not read out");
		assert.ok(!digest.text.includes("A".repeat(200)), "figure briefs are truncated");
		assert.match(digest.text, /research task/);
	});

	it("covers only the CURRENT round: the learner's last input or quiz answer starts it", () => {
		const old = assistant([text("OLD ROUND TEXT")]);
		const afterUser = digestRound([user("a"), old, user("b"), assistant([text("NEW ROUND TEXT")])])!;
		assert.ok(!afterUser.text.includes("OLD ROUND TEXT") && afterUser.text.includes("NEW ROUND TEXT"));
		const afterAnswer = digestRound([user("a"), assistant([text("OLD"), call("quiz", { question: "Q?", options: [] })]), answer("quiz"), assistant([text("FEEDBACK AND NEXT")])])!;
		assert.ok(!afterAnswer.text.includes("OLD") && afterAnswer.text.includes("FEEDBACK AND NEXT"));
	});

	it("is null when there is nothing to say; failed or aborted generations are ignored", () => {
		assert.equal(digestRound([]), null);
		assert.equal(digestRound([user("hi")]), null);
		assert.equal(digestRound([user("hi"), assistant([text("partial")], "aborted")]), null);
		assert.equal(digestRound([user("hi"), assistant([text("boom")], "error")]), null);
		assert.equal(digestRound([user("hi"), assistant([{ type: "thinking", thinking: "secret thoughts" }])]), null);
	});

	it("caps very long lessons", () => {
		const digest = digestRound([user("go"), assistant([text("w ".repeat(20_000))])])!;
		assert.ok(digest.text.length <= 7000);
	});
});

describe("speech cleaning", () => {
	it("strips markdown, code, links and math markup", () => {
		const out = plainSpeech("## Title\n- **Bold** and _soft_ with `code`\n```js\nconst a = 1;\n```\nSee [the docs](https://x.dev/a) or https://y.dev now. Energy is $E=mc^2$.");
		assert.ok(!/[#*`_\[\]]/.test(out), out);
		assert.ok(!out.includes("https://") && !out.includes("const a"));
		assert.match(out, /Bold and soft with code/);
		assert.match(out, /the docs/);
		assert.match(out, /Energy is E=mc\^2/);
	});
	it("limits words, ending on a sentence when it can", () => {
		assert.equal(limitWords("One two three.", 10), "One two three.");
		const long = `${"alpha ".repeat(40)}end of first. ${"beta ".repeat(80)}`;
		const cut = limitWords(long, 60);
		assert.ok(wordCount(cut) <= 61);
		assert.ok(cut.endsWith(".") || cut.endsWith("…"));
		assert.equal(wordCount(""), 0);
	});
	it("guesses the language from stopwords, and stays silent when unsure", () => {
		assert.equal(guessLanguage("Ahora vamos a ver cómo la luna tira de los océanos y por qué eso importa"), "es");
		assert.equal(guessLanguage("Now we will see how the moon pulls on the oceans and why that matters for you"), "en");
		assert.equal(guessLanguage("Agora vamos ver como a lua puxa os oceanos e por que isso importa para você"), "pt");
		assert.equal(guessLanguage("ok"), undefined);
		assert.equal(guessLanguage("zzz qqq xxx www vvv uuu"), undefined);
	});
});

describe("voice settings + friendlyAgent role", () => {
	it("tutor mode is off by default and resolves from the record", () => {
		assert.equal(FACTORY_SETTINGS.voice.tutorMode, false);
		assert.equal(resolveSettings(null).voice.tutorMode, false);
		assert.equal(resolveSettings(sanitizeUserSettings({ version: 1, voice: { tutorMode: true } })).voice.tutorMode, true);
		for (const junk of [null, [], "on", { tutorMode: "yes" }]) {
			assert.equal(resolveSettings(sanitizeUserSettings({ version: 1, voice: junk })).voice.tutorMode, false);
		}
	});
	it("the PUT parser is strict", () => {
		assert.deepEqual(parseVoiceSettingsBody({ tutorMode: true }), { ok: true, settings: { tutorMode: true } });
		assert.deepEqual(parseVoiceSettingsBody({}), { ok: true, settings: {} });
		for (const bad of [null, [], { tutorMode: "true" }, { tutorMode: 1 }]) assert.equal(parseVoiceSettingsBody(bad).ok, false);
	});
	it("the friendly role draws from the CHEAP slot, with an optional role override", () => {
		const record = { version: 1, models: { cheap: { model: { provider: "p", id: "small" } }, strong: { model: { provider: "p", id: "big" } } } } as never;
		assert.equal(resolveRoleSpec("friendlyAgent", record)?.id, "small");
		const overridden = { ...(record as object), agent: { models: { friendlyAgent: { model: { provider: "q", id: "mini" } } } } } as never;
		assert.equal(resolveRoleSpec("friendlyAgent", overridden)?.id, "mini");
		assert.equal(resolveRoleSpec("friendlyAgent", { version: 1 }), undefined);
	});
});

const testData = mkdtempSync(path.join(tmpdir(), "lh-tutor-voice-"));
process.env.LH_DATA_DIR = testData;
after(() => { rmSync(testData, { recursive: true, force: true }); });

const summary = (anchorId: string, textValue = "hola"): TutorSummary => ({ id: `tv_${anchorId}`, anchorId, text: textValue, createdAt: "2026-01-01T00:00:00.000Z" });

describe("tutor-voice store", () => {
	it("lists oldest → newest, keeps the newest N, ignores junk files, and removes", async () => {
		const { tutorVoiceStore } = await import("../src/store/tutor-voice.ts");
		assert.deepEqual(tutorVoiceStore.list("chat_a"), []);
		for (let i = 0; i < TUTOR_SUMMARIES_KEPT + 5; i++) tutorVoiceStore.append("chat_a", summary(`a${i}`));
		const list = tutorVoiceStore.list("chat_a");
		assert.equal(list.length, TUTOR_SUMMARIES_KEPT);
		assert.equal(list.at(-1)!.anchorId, `a${TUTOR_SUMMARIES_KEPT + 4}`);
		assert.equal(list[0]!.anchorId, "a5");
		assert.throws(() => tutorVoiceStore.append("../evil", summary("x")), /Invalid chat id/);
		tutorVoiceStore.remove("chat_a");
		assert.deepEqual(tutorVoiceStore.list("chat_a"), []);
		assert.ok(!existsSync(path.join(testData, "tutor-voice", "chat_a.json")));
		tutorVoiceStore.remove("chat_never_existed"); // no throw
	});
});

describe("createTutorVoiceService", () => {
	const engine = { model: { provider: "p", id: "m" } } as unknown as PiEngine;
	function harness(overrides: Partial<TutorVoiceDeps> = {}, messages: LhMessage[] | null = [user("go"), assistant([text("Lesson prose here.")])]) {
		const stored: TutorSummary[] = [];
		const state = { messages, on: true, notified: 0, summarizeCalls: [] as string[], logs: [] as string[] };
		const deps: TutorVoiceDeps = {
			store: { list: () => [...stored], append: (_c, s) => { stored.push(s); }, remove: () => {} },
			readMessages: () => state.messages,
			tutorModeOn: () => state.on,
			resolveEngine: () => engine,
			summarize: async ({ digest }) => { state.summarizeCalls.push(digest); return { text: "**Hola**, esto es la ronda de hoy y lo que viene ahora para ti.", outcome: "done" }; },
			notify: () => { state.notified++; },
			log: (m) => state.logs.push(m),
			...overrides,
		};
		return { service: createTutorVoiceService(deps), stored, state };
	}

	it("summarizes a settled round, cleans the text, detects the language and notifies once", async () => {
		const h = harness();
		await h.service.onTurnSettled("chat_1");
		assert.equal(h.stored.length, 1);
		assert.equal(h.stored[0]!.text, "Hola, esto es la ronda de hoy y lo que viene ahora para ti.");
		assert.equal(h.stored[0]!.lang, "es");
		assert.equal(h.stored[0]!.anchorId, h.state.messages!.at(-1)!.id);
		assert.equal(h.state.notified, 1);
		assert.match(h.state.summarizeCalls[0]!, /Lesson prose here\./);
	});

	it("does nothing when tutor mode is off (no model call, no cost)", async () => {
		const h = harness();
		h.state.on = false;
		await h.service.onTurnSettled("chat_1");
		assert.deepEqual([h.stored.length, h.state.summarizeCalls.length, h.state.notified], [0, 0, 0]);
	});

	it("skips a round that already has a summary, and rounds with nothing to say", async () => {
		const h = harness();
		await h.service.onTurnSettled("chat_1");
		await h.service.onTurnSettled("chat_1");
		assert.equal(h.state.summarizeCalls.length, 1, "same anchor → no second call");
		const empty = harness({}, [user("hi")]);
		await empty.service.onTurnSettled("chat_1");
		assert.equal(empty.state.summarizeCalls.length, 0);
		const gone = harness({}, null);
		await gone.service.onTurnSettled("chat_1");
		assert.equal(gone.state.summarizeCalls.length, 0);
	});

	it("without a configured model it logs and skips instead of failing the turn", async () => {
		const h = harness({ resolveEngine: () => undefined });
		await h.service.onTurnSettled("chat_1");
		assert.equal(h.stored.length, 0);
		assert.match(h.state.logs[0]!, /no usable model for the tutor voice/);
	});

	it("never rejects: a failed or throwing model call is logged and nothing is stored", async () => {
		const failed = harness({ summarize: async () => ({ text: "", outcome: "error", errorMessage: "429" }) });
		await failed.service.onTurnSettled("chat_1");
		assert.equal(failed.stored.length, 0);
		assert.match(failed.state.logs[0]!, /429/);
		const thrown = harness({ summarize: async () => { throw new Error("boom"); } });
		await thrown.service.onTurnSettled("chat_1");
		assert.match(thrown.state.logs[0]!, /boom/);
		const aborted = harness({ summarize: async () => ({ text: "partial", outcome: "aborted" }) });
		await aborted.service.onTurnSettled("chat_1");
		assert.equal(aborted.stored.length, 0);
	});

	it("discards a summary that went stale while the model was talking", async () => {
		const round1 = [user("go"), assistant([text("Round one.")])];
		const h = harness({}, round1);
		const service = createTutorVoiceService({
			store: { list: () => h.stored, append: (_c, s) => { h.stored.push(s); }, remove: () => {} },
			readMessages: () => h.state.messages,
			tutorModeOn: () => true,
			resolveEngine: () => engine,
			// While the model talks, the learner answers and round two lands.
			summarize: async () => {
				h.state.messages = [...round1, user("next"), assistant([text("Round two.")])];
				return { text: "Spoken text for the old round only here.", outcome: "done" };
			},
			notify: () => { h.state.notified++; },
			log: () => {},
		});
		await service.onTurnSettled("chat_1");
		assert.equal(h.stored.length, 0, "an old round must not be spoken over the new one");
		assert.equal(h.state.notified, 0);
	});

	it("discards a summary when tutor mode is switched off mid-call; one call per chat at a time", async () => {
		const off = harness();
		off.state.messages = [user("go"), assistant([text("Prose.")])];
		const svc = createTutorVoiceService({
			store: { list: () => off.stored, append: (_c, s) => { off.stored.push(s); }, remove: () => {} },
			readMessages: () => off.state.messages, tutorModeOn: () => off.state.on, resolveEngine: () => engine,
			summarize: async () => { off.state.on = false; return { text: "Some spoken words that arrive too late.", outcome: "done" }; },
			notify: () => {}, log: () => {},
		});
		await svc.onTurnSettled("chat_1");
		assert.equal(off.stored.length, 0);

		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		const slow = harness({ summarize: async ({ digest }) => { slowCalls++; await gate; return { text: `Words about ${digest.length} chars for you today.`, outcome: "done" }; } });
		let slowCalls = 0;
		const first = slow.service.onTurnSettled("chat_1");
		const second = slow.service.onTurnSettled("chat_1");
		release();
		await Promise.all([first, second]);
		assert.equal(slowCalls, 1, "a settle burst must not stack model calls");
	});
});

describe("GET /api/chats/:id/tutor-voice", () => {
	it("404s for an unknown chat and lists the stored summaries for a real one", async () => {
		const { stores } = await import("../src/server/stores.ts");
		const { GET } = await import("../app/api/chats/[id]/tutor-voice/route.ts");
		const call = (chatId: string) => GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: chatId }) });
		assert.equal((await call("chat_missing")).status, 404);
		assert.equal((await call("../etc")).status, 404);
		const chat = stores.chatStore.createChat("Tides");
		stores.tutorVoiceStore.append(chat.id, summary("a1", "Hola de nuevo"));
		const ok = await call(chat.id);
		assert.equal(ok.status, 200);
		assert.deepEqual(((await ok.json()) as { summaries: TutorSummary[] }).summaries.map((s) => s.text), ["Hola de nuevo"]);
	});
});
