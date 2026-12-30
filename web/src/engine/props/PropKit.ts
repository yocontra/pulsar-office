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
	/** Vertices and indices of each added part, so that one object can be taken out of the merged mesh later. */
	readonly ranges: Array<{ from: number; to: number; start: number; end: number; color: number; unit: string | null }> = [];
	/** Name of the thing that is being built now. All parts added under one name break or fall together. */
	static unit: string | null = null;
	static as(name: string, build: () => void): void { Batch.unit = name; try { build(); } finally { Batch.unit = null; } }
	private readonly v = new THREE.Vector3();
	private readonly n3 = new THREE.Matrix3();
	private readonly c = new THREE.Color();

	add(g: THREE.BufferGeometry, m: THREE.Matrix4 | null, color = 0xffffff, rect?: Rect): this {
		const base = this.pos.length / 3, start = this.idx.length;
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
		this.ranges.push({ from: base, to: base + p.count, start, end: this.idx.length, color, unit: Batch.unit });
		return this;
	}

	get empty(): boolean { return this.idx.length === 0; }
	get vertices(): number { return this.pos.length / 3; }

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

export interface RoomRect { minX: number; maxX: number; minZ: number; maxZ: number }

/**
 * Cuts a floor-wide merged geometry into one index range per room. All parts share the vertex data, and each
 * has its own bounds, so the camera and the room culling can skip the rooms that nobody sees.
 */
export function splitByRoom(g: THREE.BufferGeometry, rooms: readonly RoomRect[]): THREE.BufferGeometry[] {
	const p = g.attributes.position!, ix = g.index!;
	const lists: number[][] = rooms.map(() => []);
	for (let i = 0; i < ix.count; i += 3) {
		const a = ix.getX(i), b = ix.getX(i + 1), c = ix.getX(i + 2);
		const x = (p.getX(a) + p.getX(b) + p.getX(c)) / 3, z = (p.getZ(a) + p.getZ(b) + p.getZ(c)) / 3;
		let best = 0, dist = Infinity;
		for (let k = 0; k < rooms.length; k++) {
			const r = rooms[k]!, d = Math.max(r.minX - x, x - r.maxX, r.minZ - z, z - r.maxZ);
			if (d < dist) { dist = d; best = k; }
		}
		lists[best]!.push(a, b, c);
	}
	const v = new THREE.Vector3();
	return lists.filter((l) => l.length > 0).map((l) => {
		const part = new THREE.BufferGeometry();
		for (const [name, attr] of Object.entries(g.attributes)) part.setAttribute(name, attr);
		part.setIndex(p.count > 65535 ? new THREE.Uint32BufferAttribute(l, 1) : new THREE.Uint16BufferAttribute(l, 1));
		part.boundingBox = new THREE.Box3();
		for (const i of l) part.boundingBox.expandByPoint(v.fromBufferAttribute(p, i));
		part.boundingSphere = part.boundingBox.getBoundingSphere(new THREE.Sphere());
		return part;
	});
}

const EULER = new THREE.Euler();
const QUAT = new THREE.Quaternion();
/** Position + YXZ euler + scale. */
export function mat(x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s: number | [number, number, number] = 1): THREE.Matrix4 {
	const sc = typeof s === "number" ? new THREE.Vector3(s, s, s) : new THREE.Vector3(...s);
	return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), QUAT.setFromEuler(EULER.set(rx, ry, rz, "YXZ")), sc);
}

/** Surface of revolution. The winding follows the profile, so it is turned to face out whatever way the points run. */
export function lathe(pts: Array<[number, number]>, seg = 24, closed = true): THREE.LatheGeometry {
	// An open shell (the inside of a mug) keeps the order of its points: bottom to top faces out, top to bottom faces in.
	if (!closed) return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg);
	let area = 0;
	for (let i = 0; i < pts.length; i++) { const a = pts[i]!, b = pts[(i + 1) % pts.length]!; area += a[0] * b[1] - b[0] * a[1]; }
	const list = area < 0 ? [...pts].reverse() : pts;
	return new THREE.LatheGeometry(list.map(([x, y]) => new THREE.Vector2(x, y)), seg);
}
export const tube = (pts: Array<[number, number, number]>, r: number, seg = 18, sides = 6) =>
	new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), seg, r, sides);

const PRINT_TALL = 3584;
type Draw = (c: CanvasRenderingContext2D, w: number, h: number) => void;

class Atlas {
	readonly canvas = document.createElement("canvas");
	readonly texture: THREE.CanvasTexture;
	private readonly ctx: CanvasRenderingContext2D;
	private x = 4; private y = 4; private row = 0;
	private first: Rect | null = null;
	/** Rows of pixels in use, for the fill check. */
	get used(): number { return this.y + this.row; }
	constructor(private readonly size: number, aniso: number, private readonly tall = size) {
		this.canvas.width = size;
		this.canvas.height = tall;
		this.ctx = this.canvas.getContext("2d")!;
		this.texture = new THREE.CanvasTexture(this.canvas);
		this.texture.colorSpace = THREE.SRGBColorSpace;
		this.texture.anisotropy = aniso;
	}
	cell(w: number, h: number, draw: Draw): Rect {
		if (this.x + w + 4 > this.size) { this.x = 4; this.y += this.row + 6; this.row = 0; }
		const { ctx, x, y, size, tall } = this;
		if (y + h > tall) {
			// A wrong label is better than no office.
			console.warn("[office] prop atlas is full");
			return this.first ?? { u: 0, v: 0, w: 0, h: 0 };
		}
		ctx.save();
		ctx.beginPath(); ctx.rect(x - 2, y - 2, w + 4, h + 4); ctx.clip();
		ctx.translate(x, y);
		draw(ctx, w, h);
		ctx.restore();
		this.x += w + 6; this.row = Math.max(this.row, h);
		const rect = { u: x / size, v: 1 - (y + h) / tall, w: w / size, h: h / tall };
		this.first ??= rect;
		return rect;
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
	const a = new Atlas(2048, aniso, PRINT_TALL);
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
	const story = storyCells(a);
	a.texture.needsUpdate = true;
	return { texture: a.texture, fill: a.used / PRINT_TALL, pages, certs, sticky, mags, exit, notices, calendar, extinguisher, spine, plate, white, story };
}
const LABELS = [
	"A - A", "A - A (CONT.)", "MISC.", "B - Z", "IN", "OUT", "YOU", "LOBBY", "CORRIDOR", "ANNEX", "LOCKER 1", "LOCKER 2", "LOCKER 3", "LOCKER 4", "DO NOT OPEN",
	"UNREAD 1974", "UNREAD 1975", "UNREAD (URGENT)", "THIS ROOM > THIS ROOM", "FRAGILE-ISH", "BOX OF BOXES", "TODAY'S MAIL (1 OF 9)", "RETURN TO: US", "TICKET 4,112", "TICKET 4,113", "OUT OF ORDER SINCE 09:00",
];

/** Print for the room stories (RoomStories.ts). */
function storyCells(a: Atlas) {
	const paper = (c: CanvasRenderingContext2D, w: number, h: number, col = "#efeade") => { c.fillStyle = col; c.fillRect(-2, -2, w + 4, h + 4); };
	const vending = a.cell(400, 640, (c, w, h) => {
		c.fillStyle = "#17191a"; c.fillRect(-2, -2, w + 4, h + 4);
		c.fillStyle = "#c9b98c"; c.fillRect(0, 0, w, 92); c.fillStyle = "#4a2d1c"; c.textAlign = "center"; c.font = `800 46px ${SANS}`; c.fillText("SNACK", w / 2, 50); c.font = `600 17px ${SANS}`; c.fillText("ONE FLAVOUR. NO QUESTIONS.", w / 2, 78);
		for (let r = 0; r < 5; r++) {
			const y = 108 + r * 105;
			for (let i = 0; i < 6; i++) {
				const x = 14 + i * 63;
				if ((r * 5 + i * 3) % 11 === 4) { c.strokeStyle = "#5b605f"; c.lineWidth = 2; for (let k = 0; k < 4; k++) { c.beginPath(); c.ellipse(x + 27, y + 24 + k * 14, 17, 6, 0, 0, 7); c.stroke(); } continue; }
				const g = c.createLinearGradient(x, 0, x + 54, 0); g.addColorStop(0, "#8d7c58"); g.addColorStop(0.35, "#cdbb91"); g.addColorStop(1, "#97865f"); c.fillStyle = g; c.fillRect(x, y, 54, 76);
				c.fillStyle = "#5b3a24"; c.fillRect(x, y + 22, 54, 26); c.fillStyle = "#efe4c4"; c.font = `800 14px ${SANS}`; c.fillText("BEIGE", x + 27, y + 40);
			}
			c.fillStyle = "#777d7b"; c.fillRect(0, y + 78, w, 5); c.fillStyle = "#e6e0ca"; for (let i = 0; i < 6; i++) { c.fillRect(27 + i * 63, y + 85, 28, 13); c.fillStyle = "#222"; c.font = `600 11px ${SANS}`; c.fillText(`${"ABCDE"[r]}${i + 1}`, 41 + i * 63, y + 96); c.fillStyle = "#e6e0ca"; }
		}
		c.save(); c.globalAlpha = 0.07; c.fillStyle = "#fff"; c.beginPath(); c.moveTo(60, 100); c.lineTo(170, 100); c.lineTo(20, h); c.lineTo(-90, h); c.fill(); c.restore();
	});
	const log = a.cell(800, 560, (c, w, h) => {
		paper(c, w, h, "#ece6d2"); c.fillStyle = "#2c3a33"; c.fillRect(0, 0, w, 76); c.fillStyle = "#ece6d2"; c.font = `800 38px ${SANS}`; c.fillText("EQUIPMENT SIGNED OUT", 26, 52); c.font = `500 17px ${SANS}`; c.textAlign = "right"; c.fillText("FORM 7. PRESS HARD.", w - 24, 50); c.textAlign = "left";
		const X = [26, 200, 330, 470, 610]; c.fillStyle = "#333"; c.font = `700 18px ${SANS}`; ["ITEM", "OUT", "BACK", "NAME", "REASON"].forEach((t, i) => c.fillText(t, X[i]!, 108));
		const rows = [["Bat", "9 Mar", "9 Mar", "R. Pell", "morale"], ["Saw", "11 Mar", "11 Mar", "D. Ott", "a birthday"], ["Bat", "12 Mar", "12 Mar", "R. Pell", "more morale"], ["Stapler", "13 Mar", "-", "unclear", "borrowed"], ["Bat no. 2", "14 Mar 1978", "in 5 min", "Mr. Lund", "back soon"], ["Saw", "2 Apr", "2 Apr", "D. Ott", "the cake"], ["Gun", "3 Apr", "3 Apr", "(smudge)", "printer"]];
		c.strokeStyle = "#a79f86"; c.lineWidth = 1.5;
		for (let i = 0; i < 9; i++) { const y = 124 + i * 47; c.beginPath(); c.moveTo(18, y); c.lineTo(w - 18, y); c.stroke(); }
		for (const x of X.slice(1)) { c.beginPath(); c.moveTo(x - 12, 88); c.lineTo(x - 12, 500); c.stroke(); }
		rows.forEach((q, i) => { const y = 157 + i * 47; c.fillStyle = i % 3 === 1 ? "#27355c" : "#1e2a4b"; q.forEach((t, k) => { c.font = `600 25px ${HAND}`; fit(c, t, X[k]!, y, (X[k + 1] ?? w - 10) - X[k]! - 18); }); });
		c.strokeStyle = "#a3271f"; c.lineWidth = 4; c.beginPath(); c.ellipse(398, 338, 390, 27, 0, 0, 7); c.stroke(); c.fillStyle = "#a3271f"; c.font = `700 27px ${HAND}`; c.fillText("still waiting!!", 560, 535); c.beginPath(); c.moveTo(752, 508); c.quadraticCurveTo(792, 440, 772, 366); c.stroke();
	});
	const ledger = a.cell(420, 280, (c, w, h) => {
		paper(c, w, h, "#ebe5d2"); c.strokeStyle = "#b8b39d"; for (let y = 40; y < h - 14; y += 21) { c.beginPath(); c.moveTo(14, y); c.lineTo(w - 14, y); c.stroke(); }
		const g = c.createLinearGradient(w / 2 - 26, 0, w / 2 + 26, 0); g.addColorStop(0, "rgba(60,50,30,0)"); g.addColorStop(0.5, "rgba(60,50,30,0.5)"); g.addColorStop(1, "rgba(60,50,30,0)"); c.fillStyle = g; c.fillRect(w / 2 - 26, 0, 52, h);
		c.fillStyle = "#22305a"; c.font = `600 17px ${HAND}`; ["Mon. Counted: 3.", "Tue. Counted: 3.", "Wed. Counted: 2.", "Wed. Counted again: 2.", "Thu. Did not count."].forEach((t, i) => c.fillText(t, 20, 57 + i * 42)); ["Fri. Counted: 3?", "A bat came back.", "Nobody brought it."].forEach((t, i) => c.fillText(t, w / 2 + 26, 57 + i * 42));
	});
	const flip = ([["DAYS WITHOUT", "A QUESTION", "0", "previous record: 4,015", "Who asked? Do not ask."], ["AGENDA", "", "", "", ""]] as const).map((t, k) => a.cell(300, 420, (c, w, h) => {
		paper(c, w, h, "#f0ede4"); c.textAlign = "center"; c.fillStyle = "#1f3f7a";
		if (k === 0) { c.font = `700 32px ${HAND}`; c.fillText(t[0], w / 2, 62); c.fillText(t[1], w / 2, 100); c.fillStyle = "#a3271f"; c.font = `700 190px ${HAND}`; c.fillText(t[2], w / 2, 278); c.fillStyle = "#1c2224"; c.font = `600 19px ${HAND}`; c.fillText(t[3], w / 2, 332); c.fillText(t[4], w / 2, 376); return; }
		c.font = `700 40px ${HAND}`; c.fillText(t[0], w / 2, 58); c.textAlign = "left"; c.font = `600 24px ${HAND}`;
		["1. The agenda", "2. Length of agenda", "3. Who took the pie", "    chart", "4. Layoffs (fun!)", "5. Any other silence"].forEach((l, i) => { c.fillStyle = i === 4 ? "#a3271f" : "#1c2224"; fit(c, l, 26, 116 + i * 44, w - 40); });
		c.strokeStyle = "#1f3f7a"; c.lineWidth = 4; c.beginPath(); c.arc(w - 46, h - 36, 23, 0.5, 6.0); c.lineTo(w - 46, h - 36); c.closePath(); c.stroke();
	}));
	const fridge = [["To whoever:", "that was my lunch.", "All nine days of it."], ["It was not lunch.", "", "- Facilities"], ["Please stop writing", "on the fridge.", "- the fridge"]].map((t, i) => a.cell(220, 165, (c, w, h) => { paper(c, w, h, ["#f3eec9", "#f4f1ea", "#dfe9ea"][i]); c.fillStyle = ["#22305a", "#8a2620", "#1c2224"][i]!; c.font = `700 23px ${HAND}`; t.forEach((l, k) => fit(c, l, 16, 48 + k * 40, w - 28)); }));
	const target = a.cell(280, 280, (c, w, h) => { paper(c, w, h, "#e6dfc6"); for (let i = 5; i > 0; i--) { c.beginPath(); c.arc(w / 2, h / 2, i * 21, 0, 7); c.fillStyle = i < 3 ? "#1d1d1b" : "#e6dfc6"; c.fill(); c.strokeStyle = i < 3 ? "#d8d2ba" : "#33332e"; c.lineWidth = 2; c.stroke(); } c.fillStyle = "#33332e"; c.textAlign = "center"; c.font = `600 14px ${SANS}`; c.fillText("AIM HERE, IDEALLY", w / 2, h - 12); });
	const serving = a.cell(420, 210, (c, w, h) => { c.fillStyle = "#101312"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#e6dfc9"; c.textAlign = "center"; c.font = `700 30px ${SANS}`; c.fillText("NOW SERVING", w / 2, 46); for (let i = 0; i < 4; i++) { c.fillStyle = "#1f2423"; c.fillRect(52 + i * 81, 66, 74, 118); c.fillStyle = "#efe8d2"; c.font = `800 104px ${SANS}`; c.fillText("0003"[i]!, 89 + i * 81, 162); c.fillStyle = "#0b0d0c"; c.fillRect(52 + i * 81, 123, 74, 3); } });
	const cake = a.cell(310, 200, (c, w, h) => { c.fillStyle = "#ece5d3"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#2f6b52"; c.textAlign = "center"; c.font = `700 38px ${HAND}`; c.fillText("WELL DONE", w / 2, 78); c.font = `600 25px ${HAND}`; c.fillText("everyone but one", w / 2, 122); c.fillStyle = "#8a5a34"; c.beginPath(); c.moveTo(w, h); c.lineTo(w - 74, h); c.lineTo(w - 70, h - 62); c.lineTo(w, h - 66); c.fill(); for (let i = 0; i < 40; i++) { c.fillStyle = i % 2 ? "#6f4426" : "#a06e42"; c.fillRect(w - 68 + (i * 37) % 66, h - 60 + (i * 23) % 58, 3, 3); } });
	const envelope = a.cell(240, 120, (c, w, h) => { c.fillStyle = "#e9e2ce"; c.fillRect(-2, -2, w + 4, h + 4); c.strokeStyle = "#c3baa0"; c.lineWidth = 2; c.beginPath(); c.moveTo(0, 0); c.lineTo(w / 2, h * 0.56); c.lineTo(w, 0); c.stroke(); c.strokeRect(1, 1, w - 2, h - 2); c.fillStyle = "#2a2a28"; c.font = `600 15px ${TYPE}`; c.fillText("TO THE OCCUPANT", 52, 92); });
	/** Dials without hands: railway numerals, plain bars, and a yellowed face with a red inner ring for 24 hours. */
	const dials = [0, 1, 2].map((k) => a.cell(200, 200, (c, w) => {
		const m = w / 2; c.fillStyle = ["#efeadc", "#e4e6e0", "#e2d3ab"][k]!; c.fillRect(-2, -2, w + 4, w + 4); c.textAlign = "center";
		for (let i = 0; i < 60; i++) { const big = i % 5 === 0, t = i * 0.10472, r1 = 94, r0 = big ? (k === 1 ? 72 : 86) : 89; c.strokeStyle = "#222"; c.lineWidth = big ? (k === 1 ? 7 : 3) : 1.2; c.beginPath(); c.moveTo(m + Math.sin(t) * r0, m - Math.cos(t) * r0); c.lineTo(m + Math.sin(t) * r1, m - Math.cos(t) * r1); c.stroke(); }
		c.fillStyle = "#222"; c.font = k === 2 ? `700 21px ${SERIF}` : `600 23px ${SANS}`;
		for (let i = 1; i <= 12 && k !== 1; i++) c.fillText(String(i), m + Math.sin(i * 0.5236) * 72, m + 8 - Math.cos(i * 0.5236) * 72);
		if (k === 2) { c.fillStyle = "#a3271f"; c.font = `600 10px ${SANS}`; for (let i = 13; i <= 24; i++) c.fillText(String(i), m + Math.sin(i * 0.5236) * 51, m + 4 - Math.cos(i * 0.5236) * 51); }
		c.fillStyle = "#4a4a46"; c.font = `600 9px ${SANS}`; c.fillText(["STANDARD", "SYNCHRON", "EIGHT DAY"][k]!, m, m + 34);
	}));
	const banner = a.cell(1600, 122, (c, w, h) => { c.fillStyle = "#e9e3d0"; c.fillRect(-2, -2, w + 4, h + 4); c.fillStyle = "#2f6b52"; c.fillRect(0, 0, w, 9); c.fillRect(0, h - 9, w, 9); c.textAlign = "center"; c.font = `800 66px ${SANS}`; fit(c, "CONGRATULATIONS ON YOUR CONTINUED ATTENDANCE", w / 2, 84, w - 60); });
	const label = new Map<string, Rect>();
	for (const t of LABELS) label.set(t, a.cell(220, 55, (c, w, h) => { const red = /DO NOT|ORDER|URGENT/.test(t); paper(c, w, h, "#ece6d3"); c.strokeStyle = red ? "#a3271f" : "#4a4a44"; c.lineWidth = 3; c.strokeRect(3, 3, w - 6, h - 6); c.fillStyle = red ? "#a3271f" : "#26302b"; c.textAlign = "center"; c.font = `800 ${t.length < 10 ? 32 : 22}px ${SANS}`; fit(c, t, w / 2, h / 2 + (t.length < 10 ? 12 : 8), w - 22); }));
	return { vending, log, ledger, flip, fridge, target, serving, cake, envelope, dials, banner, label };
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
			c.strokeStyle = `rgba(84,38,8,${0.5 + 0.38 * s})`; c.lineWidth = 3 + s * 3;
			c.beginPath(); c.arc(w / 2, w / 2, w * 0.38 + Math.sin(t * 4) * 0.8, t, t + 0.08); c.stroke();
		}
	};
	const rings = [a.cell(128, 128, ring(false)), a.cell(128, 128, ring(true))];
	const spill = (p: number): Draw => (c, w) => {
		outline(c, w / 2, w / 2, w * 0.34, 0.1, p); c.fillStyle = "rgba(82,46,20,0.34)"; c.fill(); c.strokeStyle = "rgba(54,28,10,0.42)"; c.lineWidth = 3; c.stroke();
		outline(c, w / 2 + 6, w / 2 - 4, w * 0.24, 0.12, p + 1); c.fillStyle = "rgba(70,36,12,0.12)"; c.fill();
		for (let i = 0; i < 9; i++) { const t = rnd() * 6.28, d = w * (0.4 + rnd() * 0.07); c.beginPath(); c.arc(w / 2 + Math.cos(t) * d, w / 2 + Math.sin(t) * d, 1.5 + rnd() * 4, 0, 7); c.fillStyle = "rgba(80,36,8,0.7)"; c.fill(); }
	};
	const spills = [a.cell(256, 256, spill(0.4)), a.cell(256, 256, spill(2.3))];
	// Six different ones, from a single heel mark to a cluster: the eye finds a copied mark at once.
	const scuffs = [2, 3, 5, 7, 9, 12].map((marks) => a.cell(256, 96, (c, w, h) => {
		for (let i = 0; i < marks; i++) { const x = 20 + rnd() * (w - 130), y = 14 + rnd() * (h - 28), l = 30 + rnd() * 80; const g = c.createLinearGradient(x, 0, x + l, 0); g.addColorStop(0, "rgba(18,18,17,0)"); g.addColorStop(0.3, `rgba(18,18,17,${0.12 + rnd() * 0.3})`); g.addColorStop(1, "rgba(18,18,17,0)"); c.strokeStyle = g; c.lineWidth = 1 + rnd() * 4; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + l / 2, y + (rnd() - 0.5) * 16, x + l, y + (rnd() - 0.5) * 12); c.stroke(); }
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

/** Glass broken at one point: rays that fork, and rings between them. */
export function cracks(c: CanvasRenderingContext2D, x: number, y: number, reach: number, r: () => number, rays: number, light = "rgba(214,226,228,"): void {
	const ends: Array<Array<[number, number]>> = [];
	c.lineCap = "round"; c.lineJoin = "round";
	for (let i = 0; i < rays; i++) {
		let a = ((i + r() * 0.7) / rays) * Math.PI * 2, d = 0;
		const pts: Array<[number, number]> = [[x, y]], len = reach * (0.35 + 0.65 * r());
		while (d < len) { d += reach * (0.05 + 0.08 * r()); a += (r() - 0.5) * 0.16; pts.push([x + Math.cos(a) * d, y + Math.sin(a) * d]); }
		ends.push(pts);
		for (let k = 0; k + 1 < pts.length; k++) { c.strokeStyle = `${light}${(0.85 * (1 - k / pts.length)).toFixed(2)})`; c.lineWidth = 0.6 + 2.2 * (1 - k / pts.length) * (reach / 400); c.beginPath(); c.moveTo(...pts[k]!); c.lineTo(...pts[k + 1]!); c.stroke(); }
	}
	for (let ring = 1; ring < 5; ring++) for (let i = 0; i < rays; i++) {
		const p = ends[i]![ring], q = ends[(i + 1) % rays]![ring];
		if (!p || !q || r() < 0.25 + ring * 0.09) continue;
		c.strokeStyle = `${light}${(0.6 - ring * 0.1).toFixed(2)})`; c.lineWidth = 1.2; c.beginPath(); c.moveTo(...p); c.lineTo(...q); c.stroke();
	}
	const g = c.createRadialGradient(x, y, 0, x, y, reach * 0.07);
	g.addColorStop(0, `${light}0.95)`); g.addColorStop(1, `${light}0)`); c.fillStyle = g; c.beginPath(); c.arc(x, y, reach * 0.07, 0, 7); c.fill();
}

export type DecalKind = "bullet" | "dent" | "coffee" | "punch" | "splinter" | "crack" | "water";
/** Single-image texture for one kind of dynamic decal. */
export function decalTexture(kind: DecalKind): THREE.CanvasTexture {
	const size = kind === "coffee" || kind === "crack" || kind === "water" ? 256 : 128;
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
	} else if (kind === "punch") {
		// Sheet metal and plastic: a clean hole, a bright torn lip, and paint that has let go round it. The decal takes the colour of the skin.
		const g = c.createRadialGradient(m, m, 14, m, m, 46); g.addColorStop(0, "rgba(60,60,60,0.75)"); g.addColorStop(0.5, "rgba(120,120,120,0.35)"); g.addColorStop(1, "rgba(255,255,255,0)"); c.fillStyle = g; c.fillRect(0, 0, size, size);
		c.beginPath(); for (let i = 0; i < 26; i++) { const t = (i / 26) * 6.283, r = 21 + rnd() * 6; c.lineTo(m + Math.cos(t) * r, m + Math.sin(t) * r); } c.closePath(); c.fillStyle = "rgba(255,255,255,0.95)"; c.fill();
		c.beginPath(); for (let i = 0; i < 20; i++) { const t = (i / 20) * 6.283, r = 15 + rnd() * 3.5; c.lineTo(m + Math.cos(t) * r, m + Math.sin(t) * r); } c.closePath(); c.fillStyle = "rgba(5,5,6,1)"; c.fill();
	} else if (kind === "splinter") {
		// Wood tears along the grain: raw pale fibres round the hole.
		for (let i = 0; i < 46; i++) { const y = m + (rnd() - 0.5) * 34, l = (14 + rnd() * 42) * (1 - Math.abs(y - m) / 26), x = m + (rnd() - 0.5) * 8, v = 150 + Math.floor(rnd() * 70); c.strokeStyle = `rgba(${v},${Math.floor(v * 0.78)},${Math.floor(v * 0.52)},0.9)`; c.lineWidth = 1 + rnd() * 2.6; c.beginPath(); c.moveTo(x - l, y + (rnd() - 0.5) * 3); c.lineTo(x + l, y + (rnd() - 0.5) * 3); c.stroke(); }
		for (let i = 0; i < 9; i++) { const y = m + (rnd() - 0.5) * 22, l = 12 + rnd() * 34; c.strokeStyle = "rgba(38,22,12,0.75)"; c.lineWidth = 1.2; c.beginPath(); c.moveTo(m - l, y); c.lineTo(m + l, y + (rnd() - 0.5) * 3); c.stroke(); }
		c.beginPath(); c.ellipse(m, m, 15, 11, 0, 0, 7); c.fillStyle = "rgba(12,7,4,1)"; c.fill();
	} else if (kind === "crack") {
		cracks(c, m, m, size * 0.48, rnd, 13, "rgba(226,236,238,");
		c.beginPath(); for (let i = 0; i < 14; i++) { const t = (i / 14) * 6.283, r = 6 + rnd() * 5; c.lineTo(m + Math.cos(t) * r, m + Math.sin(t) * r); } c.closePath(); c.fillStyle = "rgba(6,8,9,1)"; c.fill();
	} else {
		const drop = (x: number, y: number, r: number) => { c.beginPath(); for (let i = 0; i <= 40; i++) { const t = (i / 40) * 6.283; const q = r * (1 + 0.13 * Math.sin(t * 3 + 1) + 0.09 * Math.sin(t * 7 + 2)); c.lineTo(x + Math.cos(t) * q, y + Math.sin(t) * q); } c.closePath(); c.fillStyle = kind === "water" ? "rgba(52,60,62,0.26)" : "rgba(70,30,6,0.84)"; c.fill(); c.strokeStyle = kind === "water" ? "rgba(40,48,50,0.2)" : "rgba(44,17,3,0.7)"; c.lineWidth = 2; c.stroke(); };
		drop(m, m, 62);
		for (let i = 0; i < 24; i++) { const t = rnd() * 6.28, d = 62 + rnd() * 54; drop(m + Math.cos(t) * d, m + Math.sin(t) * d, 1.5 + rnd() * 6); }
	}
	const t = new THREE.CanvasTexture(cv);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 8;
	return t;
}
