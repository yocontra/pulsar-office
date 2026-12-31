import * as THREE from "three";

/** Parts wait this long before they are joined, in seconds. */
const CALM = 1.2;
/** The camera does not draw this layer. Hits still find what is on it. */
const UNSEEN = 31;

export interface Loose { readonly meshes: readonly THREE.Mesh[]; readonly body: { readonly lying: boolean } }
interface Pack { parts: Set<Loose>; joined: THREE.Mesh[]; wait: number }

/**
 * A broken desk has dozens of parts, and each one costs a few draw calls. When all parts of one thing lie still, they
 * are drawn as one mesh for each material. The first part that moves takes them apart again.
 */
export class Packs<K> {
	readonly group = new THREE.Group();
	private readonly packs = new Map<K, Pack>();

	constructor() { this.group.name = "HeavyPacks"; }

	add(key: K, part: Loose): void {
		this.touch(key);
		this.packs.get(key)!.parts.add(part);
	}
	remove(key: K, part: Loose): void { this.touch(key); this.packs.get(key)!.parts.delete(part); }

	/** Something of this thing moves or changes. */
	touch(key: K): void {
		const p = this.packs.get(key);
		if (!p) { this.packs.set(key, { parts: new Set(), joined: [], wait: CALM }); return; }
		p.wait = CALM;
		if (!p.joined.length) return;
		this.open(p);
		for (const q of p.parts) for (const m of q.meshes) m.layers.set(0);
	}

	/** Joins one thing at most, so that no frame has much work. */
	update(dt: number): void {
		let free = true;
		for (const p of this.packs.values()) {
			if (p.joined.length || !p.parts.size) continue;
			p.wait -= dt;
			if (!free || p.wait > 0) continue;
			if ([...p.parts].some((q) => !q.body.lying)) { p.wait = CALM / 2; continue; }
			this.join(p);
			free = false;
		}
	}

	private join(p: Pack): void {
		const kinds = new Map<string, THREE.Mesh[]>();
		for (const q of p.parts) for (const m of q.meshes) {
			const names = Object.keys(m.geometry.attributes).sort().map((k) => k + m.geometry.attributes[k]!.itemSize).join();
			const key = `${(m.material as THREE.Material).uuid}|${names}|${m.castShadow}`, list = kinds.get(key);
			if (list) list.push(m); else kinds.set(key, [m]);
			m.layers.set(UNSEEN);
		}
		for (const list of kinds.values()) {
			const made = new THREE.Mesh(joinGeometry(list), list[0]!.material);
			made.name = list[0]!.name; made.castShadow = list[0]!.castShadow; made.receiveShadow = true;
			made.matrixAutoUpdate = false; made.raycast = () => {};
			p.joined.push(made);
			this.group.add(made);
		}
	}

	private open(p: Pack): void {
		for (const m of p.joined) { m.removeFromParent(); m.geometry.dispose(); }
		p.joined = [];
	}

	dispose(): void { for (const p of this.packs.values()) this.open(p); this.packs.clear(); this.group.removeFromParent(); }
}

/** One geometry in world space from meshes with the same attributes. Only the vertices in use are copied. */
export function joinGeometry(list: readonly THREE.Mesh[]): THREE.BufferGeometry {
	const names = Object.keys(list[0]!.geometry.attributes), out = names.map(() => [] as number[]), index: number[] = [], v = new THREE.Vector3(), turn = new THREE.Matrix3();
	let count = 0;
	for (const m of list) {
		const g = m.geometry, seen = new Map<number, number>(), n = g.index ? g.index.count : g.attributes.position!.count;
		m.updateWorldMatrix(true, false);
		turn.getNormalMatrix(m.matrixWorld);
		for (let i = 0; i < n; i++) {
			const at = g.index ? g.index.getX(i) : i;
			let to = seen.get(at);
			if (to === undefined) {
				seen.set(at, (to = count++));
				names.forEach((name, k) => {
					const a = g.attributes[name] as THREE.BufferAttribute, o = out[k]!;
					if (name === "position") { v.fromBufferAttribute(a, at).applyMatrix4(m.matrixWorld); o.push(v.x, v.y, v.z); }
					else if (name === "normal") { v.fromBufferAttribute(a, at).applyNormalMatrix(turn); o.push(v.x, v.y, v.z); }
					else if (name === "tangent") { v.fromBufferAttribute(a, at).transformDirection(m.matrixWorld); o.push(v.x, v.y, v.z, a.getW(at)); }
					else for (let c = 0; c < a.itemSize; c++) o.push(a.getComponent(at, c));
				});
			}
			index.push(to);
		}
		// A mirrored part shows its other side.
		if (m.matrixWorld.determinant() < 0) for (let i = index.length - n; i < index.length; i += 3) { const t = index[i]!; index[i] = index[i + 1]!; index[i + 1] = t; }
	}
	const g = new THREE.BufferGeometry();
	names.forEach((name, k) => g.setAttribute(name, new THREE.Float32BufferAttribute(out[k]!, list[0]!.geometry.attributes[name]!.itemSize)));
	g.setIndex(index);
	g.computeBoundingSphere();
	return g;
}
