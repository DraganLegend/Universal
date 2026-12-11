import { Console } from "@nsnanocat/util";

/**
 * Chunk Array
 * @author VirgilClyne
 * @param {Array} source - source
 * @param {Number} length - number
 * @return {Array<*>} target
 */
export default function chunk(source, length) {
	Console.log("☑️ Chunk Array");
	let index = 0,
		target = [];
	while (index < source.length) target.push(source.slice(index, (index += length)));
	//Console.log("✅ Chunk Array", `target: ${JSON.stringify(target)}`);
	return target;
}
