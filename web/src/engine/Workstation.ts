import * as THREE from "three";
import type {
	AgentWorkBoard,
	OfficeAgent,
	WorkChart,
	WorkMediaItem,
} from "../../../src/shared/types.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import { DESK_HEIGHT, type DeskSlot, type FloorLayout } from "./FloorLayout.ts";

export interface CrtDisplay {
	deskKey: string;
	canvas: HTMLCanvasElement | null;
	ctx: CanvasRenderingContext2D | null;
	tex: THREE.CanvasTexture;
	isSharedStandby: boolean;
	scale: number;
	mat: THREE.ShaderMaterial;
	lines: string[];
	lastDrawAt: number;
	bootAnim: number;
	alertFlash: number;
}

export interface DeskInstance {
	slot: DeskSlot;
	group: THREE.Group;
	chairGroup: THREE.Group;
	chairIndex: number;
	lastChairYaw: number;
	terminalGroup: THREE.Group;
	crt: CrtDisplay;
	highlightRing: THREE.Mesh;
	subagentOrbGroup: THREE.Group;
	subagentLabelCanvas: HTMLCanvasElement | null;
	subagentLabelTex: THREE.CanvasTexture | null;
	lastSubCount: number;
	agentId: string | null;
}

export interface WorkstationSystem {
	group: THREE.Group;
	desks: Map<string, DeskInstance>;
	setTranscriptLines(agentId: string, lines: string[]): void;
	setHoveredDesk(deskKey: string | null): void;
	syncChairYaws(yawsByDeskKey: Map<string, number>): void;
	update(
		dt: number,
		elapsed: number,
		agentsById: Map<string, OfficeAgent>,
		playerPos?: THREE.Vector3,
	): void;
	dispose(): void;
}

const CRT_VERTEX = /* glsl */ `
	varying vec2 vUv;
	void main() {
		vUv = uv;
		gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
	}
`;

const CRT_FRAGMENT = /* glsl */ `
	uniform sampler2D uMap;
	uniform float uTime;
	uniform float uAlert;
	uniform float uBoot;
	uniform float uEmpty;
	varying vec2 vUv;

	void main() {
		vec2 cc = vUv - 0.5;
		float dist = dot(cc, cc);
		vec2 uv = vUv + cc * dist * 0.04;
		if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
			gl_FragColor = vec4(0.01, 0.02, 0.02, 1.0);
			return;
		}
		float scan = 0.92 + 0.08 * sin(uv.y * 260.0 + uTime * 2.0);
		float roll = 0.96 + 0.05 * smoothstep(0.0, 0.08, abs(fract(uv.y + uTime * 0.16) - 0.5));
		float vig = smoothstep(0.92, 0.22, dist);

		vec3 texCol = texture2D(uMap, uv).rgb;
		float openY = smoothstep(0.0, 1.0, uBoot);
		float beamMask = smoothstep(openY * 0.55 + 0.01, openY * 0.55 - 0.02, abs(vUv.y - 0.5));
		float flashLine = (1.0 - openY) * smoothstep(0.04, 0.0, abs(vUv.y - 0.5)) * 1.8;

		float boost = mix(1.18, 1.42, uAlert) * mix(1.0, 0.85, uEmpty);
		vec3 col = texCol * scan * roll * vig * boost * beamMask;
		col += vec3(0.4, 1.0, 0.82) * flashLine;

		if (uAlert > 0.1) {
			float pulse = 0.5 + 0.5 * sin(uTime * 6.0);
			col += vec3(0.28, 0.02, 0.03) * uAlert * (1.0 - vig) * (0.6 + 0.4 * pulse);
		}
		gl_FragColor = vec4(col, 1.0);
	}
`;

// Cached live HTMLImageElement & looping HTMLVideoElement pools with LRU eviction + X-Pulsar header fetch
const MAX_MEDIA_CACHE = 24;
const imgCache = new Map<string, HTMLImageElement>();
const videoCache = new Map<string, HTMLVideoElement>();
const objectUrls = new Map<string, string>();
const inflightMedia = new Set<string>();

function resolveAuthedSrc(url: string, apply: (resolvedUrl: string) => void): void {
	if (!url.startsWith("/api/")) {
		apply(url);
		return;
	}
	const existing = objectUrls.get(url);
	if (existing) {
		apply(existing);
		return;
	}
	if (inflightMedia.has(url)) return;
	inflightMedia.add(url);
	void fetch(url, { headers: { "X-Pulsar": "1" } })
		.then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
		.then((blob) => {
			const obj = URL.createObjectURL(blob);
			objectUrls.set(url, obj);
			apply(obj);
		})
		.catch(() => {})
		.finally(() => inflightMedia.delete(url));
}

function touchCache<T>(map: Map<string, T>, key: string, val: T): void {
	map.delete(key);
	map.set(key, val);
	if (map.size > MAX_MEDIA_CACHE) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) {
			const v = map.get(oldest);
			map.delete(oldest);
			if (v instanceof HTMLVideoElement) {
				v.pause();
				v.src = "";
				v.load();
			}
			const obj = objectUrls.get(oldest);
			if (obj) {
				URL.revokeObjectURL(obj);
				objectUrls.delete(oldest);
			}
		}
	}
}

function getMediaImage(url: string): HTMLImageElement | null {
	let img = imgCache.get(url);
	if (!img) {
		img = new Image();
		img.crossOrigin = "anonymous";
		const target = img;
		resolveAuthedSrc(url, (src) => {
			target.src = src;
		});
	}
	touchCache(imgCache, url, img);
	return img.complete && img.naturalWidth > 0 ? img : null;
}

function getMediaVideo(url: string): HTMLVideoElement | null {
	let vid = videoCache.get(url);
	if (!vid) {
		vid = document.createElement("video");
		vid.crossOrigin = "anonymous";
		vid.muted = true;
		vid.loop = true;
		vid.playsInline = true;
		vid.autoplay = true;
		vid.preload = "auto";
		const target = vid;
		resolveAuthedSrc(url, (src) => {
			target.src = src;
			void target.play().catch(() => {});
		});
	} else if (vid.paused && vid.readyState >= 2) {
		void vid.play().catch(() => {});
	}
	touchCache(videoCache, url, vid);
	return vid.readyState >= 2 ? vid : null;
}

function drawChartOnCanvas(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	chart: WorkChart,
	isAlert: boolean,
) {
	ctx.fillStyle = "rgba(4, 22, 18, 0.9)";
	ctx.fillRect(x, y, w, h);
	ctx.strokeStyle = isAlert ? "rgba(255,78,95,0.45)" : "rgba(74,218,174,0.42)";
	ctx.lineWidth = 1.5;
	ctx.strokeRect(x, y, w, h);

	ctx.fillStyle = isAlert ? "#ffc7cd" : "#c8ffee";
	ctx.font = '700 13px "SF Mono", Menlo, monospace';
	ctx.textAlign = "left";
	ctx.textBaseline = "top";
	ctx.fillText(chart.title.toUpperCase().slice(0, 34), x + 10, y + 6);

	const padL = 44;
	const padR = 14;
	const padT = 26;
	const padB = 22;
	const pw = w - padL - padR;
	const ph = h - padT - padB;
	const ox = x + padL;
	const oy = y + padT;

	let maxVal = chart.target ?? 1;
	let minVal = 0;
	for (const s of chart.series) {
		for (const pt of s.points) {
			if (pt.y > maxVal) maxVal = pt.y;
			if (pt.y < minVal) minVal = pt.y;
		}
	}
	const span = Math.max(0.01, (maxVal - minVal) * 1.15);
	const yFor = (val: number) => oy + ph - ((val - minVal) / span) * ph;

	// Horizontal grid + Y labels
	ctx.strokeStyle = "rgba(94, 242, 194, 0.14)";
	ctx.fillStyle = "#68bfa4";
	ctx.font = '500 10px "SF Mono", Menlo, monospace';
	ctx.textAlign = "right";
	ctx.textBaseline = "middle";
	for (let i = 0; i <= 2; i++) {
		const frac = i / 2;
		const v = minVal + frac * span;
		const py = oy + ph - frac * ph;
		ctx.beginPath();
		ctx.moveTo(ox, py);
		ctx.lineTo(ox + pw, py);
		ctx.stroke();
		ctx.fillText(`${v >= 10 ? v.toFixed(0) : v.toFixed(1)}`, ox - 6, py);
	}

	// Target budget dashed line
	if (chart.target !== undefined) {
		const ty = yFor(chart.target);
		ctx.save();
		ctx.strokeStyle = "#ffd166";
		ctx.setLineDash([5, 4]);
		ctx.beginPath();
		ctx.moveTo(ox, ty);
		ctx.lineTo(ox + pw, ty);
		ctx.stroke();
		ctx.restore();
		ctx.textAlign = "right";
		ctx.fillStyle = "#ffd166";
		ctx.fillText(`budget ${chart.target}${chart.unit}`, ox + pw - 2, Math.max(oy + 7, ty - 7));
	}

	const palette = ["#5ef2c2", "#ffbe5c", "#74b9ff", "#ff5c6a"];
	chart.series.forEach((s, si) => {
		const col = s.color || palette[si % palette.length]!;
		const n = s.points.length;
		if (chart.kind === "bar") {
			const bw = Math.max(6, (pw / Math.max(1, n)) * 0.68 / Math.max(1, chart.series.length));
			ctx.fillStyle = col;
			s.points.forEach((pt, pi) => {
				const bx = ox + (pi / Math.max(1, n)) * pw + si * (bw + 2) + 4;
				const by = yFor(pt.y);
				ctx.fillRect(bx, by, bw, oy + ph - by);
			});
		} else {
			ctx.strokeStyle = col;
			ctx.lineWidth = 2.6;
			ctx.beginPath();
			s.points.forEach((pt, pi) => {
				const px = ox + (pi / Math.max(1, n - 1)) * pw;
				const py = yFor(pt.y);
				if (pi === 0) ctx.moveTo(px, py);
				else ctx.lineTo(px, py);
			});
			ctx.stroke();

			// Glow dot on latest value
			const last = s.points[n - 1]!;
			const lx = ox + pw;
			const ly = yFor(last.y);
			ctx.fillStyle = col;
			ctx.beginPath();
			ctx.arc(lx, ly, 4, 0, Math.PI * 2);
			ctx.fill();
		}
	});

	// Legend + latest value at top right
	const first = chart.series[0];
	const latest = first?.points[first.points.length - 1];
	if (latest) {
		ctx.textAlign = "right";
		ctx.textBaseline = "top";
		ctx.fillStyle = "#5ef2c2";
		ctx.font = '700 13px "SF Mono", Menlo, monospace';
		ctx.fillText(
			`${latest.y >= 10 ? latest.y.toFixed(0) : latest.y.toFixed(2)}${chart.unit}`,
			x + w - 10,
			y + 6,
		);
	}
	// X labels
	const firstX = chart.series[0]?.points[0]?.x;
	const lastX = chart.series[0]?.points[chart.series[0].points.length - 1]?.x;
	if (firstX !== undefined && lastX !== undefined) {
		ctx.fillStyle = "#5c9e8b";
		ctx.font = '500 10px "SF Mono", Menlo, monospace';
		ctx.textBaseline = "bottom";
		ctx.textAlign = "left";
		ctx.fillText(String(firstX), ox, y + h - 4);
		ctx.textAlign = "right";
		ctx.fillText(String(lastX), ox + pw, y + h - 4);
	}
}

function drawMediaOnCanvas(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	item: WorkMediaItem,
	elapsed: number,
) {
	ctx.fillStyle = "#04120f";
	ctx.fillRect(x, y, w, h);

	let drawn = false;
	const dstX = x + 2;
	const dstY = y + 2;
	const dstW = w - 4;
	const dstH = h - 26;
	const drawFit = (src: CanvasImageSource, sw: number, sh: number, cover: boolean) => {
		if (sw <= 0 || sh <= 0) return;
		const srcAspect = sw / sh;
		const dstAspect = dstW / dstH;
		if (cover) {
			let sx = 0, sy = 0, cw = sw, ch = sh;
			if (srcAspect > dstAspect) {
				cw = sh * dstAspect;
				sx = (sw - cw) * 0.5;
			} else {
				ch = sw / dstAspect;
				sy = (sh - ch) * 0.5;
			}
			ctx.drawImage(src, sx, sy, cw, ch, dstX, dstY, dstW, dstH);
		} else {
			let dw = dstW, dh = dstH;
			if (srcAspect > dstAspect) dh = dstW / srcAspect;
			else dw = dstH * srcAspect;
			ctx.drawImage(src, dstX + (dstW - dw) * 0.5, dstY + (dstH - dh) * 0.5, dw, dh);
		}
	};
	if (item.kind === "video") {
		const vid = getMediaVideo(item.url);
		if (vid) {
			drawFit(vid, vid.videoWidth, vid.videoHeight, false);
			drawn = true;
		}
	} else {
		const img = getMediaImage(item.url);
		if (img) {
			drawFit(img, img.naturalWidth, img.naturalHeight, true);
			drawn = true;
		}
	}

	if (!drawn) {
		// Clean wireframe / loading card
		ctx.strokeStyle = "rgba(94, 242, 194, 0.28)";
		ctx.strokeRect(x + 12, y + 12, w - 24, h - 46);
		ctx.fillStyle = "#76d6b8";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.font = '600 15px "SF Mono", Menlo, monospace';
		ctx.fillText(
			item.kind === "video" ? "▶ STREAMING VIDEO..." : item.kind === "model" ? "◇ 3D ASSET PREVIEW" : "LOADING ARTIFACT...",
			x + w * 0.5,
			y + (h - 24) * 0.5,
		);
	}

	// Bottom caption strip inside CRT media frame
	ctx.fillStyle = "rgba(6, 24, 19, 0.92)";
	ctx.fillRect(x, y + h - 24, w, 24);
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.font = '700 11px "SF Mono", Menlo, monospace';
	ctx.fillStyle = item.kind === "video" ? "#ffbe5c" : "#5ef2c2";
	const badge = item.kind === "video" ? (Math.floor(elapsed * 2) % 2 === 0 ? "● LIVE VID" : "○ LIVE VID") : item.kind === "model" ? "◇ 3D ASSET" : "▣ SCREENSHOT";
	ctx.fillText(badge, x + 8, y + h - 12);

	ctx.fillStyle = "#dffaf0";
	ctx.font = '500 12px "SF Mono", Menlo, monospace';
	ctx.fillText(item.title.slice(0, 32), x + 98, y + h - 12);

	ctx.strokeStyle = "rgba(94, 242, 194, 0.48)";
	ctx.lineWidth = 1.5;
	ctx.strokeRect(x, y, w, h);
}

function renderCrtCanvas(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	agent: OfficeAgent | null,
	lines: string[],
	elapsed: number,
	roomLabel: string,
) {
	if (!agent) {
		ctx.fillStyle = "#061411";
		ctx.fillRect(0, 0, w, h);
		ctx.strokeStyle = "rgba(88, 224, 180, 0.25)";
		ctx.lineWidth = 2;
		ctx.strokeRect(14, 14, w - 28, h - 28);

		ctx.fillStyle = "#5ee0b6";
		ctx.font = '700 22px "SF Mono", Menlo, monospace';
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText("TERMINAL · STANDBY", w * 0.5, h * 0.34);

		ctx.fillStyle = "#b9f5e0";
		ctx.font = '600 28px "Helvetica Neue", Helvetica, Arial, sans-serif';
		ctx.fillText("EMPTY WORKSTATION", w * 0.5, h * 0.49);

		const blink = Math.floor(elapsed * 1.8) % 2 === 0;
		ctx.fillStyle = blink ? "#67ffd0" : "#2e8b70";
		ctx.font = '600 20px "SF Mono", Menlo, monospace';
		ctx.fillText(`[E] SPAWN AGENT · ${roomLabel.toUpperCase()}`, w * 0.5, h * 0.66);
		return;
	}

	const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
	const isBusy = agent.status === "busy";
	const board: AgentWorkBoard | undefined = agent.workBoard;

	ctx.fillStyle = isAlert ? "#1d0609" : "#041612";
	ctx.fillRect(0, 0, w, h);

	// Header band
	ctx.fillStyle = isAlert ? "#6e0f1c" : "#0c352c";
	ctx.fillRect(0, 0, w, 42);
	ctx.strokeStyle = isAlert ? "#ff4e5f" : "#3bc49d";
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.moveTo(0, 42);
	ctx.lineTo(w, 42);
	ctx.stroke();

	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillStyle = isAlert ? "#ffe2e5" : "#c8ffee";
	ctx.font = '700 17px "SF Mono", Menlo, monospace';
	const branchTag = agent.branch ? ` [${agent.branch.slice(0, 14)}]` : "";
	ctx.fillText(`${agent.name.toUpperCase()} · ${agent.harness.toUpperCase()}${branchTag}`, 14, 21);

	const staleIdle = !isAlert && !isBusy && Date.now() - agent.lastSeen > 15 * 60 * 1000;
	ctx.textAlign = "right";
	ctx.fillStyle = isAlert ? "#ff5c6a" : isBusy ? "#66ffd0" : staleIdle ? "#ff9f43" : "#ffd166";
	ctx.fillText(
		isAlert ? "! NEEDS YOU" : isBusy ? "● WORKING" : staleIdle ? "○ STALE 15M+" : "✓ IDLE",
		w - 14,
		21,
	);

	// Summary bar right under header so shoulder-surfing immediately shows what they're working on!
	const summary = (board?.summary ?? agent.activity ?? roomLabel).slice(0, 62);
	ctx.textAlign = "left";
	ctx.font = '600 13px "Helvetica Neue", Helvetica, Arial, sans-serif';
	ctx.fillStyle = isAlert ? "#ffadb5" : "#d8ffee";
	ctx.fillText(summary, 14, 60);

	// Metric chips row (up to 3 compact pills)
	let contentTop = 76;
	if (board && board.metrics.length > 0) {
		let cx = 14;
		for (const m of board.metrics.slice(0, 3)) {
			const chipW = 156;
			ctx.fillStyle = m.status === "bad" ? "rgba(160,18,32,0.55)" : m.status === "warn" ? "rgba(140,95,12,0.45)" : "rgba(16,68,54,0.68)";
			ctx.fillRect(cx, contentTop, chipW, 30);
			ctx.strokeStyle = m.status === "bad" ? "#ff4e5f" : m.status === "warn" ? "#ffd166" : "#3dc49c";
			ctx.lineWidth = 1;
			ctx.strokeRect(cx, contentTop, chipW, 30);
			ctx.fillStyle = "#8fd4be";
			ctx.font = '600 10px "SF Mono", Menlo, monospace';
			ctx.fillText(m.label.toUpperCase().slice(0, 12), cx + 7, contentTop + 15);
			ctx.textAlign = "right";
			ctx.fillStyle = "#eafff7";
			ctx.font = '700 13px "SF Mono", Menlo, monospace';
			ctx.fillText(`${m.value}`.slice(0, 9), cx + chipW - 7, contentTop + 15);
			ctx.textAlign = "left";
			cx += chipW + 8;
		}
		contentTop += 38;
	}

	// Visual Main Panel: Chart OR Live Video OR Screenshot/Asset Preview!
	const panelH = board && (board.charts.length > 0 || board.media.length > 0) ? 186 : 0;
	if (board && panelH > 0) {
		const hasChart = board.charts.length > 0;
		const hasMedia = board.media.length > 0;
		if (hasChart && hasMedia) {
			// Cycle smoothly every 6 seconds between chart and media preview
			const showChart = Math.floor(elapsed / 6) % 2 === 0;
			if (showChart) {
				drawChartOnCanvas(ctx, 14, contentTop, w - 28, panelH, board.charts[0]!, isAlert);
			} else {
				drawMediaOnCanvas(ctx, 14, contentTop, w - 28, panelH, board.media[0]!, elapsed);
			}
		} else if (hasChart) {
			drawChartOnCanvas(ctx, 14, contentTop, w - 28, panelH, board.charts[0]!, isAlert);
		} else if (hasMedia) {
			const idx = Math.floor(elapsed / 6) % board.media.length;
			drawMediaOnCanvas(ctx, 14, contentTop, w - 28, panelH, board.media[idx]!, elapsed);
		}
		contentTop += panelH + 8;
	}

	// Bottom raw context ticker lines
	const remainingH = h - 32 - contentTop;
	const maxLines = Math.max(2, Math.floor(remainingH / 16));
	const contentLines =
		lines.length > 0
			? lines.slice(-maxLines)
			: [
					`> session ${agent.id.slice(0, 8)}`,
					isAlert && agent.needsYou?.detail ? `! ${agent.needsYou.detail}` : "> live telemetry nominal",
				];
	ctx.font = '500 12px "SF Mono", Menlo, monospace';
	let y = contentTop + 6;
	for (const raw of contentLines) {
		const line = raw.slice(0, 62);
		ctx.fillStyle = line.startsWith("+") || line.startsWith("✓")
			? "#7bffb0"
			: line.startsWith("-") || line.startsWith("!")
				? "#ff7c87"
				: line.startsWith("[tool]") || line.startsWith("→")
					? "#ffd980"
					: "#6ae0b9";
		ctx.fillText(line, 14, y);
		y += 16;
		if (y > h - 34) break;
	}

	// Footer prompt
	const blink = Math.floor(elapsed * 2.5) % 2 === 0;
	ctx.fillStyle = isAlert ? "#ff5c6a" : "#44c29c";
	ctx.fillRect(0, h - 28, w, 2);
	ctx.font = '600 13px "SF Mono", Menlo, monospace';
	ctx.fillStyle = isAlert ? "#ffdfe2" : "#9effdf";
	const footer = isAlert
		? "[V] RESPOND  ·  [F] APPROVE / INSPECT ARTIFACTS"
		: `[F] OPEN ARTIFACTS & CONTEXT  ·  [V] TALK ${blink ? "█" : ""}`;
	ctx.fillText(footer, 14, h - 13);
}

export function buildWorkstations(
	layout: FloorLayout,
	assets: OfficeAssets,
	maxAniso = 8,
): WorkstationSystem {
	const group = new THREE.Group();
	group.name = "LumonWorkstations";
	const desks = new Map<string, DeskInstance>();
	const transcriptMap = new Map<string, string[]>();
	let hoveredDeskKey: string | null = null;
	const disposables: Array<{ dispose: () => void }> = [];

	const ringGeo = new THREE.RingGeometry(0.62, 0.72, 36);
	ringGeo.rotateX(-Math.PI / 2);
	disposables.push(ringGeo);

	const orbGeo = new THREE.OctahedronGeometry(0.065, 1);
	const orbMat = new THREE.MeshStandardMaterial({
		color: 0x5ef2c2,
		emissive: 0x3cf0b8,
		emissiveIntensity: 1.6,
		roughness: 0.15,
		metalness: 0.3,
	});
	disposables.push(orbGeo, orbMat);

	const deskWalnutMat = new THREE.MeshStandardMaterial({
		map: assets.textures.walnut.albedo,
		normalMap: assets.textures.walnut.normal,
		roughnessMap: assets.textures.walnut.roughness,
		roughness: 0.46,
		metalness: 0.02,
	});
	disposables.push(deskWalnutMat);

	const totalDesks = layout.rooms.reduce((acc, r) => acc + r.desks.length, 0);
	const totalClusters = layout.rooms.reduce((acc, r) => acc + r.clusterCenters.length, 0);
	const occupiedDesks = layout.desksByAgent.size;
	const activeCrtScale = occupiedDesks > 32 ? 1 : 1.5;
	const activeCrtW = Math.round(512 * activeCrtScale);
	const activeCrtH = Math.round(384 * activeCrtScale);
	const disableSmallShadows = totalDesks > 24;

	interface GlbPart {
		geo: THREE.BufferGeometry;
		mat: THREE.Material | THREE.Material[];
		localMatrix: THREE.Matrix4;
		castShadow: boolean;
		receiveShadow: boolean;
		name: string;
	}
	const extractGlbParts = (scene: THREE.Object3D): GlbPart[] => {
		scene.updateMatrixWorld(true);
		const rootInv = scene.matrixWorld.clone().invert();
		const parts: GlbPart[] = [];
		scene.traverse((obj) => {
			if ((obj as THREE.Mesh).isMesh) {
				const m = obj as THREE.Mesh;
				parts.push({
					geo: m.geometry,
					mat: m.material,
					localMatrix: rootInv.clone().multiply(m.matrixWorld),
					castShadow: m.castShadow,
					receiveShadow: m.receiveShadow,
					name: m.name,
				});
			}
		});
		return parts;
	};

	// Shared math helpers for building/updating instanced matrices with zero allocations
	const tmpMat = new THREE.Matrix4();
	const tmpBaseMat = new THREE.Matrix4();
	const tmpPos = new THREE.Vector3();
	const tmpQuat = new THREE.Quaternion();
	const tmpScale = new THREE.Vector3(1, 1, 1);
	const yAxis = new THREE.Vector3(0, 1, 0);

	// 1. Instance diamond-desk.glb across all clusters
	const deskInstParts: Array<{ mesh: THREE.InstancedMesh; localMatrix: THREE.Matrix4 }> = [];
	if (assets.models.diamondDesk && totalClusters > 0) {
		for (const part of extractGlbParts(assets.models.diamondDesk.scene)) {
			const mat =
				part.name.includes("EdgeWalnut") || part.name.includes("DrawerUnit")
					? deskWalnutMat
					: part.mat;
			const inst = new THREE.InstancedMesh(part.geo, mat, totalClusters);
			inst.castShadow = part.castShadow;
			inst.receiveShadow = part.receiveShadow;
			inst.name = `InstDesk_${part.name}`;
			deskInstParts.push({ mesh: inst, localMatrix: part.localMatrix });
			group.add(inst);
			disposables.push(inst);
		}
	}

	// 2. Instance office-chair.glb across all desks (dynamic swivel updates via syncChairYaws)
	const chairInstParts: Array<{ mesh: THREE.InstancedMesh; localMatrix: THREE.Matrix4 }> = [];
	if (assets.models.officeChair && totalDesks > 0) {
		for (const part of extractGlbParts(assets.models.officeChair.scene)) {
			const inst = new THREE.InstancedMesh(part.geo, part.mat, totalDesks);
			inst.castShadow = !disableSmallShadows && part.castShadow;
			inst.receiveShadow = part.receiveShadow;
			inst.frustumCulled = false;
			inst.name = `InstChair_${part.name}`;
			chairInstParts.push({ mesh: inst, localMatrix: part.localMatrix });
			group.add(inst);
			disposables.push(inst);
		}
	}

	// 3. Instance dasher-terminal.glb shell meshes across all desks; keep only CRT_Screen per desk
	const termShellInstParts: Array<{ mesh: THREE.InstancedMesh; localMatrix: THREE.Matrix4 }> = [];
	let crtScreenPart: GlbPart | null = null;
	if (assets.models.dasherTerminal && totalDesks > 0) {
		for (const part of extractGlbParts(assets.models.dasherTerminal.scene)) {
			if (part.name === "CRT_Screen") {
				crtScreenPart = part;
				continue;
			}
			const inst = new THREE.InstancedMesh(part.geo, part.mat, totalDesks);
			inst.castShadow = !disableSmallShadows && part.castShadow;
			inst.receiveShadow = part.receiveShadow;
			inst.name = `InstTerm_${part.name}`;
			termShellInstParts.push({ mesh: inst, localMatrix: part.localMatrix });
			group.add(inst);
			disposables.push(inst);
		}
	}

	const allocateLiveCrt = (di: DeskInstance) => {
		if (!di.crt.isSharedStandby) return;
		const canvas = document.createElement("canvas");
		canvas.width = activeCrtW;
		canvas.height = activeCrtH;
		const ctx = canvas.getContext("2d")!;
		ctx.setTransform(activeCrtScale, 0, 0, activeCrtScale, 0, 0);
		const tex = new THREE.CanvasTexture(canvas);
		tex.colorSpace = THREE.SRGBColorSpace;
		tex.anisotropy = maxAniso;
		tex.flipY = !assets.models.dasherTerminal;
		disposables.push(tex);
		di.crt.canvas = canvas;
		di.crt.ctx = ctx;
		di.crt.tex = tex;
		di.crt.isSharedStandby = false;
		di.crt.scale = activeCrtScale;
		di.crt.mat.uniforms.uMap!.value = tex;
	};

	const ensureSubagentLabel = (di: DeskInstance) => {
		if (di.subagentLabelCanvas && di.subagentLabelTex) return;
		const subLabelCanvas = document.createElement("canvas");
		subLabelCanvas.width = 512;
		subLabelCanvas.height = 128;
		subLabelCanvas.getContext("2d")!.setTransform(2, 0, 0, 2, 0, 0);
		const subLabelTex = new THREE.CanvasTexture(subLabelCanvas);
		subLabelTex.colorSpace = THREE.SRGBColorSpace;
		subLabelTex.anisotropy = maxAniso;
		const subLabelMat = new THREE.SpriteMaterial({ map: subLabelTex, transparent: true, depthTest: true });
		const subSprite = new THREE.Sprite(subLabelMat);
		subSprite.scale.set(0.26, 0.065, 1);
		subSprite.position.set(0, 0.10, 0);
		di.subagentOrbGroup.add(subSprite);
		di.subagentLabelCanvas = subLabelCanvas;
		di.subagentLabelTex = subLabelTex;
		disposables.push(subLabelTex, subLabelMat);
	};

	const roomStandbyTextures = new Map<string, THREE.CanvasTexture>();
	let clusterCursor = 0;
	let deskCursor = 0;

	for (const room of layout.rooms) {
		const standbyCanvas = document.createElement("canvas");
		standbyCanvas.width = 512;
		standbyCanvas.height = 384;
		const standbyCtx = standbyCanvas.getContext("2d")!;
		renderCrtCanvas(standbyCtx, 512, 384, null, [], 0, room.displayName);
		const standbyTex = new THREE.CanvasTexture(standbyCanvas);
		standbyTex.colorSpace = THREE.SRGBColorSpace;
		standbyTex.anisotropy = maxAniso;
		standbyTex.flipY = !assets.models.dasherTerminal;
		standbyTex.needsUpdate = true;
		disposables.push(standbyTex);
		roomStandbyTextures.set(room.id, standbyTex);

		for (const cc of room.clusterCenters) {
			tmpBaseMat.makeTranslation(cc.x, 0, cc.z);
			for (const p of deskInstParts) {
				tmpMat.copy(tmpBaseMat).multiply(p.localMatrix);
				p.mesh.setMatrixAt(clusterCursor, tmpMat);
			}
			clusterCursor++;
		}

		for (const slot of room.desks) {
			const deskIdx = deskCursor++;
			const deskGroup = new THREE.Group();
			deskGroup.name = `Desk_${slot.key}`;
			deskGroup.userData = { deskKey: slot.key, roomId: room.id };

			const chairGroup = new THREE.Group();
			chairGroup.position.set(slot.seatPos.x, 0, slot.seatPos.z);
			chairGroup.rotation.y = slot.facingYaw;
			tmpPos.set(slot.seatPos.x, 0, slot.seatPos.z);
			tmpQuat.setFromAxisAngle(yAxis, slot.facingYaw);
			tmpBaseMat.compose(tmpPos, tmpQuat, tmpScale);
			for (const p of chairInstParts) {
				tmpMat.copy(tmpBaseMat).multiply(p.localMatrix);
				p.mesh.setMatrixAt(deskIdx, tmpMat);
			}
			deskGroup.add(chairGroup);

			const terminalGroup = new THREE.Group();
			terminalGroup.position.set(slot.terminalPos.x, DESK_HEIGHT, slot.terminalPos.z);
			terminalGroup.rotation.y = slot.facingYaw + Math.PI;
			terminalGroup.userData = { deskKey: slot.key, interactType: "terminal" };
			tmpPos.set(slot.terminalPos.x, DESK_HEIGHT, slot.terminalPos.z);
			tmpQuat.setFromAxisAngle(yAxis, slot.facingYaw + Math.PI);
			tmpBaseMat.compose(tmpPos, tmpQuat, tmpScale);
			for (const p of termShellInstParts) {
				tmpMat.copy(tmpBaseMat).multiply(p.localMatrix);
				p.mesh.setMatrixAt(deskIdx, tmpMat);
			}

			// Empty desks share one static standby texture per room; occupied desks allocate live canvases lazily
			let canvas: HTMLCanvasElement | null = null;
			let ctx: CanvasRenderingContext2D | null = null;
			let tex: THREE.CanvasTexture = standbyTex;
			let isSharedStandby = true;
			if (slot.agentId) {
				canvas = document.createElement("canvas");
				canvas.width = activeCrtW;
				canvas.height = activeCrtH;
				ctx = canvas.getContext("2d")!;
				ctx.setTransform(activeCrtScale, 0, 0, activeCrtScale, 0, 0);
				tex = new THREE.CanvasTexture(canvas);
				tex.colorSpace = THREE.SRGBColorSpace;
				tex.anisotropy = maxAniso;
				// dasher-terminal.glb CRT_Screen UVs map v=0 at top, so flipY must be false (not upside-down)
				tex.flipY = !assets.models.dasherTerminal;
				renderCrtCanvas(ctx, 512, 384, null, [], 0, room.displayName);
				tex.needsUpdate = true;
				disposables.push(tex);
				isSharedStandby = false;
			}

			const crtMat = new THREE.ShaderMaterial({
				vertexShader: CRT_VERTEX,
				fragmentShader: CRT_FRAGMENT,
				uniforms: {
					uMap: { value: tex },
					uTime: { value: 0 },
					uAlert: { value: 0 },
					uBoot: { value: 1 },
					uEmpty: { value: slot.agentId ? 0 : 1 },
				},
			});
			disposables.push(crtMat);

			if (crtScreenPart) {
				const screenMesh = new THREE.Mesh(crtScreenPart.geo, crtMat);
				screenMesh.matrixAutoUpdate = false;
				screenMesh.matrix.copy(crtScreenPart.localMatrix);
				screenMesh.castShadow = false;
				screenMesh.receiveShadow = false;
				screenMesh.userData = { deskKey: slot.key, interactType: "terminal" };
				terminalGroup.add(screenMesh);
			} else {
				const fallbackScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.22), crtMat);
				fallbackScreen.position.set(0, 0.24, 0.14);
				terminalGroup.add(fallbackScreen);
			}

			deskGroup.add(terminalGroup);

			const ringMat = new THREE.MeshBasicMaterial({
				color: 0x5ef2c2,
				transparent: true,
				opacity: 0.0,
				depthWrite: false,
			});
			const highlightRing = new THREE.Mesh(ringGeo, ringMat);
			highlightRing.position.set(slot.seatPos.x, 0.012, slot.seatPos.z);
			deskGroup.add(highlightRing);
			disposables.push(ringMat);

			const subagentOrbGroup = new THREE.Group();
			const sideOffX = Math.cos(slot.facingYaw) * 0.34;
			const sideOffZ = -Math.sin(slot.facingYaw) * 0.34;
			subagentOrbGroup.position.set(slot.terminalPos.x + sideOffX, DESK_HEIGHT + 0.19, slot.terminalPos.z + sideOffZ);
			subagentOrbGroup.visible = false;
			const orb = new THREE.Mesh(orbGeo, orbMat);
			orb.scale.setScalar(0.68);
			subagentOrbGroup.add(orb);
			deskGroup.add(subagentOrbGroup);

			group.add(deskGroup);
			desks.set(slot.key, {
				slot,
				group: deskGroup,
				chairGroup,
				chairIndex: deskIdx,
				lastChairYaw: slot.facingYaw,
				terminalGroup,
				crt: {
					deskKey: slot.key,
					canvas,
					ctx,
					tex,
					isSharedStandby,
					scale: activeCrtScale,
					mat: crtMat,
					lines: [],
					lastDrawAt: isSharedStandby ? 0 : -slot.deskIndex * 0.07,
					bootAnim: 1,
					alertFlash: 0,
				},
				highlightRing,
				subagentOrbGroup,
				subagentLabelCanvas: null,
				subagentLabelTex: null,
				lastSubCount: -1,
				agentId: slot.agentId,
			});
		}
	}

	for (const p of deskInstParts) {
		p.mesh.instanceMatrix.needsUpdate = true;
		p.mesh.computeBoundingSphere();
	}
	for (const p of chairInstParts) {
		p.mesh.instanceMatrix.needsUpdate = true;
		p.mesh.computeBoundingSphere();
	}
	for (const p of termShellInstParts) {
		p.mesh.instanceMatrix.needsUpdate = true;
		p.mesh.computeBoundingSphere();
	}

	// 4. Instanced environmental storytelling desk props (sticky notes, ceramic mugs, notebooks, pens, paper trays)
	const propRng = (seed: string, salt: number) => {
		let h = (2166136261 ^ salt) >>> 0;
		for (let i = 0; i < seed.length; i++) {
			h ^= seed.charCodeAt(i);
			h = Math.imul(h, 16777619);
		}
		return (h >>> 0) / 4294967295;
	};
	const stickyGeo = new THREE.PlaneGeometry(0.068, 0.068);
	const mugBodyGeo = new THREE.CylinderGeometry(0.036, 0.032, 0.088, 12);
	const mugHandleGeo = new THREE.TorusGeometry(0.02, 0.0055, 6, 10, Math.PI * 1.1);
	const notebookGeo = new THREE.BoxGeometry(0.16, 0.014, 0.22);
	const penGeo = new THREE.CylinderGeometry(0.0045, 0.0038, 0.135, 6);
	penGeo.rotateZ(Math.PI / 2);
	const trayGeo = new THREE.BoxGeometry(0.24, 0.036, 0.30);
	const trayPaperGeo = new THREE.BoxGeometry(0.21, 0.022, 0.27);
	disposables.push(stickyGeo, mugBodyGeo, mugHandleGeo, notebookGeo, penGeo, trayGeo, trayPaperGeo);

	// 0xffffff base mats when using instanceColor so colors multiply cleanly without double-tinting
	const stickyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, side: THREE.DoubleSide });
	const deskMugMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.04 });
	const notebookMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72 });
	const penMat = new THREE.MeshStandardMaterial({ color: 0x22292b, roughness: 0.35, metalness: 0.55 });
	const trayMat = new THREE.MeshStandardMaterial({ color: 0x283230, roughness: 0.52, metalness: 0.35 });
	const trayPaperMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ea, roughness: 0.92 });
	disposables.push(stickyMat, deskMugMat, notebookMat, penMat, trayMat, trayPaperMat);

	const stickyMats: THREE.Matrix4[] = [];
	const stickyCols: number[] = [];
	const mugMats: THREE.Matrix4[] = [];
	const mugHandleMats: THREE.Matrix4[] = [];
	const mugCols: number[] = [];
	const noteMats: THREE.Matrix4[] = [];
	const noteCols: number[] = [];
	const penMats: THREE.Matrix4[] = [];
	const trayMats: THREE.Matrix4[] = [];
	const trayPaperMats: THREE.Matrix4[] = [];

	const STICKY_HEX = [0xf7e98e, 0x9cebd3, 0xffc6a8, 0xc7def7, 0xf2f0dc];
	const MUG_HEX = [0x264c42, 0xe8e4d8, 0x456b7d, 0x9b4d3e, 0xc9a65a, 0x3a3f42];
	const NOTE_HEX = [0x1c3a32, 0x2a333b, 0x5c3c28, 0x3d4d48];
	const propEuler = new THREE.Euler();

	for (const room of layout.rooms) {
		for (const slot of room.desks) {
			if (!slot.agentId && propRng(slot.key, 9) > 0.32) continue;
			const fy = slot.facingYaw;
			const fwdX = Math.sin(fy);
			const fwdZ = Math.cos(fy);
			const rightX = Math.cos(fy);
			const rightZ = -Math.sin(fy);
			const baseY = DESK_HEIGHT + 0.002;
			const placeDeskLocal = (lx: number, ly: number, lz: number, ry = 0, rx = 0, rz = 0): THREE.Matrix4 => {
				const wx = slot.terminalPos.x + rightX * lx + fwdX * lz;
				const wz = slot.terminalPos.z + rightZ * lx + fwdZ * lz;
				propEuler.set(rx, fy + ry, rz);
				tmpQuat.setFromEuler(propEuler);
				tmpPos.set(wx, baseY + ly, wz);
				return new THREE.Matrix4().compose(tmpPos, tmpQuat, tmpScale);
			};

			// Paper tray on back-left corner
			if (propRng(slot.key, 1) > 0.25) {
				const trRot = (propRng(slot.key, 2) - 0.5) * 0.14;
				trayMats.push(placeDeskLocal(-0.34, 0.018, 0.04, trRot));
				if (propRng(slot.key, 3) > 0.2) {
					trayPaperMats.push(placeDeskLocal(-0.34, 0.024, 0.04, trRot + (propRng(slot.key, 4) - 0.5) * 0.08));
				}
			}

			if (!slot.agentId) continue;

			// Personal ceramic mug on right side
			if (propRng(slot.key, 5) > 0.22) {
				const myaw = propRng(slot.key, 6) * Math.PI * 2;
				const mx = 0.28 + (propRng(slot.key, 7) - 0.5) * 0.06;
				const mz = 0.18 + (propRng(slot.key, 8) - 0.5) * 0.06;
				mugMats.push(placeDeskLocal(mx, 0.044, mz, myaw));
				const mHex = MUG_HEX[Math.floor(propRng(slot.key, 11) * MUG_HEX.length)]!;
				mugCols.push(mHex);
				const hx = mx + Math.cos(myaw) * 0.036;
				const hz = mz - Math.sin(myaw) * 0.036;
				mugHandleMats.push(placeDeskLocal(hx, 0.046, hz, myaw, 0, -Math.PI * 0.5));
			}

			// Spiral notebook + pen
			if (propRng(slot.key, 12) > 0.28) {
				const nYaw = (propRng(slot.key, 13) - 0.5) * 0.35;
				noteMats.push(placeDeskLocal(-0.28, 0.007, 0.24, nYaw));
				noteCols.push(NOTE_HEX[Math.floor(propRng(slot.key, 14) * NOTE_HEX.length)]!);
				penMats.push(placeDeskLocal(-0.22, 0.017, 0.24, nYaw + 0.45));
			}

			// Sticky note stuck beside bezel facing occupant (+Z local relative to terminal -> -fwd)
			if (propRng(slot.key, 15) > 0.30) {
				const side = propRng(slot.key, 16) > 0.5 ? 1 : -1;
				const sx = side * 0.235;
				const sy = 0.28 + (propRng(slot.key, 17) - 0.5) * 0.08;
				const tilt = (propRng(slot.key, 18) - 0.5) * 0.18;
				stickyMats.push(placeDeskLocal(sx, sy, 0.115, Math.PI, 0, tilt));
				stickyCols.push(STICKY_HEX[Math.floor(propRng(slot.key, 19) * STICKY_HEX.length)]!);
			}
		}
	}

	const addStoryInst = (
		geo: THREE.BufferGeometry,
		mat: THREE.Material,
		mats: THREE.Matrix4[],
		name: string,
		cols?: number[],
	) => {
		if (mats.length === 0) return;
		const inst = new THREE.InstancedMesh(geo, mat, mats.length);
		inst.name = name;
		inst.castShadow = !disableSmallShadows;
		inst.receiveShadow = true;
		const tmpCol = new THREE.Color();
		for (let i = 0; i < mats.length; i++) {
			inst.setMatrixAt(i, mats[i]!);
			if (cols) {
				tmpCol.setHex(cols[i]!);
				inst.setColorAt(i, tmpCol);
			}
		}
		inst.instanceMatrix.needsUpdate = true;
		if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
		inst.computeBoundingSphere();
		group.add(inst);
		disposables.push(inst);
	};

	addStoryInst(trayGeo, trayMat, trayMats, "DeskPaperTrays");
	addStoryInst(trayPaperGeo, trayPaperMat, trayPaperMats, "DeskTrayPapers");
	addStoryInst(mugBodyGeo, deskMugMat, mugMats, "DeskMugs", mugCols);
	addStoryInst(mugHandleGeo, deskMugMat, mugHandleMats, "DeskMugHandles", mugCols);
	addStoryInst(notebookGeo, notebookMat, noteMats, "DeskNotebooks", noteCols);
	addStoryInst(penGeo, penMat, penMats, "DeskPens");
	addStoryInst(stickyGeo, stickyMat, stickyMats, "DeskStickyNotes", stickyCols);

	const setTranscriptLines = (agentId: string, lines: string[]) => {
		transcriptMap.set(agentId, lines);
	};

	const setHoveredDesk = (deskKey: string | null) => {
		hoveredDeskKey = deskKey;
	};

	const syncChairYaws = (yawsByDeskKey: Map<string, number>) => {
		let dirty = false;
		for (const di of desks.values()) {
			const target = yawsByDeskKey.get(di.slot.key) ?? di.slot.facingYaw;
			if (Math.abs(target - di.lastChairYaw) <= 1e-4) continue;
			di.lastChairYaw = target;
			di.chairGroup.rotation.y = target;
			tmpPos.set(di.slot.seatPos.x, 0, di.slot.seatPos.z);
			tmpQuat.setFromAxisAngle(yAxis, target);
			tmpBaseMat.compose(tmpPos, tmpQuat, tmpScale);
			for (const p of chairInstParts) {
				tmpMat.copy(tmpBaseMat).multiply(p.localMatrix);
				p.mesh.setMatrixAt(di.chairIndex, tmpMat);
			}
			dirty = true;
		}
		if (dirty) {
			for (const p of chairInstParts) {
				p.mesh.instanceMatrix.needsUpdate = true;
			}
		}
	};

	const roomNames = new Map(layout.rooms.map((r) => [r.id, r.displayName]));

	const update = (
		dt: number,
		elapsed: number,
		agentsById: Map<string, OfficeAgent>,
		playerPos?: THREE.Vector3,
	) => {
		let uploadsThisFrame = 0;
		for (const di of desks.values()) {
			const agent = di.slot.agentId ? agentsById.get(di.slot.agentId) ?? null : null;
			const isAlert = agent ? agent.status === "needs-you" || agent.needsYou !== null : false;
			const isHover = hoveredDeskKey === di.slot.key;
			const prevAgentId = di.agentId;
			const agentChanged = prevAgentId !== (agent?.id ?? null);
			const dist = playerPos
				? Math.hypot(playerPos.x - di.slot.terminalPos.x, playerPos.z - di.slot.terminalPos.z)
				: 0;

			// Skip far-away idle CRT uniforms & ring updates on huge floors
			if (dist > 28 && !agentChanged && !isAlert && !isHover) {
				if (agent && di.crt.bootAnim < 1) {
					di.crt.bootAnim = Math.min(1, di.crt.bootAnim + dt * 3.2);
					di.crt.mat.uniforms.uBoot!.value = di.crt.bootAnim;
				}
				continue;
			}

			const hasVideo = Boolean(agent?.workBoard?.media.some((m) => m.kind === "video"));
			di.crt.mat.uniforms.uTime!.value = elapsed;
			di.crt.mat.uniforms.uAlert!.value += ((isAlert ? 1 : 0) - di.crt.mat.uniforms.uAlert!.value) * Math.min(1, dt * 6);
			di.crt.mat.uniforms.uEmpty!.value = agent ? 0 : 1;

			if (agentChanged) {
				di.agentId = agent?.id ?? null;
				if (!agent) {
					const standby = roomStandbyTextures.get(di.slot.roomId);
					if (standby) di.crt.mat.uniforms.uMap!.value = standby;
				} else if (di.crt.isSharedStandby) {
					allocateLiveCrt(di);
				} else {
					di.crt.mat.uniforms.uMap!.value = di.crt.tex;
				}
				di.crt.bootAnim = 0.08;
				di.crt.lastDrawAt = -10;
			}
			if (di.crt.bootAnim < 1) {
				di.crt.bootAnim = Math.min(1, di.crt.bootAnim + dt * 3.2);
			}
			di.crt.mat.uniforms.uBoot!.value = di.crt.bootAnim;

			// Skip redrawing empty desks, skip desks >18m away, and cap canvas uploads at 2/frame
			const redrawInterval = hasVideo ? 0.085 : isAlert ? 0.2 : 0.28;
			if (
				agent &&
				uploadsThisFrame < 2 &&
				dist <= 18 &&
				elapsed - di.crt.lastDrawAt > redrawInterval
			) {
				if (di.crt.isSharedStandby) allocateLiveCrt(di);
				if (di.crt.ctx) {
					di.crt.lastDrawAt = elapsed;
					uploadsThisFrame++;
					const lines = transcriptMap.get(agent.id) ?? [];
					di.crt.ctx.setTransform(di.crt.scale, 0, 0, di.crt.scale, 0, 0);
					renderCrtCanvas(
						di.crt.ctx,
						512,
						384,
						agent,
						lines,
						elapsed,
						roomNames.get(di.slot.roomId) ?? "OPS",
					);
					di.crt.tex.needsUpdate = true;
				}
			}

			const ringMat = di.highlightRing.material as THREE.MeshBasicMaterial;
			ringMat.color.setHex(isAlert ? 0xff2b3e : agent ? 0x5ef2c2 : 0xffe08a);
			const targetOpacity = isHover ? 0.42 : isAlert ? 0.14 + 0.08 * Math.sin(elapsed * 4.5) : 0.0;
			ringMat.opacity += (targetOpacity - ringMat.opacity) * Math.min(1, dt * 9);

			const subCount = agent?.subagentsRunning ?? 0;
			di.subagentOrbGroup.visible = subCount > 0 && dist <= 22;
			if (subCount > 0 && dist <= 22) {
				di.subagentOrbGroup.position.y = DESK_HEIGHT + 0.19 + Math.sin(elapsed * 2.5 + di.slot.deskIndex) * 0.015;
				di.subagentOrbGroup.children[0]!.rotation.y = elapsed * 1.4;
				if (di.lastSubCount !== subCount) {
					ensureSubagentLabel(di);
					di.lastSubCount = subCount;
					const sc = di.subagentLabelCanvas!.getContext("2d")!;
					sc.setTransform(2, 0, 0, 2, 0, 0);
					sc.clearRect(0, 0, 256, 64);
					sc.fillStyle = "rgba(8, 32, 26, 0.85)";
					sc.fillRect(20, 12, 216, 40);
					sc.strokeStyle = "#5ef2c2";
					sc.lineWidth = 2;
					sc.strokeRect(20, 12, 216, 40);
					sc.fillStyle = "#c8ffee";
					sc.font = '700 20px "SF Mono", Menlo, monospace';
					sc.textAlign = "center";
					sc.textBaseline = "middle";
					sc.fillText(`${subCount} SUBAGENT${subCount === 1 ? "" : "S"}`, 128, 32);
					di.subagentLabelTex!.needsUpdate = true;
				}
			}
		}
	};

	const dispose = () => {
		for (const d of disposables) d.dispose();
	};

	return { group, desks, setTranscriptLines, setHoveredDesk, syncChairYaws, update, dispose };
}
