/** Geometry batches and the two canvas atlases (print and grime) for the office props. */
import * as THREE from "three";

export type Rect = { u: number; v: number; w: number; h: number };

/** Merges many small parts, each with its own colour and UV cell, into one draw call. */
export class Batch {
	private pos: number[] = [];
	private nor: number[] = [];
	private uv: number[] = [];
	private col: number[] = [];
	private idx: number[] = [];
	private readonly v = new THREE.Vector3();
	private readonly n3 = new THREE.Matrix3();
	private readonly c = new THREE.Color();

	add(g: THREE.BufferGeometry, m: THREE.Matrix4 | null, color = 0xffffff, rect?: Rect): this {
		const base = this.pos.length / 3;
		const p = g.attributes.position!, n = g.attributes.normal!, t = g.attributes.uv;
		this.c.setHex(color);
		if (m) this.n3.getNormalMatrix(m);
		for (let i = 0; i < p.count; i++) {
			this.v.fromBufferAttribute(p, i);
			if (m) this.v.applyMatrix4(m);
			this.pos.push(this.v.x, this.v.y, this.v.z);
			this.v.fromBufferAttribute(n, i);
			if (m) this.v.applyMatrix3(this.n3).normalize();
			this.nor.push(this.v.x, this.v.y, this.v.z);
			const u = t ? t.getX(i) : 0, w = t ? t.getY(i) : 0;
			this.uv.push(rect ? rect.u + u * rect.w : u, rect ? rect.v + w * rect.h : w);
			this.col.push(this.c.r, this.c.g, this.c.b);
		}
		const ix = g.index;
		if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(base + ix.getX(i));
		else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
		return this;
	}

	get empty(): boolean { return this.idx.length === 0; }

	geometry(): THREE.BufferGeometry {
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
		g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
		g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
		g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
		g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
		g.computeBoundingSphere();
		return g;
	}
}

const EULER = new THREE.Euler();
const QUAT = new THREE.Quaternion();
/** Position + YXZ euler + scale. */
export function mat(x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s: number | [number, number, number] = 1): THREE.Matrix4 {
	const sc = typeof s === "number" ? new THREE.Vector3(s, s, s) : new THREE.Vector3(...s);
	return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), QUAT.setFromEuler(EULER.set(rx, ry, rz, "YXZ")), sc);
}

/** Surface of revolution. The winding follows the profile, so it is turned to face out whatever way the points run. */
export function lathe(pts: Array<[number, number]>, seg = 24): THREE.LatheGeometry {
	let area = 0;
	for (let i = 0; i < pts.length; i++) { const a = pts[i]!, b = pts[(i + 1) % pts.length]!; area += a[0] * b[1] - b[0] * a[1]; }
	const list = area < 0 ? [...pts].reverse() : pts;
	return new THREE.LatheGeometry(list.map(([x, y]) => new THREE.Vector2(x, y)), seg);
}
export const tube = (pts: Array<[number, number, number]>, r: number, seg = 18, sides = 6) =>
	new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), seg, r, sides);

type Draw = (c: CanvasRenderingContext2D, w: number, h: number) => void;

class Atlas {
	readonly canvas = document.createElement("canvas");
	readonly texture: THREE.CanvasTexture;
	private readonly ctx: CanvasRenderingContext2D;
	private x = 4; private y = 4; private row = 0;
	constructor(private readonly size: number, aniso: number) {
		this.canvas.width = this.canvas.height = size;
		this.ctx = this.canvas.getContext("2d")!;
		this.texture = new THREE.CanvasTexture(this.canvas);
		this.texture.colorSpace = THREE.SRGBColorSpace;
		this.texture.anisotropy = aniso;
	}
	cell(w: number, h: number, draw: Draw): Rect {
		if (this.x + w + 4 > this.size) { this.x = 4; this.y += this.row + 6; this.row = 0; }
		const { ctx, x, y, size } = this;
		if (y + h > size) throw new Error("prop atlas is full");
		ctx.save();
		ctx.beginPath(); ctx.rect(x - 2, y - 2, w + 4, h + 4); ctx.clip();
		ctx.translate(x, y);
		draw(ctx, w, h);
		ctx.restore();
		this.x += w + 6; this.row = Math.max(this.row, h);
		return { u: x / size, v: 1 - (y + h) / size, w: w / size, h: h / size };
	}
}

const SERIF = 'Georgia, "Times New Roman", serif';
const TYPE = '"Courier New", Courier, monospace';
const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const HAND = '"Bradley Hand", "Segoe Print", "Comic Sans MS", cursive';

export const STICKY = ["the numbers\nare fine", "ask NOBODY\nabout 5th floor", "smile.\nthey count", "breathe\n(once)", "return\nstapler!!", "it was\nTuesday\nall week", "do not\nname the\nplant", "you are\ndoing\nadequately"];

function fit(c: CanvasRenderingContext2D, text: string, x: number, y: number, max: number): void {
	c.fillText(text, x, y, max);
}

export function buildPrintAtlas(aniso: number, plates: string[]) {
	const a = new Atlas(2048, aniso);
	const page = (head: string, seed: number, form: boolean): Draw => (c, w, h) => {
		c.fillStyle = "#f3f0e6"; c.fillRect(-2, -2, w + 4, h + 4);
		c.fillStyle = "#23302c"; c.font = `700 20px ${SANS}`; c.fillText(head, 34, 48);
		c.fillStyle = "#1f5b45"; c.fillRect(34, 58, w - 68, 3);
		c.font = `12px ${TYPE}`; c.fillStyle = "#3a3a38";
		let k = seed;
		const next = () => (k = (k * 16807) % 2147483647) / 2147483647;
		for (let y = 84; y < h - 60; y += 17) {
			if (next() < 0.12) continue;
			if (form && next() < 0.3) { c.strokeStyle = "#7d8a84"; c.strokeRect(34.5, y - 10.5, 12, 12); if (next() < 0.6) { c.fillText("x", 37, y); } }
			let s = "";
			const n = next() < 0.2 ? 18 : 44;
			while (s.length < n) s += form ? `${Math.floor(next() * 1e4).toString().padStart(4, "0")} ` : ["the", "refined", "quarter", "shall", "remain", "calm", "per", "department", "of", "no", "remark"][Math.floor(next() * 11)]! + " ";
			fit(c, s, form ? 54 : 34, y, w - 90);
		}
		c.fillStyle = "#a33a30"; c.save(); c.translate(w - 130, h - 46); c.rotate(-0.14); c.font = `700 17px ${SANS}`; c.strokeStyle = "#a33a30"; c.lineWidth = 2; c.strokeRect(-8, -19, 108, 26); c.fillText(form ? "REVIEWED" : "FILED TWICE", -1, 0, 94); c.restore();
	};
	const pages = [a.cell(420, 594, page("WEEKLY REFINEMENT TALLY", 77, true)), a.cell(420, 594, page("MEMORANDUM", 1234, false))];
	const certificate = (title: string, body: string[], sign: string): Draw => (c, w, h) => {
		c.fillStyle = "#efe7cf"; c.fillRect(-2, -2, w + 4, h + 4);
		c.strokeStyle = "#8f7434"; c.lineWidth = 5; c.strokeRect(14, 14, w - 28, h - 28); c.lineWidth = 1.5; c.strokeRect(23, 23, w - 46, h - 46);
		c.textAlign = "center"; c.fillStyle = "#26352e"; c.font = `700 27px ${SERIF}`; fit(c, title, w / 2, 76, w - 70);
		c.font = `italic 17px ${SERIF}`; body.forEach((t, i) => fit(c, t, w / 2, 116 + i * 25, w - 70));
		c.beginPath(); c.arc(78, h - 66, 24, 0, 7); c.fillStyle = "#a6852f"; c.fill(); c.fillStyle = "#7d6120"; c.beginPath(); c.arc(78, h - 66, 15, 0, 7); c.fill();
		c.strokeStyle = "#333"; c.beginPath(); c.moveTo(w - 200, h - 56); c.lineTo(w - 50, h - 56); c.stroke();
		c.fillStyle = "#1d2c4d"; c.font = `22px ${HAND}`; c.fillText(sign, w - 125, h - 64); c.fillStyle = "#333"; c.font = `11px ${SANS}`; c.fillText("DEPARTMENT OF MORALE", w - 125, h - 40);
	};
	const certs = [
		a.cell(440, 310, certificate("Certificate of Attendance", ["awarded for being present", "on every day that was counted"], "M. Oversight")),
		a.cell(440, 310, certificate("Second Place", ["in the Quarterly Quiet Contest", "(first place has not been announced)"], "H. Hush")),
		a.cell(440, 310, certificate("Wellness Completed", ["the holder has been well", "and need not be well again until spring"], "Dr. Calm")),
	];
	const sticky = STICKY.map((t, i) => a.cell(124, 124, (c, w, h) => {
		const g = c.createLinearGradient(0, 0, 0, h);
		const [hi, lo] = [["#f2df72", "#e6cf5a"], ["#f0b9a0", "#e0a088"], ["#a9d9c4", "#92c6b0"], ["#efe9c0", "#ddd6a6"]][i % 4]!;
		g.addColorStop(0, lo!); g.addColorStop(0.3, hi!); g.addColorStop(1, hi!);
		c.fillStyle = g; c.fillRect(-2, -2, w + 4, h + 4);
		c.fillStyle = "#22314e"; c.font = `700 20px ${HAND}`; c.textAlign = "center";
		const lines = t.split("\n"); lines.forEach((l, j) => fit(c, l, w / 2, h / 2 + 8 + (j - (lines.length - 1) / 2) * 27, w - 12));
	}));
	const mags = ([
		["BEIGE", "QUARTERLY", "The 40 best walls of the year", "#b7a27c", "#3b2f22"],
		["Corridor", "& HOME", "Longer? Our readers decide", "#2f5d4c", "#e9e2cc"],
		["LEDGER", "MONTHLY", "Swimsuit edition (tables only)", "#8c3b2e", "#f1e7d2"],
		["WAITING", "The magazine", "Page 1 of this issue is late", "#cfd3cc", "#26343a"],
	] as const).map(([t, s, l, bg, fg], i) => a.cell(210, 280, (c, w, h) => {
		c.fillStyle = bg; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = fg;
		c.textAlign = "center"; c.font = `700 40px ${i % 2 ? SERIF : SANS}`; fit(c, t, w / 2, 48, w - 20); c.font = `600 15px ${SANS}`; c.fillText(s, w / 2, 68);
		c.globalAlpha = 0.8;
		if (i === 0) for (let k = 0; k < 5; k++) { c.globalAlpha = 0.2 + k * 0.1; c.fillRect(30 + k * 30, 92, 28, 130); }
		else if (i === 1) { c.beginPath(); for (let k = 0; k < 6; k++) c.rect(w / 2 - 75 + k * 12, 92 + k * 11, 150 - k * 24, 130 - k * 22); c.lineWidth = 3; c.strokeStyle = fg; c.stroke(); }
		else if (i === 2) { c.fillRect(38, 140, 134, 10); c.fillRect(48, 150, 9, 66); c.fillRect(153, 150, 9, 66); }
		else { c.beginPath(); c.arc(w / 2, 156, 58, 0, 7); c.lineWidth = 7; c.strokeStyle = fg; c.stroke(); c.fillRect(w / 2 - 3, 112, 6, 47); c.fillRect(w / 2 - 3, 154, 34, 6); }
		c.globalAlpha = 1; c.font = `500 13px ${SANS}`; c.fillText(l, w / 2, h - 24, w - 20);
	}));
	const exit = a.cell(360, 180, (c, w, h) => {
		c.fillStyle = "#e9ecdf"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#0d6a43"; c.textAlign = "center"; c.font = `800 122px ${SANS}`; c.fillText("EXIT", w / 2, 134, w - 40);
	});
	const notices = [
		a.cell(300, 210, (c, w, h) => { c.fillStyle = "#e8e2cf"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#8a2620"; c.fillRect(0, 0, w, 48); c.fillStyle = "#f3ecd8"; c.textAlign = "center"; c.font = `800 27px ${SANS}`; c.fillText("WASH YOUR MUG", w / 2, 34); c.fillStyle = "#2b2b28"; c.font = `600 19px ${SANS}`; c.fillText("We know which one is yours.", w / 2, 96, w - 24); c.font = `15px ${SANS}`; c.fillText("Day 9,131 of this notice", w / 2, 178); }),
		a.cell(300, 210, (c, w, h) => { c.fillStyle = "#dfe7de"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#1f5b45"; c.textAlign = "center"; c.font = `800 30px ${SANS}`; c.fillText("MELON SOCIAL", w / 2, 52); c.font = `600 18px ${SANS}`; c.fillStyle = "#26352e"; c.fillText("Thursday, 14:00 to 14:04", w / 2, 92); c.fillText("One (1) cube per person", w / 2, 122); c.font = `italic 15px ${SERIF}`; c.fillText("Joy is permitted near the counter.", w / 2, 176, w - 30); }),
		a.cell(300, 210, (c, w, h) => { c.fillStyle = "#f2efe4"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#222"; c.textAlign = "center"; c.font = `800 24px ${SANS}`; c.fillText("LOST", w / 2, 38); c.font = `17px ${TYPE}`; c.fillText("One afternoon, 1987.", w / 2, 80); c.fillText("Beige. Answers to", w / 2, 106); c.fillText("nothing.", w / 2, 132); for (let i = 0; i < 8; i++) { c.strokeStyle = "#999"; c.strokeRect(i * 37.5, 160, 37.5, 52); } }),
	];
	const calendar = a.cell(260, 330, (c, w, h) => {
		c.fillStyle = "#f0ecdf"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#2f5d4c"; c.fillRect(0, 0, w, 116); c.fillStyle = "#cdbb86"; c.beginPath(); c.moveTo(0, 116); c.lineTo(70, 52); c.lineTo(128, 96); c.lineTo(190, 38); c.lineTo(w, 116); c.fill();
		c.fillStyle = "#222"; c.textAlign = "center"; c.font = `700 22px ${SANS}`; c.fillText("OCTOBER (AGAIN)", w / 2, 144); c.font = `13px ${SANS}`;
		for (let i = 0; i < 31; i++) { const x = 28 + (i % 7) * 34, y = 172 + Math.floor(i / 7) * 32; c.fillText(String(i + 1), x, y); if (i < 23) { c.strokeStyle = "#a33a30"; c.lineWidth = 2; c.beginPath(); c.moveTo(x - 9, y - 12); c.lineTo(x + 9, y + 4); c.stroke(); } }
	});
	const extinguisher = a.cell(180, 90, (c, w, h) => { c.fillStyle = "#a82420"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#f4efe2"; c.textAlign = "center"; c.font = `800 34px ${SANS}`; c.fillText("FIRE", w / 2, 38); c.font = `600 13px ${SANS}`; c.fillText("BREAK GLASS. FORM 11-B.", w / 2, 68, w - 12); });
	const spine = a.cell(70, 200, (c, w, h) => { c.fillStyle = "#ece6d3"; c.fillRect(-2, -2, w + 4, h + 4); c.strokeStyle = "#7a7566"; c.strokeRect(5, 5, w - 10, h - 10); c.fillStyle = "#2a2a28"; c.translate(w / 2 + 7, h / 2); c.rotate(-Math.PI / 2); c.textAlign = "center"; c.font = `700 21px ${TYPE}`; c.fillText("1974 - 1991", 0, 0); });
	const plate = new Map<string, Rect>();
	for (const p of plates) plate.set(p, a.cell(240, 48, (c, w, h) => { c.fillStyle = "#3a2a1a"; c.fillRect(-2, -2, w + 4, h + 4); c.strokeStyle = "#b08f45"; c.lineWidth = 2; c.strokeRect(3, 3, w - 6, h - 6); c.fillStyle = "#e6cf93"; c.textAlign = "center"; c.font = `600 24px ${SANS}`; c.fillText(p, w / 2, 33, w - 20); }));
	const white = a.cell(12, 12, (c) => { c.fillStyle = "#fff"; c.fillRect(-2, -2, 16, 16); });
	a.texture.needsUpdate = true;
	return { texture: a.texture, pages, certs, sticky, mags, exit, notices, calendar, extinguisher, spine, plate, white };
}
export type PrintAtlas = ReturnType<typeof buildPrintAtlas>;

export function buildGrimeAtlas(aniso: number) {
	const a = new Atlas(1024, aniso);
	let k = 4242;
	const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647;
	const blob = (c: CanvasRenderingContext2D, x: number, y: number, r: number, col: string, al: number) => {
		const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(${col},${al})`); g.addColorStop(0.7, `rgba(${col},${al * 0.55})`); g.addColorStop(1, `rgba(${col},0)`);
		c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r);
	};
	const outline = (c: CanvasRenderingContext2D, cx: number, cy: number, r: number, wob: number, p: number) => {
		c.beginPath();
		for (let i = 0; i <= 72; i++) { const t = (i / 72) * Math.PI * 2; const q = r * (1 + wob * Math.sin(t * 3 + p) + wob * 0.7 * Math.sin(t * 5 + p * 2) + wob * 0.3 * Math.sin(t * 11 + p)); c.lineTo(cx + Math.cos(t) * q, cy + Math.sin(t) * q); }
		c.closePath();
	};
	const ring = (broken: boolean): Draw => (c, w) => {
		for (let i = 0; i < 90; i++) {
			const t = (i / 90) * Math.PI * 2;
			const s = 0.5 + 0.5 * Math.sin(t * 1.5 + (broken ? 1 : 4)) + 0.2 * rnd();
			if (broken && s < 0.42) continue;
			c.strokeStyle = `rgba(104,58,22,${0.24 + 0.36 * s})`; c.lineWidth = 3 + s * 3;
			c.beginPath(); c.arc(w / 2, w / 2, w * 0.38 + Math.sin(t * 4) * 0.8, t, t + 0.08); c.stroke();
		}
	};
	const rings = [a.cell(128, 128, ring(false)), a.cell(128, 128, ring(true))];
	const spill = (p: number): Draw => (c, w) => {
		outline(c, w / 2, w / 2, w * 0.34, 0.1, p); c.fillStyle = "rgba(112,64,26,0.5)"; c.fill(); c.strokeStyle = "rgba(84,44,14,0.62)"; c.lineWidth = 3; c.stroke();
		outline(c, w / 2 + 6, w / 2 - 4, w * 0.24, 0.12, p + 1); c.fillStyle = "rgba(96,52,20,0.22)"; c.fill();
		for (let i = 0; i < 9; i++) { const t = rnd() * 6.28, d = w * (0.4 + rnd() * 0.07); c.beginPath(); c.arc(w / 2 + Math.cos(t) * d, w / 2 + Math.sin(t) * d, 1.5 + rnd() * 4, 0, 7); c.fillStyle = "rgba(96,52,20,0.6)"; c.fill(); }
	};
	const spills = [a.cell(256, 256, spill(0.4)), a.cell(256, 256, spill(2.3))];
	const scuffs = [0, 1].map(() => a.cell(256, 96, (c, w, h) => {
		for (let i = 0; i < 11; i++) { const x = 20 + rnd() * (w - 130), y = 14 + rnd() * (h - 28), l = 30 + rnd() * 80; const g = c.createLinearGradient(x, 0, x + l, 0); g.addColorStop(0, "rgba(18,18,17,0)"); g.addColorStop(0.3, `rgba(18,18,17,${0.12 + rnd() * 0.3})`); g.addColorStop(1, "rgba(18,18,17,0)"); c.strokeStyle = g; c.lineWidth = 1 + rnd() * 4; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + l / 2, y + (rnd() - 0.5) * 16, x + l, y + (rnd() - 0.5) * 12); c.stroke(); }
	}));
	/** Five caster dents and the worn arc between them. */
	const dents = a.cell(256, 256, (c, w) => {
		for (let i = 0; i < 26; i++) { const t = rnd() * 6.28, r = w * (0.27 + rnd() * 0.12); c.strokeStyle = `rgba(4,14,8,${0.05 + rnd() * 0.08})`; c.lineWidth = 3 + rnd() * 5; c.beginPath(); c.arc(w / 2, w / 2, r, t, t + 0.4 + rnd() * 1.1); c.stroke(); }
		for (let i = 0; i < 5; i++) { const t = (i / 5) * 6.283 + 0.3; blob(c, w / 2 + Math.cos(t) * w * 0.33, w / 2 + Math.sin(t) * w * 0.33, 11, "3,10,6", 0.6); }
	});
	const wear = a.cell(256, 128, (c, w, h) => { for (let i = 0; i < 60; i++) blob(c, w * (0.2 + rnd() * 0.6), h * (0.3 + rnd() * 0.4), 14 + rnd() * 24, "20,24,20", 0.02); });
	/** Dust that a vent has blown on the tile for thirty years. */
	const dust = a.cell(256, 256, (c, w) => {
		for (let i = 0; i < 90; i++) { const t = rnd() * 6.28, r0 = w * 0.19, r1 = w * (0.27 + rnd() * 0.21); const x = w / 2 + Math.cos(t) * r0, y = w / 2 + Math.sin(t) * r0; const g = c.createLinearGradient(x, y, w / 2 + Math.cos(t) * r1, w / 2 + Math.sin(t) * r1); g.addColorStop(0, `rgba(46,44,38,${0.1 + rnd() * 0.18})`); g.addColorStop(1, "rgba(46,44,38,0)"); c.strokeStyle = g; c.lineWidth = 3 + rnd() * 9; c.beginPath(); c.moveTo(x, y); c.lineTo(w / 2 + Math.cos(t + 0.05) * r1, w / 2 + Math.sin(t + 0.05) * r1); c.stroke(); }
	});
	const leak = a.cell(256, 256, (c, w) => {
		for (let i = 0; i < 3; i++) { outline(c, w / 2 + i * 7, w / 2 - i * 5, w * (0.4 - i * 0.1), 0.09, i * 1.7); c.fillStyle = "rgba(138,104,54,0.13)"; c.fill(); c.strokeStyle = "rgba(112,78,34,0.32)"; c.lineWidth = 2.5; c.stroke(); }
	});
	a.texture.needsUpdate = true;
	return { texture: a.texture, rings, spills, scuffs, dents, wear, dust, leak };
}

/** Single-image texture for one kind of dynamic decal. */
export function decalTexture(kind: "bullet" | "dent" | "coffee"): THREE.CanvasTexture {
	const size = kind === "coffee" ? 256 : 128;
	const cv = document.createElement("canvas");
	cv.width = cv.height = size;
	const c = cv.getContext("2d")!;
	const m = size / 2;
	let k = 99;
	const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647;
	if (kind === "bullet") {
		// Pale crushed plaster around a black bore, with short cracks.
		c.beginPath(); for (let i = 0; i < 22; i++) { const t = (i / 22) * 6.283, r = 25 + rnd() * 17; c.lineTo(m + Math.cos(t) * r, m + Math.sin(t) * r); } c.closePath();
		c.fillStyle = "rgba(196,190,176,0.95)"; c.fill(); c.strokeStyle = "rgba(90,86,78,0.55)"; c.lineWidth = 2; c.stroke();
		for (let i = 0; i < 8; i++) { const t = rnd() * 6.28; c.strokeStyle = "rgba(60,58,52,0.6)"; c.lineWidth = 1.3; c.beginPath(); c.moveTo(m + Math.cos(t) * 20, m + Math.sin(t) * 20); c.lineTo(m + Math.cos(t + 0.2) * 40, m + Math.sin(t + 0.2) * 40); c.lineTo(m + Math.cos(t + 0.1) * (46 + rnd() * 14), m + Math.sin(t + 0.1) * (46 + rnd() * 14)); c.stroke(); }
		const g = c.createRadialGradient(m, m, 5, m, m, 20); g.addColorStop(0, "rgba(8,8,8,1)"); g.addColorStop(0.6, "rgba(22,21,19,1)"); g.addColorStop(1, "rgba(70,66,58,0)"); c.fillStyle = g; c.fillRect(0, 0, size, size);
	} else if (kind === "dent") {
		const g = c.createRadialGradient(m - 5, m - 6, 4, m, m, 52); g.addColorStop(0, "rgba(20,20,19,0.55)"); g.addColorStop(0.55, "rgba(40,39,36,0.3)"); g.addColorStop(0.8, "rgba(230,228,220,0.28)"); g.addColorStop(1, "rgba(230,228,220,0)"); c.fillStyle = g; c.fillRect(0, 0, size, size);
		for (let i = 0; i < 7; i++) { const t = rnd() * 6.28; c.strokeStyle = "rgba(24,24,22,0.5)"; c.lineWidth = 1.5; c.beginPath(); c.moveTo(m + Math.cos(t) * 12, m + Math.sin(t) * 12); c.lineTo(m + Math.cos(t + 0.3) * 46, m + Math.sin(t + 0.3) * 46); c.stroke(); }
	} else {
		const drop = (x: number, y: number, r: number) => { c.beginPath(); for (let i = 0; i <= 40; i++) { const t = (i / 40) * 6.283; const q = r * (1 + 0.13 * Math.sin(t * 3 + 1) + 0.09 * Math.sin(t * 7 + 2)); c.lineTo(x + Math.cos(t) * q, y + Math.sin(t) * q); } c.closePath(); c.fillStyle = "rgba(92,48,17,0.72)"; c.fill(); c.strokeStyle = "rgba(66,32,9,0.6)"; c.lineWidth = 2; c.stroke(); };
		drop(m, m, 62);
		for (let i = 0; i < 24; i++) { const t = rnd() * 6.28, d = 62 + rnd() * 54; drop(m + Math.cos(t) * d, m + Math.sin(t) * d, 1.5 + rnd() * 6); }
	}
	const t = new THREE.CanvasTexture(cv);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 8;
	return t;
}
