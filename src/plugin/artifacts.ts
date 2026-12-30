import { createReadStream, existsSync } from "node:fs";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type {
	AgentWorkBoard,
	ConferenceScreenContent,
	ConferenceScreenTask,
	WorkCategory,
	WorkChart,
	WorkMediaItem,
	WorkMetric,
} from "../shared/types.ts";

const MEDIA_EXT: Record<string, { kind: WorkMediaItem["kind"]; mime: string }> = {
	".png": { kind: "image", mime: "image/png" },
	".jpg": { kind: "image", mime: "image/jpeg" },
	".jpeg": { kind: "image", mime: "image/jpeg" },
	".webp": { kind: "image", mime: "image/webp" },
	".gif": { kind: "image", mime: "image/gif" },
	".mp4": { kind: "video", mime: "video/mp4" },
	".webm": { kind: "video", mime: "video/webm" },
	".glb": { kind: "model", mime: "model/gltf-binary" },
	".gltf": { kind: "model", mime: "model/gltf+json" },
};

const SKIP_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	".cache",
	".next",
	".turbo",
	"coverage",
	".venv",
]);

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SCAN_FILES = 48;
const MAX_ART_SCAN_FILES = 240;
const MAX_DEPTH = 4;
const MIN_MEDIA_BYTES = 8192;
const MIN_ART_BYTES = 16_384;
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const ROOT_MARKERS = [
	".git",
	"package.json",
	"Cargo.toml",
	"pyproject.toml",
	"go.mod",
	"Makefile",
	"Gemfile",
	"Package.swift",
	"README.md",
	".pulsar-office",
];
const SHOWCASE_DIRS = [
	"docs/media",
	"docs/screenshots",
	"docs/assets/screenshots",
	"docs/images",
	"screenshots",
	"renders",
	"showcase",
	"press",
	"store",
	"marketing",
	"media",
	"previews",
	"captures",
	"artifacts",
	"game/artifacts",
	"game/screenshots",
	"assets/art",
	"assets/concept",
	"assets/promo",
	"assets/screenshots",
	"public/images",
	"web/public/images",
];
const SKIP_ART_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	".cache",
	".next",
	".turbo",
	"coverage",
	".venv",
	"test",
	"tests",
	"__tests__",
	"__snapshots__",
	"e2e",
	"playwright",
	"fixtures",
	"spec",
	"openspec",
	"textures",
	"materials",
	"pbr",
	"icons",
	"favicons",
	"sprites",
	"tiles",
	"helpmodal",
	"help",
	"modal",
	"modals",
	"ui",
	"hud",
	"fonts",
	"luts",
	"assets.xcassets",
	"ios",
	"android",
	"macos",
	"linux",
	"windows",
	"vendor",
	"third_party",
	".github",
]);
const NON_ART_RE =
	/(?:^|[-_/])(normal|roughness|rough|metallic|metal|ao|orm|albedo|bump|displacement|height|specular|emissive|opacity|mask|alpha|lut|brdf|ibl|env|hdri|cubemap|skybox|lightmap|shadowmap|noise|sdf|icon|favicon|apple-touch|android-chrome|mstile|badge|cursor|sprite|spritesheet|atlas|tileset|tilemap|pause|menu|modal|modals|web-modals|failure|tooltip|overlay|button|dialog|diff|golden|expected|actual|fixture|phone|mobile|portrait|thumb|thumbnail|avatar|placeholder|checker|wireframe|debug|search|radialmenu|helpmodal|leaderboard|logo|ja|ru|de|es|fr|zh|ko|pt|ar)(?:[-_./0-9]|$)/i;
const HERO_KEYWORD_RE =
	/(?:^|[-_/])(hero|title|desktop|gameplay|showcase|screenshot|banner|cover|keyart|key-art|concept|render|promo|gallery|scene|lobby|overview|preview|dark|stage|level|world|board|shift)(?:[-_./0-9]|$)/i;

const CATEGORIES = new Set<WorkCategory>(["perf", "gameplay", "assets", "code", "general"]);

export function sanitizeWorkBoard(agentId: string, raw: unknown): AgentWorkBoard | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const summary = typeof o.summary === "string" ? o.summary.trim().slice(0, 280) : "";
	const category: WorkCategory =
		typeof o.category === "string" && CATEGORIES.has(o.category as WorkCategory)
			? (o.category as WorkCategory)
			: "general";

	const metrics: WorkMetric[] = [];
	if (Array.isArray(o.metrics)) {
		for (const item of o.metrics.slice(0, 8)) {
			if (!item || typeof item !== "object") continue;
			const m = item as Record<string, unknown>;
			if (typeof m.label !== "string" || typeof m.value !== "string") continue;
			metrics.push({
				label: m.label.slice(0, 32),
				value: m.value.slice(0, 32),
				...(typeof m.delta === "string" ? { delta: m.delta.slice(0, 20) } : {}),
				...(m.status === "good" || m.status === "warn" || m.status === "bad"
					? { status: m.status }
					: {}),
			});
		}
	}

	const charts: WorkChart[] = [];
	if (Array.isArray(o.charts)) {
		for (const item of o.charts.slice(0, 4)) {
			if (!item || typeof item !== "object") continue;
			const c = item as Record<string, unknown>;
			if (typeof c.title !== "string" || !Array.isArray(c.series)) continue;
			const series = [];
			for (const s of c.series.slice(0, 4)) {
				if (!s || typeof s !== "object") continue;
				const so = s as Record<string, unknown>;
				if (!Array.isArray(so.points)) continue;
				const points = [];
				for (const pt of so.points.slice(0, 48)) {
					if (!pt || typeof pt !== "object") continue;
					const p = pt as Record<string, unknown>;
					if (typeof p.y !== "number" || !Number.isFinite(p.y)) continue;
					points.push({
						x: typeof p.x === "string" || typeof p.x === "number" ? p.x : points.length,
						y: p.y,
					});
				}
				if (points.length > 0) {
					series.push({
						label: typeof so.label === "string" ? so.label.slice(0, 24) : "value",
						...(typeof so.color === "string" ? { color: so.color.slice(0, 24) } : {}),
						points,
					});
				}
			}
			if (series.length > 0) {
				charts.push({
					id: typeof c.id === "string" ? c.id.slice(0, 40) : `chart-${charts.length}`,
					title: c.title.slice(0, 64),
					unit: typeof c.unit === "string" ? c.unit.slice(0, 16) : "",
					kind: c.kind === "bar" ? "bar" : "line",
					...(typeof c.target === "number" && Number.isFinite(c.target)
						? { target: c.target }
						: {}),
					series,
				});
			}
		}
	}

	const media: WorkMediaItem[] = [];
	if (Array.isArray(o.media)) {
		for (const item of o.media.slice(0, 8)) {
			if (!item || typeof item !== "object") continue;
			const m = item as Record<string, unknown>;
			if (typeof m.url !== "string" || !m.url.trim()) continue;
			const url = m.url.trim();
			// Reject dangerous schemes
			if (/^(javascript|vbscript):/i.test(url)) continue;
			const kind: WorkMediaItem["kind"] =
				m.kind === "video" || m.kind === "model" ? m.kind : "image";
			media.push({
				id: typeof m.id === "string" ? m.id.slice(0, 40) : `media-${media.length}`,
				title: typeof m.title === "string" ? m.title.slice(0, 64) : "Artifact",
				kind,
				url: url.slice(0, 512),
				...(typeof m.caption === "string" ? { caption: m.caption.slice(0, 180) } : {}),
				...(typeof m.updatedAt === "number" ? { updatedAt: m.updatedAt } : {}),
			});
		}
	}

	if (!summary && metrics.length === 0 && charts.length === 0 && media.length === 0) {
		return null;
	}

	return {
		agentId,
		updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : Date.now(),
		summary: summary || "Active work artifacts",
		category,
		metrics,
		charts,
		media,
	};
}

export function inferCategory(text: string): WorkCategory {
	const t = text.toLowerCase();
	if (/perf|fps|latency|bench|mem|cache|cpu|gpu|frame/.test(t)) return "perf";
	if (/game|video|play|level|physics|anim|demo/.test(t)) return "gameplay";
	if (/asset|model|mesh|texture|shader|render|blend|glb|art|ui/.test(t)) return "assets";
	if (/test|refactor|fix|feat|pr|build|api/.test(t)) return "code";
	return "general";
}

export class ArtifactStore {
	private readonly pushed = new Map<string, AgentWorkBoard>();
	private readonly fileCache = new Map<string, { mtimeMs: number; board: AgentWorkBoard | null }>();
	private readonly scanCache = new Map<string, { at: number; items: Array<WorkMediaItem & { rel?: string; mtimeMs?: number }> }>();
	private readonly artCache = new Map<string, { at: number; items: Array<WorkMediaItem & { rel: string; mtimeMs: number }> }>();

	setPushed(agentId: string, raw: unknown): AgentWorkBoard | null {
		const clean = sanitizeWorkBoard(agentId, raw);
		if (!clean) return null;
		this.pushed.set(agentId, clean);
		return clean;
	}

	getPushed(agentId: string): AgentWorkBoard | undefined {
		return this.pushed.get(agentId);
	}

	private buildMediaUrl(agentId: string, relPath: string, version: number): string {
		return `/api/plugins/office/media?agentId=${encodeURIComponent(agentId)}&path=${encodeURIComponent(relPath.replace(/^\.\//, ""))}&v=${Math.round(version)}`;
	}

	async resolveProjectArt(cwd: string | null, agentId: string): Promise<WorkMediaItem[]> {
		if (!cwd) return [];
		const now = Date.now();
		const cached = this.artCache.get(cwd);
		let rawItems: Array<WorkMediaItem & { rel: string; mtimeMs: number }>;
		if (cached && now - cached.at < 60_000) {
			rawItems = cached.items;
		} else {
			rawItems = await scanProjectImages(cwd);
			this.artCache.set(cwd, { at: now, items: rawItems });
		}
		return rawItems.slice(0, 6).map((f) => ({
			id: f.id,
			title: f.title,
			kind: "image",
			url: this.buildMediaUrl(agentId, f.rel, f.mtimeMs),
			caption: f.rel,
			updatedAt: f.mtimeMs,
		}));
	}

	async resolveForAgent(
		agentId: string,
		cwd: string | null,
		activity: string | null,
	): Promise<AgentWorkBoard | undefined> {
		const explicit = this.pushed.get(agentId);
		if (explicit) {
			if (explicit.media.length === 0 && cwd) {
				const art = await this.resolveProjectArt(cwd, agentId);
				if (art.length > 0) return { ...explicit, media: art.slice(0, 4) };
			}
			return explicit;
		}
		if (!cwd) return undefined;

		// 1. Check per-agent `<cwd>/.pulsar-office/artifacts.<agentId>.json` FIRST, then shared `artifacts.json`
		const safeId = agentId.replace(/[^a-zA-Z0-9._-]/g, "_");
		const candidates = [
			join(cwd, ".pulsar-office", `artifacts.${safeId}.json`),
			join(cwd, ".pulsar-office", "artifacts.json"),
		];
		for (const jsonFile of candidates) {
			if (!existsSync(jsonFile)) continue;
			try {
				const st = await stat(jsonFile);
				const cached = this.fileCache.get(jsonFile);
				let rawBoard: AgentWorkBoard | null = null;
				if (cached && cached.mtimeMs === st.mtimeMs) {
					rawBoard = cached.board;
				} else {
					const raw = JSON.parse(await readFile(jsonFile, "utf8"));
					rawBoard = sanitizeWorkBoard(agentId, raw);
					this.fileCache.set(jsonFile, { mtimeMs: st.mtimeMs, board: rawBoard });
				}
				if (rawBoard) {
					// Rewrite relative media URLs per requesting agent so shared artifacts.json
					// never leaks or pins the first agent's agentId into another agent's URLs.
					let media = rawBoard.media.map((m) =>
						m.url.startsWith("/") || /^https?:\/\//i.test(m.url)
							? m
							: {
									...m,
									url: this.buildMediaUrl(agentId, m.url, st.mtimeMs),
								},
					);
					if (media.length === 0) {
						const art = await this.resolveProjectArt(cwd, agentId);
						if (art.length > 0) media = art.slice(0, 4);
					}
					return { ...rawBoard, agentId, media };
				}
			} catch {}
		}

		// 2. Scan recent visual artifacts in agent cwd (cached for 15s, URL agentId bound per caller)
		const now = Date.now();
		const sc = this.scanCache.get(cwd);
		let rawItems: Array<WorkMediaItem & { rel?: string; mtimeMs?: number }>;
		if (sc && now - sc.at < 15_000) {
			rawItems = sc.items;
		} else {
			rawItems = await scanRecentMedia(cwd, now);
			this.scanCache.set(cwd, { at: now, items: rawItems });
		}
		if (rawItems.length === 0) {
			const fallbackArt = await this.resolveProjectArt(cwd, agentId);
			if (fallbackArt.length === 0) return undefined;
			return {
				agentId,
				updatedAt: fallbackArt[0]?.updatedAt ?? now,
				summary: activity || `${fallbackArt.length} project visual asset${fallbackArt.length === 1 ? "" : "s"}`,
				category: inferCategory(activity ?? ""),
				metrics: [],
				charts: [],
				media: fallbackArt.slice(0, 4),
			};
		}

		const items: WorkMediaItem[] = rawItems.slice(0, 6).map((f) => ({
			id: f.id,
			title: f.title,
			kind: f.kind,
			url: f.rel ? this.buildMediaUrl(agentId, f.rel, f.mtimeMs ?? now) : f.url,
			...(f.caption ? { caption: f.caption } : {}),
			...(f.updatedAt !== undefined ? { updatedAt: f.updatedAt } : {}),
		}));

		return {
			agentId,
			updatedAt: items[0]?.updatedAt ?? now,
			summary: activity || `${rawItems.length} recent visual artifact${rawItems.length === 1 ? "" : "s"} in workspace`,
			category: items.some((i) => i.kind === "video")
				? "gameplay"
				: items.some((i) => i.kind === "model")
					? "assets"
					: inferCategory(activity ?? ""),
			metrics: [],
			charts: [],
			media: items,
		};
	}
}

async function readImageDimensions(filePath: string): Promise<{ width: number; height: number } | null> {
	let fh;
	try {
		fh = await open(filePath, "r");
		const buf = Buffer.allocUnsafe(32_768);
		const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
		if (bytesRead < 24) return null;

		// PNG signature + IHDR
		if (
			buf[0] === 0x89 &&
			buf[1] === 0x50 &&
			buf[2] === 0x4e &&
			buf[3] === 0x47 &&
			buf[4] === 0x0d &&
			buf[5] === 0x0a &&
			buf[6] === 0x1a &&
			buf[7] === 0x0a
		) {
			const width = buf.readUInt32BE(16);
			const height = buf.readUInt32BE(20);
			return width > 0 && height > 0 ? { width, height } : null;
		}

		// JPEG SOF0..SOF3
		if (buf[0] === 0xff && buf[1] === 0xd8) {
			let pos = 2;
			while (pos + 9 < bytesRead) {
				if (buf[pos] !== 0xff) {
					pos++;
					continue;
				}
				const marker = buf[pos + 1]!;
				if (marker === 0xff) {
					pos++;
					continue;
				}
				if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
					pos += 2;
					continue;
				}
				if (marker >= 0xc0 && marker <= 0xc3) {
					const height = buf.readUInt16BE(pos + 5);
					const width = buf.readUInt16BE(pos + 7);
					return width > 0 && height > 0 ? { width, height } : null;
				}
				const segLen = buf.readUInt16BE(pos + 2);
				if (segLen < 2) return null;
				pos += 2 + segLen;
			}
			return null;
		}

		// WebP (RIFF....WEBP)
		if (
			bytesRead >= 30 &&
			buf.toString("ascii", 0, 4) === "RIFF" &&
			buf.toString("ascii", 8, 12) === "WEBP"
		) {
			const chunk = buf.toString("ascii", 12, 16);
			if (chunk === "VP8X") {
				const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
				const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
				return width > 0 && height > 0 ? { width, height } : null;
			}
			if (chunk === "VP8L" && buf[20] === 0x2f) {
				const b = buf.readUInt32LE(21);
				const width = (b & 0x3fff) + 1;
				const height = ((b >> 14) & 0x3fff) + 1;
				return width > 0 && height > 0 ? { width, height } : null;
			}
			if (chunk === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
				const width = buf.readUInt16LE(26) & 0x3fff;
				const height = buf.readUInt16LE(28) & 0x3fff;
				return width > 0 && height > 0 ? { width, height } : null;
			}
		}
		return null;
	} catch {
		return null;
	} finally {
		await fh?.close().catch(() => {});
	}
}

function isProjectRoot(cwd: string): boolean {
	return ROOT_MARKERS.some((marker) => existsSync(join(cwd, marker)));
}

function normalizeArtStem(name: string): string {
	return name
		.replace(/\.[^.]+$/, "")
		.toLowerCase()
		.replace(/[-_](dark|light|desktop|phone|mobile|v\d+)$/g, "")
		.replace(/[-_]\d+$/g, "");
}

function parseLocalImagePaths(text: string, baseDir: string, cwd: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const add = (raw: string) => {
		const cleaned = raw.trim().replace(/^<|>$/g, "").split(/[?#\s]/)[0] ?? "";
		if (!cleaned) return;
		if (/^(https?:|data:|mailto:|#)/i.test(cleaned)) return;
		if (/shields\.io|badge/i.test(cleaned)) return;
		if (!IMAGE_EXTS.has(extname(cleaned).toLowerCase())) return;
		const abs = resolve(baseDir, cleaned);
		const rel = relative(cwd, abs).replace(/\\/g, "/");
		if (rel.startsWith("..") || seen.has(rel)) return;
		seen.add(rel);
		out.push(rel);
	};
	for (const m of text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) add(m[1] ?? "");
	for (const m of text.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) add(m[1] ?? "");
	return out;
}

async function scanProjectImages(
	cwd: string,
): Promise<Array<WorkMediaItem & { rel: string; mtimeMs: number }>> {
	if (!isProjectRoot(cwd)) return [];

	const now = Date.now();
	const curatedSet = new Set<string>();
	const readmeSet = new Set<string>();

	// 1. Optional explicit curation: <cwd>/.pulsar-office/gallery.json
	const galleryPath = join(cwd, ".pulsar-office", "gallery.json");
	if (existsSync(galleryPath)) {
		try {
			const raw = JSON.parse(await readFile(galleryPath, "utf8")) as unknown;
			const list = Array.isArray(raw)
				? raw
				: raw && typeof raw === "object" && Array.isArray((raw as { images?: unknown[] }).images)
					? (raw as { images: unknown[] }).images
					: [];
			for (const entry of list.slice(0, 24)) {
				if (typeof entry !== "string" || !entry.trim()) continue;
				const abs = resolve(cwd, entry.trim());
				const rel = relative(cwd, abs).replace(/\\/g, "/");
				if (!rel.startsWith("..")) curatedSet.add(rel);
			}
		} catch {}
	}

	// 2. Hero images linked from README.md / docs/README.md
	for (const readmeRel of ["README.md", "docs/README.md"]) {
		const full = join(cwd, readmeRel);
		if (!existsSync(full)) continue;
		try {
			const content = (await readFile(full, "utf8")).slice(0, 65_536);
			for (const rel of parseLocalImagePaths(content, dirname(full), cwd)) {
				readmeSet.add(rel);
			}
		} catch {}
	}

	const preferredSet = new Set<string>();
	const seen = new Set<string>();
	const candidates: Array<{ rel: string; name: string; mtimeMs: number; score: number }> = [];

	const evaluateFile = async (rel: string, name: string, inShowcaseDir: boolean) => {
		const normRel = rel.replace(/\\/g, "/");
		if (seen.has(normRel)) return;
		seen.add(normRel);
		if (!IMAGE_EXTS.has(extname(name).toLowerCase())) return;
		const curated = curatedSet.has(normRel);
		const inReadme = readmeSet.has(normRel);
		if (!curated && NON_ART_RE.test(normRel)) return;

		const full = join(cwd, normRel);
		let st;
		try {
			st = await stat(full);
		} catch {
			return;
		}
		if (!st.isFile() || st.size < (curated ? 4096 : MIN_ART_BYTES)) return;

		const dims = await readImageDimensions(full);
		if (!dims) return;
		if (!curated && (dims.width < 520 || dims.height < 280)) return;
		const aspect = dims.width / dims.height;
		if (!curated && (aspect < 1.18 || aspect > 2.5)) return;

		let score = 0;
		if (curated) score += 200;
		if (inReadme) score += 130;

		const ageMs = now - st.mtimeMs;
		const day = 24 * 60 * 60 * 1000;
		if (ageMs <= 2 * day) score += 75;
		else if (ageMs <= 14 * day) score += 50;
		else if (ageMs <= 45 * day) score += 30;
		else if (ageMs <= 120 * day) score += 12;
		else if (ageMs > 365 * day) score -= 15;

		if (HERO_KEYWORD_RE.test(normRel)) score += 45;
		if (inShowcaseDir || preferredSet.has(normRel)) score += 20;

		if (dims.width >= 1200 && dims.height >= 675 && st.size >= 50_000) score += 30;
		else if (dims.width >= 800 && dims.height >= 450) score += 15;
		if (aspect >= 1.45 && aspect <= 2.05) score += 25;
		if (/[-_.]light(?:[-_.]|$)/i.test(name)) score -= 8;

		if (!curated && !inReadme && score < 60) return;
		candidates.push({ rel: normRel, name, mtimeMs: st.mtimeMs, score });
	};

	// Stage A: curated entries, README images, and high-signal showcase dirs
	for (const rel of curatedSet) await evaluateFile(rel, rel.split("/").pop() ?? rel, true);
	for (const rel of readmeSet) await evaluateFile(rel, rel.split("/").pop() ?? rel, true);

	let walked = 0;
	const walkDir = async (dir: string, depth: number, maxDepth: number, inShowcase: boolean) => {
		if (depth > maxDepth || walked >= MAX_ART_SCAN_FILES) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			if (walked >= MAX_ART_SCAN_FILES) break;
			if (ent.name.startsWith(".") && ent.name !== ".pulsar-office") continue;
			const lowName = ent.name.toLowerCase();
			const full = join(dir, ent.name);
			if (ent.isDirectory()) {
				if (SKIP_ART_DIRS.has(lowName)) continue;
				await walkDir(full, depth + 1, maxDepth, inShowcase);
				continue;
			}
			const ext = extname(ent.name).toLowerCase();
			if (!IMAGE_EXTS.has(ext)) continue;
			walked++;
			const rel = relative(cwd, full).replace(/\\/g, "/");
			if (inShowcase) preferredSet.add(rel);
			await evaluateFile(rel, ent.name, inShowcase);
		}
	};

	for (const sub of SHOWCASE_DIRS) {
		const target = join(cwd, sub);
		if (existsSync(target)) {
			await walkDir(target, 0, 2, true);
		}
	}

	// Stage B: bounded general repo walk (skipping noisy/test/texture/icon dirs)
	await walkDir(cwd, 0, MAX_DEPTH, false);

	candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.mtimeMs - a.mtimeMs));

	// Diversity selection: prefer distinct normalized filename stems first so 3 walls show 3 distinct views
	const chosen: typeof candidates = [];
	const usedStems = new Set<string>();
	for (const c of candidates) {
		if (chosen.length >= 6) break;
		const stem = normalizeArtStem(c.name);
		if (usedStems.has(stem)) continue;
		usedStems.add(stem);
		chosen.push(c);
	}
	if (chosen.length < 6) {
		const chosenRels = new Set(chosen.map((c) => c.rel));
		for (const c of candidates) {
			if (chosen.length >= 6) break;
			if (chosenRels.has(c.rel)) continue;
			chosen.push(c);
		}
	}

	return chosen.map((f, i) => ({
		id: `art-${i}`,
		title: f.name,
		kind: "image",
		url: "",
		rel: f.rel,
		mtimeMs: f.mtimeMs,
		caption: f.rel,
		updatedAt: f.mtimeMs,
	}));
}

async function scanRecentMedia(
	cwd: string,
	now: number,
): Promise<Array<WorkMediaItem & { rel: string; mtimeMs: number }>> {
	const found: Array<{ rel: string; name: string; kind: WorkMediaItem["kind"]; mtimeMs: number }> = [];
	const walk = async (dir: string, depth: number) => {
		if (depth > MAX_DEPTH || found.length >= MAX_SCAN_FILES) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			if (found.length >= MAX_SCAN_FILES) break;
			if (ent.name.startsWith(".") && ent.name !== ".pulsar-office") continue;
			const full = join(dir, ent.name);
			if (ent.isDirectory()) {
				if (!SKIP_DIRS.has(ent.name)) await walk(full, depth + 1);
				continue;
			}
			const info = MEDIA_EXT[extname(ent.name).toLowerCase()];
			if (!info) continue;
			try {
				const st = await stat(full);
				if (now - st.mtimeMs <= RECENT_MS && (info.kind !== "image" || st.size >= MIN_MEDIA_BYTES)) {
					found.push({
						rel: relative(cwd, full).replace(/\\/g, "/"),
						name: ent.name,
						kind: info.kind,
						mtimeMs: st.mtimeMs,
					});
				}
			} catch {}
		}
	};
	await walk(cwd, 0);
	found.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return found.map((f, i) => ({
		id: `scan-${i}`,
		title: f.name,
		kind: f.kind,
		url: "",
		rel: f.rel,
		mtimeMs: f.mtimeMs,
		caption: f.rel,
		updatedAt: f.mtimeMs,
	}));
}

/**
 * Safely resolve and serve a media file strictly confined within `cwd` using `realpath`.
 * Supports HTTP Range requests so HTML5 `<video>` scrubbing works seamlessly.
 */
export async function serveConfinedMedia(
	req: Request,
	cwd: string,
	relPath: string,
): Promise<Response> {
	if (!relPath || relPath.includes("\0")) {
		return new Response("bad path", { status: 400 });
	}
	const cleaned = normalize(relPath).replace(/^(\.\.[/\\])+/, "");
	const candidate = resolve(cwd, cleaned);
	let realBase: string;
	let realFile: string;
	try {
		realBase = await realpath(cwd);
		realFile = await realpath(candidate);
	} catch {
		return new Response("not found", { status: 404 });
	}
	if (realFile !== realBase && !realFile.startsWith(realBase + sep)) {
		return new Response("forbidden", { status: 403 });
	}
	const ext = extname(realFile).toLowerCase();
	const meta = MEDIA_EXT[ext];
	if (!meta) {
		return new Response("unsupported media type", { status: 415 });
	}
	const st = await stat(realFile).catch(() => null);
	if (!st?.isFile()) return new Response("not found", { status: 404 });

	const baseHeaders: Record<string, string> = {
		"Content-Type": meta.mime,
		"Accept-Ranges": "bytes",
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, max-age=30",
	};

	const range = req.headers.get("range");
	if (range && st.size > 0) {
		const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
		if (m && (m[1] || m[2])) {
			const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
			const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
			if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && start < st.size) {
				const stream = Readable.toWeb(createReadStream(realFile, { start, end })) as unknown as ReadableStream<Uint8Array>;
				return new Response(stream, {
					status: 206,
					headers: {
						...baseHeaders,
						"Content-Range": `bytes ${start}-${end}/${st.size}`,
						"Content-Length": String(end - start + 1),
					},
				});
			}
		}
		return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${st.size}` } });
	}

	const stream = Readable.toWeb(createReadStream(realFile)) as unknown as ReadableStream<Uint8Array>;
	return new Response(stream, {
		status: 200,
		headers: {
			...baseHeaders,
			"Content-Length": String(st.size),
		},
	});
}

const CONF_TASK_STATUSES = new Set<ConferenceScreenTask["status"]>(["done", "active", "blocked", "todo"]);

export function sanitizeConferenceScreen(raw: unknown): ConferenceScreenContent | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const roomKey = typeof o.roomKey === "string" ? o.roomKey.trim().slice(0, 64) : "";
	const title = typeof o.title === "string" ? o.title.trim().slice(0, 80) : "";
	if (!roomKey || !title) return null;
	const tasks: ConferenceScreenTask[] = [];
	if (Array.isArray(o.tasks)) {
		for (const it of o.tasks.slice(0, 12)) {
			if (!it || typeof it !== "object") continue;
			const t = it as Record<string, unknown>;
			if (typeof t.title !== "string" || !t.title.trim()) continue;
			const st =
				typeof t.status === "string" && CONF_TASK_STATUSES.has(t.status as ConferenceScreenTask["status"])
					? (t.status as ConferenceScreenTask["status"])
					: "todo";
			tasks.push({
				id: typeof t.id === "string" ? t.id.slice(0, 32) : `t-${tasks.length}`,
				title: t.title.trim().slice(0, 80),
				status: st,
				...(typeof t.owner === "string" && t.owner.trim() ? { owner: t.owner.trim().slice(0, 32) } : {}),
			});
		}
	}
	const metrics: WorkMetric[] = [];
	if (Array.isArray(o.metrics)) {
		for (const it of o.metrics.slice(0, 6)) {
			if (!it || typeof it !== "object") continue;
			const m = it as Record<string, unknown>;
			if (typeof m.label !== "string" || typeof m.value !== "string") continue;
			metrics.push({
				label: m.label.slice(0, 32),
				value: m.value.slice(0, 32),
				...(typeof m.delta === "string" ? { delta: m.delta.slice(0, 20) } : {}),
				...(m.status === "good" || m.status === "warn" || m.status === "bad" ? { status: m.status } : {}),
				...(Array.isArray(m.trend) ? { trend: m.trend.filter((v): v is number => Number.isFinite(v)).slice(-24) } : {}),
			});
		}
	}
	const pctRaw = typeof o.progressPct === "number" && Number.isFinite(o.progressPct) ? o.progressPct : undefined;
	return {
		roomKey,
		title,
		...(typeof o.subtitle === "string" && o.subtitle.trim() ? { subtitle: o.subtitle.trim().slice(0, 120) } : {}),
		...(pctRaw !== undefined ? { progressPct: Math.max(0, Math.min(100, Math.round(pctRaw))) } : {}),
		...(typeof o.statusText === "string" && o.statusText.trim() ? { statusText: o.statusText.trim().slice(0, 32) } : {}),
		...(tasks.length > 0 ? { tasks } : {}),
		...(metrics.length > 0 ? { metrics } : {}),
		...(typeof o.decision === "string" && o.decision.trim() ? { decision: o.decision.trim().slice(0, 160) } : {}),
		...(typeof o.notes === "string" && o.notes.trim() ? { notes: o.notes.trim().slice(0, 160) } : {}),
		...(typeof o.updatedBy === "string" && o.updatedBy.trim() ? { updatedBy: o.updatedBy.trim().slice(0, 48) } : {}),
		updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : Date.now(),
	};
}

export async function scanConferenceScreenFile(
	cwd: string,
	roomKey: string,
): Promise<ConferenceScreenContent | null> {
	for (const rel of [".office/conference.json", ".pulsar-office/conference.json"]) {
		const p = join(cwd, rel);
		if (!existsSync(p)) continue;
		try {
			const raw = JSON.parse(await readFile(p, "utf8"));
			const parsed = sanitizeConferenceScreen({ ...(raw as Record<string, unknown>), roomKey: (raw as { roomKey?: string })?.roomKey || roomKey });
			if (parsed) return parsed;
		} catch {}
	}
	return null;
}
