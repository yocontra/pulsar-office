/** Scenes for render-scenes.ts. Runs in the browser: the real SpatialAudio class on an OfflineAudioContext. */
import { buildFloorLayout, floorSurfaceAt, type FloorLayout, type Vec3 } from "../../web/src/engine/FloorLayout.ts";
import { SpatialAudio } from "../../web/src/engine/SpatialAudio.ts";

const SR = 48000;
type Step = (t: number, dt: number) => void;
interface Scene { seconds: number; setup(a: SpatialAudio, layout: FloorLayout): Step }

/** Walks through points at a speed, with a footstep at the pace of PlayerController. */
function walker(a: SpatialAudio, layout: FloorLayout, points: Array<[number, number]>, speed: number, hold = 0): Step {
	let i = 0, x = points[0]![0], z = points[0]![1], cool = 0, fx = 0, fz = -1;
	return (t, dt) => {
		const target = points[i + 1];
		if (target && t >= hold) {
			const dx = target[0] - x, dz = target[1] - z, d = Math.hypot(dx, dz), go = Math.min(d, speed * dt);
			if (d < 0.02) i++;
			else { x += (dx / d) * go; z += (dz / d) * go; fx = dx / d; fz = dz / d; }
			cool -= dt;
			if (cool <= 0) { a.playFootstep(floorSurfaceAt(layout, x, z), speed > 5); cool = speed > 5 ? 0.28 : 0.45; }
		}
		a.updateListener({ x, y: 1.68, z }, { x: fx, y: 0, z: fz }, { x: 0, y: 1, z: 0 });
	};
}
const mid = (b: { minX: number; maxX: number; minZ: number; maxZ: number }): [number, number] => [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2];

/** Stand-in for speech: a glottal pulse train through three moving formants, in syllables, at the level that Kokoro gives. */
function speech(seconds: number): Float32Array {
	const x = new Float32Array(Math.floor(24000 * seconds)), st = [[0, 0], [0, 0], [0, 0]];
	let ph = 0;
	for (let i = 0; i < x.length; i++) {
		const t = i / 24000, syl = Math.max(0, Math.sin(2 * Math.PI * 2.1 * t)) ** 0.6 * (Math.sin(t * 1.1) > -0.75 ? 1 : 0), f0 = 118 + 14 * Math.sin(t * 3) + 6 * Math.sin(t * 11);
		ph += f0 / 24000; if (ph > 1) ph--;
		const src = (Math.exp(-ph * 14) - 0.07) * syl + (Math.random() - 0.5) * 0.05 * syl;
		let y = 0;
		[[520 + 220 * Math.sin(t * 9), 80, 1], [1400 + 500 * Math.sin(t * 7 + 1), 110, 0.5], [2600, 160, 0.25]].forEach(([f, bw, g], k) => {
			const r = Math.exp((-Math.PI * bw!) / 24000), s = st[k]!, v = src * (1 - r) + 2 * r * Math.cos((2 * Math.PI * f!) / 24000) * s[0]! - r * r * s[1]!;
			s[1] = s[0]!; s[0] = v; y += v * g!;
		});
		x[i] = y;
	}
	return x;
}

/** Colleagues that type at their desks, as OfficeEngine drives them. */
function typists(a: SpatialAudio, layout: FloorLayout, me: () => Vec3, seats: Vec3[]): Step {
	return () => seats.forEach((p, i) => {
		a.updateAgentPosition(`t${i}`, p);
		if (Math.random() < 0.11) a.playKeystroke(`t${i}`, p, Math.hypot(p.x - me().x, p.z - me().z), Math.random() < 0.06 ? "return" : "key");
	});
}

const at = (events: Array<[number, () => void]>): Step => { let i = 0; return (t) => { while (i < events.length && t >= events[i]![0]) events[i++]![1](); }; };
const both = (...s: Step[]): Step => (t, dt) => s.forEach((f) => f(t, dt));

export const scenes: Record<string, Scene> = {
	/** The same steps, one wood hit and one mug in each room, without beds so that the decay can be measured. */
	...Object.fromEntries((["lobby", "corridor", "wing", "coffee", "boss", "weapons", "conf"] as const).map((k): [string, Scene] => [`room-${k}`, {
		seconds: 7.5,
		setup(a, l) {
			(a as unknown as { mix: { beds: GainNode } }).mix.beds.gain.value = 0;
			const box = { lobby: { minX: -4, maxX: 4, minZ: 0, maxZ: 5 }, corridor: { ...l.corridor }, wing: l.rooms[0]!, coffee: l.coffeeRoom, boss: l.bossOffice, weapons: l.weaponsRoom, conf: l.conferenceRoom }[k], c = mid(box);
			return both(walker(a, l, [[c[0], c[1] + 1.5], [c[0], c[1] - 1.6]], 1.6, 1), at((["wood", "ceramic"] as const).map((m, i): [number, () => void] => [4 + i * 1.8, () => a.playImpact({ x: c[0] + 0.6, y: 0.1, z: c[1] - 3 }, 4, m)])));
		},
	}])),
	/** Beds only. */
	beds: { seconds: 20, setup(a, l) { const [x, z] = mid(l.rooms[0]!); return walker(a, l, [[x, z]], 0); } },
	/** Standing still for a long time: air, hum, and the life in the other rooms. */
	...Object.fromEntries((["lobby", "corridor", "wing"] as const).map((k): [string, Scene] => [`idle-${k}`, {
		seconds: 50,
		setup(a, l) { const [x, z] = k === "lobby" ? [2.2, 3] : mid(k === "wing" ? l.rooms[0]! : l.corridor); return walker(a, l, [[x!, z!]], 0); },
	}])),
	/** The same hits beside you, in the corridor behind one wall, and two rooms away, without beds. */
	walls: {
		seconds: 9,
		setup(a, l) {
			(a as unknown as { mix: { beds: GainNode } }).mix.beds.gain.value = 0;
			const r = l.rooms[0]!, [x, z] = mid(r), far = mid(l.rooms.at(-1)!), places = [[x, z - 3], [r.door.pos.x + r.door.normalX * 1.4, r.door.pos.z + 3], far] as const;
			return both(walker(a, l, [[x, z]], 0), at(places.map(([px, pz], i): [number, () => void] => [0.5 + i * 2.5, () => { for (const m of ["plastic", "metal"] as const) a.playImpact({ x: px, y: 0.7, z: pz }, 5, m); }])));
		},
	},
	/** Lobby, corridor, wing, with typists and one conversation: "in play". */
	play: {
		seconds: 40,
		setup(a, l) {
			const r = l.rooms[0]!, d = r.door.pos, c = mid(r), seats = r.desks.slice(0, 3).map((s) => ({ ...s.seatPos, y: 1.2 }));
			let me: Vec3 = { x: 0, y: 1.68, z: 3 };
			const orig = a.updateListener.bind(a); a.updateListener = (p, f, u) => { me = p; orig(p, f, u); };
			const boss = { x: seats[0]!.x, y: 1.25, z: seats[0]!.z };
			return both(
				walker(a, l, [[2.2, 3], [2.2, -3], [0, -5.5], [0, d.z], [d.x - r.door.normalX * 2, d.z], [c[0] + 1.2, c[1] + 1.8]], 3.4, 1),
				typists(a, l, () => me, seats),
				at([[14, () => void a.playPcmBuffer("t0", boss, speech(7), 24000)], [24, () => void a.playPcmBuffer("t0", boss, speech(8), 24000)]]),
			);
		},
	},
	/** One talker in a wing while the listener goes from the corridor to the door and in. */
	doorway: {
		seconds: 14,
		setup(a, l) {
			const r = l.rooms[0]!, d = r.door.pos, c = mid(r), p = { x: c[0], y: 1.3, z: c[1] };
			return both(walker(a, l, [[0, d.z + 8], [0, d.z], [d.x - r.door.normalX * 3, d.z]], 1.3, 1), at([[0.05, () => void a.playPcmBuffer("v", p, speech(13), 24000)]]), () => a.updateAgentPosition("v", p));
		},
	},
	/** Power fails and comes back. */
	power: {
		seconds: 18,
		setup(a, l) {
			const [x, z] = mid(l.rooms[0]!);
			return both(walker(a, l, [[x, z]], 0), at([[3, () => a.playLightFail({ x: x + 1, y: 3.2, z: z - 2 })], [5, () => a.playPowerDown()], [11, () => a.playPowerUp()]]));
		},
	},
	/** One hit of each material, slow then fast. */
	impacts: {
		seconds: 13,
		setup(a, l) {
			const [x, z] = mid(l.rooms[0]!), p = { x, y: 0.7, z: z - 2 };
			return both(walker(a, l, [[x, z]], 0), at((["ceramic", "paper", "plastic", "metal", "wood", "glass"] as const).flatMap((m, i): Array<[number, () => void]> => [[1 + i * 2, () => a.playImpact(p, 1.2, m)], [2 + i * 2, () => a.playImpact(p, 5, m)]])));
		},
	},
	/** Everything at once: the worst case for the limiter and the voice pool. */
	stress: {
		seconds: 8,
		setup(a, l) {
			const [x, z] = mid(l.rooms[0]!), p = { x: x + 0.5, y: 1, z: z - 1 };
			a.setVolume(1);
			let n = 0;
			return both(walker(a, l, [[x, z], [x, z - 60]], 7.2), () => { if (n++ % 4 === 0) { a.playWeaponSwing("gun"); a.playImpact(p, 6, "metal"); a.playImpact(p, 6, "wood"); a.playBodyThud(p, 6); a.playWeaponHit("bat", p, true); } });
		},
	},
	/** 10 s sprint, then stop: breath, cloth, tile and terrazzo at speed. */
	sprint: { seconds: 20, setup(a, l) { return walker(a, l, [[3, 4], [-3, 4], [3, 2.4], [-3, 2.4], [3, 4], [-3, 4], [3, 2.4], [-3, 2.4], [3, 4], [-3, 4], [3, 2.4], [-3, 2.4], [3, 4]], 7.2, 0.5); } },
};

function wav(b: AudioBuffer): string {
	const n = b.length, out = new DataView(new ArrayBuffer(44 + n * 8)), str = (o: number, s: string) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
	str(0, "RIFF"); out.setUint32(4, 36 + n * 8, true); str(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, 3, true); out.setUint16(22, 2, true);
	out.setUint32(24, b.sampleRate, true); out.setUint32(28, b.sampleRate * 8, true); out.setUint16(32, 8, true); out.setUint16(34, 32, true); str(36, "data"); out.setUint32(40, n * 8, true);
	const l = b.getChannelData(0), r = b.getChannelData(1);
	for (let i = 0; i < n; i++) { out.setFloat32(44 + i * 8, l[i]!, true); out.setFloat32(48 + i * 8, r[i]!, true); }
	const u = new Uint8Array(out.buffer); let s = "";
	for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
	return btoa(s);
}

async function renderScene(name: string) {
	// Same numbers on each run.
	let seed = 12345; Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
	const scene = scenes[name]!, ctx = new OfflineAudioContext(2, SR * scene.seconds, SR), audio = new SpatialAudio();
	audio.setVolume(0.8); audio.setMuted(false);
	const layout = buildFloorLayout([], ["alpha", "beta", "gamma"]);
	audio.setLayout(layout);
	audio.startOffline(ctx);
	await audio.sfxReady;
	const dt = 1 / 60, step = scene.setup(audio, layout);
	for (let i = 0; i < scene.seconds * 60; i++) void ctx.suspend(i * dt).then(() => { try { step(i * dt, dt); } catch (e) { console.error(String((e as Error).stack)); } void ctx.resume(); });
	const t0 = performance.now(), buf = await ctx.startRendering();
	return { b64: wav(buf), ms: performance.now() - t0, seconds: scene.seconds };
}
Object.assign(window, { scenes, renderScene });
