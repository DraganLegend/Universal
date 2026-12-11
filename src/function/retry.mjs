import { Console } from "@nsnanocat/util";

/**
 * 429 时 Retry-After 可接受的最长等待（毫秒）；超过则不再重试，避免超出脚本时限
 * Longest Retry-After (ms) honoured on 429; beyond it retrying stops so the script does not time out.
 */
export const RETRY_AFTER_MAX = 10000;

/**
 * 解析 Retry-After 响应头（秒数或 HTTP 日期）
 * Parse a Retry-After header (delta-seconds or HTTP-date).
 * @param {Object} headers - response headers
 * @param {Number} now - current time in ms
 * @return {Number|undefined} delay in ms
 */
export function getRetryAfter(headers = {}, now = Date.now()) {
	const key = Object.keys(headers ?? {}).find(name => name.toLowerCase() === "retry-after");
	if (!key) return undefined;
	const value = `${headers[key]}`.trim();
	if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
	const date = Date.parse(value);
	if (Number.isNaN(date)) return undefined;
	return Math.max(0, date - now);
}

/**
 * 是否为不应重试的错误：4xx（429 除外）
 * Whether the error must not be retried: any 4xx except 429.
 * @param {*} error
 * @return {Boolean}
 */
export function isFatal(error) {
	const status = Number(error?.status);
	return status >= 400 && status < 500 && status !== 429;
}

/**
 * Retries the given function until it succeeds given a number of retries and an interval between them. They are set
 * by default to retry 5 times with 1sec in between. There's also a flag to make the cooldown time exponential
 * 4xx（429 除外）不重试；429 若带 Retry-After 则按其等待。
 * @link https://gitlab.com/-/snippets/1775781
 * @author Daniel Iñigo <danielinigobanos@gmail.com>
 * @param {Function} fn - Returns a promise
 * @param {Number} retriesLeft - Number of retries. If -1 will keep retrying
 * @param {Number} interval - Millis between retries. If exponential set to true will be doubled each retry
 * @param {Boolean} exponential - Flag for exponential back-off mode
 * @return {Promise<*>}
 */
export default async function retry(fn, retriesLeft = 5, interval = 1000, exponential = false) {
	Console.log("☑️ retry", `剩余重试次数:${retriesLeft}`, `时间间隔:${interval}ms`);
	try {
		const val = await fn();
		return val;
	} catch (error) {
		if (isFatal(error)) throw error;
		if (retriesLeft) {
			let wait = interval;
			if (Number(error?.status) === 429) {
				const retryAfter = getRetryAfter(error?.headers);
				if (retryAfter !== undefined) {
					if (retryAfter > RETRY_AFTER_MAX) throw error;
					wait = retryAfter;
				}
			}
			await new Promise(r => setTimeout(r, wait));
			return retry(fn, retriesLeft - 1, exponential ? interval * 2 : interval, exponential);
		} else throw new Error("❌ retry, 最大重试次数", { cause: error });
	}
}
