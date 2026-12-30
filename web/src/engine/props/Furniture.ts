/**
 * The large furniture as it is really built: upholstery with welts and sag, sheet metal with gaps and hinges, card with
 * flutes and tape, and a coat that hangs from one peg. Small hardware and prints stay in RoomStories.ts.
 * Local frames are those of PropPlan: x along the piece, front is +z, origin on the floor.
 */
import * as THREE from "three";
import type { FloorLayout } from "../FloorLayout.ts";
import type { SurfaceTextures } from "../materials/surfaceShader.ts";
import { bell, clamp01, CraftBatch, craftMaterial, type Finish, fold, Kind, piping, sheet, smooth, softBox } from "./Craft.ts";
import { mat, splitByRoom, tube } from "./PropKit.ts";
import { type FurniturePiece, LOBBY_BENCH, LOBBY_TABLE, planFurniture, type Rng, seeded, span } from "./PropPlan.ts";

export type Place = (x: number, y: number, z: number, ry?: number, rx?: number, rz?: number, s?: number | [number, number, number]) => THREE.Matrix4;
/** Nested frame of reference. */
export const placerFrom = (base: THREE.Matrix4): Place => (dx, dy, dz, ry = 0, rx = 0, rz = 0, s = 1) => base.clone().multiply(mat(dx, dy, dz, ry, rx, rz, s));
export const placer = (x: number, y: number, z: number, yaw: number): Place => placerFrom(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));

const HIDE: Finish = [0.4, 0, Kind.Leather], VINYL: Finish = [0.33, 0, Kind.Leather], WOOL: Finish = [0.95, 0, Kind.Wool];
const ENAMEL: Finish = [0.13, 0, Kind.Enamel], CARD: Finish = [0.9, 0, Kind.Card], FLUTES: Finish = [0.95, 0, Kind.Flutes];
const STEEL: Finish = [0.24, 1, Kind.Brushed], CHROME: Finish = [0.14, 1, Kind.Plain], RUBBER: Finish = [0.82, 0, Kind.Plain], TAPE: Finish = [0.22, 0, Kind.Plain];
const C_STEEL = 0xb9bcbc, SATIN: Finish = [0.44, 1, Kind.Plain], C_DARK = 0x24262a;
const cube = new THREE.BoxGeometry(1, 1, 1);
type Build = (b: CraftBatch, p: FurniturePiece, at: Place) => void;

/** Upholstered block with a welt on one face, or on two. */
function pad(b: CraftBatch, m: THREE.Matrix4, w: number, h: number, d: number, r: number, color: number, f: Finish, axis: 0 | 1 | 2, sides: number[], deform: (p: THREE.Vector3) => void, ao: (p: THREE.Vector3) => number, wear?: (p: THREE.Vector3) => number): void {
	const n = [w, h, d].map((L) => Math.max(2, Math.round((L - 2 * r) / 0.022))) as [number, number, number];
	b.add(softBox(w, h, d, r, { n, k: 3, deform, ao, wear }), m, color, f);
	for (const s of sides) b.add(piping(w, h, d, r, axis, s, 0.0052, deform), m, color, [f[0] + 0.05, 0, Kind.Leather, 0.35]);
}

/** Creases that run from the corners of a cushion into its face. */
const gathers = (x: number, z: number, hx: number, hz: number, seed: number) => {
	let c = 0;
	for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
		const dx = hx - sx * x, dz = hz - sz * z, q = Math.hypot(dx, dz), a = Math.atan2(dz, dx);
		c += bell(q - 0.075, 0.065) * fold(a * 11 + seed + sx * 2 + sz);
	}
	return c;
};

const sofa: Build = (b, p, at) => {
	const w = p.hx * 2, d = p.hz * 2, arm = 0.13, seat = (w - arm * 2) / 3, C = 0x4a2622;
	// Rail under the cushions, with the shadow gap that a loose cushion leaves
	b.add(softBox(w - 0.05, 0.12, d - 0.06, 0.018, { n: [16, 1, 6], ao: (q) => 0.5 + 0.5 * smooth(0.07, -0.02, q.y) }), at(0, 0.2, 0), C, HIDE);
	b.add(cube, at(0, 0.262, 0.0, 0, 0, 0, [w - 0.2, 0.02, d - 0.1]), 0x120a09, RUBBER);
	for (let i = 0; i < 3; i++) {
		const x = (i - 1) * seat, sag = [0.016, 0.034, 0.02][i]!, sit = [[0.03, 0.03], [-0.02, 0.02], [-0.04, 0.0]][i]!;
		const sw = seat - 0.008, sh = 0.17, sd = d - 0.2, hx = sw / 2, hz = sd / 2;
		pad(b, at(x, 0.335, 0.085, [0.006, -0.012, 0.01][i]!), sw, sh, sd, 0.034, C, HIDE, 1, [1, -1], (q) => {
			const u = q.x / hx, v = q.z / hz, top = smooth(-0.02, sh / 2, q.y), seatAt = bell(q.x - sit[0]!, 0.17) * bell(q.z - sit[1]!, 0.2);
			q.y += top * (0.026 * (1 - u * u) * (1 - v * v) - sag * 1.9 * seatAt - 0.006 * bell(v - 1, 0.5) * sag * 40 * (1 - u * u));
			q.y += top * (0.0035 * gathers(q.x, q.z, hx, hz, i * 2) + 0.0022 * seatAt * fold(q.x * 90 + q.z * 34 + 3 * Math.sin(q.z * 21 + i)));
			// The front of a used cushion swells over the rail.
			const mid = 1 - (q.y / (sh / 2)) ** 2;
			if (Math.abs(v) > 0.9) q.z += Math.sign(v) * 0.012 * clamp01(mid) * (1 - u ** 4);
			if (Math.abs(u) > 0.9) q.x += Math.sign(u) * 0.003 * clamp01(mid);
		}, (q) => (0.42 + 0.58 * smooth(-hz - 0.01, -hz + 0.12, q.z)) * (0.45 + 0.55 * smooth(0, 0.03, hx - Math.abs(q.x) + (q.z > hz - 0.02 ? 0.012 : 0))) * (0.55 + 0.45 * smooth(-sh / 2, -0.01, q.y)),
		(q) => (q.y > 0 ? 0.75 * bell(q.x - sit[0]!, 0.16) * bell(q.z - 0.08, 0.22) : 0) + 0.3 * bell(q.z - hz, 0.03));
		const bh = 0.43, bd = 0.17, by = bh / 2, dips = [-1, 1].map((s) => [s * seat * 0.22, 0.03] as const);
		pad(b, at(x, 0.605 - (i === 1 ? 0.008 : 0), -d / 2 + 0.135, [0, 0.012, -0.01][i]!, -0.15), sw, bh, bd, 0.04, C, HIDE, 2, [1], (q) => {
			const u = q.x / hx, v = q.y / by, face = smooth(0, bd / 2, q.z);
			q.z += face * (0.03 * (1 - u * u) * (1 - v * v) + 0.003 * gathers(q.x, q.y, hx, by, i * 3 + 1));
			for (const [dx, dy] of dips) {
				const rx = q.x - dx, ry = q.y - dy, l = Math.hypot(rx, ry), a = Math.atan2(ry, rx);
				q.z -= face * (0.026 * Math.exp(-l / 0.035) - 0.0026 * bell(l - 0.055, 0.035) * fold(a * 7 + i + dx * 9));
			}
			// Loose hide gathers above the seat.
			q.z += face * 0.004 * bell(v + 0.72, 0.3) * fold(q.y * 130 + Math.sin(q.x * 15 + i) * 2.4);
			q.y -= smooth(0.3, 1, v) * 0.012 * bell(q.x, 0.2);
		}, (q) => {
			let a = (0.4 + 0.6 * smooth(-by, -by + 0.1, q.y)) * (0.5 + 0.5 * smooth(0, 0.03, hx - Math.abs(q.x) + (q.y > by - 0.03 ? 0.01 : 0)));
			for (const [dx, dy] of dips) a *= 1 - 0.55 * bell(Math.hypot(q.x - dx, q.y - dy), 0.02);
			return a;
		}, (q) => 0.55 * bell(q.y - by, 0.05) + 0.25 * bell(q.x, 0.18) * bell(q.y - 0.08, 0.12));
		for (const [dx, dy] of dips) b.add(softBox(0.022, 0.022, 0.01, 0.0045, { k: 3 }), at(x, 0.605 - (i === 1 ? 0.008 : 0), -d / 2 + 0.135, 0, -0.15).multiply(mat(dx, dy, bd / 2 + 0.008)), 0x351a17, HIDE);
	}
	for (const s of [-1, 1]) {
		const ah = 0.43, ad = d - 0.02;
		pad(b, at(s * (w / 2 - arm / 2), 0.375, 0), arm, ah, ad, 0.036, C, HIDE, 2, [1], (q) => {
			const top = smooth(0.08, ah / 2, q.y);
			q.y -= top * 0.012 * bell(q.z - 0.12, 0.16);
			q.x *= 1 + 0.1 * top;
			q.x += 0.003 * fold(q.y * 60 + q.z * 9) * bell(q.y - 0.02, 0.16) * (Math.abs(q.z) < ad / 2 - 0.03 ? 1 : 0);
			if (q.z > ad / 2 - 0.02) q.z += 0.008 * (1 - (q.y / (ah / 2)) ** 2) * (1 - (q.x / (arm / 2)) ** 2);
		}, (q) => (0.55 + 0.45 * smooth(-ah / 2, -0.05, q.y)) * (q.x * s < -0.03 ? 0.5 + 0.5 * smooth(0.02, 0.12, q.y) : 1), (q) => 0.7 * smooth(0.12, ah / 2, q.y) * bell(q.z - 0.18, 0.22));
	}
	for (const s of [-1, 1]) for (const q of [-1, 1]) {
		b.add(new THREE.CylinderGeometry(0.019, 0.011, 0.14, 20), at(s * (w / 2 - 0.1), 0.077, q * (d / 2 - 0.1), 0, q * -0.08, s * 0.08), 0xa8813c, [0.26, 1, Kind.Plain]);
		b.add(new THREE.CylinderGeometry(0.014, 0.015, 0.008, 18), at(s * (w / 2 - 0.094), 0.004, q * (d / 2 - 0.094)), C_DARK, RUBBER);
	}
	// Somebody sleeps here: a folded blanket and a cushion with a head in it.
	for (let i = 0; i < 4; i++) {
		const bw = 0.4 - i * 0.008, bz = 0.31 - i * 0.006;
		b.add(softBox(bw, 0.024, bz, 0.0115, { n: [14, 1, 12], k: 3, deform: (q) => { q.y += 0.005 * Math.sin(q.x * 17 + i) * Math.cos(q.z * 14 + i * 2) - 0.008 * smooth(0.1, 0.22, Math.abs(q.x)) + (i === 3 ? 0.003 * fold(q.x * 40 + q.z * 22) : 0); q.x += 0.004 * Math.sin(q.z * 23 + i * 2); }, ao: (q) => 0.55 + 0.45 * smooth(-0.012, 0.008, q.y) }), at(seat + 0.02, 0.428 + i * 0.022, 0.08, 0.06 - i * 0.02), i % 2 ? 0x748270 : 0x68755f, WOOL);
	}
	const cu = at(-seat - 0.03, 0.505, 0.01, 0.2, -0.62);
	pad(b, cu, 0.42, 0.15, 0.38, 0.05, 0xa8946a, WOOL, 1, [], (q) => {
		const u = q.x / 0.21, v = q.z / 0.19, e = (1 - u * u) * (1 - v * v);
		q.y = q.y * (0.35 + 0.95 * Math.sqrt(clamp01(e))) - (q.y > 0 ? 0.045 * bell(q.x - 0.03, 0.09) * bell(q.z - 0.02, 0.09) : 0) + 0.0035 * gathers(q.x, q.z, 0.21, 0.19, 1);
		q.x *= 1 - 0.07 * (1 - v * v); q.z *= 1 - 0.07 * (1 - u * u);
	}, (q) => 0.7 + 0.3 * smooth(-0.05, 0.03, q.y));
};

/** Coat on one peg: it has no body in it, so the shoulders fall, the cloth folds deeply and one front hangs lower. */
const COAT: Array<[y: number, w: number, d: number]> = [[1.652, 0.052, 0.05], [1.628, 0.076, 0.056], [1.592, 0.118, 0.064], [1.545, 0.155, 0.072], [1.485, 0.18, 0.08], [1.4, 0.186, 0.088], [1.27, 0.178, 0.092], [1.08, 0.172, 0.1], [0.86, 0.186, 0.114], [0.66, 0.204, 0.13], [0.53, 0.214, 0.14]];
const coatCurve = new THREE.CatmullRomCurve3(COAT.map(([y, w, d]) => new THREE.Vector3(w, y, d)));
const coatFold = (a: number, v: number) => 0.66 * fold(a * 7 + 0.4 + 0.6 * Math.sin(v * 4)) + 0.34 * fold(a * 13 - 1.2 + v * 1.4);
const coatPoint = (u: number, v: number, out: THREE.Vector3) => {
	coatCurve.getPoint(v, out);
	const w = out.x, d = out.z, gap = 0.5 * (1 - smooth(0, 0.34, v)) - 0.1 * smooth(0.25, 0.4, v) + 0.32 * smooth(0.55, 1, v) ** 2;
	const a = Math.PI / 2 + gap + u * (Math.PI * 2 - 2 * gap), c = Math.cos(a), s = Math.sin(a), m = smooth(0.3, 1, v);
	const f = coatFold(a, v), k = 1 + m * 0.2 * f + (1 - m) * 0.03 * Math.sin(a * 9 + v * 40);
	const over = 0.014 * smooth(0.95, 0.985, u) * smooth(0.25, 0.4, v);
	out.x = Math.sign(c) * Math.abs(c) ** 0.84 * w * k + 0.014 * Math.sin(v * 5) * v;
	out.z = (Math.sign(s) * Math.abs(s) ** 0.9 * d + 0.034 * f * m * Math.sign(s)) * k + over;
	// The loop holds the back of the neck; the front and the lower corner drop away from it.
	out.y += -0.03 * smooth(-0.2, 1, s) * (1 - v) - 0.022 * v * smooth(0.5, 1, u) + 0.008 * v * Math.sin(a * 3);
	return out;
};
const coatShade = (u: number, v: number) => {
	const a = Math.PI / 2 + u * Math.PI * 2, m = smooth(0.25, 0.85, v);
	return 1 - m * 0.8 * (1 - smooth(-1, 0.3, coatFold(a, v))) - 0.35 * bell(Math.abs(Math.cos(a)) - 1, 0.25) * bell(v - 0.42, 0.25);
};

const coatStand: Build = (b, _p, at) => {
	// The peg at 0.3 + 270 degrees carries it.
	const px = Math.cos(-0.3 - Math.PI * 1.5), pz = Math.sin(-0.3 - Math.PI * 1.5);
	const coat = placerFrom(at(px * 0.178, 0, pz * 0.178, Math.atan2(px, pz))), C = 0x5c5144, DARK = 0x4d4338, LINING = 0x2c2320;
	const out = (q: THREE.Vector3) => new THREE.Vector3(q.x, 0, q.z * 2);
	const put = (s: ReturnType<typeof sheet>, m: THREE.Matrix4, c: number, inner: number) => b.add(s.outer, m, c, WOOL).add(s.inner, m, inner, inner === LINING ? [0.5, 0, Kind.Plain] : WOOL).add(s.rim, m, c, WOOL);
	put(sheet(coatPoint, 220, 64, 0.0045, out, coatShade), coat(0, 0, 0), C, LINING);
	/** Cloth that lies on the coat: lapels, flaps, tabs. */
	const q = new THREE.Vector3(), q1 = new THREE.Vector3(), q2 = new THREE.Vector3();
	const onCoat = (u: number, v: number, lift: number, o: THREE.Vector3) => {
		coatPoint(clamp01(u), clamp01(v), q); coatPoint(clamp01(u + 0.004), clamp01(v), q1); coatPoint(clamp01(u), clamp01(v + 0.004), q2);
		q1.sub(q); q2.sub(q); if (u > 0.995) coatPoint(u - 0.004, v, q1).sub(q).negate();
		o.crossVectors(q2, q1).normalize(); if (o.z * q.z + o.x * q.x < 0) o.negate();
		return o.multiplyScalar(lift).add(q);
	};
	for (const s of [0, 1]) {
		const U = (x: number) => (s ? 1 - x : x);
		// Lapel: widest at the notch, rolled over at the front edge
		put(sheet((x, y, o) => {
			const wide = 0.115 * (1 - y) ** 0.75 * (y < 0.2 ? 0.72 + y * 1.4 : 1) + 0.004;
			onCoat(U(x * wide + 0.002), 0.075 + y * 0.36, 0.006 + 0.012 * Math.sin(x * Math.PI * 0.8) * (1 - y * 0.6), o);
		}, 10, 28, 0.004, out, (x) => 1 - 0.25 * x), coat(0, 0, 0), DARK, DARK);
		// Pocket flap
		put(sheet((x, y, o) => onCoat(U(0.1 + x * 0.115), 0.585 + y * 0.052 + x * 0.004, 0.013 + 0.007 * y, o), 24, 5, 0.0035, out, (_x, y) => 0.7 + 0.3 * y), coat(0, 0, 0), DARK, DARK);
		for (let i = 0; i < 3; i++) {
			onCoat(U(s ? 0.022 : 0.05), 0.46 + i * 0.115, 0.007, q2);
			const o = q2.clone();
			b.add(new THREE.CylinderGeometry(0.0125, 0.0115, 0.005, 20).rotateX(Math.PI / 2), coat(o.x, o.y, o.z + 0.002), 0x2a1d13, [0.3, 0, Kind.Plain, 0]);
		}
		// Sleeve: empty, so it is flat, and it breaks at the elbow
		const sg = s ? 1 : -1, len = 0.62, path = new THREE.CatmullRomCurve3(([[0.075, 1.5, -0.012], [0.135, 1.485, -0.004], [0.18, 1.4, 0.004], [0.192, 1.25, 0.012], [0.2, 1.1, 0.028], [0.206, 0.97, 0.046], [0.206, 1.5 - len, 0.062]] as const).map(([x, y, z]) => new THREE.Vector3(sg * x, y + (s ? -0.012 : 0), z)));
		const c = new THREE.Vector3(), sleeve = (u: number, v: number, o: THREE.Vector3) => {
			path.getPoint(v, c);
			const t = u * Math.PI * 2, el = bell(v - 0.52, 0.13), low = bell(v - 0.9, 0.12);
			const f = 1 + 0.2 * smooth(0.1, 0.5, v) * fold(t * 4 + 1 + s + v * 2.5) + (0.15 * el + 0.05 * low) * fold(v * 58 + Math.sin(t + s) * 3.6);
			const g = smooth(0, 0.16, v);
			o.set(c.x + Math.cos(t) * (0.022 + 0.018 * g) * f, c.y + 0.012 * Math.sin(t) * (1 - g), c.z + Math.sin(t) * (0.02 + 0.043 * g - 0.008 * v) * f);
			if (v > 0.88) { o.x += (o.x - c.x) * 0.09; o.z += (o.z - c.z) * 0.09; }
		};
		const sOut = (p: THREE.Vector3) => { let near = 0, best = 9; for (let i = 0; i <= 12; i++) { path.getPoint(i / 12, c); const l = c.distanceToSquared(p); if (l < best) { best = l; near = i / 12; } } path.getPoint(near, c); return p.clone().sub(c); };
		put(sheet(sleeve, 48, 84, 0.004, sOut, (u, v) => {
			const t = u * Math.PI * 2;
			return (1 - 0.5 * smooth(0.1, 0.5, v) * (1 - smooth(-1, 0.1, fold(t * 4 + 1 + s + v * 2.5)))) * (1 - 0.5 * bell(v - 0.52, 0.14) * (1 - smooth(-1, 0, fold(v * 58 + Math.sin(t + s) * 3.6)))) * (Math.cos(t) * sg < -0.2 ? 0.55 : 1) * (v > 0.865 && v < 0.885 ? 0.45 : 1);
		}), coat(0, 0, 0), C, LINING);
	}
	// Collar: pulled up at the back by the loop, it falls open at the front
	put(sheet((u, v, o) => {
		const a = Math.PI / 2 + 0.62 + u * (Math.PI * 2 - 1.24), back = smooth(0.4, -1, Math.sin(a)), over = smooth(0.35, 0.6, v), y0 = 1.625 - 0.028 * (1 - back);
		const r = v < 0.45 ? 0.002 + 0.004 * v : 0.004 + 0.052 * (v - 0.45) * (1 + 0.5 * (1 - back)) + 0.01 * over;
		o.set(Math.cos(a) * (0.066 + r * 1.35), y0 + (v < 0.45 ? v * 0.1 : 0.045 - (v - 0.45) * (0.13 + 0.03 * (1 - back))) + 0.012 * back, Math.sin(a) * (0.056 + r) - 0.004);
	}, 60, 16, 0.004, out, (_u, v) => 0.6 + 0.4 * smooth(0.3, 0.7, v)), coat(0, 0, 0), DARK, DARK);
	b.add(tube([[-0.018, 1.632, -0.052], [-0.014, 1.672, -0.066], [0.014, 1.672, -0.066], [0.018, 1.632, -0.052]], 0.0022, 16, 6), coat(0, 0, 0), C_DARK, RUBBER);
};

/** Pressed sheet with a slow bow and one or two small dents, so that the lamps bend in it. */
const pressed = (seed: number, hx: number, hy: number, front: number, bow = 0.0016) => (q: THREE.Vector3) => {
	const f = smooth(front - 0.03, front - 0.004, q.z);
	if (!f) return;
	const u = q.x / hx, v = q.y / hy;
	q.z -= f * (bow * (0.6 * u * u + 0.4 * v * v) + 0.0004 * Math.sin(q.x * 13 + seed) * Math.sin(q.y * 9 + seed * 2) + 0.0014 * bell(Math.hypot(q.x - 0.13 * hx - 0.05, q.y + 0.4 * hy), 0.035));
};

const fridge: Build = (b, p, at) => {
	const w = p.hx * 2, d = p.hz * 2, G = 0x676d38, split = p.h * 0.72;
	// Cabinet: a folded wrapper with a seam at the back edge, and a top that is a separate pressing
	b.add(softBox(w - 0.012, p.h - 0.075, d - 0.1, 0.022, { n: [8, 20, 8], deform: (q) => { if (Math.abs(q.x) > w / 2 - 0.03) q.x -= Math.sign(q.x) * 0.0022 * bell(q.y / p.h, 0.4) * bell(q.z, 0.2); }, ao: (q) => (0.6 + 0.4 * smooth(-p.h / 2 + 0.03, -p.h / 2 + 0.22, q.y)) }), at(0, p.h / 2 + 0.0375, -0.045), G, ENAMEL);
	for (const s of [-1, 1]) b.add(cube, at(s * (w / 2 - 0.0058), p.h / 2 + 0.02, -d / 2 + 0.05, 0, 0, 0, [0.0012, p.h - 0.16, 0.003]), 0x1b1d12, RUBBER);
	b.add(cube, at(0, 0.05, -0.02, 0, 0, 0, [w - 0.08, 0.09, d - 0.12]), C_DARK, RUBBER);
	// Kick plate: folded sheet with louvres, on two feet
	b.add(softBox(w - 0.05, 0.072, 0.012, 0.003, { n: [4, 1, 1], ao: (q) => 0.6 + 0.4 * smooth(-0.036, 0.03, q.y) }), at(0, 0.052, d / 2 - 0.055), 0x4b4d48, [0.34, 0.6, Kind.Brushed]);
	for (let i = 0; i < 4; i++) for (const s of [-1, 0, 1]) b.add(softBox(0.17, 0.005, 0.006, 0.0018), at(s * 0.2, 0.033 + i * 0.0125, d / 2 - 0.049, 0, 0.5), 0x0e0f0f, RUBBER);
	for (const s of [-1, 1]) b.add(new THREE.CylinderGeometry(0.017, 0.02, 0.016, 18), at(s * (w / 2 - 0.07), 0.008, d / 2 - 0.09), C_DARK, RUBBER).add(new THREE.CylinderGeometry(0.017, 0.02, 0.016, 18), at(s * (w / 2 - 0.07), 0.008, -d / 2 + 0.09), C_DARK, RUBBER);
	for (const [y0, y1] of [[0.098, split - 0.005], [split + 0.005, p.h - 0.002]] as const) {
		const h = y1 - y0, y = (y0 + y1) / 2, low = y0 < 0.2, dd = 0.062, len = low ? 0.42 : 0.2, hy = low ? y1 - 0.05 - len / 2 : y0 + 0.05 + len / 2, hx = -w / 2 + 0.06;
		// Magnetic gasket in two folds, set back from the door edge
		b.add(softBox(w - 0.028, h - 0.02, 0.018, 0.007), at(0, y, d / 2 - dd - 0.012), 0x15160f, RUBBER);
		b.add(softBox(w - 0.02, h - 0.012, 0.006, 0.0028), at(0, y, d / 2 - dd - 0.006), 0x8d8c78, RUBBER);
		b.add(softBox(w, h, dd, 0.02, { n: [22, low ? 34 : 14, 1], k: 5, deform: pressed(low ? 1 : 4, w / 2, h / 2, dd / 2), ao: (q) => 0.45 + 0.55 * smooth(-dd / 2, -dd / 2 + 0.03, q.z), wear: (q) => 0.95 * bell(q.x - hx - 0.045, 0.045) * bell((q.y + y - hy) / (len * 0.6), 0.8) }), at(0, y, d / 2 - dd / 2), G, ENAMEL);
		// Cast handle: a bowed bar on two feet
		const z = d / 2, L = len / 2;
		b.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[0, L, 0], [0, L - 0.012, 0.024], [0, L - 0.05, 0.036], [0, 0, 0.041], [0, -L + 0.05, 0.036], [0, -L + 0.012, 0.024], [0, -L, 0]].map((v) => new THREE.Vector3(...(v as [number, number, number])))), 56, 0.0085, 14).scale(1.45, 1, 1), at(hx, hy, z), 0xc4c6c4, CHROME);
		for (const s of [-1, 1]) b.add(softBox(0.036, 0.034, 0.007, 0.0032, { k: 3 }), at(hx, hy + s * L, z + 0.002), 0xc4c6c4, SATIN);
		// Hinge: leaf on the cabinet, knuckle in the gap
		for (const top of low ? [false, true] : [true]) {
			const yy = top ? y1 + 0.0035 : y0 - 0.006;
			b.add(softBox(0.075, 0.006, 0.085, 0.0025), at(w / 2 - 0.05, yy, d / 2 - 0.052), 0x8f9491, STEEL).add(new THREE.CylinderGeometry(0.0095, 0.0095, 0.014, 18), at(w / 2 - 0.028, yy + (top && !low ? 0.004 : 0), d / 2 - 0.026), 0x8f9491, STEEL);
		}
	}
	b.add(softBox(w - 0.05, 0.011, 0.005, 0.002), at(0, split + 0.032, d / 2 + 0.0008), 0xc4c6c4, SATIN);
	b.add(softBox(0.13, 0.024, 0.006, 0.0026), at(w / 2 - 0.13, p.h - 0.075, d / 2 + 0.002), 0xc4c6c4, STEEL);
};

const vending: Build = (b, p, at) => {
	const w = p.hx * 2, d = p.hz * 2, C = 0x7d7156, F = d / 2, wx = -0.1, ww = w * 0.72, s = (p.h * 0.7) / 640, y0 = p.h * 0.21, y1 = y0 + 548 * s, top = p.h - 0.012, DEEP = 0.17, back = d - DEEP - 0.008, zb = -d / 2 + back / 2;
	const H = p.h - 0.075, yc = 0.075 + H / 2;
	// Cabinet: folded sheet that bows between its frames
	b.add(softBox(w, H, back, 0.012, { n: [10, 30, 16], k: 3, deform: (q) => {
		if (Math.abs(q.x) < w / 2 - 0.004) return;
		const u = q.z / (back / 2), v = q.y / (H / 2);
		q.x -= Math.sign(q.x) * (0.003 * (1 - u * u) * (1 - v * v) + 0.0006 * Math.sin(q.z * 16 + 1) * Math.sin(q.y * 8) + 0.002 * bell(Math.hypot(q.z - 0.1, q.y + 0.52), 0.04));
	}, ao: (q) => 0.5 + 0.5 * smooth(-H / 2, -H / 2 + 0.25, q.y), wear: (q) => 0.25 * bell(q.y + H / 2, 0.06) }), at(0, yc, zb), C, ENAMEL);
	b.add(cube, at(0, p.h / 2 + 0.03, F - DEEP - 0.004, 0, 0, 0, [w - 0.03, H - 0.03, 0.01]), 0x0e0f0f, RUBBER);
	for (const q of [-1, 1]) {
		const X = q * (w / 2);
		// Panel screws, a band between two bright trims, a cooling grille low at the back, and the hinge of the door
		for (const y of [0.13, 0.62, 1.32, p.h - 0.07]) for (const z of [zb - back / 2 + 0.03, zb + back / 2 - 0.03]) b.add(new THREE.CylinderGeometry(0.0052, 0.0062, 0.0026, 14).rotateZ(-q * Math.PI / 2), at(X + q * 0.0008, y, z), 0x9da3a0, STEEL).add(cube, at(X + q * 0.0022, y, z, 0, y * 9, 0, [0.0006, 0.0012, 0.009]), 0x121212, RUBBER);
		b.add(softBox(0.005, 0.235, back - 0.03, 0.0018, { n: [1, 4, 8] }), at(X, p.h * 0.56, zb), 0x4b2d1b, [0.24, 0, Kind.Enamel]);
		for (const e of [-1, 1]) b.add(softBox(0.008, 0.009, back - 0.03, 0.003), at(X, p.h * 0.56 + e * 0.122, zb), 0xc4c6c4, STEEL);
		for (let i = 0; i < 9; i++) b.add(softBox(0.006, 0.0065, 0.26, 0.0022), at(X + q * 0.0005, 0.2 + i * 0.018, zb - 0.06, 0, 0, q * 0.5), 0x5d543f, ENAMEL).add(cube, at(X - q * 0.0012, 0.191 + i * 0.018, zb - 0.06, 0, 0, 0, [0.0036, 0.007, 0.258]), 0x0c0c0b, RUBBER);
		for (const y of [0.34, p.h - 0.28]) b.add(new THREE.CylinderGeometry(0.008, 0.008, 0.09, 16), at(X + q * 0.002, y, F - DEEP - 0.004), 0x9da3a0, STEEL);
		for (const z of [-1, 1]) b.add(new THREE.CylinderGeometry(0.02, 0.024, 0.03, 20), at(q * (w / 2 - 0.07), 0.015, z * (d / 2 - 0.09)), 0x55595a, STEEL).add(new THREE.CylinderGeometry(0.007, 0.007, 0.05, 12), at(q * (w / 2 - 0.07), 0.05, z * (d / 2 - 0.09)), 0x9da3a0, STEEL);
	}
	b.add(cube, at(0, 0.055, -0.01, 0, 0, 0, [w - 0.07, 0.05, d - 0.09]), 0x131414, RUBBER);
	// Door: a deep frame round the window, hung 8 mm in front of the cabinet
	const left = wx - ww / 2, right = wx + ww / 2, zc = F - DEEP / 2;
	([[-w / 2, left, 0.075, top], [right, w / 2, 0.075, top], [left - 0.01, right + 0.01, 0.075, y0], [left - 0.01, right + 0.01, y1, top]] as const).forEach(([x0, x1, a, c], i) => b.add(softBox(x1 - x0, c - a, DEEP, 0.012, { n: [i > 1 ? 14 : 3, i > 1 ? 6 : 24, 2], k: 3, deform: pressed(i * 2 + 1, (x1 - x0) / 2, (c - a) / 2, DEEP / 2, 0.0007), ao: (q) => (0.5 + 0.5 * smooth(-DEEP / 2, -DEEP / 2 + 0.025, q.z)), wear: (q) => 0 }), at((x0 + x1) / 2, (a + c) / 2, zc - (i > 1 ? 0.003 : 0)), 0xb0aea6, [0.31, 1, Kind.Brushed]));
	b.add(softBox(ww + 0.03, 92 * s + 0.024, 0.034, 0.008, { k: 3 }), at(wx, y1 + 46 * s + 0.008, F + 0.004), 0x4b2d1b, ENAMEL);
	// Tubular lock
	b.add(new THREE.CylinderGeometry(0.013, 0.014, 0.012, 24).rotateX(Math.PI / 2), at(w / 2 - 0.045, p.h * 0.4, F + 0.005), 0xc4c6c4, CHROME).add(new THREE.CylinderGeometry(0.006, 0.006, 0.0008, 16).rotateX(Math.PI / 2), at(w / 2 - 0.045, p.h * 0.4, F + 0.0112), 0x111111, RUBBER);
};

export interface CartonSpec { m: THREE.Matrix4; w: number; h: number; d: number; open: boolean; label: string; seed: string }
/** Cartons of a piece, with their labels (which RoomStories prints). */
export function cartonsOf(p: FurniturePiece): CartonSpec[] {
	const at = placer(p.x, 0, p.z, p.yaw), id = `${p.room}/${p.kind}/`;
	if (p.kind === "archive") return [
		{ m: at(-p.hx + 0.2, 0, 0), w: 0.38, h: 0.26, d: p.hz * 2 - 0.03, open: false, label: "UNREAD 1974", seed: `${id}0` },
		{ m: at(-p.hx + 0.212, 0.264, 0, 0.07), w: 0.38, h: 0.26, d: p.hz * 2 - 0.03, open: true, label: "UNREAD 1975", seed: `${id}1` },
		{ m: at(p.hx - 0.2, 0, 0.02, -0.05), w: 0.38, h: 0.26, d: p.hz * 2 - 0.05, open: false, label: "UNREAD (URGENT)", seed: `${id}2` },
	];
	if (p.kind === "moving") return [
		{ m: at(-0.42, 0, 0, 0.04), w: 0.5, h: 0.36, d: 0.42, open: false, label: "THIS ROOM > THIS ROOM", seed: `${id}0` },
		{ m: at(-0.4, 0.364, 0.01, -0.09), w: 0.46, h: 0.33, d: 0.4, open: false, label: "FRAGILE-ISH", seed: `${id}1` },
		{ m: at(-0.43, 0.698, 0, 0.12), w: 0.36, h: 0.24, d: 0.3, open: false, label: "BOX OF BOXES", seed: `${id}2` },
		{ m: at(0.16, 0, 0.02, -0.05), w: 0.5, h: 0.36, d: 0.42, open: true, label: "THIS ROOM > THIS ROOM", seed: `${id}3` },
	];
	return [];
}

const INK = 0x2b241c;
function marks(b: CraftBatch, m: Place, kind: number, s: number): void {
	const ink = (pts: Array<[number, number]>) => b.add(new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x * s, y * s)))), m(0, 0, 0), INK, [0.8, 0, Kind.Card, -0.5]);
	if (kind === 0) for (const x of [-0.032, 0.032]) ink([[x - 0.007, -0.03], [x + 0.007, -0.03], [x + 0.007, 0.012], [x + 0.022, 0.012], [x, 0.042], [x - 0.022, 0.012], [x - 0.007, 0.012]]);
	if (kind === 0) ink([[-0.06, -0.045], [0.06, -0.045], [0.06, -0.038], [-0.06, -0.038]]);
	if (kind === 1) { // glass
		ink([[-0.022, 0.045], [0.022, 0.045], [0.018, 0.012], [0.004, -0.002], [0.004, -0.032], [0.02, -0.038], [0.02, -0.044], [-0.02, -0.044], [-0.02, -0.038], [-0.004, -0.032], [-0.004, -0.002], [-0.018, 0.012]]);
	}
	if (kind === 2) for (let i = 0; i < 4; i++) ink([[-0.05, 0.03 - i * 0.019], [0.05 - (i % 2) * 0.024, 0.03 - i * 0.019], [0.05 - (i % 2) * 0.024, 0.024 - i * 0.019], [-0.05, 0.024 - i * 0.019]]);
}

function carton(b: CraftBatch, c: CartonSpec, index: number): void {
	const { w, h, d } = c, at = placerFrom(c.m), r: Rng = seeded(c.seed), hue = [0x8f6b41, 0x9c7850, 0x86643d, 0x967046][index % 4]!, T = 0.0045;
	const hurt = [r() < 0.5 ? -1 : 1, r() < 0.7 ? 1 : -1] as const, deep = span(r, 0.022, 0.042), low = [r() < 0.5 ? -1 : 1, 1] as const;
	const crush = (q: THREE.Vector3) => {
		const y = q.y;
		for (const [cx, cy, cz, k] of [[hurt[0], h, hurt[1], deep], [low[0], 0, low[1], 0.01]] as const) {
			const l = Math.hypot(q.x - (cx * w) / 2, y - cy, q.z - (cz * d) / 2), f = Math.exp(-l / 0.03) * k * (1 + 0.25 * Math.sin(l * 330));
			q.x -= cx * f; q.z -= cz * f; q.y -= (cy ? 1 : -0.3) * f * 0.8;
		}
	};
	const base = (q: THREE.Vector3) => 0.55 + 0.45 * smooth(-h / 2, -h / 2 + 0.07, q.y);
	const lid = (m: THREE.Matrix4, len: number, wide: number, lift: number, curl: number) => { // hinge on x = 0, runs to +x
		const s = sheet((u, v, o) => { o.set(u * len, lift * u + curl * u * u + 0.002 * Math.sin(v * 9 + index) * u, (v - 0.5) * wide * (1 - 0.012 * u)); }, 10, 14, T, () => new THREE.Vector3(0, 1, 0), (u) => 0.72 + 0.28 * smooth(0, 0.08, u));
		b.add(s.outer, m, hue, CARD).add(s.inner, m, hue, CARD).add(s.rim, m, hue, FLUTES);
	};
	if (!c.open) {
		const swell = span(r, 0.002, 0.005);
		b.add(softBox(w, h - T, d, 0.0035, { n: [18, 14, 18], k: 2, ao: base, deform: (q) => {
			const u = q.x / (w / 2), v = q.y / (h / 2), z = q.z / (d / 2);
			if (Math.abs(u) > 0.98) q.x += Math.sign(u) * swell * (1 - v * v) * (1 - z * z);
			if (v > 0.98) q.y -= 0.004 * (1 - u * u) * (1 - z * z);
			q.y += h / 2; crush(q); q.y -= h / 2;
		} }), at(0, (h - T) / 2, 0), hue, CARD);
		const gap = span(r, 0.0015, 0.004);
		for (const s of [-1, 1]) lid(at((s * w) / 2, h, 0, s > 0 ? Math.PI : 0), w / 2 - gap, d - 0.002, s > 0 ? 0.001 : span(r, -0.001, 0.004), -0.002);
		b.add(cube, at(0, h - T / 2, 0, 0, 0, 0, [gap * 2.4, 0.0008, d - 0.01]), 0x17110b, RUBBER);
		// Tape over the joint: it turns down over both ends, has a torn end, and lifts in small wrinkles
		const down = 0.05, L = d + down * 2, off = span(r, -0.006, 0.006), tw = 0.048, run = (u: number, v: number, o: THREE.Vector3) => {
			const q = v * L - down + (v < 0.01 || v > 0.99 ? 0.004 * Math.sin(u * 23 + index) : 0), wr = 0.0005 * Math.max(0, Math.sin(q * 90 + u * 7)) + 0.0003 * Math.sin(u * 30);
			if (q < 0) o.set((u - 0.5) * tw, q, -d / 2 - 0.0022 - wr); else if (q > d) o.set((u - 0.5) * tw, d - q, d / 2 + 0.0022 + wr); else o.set((u - 0.5) * tw, 0.0052 + wr - 0.0024 * bell(q, 0.01) - 0.0024 * bell(q - d, 0.01), q - d / 2);
		};
		const t = sheet(run, 8, 90, 0.0002, (q) => new THREE.Vector3(0, q.y > 0 ? 1 : 0, q.y > 0 ? 0 : Math.sign(q.z)));
		b.add(t.outer, at(off, h, 0), [0x8a6a35, 0x7a5b2e, 0x94753f][index % 3]!, TAPE);
		// The glued joint of the blank, down one corner
		b.add(softBox(0.034, h - 0.012, 0.0032, 0.0012, { n: [1, 6, 1] }), at(-w / 2 + 0.022, h / 2 - 0.002, -d / 2 - 0.0012), hue, CARD);
	} else {
		b.add(cube, at(0, 0.004, 0, 0, 0, 0, [w - 0.004, 0.006, d - 0.004]), hue, CARD);
		for (const s of [-1, 1]) for (const side of [0, 1]) {
			const len = side ? d : w, reach = side ? w / 2 : d / 2, bow = span(r, 0.003, 0.009);
			const wall = sheet((u, v, o) => {
				const x = (u - 0.5) * len, out = reach + bow * Math.sin(u * Math.PI) * smooth(0, 1, v);
				if (side) o.set(s * out, v * h, x); else o.set(x, v * h, s * Math.min(out, reach + 0.003));
				crush(o);
			}, 18, 12, T, (q) => (side ? new THREE.Vector3(q.x, 0, 0) : new THREE.Vector3(0, 0, q.z)), (_u, v) => 0.55 + 0.45 * smooth(0, 0.25, v));
			b.add(wall.outer, at(0, 0, 0), hue, CARD).add(wall.inner, at(0, 0, 0), new THREE.Color(hue).multiplyScalar(0.6).getHex(), CARD).add(wall.rim, at(0, 0, 0), hue, FLUTES);
			// Flaps: each one was bent back by a different hand. The front one is torn off.
			if (!side && s > 0) continue;
			const bend = side ? span(r, 0.25, 0.9) : span(r, -0.5, -0.1), m = side ? at(s * (w / 2 + 0.003), h, 0, s > 0 ? 0 : Math.PI, 0, 0) : at(0, h, -d / 2 - 0.002, Math.PI / 2);
			lid(m.multiply(mat(0, 0, 0, 0, 0, -bend)), side ? w * 0.36 : d * 0.4, len - 0.004, 0, span(r, -0.02, 0.012));
		}
	}
	marks(b, placerFrom(at(w * 0.3, h * 0.24, d / 2 + (c.open ? 0.0042 : 0.0012))), index % 3, 0.8);
	const side = placerFrom(at(-w / 2 - 0.0062, h * 0.5, 0, -Math.PI / 2));
	marks(b, side, (index + 1) % 3, 1.25);
	// Hand hole
	if (h > 0.25) b.add(softBox(0.085, 0.026, 0.0012, 0.0005), at(w / 2 + 0.0055, h * 0.7, 0, Math.PI / 2), 0x120d08, RUBBER);
}
const cartons: Build = (b, p) => cartonsOf(p).forEach((c, i) => carton(b, c, i + (p.kind === "moving" ? 1 : 0)));

/** Lobby bench: three vinyl seats on a steel frame. Local x runs along the bench, the back is at -z. */
function bench(b: CraftBatch): void {
	const L = LOBBY_BENCH, at = placer(L.x, 0, L.z, -Math.PI / 2), C = 0x1f4335, top = L.seatY;
	for (let i = 0; i < 3; i++) {
		const x = (i - 1) * 0.572, used = i === 1 ? 1 : 0.45, sw = 0.564, sh = 0.112, sd = 0.56, hx = sw / 2, hz = sd / 2;
		pad(b, at(x, top - 0.062, 0.012, [0.004, -0.007, 0.003][i]!), sw, sh, sd, 0.03, C, VINYL, 1, [1, -1], (q) => {
			const u = q.x / hx, v = q.z / hz, up = smooth(-0.01, sh / 2, q.y), sit = bell(q.x, 0.16) * bell(q.z - 0.02, 0.17);
			q.y += up * (0.016 * (1 - u * u) * (1 - v * v) - 0.036 * used * sit + 0.0028 * gathers(q.x, q.z, hx, hz, i) + 0.0014 * sit * used * fold(q.x * 85 + q.z * 40 + i));
			if (Math.abs(v) > 0.9) q.z += Math.sign(v) * 0.007 * clamp01(1 - (q.y / (sh / 2)) ** 2) * (1 - u ** 4);
		}, (q) => (0.45 + 0.55 * smooth(-hz, -hz + 0.1, q.z)) * (0.5 + 0.5 * smooth(0, 0.025, hx - Math.abs(q.x) + (q.z > hz - 0.02 ? 0.01 : 0))) * (0.45 + 0.55 * smooth(-sh / 2, 0, q.y)),
		(q) => (q.y > 0 ? 0.6 * used * bell(q.x, 0.14) * bell(q.z - 0.1, 0.18) : 0) + (i === 1 ? 0.4 : 0.1) * bell(q.z - hz, 0.03));
		const bh = 0.4, bd = 0.095, dips = [-1, 1].map((s) => [s * 0.12, 0.0] as const), m = at(x, top + 0.2, -0.265, [0, -0.008, 0.006][i]!, -0.1);
		pad(b, m, sw, bh, bd, 0.028, C, VINYL, 2, [1, -1], (q) => {
			const u = q.x / hx, v = q.y / (bh / 2), f = smooth(0, bd / 2, q.z);
			q.z += f * (0.016 * (1 - u * u) * (1 - v * v) + 0.0024 * gathers(q.x, q.y, hx, bh / 2, i + 2));
			for (const [dx, dy] of dips) { const l = Math.hypot(q.x - dx, q.y - dy); q.z -= f * (0.017 * Math.exp(-l / 0.03) - 0.002 * bell(l - 0.045, 0.03) * fold(Math.atan2(q.y - dy, q.x - dx) * 7 + i)); }
		}, (q) => { let a = (0.42 + 0.58 * smooth(-bh / 2, -bh / 2 + 0.09, q.y)) * (0.5 + 0.5 * smooth(0, 0.025, hx - Math.abs(q.x) + (q.y > bh / 2 - 0.02 ? 0.01 : 0))); for (const [dx, dy] of dips) a *= 1 - 0.5 * bell(Math.hypot(q.x - dx, q.y - dy), 0.018); return a; }, (q) => 0.4 * bell(q.y - bh / 2, 0.04));
		for (const [dx, dy] of dips) b.add(softBox(0.02, 0.02, 0.009, 0.004, { k: 3 }), m.clone().multiply(mat(dx, dy, bd / 2 + 0.002)), C, VINYL);
	}
	// Frame: rectangular tube with radiused corners, welded; glides on the floor
	const bar = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => b.add(softBox(sx, sy, sz, 0.0045, { k: 2, ao: (q, n) => (n.y < -0.5 ? 0.6 : 1) * (y > 0.25 ? 1 : 0.6 + 0.4 * smooth(-sy / 2, -sy / 2 + 0.08, q.y)) }), at(x, y, z), C_STEEL, STEEL);
	for (const s of [-1, 1]) {
		bar(s * 0.8, 0.302, 0, 0.034, 0.034, 0.58);
		for (const q of [-1, 1]) {
			bar(s * 0.8, 0.156, q * 0.27, 0.034, 0.284, 0.034);
			b.add(new THREE.CylinderGeometry(0.02, 0.023, 0.014, 20), at(s * 0.8, 0.007, q * 0.27), C_DARK, RUBBER);
			b.add(softBox(0.046, 0.005, 0.046, 0.002), at(s * 0.8, 0.3175, q * 0.27), C_STEEL, STEEL);
		}
		bar(s * 0.8, 0.09, 0, 0.022, 0.022, 0.51);
		// Flat bar that carries the backs
		b.add(softBox(0.04, 0.42, 0.006, 0.002), at(s * 0.8, top + 0.06, -0.316, 0, -0.1), C_STEEL, STEEL);
	}
	for (const z of [-0.19, 0.19]) bar(0, 0.302, z, 1.6, 0.034, 0.022);
	// Side table: the same tube, with a rail under the walnut top (RoomStories.ts)
	const T = LOBBY_TABLE, t = placer(T.x, 0, T.z, 0), H = T.topY - 0.028, leg = 0.215;
	const tube4 = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => b.add(softBox(sx, sy, sz, 0.0035, { k: 2, ao: (q) => (y > 0.3 ? 0.7 : 0.6 + 0.4 * smooth(-sy / 2, -sy / 2 + 0.08, q.y)) }), t(x, y, z), C_STEEL, STEEL);
	for (const s of [-1, 1]) {
		for (const q of [-1, 1]) { tube4(s * leg, H / 2 + 0.005, q * leg, 0.022, H - 0.01, 0.022); b.add(new THREE.CylinderGeometry(0.014, 0.016, 0.012, 16), t(s * leg, 0.006, q * leg), C_DARK, RUBBER); }
		tube4(s * leg, H - 0.014, 0, 0.018, 0.026, leg * 2 - 0.02); tube4(0, H - 0.014, s * leg, leg * 2 - 0.02, 0.026, 0.018);
	}
}

const armoury = (b: CraftBatch, layout: FloorLayout) => {
	const w = layout.weaponsRoom, wx = w.minX + 0.64, front = wx + 0.46, G = 0x4c5650, D = 0x5c6861;
	for (const x of [wx - 0.38, wx + 0.38]) b.add(softBox(0.04, 0.07, 4.6, 0.006, { n: [1, 1, 40], ao: (q) => 0.55 + 0.45 * smooth(0.035, -0.02, q.y) }), mat(x, 0.783, 0), G, ENAMEL);
	for (const z of [-2.26, -0.75, 0.75, 2.26]) {
		for (const x of [wx - 0.38, wx + 0.38]) {
			b.add(softBox(0.045, 0.78, 0.045, 0.007, { n: [1, 16, 1], ao: (q) => (0.55 + 0.45 * smooth(-0.39, -0.3, q.y)) * (0.6 + 0.4 * smooth(0.39, 0.3, q.y)), wear: (q) => 0.35 * bell(q.y + 0.32, 0.12) }), mat(x, 0.4, z), G, ENAMEL);
			b.add(softBox(0.075, 0.006, 0.075, 0.002), mat(x, 0.003, z), 0x7b807e, STEEL);
			for (const s of [-1, 1]) b.add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 6), mat(x + s * 0.03, 0.008, z + s * 0.03), 0x9da3a0, STEEL);
		}
		b.add(softBox(0.72, 0.035, 0.035, 0.006), mat(wx, 0.13, z), G, ENAMEL);
	}
	// Drawer unit: a case with a returned front edge, and drawers with a 4 mm gap all round
	const unit = placer(front - 0.03, 0, 1.5, Math.PI / 2), W = 0.86, H = 0.37;
	b.add(softBox(W, H, 0.7, 0.006, { n: [12, 5, 10], deform: (q) => { if (Math.abs(q.x) > W / 2 - 0.004) q.x -= Math.sign(q.x) * 0.0018 * bell(q.z, 0.2) * bell(q.y, 0.12); }, ao: (q) => 0.55 + 0.45 * smooth(H / 2, H / 2 - 0.09, q.y) }), unit(0, 0.585, -0.372), 0x434d47, ENAMEL);
	b.add(cube, unit(0, 0.585, -0.0205, 0, 0, 0, [W - 0.03, H - 0.024, 0.004]), 0x0a0c0b, RUBBER);
	for (const x of [-W / 2 + 0.008, 0, W / 2 - 0.008]) b.add(softBox(x ? 0.016 : 0.012, H, 0.022, 0.003), unit(x, 0.585, -0.012), G, ENAMEL);
	for (const y of [0.4075, 0.585, 0.7625]) b.add(softBox(W, y === 0.585 ? 0.01 : 0.015, 0.02, 0.003), unit(0, y, -0.013), G, ENAMEL);
	for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) {
		const x = -0.21 + i * 0.42, y = 0.673 - k * 0.176, out = i === 1 && k === 0 ? 0.05 : [0.0, 0.002, 0, 0.004][i * 2 + k]!, dw = 0.4, dh = 0.156, roll = [0, 0.004, -0.006, 0.002][i * 2 + k]!;
		const m = placerFrom(unit(x, y, -0.006 + out, 0, 0, roll));
		b.add(softBox(dw, dh, 0.02, 0.0055, { n: [24, 12, 1], k: 4, deform: (q) => { pressed(i * 3 + k, dw / 2, dh / 2, 0.01, 0.0012)(q); if (q.z > 0) q.z -= 0.0012 * bell(Math.hypot(q.x - 0.12 + i * 0.2, q.y + 0.045), 0.016); }, ao: (q) => 0.5 + 0.5 * smooth(-0.01, 0.004, q.z), wear: (q) => (1.2 + 0.25 * ((i + k) % 2)) * bell(q.x / 0.085, 1.1) * bell(q.y + 0.05, 0.05) + 0.2 * bell(q.y - dh / 2, 0.012) }), m(0, 0, 0), D, ENAMEL);
		if (out > 0.02) { for (const s of [-1, 1]) b.add(cube, m(s * (dw / 2 - 0.014), -0.006, -0.05, 0, 0, 0, [0.0016, 0.12, 0.09]), 0x7b807e, STEEL); b.add(cube, m(0, 0.03, -0.05, 0, 0, 0, [dw - 0.03, 0.002, 0.09]), 0x15110d, RUBBER); }
		// Cup pull, pressed from sheet, on two rivets
		const pull = sheet((u, v, o) => { const a = v * 1.75, e = 1 - Math.abs(u * 2 - 1) ** 6 * 0.55; o.set((u - 0.5) * 0.11, 0.014 - (1 - Math.cos(a)) * 0.019, Math.sin(a) * 0.024 * e + 0.001); }, 22, 12, 0.0014, () => new THREE.Vector3(0, 0.6, 1), (_u, v) => 1 - 0.35 * v);
		for (const g of [pull.outer, pull.rim]) b.add(g, m(0, -0.03, 0.0095), 0xb4b7b5, STEEL);
		b.add(pull.inner, m(0, -0.03, 0.0095), 0x2a2c2b, STEEL);
		for (const s of [-1, 1]) b.add(new THREE.SphereGeometry(0.0038, 12, 8), m(s * 0.05, -0.012, 0.0112, 0, 0, 0, [1, 1, 0.5]), 0xb4b7b5, STEEL);
		b.add(softBox(0.086, 0.032, 0.004, 0.0015), m(0, 0.036, 0.0108), 0xb4b7b5, STEEL);
	}
	// Board on the wall: four sheets in a folded frame, each screwed at its corners
	const face = w.minX + 0.18, edge = 1.66 + 0.79, foot = 1.66 - 0.79;
	for (const z of [-2.385, 2.385]) b.add(softBox(0.094, 1.6, 0.022, 0.004, { n: [1, 20, 1] }), mat(face - 0.04, 1.66, z), 0x8f958f, ENAMEL);
	b.add(softBox(0.094, 0.022, 4.77, 0.004, { n: [1, 1, 40] }), mat(face - 0.04, foot, 0), 0x8f958f, ENAMEL);
	for (let i = 0; i < 4; i++) {
		const z0 = -2.38 + i * 1.19;
		if (i) b.add(cube, mat(face + 0.0002, 1.66, z0, 0, 0, 0, [0.0016, 1.56, 0.0035]), 0x20231f, RUBBER);
		for (const y of [foot + 0.05, 1.66, edge - 0.06]) for (const z of [z0 + 0.03, z0 + 1.16]) b.add(new THREE.CylinderGeometry(0.0065, 0.0075, 0.003, 16).rotateZ(-Math.PI / 2), mat(face + 0.0014, y, z), 0xb4b7b5, STEEL).add(cube, mat(face + 0.0031, y, z, 0, y * 7 + z * 5, 0, [0.0006, 0.0014, 0.011]), 0x141414, RUBBER);
	}
};

const BUILD: Partial<Record<FurniturePiece["kind"], Build>> = { sofa, coatStand, fridge, vending, archive: cartons, moving: cartons };

/** One merged mesh for each room that has furniture of this set. */
export function buildFurniture(layout: FloorLayout, maps: SurfaceTextures): { group: THREE.Group; dispose: () => void } {
	const group = new THREE.Group(), b = new CraftBatch(), trash: Array<{ dispose: () => void }> = [];
	group.name = "Furniture";
	const parts: Array<[string, () => void]> = planFurniture(layout).filter((p) => BUILD[p.kind]).map((p) => [p.kind, () => BUILD[p.kind]!(b, p, placer(p.x, 0, p.z, p.yaw))]);
	parts.push(["bench", () => bench(b)], ["armoury", () => armoury(b, layout)]);
	// A fault in one piece must not take the room with it.
	for (const [name, run] of parts) try { run(); } catch (err) { console.warn(`[office] furniture is off: ${name}`, err); }
	const material = craftMaterial(maps), whole = b.geometry();
	trash.push(material, whole);
	for (const g of splitByRoom(whole, [layout.corridor, layout.lobby, ...layout.rooms, ...layout.conferenceRooms, layout.coffeeRoom, layout.bossOffice, layout.weaponsRoom])) {
		const o = new THREE.Mesh(g, material);
		o.name = "Furniture"; o.castShadow = o.receiveShadow = true; o.matrixAutoUpdate = false; o.raycast = () => {};
		group.add(o); trash.push(g);
	}
	return { group, dispose: () => { for (const t of trash) t.dispose(); } };
}
