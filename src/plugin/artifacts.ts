import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type {
	AgentWorkBoard,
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
const MAX_DEPTH = 4;
const MIN_MEDIA_BYTES = 8192;
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const PREFERRED_ART_DIRS = ["docs/media", "media", "screenshots", "assets", "renders", "public", "images", "previews"];
const PBR_MAP_RE = /(?:^|[-_/])(normal|roughness|rough|metallic|metal|ao|orm|albedo|bump|displacement|height|specular|emissive|opacity)(?:[-_./]|$)/i;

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

async function scanProjectImages(
	cwd: string,
): Promise<Array<WorkMediaItem & { rel: string; mtimeMs: number }>> {
	const found: Array<{ rel: string; name: string; mtimeMs: number; rank: number }> = [];
	const seen = new Set<string>();
	const rankOf = (rel: string): number => {
		const low = rel.toLowerCase();
		for (let i = 0; i < PREFERRED_ART_DIRS.length; i++) {
			if (low.includes(`${PREFERRED_ART_DIRS[i]}/`) || low.startsWith(`${PREFERRED_ART_DIRS[i]}/`)) {
				return i;
			}
		}
		return PREFERRED_ART_DIRS.length + 1;
	};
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
			const ext = extname(ent.name).toLowerCase();
			if (!IMAGE_EXTS.has(ext)) continue;
			if (PBR_MAP_RE.test(ent.name)) continue;
			try {
				const st = await stat(full);
				if (st.size < MIN_MEDIA_BYTES) continue;
				const rel = relative(cwd, full).replace(/\\/g, "/");
				if (seen.has(rel)) continue;
				seen.add(rel);
				found.push({ rel, name: ent.name, mtimeMs: st.mtimeMs, rank: rankOf(rel) });
			} catch {}
		}
	};
	await walk(cwd, 0);
	found.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.mtimeMs - a.mtimeMs));
	return found.map((f, i) => ({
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
