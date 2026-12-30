import * as THREE from "three";
import type { CharacterClipName } from "../characterClips.generated.ts";

/**
 * Motion capture for the base poses: walk, run, stand, talk, hold a cup and sit. One small file serves all models,
 * because the Rocketbox clips and characters use the same skeleton (scripts/blender/bake_motion.py). Arms that work
 * on something (keys, folder, wave) stay from the clips inside the model. Without the file those clips stay in use.
 */
export type MotionName = CharacterClipName | "WalkFree" | "SprintFree";
export type Motions = Partial<Record<MotionName, THREE.AnimationClip>>;
type BoneMap = Map<string, { bone: THREE.Bone; restQuat: THREE.Quaternion; restPos: THREE.Vector3 }>;

interface Take {
	name: string;
	rate: number;
	keys: number;
	/** Ground speed in m/s of the loop. */
	speed: number;
	/** Thigh plus calf of the recorded body in metres. */
	leg: number;
	bones: Array<{ name: string; quats: Float32Array }>;
	/** Pelvis in metres, Y up, +Z forward. */
	hips: Float32Array;
}
export type MotionLibrary = Map<string, Take>;

export function parseMotion(data: ArrayBuffer): MotionLibrary {
	const view = new DataView(data);
	if (view.getUint32(0, false) !== 0x4d4f5431) throw new Error("not a motion file");
	const size = view.getUint32(4, true);
	const head = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, size))) as {
		clips: Array<Omit<Take, "bones" | "hips"> & { at: number; bones: Array<[string, boolean]> }>;
	};
	const out: MotionLibrary = new Map();
	for (const c of head.clips) {
		let at = 8 + size + c.at;
		const read = (n: number, unit: number) => {
			const v = new Float32Array(n);
			for (let i = 0; i < n; i++, at += 2) v[i] = view.getInt16(at, true) * unit;
			return v;
		};
		const bones = c.bones.map(([name, moves]) => ({ name, quats: read((moves ? c.keys : 1) * 4, 1 / 32767) }));
		out.set(c.name, { name: c.name, rate: c.rate, keys: c.keys, speed: c.speed, leg: c.leg, bones, hips: read(c.keys * 3, 1e-4) });
	}
	return out;
}

let pending: Promise<MotionLibrary | null> | null = null;
/** Loads once. Resolves to null when the file is missing or broken. */
export function loadMotion(): Promise<MotionLibrary | null> {
	if (typeof document === "undefined") return Promise.resolve(null);
	pending ??= (async () => {
		try {
			const base = import.meta.env.BASE_URL || "./";
			const res = await fetch(`${base.endsWith("/") ? base : `${base}/`}models/motion.bin`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return parseMotion(await res.arrayBuffer());
		} catch (err) {
			console.warn("[characters] motion file not loaded, using the clips in the models", err);
			return null;
		}
	})();
	return pending;
}

/** Speed in m/s and length in seconds of the walk and run loops on this body. */
export interface Pace { walk: number; walkLoop: number; run: number; runLoop: number }

const ARMS = /clavicle|upperarm|forearm|hand|finger/i;
const RIGHT_ARM = /_r_(clavicle|upperarm|forearm|hand|finger)/i;
const key = (trackName: string) => trackName.replace(/\.(quaternion|position)$/, "").replace(/[\s_]+/g, "_").toLowerCase();

/** Stretch and repeat a track so that it loops with a clip of another length. */
function fit(track: THREE.KeyframeTrack, from: number, to: number): THREE.KeyframeTrack {
	if (track.times.length < 2) return track.clone();
	const n = Math.max(1, Math.round(to / from));
	const k = to / (from * n);
	const width = track.values.length / track.times.length;
	const times: number[] = [];
	const values: number[] = [];
	for (let r = 0; r < n; r++) {
		for (let i = r === 0 ? 0 : 1; i < track.times.length; i++) {
			times.push((track.times[i]! + r * from) * k);
			for (let j = 0; j < width; j++) values.push(track.values[i * width + j]!);
		}
	}
	return new (track.constructor as new (n: string, t: number[], v: number[]) => THREE.KeyframeTrack)(track.name, times, values);
}

/**
 * Clips for one body. `modelRoot` must be in its bind pose with current world matrices; `own` are the clips in the model.
 */
export function buildMotions(lib: MotionLibrary, female: boolean, modelRoot: THREE.Object3D, bones: BoneMap, own: readonly THREE.AnimationClip[]): { clips: Motions; pace: Pace } | null {
	const take = (n: string) => lib.get(`${female ? "f" : "m"}_${n}`);
	const pelvis = bones.get("bip01_pelvis");
	const thigh = bones.get("bip01_l_thigh")?.bone;
	const calf = bones.get("bip01_l_calf")?.bone;
	const foot = bones.get("bip01_l_foot")?.bone;
	const walk = take("walk");
	const run = take("run");
	if (!pelvis?.bone.parent || !thigh || !calf || !foot || !walk || !run) return null;
	const at = (b: THREE.Object3D) => modelRoot.worldToLocal(b.getWorldPosition(new THREE.Vector3()));
	const leg = at(thigh).distanceTo(at(calf)) + at(calf).distanceTo(at(foot));
	// Model space to the space of the pelvis parent.
	const toParent = pelvis.bone.parent.matrixWorld.clone().invert().multiply(modelRoot.matrixWorld);
	const turn = new THREE.Quaternion();
	toParent.decompose(new THREE.Vector3(), turn, new THREE.Vector3());
	const find = (n: string) => THREE.AnimationClip.findByName(own as THREE.AnimationClip[], n) ?? null;

	const make = (name: MotionName, t: Take | undefined, seat: THREE.AnimationClip | null, arms?: { clip: THREE.AnimationClip | null; only?: RegExp }): THREE.AnimationClip | undefined => {
		if (!t) return undefined;
		const duration = t.keys / t.rate;
		const keepOwn = arms?.clip ? (arms.only ?? ARMS) : null;
		const tracks: THREE.KeyframeTrack[] = [];
		const times = Array.from({ length: t.keys + 1 }, (_, i) => i / t.rate);
		const q = new THREE.Quaternion();
		for (const b of t.bones) {
			const id = b.name.replace(/\s+/g, "_").toLowerCase();
			const ref = bones.get(id);
			if (!ref || keepOwn?.test(id)) continue;
			const one = b.quats.length === 4;
			const values = new Float32Array(one ? 4 : b.quats.length + 4);
			values.set(b.quats);
			if (!one) {
				// The last key closes the loop on the short side of the sphere.
				const e = b.quats.length;
				const s = b.quats[0]! * b.quats[e - 4]! + b.quats[1]! * b.quats[e - 3]! + b.quats[2]! * b.quats[e - 2]! + b.quats[3]! * b.quats[e - 1]! < 0 ? -1 : 1;
				for (let i = 0; i < 4; i++) values[e + i] = b.quats[i]! * s;
			}
			if (id === "bip01_pelvis") for (let i = 0; i < values.length; i += 4) q.fromArray(values, i).premultiply(turn).toArray(values, i);
			tracks.push(new THREE.QuaternionKeyframeTrack(`${ref.bone.name}.quaternion`, one ? [0] : times, values as unknown as number[]));
		}
		// Hips: scaled by the leg for a standing body. On a chair the seat height of the model's own clip counts.
		const p = new THREE.Vector3();
		const mean = new THREE.Vector3();
		for (let i = 0; i < t.keys; i++) mean.add(p.fromArray(t.hips, i * 3));
		mean.divideScalar(t.keys);
		const rest = new THREE.Vector3();
		const seatTrack = seat?.tracks.find((x) => key(x.name) === "bip01_pelvis" && x.name.endsWith("position"));
		if (seatTrack) {
			const n = seatTrack.values.length / 3;
			for (let i = 0; i < n; i++) rest.add(p.fromArray(seatTrack.values, i * 3));
			rest.divideScalar(n).applyMatrix4(toParent.clone().invert());
		} else rest.copy(mean).multiplyScalar(leg / t.leg);
		const pos = new Float32Array((t.keys + 1) * 3);
		for (let i = 0; i <= t.keys; i++) p.fromArray(t.hips, (i % t.keys) * 3).sub(mean).multiplyScalar(leg / t.leg).add(rest).applyMatrix4(toParent).toArray(pos, i * 3);
		tracks.push(new THREE.VectorKeyframeTrack(`${pelvis.bone.name}.position`, times, pos as unknown as number[]));
		if (arms?.clip && keepOwn) for (const x of arms.clip.tracks) if (keepOwn.test(key(x.name))) tracks.push(fit(x, arms.clip.duration, duration));
		return new THREE.AnimationClip(name, duration, tracks);
	};

	const sit = take("sit");
	const seat = find("SeatedIdle");
	const typing = find("SeatedTyping");
	const wave = find("SeatedAlertWave");
	const clips: Motions = {
		WalkFree: make("WalkFree", walk, null),
		SprintFree: make("SprintFree", run, null),
		WalkCarryFolder: make("WalkCarryFolder", walk, null, { clip: find("WalkCarryFolder") }),
		SprintCarryFolder: make("SprintCarryFolder", run, null, { clip: find("SprintCarryFolder") }),
		StandAtBossDesk: make("StandAtBossDesk", take("stand"), null),
		StandTalking: make("StandTalking", take("talk"), null),
		StandCoffeeHold: make("StandCoffeeHold", take("cup"), null),
	};
	if (seat) {
		clips.SeatedIdle = make("SeatedIdle", sit, seat);
		if (typing) clips.SeatedTyping = make("SeatedTyping", sit, seat, { clip: typing });
		if (wave) clips.SeatedAlertWave = make("SeatedAlertWave", sit, seat, { clip: wave, only: RIGHT_ARM });
		const talk = find("SeatedTalking");
		if (talk) clips.SeatedTalking = make("SeatedTalking", sit, seat, { clip: talk });
	}
	for (const k of Object.keys(clips) as MotionName[]) if (!clips[k]) delete clips[k];
	return { clips, pace: { walk: walk.speed * leg / walk.leg, walkLoop: walk.keys / walk.rate, run: run.speed * leg / run.leg, runLoop: run.keys / run.rate } };
}
