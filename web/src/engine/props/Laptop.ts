/**
 * The meeting-room laptop: an off-white office machine from about the year 2000, without a maker's name.
 * One geometry for all of them. The origin is the middle of the lower half, 12 mm above the table; +z is the user.
 */
import * as THREE from "three";
import type { SurfaceTextures } from "../materials/surfaceShader.ts";
import { CraftBatch, craftMaterial, type Finish, Kind } from "./Craft.ts";
import { mat, tube } from "./PropKit.ts";
import { seeded, span } from "./PropPlan.ts";

const W = 0.36, D = 0.25, DECK = 0.0135, KEY_TOP = 0.016, WELL = 0.0085, LID_H = 0.232;
const KB = { x: 0.153, z0: -0.052, z1: 0.06 }, PAD = { x: -0.006, z: 0.0915, w: 0.074, d: 0.045 };
export const LAPTOP_SCREEN = { w: 0.312, h: 0.195, pxW: 1024, pxH: 640 } as const;
/** Where the lid turns, and how far it leans back. */
const HINGE = { y: 0.0125, z: -0.115, lean: -0.34, y0: 0.022 };

const SHELL = 0xaaa89c, DECK_C = 0xa19f93, KEY = 0x4b4d4c, KEY_DARK = 0x3a3c3c, BLACK = 0x101111, BEZEL = 0x565751, METAL = 0x9a9c9b;
const ABS: Finish = [0.52, 0, Kind.Plain], KEYCAP: Finish = [0.58, 0, Kind.Plain], RUBBER: Finish = [0.85, 0, Kind.Plain], STEEL: Finish = [0.34, 1, Kind.Plain], GLOSS: Finish = [0.2, 0, Kind.Plain];

/** Rows from the back: [legend, second legend, width in key pitches]. */
type Cap = [string, string, number];
const caps = (s: string): Cap[] => s.split(" ").map((c) => [c[0]!, c[1] ?? "", 1]);
const ROWS: Cap[][] = [
	["Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "Ins", "Del"].map((k): Cap => [k, "", 1]),
	[...caps("`~ 1! 2@ 3# 4$ 5% 6^ 7& 8* 9( 0) -_ =+"), ["Backspace", "", 2]],
	[["Tab", "", 1.5], ...caps("Q W E R T Y U I O P [{ ]}"), ["\\", "|", 1.5]],
	[["Caps", "", 1.75], ...caps("A S D F G H J K L ;: '\""), ["Enter", "", 2.25]],
	[["Shift", "", 2.25], ...caps("Z X C V B N M ,< .> /?"), ["Shift", "", 1.75], ["\u2191", "", 1]],
	[["Ctrl", "", 1.25], ["Fn", "", 1], ["Alt", "", 1.25], ["", "", 6.25], ["Alt", "", 1.25], ["Ctrl", "", 1], ["\u2190", "", 1], ["\u2193", "", 1], ["\u2192", "", 1]],
];
interface KeySlot { x: number; z: number; w: number; d: number; cap: Cap; row: number }
function keySlots(): KeySlot[] {
	const out: KeySlot[] = [], unit = (KB.x * 2 - 0.004) / 15, depths = [0.6, 1, 1, 1, 1, 1], total = depths.reduce((a, b) => a + b), pitch = (KB.z1 - KB.z0 - 0.004) / total;
	let z = KB.z0 + 0.002;
	ROWS.forEach((row, r) => {
		const d = depths[r]! * pitch, sum = row.reduce((a, c) => a + c[2], 0), u = (unit * 15) / sum;
		let x = -KB.x + 0.002;
		for (const cap of row) { out.push({ x: x + (cap[2] * u) / 2, z: z + d / 2, w: cap[2] * u - 0.0017, d: d - 0.0017, cap, row: r }); x += cap[2] * u; }
		z += d;
	});
	return out;
}

/** Outline of a rectangle with round corners, anticlockwise seen from +y (x right, z towards the viewer). */
function outline(w: number, d: number, r: number, seg: number): Array<[number, number]> {
	const pts: Array<[number, number]> = [];
	for (const [sx, sz, a0] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]] as const) for (let i = 0; i <= seg; i++) {
		const a = ((a0 + i / seg) * Math.PI) / 2;
		pts.push([sx * (w / 2 - r) + Math.cos(a) * r, sz * (d / 2 - r) + Math.sin(a) * r]);
	}
	return pts;
}

/** A skin through rings of a rounded rectangle: each step is [inset, y]. The first and last ring are closed when asked. */
function shell(w: number, d: number, r: number, seg: number, steps: Array<[number, number]>, close: [boolean, boolean]): THREE.BufferGeometry {
	const pos: number[] = [], idx: number[] = [];
	const ring = ([inset, y]: [number, number]) => { const at = pos.length / 3, o = outline(w - inset * 2, d - inset * 2, Math.max(0.0004, r - inset), seg); for (const [x, z] of o) pos.push(x, y, z); return { at, n: o.length }; };
	// A step gets its own two rings where the profile turns sharply, so that flats stay flat.
	for (let i = 0; i + 1 < steps.length; i++) {
		const a = ring(steps[i]!), b = ring(steps[i + 1]!);
		for (let k = 0; k < a.n; k++) { const q = (k + 1) % a.n; idx.push(a.at + k, b.at + k, b.at + q, a.at + k, b.at + q, a.at + q); }
	}
	for (const [on, step, up] of [[close[0], steps[0]!, false], [close[1], steps[steps.length - 1]!, true]] as const) {
		if (!on) continue;
		const r0 = ring(step);
		for (let k = 1; k + 1 < r0.n; k++) if (up) idx.push(r0.at, r0.at + k + 1, r0.at + k); else idx.push(r0.at, r0.at + k, r0.at + k + 1);
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setIndex(idx);
	g.computeVertexNormals();
	return g;
}

/** Flat plate with rectangular openings, facing +y. */
function plate(w: number, d: number, r: number, seg: number, holes: Array<[x: number, z: number, w: number, d: number, r: number]>): THREE.BufferGeometry {
	const s = new THREE.Shape(outline(w, d, r, seg).map(([x, z]) => new THREE.Vector2(x, -z)));
	for (const [x, z, hw, hd, hr] of holes) s.holes.push(new THREE.Path(outline(hw, hd, hr, 2).map(([a, b]) => new THREE.Vector2(x + a, -(z + b)))));
	return new THREE.ShapeGeometry(s).rotateX(-Math.PI / 2);
}

/** Walls of an opening, seen from inside. */
const well = (w: number, d: number, r: number, top: number, floor: number) => shell(w, d, r, 2, [[0, top], [0, floor]], [false, false]);

const box = (() => { const g = new THREE.BoxGeometry(1, 1, 1); return g; })();

/** The key area is printed as one sheet, so that a legend is about 7 pixels to the millimetre. */
const SHEET = { w: 2048, h: 1024 };
const sheetScale = SHEET.w / (KB.x * 2);
function legendTexture(aniso: number): THREE.CanvasTexture {
	const cv = document.createElement("canvas");
	cv.width = SHEET.w; cv.height = SHEET.h;
	const c = cv.getContext("2d")!;
	c.fillStyle = "#fff"; c.fillRect(0, 0, SHEET.w, SHEET.h);
	c.textBaseline = "middle";
	for (const k of keySlots()) {
		const x = (k.x - k.w / 2 + KB.x) * sheetScale, y = (k.z - k.d / 2 - KB.z0) * sheetScale, w = k.w * sheetScale, h = k.d * sheetScale;
		const [a, b] = k.cap, long = a.length > 1;
		// The map multiplies the dark plastic, so the cap is dark here and the print is white.
		c.fillStyle = "#4a4a4a"; c.fillRect(x - 6, y - 6, w + 12, h + 12);
		c.fillStyle = "#fff"; c.textAlign = "left";
		c.font = `${long ? 500 : 600} ${k.row === 0 ? 26 : long ? 28 : 46}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
		if (k.row === 0) { c.textAlign = "center"; c.fillText(a, x + w / 2, y + h / 2 + 1); continue; }
		if (b) { c.font = `600 34px "Helvetica Neue", Helvetica, Arial, sans-serif`; c.fillText(b, x + 24, y + h * 0.29); c.fillText(a, x + 24, y + h * 0.7); } else c.fillText(a, x + 24, y + h * (long ? 0.66 : 0.34));
		if (a === "F" || a === "J") c.fillRect(x + w / 2 - 16, y + h - 20, 32, 5);
	}
	const t = new THREE.CanvasTexture(cv);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = aniso;
	return t;
}

/** One cap: a flat top, a rounded rim and sloped sides. */
function keycap(w: number, d: number): THREE.BufferGeometry {
	return shell(w, d, 0.0016, 1, [[0, WELL + 0.0012], [0.0003, KEY_TOP - 0.0013], [0.0013, KEY_TOP]], [false, true]);
}

export interface LaptopKit {
	material: THREE.MeshStandardMaterial;
	whole: THREE.BufferGeometry;
	/** After a hit: the lid has fallen back and keys are missing. */
	wreck: THREE.BufferGeometry;
	/** Pose of the screen plane in both states. */
	screen: Record<"whole" | "wreck", THREE.Matrix4>;
	plane: THREE.PlaneGeometry;
	dispose(): void;
}

function build(broken: boolean): { geometry: THREE.BufferGeometry; lid: THREE.Matrix4 } {
	const b = new CraftBatch(), r = seeded("laptop-wreck");
	/** Vertices from this one on are key caps, and take the legends. */
	const keys: number[] = [];
	let count = 0;
	const add = (g: THREE.BufferGeometry, m: THREE.Matrix4 | null, color: number, f: Finish) => { b.add(g, m, color, f); count += g.attributes.position!.count; };
	const block = (x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, f: Finish) => add(box, mat(x, y, z, 0, 0, 0, [sx, sy, sz]), color, f);

	// Lower half: tray, parting line, palm rest. The front edge lifts off the table.
	const lift = (g: THREE.BufferGeometry) => { const p = g.attributes.position!; for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) { const t = Math.min(1, Math.max(0, (p.getZ(i) - 0.04) / 0.085)); p.setY(i, p.getY(i) * (1 - 0.5 * t * t)); } g.computeVertexNormals(); return g; };
	add(lift(shell(W, D, 0.017, 6, [[0.006, -0.0098], [0.0022, -0.0082], [0.0004, -0.0042], [0, 0.0026]], [true, false])), null, 0x8d8b80, ABS);
	add(shell(W, D, 0.017, 6, [[0, 0.0026], [0.0011, 0.0027], [0.0011, 0.0036], [0, 0.0037]], [false, false]), null, 0x2a2a27, RUBBER);
	add(shell(W, D, 0.017, 6, [[0, 0.0037], [0, 0.0102], [0.0008, 0.0122], [0.0028, DECK]], [false, false]), null, SHELL, ABS);
	add(plate(W - 0.0056, D - 0.0056, 0.0142, 6, [[0, (KB.z0 + KB.z1) / 2, KB.x * 2, KB.z1 - KB.z0, 0.003], [PAD.x, PAD.z, PAD.w + 0.0024, PAD.d + 0.0024, 0.0042]]), mat(0, DECK, 0), DECK_C, ABS);
	// Key well
	add(well(KB.x * 2, KB.z1 - KB.z0, 0.003, DECK, WELL), mat(0, 0, (KB.z0 + KB.z1) / 2), 0x55554f, ABS);
	add(new THREE.PlaneGeometry(KB.x * 2, KB.z1 - KB.z0).rotateX(-Math.PI / 2), mat(0, WELL, (KB.z0 + KB.z1) / 2), 0x1b1c1b, RUBBER);
	for (const k of keySlots()) {
		if (broken && r() < 0.24) continue;
		const g = keycap(k.w, k.d), from = count;
		add(g, broken && r() < 0.3 ? mat(k.x, span(r, -0.001, 0.002), k.z, 0, span(r, -0.1, 0.1), span(r, -0.12, 0.12)) : mat(k.x, 0, k.z), k.row === 0 || k.cap[0].length > 1 ? KEY_DARK : KEY, KEYCAP);
		for (let i = from; i < count; i++) keys.push(i);
	}
	// Track pad in its gap, with two buttons below it
	add(well(PAD.w + 0.0024, PAD.d + 0.0024, 0.0042, DECK, DECK - 0.0016), mat(PAD.x, 0, PAD.z), 0x2f2f2b, ABS);
	add(plate(PAD.w + 0.0024, PAD.d + 0.0024, 0.0042, 2, []), mat(PAD.x, DECK - 0.0016, PAD.z), 0x20201e, RUBBER);
	add(shell(PAD.w, 0.029, 0.0032, 3, [[0, DECK - 0.0014], [0.0005, DECK - 0.0003]], [false, true]), mat(PAD.x, 0, PAD.z - 0.008), 0x8b897f, [0.42, 0, Kind.Plain]);
	for (const s of [-1, 1]) add(shell(PAD.w / 2 - 0.0006, 0.0145, 0.0024, 3, [[0, DECK - 0.0014], [0.0008, DECK + 0.0004]], [false, true]), mat(PAD.x + s * (PAD.w / 4 + 0.0001), 0, PAD.z + 0.0151), 0x7d7b71, ABS);
	// Behind the keys: speaker slots, power button, three lamps
	for (const s of [-1, 1]) for (let i = 0; i < 11; i++) block(s * (0.095 + i * 0.0046), DECK + 0.0001, -0.074, 0.0019, 0.0004, 0.013, 0x161615, RUBBER);
	add(shell(0.021, 0.0095, 0.0046, 4, [[0, DECK], [0.0006, DECK + 0.0014]], [false, true]), mat(-0.006, 0, -0.074), 0xc4c2b6, ABS);
	for (let i = 0; i < 3; i++) block(0.034 + i * 0.0085, DECK + 0.0002, -0.074, 0.0044, 0.0006, 0.0018, broken ? 0x20281f : [0x6fce7e, 0x6fce7e, 0xc79a3a][i]!, GLOSS);
	// Left side: serial port, monitor port, two jacks, card slot. Right side: disc tray and fan slots.
	const side = (s: number, z: number, y: number, w: number, h: number, color: number, f: Finish, out = 0.0002) => block(s * (W / 2 + out), y, z, 0.0008, h, w, color, f);
	side(-1, -0.078, 0.0002, 0.032, 0.0092, METAL, STEEL, 0.0003); side(-1, -0.078, 0.0002, 0.0265, 0.0066, 0x2d4a78, ABS, 0.0008);
	side(-1, -0.032, 0.0002, 0.03, 0.0092, METAL, STEEL, 0.0003); side(-1, -0.032, 0.0002, 0.0245, 0.0066, BLACK, ABS, 0.0008);
	for (const [z, c] of [[0.0, 0x6d8c5c], [0.014, 0xa5626a]] as const) { add(new THREE.CylinderGeometry(0.0036, 0.0036, 0.001, 14).rotateZ(Math.PI / 2), mat(-W / 2, 0.0002, z), c, ABS); add(new THREE.CylinderGeometry(0.0018, 0.0018, 0.0014, 10).rotateZ(Math.PI / 2), mat(-W / 2, 0.0002, z), BLACK, RUBBER); }
	side(-1, 0.06, -0.0012, 0.054, 0.0052, BLACK, RUBBER);
	side(1, 0.028, 0.0062, 0.128, 0.0005, 0x1d1d1b, RUBBER); side(1, 0.028, -0.0042, 0.128, 0.0005, 0x1d1d1b, RUBBER); for (const z of [-0.036, 0.092]) side(1, z, 0.001, 0.0005, 0.0106, 0x1d1d1b, RUBBER);
	side(1, 0.076, 0.001, 0.0105, 0.0032, 0xbab8ac, ABS, 0.0005); side(1, 0.06, 0.001, 0.0024, 0.0016, 0x4d5b33, GLOSS);
	for (let i = 0; i < 9; i++) side(1, -0.052 - i * 0.0052, 0.0006, 0.0025, 0.0112, 0x141413, RUBBER);
	for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.CylinderGeometry(0.0065, 0.006, sz > 0 ? 0.0066 : 0.0032, 12), mat(sx * 0.15, sz > 0 ? -0.0087 : -0.0104, sz * 0.1), 0x1c1c1b, RUBBER);
	// Latch hook receiver at the front
	block(0, DECK + 0.0001, 0.119, 0.014, 0.0004, 0.0026, 0x1c1c1b, RUBBER);

	// Lid. Built standing: x across, y up from the hinge, the picture looks to +z.
	const lid = broken ? new THREE.Matrix4().makeTranslation(0.004, HINGE.y - 0.001, HINGE.z).multiply(mat(0, 0, 0, 0.05, -1.12, 0.035)) : mat(0, HINGE.y, HINGE.z, 0, HINGE.lean);
	const up = new THREE.Matrix4().makeRotationX(Math.PI / 2), flat = (z: number, y = LID_H / 2 + 0.0045) => lid.clone().multiply(mat(0, y, z)).multiply(up);
	const sill = LAPTOP_SCREEN, sy = HINGE.y0 + sill.h / 2, cy = LID_H / 2 + 0.0045;
	// The skin runs from the back (-y before the turn) to the face
	add(shell(W, LID_H, 0.015, 6, [[0.0045, -0.0066], [0.0012, -0.0054], [0, -0.0026], [0, 0.0036], [0.0008, 0.0048]], [true, false]), flat(0), SHELL, ABS);
	add(plate(W - 0.0016, LID_H - 0.0016, 0.0142, 6, [[0, cy - sy, sill.w - 0.001, sill.h - 0.001, 0.002]]), flat(0.0048), BEZEL, ABS);
	add(well(sill.w - 0.001, sill.h - 0.001, 0.002, 0.0048, 0.0024), flat(0).multiply(mat(0, 0, cy - sy)), 0x2b2c29, ABS);
	// Rubber bumpers, latch, the small lens over the picture, and a blank badge on the back
	for (const s of [-1, 1]) for (const y of [LID_H - 0.004, 0.0125]) add(new THREE.CylinderGeometry(0.0028, 0.003, 0.0012, 10), lid.clone().multiply(mat(s * 0.169, y, 0.0052)).multiply(up), 0x20201f, RUBBER);
	add(box, lid.clone().multiply(mat(0, LID_H - 0.0005, 0.0066, 0, 0, 0, [0.008, 0.0036, 0.0042])), 0x8b897f, ABS);
	add(new THREE.CylinderGeometry(0.0021, 0.0024, 0.0006, 14), lid.clone().multiply(mat(0.02, LID_H - 0.0066, 0.005)).multiply(up), BLACK, GLOSS);
	add(new THREE.CylinderGeometry(0.0009, 0.0009, 0.0008, 8), lid.clone().multiply(mat(0.02, LID_H - 0.0066, 0.0052)).multiply(up), 0x3a4350, GLOSS);
	add(shell(0.05, 0.014, 0.003, 2, [[0, 0], [0.0004, 0.0006]], [false, true]), lid.clone().multiply(mat(0, 0.19, -0.0066)).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2)), 0x8f8d83, STEEL);
	// Hinge barrels: three knuckles on each side, and the cable between them
	for (const s of [-1, 1]) for (const k of [-1, 0, 1]) add(new THREE.CylinderGeometry(0.0062, 0.0062, k ? 0.0135 : 0.021, 14).rotateZ(Math.PI / 2), mat(s * 0.118 + k * 0.0178, HINGE.y + 0.0012, HINGE.z), k ? 0x86847a : 0x6b6a63, k ? ABS : STEEL);
	add(tube([[-0.02, DECK - 0.002, HINGE.z], [-0.006, DECK + 0.004, HINGE.z - 0.001], [0.01, DECK + 0.004, HINGE.z - 0.001], [0.022, DECK - 0.002, HINGE.z]], 0.0022, 8, 6), null, BLACK, RUBBER);

	const g = b.geometry(), p = g.attributes.position!, n = g.attributes.normal!, uv = new Float32Array(p.count * 2);
	// Everything else reads the white corner of the sheet.
	for (let i = 0; i < p.count; i++) { uv[i * 2] = 0.999; uv[i * 2 + 1] = 0.02; }
	for (const i of keys) if (n.getY(i) > 0.5) { uv[i * 2] = (p.getX(i) + KB.x) * sheetScale / SHEET.w; uv[i * 2 + 1] = 1 - ((p.getZ(i) - KB.z0) * sheetScale) / SHEET.h; } else { uv[i * 2] = 0.01; uv[i * 2 + 1] = 1 - 8 / SHEET.h; }
	g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
	g.computeBoundingSphere();
	return { geometry: g, lid: lid.clone().multiply(mat(0, sy, 0.0028)) };
}

export function buildLaptopKit(maps: SurfaceTextures, aniso: number): LaptopKit {
	const a = build(false), w = build(true), legends = legendTexture(aniso), material = craftMaterial(maps);
	material.map = legends;
	const plane = new THREE.PlaneGeometry(LAPTOP_SCREEN.w, LAPTOP_SCREEN.h);
	return {
		material, whole: a.geometry, wreck: w.geometry, plane, screen: { whole: a.lid, wreck: w.lid },
		dispose: () => { for (const d of [legends, material, a.geometry, w.geometry, plane]) d.dispose(); },
	};
}

/** What the screen shows: a job list, or nothing but a broken panel. */
export function drawLaptopScreen(c: CanvasRenderingContext2D, label: string, accent: string, broken: boolean): void {
	const { pxW: w, pxH: h } = LAPTOP_SCREEN;
	c.setTransform(1, 0, 0, 1, 0, 0);
	if (broken) {
		// A crushed liquid-crystal panel: black, with bruises that still hold a little colour, and cracks from the blow.
		const r = seeded(label);
		c.fillStyle = "#050607"; c.fillRect(0, 0, w, h);
		const x = w * span(r, 0.3, 0.7), y = h * span(r, 0.3, 0.7);
		for (let i = 0; i < 7; i++) { const s = c.createRadialGradient(x + span(r, -200, 200), y + span(r, -150, 150), 0, x, y, span(r, 80, 260)); s.addColorStop(0, ["rgba(28,34,60,.5)", "rgba(44,24,52,.45)", "rgba(16,44,44,.5)"][i % 3]!); s.addColorStop(1, "rgba(0,0,0,0)"); c.fillStyle = s; c.fillRect(0, 0, w, h); }
		cracks(c, x, y, Math.hypot(w, h) * 0.7, r, 15);
		return;
	}
	const mono = '"SF Mono", Menlo, Consolas, monospace';
	c.fillStyle = "#04161a"; c.fillRect(0, 0, w, h);
	c.fillStyle = accent; c.fillRect(0, 0, w, 84);
	c.fillStyle = "#04161a"; c.textBaseline = "middle"; c.textAlign = "left"; c.font = `700 40px ${mono}`;
	c.fillText(label.toUpperCase().slice(0, 32), 32, 44, w - 200);
	for (let i = 0; i < 3; i++) c.fillRect(w - 128 + i * 36, 32, 22, 22);
	c.font = `500 36px ${mono}`; c.fillStyle = accent;
	["> running subtask...", "+ analyzing module", "\u2713 assertions green", "\u25ae syncing to lead"].forEach((t, i) => c.fillText(t, 40, 158 + i * 74));
	c.globalAlpha = 0.35; c.lineWidth = 2; c.strokeStyle = accent; c.strokeRect(40, 470, w - 80, 34); c.globalAlpha = 1;
	c.fillRect(46, 476, (w - 92) * 0.62, 22);
	c.globalAlpha = 0.6; c.font = `500 24px ${mono}`; c.fillText("QUOTA 62%", 40, 548); c.textAlign = "right"; c.fillText("PLEASE DO NOT CLOSE THE LID", w - 40, 548); c.globalAlpha = 1;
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
