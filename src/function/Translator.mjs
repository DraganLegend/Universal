import { Console } from "@nsnanocat/util";
import Translate from "../class/Translate.mjs";
import chunk from "./chunk.mjs";
import retry from "./retry.mjs";

/**
 * 同时进行中的翻译请求上限
 * Maximum number of translation requests in flight at once.
 */
export const CONCURRENCY = 2;

/**
 * 并发限制器
 * Concurrency limiter.
 * @param {Number} concurrency
 * @return {(fn: Function) => Promise<*>}
 */
export function createLimiter(concurrency = CONCURRENCY) {
	const max = Math.max(1, Number(concurrency) || 1);
	let active = 0;
	const queue = [];
	const next = () => {
		if (active >= max || !queue.length) return;
		active++;
		const { fn, resolve, reject } = queue.shift();
		Promise.resolve()
			.then(fn)
			.then(resolve, reject)
			.finally(() => {
				active--;
				next();
			});
	};
	return fn =>
		new Promise((resolve, reject) => {
			queue.push({ fn, resolve, reject });
			next();
		});
}

/**
 * 把单行翻译结果规范为字符串，无法使用时返回 undefined
 * Normalise a single-row result to a string, or undefined when unusable.
 * @param {*} result
 * @return {String|undefined}
 */
function toRow(result) {
	const value = Array.isArray(result) ? result.join("") : result;
	return typeof value === "string" ? value : undefined;
}

/**
 * Translator
 * 返回数组与输入 text 等长；翻译失败的行为 undefined（由 combineText 退回原文）。
 * The result has the same length as `text`; rows that failed are undefined (combineText falls back to the original).
 * @author VirgilClyne
 * @param {String} vendor - translate service vendor
 * @param {String} method - method
 * @param {Array} text - full text
 * @param {Array<String>} languages - [source, target]
 * @param {Object} API - translate service API
 * @param {Number} times - retry times
 * @param {Number} interval - retry interval
 * @param {Boolean} exponential - retry Exponential
 * @param {{Translate?: typeof Translate, concurrency?: Number}} options - 可注入的翻译类与并发数（测试用）
 * @return {Promise<Array<String|undefined>>}
 */
export default async function Translator(vendor = "Google", method = "Part", text = [], [source = "AUTO", target = "ZH"] = [], API = {}, times = 3, interval = 100, exponential = true, options = {}) {
	Console.log("☑️ Translator", `vendor: ${vendor}`, `method: ${method}`, `[source, target]: ${[source, target]}`);
	const TranslateClass = options?.Translate ?? Translate;
	const limit = createLimiter(options?.concurrency ?? CONCURRENCY);
	const request = input => retry(() => limit(() => new TranslateClass({ Source: source, Target: target, API: API })[vendor](input)), times, interval, exponential);
	// 逐行翻译，失败的行为 undefined
	const translateRows = async rows => {
		const results = await Promise.allSettled(rows.map(row => request(row)));
		return results.map((result, i) => {
			if (result.status === "fulfilled") return toRow(result.value);
			Console.warn(`⚠️ Translator, 第 ${i + 1} 行翻译失败`, `${result.reason?.message ?? result.reason}`);
			return undefined;
		});
	};
	// 翻译长度设置
	let length = 127;
	switch (vendor) {
		case "Google":
		case "GoogleCloud":
		default:
			length = 120;
			break;
		case "Microsoft":
		case "Azure":
			length = 99;
			break;
		case "DeepL":
			length = 49;
			break;
		case "DeepLX":
			length = 20;
			break;
	}
	let Translation = [];
	switch (method) {
		default:
		case "Part": {
			// Part 逐段翻译
			const parts = chunk(text, length);
			const results = await Promise.allSettled(
				parts.map(async (part, index) => {
					const translation = await request(part);
					if (Array.isArray(translation) && translation.length === part.length) return translation;
					// 行数不一致：改为逐行重送，避免错位
					Console.warn(`⚠️ Translator, chunk ${index + 1}/${parts.length} 行数不一致`, `expected: ${part.length}, received: ${Array.isArray(translation) ? translation.length : typeof translation}`, "改为逐行翻译");
					return translateRows(part);
				}),
			);
			const failed = [];
			Translation = results.flatMap((result, index) => {
				if (result.status === "fulfilled") return result.value;
				failed.push(index + 1);
				Console.error(`❌ Translator, chunk ${index + 1}/${parts.length} 翻译失败，以原文补位`, `${result.reason?.message ?? result.reason}`);
				return new Array(parts[index].length).fill(undefined);
			});
			if (failed.length) Console.warn(`⚠️ Translator, 失败的 chunk: ${failed.join(", ")} / ${parts.length}`);
			break;
		}
		case "Row": // Row 逐行翻译
			Translation = await translateRows(text);
			break;
	}
	//Console.debug(`Translation: ${JSON.stringify(Translation)}`);
	Console.log("✅ Translator");
	return Translation;
}
