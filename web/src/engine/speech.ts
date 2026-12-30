/** Turns written work talk into words that a person says, and cuts it where a person breathes. */

const UNITS: Record<string, [one: string, many: string]> = {
	ms: ["millisecond", "milliseconds"], s: ["second", "seconds"], min: ["minute", "minutes"], h: ["hour", "hours"],
	kb: ["kilobyte", "kilobytes"], mb: ["megabyte", "megabytes"], gb: ["gigabyte", "gigabytes"], px: ["pixel", "pixels"], fps: ["frames per second", "frames per second"],
};
/** Abbreviations with a spoken form. Other capitals are read as letters by the voice itself. */
const SAY: Array<[RegExp, string]> = [
	[/\bPRs\b/g, "pull requests"], [/\bPR\b/g, "pull request"], [/\bCI\b/g, "C I"], [/\bCSP\b/g, "C S P"], [/\bLGTM\b/gi, "looks good to me"],
	[/\bWIP\b/g, "work in progress"], [/\brepo\b/gi, "repo"], [/\bconfig\b/gi, "config"], [/\bvs\.?(?=\s)/gi, "versus"], [/\be\.g\.,?/gi, "for example"], [/\bi\.e\.,?/gi, "that is"],
	[/\betc\./gi, "and so on"], [/\bASAP\b/g, "as soon as you can"], [/\bFYI\b/g, "just so you know"], [/\bimpl\b/gi, "implementation"], [/\bauth\b/gi, "auth"], [/\bdeps\b/gi, "dependencies"],
	[/\bp(50|90|95|99)\b/gi, "P $1"], [/\bk8s\b/gi, "Kubernetes"], [/\bJSON\b/g, "jason"], [/\bSQL\b/g, "sequel"], [/\bAPI(s?)\b/g, "A P I$1"], [/\bUI\b/g, "U I"],
];

/** The text without markup, as a subtitle shows it. */
export function plainText(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^\s*(?:[>#]+|[*-]|\d+\.)\s+/gm, "")
		.replace(/(?:\*{1,3}|~~|__)(\S[^*~\n]*?)(?:\*{1,3}|~~|__)/g, "$1")
		.replace(/\s*\n+\s*/g, "\n")
		.replace(/([^.!?:;,\n])\n/g, "$1. ")
		.replace(/\s+/g, " ")
		.trim();
}

/** The words that the voice reads. */
export function toSpeech(text: string): string {
	let t = plainText(text)
		.replace(/https?:\/\/\S+/g, "the link")
		.replace(/\band\/or\b/gi, "or")
		.replace(/#(\d+)\b/g, "number $1")
		.replace(/\b[0-9a-f]{7,40}\b/g, (h) => (/[a-f]/.test(h) && /\d/.test(h) ? "that commit" : h));
	// A path is said by its last name: src/net/demo-sim.ts is "demo sim".
	t = t.replace(/(?:[\w.@-]+\/)+([\w-]+)(?:\.\w+)*/g, (all, name: string) => (!/[./]\w+\//.test(all) && all.split("/").length === 2 && !/[.-]/.test(all) ? all.replace("/", " or ") : name.replace(/[-_]/g, " ")));
	t = t.replace(/\b([\w-]+)\.(tsx?|jsx?|css|json|md|py|rs|go|yml|yaml|glb)\b/g, (_, n: string) => n.replace(/[-_]/g, " "));
	for (const [from, to] of SAY) t = t.replace(from, to);
	t = t.replace(/(\d+(?:\.\d+)?)\s?(ms|min|kb|mb|gb|px|fps|s|h)\b/gi, (_, n: string, u: string) => `${n} ${UNITS[u.toLowerCase()]![Number(n) === 1 ? 0 : 1]}`);
	t = t
		.replace(/(\d+(?:\.\d+)?)\s?%/g, "$1 percent")
		.replace(/(\d)\.(\d+)/g, (_, a: string, b: string) => `${a} point ${b.split("").join(" ")}`)
		.replace(/\s*(?:→|->|=>)\s*/g, " to ")
		.replace(/\s+&\s+/g, " and ")
		.replace(/([a-z])([A-Z])/g, "$1 $2")
		.replace(/(\w)_(\w)/g, "$1 $2")
		// A dash is a short stop. The voice reads a comma that way.
		.replace(/\s*[—–]\s*|\s+-\s+/g, ", ")
		.replace(/[{}<>|\\^=[\]]+/g, " ")
		.replace(/\s*\n+\s*/g, ". ")
		.replace(/\s+/g, " ")
		.replace(/\s+([,.!?;:])/g, "$1")
		.replace(/([,.;:!?])(?:\s*[,.;:])+/g, "$1")
		.trim();
	if (t && !/[.!?]$/.test(t)) t += ".";
	return t;
}

/**
 * Whole sentences, joined until a chunk is long enough for the voice to find its melody. The first chunk is shorter,
 * so that the answer starts soon.
 */
export function speechChunks(text: string, limit = 420): string[] {
	const sentences = plainText(text).split(/(?<=[.!?]["')\]]?)\s+/).filter(Boolean);
	const out: string[] = [];
	let total = 0;
	for (const s of sentences) {
		if (total > 0 && total + s.length > limit) break;
		total += s.length;
		const last = out.length - 1;
		if (last >= 0 && out[last]!.length < (last === 0 ? 60 : 130)) out[last] += ` ${s}`;
		else out.push(s);
	}
	return out;
}
