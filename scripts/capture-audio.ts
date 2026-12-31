/**
 * Audio evidence from any build: records what the game sends to the speakers, in real time, without playing it.
 *   bun scripts/capture-audio.ts --web dist/web --out <dir> [--only lobby-idle,weapon-hits] [--list]
 * Writes <scene>.wav (32-bit float), <scene>.png (spectrogram) and loudness.csv.
 * The tap is an AudioWorklet on the audio thread, served from the game's own origin, so the production CSP
 * stays active and a busy main thread cannot drop samples. Speech is off (needs a model download).
 */
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GPU_ARGS, chromium, getViews, gpuLock, openOffice, serveWeb } from "./lib-harness.ts";
import { ROOT, arg, attachEngine, focusGame, run, withInit } from "./lib-evidence.ts";

const OUT = resolve(arg("out", join(ROOT, "tmp-audio")));
const WORKLET = `registerProcessor("tap", class extends AudioWorkletProcessor {
	constructor() { super(); this.b = new Float32Array(8192); this.n = 0; }
	process([input]) {
		const l = input[0], r = input[1] || l, len = l ? l.length : 128;
		for (let i = 0; i < len; i++) { this.b[this.n++] = l ? l[i] : 0; this.b[this.n++] = r ? r[i] : 0; }
		if (this.n === 8192) { this.port.postMessage({ end: currentFrame + len, b: this.b }, [this.b.buffer]); this.b = new Float32Array(8192); this.n = 0; }
		return true;
	}
});`;
/** Everything that is connected to a speaker output is also connected to the tap. */
const TAP = `(() => {
	const T = window.__TAP = { chunks: [], ctx: null, error: null, contexts: 0 };
	const connect = AudioNode.prototype.connect, taps = new Map();
	const tapFor = (ctx) => {
		if (!taps.has(ctx)) taps.set(ctx, (async () => {
			await ctx.audioWorklet.addModule("/p/office/__tap.js");
			const n = new AudioWorkletNode(ctx, "tap", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" });
			if (++T.contexts === 1) { T.ctx = ctx; n.port.onmessage = (e) => T.chunks.push(e.data); }
			connect.call(n, ctx.destination); // silent output, keeps the node running
			return n;
		})());
		return taps.get(ctx);
	};
	AudioNode.prototype.connect = function (dest, ...rest) {
		const r = connect.call(this, dest, ...rest);
		if (dest instanceof AudioDestinationNode && !(this.context instanceof OfflineAudioContext)) tapFor(this.context).then((n) => connect.call(this, n), (e) => { T.error = String(e); });
		return r;
	};
})();`;

let page: any;
const sleep = (ms: number) => Bun.sleep(ms);
const debug = (fn: string, ...a: any[]) => page.evaluate(([fn, a]: any) => (window as any).__PULSAR_OFFICE_DEBUG__[fn](...a), [fn, a]);
const hold = async (k: string, ms: number) => { await page.keyboard.down(k); await sleep(ms); await page.keyboard.up(k); };
const click = async (ms = 40) => { await page.mouse.down(); await sleep(ms); await page.mouse.up(); };

interface Scene { shows: string; needs: RegExp; prepare(): Promise<void>; play(): Promise<void> }
let victim: { id: string; at: number[]; chest: number[] };
const aimAtVictim = async () => {
	const h = await page.evaluate((id: string) => (window as any).__ENGINE.getAgentHeadPos(id), victim.id);
	await debug("setCamera", victim.at, h ? [h.x, h.y - 0.1, h.z] : victim.chest);
};
const SCENES: Record<string, Scene> = {
	"lobby-idle": { shows: "standing still in the lobby: room tone, plus any agent that walks by", needs: /./,
		prepare: () => debug("setCamera", [3.4, 1.68, 3.8], [0, 1.4, -4]), play: () => sleep(7000) },
	"lobby-walk": { shows: "walking on lobby stone, forward and back", needs: /playFootstep:stone/,
		prepare: () => debug("setCamera", [3.4, 1.68, 3.8], [3.4, 1.5, -4]),
		play: async () => { for (const k of ["KeyW", "KeyS", "KeyW", "KeyS"]) await hold(k, 1750); } },
	"corridor-walk": { shows: "walking on corridor carpet past the wings", needs: /playFootstep:carpet/,
		prepare: () => debug("setCamera", [0.3, 1.68, -7], [0, 1.5, -40]), play: () => hold("KeyW", 7500) },
	"wing-typing": { shows: "standing behind a typing agent in a wing", needs: /playKeystroke/,
		prepare: async () => { const v = (await getViews(page)).desk!; await debug("setCamera", v[0], v[1]); }, play: () => sleep(8000) },
	"weapon-hits": { shows: "gun 2 shots, saw 2 slashes, bat light and charged hit on one agent", needs: /playWeaponSwing=6 (.* )?playWeaponHit=/,
		prepare: async () => {
			victim = await page.evaluate(() => {
				const D = (window as any).__PULSAR_OFFICE_DEBUG__, l = D.getLayout();
				const p = D.getAgentPositions().filter((a: any) => a.locomotion === "seated").at(-1);
				const d = l.rooms.flatMap((r: any) => r.desks).find((d: any) => d.agentId === p.agentId);
				const fx = d.terminalPos.x - d.seatPos.x, fz = d.terminalPos.z - d.seatPos.z, n = Math.hypot(fx, fz);
				return { id: p.agentId, at: [d.seatPos.x - (fx / n) * 1.8 + (fz / n) * 0.7, 1.68, d.seatPos.z - (fz / n) * 1.8 - (fx / n) * 0.7], chest: [d.seatPos.x, 1.1, d.seatPos.z] };
			});
			await aimAtVictim();
		},
		play: async () => {
			for (const [kind, ms] of [["gun", 40], ["gun", 40], ["saw", 40], ["saw", 40], ["bat", 60], ["bat", 420]] as const) {
				await debug("equipWeapon", kind); await sleep(450);
				await aimAtVictim(); await click(ms); await sleep(kind === "bat" ? 1500 : 750);
				// A knock-out opens a dialog; Escape spares the agent.
				if (!(await page.evaluate(() => Boolean(document.pointerLockElement)))) { await page.keyboard.press("Escape"); await sleep(250); await debug("equipWeapon", null); await focusGame(page); await sleep(150); }
			}
			await debug("equipWeapon", null);
		} },
	"wall-falls": { shows: "bat 3 charged blows on a wall, then a whole section and a desk come down", needs: /playWallBreak=/,
		prepare: async () => {
			await page.evaluate(() => {
				const w = window as any, e = w.__ENGINE, walls = e.walls.damage.walls.filter((q: any) => !q.alongX && q.y0 === 0 && q.length > 3 && !q.backed[5] && Math.abs(q.mid) < 3), at = walls[1];
				w.__WALL = at.index;
				const side = -Math.sign(at.mid);
				e.player.teleport(at.mid + side * 1.1, at.u0 + at.length / 2, side < 0 ? -Math.PI / 2 : Math.PI / 2, -0.2);
				w.__PULSAR_OFFICE_DEBUG__.equipWeapon("bat");
			});
			await sleep(700);
		},
		play: async () => {
			for (let i = 0; i < 3; i++) { await click(600); await sleep(900); }
			await page.evaluate(async () => {
				const w = window as any, e = w.__ENGINE, at = e.walls.damage.walls[w.__WALL], d = e.camera.position.clone().set(Math.sign(at.mid), 0, 0);
				for (let u = 0.2; u < at.length; u += 0.45) {
					e.walls.strike({ wall: at, u, v: 0.3, point: { x: at.mid, y: 0.3, z: at.u0 + u }, normal: { x: -d.x, y: 0, z: 0 }, dist: 1, concrete: false }, d, "heavy");
					await new Promise((r) => setTimeout(r, 40));
				}
			});
			await sleep(3500);
			await debug("equipWeapon", null);
		} },
};
if (process.argv.includes("--list")) { for (const [n, s] of Object.entries(SCENES)) console.log(`${n.padEnd(16)} ${s.shows}`); process.exit(0); }
const only = arg("only").split(",").filter(Boolean);
const unknown = only.filter((n) => !SCENES[n]);
if (unknown.length) throw new Error(`unknown scene: ${unknown.join(", ")} (use --list)`);

function wav(pcm: Float32Array, rate: number): Uint8Array {
	const h = Buffer.alloc(44);
	h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
	h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 8, 28);
	h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write("data", 36); h.writeUInt32LE(pcm.byteLength, 40);
	return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}
const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity);

await mkdir(OUT, { recursive: true });
const server = serveWeb(resolve(arg("web", join(ROOT, "dist/web"))));
// Playwright cannot intercept worklet scripts, so a front server adds the tap to the game's own origin.
const front = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (req.url.endsWith("/__tap.js") ? new Response(WORKLET, { headers: { "Content-Type": "text/javascript" } }) : server.fetch(req)) });
const release = await gpuLock();
const t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(1);
const errors: string[] = [], jobs: Array<Promise<any>> = [];
// Normal frame pacing: the game must run in real time here, and the machine is shared.
const browser = await chromium.launch({ headless: true, args: GPU_ARGS.filter((a) => !/vsync|frame-rate/.test(a)) });
try {
	page = await openOffice(withInit(browser, [TAP]),
		`http://127.0.0.1:${front.port}`, 640, 360, 1, errors);
	await attachEngine(page);
	// From here the game runs live, and every play*() call of the audio engine is counted per scene.
	await page.evaluate(() => {
		const w = window as any, a = w.__ENGINE.audio; void w.__H.sample(1e9);
		w.__CALLS = {};
		for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(a))) if (/^play[A-Z]/.test(k) && k !== "playSample") {
			const f = a[k]; a[k] = function (...x: any[]) { const n = /Footstep|Jump|Land/.test(k) ? `${k}:${x.find((v) => typeof v === "string" && /carpet|stone|tile/.test(v)) ?? ""}` : k; w.__CALLS[n] = (w.__CALLS[n] ?? 0) + 1; return f.apply(this, x); };
		}
	});
	await focusGame(page);
	// Wait for the tap and for the sample downloads to come to rest.
	let last = -1, calm = 0;
	for (const end = Date.now() + 15_000; calm < 3; await sleep(150)) {
		const s = await page.evaluate(() => { const T = (window as any).__TAP; return { n: T.chunks.length, err: T.error, state: T.ctx?.state, sfx: (window as any).__ENGINE.audio.sfxBuffers?.size ?? 0 }; });
		if (s.err) throw new Error(`audio tap: ${s.err}`);
		calm = s.n > 0 && s.sfx === last ? calm + 1 : 0; last = s.sfx;
		if (Date.now() > end) throw new Error(`audio did not start: ${JSON.stringify(s)}`);
	}
	console.log(`ready ${secs()}s, ${last} samples loaded`);
	for (const [name, sc] of Object.entries(SCENES)) {
		if (only.length && !only.includes(name)) continue;
		await sc.prepare();
		await sleep(1300); // zone cross-fade
		await page.evaluate(() => { const w = window as any; w.__TAP.chunks = []; w.__CALLS = {}; w.__T = { real: w.__H.realNow(), ctx: w.__TAP.ctx.currentTime, frames: w.__ENGINE.renderer?.info.render.frame ?? 0 }; });
		await sc.play();
		const r = await page.evaluate(async () => {
			const w = window as any, T = w.__TAP, real = (w.__H.realNow() - w.__T.real) / 1000, audio = T.ctx.currentTime - w.__T.ctx, c = T.chunks as Array<{ end: number; b: Float32Array }>;
			let gaps = 0;
			for (let i = 1; i < c.length; i++) if (c[i]!.end - c[i - 1]!.end !== 4096) gaps++;
			const all = new Float32Array(c.reduce((n, x) => n + x.b.length, 0));
			let o = 0; for (const x of c) { all.set(x.b, o); o += x.b.length; }
			T.chunks = [];
			const url: string = await new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result as string); f.readAsDataURL(new Blob([all])); });
			return { pcm: url.slice(url.indexOf(",") + 1), rate: T.ctx.sampleRate, real, audio, gaps, calls: { ...w.__CALLS }, contexts: T.contexts };
		});
		console.log(`recorded ${name} @${secs()}s`);
		jobs.push((async () => {
			const buf = Buffer.from(r.pcm, "base64"), pcm = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
			let peak = 0, sum = 0, dcL = 0, jumps = 0;
			for (let i = 0; i < pcm.length; i++) { const v = pcm[i]!; peak = Math.max(peak, Math.abs(v)); sum += v * v; if (!(i & 1)) dcL += v; }
			// Share of 50 ms windows below -80 dBFS.
			const win = Math.round(r.rate / 20) * 2; let quiet = 0, wins = 0;
			for (let i = 0; i + win <= pcm.length; i += win, wins++) { let s = 0; for (let j = i; j < i + win; j++) s += pcm[j]! ** 2; if (db(Math.sqrt(s / win)) < -80) quiet++; }
			const file = join(OUT, `${name}.wav`);
			await Bun.write(file, wav(pcm, r.rate));
			const [e] = await Promise.all([
				run(["ffmpeg", "-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"]),
				run(["ffmpeg", "-y", "-v", "error", "-i", file, "-lavfi", "showspectrumpic=s=1400x640:mode=combined:color=magma:scale=log:fscale=log:drange=100:legend=1", "-frames:v", "1", "-update", "1", join(OUT, `${name}.png`)]),
			]);
			const s = e.slice(e.lastIndexOf("Summary:")), num = (re: RegExp) => Number(s.match(re)?.[1] ?? NaN);
			const calls = Object.entries(r.calls).map(([k, v]) => `${k}=${v}`).join(" "), rms = db(Math.sqrt(sum / pcm.length));
			// Audio time that falls behind real time means the audio device starved.
			const lag = (r.real - r.audio) * 1000;
			const problems = [rms < -75 && "silent", quiet / wins > 0.5 && "mostly silent", r.gaps && `${r.gaps} tap gaps`, Math.abs(lag) > 150 && `audio clock off by ${lag.toFixed(0)} ms`, !(sc.needs.source === "." || sc.needs.test(calls)) && `expected sound ${sc.needs.source} did not play`].filter(Boolean);
			return { scene: name, seconds: (pcm.length / 2 / r.rate).toFixed(2), integrated_lufs: num(/I:\s+(-?[\d.]+|-inf) LUFS/), range_lu: num(/LRA:\s+(-?[\d.]+) LU/), true_peak_dbtp: num(/Peak:\s+(-?[\d.]+|-inf) dBFS/),
				sample_peak_dbfs: db(peak).toFixed(1), rms_dbfs: rms.toFixed(1), silent_windows_pct: ((quiet / wins) * 100).toFixed(0), clock_lag_ms: lag.toFixed(0), tap_gaps: r.gaps, result: problems.length ? `FAILED ${problems.join("; ")}` : "ok", sounds: calls || "none" };
		})());
	}
} finally {
	await Promise.race([browser.close(), Bun.sleep(2500)]);
	front.stop(true);
	server.stop(true);
	release();
}
const rows = await Promise.all(jobs);
// A run with --only updates its own rows and keeps the others.
const table = Bun.file(join(OUT, "loudness.csv")), keys = Object.keys(rows[0] ?? {});
const old = (await table.exists()) ? (await table.text()).trim().split("\n").slice(1) : [];
const lines = new Map([...old.map((l) => [l.split(",")[0]!, l] as const), ...rows.map((r) => [r.scene, keys.map((k) => r[k]).join(",")] as const)]);
await Bun.write(table, [keys.join(","), ...Object.keys(SCENES).filter((n) => lines.has(n)).map((n) => lines.get(n))].join("\n") + "\n");
console.table(rows.map(({ sounds, ...r }) => r));
for (const r of rows) console.log(`${r.scene}: ${r.sounds}`);
console.log(`done ${secs()}s -> ${OUT} page errors=${errors.length}`, errors.slice(0, 4));
process.exit(errors.length || rows.some((r) => r.result !== "ok") ? 1 : 0);
