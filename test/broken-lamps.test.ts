import { afterEach, describe, expect, test } from "bun:test";
import * as THREE from "three";
import { BrokenLamps } from "../web/src/engine/player/BrokenLamps.ts";
import { playerMotion } from "../web/src/engine/player/motion.ts";

const panel = { lightId: "a/1-1", zoneId: "a", x: 0, y: 2.7, z: 0, halfX: 0.56, halfZ: 0.26, radiance: [1, 1, 1] as [number, number, number] };
const ceiling = () => {
	const g = new THREE.Group(), lens = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial(), 2);
	lens.name = "LightLensesRoom";
	lens.setMatrixAt(0, new THREE.Matrix4().makeScale(1.12, 1, 0.52).setPosition(0, 2.7, 0));
	lens.setMatrixAt(1, new THREE.Matrix4().makeScale(1.12, 1, 0.52).setPosition(3, 2.7, 0));
	g.add(lens);
	return { g, lens };
};
const scaleOf = (m: THREE.InstancedMesh, i: number) => { const x = new THREE.Matrix4(); m.getMatrixAt(i, x); return x.getMaxScaleOnAxis(); };
const layout = playerMotion.layout;
afterEach(() => { playerMotion.layout = layout; });

describe("broken lamps", () => {
	test("the lens goes, the shards fall, come to rest on the floor and stay", () => {
		playerMotion.layout = null;
		const lamps = new BrokenLamps(), { g, lens } = ceiling();
		lamps.setCeiling(g, [panel]);
		lamps.break(panel, new THREE.Vector3(0.1, 2.7, 0));
		expect(scaleOf(lens, 0)).toBe(0);
		expect(scaleOf(lens, 1)).toBeGreaterThan(0.5);
		const shards = lamps.group.getObjectByName("LampShards") as THREE.InstancedMesh, count = shards.count;
		for (let i = 0; i < 300; i++) lamps.update(1 / 60);
		const version = shards.instanceMatrix.version, at = new THREE.Matrix4();
		for (let i = 0; i < 3600; i++) lamps.update(1 / 60);
		expect(shards.instanceMatrix.version).toBe(version); // no work after they rest
		expect(shards.count).toBe(count);
		for (let i = 0; i < count; i++) { shards.getMatrixAt(i, at); expect(at.elements[13]!).toBeGreaterThan(0); expect(at.elements[13]!).toBeLessThan(0.01); }
	});
	test("a rebuilt floor has the same lamp open and no litter", () => {
		playerMotion.layout = null;
		const lamps = new BrokenLamps(), first = ceiling(), second = ceiling();
		lamps.setCeiling(first.g, [panel]);
		lamps.break(panel, new THREE.Vector3(0, 2.7, 0));
		lamps.setCeiling(second.g, [panel]);
		expect(scaleOf(second.lens, 0)).toBe(0);
		expect((lamps.group.getObjectByName("LampShards") as THREE.InstancedMesh).count).toBe(0);
	});
});
