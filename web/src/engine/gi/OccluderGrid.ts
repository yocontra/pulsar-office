import * as THREE from "three";

export const OCC_CELLS = 64;
export const OCC_PER_CELL = 16;
const CELL = 0.5;

/**
 * Which contact-shadow boxes matter where. Each pixel then looks at the few boxes of its own half metre of floor,
 * and not at all boxes of the scene: that loop was the most expensive part of the picture.
 */
export class OccluderGrid {
	readonly bytes = new Uint8Array(OCC_CELLS * OCC_CELLS * OCC_PER_CELL).fill(255);
	readonly origin = new THREE.Vector2();
	readonly texture: THREE.DataTexture;
	private readonly weight = new Float32Array(this.bytes.length);
	private readonly count = new Uint8Array(OCC_CELLS * OCC_CELLS);

	constructor() {
		const t = new THREE.DataTexture(new Uint32Array(this.bytes.buffer), OCC_CELLS, OCC_CELLS, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
		t.internalFormat = "RGBA32UI";
		t.minFilter = t.magFilter = THREE.NearestFilter;
		t.unpackAlignment = 4;
		t.needsUpdate = true;
		this.texture = t;
	}

	/** `boxes`: x, y, z of the centre and w the squared reach. */
	fill(boxes: ReadonlyArray<{ x: number; y: number; z: number; w: number }>, n: number, camX: number, camZ: number): void {
		const { bytes, weight, count } = this;
		bytes.fill(255);
		count.fill(0);
		// Whole cells, so that the borders do not swim with the camera.
		const ox = (Math.floor(camX / CELL) - OCC_CELLS / 2) * CELL, oz = (Math.floor(camZ / CELL) - OCC_CELLS / 2) * CELL;
		this.origin.set(ox, oz);
		for (let i = 0; i < n; i++) {
			const b = boxes[i]!, r = Math.sqrt(b.w);
			const x0 = Math.max(0, Math.floor((b.x - r - ox) / CELL)), x1 = Math.min(OCC_CELLS - 1, Math.floor((b.x + r - ox) / CELL));
			const z0 = Math.max(0, Math.floor((b.z - r - oz) / CELL)), z1 = Math.min(OCC_CELLS - 1, Math.floor((b.z + r - oz) / CELL));
			for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
				// Distance from the box to the nearest point of the cell.
				const lx = ox + cx * CELL, lz = oz + cz * CELL;
				const dx = Math.max(lx - b.x, 0, b.x - lx - CELL), dz = Math.max(lz - b.z, 0, b.z - lz - CELL), d2 = dx * dx + dz * dz;
				if (d2 >= b.w) continue;
				const c = cz * OCC_CELLS + cx, at = c * OCC_PER_CELL, w = (b.w / (d2 + 0.05)) * (1 - d2 / b.w);
				let k = count[c]!;
				if (k < OCC_PER_CELL) count[c] = k + 1;
				else {
					// Full: replace the weakest box when this one is stronger.
					k = 0;
					for (let j = 1; j < OCC_PER_CELL; j++) if (weight[at + j]! < weight[at + k]!) k = j;
					if (weight[at + k]! >= w) continue;
				}
				bytes[at + k] = i;
				weight[at + k] = w;
			}
		}
		this.texture.needsUpdate = true;
	}
}
