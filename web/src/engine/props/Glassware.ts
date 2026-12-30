/** Table glass without `transmission`: one draw per shape, and no second render of the scene. */
import * as THREE from "three";
import { lathe, mat } from "./PropKit.ts";

/** Clear walls, dense edges: `aGlass` is the opacity that a part has when you look straight through it. */
export function glassMaterial(): THREE.MeshStandardMaterial {
	const m = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.035, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide });
	m.forceSinglePass = true;
	m.onBeforeCompile = (s) => {
		s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float aGlass;\nvarying float vGlass;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlass = aGlass;");
		s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vGlass;").replace("#include <opaque_fragment>", `
			float glassRim = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.4);
			float glassBody = clamp(vGlass + 0.55 * glassRim, 0.0, 1.0);
			vec3 glassShine = totalSpecular * (1.0 + 1.5 * glassRim);
			// A lamp that fills a flat face stays a reflection and does not turn the water to milk.
			glassShine /= 1.0 + 2.6 * max(glassShine.r, max(glassShine.g, glassShine.b));
			diffuseColor.a = clamp(glassBody + max(glassShine.r, max(glassShine.g, glassShine.b)), 0.001, 1.0);
			outgoingLight = (totalDiffuse * glassBody + glassShine) / diffuseColor.a;
			#include <opaque_fragment>`);
	};
	m.customProgramCacheKey = () => "table-glass";
	return m;
}

type Part = [g: THREE.BufferGeometry, color: number, density: number];

function join(parts: Part[]): THREE.BufferGeometry {
	const pos: number[] = [], nor: number[] = [], col: number[] = [], den: number[] = [], idx: number[] = [], c = new THREE.Color();
	for (const [g, color, density] of parts) {
		const base = pos.length / 3, p = g.attributes.position!, n = g.attributes.normal!;
		c.setHex(color);
		for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(c.r, c.g, c.b); den.push(density); }
		for (let i = 0; i < g.index!.count; i++) idx.push(base + g.index!.getX(i));
		g.dispose();
	}
	const out = new THREE.BufferGeometry();
	out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
	out.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
	out.setAttribute("aGlass", new THREE.Float32BufferAttribute(den, 1));
	out.setIndex(idx);
	return out;
}

const CLEAR = 0x9fb0aa, EDGE = 0xdfeae4, WATER = 0x8fa8a6;
const wall = (pts: Array<[number, number]>, seg = 32) => lathe(pts, seg, false);
const lip = (r: number, y: number, t: number, seg = 32) => new THREE.TorusGeometry(r, t, 8, seg).rotateX(Math.PI / 2).translate(0, y, 0);
const disc = (r: number, y: number, seg = 32) => new THREE.CircleGeometry(r, seg).rotateX(-Math.PI / 2).translate(0, y, 0);

/** Straight tumbler with a heavy base, stands at y = 0; `level` is the height of the water, or 0. */
export function tumblerGeometry(level: number): THREE.BufferGeometry {
	const R = (y: number) => 0.0305 + y * 0.055, I = (y: number) => R(y) - 0.0021, H = 0.092, B = 0.013;
	const parts: Part[] = [
		[wall([[0.0285, 0], [R(0.002), 0.002], [R(H / 2), H / 2], [R(H), H]]), CLEAR, 0.035],
		[wall([[I(H), H], [I(H / 2), H / 2], [I(B + 0.005), B + 0.005], [I(B) - 0.004, B]]), CLEAR, 0.03],
		[wall([[I(B) - 0.004, B], [0.021, B + 0.0016], [0.012, B + 0.0042], [0, B + 0.0052]]), EDGE, 0.06],
		[lip(I(H) + 0.00105, H, 0.00125), EDGE, 0.4],
		[lip(0.0285, 0.0018, 0.0018), EDGE, 0.24],
	];
	if (level) parts.push([wall([[I(B) - 0.003, B + 0.0005], [I(B + 0.006) - 0.0004, B + 0.006], [I(level) - 0.0004, level]]), WATER, 0.05], [disc(I(level) - 0.0004, level), WATER, 0.13], [lip(I(level) - 0.0009, level + 0.0003, 0.0007), EDGE, 0.3]);
	return join(parts);
}

/** Round carafe with a drawn-in neck and a flared mouth, half full. */
export function carafeGeometry(): THREE.BufferGeometry {
	const outer: Array<[number, number]> = [[0.046, 0], [0.054, 0.003], [0.0625, 0.022], [0.066, 0.05], [0.064, 0.085], [0.055, 0.12], [0.041, 0.152], [0.031, 0.178], [0.0275, 0.2], [0.029, 0.225], [0.037, 0.252]];
	const inner = outer.slice(2).map(([r, y]) => [r - 0.0026, y] as [number, number]).reverse();
	inner.push([0.052, 0.011], [0.04, 0.008]);
	const lv = 0.112, rw = 0.0545;
	return join([
		[wall(new THREE.SplineCurve(outer.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(30).map((v) => [v.x, v.y]), 40), CLEAR, 0.035],
		[wall(new THREE.SplineCurve(inner.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(26).map((v) => [v.x, v.y]), 40), CLEAR, 0.03],
		[wall([[0.04, 0.008], [0.03, 0.0105], [0.016, 0.0145], [0, 0.016]], 40), EDGE, 0.06],
		[lip(0.0357, 0.252, 0.0016, 40), EDGE, 0.42],
		[lip(0.047, 0.002, 0.0022, 40), EDGE, 0.24],
		[wall([[0.04, 0.0085], [0.052, 0.0115], [0.0592, 0.022], [0.0628, 0.05], [0.061, 0.085], [rw, lv]], 40), WATER, 0.05],
		[disc(rw, lv, 40), WATER, 0.15],
		[lip(rw - 0.0006, lv + 0.0004, 0.0009, 40), EDGE, 0.32],
	]);
}

/** Table set for one conference room, in the frame of its table. Heights are the top of the coasters. */
export function tableGlass(carafes: Array<[number, number]>, tumblers: Array<[number, number]>, y: number): { meshes: THREE.InstancedMesh[]; disposables: Array<{ dispose(): void }> } {
	const glass = glassMaterial(), stopper = new THREE.MeshStandardMaterial({ color: 0x5a3521, roughness: 0.42 }), meshes: THREE.InstancedMesh[] = [];
	const put = (g: THREE.BufferGeometry, m: THREE.Material, at: Array<[number, number]>, dy: number) => {
		const mesh = new THREE.InstancedMesh(g, m, at.length);
		at.forEach(([x, z], i) => mesh.setMatrixAt(i, mat(x, y + dy, z, i * 1.7)));
		mesh.computeBoundingSphere();
		if (m === glass) { mesh.renderOrder = 2; mesh.userData.treatAsOpaque = true; } else mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.userData.breaks = true;
		meshes.push(mesh);
	};
	put(carafeGeometry(), glass, carafes, 0);
	// Three have water, the others are clean.
	put(tumblerGeometry(0.058), glass, tumblers.filter((_, i) => i % 2 === 0), 0);
	put(tumblerGeometry(0), glass, tumblers.filter((_, i) => i % 2 === 1), 0);
	put(lathe([[0, -0.026], [0.02, -0.026], [0.0245, -0.006], [0.0245, 0], [0.033, 0.003], [0.0365, 0.018], [0.033, 0.033], [0.02, 0.043], [0, 0.046]], 28), stopper, carafes, 0.232);
	return { meshes, disposables: [glass, stopper, ...meshes, ...meshes.map((m) => m.geometry)] };
}
