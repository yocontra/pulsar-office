import * as THREE from "three";
import { chamferBox, mergeParts, mitredFrame, turned } from "./geometry.ts";
import { SURFACE_ALBEDO } from "./albedo.ts";

/** Moulded picture frame with an opening of w x h. The picture plane is at z = `face`; `lamp` adds a gallery light. */
export function pictureFrame(w: number, h: number, face: number, lamp = false): THREE.BufferGeometry {
	const p = (o: number, z: number): [number, number] => [o, face + z];
	const frame = mitredFrame(w, h, [
		p(-0.005, -0.002), p(-0.005, 0.006), p(-0.001, 0.010), p(0.006, 0.010), p(0.011, 0.005), p(0.017, 0.004),
		p(0.024, 0.008), p(0.032, 0.016), p(0.044, 0.020), p(0.054, 0.018), p(0.061, 0.011), p(0.064, 0.002), p(0.064, -face - 0.035),
	]);
	if (!lamp) return frame;
	const tube = new THREE.CylinderGeometry(0.017, 0.017, w * 0.45, 20);
	tube.rotateZ(Math.PI / 2);
	tube.translate(0, h * 0.5 + 0.135, 0.17);
	const parts = [frame, tube];
	for (const s of [-1, 1]) {
		const cap = new THREE.SphereGeometry(0.0172, 16, 8);
		cap.scale(0.5, 1, 1);
		cap.translate(s * w * 0.225, h * 0.5 + 0.135, 0.17);
		parts.push(cap);
	}
	const arm = new THREE.TubeGeometry(
		new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, h * 0.5 + 0.02, 0.0), new THREE.Vector3(0, h * 0.5 + 0.17, 0.02), new THREE.Vector3(0, h * 0.5 + 0.14, 0.17)),
		12, 0.005, 8,
	);
	const plate = chamferBox(0.07, 0.03, 0.012, 0.003);
	plate.translate(0, h * 0.5 + 0.045, face + 0.016);
	return mergeParts([...parts, arm, plate]);
}

/**
 * Pressed-steel door frame: jambs, head, stop, and a 45 mm casing on both wall faces.
 * Origin on the hallway face of the wall, +z towards the hallway, `wall` = wall thickness.
 */
export function doorFrame(width: number, height: number, wall: number, jamb: number): THREE.BufferGeometry {
	const parts: THREE.BufferGeometry[] = [];
	const add = (w: number, h: number, d: number, x: number, y: number, z: number, c = 0.005) => {
		const g = chamferBox(w, h, d, c);
		g.translate(x, y, z);
		parts.push(g);
	};
	const half = width / 2, mid = -wall / 2, depth = wall + 0.012;
	const casing = 0.045, proud = 0.014;
	for (const s of [-1, 1]) {
		add(jamb, height - jamb, depth, s * (half - jamb / 2), (height - jamb) / 2, mid);
		add(0.016, height - jamb, 0.05, s * (half - jamb - 0.006), (height - jamb) / 2, mid, 0.006);
	}
	add(width, jamb, depth, 0, height - jamb / 2, mid);
	add(width - jamb * 2, 0.016, 0.05, 0, height - jamb - 0.006, mid, 0.006);
	for (const z of [proud - 0.012, -wall - proud + 0.012]) {
		for (const s of [-1, 1]) add(casing + 0.02, height + casing, 0.024, s * (half + casing / 2 - 0.01), (height + casing) / 2, z);
		add(width - 0.02, casing + 0.02, 0.0236, 0, height + casing / 2 - 0.01, z);
	}
	add(width - jamb * 2, 0.007, wall + 0.012, 0, 0.0035, mid, 0.003);
	return mergeParts(parts);
}

/** Flush-door cabinet: plinth, carcass, top and `doors` fronts on both long faces. Long axis on z. */
export function cabinet(w: number, h: number, l: number, doors: number, top = true): THREE.BufferGeometry {
	const parts: THREE.BufferGeometry[] = [];
	const add = (x: number, y: number, z: number, px: number, py: number, pz: number, c: number) => {
		const g = chamferBox(x, y, z, c);
		g.translate(px, py, pz);
		parts.push(g);
	};
	const plinth = 0.07, lid = top ? 0.026 : 0;
	add(w - 0.09, plinth, l - 0.06, 0, plinth / 2, 0, 0.002);
	add(w - 0.042, h - plinth - lid, l - 0.004, 0, plinth + (h - plinth - lid) / 2, 0, 0.002);
	if (top) add(w, lid, l + 0.012, 0, h - lid / 2, 0, 0.004);
	const dl = l / doors;
	for (let i = 0; i < doors; i++) {
		for (const s of [-1, 1]) add(0.019, h - plinth - lid - 0.004, dl - 0.005, s * (w / 2 - 0.0125), plinth + 0.004 + (h - plinth - lid - 0.004) / 2, -l / 2 + (i + 0.5) * dl, 0.002);
	}
	return mergeParts(parts);
}

function planarUv(g: THREE.BufferGeometry): THREE.BufferGeometry {
	const p = g.attributes.position!, uv = g.attributes.uv as THREE.BufferAttribute;
	for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) + p.getY(i), p.getZ(i));
	return g;
}

/** Round wooden top with an eased, slightly undercut edge, centred on y = 0. */
export function roundTop(r: number, t: number): THREE.BufferGeometry {
	const y = t / 2;
	return planarUv(turned([
		[0, -y], [r - 0.045, -y], [r - 0.04, -y], [r - 0.008, -y * 0.2], [r - 0.002, 0], [r, y * 0.3], [r - 0.001, y * 0.62],
		[r - 0.004, y * 0.88], [r - 0.009, y], [r - 0.012, y], [0, y],
	], 72));
}

/** Chromed pedestal: domed foot, column and top flange. y = 0 is the floor. */
export function pedestal(footR: number, poleR: number, h: number): THREE.BufferGeometry {
	return turned([
		[footR, 0], [footR, 0.006], [footR - 0.003, 0.010], [footR * 0.85, 0.015], [footR * 0.45, 0.024], [poleR * 1.9, 0.034], [poleR * 1.25, 0.05], [poleR, 0.075],
		[poleR, 0.08], [poleR, h - 0.03], [poleR * 1.05, h - 0.022], [poleR * 2.6, h - 0.008], [poleR * 2.7, h],
	], 48);
}

/** Mid-century plant stand: a halved cross that carries the pot at height `seat`, and four legs just outside it. */
export function plantStand(seat: number, reach: number): THREE.BufferGeometry {
	const parts: THREE.BufferGeometry[] = [];
	for (let i = 0; i < 4; i++) {
		const turn = (i * Math.PI) / 2;
		if (i < 2) parts.push(chamferBox(reach * 2, 0.045, 0.028, 0.003).translate(0, seat - 0.0225 - i * 0.0005, 0).rotateY(turn));
		parts.push(chamferBox(0.034, seat + 0.24, 0.034, 0.005).translate(reach, (seat + 0.24) / 2, 0).rotateY(turn));
	}
	return mergeParts(parts);
}

/** Glazed mug with wall thickness, foot ring and handle. Centred on its height of 95 mm, handle on +x. */
export function mug(): THREE.BufferGeometry {
	const body = turned([
		[0, -0.0445], [0.027, -0.0445], [0.029, -0.0475], [0.032, -0.0475], [0.0355, -0.043], [0.039, -0.033], [0.0408, -0.015], [0.0415, 0.02], [0.0418, 0.044],
		[0.0412, 0.0468], [0.0398, 0.0475], [0.0385, 0.0465], [0.0378, 0.043], [0.0372, 0.01], [0.036, -0.022], [0.032, -0.036], [0.022, -0.0405], [0, -0.041],
	], 40);
	const ear = new THREE.TubeGeometry(
		new THREE.CatmullRomCurve3([[0.039, 0.028], [0.055, 0.031], [0.067, 0.017], [0.0665, -0.004], [0.055, -0.020], [0.0385, -0.024]].map(([x, y]) => new THREE.Vector3(x!, y!, 0))),
		24, 0.0052, 10,
	);
	return mergeParts([body, ear]);
}

/**
 * Rubber plant (Ficus elastica) in a glazed planter. Two geometries with vertex colours, made for instancing:
 * `pot` holds planter, soil and stems; `leaves` needs a double-sided material.
 */
export function rubberPlant(): { pot: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
	let seed = 11;
	const rnd = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	const tint = (g: THREE.BufferGeometry, c: readonly [number, number, number], vary = 0) => {
		const f = g.index ? g.toNonIndexed() : g;
		const p = f.attributes.position!;
		const a = new Float32Array(p.count * 3);
		for (let i = 0; i < p.count; i++) {
			const n = Math.sin(p.getX(i) * 311 + p.getZ(i) * 173) * Math.sin(p.getZ(i) * 257 - p.getX(i) * 97);
			const k = 1 + n * vary;
			a.set([c[0] * k, c[1] * k, c[2] * k], i * 3);
		}
		f.setAttribute("color", new THREE.BufferAttribute(a, 3));
		return f;
	};
	const potParts = [
		tint(turned([[0.15, 0], [0.165, 0.004], [0.172, 0.014], [0.19, 0.1], [0.212, 0.24], [0.228, 0.375], [0.236, 0.392], [0.241, 0.402], [0.241, 0.414], [0.236, 0.421], [0.228, 0.421], [0.222, 0.414], [0.219, 0.38], [0.217, 0.36]], 56), SURFACE_ALBEDO.planter),
	];
	const bed = new THREE.PlaneGeometry(0.44, 0.44, 26, 26);
	bed.rotateX(-Math.PI / 2);
	const bp = bed.attributes.position!;
	for (let i = 0; i < bp.count; i++) {
		const x = bp.getX(i), z = bp.getZ(i), r = Math.hypot(x, z), k = r > 0.219 ? 0.219 / r : 1;
		bp.setXYZ(i, x * k, 0.376 + (rnd() - 0.5) * 0.013 + 0.012 * Math.cos(r * 12), z * k);
	}
	bed.computeVertexNormals();
	potParts.push(tint(bed, [0.03, 0.021, 0.014], 0.5));

	const pos: number[] = [], nor: number[] = [], uv: number[] = [], col: number[] = [];
	const NU = 6, NV = 11;
	const addLeaf = (at: THREE.Vector3, yaw: number, pitch: number, len: number, wid: number, tone: number) => {
		const grid: THREE.Vector3[] = [];
		const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, yaw, 0)).multiply(new THREE.Matrix4().makeRotationZ(pitch)).multiply(new THREE.Matrix4().makeRotationX((rnd() - 0.5) * 0.5));
		const droop = 0.18 + rnd() * 0.3, fold = 0.22 + rnd() * 0.16, wave = rnd() * 6;
		const stalk = 0.035;
		for (let j = 0; j <= NV; j++) {
			const v = Math.max(0, j - 1) / (NV - 1);
			// Elliptic blade that ends in a drip tip.
			const half = j < 2 ? 0.0016 : wid * 0.5 * Math.pow(Math.sin(Math.PI * Math.min(1, v * 0.96 + 0.012)), 0.62) * (v > 0.86 ? 1 - (v - 0.86) * 4.6 : 1);
			for (let i = 0; i <= NU; i++) {
				const s = (i / NU) * 2 - 1;
				const x = j === 0 ? 0 : stalk + v * len;
				const y = -droop * v * v * len + Math.abs(s) * half * fold + Math.sin(v * 9 + wave + s) * 0.0025 * Math.abs(s);
				grid.push(new THREE.Vector3(x, y, s * Math.max(half, 0.0006)).applyMatrix4(m).add(at));
			}
		}
		const id = (i: number, j: number) => j * (NU + 1) + i;
		const N = grid.map((_, k) => {
			const i = k % (NU + 1), j = Math.floor(k / (NU + 1));
			const du = grid[id(Math.min(NU, i + 1), j)]!.clone().sub(grid[id(Math.max(0, i - 1), j)]!);
			const dv = grid[id(i, Math.min(NV, j + 1))]!.clone().sub(grid[id(i, Math.max(0, j - 1))]!);
			return du.cross(dv).normalize();
		});
		for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
			for (const [a, b] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]] as const) {
				const k = id(a, b), p = grid[k]!, n = N[k]!;
				pos.push(p.x, p.y, p.z);
				nor.push(n.x, n.y, n.z);
				uv.push(a / NU, b / NV);
				const shade = tone * (0.72 + 0.28 * Math.min(1, b / 4));
				col.push(shade * (1 + (tone - 1) * 0.5), shade, shade * 0.95);
			}
		}
	};
	const stems = 4;
	for (let s = 0; s < stems; s++) {
		const a = (s / stems) * Math.PI * 2 + 0.4, lean = 0.06 + rnd() * 0.13, H = 0.62 + rnd() * 0.42;
		const foot = new THREE.Vector3(Math.cos(a) * 0.06, 0.37, Math.sin(a) * 0.06);
		const curve = new THREE.QuadraticBezierCurve3(
			foot,
			new THREE.Vector3(foot.x + Math.cos(a) * lean * 1.1, 0.37 + H * 0.5, foot.z + Math.sin(a) * lean * 1.1),
			new THREE.Vector3(foot.x + Math.cos(a) * lean * 1.5, 0.37 + H, foot.z + Math.sin(a) * lean * 1.5),
		);
		potParts.push(tint(new THREE.TubeGeometry(curve, 14, 0.0085, 8), [0.12, 0.09, 0.055], 0.25));
		const count = Math.round(H * 19);
		for (let k = 0; k < count; k++) {
			const t = 0.2 + (0.8 * (k + 0.5)) / count;
			const young = Math.max(0, t - 0.72) / 0.28;
			addLeaf(curve.getPoint(t), k * 2.39996 + s * 1.3 + (rnd() - 0.5) * 0.4, 0.18 + young * 0.75 - (1 - t) * 0.45 + (rnd() - 0.5) * 0.28, (0.215 + rnd() * 0.07) * (1 - young * 0.35), (0.108 + rnd() * 0.03) * (1 - young * 0.4), 0.8 + rnd() * 0.34 + young * 0.3);
		}
	}
	const leaves = new THREE.BufferGeometry();
	leaves.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	leaves.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
	leaves.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
	leaves.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));

	const total = potParts.reduce((n, g) => n + g.attributes.position!.count, 0);
	const pot = new THREE.BufferGeometry();
	for (const [name, size] of [["position", 3], ["normal", 3], ["color", 3]] as const) {
		const out = new Float32Array(total * size);
		let o = 0;
		for (const g of potParts) {
			out.set(g.attributes[name]!.array as Float32Array, o);
			o += g.attributes[name]!.count * size;
		}
		pot.setAttribute(name, new THREE.BufferAttribute(out, size));
	}
	for (const g of potParts) g.dispose();
	return { pot, leaves };
}

/** Leaf albedo factor (mean near 1 after `color`): pale midrib and side veins on a dark blade. Drawn once at start. */
export function leafTexture(): THREE.CanvasTexture {
	const W = 128, H = 256;
	const c = document.createElement("canvas");
	c.width = W;
	c.height = H;
	const x = c.getContext("2d")!;
	x.fillStyle = "#d2d2d2";
	x.fillRect(0, 0, W, H);
	x.lineCap = "round";
	for (let i = 0; i < 22; i++) {
		const y = 8 + i * 11.4;
		for (const s of [-1, 1]) {
			x.strokeStyle = i % 2 ? "rgba(255,255,236,0.30)" : "rgba(255,255,236,0.5)";
			x.lineWidth = i % 2 ? 0.8 : 1.3;
			x.beginPath();
			x.moveTo(W / 2, y);
			x.quadraticCurveTo(W / 2 + s * 34, y + 10, W / 2 + s * 64, y + 26);
			x.stroke();
			x.strokeStyle = "rgba(60,70,60,0.18)";
			x.lineWidth = 4;
			x.beginPath();
			x.moveTo(W / 2, y + 5);
			x.quadraticCurveTo(W / 2 + s * 34, y + 15, W / 2 + s * 64, y + 31);
			x.stroke();
		}
	}
	const rib = x.createLinearGradient(W / 2 - 4, 0, W / 2 + 4, 0);
	rib.addColorStop(0, "rgba(255,250,205,0)");
	rib.addColorStop(0.5, "rgba(255,250,205,1)");
	rib.addColorStop(1, "rgba(255,250,205,0)");
	x.fillStyle = rib;
	x.fillRect(W / 2 - 4, 0, 8, H);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 4;
	return t;
}
