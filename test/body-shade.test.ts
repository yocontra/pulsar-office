import { describe, expect, it } from "bun:test";
import { packShade, shadeKey, traceShade, unpackShade } from "../web/src/engine/gi/BodyShade.ts";

/** Two horizontal squares facing up; the upper one hangs 5 cm above the lower one. */
function plates(gap: number, solid: number) {
	const quad = (y: number, s: number) => [-s, y, -s, -s, y, s, s, y, s, s, y, -s];
	// A small lower plate gives vertices that lie well inside the shade.
	return traceShade(new Float32Array([...quad(0, 0.02), ...quad(gap, 0.5)]), new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]), new Float32Array([1, 1, solid, solid]));
}

describe("body shade", () => {
	it("keeps full light on an open surface", () => expect(plates(-5, 1)[0]).toBeCloseTo(1, 2));
	it("darkens a surface under an overhang", () => expect(plates(0.05, 1)[0]!).toBeLessThan(0.3));
	it("lets part of the light through hair cards", () => {
		const hair = plates(0.05, 0.45)[0]!;
		expect(hair).toBeGreaterThan(0.5);
		expect(hair).toBeLessThan(0.8);
	});
	it("stores and restores the table", () => {
		const t = new Map([[shadeKey(0, "head", 3), new Uint8Array([1, 128, 255])], [shadeKey(1, "a/b", 2), new Uint8Array([7, 9])]]);
		const back = unpackShade(packShade(t).buffer as ArrayBuffer);
		expect([...back.keys()]).toEqual([...t.keys()]);
		expect([...back.get(shadeKey(1, "a/b", 2))!]).toEqual([7, 9]);
	});
});
