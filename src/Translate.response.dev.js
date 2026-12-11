import { $app, Console, done, Lodash as _ } from "@nsnanocat/util";
import { URL } from "@nsnanocat/url";
import XML from "@nsnanocat/xml";
import VTT from "./WebVTT/WebVTT.mjs";
import database from "./function/database.mjs";
import setENV from "./function/setENV.mjs";
import detectFormat from "./function/detectFormat.mjs";
import detectPlatform from "./function/detectPlatform.mjs";
import setCache from "./function/setCache.mjs";
import Translator from "./function/Translator.mjs";
import combineText from "./function/combineText.mjs";
import { BrowseResponse } from "./protobuf/google/protos/youtube/api/innertube/BrowseResponse.js";
import { ColorLyricsResponse } from "./protobuf/spotify/lyrics/Lyrics.js";
import { WireType, UnknownFieldHandler, reflectionMergePartial, MESSAGE_TYPE, MessageType, BinaryReader, isJsonObject, typeofJsonValue, jsonWriteOptions } from "@protobuf-ts/runtime";
/***************** Processing *****************/
// 解构URL
const url = new URL($request.url);
Console.info(`url: ${url.toJSON()}`);
// 获取连接参数
const PATHs = url.pathname.split("/").filter(Boolean);
Console.info(`PATHs: ${PATHs}`);
// 解析格式
let FORMAT = ($response.headers?.["Content-Type"] ?? $response.headers?.["content-type"])?.split(";")?.[0];
if (FORMAT === "application/octet-stream" || FORMAT === "text/plain") FORMAT = detectFormat(url, $response?.body, FORMAT);
Console.info(`FORMAT: ${FORMAT}`);
(async () => {
	// 获取平台
	const PLATFORM = detectPlatform($request.url);
	Console.info(`PLATFORM: ${PLATFORM}`);
	/**
	 * 设置
	 * @type {{Settings: import('./types').Settings}}
	 */
	const { Settings, Caches, Configs } = setENV("DualSubs", [["YouTube", "Netflix", "BiliBili", "Spotify"].includes(PLATFORM) ? PLATFORM : "Universal", "Translate", "API"], database);
	Console.logLevel = Settings.LogLevel;
	// 获取字幕类型与语言
	const Type = url.searchParams?.get("subtype") ?? Settings.Type,
		Languages = [url.searchParams?.get("lang")?.toUpperCase?.() ?? Settings.Languages[0], (url.searchParams?.get("tlang") ?? Caches?.tlang)?.toUpperCase?.() ?? Settings.Languages[1]];
	Console.info(`Type: ${Type}`, `Languages: ${Languages}`);
	// 创建空数据
	let body = {};
	// 格式判断
	switch (FORMAT) {
		case undefined: // 视为无body
			break;
		case "application/x-www-form-urlencoded":
		case "text/plain":
		default:
			break;
		case "application/x-mpegURL":
		case "application/x-mpegurl":
		case "application/vnd.apple.mpegurl":
		case "audio/mpegurl":
			//body = M3U8.parse($response.body);
			//Console.debug(`body: ${JSON.stringify(body)}`);
			//$response.body = M3U8.stringify(body);
			break;
		case "text/xml":
		case "text/html":
		case "text/plist":
		case "application/xml":
		case "application/plist":
		case "application/x-plist": {
			body = XML.parse($response.body);
			//Console.debug(`body: ${JSON.stringify(body)}`);
			const breakLine = body?.tt ? "<br />" : body?.timedtext ? "\n" : "\n";
			if (body?.timedtext?.head?.wp?.[1]?.["@rc"]) body.timedtext.head.wp[1]["@rc"] = "1";
			let paragraph = body?.tt?.body?.div?.p ?? body?.timedtext?.body?.p;
			const fullText = [];
			paragraph = paragraph.map(para => {
				if (para?.s) {
					if (Array.isArray(para.s)) para["#"] = para.s.map(seg => seg["#"]).join(" ");
					else para["#"] = para.s?.["#"] ?? "";
					// biome-ignore lint/performance/noDelete: <explanation>
					delete para.s;
				}
				const span = para?.span ?? para;
				const sentences = Array.isArray(span) ? span?.map(span => span?.["#"] ?? "\u200b").join(breakLine) : span?.["#"];
				fullText.push(sentences ?? "\u200b");
				/*
				const spans = para?.span ?? para?.s ?? para;
				if (Array.isArray(span)) spans["#"] = spans?.map(span => span?.["#"] ?? "").join(" ");
				else spans["#"] = spans?.["#"] ?? "";
				if (para?.s) para = spans;
				if (spans?.["#"]) fullText.push(spans["#"]);
				*/
				return para;
			});
			const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
			paragraph = paragraph.map((para, i) => {
				const span = para?.span ?? para;
				if (Array.isArray(span))
					translation?.[i]?.split(breakLine).forEach((text, j) => {
						if (span[j]?.["#"]) span[j]["#"] = combineText(span[j]["#"], text, Settings?.ShowOnly, Settings?.Position, " ");
						//else if (span[j + 1]?.["#"]) span[j + 1]["#"] = combineText(span[j + 1]["#"], text, Settings?.ShowOnly, Settings?.Position, ' ');
					});
				else if (span?.["#"]) span["#"] = combineText(span["#"], translation?.[i], Settings?.ShowOnly, Settings?.Position, breakLine);
				return para;
			});
			//Console.debug(`body: ${JSON.stringify(body)}`);
			$response.body = XML.stringify(body);
			break;
		}
		case "text/vtt":
		case "application/vtt": {
			body = VTT.parse($response.body);
			//Console.debug(`body: ${JSON.stringify(body)}`);
			const fullText = body?.body.map(item => (item?.text ?? "\u200b")?.replace(/<\/?[^<>]+>/g, ""));
			const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
			body.body = body.body.map((item, i) => {
				item.text = combineText(item?.text ?? "\u200b", translation?.[i], Settings?.ShowOnly, Settings?.Position);
				return item;
			});
			//Console.debug(`body: ${JSON.stringify(body)}`);
			$response.body = VTT.stringify(body);
			break;
		}
		case "text/json":
		case "application/json": {
			body = JSON.parse($response.body ?? "{}");
			//Console.debug(`body: ${JSON.stringify(body)}`);
			switch (PLATFORM) {
				case "YouTube": {
					if (body?.events) {
						const fullText = [];
						body.events = body.events.map(event => {
							if (event?.segs?.[0]?.utf8) event.segs = [{ utf8: event.segs.map(seg => seg.utf8).join("") }];
							fullText.push(event?.segs?.[0]?.utf8 ?? "\u200b");
							event.wWinId = undefined;
							return event;
						});
						const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
						body.events = body.events.map((event, i) => {
							if (event?.segs?.[0]?.utf8) event.segs[0].utf8 = combineText(event.segs[0].utf8, translation?.[i], Settings?.ShowOnly, Settings?.Position);
							return event;
						});
					} else if (body?.contents?.sectionListRenderer?.contents) {
						let musicDescriptions = body.contents.sectionListRenderer.contents;
						musicDescriptions = await Promise.all(
							musicDescriptions.map(async musicDescription => {
								if (musicDescription?.musicDescriptionShelfRenderer?.description?.runs) {
									let lyrics = musicDescription.musicDescriptionShelfRenderer.description.runs;
									lyrics = await Promise.all(
										lyrics.map(async run => {
											let fullText = run?.text?.split?.("\n")?.map(text => text?.trim() ?? "\u200b");
											const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
											fullText = fullText.map((line, i) => {
												if (line) return combineText(line, translation?.[i], Settings?.ShowOnly, Settings?.Position, "\n  └ ");
											});
											run.text = fullText.join("\n");
											return run;
										}),
									);
								}
								return musicDescription;
							}),
						);
					}
					break;
				}
				case "Spotify": {
					Languages[0] = body?.lyrics?.language === "z1" ? "ZH-HANT" : body?.lyrics?.language ? body?.lyrics?.language.toUpperCase() : "AUTO";
					const fullText = body.lyrics.lines.map(line => line?.words ?? "\u200b");
					const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
					Console.debug(`$request.headers["app-platform"]: ${$request?.headers?.["app-platform"]}`);
					switch ($request?.headers?.["app-platform"] ?? $request?.headers?.["App-Platform"]) {
						case "OSX": // macOS App 暂不支持翻译功能
						case "Win32_x86_64": // Windows App 暂不支持翻译功能
						case "WebPlayer": // Web App
						case undefined:
						// biome-ignore lint/suspicious/noFallthroughSwitchClause: <explanation>
						default:
							/*
							body.lyrics.lines = body.lyrics.lines.map((line, i) => {
								if (line?.words) line.words = combineText(line.words, translation?.[i], Settings?.ShowOnly, Settings?.Position);
								return line;
							});
							*/
							body.lyrics.lines = body.lyrics.lines
								.map((line, i) => {
									const line1 = {
										startTimeMs: line.startTimeMs.toString(),
										words: line?.words ?? "",
										syllables: line?.syllables ?? [],
										endTimeMs: "0",
									};
									const line2 = {
										startTimeMs: line.startTimeMs.toString(),
										words: translation?.[i] ?? "",
										syllables: [],
										endTimeMs: "0",
									};
									return [line1, line2];
								})
								.flat(Number.POSITIVE_INFINITY);
						//break; 不中断，继续处理
						case "iOS":
							if (!body?.lyrics?.alternatives) body.lyrics.alternatives = [];
							body.lyrics.alternatives.unshift({
								language: Languages[1].toLowerCase(),
								lines: translation.map((line, i) => line ?? fullText[i]),
							});
							break;
					}
					break;
				}
			}
			//Console.debug(`body: ${JSON.stringify(body)}`);
			$response.body = JSON.stringify(body);
			break;
		}
		case "application/protobuf":
		case "application/x-protobuf":
		case "application/vnd.google.protobuf":
		case "application/grpc":
		case "application/grpc+proto":
		case "application/octet-stream": {
			//Console.debug(`$response.body: ${JSON.stringify($response.body)}`);
			let rawBody = $app === "Quantumult X" ? new Uint8Array($response.bodyBytes ?? []) : ($response.body ?? new Uint8Array());
			//Console.debug(`isBuffer? ${ArrayBuffer.isView(rawBody)}: ${JSON.stringify(rawBody)}`);
			switch (FORMAT) {
				case "application/protobuf":
				case "application/x-protobuf":
				case "application/vnd.google.protobuf":
					switch (PLATFORM) {
						case "YouTube": {
							body = BrowseResponse.fromBinary(rawBody);
							//Console.debug(`body: ${JSON.stringify(body)}`);
							Console.debug(`contents: ${JSON.stringify(body?.contents)}`);
							Console.debug(`continuationContents: ${JSON.stringify(body?.continuationContents)}`);
							let UF = UnknownFieldHandler.list(body);
							//Console.debug(`UF: ${JSON.stringify(UF)}`);
							if (UF) {
								UF = UF.map(uf => {
									//uf.no; // 22
									//uf.wireType; // WireType.Varint
									// use the binary reader to decode the raw data:
									const reader = new BinaryReader(uf.data);
									const addedNumber = reader.int32(); // 7777
									Console.debug(`no: ${uf.no}, wireType: ${uf.wireType}, reader: ${reader}, addedNumber: ${addedNumber}`);
								});
							}
							Languages[0] = "AUTO";
							if (body?.contents?.renderer?.elementRenderer?.n7F172660663?.n8F1?.n9F168777401?.n10F5?.n11F465160965?.n12F4?.n13F1) {
								const fullText = body.contents.renderer.elementRenderer.n7F172660663.n8F1.n9F168777401.n10F5.n11F465160965.n12F4.n13F1.map(line => line?.f1 ?? "\u200b");
								const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
								body.contents.renderer.elementRenderer.n7F172660663.n8F1.n9F168777401.n10F5.n11F465160965.n12F4.n13F1 = body.contents.renderer.elementRenderer.n7F172660663.n8F1.n9F168777401.n10F5.n11F465160965.n12F4.n13F1.map((line, i) => {
									if (line?.f1) line.f1 = combineText(line.f1, translation?.[i], Settings?.ShowOnly, Settings?.Position);
									return line;
								});
							} else if (body?.contents?.renderer?.sectionListRenderer?.contents) {
								let musicDescriptions = body.contents.renderer.sectionListRenderer.contents;
								musicDescriptions = await Promise.all(
									musicDescriptions.map(async musicDescription => {
										if (musicDescription?.musicDescriptionShelfRenderer?.description?.runs) {
											let lyrics = musicDescription.musicDescriptionShelfRenderer.description.runs;
											lyrics = await Promise.all(
												lyrics.map(async run => {
													let fullText = run?.text?.split?.("\n")?.map(text => text?.trim() ?? "\u200b");
													const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
													fullText = fullText.map((line, i) => {
														if (line) return combineText(line, translation?.[i], Settings?.ShowOnly, Settings?.Position, "\n  └ ");
													});
													run.text = fullText.join("\n");
													return run;
												}),
											);
										}
										return musicDescription;
									}),
								);
							}
							//Console.debug(`body: ${JSON.stringify(body)}`);
							Console.debug(`contents: ${JSON.stringify(body?.contents)}`);
							Console.debug(`continuationContents: ${JSON.stringify(body?.continuationContents)}`);
							rawBody = BrowseResponse.toBinary(body);
							break;
						}
						case "Spotify": {
							body = ColorLyricsResponse.fromBinary(rawBody);
							Console.debug(`body: ${JSON.stringify(body)}`);
							/*
							let UF = UnknownFieldHandler.list(body);
							//Console.debug(`UF: ${JSON.stringify(UF)}`);
							if (UF) {
								UF = UF.map(uf => {
									//uf.no; // 22
									//uf.wireType; // WireType.Varint
									// use the binary reader to decode the raw data:
									let reader = new BinaryReader(uf.data);
									let addedNumber = reader.int32(); // 7777
									Console.debug(`no: ${uf.no}, wireType: ${uf.wireType}, reader: ${reader}, addedNumber: ${addedNumber}`);
								});
							};
							*/
							Languages[0] = body?.lyrics?.language === "z1" ? "ZH-HANT" : body?.lyrics?.language ? body?.lyrics?.language.toUpperCase() : "AUTO";
							const fullText = body.lyrics.lines.map(line => line?.words ?? "\u200b");
							const translation = await Translator(Settings.Vendor, Settings.Method, fullText, Languages, Settings?.[Settings?.Vendor], Settings?.Times, Settings?.Interval, Settings?.Exponential);
							/*
							body.lyrics.alternatives = [{
								"language": Languages[1].toLowerCase(),
								"lines": translation
							}];
							*/
							if (!body?.lyrics?.alternatives) body.lyrics.alternatives = [];
							body.lyrics.alternatives.unshift({
								language: Languages[1].toLowerCase(),
								lines: translation.map((line, i) => line ?? fullText[i]),
							});
							Console.debug(`body: ${JSON.stringify(body)}`);
							rawBody = ColorLyricsResponse.toBinary(body);
							break;
						}
					}
					break;
				case "application/grpc":
				case "application/grpc+proto":
					break;
			}
			// 写入二进制数据
			$response.body = rawBody;
			break;
		}
	}
})()
	.catch(e => Console.error(e))
	.finally(() => done($response));
