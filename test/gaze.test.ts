import { describe, expect, test } from "bun:test";
import { GAZE_PITCH, GAZE_YAW, lidAboveIris, limitGaze, openLid } from "../web/src/engine/characters/FaceRig";

// Elevation of the upper lid edge in the bind pose of the shipped heads: men about 0.35, women about 0.63.
const RESTS = [0.34, 0.35, 0.5, 0.63];

describe("gaze", () => {
	test("the eye never turns so far that only white shows", () => {
		for (let y = -3; y <= 3; y += 0.1) for (let p = -1.5; p <= 1.5; p += 0.1) {
			const [a, b] = limitGaze(y, p);
			expect(Math.hypot(a / GAZE_YAW, b / GAZE_PITCH)).toBeLessThanOrEqual(1.0001);
			expect(Math.sign(a) * Math.sign(y)).toBeGreaterThanOrEqual(0);
		}
		expect(limitGaze(0.1, -0.05)).toEqual([0.1, -0.05]);
	});

	test("an open lid stays above the pupil in every gaze", () => {
		for (const rest of RESTS) for (let p = -GAZE_PITCH; p <= GAZE_PITCH; p += 0.02) {
			expect(lidAboveIris(p, rest, openLid(p, rest))).toBeGreaterThan(0.199);
		}
	});

	test("the upper lid goes down with the eye", () => {
		for (const rest of RESTS) {
			let last = -Infinity;
			for (let p = -GAZE_PITCH; p <= GAZE_PITCH; p += 0.02) {
				const shut = openLid(p, rest);
				expect(shut).toBeGreaterThan(last);
				last = shut;
			}
			expect(openLid(GAZE_PITCH, rest) - openLid(0, rest)).toBeGreaterThan(0.15);
		}
	});
});
