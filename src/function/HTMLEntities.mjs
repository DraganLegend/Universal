const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * 转义送往 HTML 模式翻译接口的纯文本
 * Escape plain text before sending it to an HTML-mode translation API.
 * @param {String} text
 * @return {String}
 */
export function escapeHTML(text) {
	if (typeof text !== "string") return text;
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 还原 HTML 模式翻译接口返回的实体（单次替换，不会二次解码）
 * Decode entities returned by an HTML-mode translation API (single pass, never double-decodes).
 * @param {String} text
 * @return {String}
 */
export function decodeHTML(text) {
	if (typeof text !== "string") return text;
	return text.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (entity, name) => {
		if (name[0] === "#") {
			const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
			return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
		}
		return NAMED[name.toLowerCase()] ?? entity;
	});
}
