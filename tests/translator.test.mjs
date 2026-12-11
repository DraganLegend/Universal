import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Console } from "@nsnanocat/util";
import VTT from "../src/WebVTT/WebVTT.mjs";
import Translate from "../src/class/Translate.mjs";
import combineText from "../src/function/combineText.mjs";
import chunk from "../src/function/chunk.mjs";
import retry, { getRetryAfter, RETRY_AFTER_MAX } from "../src/function/retry.mjs";
import Translator, { createLimiter } from "../src/function/Translator.mjs";
import { decodeHTML, escapeHTML } from "../src/function/HTMLEntities.mjs";

Console.logLevel = "OFF";

// Fitness+ 风格：教练的一句话被拆成多个 cue
const FITNESS_VTT = `WEBVTT
X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000

1
00:00:01.000 --> 00:00:02.500 align:middle line:85%
Let's get started.

2
00:00:02.500 --> 00:00:04.000 align:middle line:85%
Keep your core

3
00:00:04.000 --> 00:00:05.500 align:middle line:85%
nice and tight.

4
00:00:05.500 --> 00:00:07.000 align:middle line:85%
You've got this!
`;

const zh = line => `譯:${line}`;
const httpError = (status, headers = {}) => Object.assign(new Error(`HTTP ${status}`), { status, headers });

/** 生成假的 Translate 类：vendor 方法由 handler(input) 决定 */
function fakeTranslate(handler, calls = []) {
	return class {
		constructor(options) {
			Object.assign(this, options);
		}
		async Google(input) {
			calls.push(input);
			return handler(input);
		}
	};
}

test("combineText 对 undefined / null / 空字符串退回原文", () => {
	for (const missing of [undefined, null, ""]) {
		assert.equal(combineText("Hello", missing), "Hello");
		assert.equal(combineText("Hello", missing, true), "Hello");
		assert.equal(combineText("Hello", missing, false, "Reverse"), "Hello");
	}
	assert.equal(combineText("Hello", "你好"), "Hello\n你好");
	assert.equal(combineText("Hello", "你好", false, "Reverse"), "你好\nHello");
	assert.equal(combineText("Hello", "你好", true), "你好");
});

test("chunk 行为不变", () => {
	assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
	assert.deepEqual(chunk([], 2), []);
});

test("回传行数少一行 → 该 chunk 改逐行重送，不错位、不出现 undefined", async () => {
	const lines = ["Let's get started.", "Keep your core", "nice and tight.", "You've got this!"];
	const calls = [];
	const Fake = fakeTranslate(input => {
		const rows = Array.isArray(input) ? input : [input];
		// 整段送出时合并了两行（少一行），逐行送出时正常
		if (rows.length > 1) return [zh(rows[0]), zh(`${rows[1]} ${rows[2]}`), zh(rows[3])];
		return [zh(rows[0])];
	}, calls);
	const translation = await Translator("Google", "Part", lines, ["EN", "ZH-HANT"], {}, 0, 1, false, { Translate: Fake });
	assert.deepEqual(translation, lines.map(zh));
	assert.equal(calls.length, 1 + lines.length, "一次整段 + 逐行各一次");
	const combined = lines.map((line, i) => combineText(line, translation[i]));
	assert.ok(combined.every(text => !text.includes("undefined")));
	assert.deepEqual(combined, lines.map(line => `${line}\n${zh(line)}`));
});

test("行数不一致且逐行也失败 → 该行退回原文（ShowOnly 也显示原文）", async () => {
	const lines = ["one", "two", "three"];
	const Fake = fakeTranslate(input => {
		if (Array.isArray(input)) return [zh(input[0]), zh(input[1])]; // 少一行
		if (input === "two") throw httpError(400);
		return [zh(input)];
	});
	const translation = await Translator("Google", "Part", lines, ["EN", "ZH-HANT"], {}, 2, 1, false, { Translate: Fake });
	assert.deepEqual(translation, [zh("one"), undefined, zh("three")]);
	assert.deepEqual(
		lines.map((line, i) => combineText(line, translation[i], true)),
		[zh("one"), "two", zh("three")],
	);
});

test("其中一个 chunk 永远失败 → 其他 chunk 仍有翻译，失败的 chunk 以原文补位", async () => {
	const lines = Array.from({ length: 250 }, (_, i) => `line ${i}`); // Google: 120 行一段 → 3 段
	const Fake = fakeTranslate(input => {
		if (input.includes("line 130")) throw new Error("network down");
		return input.map(zh);
	});
	const translation = await Translator("Google", "Part", lines, ["EN", "ZH-HANT"], {}, 2, 1, false, { Translate: Fake });
	assert.equal(translation.length, lines.length);
	for (let i = 0; i < 120; i++) assert.equal(translation[i], zh(lines[i]));
	for (let i = 120; i < 240; i++) assert.equal(translation[i], undefined);
	for (let i = 240; i < 250; i++) assert.equal(translation[i], zh(lines[i]));
	assert.equal(combineText(lines[130], translation[130]), lines[130]);
});

test("Row 模式回传字符串（不是单元素数组），单行失败不影响其他行", async () => {
	const Fake = fakeTranslate(input => {
		if (input === "bad") throw httpError(403);
		return [zh(input)];
	});
	const translation = await Translator("Google", "Row", ["a", "bad", "c"], ["EN", "ZH-HANT"], {}, 1, 1, false, { Translate: Fake });
	assert.deepEqual(translation, [zh("a"), undefined, zh("c")]);
});

test("同时进行中的请求数不超过并发上限（默认 2）", async () => {
	let active = 0;
	let peak = 0;
	const Fake = fakeTranslate(async input => {
		active++;
		peak = Math.max(peak, active);
		await new Promise(r => setTimeout(r, 5));
		active--;
		return input.map(zh);
	});
	const lines = Array.from({ length: 600 }, (_, i) => `l${i}`); // 5 段
	const translation = await Translator("Google", "Part", lines, ["EN", "ZH-HANT"], {}, 0, 1, false, { Translate: Fake });
	assert.deepEqual(translation, lines.map(zh));
	assert.equal(peak, 2);
	const limit = createLimiter(1);
	const order = [];
	await Promise.all([1, 2, 3].map(n => limit(async () => order.push(n))));
	assert.deepEqual(order, [1, 2, 3]);
});

test("retry：4xx（429 除外）不重试", async () => {
	for (const status of [400, 401, 403, 404]) {
		let calls = 0;
		await assert.rejects(
			retry(async () => {
				calls++;
				throw httpError(status);
			}, 3, 1),
			error => error.status === status,
		);
		assert.equal(calls, 1, `HTTP ${status} 只应请求一次`);
	}
});

test("retry：429 与 5xx / 网络错误会重试", async () => {
	for (const error of [httpError(429), httpError(503), new Error("socket hang up")]) {
		let calls = 0;
		const value = await retry(async () => {
			if (++calls < 3) throw error;
			return "ok";
		}, 3, 1);
		assert.equal(value, "ok");
		assert.equal(calls, 3);
	}
	let calls = 0;
	await assert.rejects(
		retry(async () => {
			calls++;
			throw httpError(500);
		}, 2, 1),
		/最大重试次数/,
	);
	assert.equal(calls, 3);
});

test("retry：429 依 Retry-After 等待；超过上限则不再重试", async () => {
	let calls = 0;
	const started = Date.now();
	const value = await retry(async () => {
		if (++calls === 1) throw httpError(429, { "retry-after": "0.2" });
		return "ok";
	}, 3, 1);
	assert.equal(value, "ok");
	assert.ok(Date.now() - started >= 190, "应等待约 200ms 而不是 1ms");
	calls = 0;
	await assert.rejects(
		retry(async () => {
			calls++;
			throw httpError(429, { "Retry-After": String(RETRY_AFTER_MAX / 1000 + 1) });
		}, 3, 1),
		error => error.status === 429,
	);
	assert.equal(calls, 1);
	assert.equal(getRetryAfter({ "Retry-After": "3" }), 3000);
	assert.equal(getRetryAfter({ "retry-after": new Date(10_000).toUTCString() }, 4_000), 6000);
	assert.equal(getRetryAfter({}), undefined);
	assert.equal(getRetryAfter({ "Retry-After": "soon" }), undefined);
});

test("HTML 实体解码与转义", () => {
	assert.equal(decodeHTML("It&#39;s &amp; &quot;fun&quot; &lt;b&gt; &apos;x&apos; &#x2F; &#8212;"), `It's & "fun" <b> 'x' / —`);
	assert.equal(decodeHTML("&amp;lt;"), "&lt;", "只解码一次");
	assert.equal(decodeHTML("&unknown; & alone"), "&unknown; & alone");
	assert.equal(escapeHTML("a < b & c > d"), "a &lt; b &amp; c &gt; d");
	assert.equal(decodeHTML(escapeHTML(`Tom & Jerry <3 "quoted"`)), `Tom & Jerry <3 "quoted"`);
	assert.equal(decodeHTML(undefined), undefined);
	assert.equal(String.prototype.decodeHTML, undefined, "不修改 String.prototype");
});

/* ---------- 以假的 globalThis.fetch 驱动真实的 Translate 类 ---------- */
let realFetch;
let requests;
beforeEach(() => {
	realFetch = globalThis.fetch;
	requests = [];
});
afterEach(() => {
	globalThis.fetch = realFetch;
});
function mockFetch(handler) {
	globalThis.fetch = async (url, options = {}) => {
		const request = { url, ...options, json: options.body ? JSON.parse(options.body) : undefined };
		requests.push(request);
		const { status = 200, body = {}, headers = {} } = await handler(request);
		return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
	};
}

test("DeepL ZH-HANT → 送出的 target_lang 为 ZH-HANT；source 去掉变体", async () => {
	mockFetch(request => ({ body: { translations: request.json.text.map(text => ({ text: zh(text) })) } }));
	const result = await new Translate({ Source: "EN", Target: "ZH-HANT", API: { Auth: "test" } }).DeepL(["Hello"]);
	assert.deepEqual(result, [zh("Hello")]);
	assert.equal(requests[0].json.target_lang, "ZH-HANT");
	assert.equal(requests[0].json.source_lang, "EN");
	await new Translate({ Source: "ZH-HANT", Target: "ZH-HANS", API: { Auth: "test" } }).DeepL(["你好"]);
	assert.equal(requests[1].json.target_lang, "ZH-HANS");
	assert.equal(requests[1].json.source_lang, "ZH", "DeepL source_lang 不接受变体");
	await new Translate({ Source: "AUTO", Target: "ZH", API: { Auth: "test" } }).DeepL(["Hi"]);
	assert.equal(requests[2].json.target_lang, "ZH");
	assert.equal("source_lang" in requests[2].json, false);
	await new Translate({ Source: "ZH-HK", Target: "ZH-HK", API: { Auth: "test" } }).DeepL(["你好"]);
	assert.equal(requests[3].json.target_lang, "ZH-HANT", "ZH-HK 输出繁体");
	assert.equal(requests[3].json.source_lang, "ZH");
});

test("DeepL 403 → 抛出带 status 的错误，Translator 不重试，整份以原文补位", async () => {
	mockFetch(() => ({ status: 403, body: { message: "Forbidden" } }));
	const translation = await Translator("DeepL", "Part", ["Hello", "World"], ["EN", "ZH-HANT"], { Auth: "bad" }, 3, 1, false);
	assert.deepEqual(translation, [undefined, undefined]);
	assert.equal(requests.length, 1);
});

test("DeepL 429 → 依 Retry-After 重试后成功", async () => {
	let n = 0;
	mockFetch(request => (++n === 1 ? { status: 429, headers: { "Retry-After": "0" } } : { body: { translations: request.json.text.map(text => ({ text: zh(text) })) } }));
	const translation = await Translator("DeepL", "Part", ["Hello"], ["EN", "ZH-HANT"], { Auth: "test" }, 3, 1, false);
	assert.deepEqual(translation, [zh("Hello")]);
	assert.equal(requests.length, 2);
});

test("DeepL / Microsoft / GoogleCloud：送出前转义 < &，回传后解码实体", async () => {
	const source = ["Tom & Jerry", "3 < 5"];
	const escaped = ["Tom &amp; Jerry", "3 &lt; 5"];
	const reply = ["湯姆 &amp; 傑利", "3 &lt; 5，It&#39;s &quot;OK&quot;"];
	const expected = ["湯姆 & 傑利", `3 < 5，It's "OK"`];

	mockFetch(() => ({ body: { translations: reply.map(text => ({ text })) } }));
	assert.deepEqual(await new Translate({ Source: "EN", Target: "ZH-HANT", API: { Auth: "k" } }).DeepL(source), expected);
	assert.deepEqual(requests.at(-1).json.text, escaped);

	mockFetch(() => ({ body: reply.map(text => ({ translations: [{ text }] })) }));
	assert.deepEqual(await new Translate({ Source: "EN", Target: "ZH-HANT", API: { Auth: "k" } }).Microsoft(source), expected);
	assert.deepEqual(requests.at(-1).json.map(item => item.text), escaped);

	mockFetch(() => ({ body: { data: { translations: reply.map(translatedText => ({ translatedText })) } } }));
	assert.deepEqual(await new Translate({ Source: "EN", Target: "ZH-HANT", API: { Key: "k" } }).GoogleCloud(source), expected);
	assert.deepEqual(requests.at(-1).json.q, escaped);
});

test("GoogleCloud v2 金钥改放 X-Goog-Api-Key header，不出现在 URL", async () => {
	mockFetch(() => ({ body: { data: { translations: [{ translatedText: "你好" }] } } }));
	await new Translate({ Source: "EN", Target: "ZH-HANT", API: { Version: "v2", Mode: "Key", Key: "SECRET-KEY" } }).GoogleCloud(["Hello"]);
	const [request] = requests;
	assert.equal(request.url, "https://translation.googleapis.com/language/translate/v2");
	assert.ok(!request.url.includes("SECRET-KEY"));
	assert.equal(request.headers["X-Goog-Api-Key"], "SECRET-KEY");
	assert.equal(request.json.target, "zh-TW");
	assert.equal(request.json.format, "html");
});

test("Google 免费接口回传行数不一致 → 逐行重送（真实 Translate 类 + 假 fetch）", async () => {
	mockFetch(request => {
		const q = new URL(request.url).searchParams.get("q");
		const rows = q.split("\r");
		// 整段：把 \r 吃掉一个（少一行）；单行：正常
		const text = rows.length > 1 ? `${zh(rows[0])} ${zh(rows[1])}\r${rows.slice(2).map(zh).join("\r")}` : zh(rows[0]);
		return { body: [[[text, q]], null, "en"] };
	});
	const lines = ["Keep your core", "nice and tight.", "Breathe."];
	const translation = await Translator("Google", "Part", lines, ["EN", "ZH-HANT"], {}, 0, 1, false);
	assert.deepEqual(translation, lines.map(zh));
	assert.equal(requests.length, 1 + lines.length);
	assert.equal(new URL(requests[0].url).searchParams.get("tl"), "zh-TW");
});

test("Fitness+ 风格 VTT：缺一行翻译时时间轴与文字仍对齐", async () => {
	const body = VTT.parse(FITNESS_VTT);
	const fullText = body.body.map(item => (item?.text ?? "​").replace(/<\/?[^<>]+>/g, ""));
	// 整段永远少最后一行，逐行时第 3 行失败
	const Fake = fakeTranslate(input => {
		if (Array.isArray(input) && input.length > 1) return input.slice(0, -1).map(zh);
		const row = Array.isArray(input) ? input[0] : input;
		if (row === "nice and tight.") throw httpError(400);
		return [zh(row)];
	});
	const translation = await Translator("Google", "Part", fullText, ["EN", "ZH-HANT"], {}, 0, 1, false, { Translate: Fake });
	const cues = body.body.map((item, i) => ({ ...item, text: combineText(item.text, translation[i], false, "Forward") }));
	assert.deepEqual(
		cues.map(cue => cue.text),
		[`Let's get started.\n${zh("Let's get started.")}`, `Keep your core\n${zh("Keep your core")}`, "nice and tight.", `You've got this!\n${zh("You've got this!")}`],
	);
	assert.deepEqual(
		cues.map(cue => cue.timeStamp ?? cue.startTime),
		body.body.map(cue => cue.timeStamp ?? cue.startTime),
	);
	const output = VTT.stringify({ ...body, body: cues });
	assert.ok(!output.includes("undefined"));
	assert.ok(output.includes("00:00:04.000 --> 00:00:05.500"));
});
