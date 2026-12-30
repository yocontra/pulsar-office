import * as THREE from "three";
import { mergeParts, mitredFrame } from "./geometry.ts";

/** Unit cove-base strip for instancing: x length, y height, z thickness, centred, with rounded top edges. */
export function coveBase(): THREE.BufferGeometry {
	// [z, y] cross-section, counter-clockwise from the +x end.
	const pts: Array<[number, number]> = [[-0.5, -0.5], [-0.5, 0.42], [-0.488, 0.475], [-0.462, 0.5], [0.462, 0.5], [0.488, 0.475], [0.5, 0.42], [0.5, -0.5]];
	const pos: number[] = [];
	const nor: number[] = [];
	const uv: number[] = [];
	for (let i = 0; i + 1 < pts.length; i++) {
		const [z0, y0] = pts[i]!, [z1, y1] = pts[i + 1]!;
		// The section is about 0.2 m thick and 0.1 m high, so scale the normal back to real proportions.
		const nz = -(y1 - y0) * 0.1, ny = (z1 - z0) * 0.2, l = Math.hypot(nz, ny) || 1;
		for (const [x, z, y] of [[-0.5, z0, y0], [-0.5, z1, y1], [0.5, z1, y1], [-0.5, z0, y0], [0.5, z1, y1], [0.5, z0, y0]] as const) {
			pos.push(x, y, z);
			nor.push(0, ny / l, nz / l);
			uv.push(x, y);
		}
	}
	for (const s of [-1, 1]) {
		for (let i = 1; i + 1 < pts.length; i++) {
			const tri = [pts[0]!, pts[i]!, pts[i + 1]!];
			if (s < 0) tri.reverse();
			for (const [z, y] of tri) {
				pos.push(s * 0.5, y, z);
				nor.push(s, 0, 0);
				uv.push(z, y);
			}
		}
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
	g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
	return g;
}

/** Hinged steel door of a troffer, 1 x 1 in plan, facing down. y = 0 is the lens plane; the skirt reaches 14 mm up to the tiles. */
export function trofferFrame(): THREE.BufferGeometry {
	const k = 1 / 1.176; // real width of the frame in unit space
	const inner = 1 - 0.06 * k;
	const g = mitredFrame(inner, inner, [
		[-0.004 * k, 0],
		[0.004 * k, 0.005],
		[0.008 * k, 0.007],
		[0.026 * k, 0.007],
		[0.03 * k, 0.004],
		[0.03 * k, -0.014],
	]);
	g.rotateX(Math.PI / 2);
	return g;
}

/** Egg-crate return grille for one ceiling module, 1 x 1 in plan. */
export function returnGrille(): THREE.BufferGeometry {
	const parts: THREE.BufferGeometry[] = [];
	const rim = mitredFrame(0.9, 0.9, [[-0.004, -0.02], [0, 0.005], [0.006, 0.007], [0.044, 0.007], [0.05, 0.003], [0.05, -0.014]]);
	rim.rotateX(Math.PI / 2);
	parts.push(rim);
	const n = 14;
	for (let i = 1; i < n; i++) {
		// Fixed blades at 40 degrees; the row reads as dark gaps from one side and as white slats from the other.
		const blade = new THREE.BoxGeometry(0.9, 0.0016, 0.05);
		blade.rotateX(0.7);
		blade.translate(0, 0.014, -0.45 + (i * 0.9) / n);
		parts.push(blade);
	}
	return mergeParts(parts);
}
