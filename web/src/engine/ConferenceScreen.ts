/**
 * The wall screens of the conference rooms. Every state goes through one grid, one type family and four sizes.
 * A person reads a screen from 3 to 8 m, so the smallest text is 4 percent of the screen height.
 */
import * as THREE from "three";
import type { ConferenceScreenContent, ConferenceScreenTask, MeetingState, WorkMetric } from "../../../src/shared/types.ts";

export const SCREEN_W_M = 5.0;
export const SCREEN_H_M = 2.42;
const W = 1280;
const H = Math.round((W * SCREEN_H_M) / SCREEN_W_M);
const SCALE = 2; // 2560 px across 5 m

const FAMILY = '"SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';
const S = 26, M = 36, L = 60, XL = 124;
/** Height of a capital letter, as a part of the font size. Vertical distances are measured from capitals. */
const CAP = 0.73;
const cap = (size: number) => size * CAP;

const EDGE = 52;
const GUTTER = 48;
const INNER = W - EDGE * 2;
const RAIL_W = 336;
const MAIN_W = INNER - RAIL_W - GUTTER;
const RAIL_X = W - EDGE - RAIL_W;

const INK = {
	glass: "#020504",
	ivory: "#dce4cf",
	green: "#86bd9c",
	dim: "#5b8f74",
	line: "#28483a",
	amber: "#e2a94c",
	red: "#e8705a",
};

// --- Text fitting. Pure: the caller gives the function that measures. ---

export type Measure = (text: string) => number;
const clean = (text: unknown) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "");
const closeWith = (text: string) => `${text.replace(/[\s.,;:·&/_—–-]+$/u, "")}…`;

/** Pieces of a word that is wider than a line: breaks after / - _ . first, and inside a piece only when it must. */
function splitWord(word: string, max: number, measure: Measure): string[] {
	const out: string[] = [];
	let line = "";
	for (const part of word.match(/[^/\-_.]*[/\-_.]+|[^/\-_.]+$/g) ?? [word]) {
		if (measure(line + part) <= max) {
			line += part;
			continue;
		}
		if (line) out.push(line);
		line = "";
		for (const ch of part) {
			if (line && measure(line + ch) > max) {
				out.push(line);
				line = "";
			}
			line += ch;
		}
	}
	if (line) out.push(line);
	return out;
}

/** Wraps at words into at most `maxLines` lines. Text that does not fit ends with an ellipsis after a whole word. */
export function wrapText(raw: unknown, max: number, maxLines: number, measure: Measure): string[] {
	const text = clean(raw);
	if (!text || maxLines < 1) return [];
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		const joined = line ? `${line} ${word}` : word;
		if (measure(joined) <= max) {
			line = joined;
			continue;
		}
		if (line) lines.push(line);
		const pieces = measure(word) <= max ? [word] : splitWord(word, max, measure);
		lines.push(...pieces.slice(0, -1));
		line = pieces[pieces.length - 1]!;
	}
	if (line) lines.push(line);
	if (lines.length <= maxLines) return lines;
	const kept = lines.slice(0, maxLines);
	let last = kept[maxLines - 1]!;
	while (measure(closeWith(last)) > max) {
		const cut = last.lastIndexOf(" ");
		last = cut > 0 ? last.slice(0, cut) : [...last].slice(0, -1).join("");
		if (!last) break;
	}
	kept[maxLines - 1] = closeWith(last);
	return kept;
}

export const fitText = (raw: unknown, max: number, measure: Measure): string => wrapText(raw, max, 1, measure)[0] ?? "";

// --- What a screen shows ---

export interface HuddleInfo {
	leadName: string;
	project: string;
	subagents: Array<{ role: string; label: string }>;
}
export type ScreenState =
	| { kind: "standby"; room: string; seats: number }
	| { kind: "meeting"; room: string; meeting: MeetingState; people: string[] }
	| { kind: "board"; room: string; content: ConferenceScreenContent; lead?: string; team?: number };

/** The board of a team that sent no content of its own. It shows only what is known: who works on what. */
export function huddleBoard(room: string, h: HuddleInfo): ScreenState {
	return {
		kind: "board",
		room,
		lead: h.leadName,
		team: h.subagents.length + 1,
		content: {
			roomKey: room,
			title: h.project,
			statusText: "In session",
			tasks: h.subagents.map((s, i) => ({ id: `sub-${i}`, title: s.label, status: "active", owner: s.role })),
			updatedAt: 0,
		},
	};
}

/** Same key, same picture. The time of an update is not on the screen, so it is not in the key. */
export const screenKey = (state: ScreenState): string => JSON.stringify(state, (k, v) => (k === "updatedAt" || k === "at" ? undefined : v));

type Status = ConferenceScreenTask["status"];
const ORDER: Status[] = ["blocked", "active", "todo", "done"];
const STATUS: Record<Status, { word: string; mark: string; text: string }> = {
	blocked: { word: "BLOCKED", mark: INK.red, text: INK.ivory },
	active: { word: "ACTIVE", mark: INK.ivory, text: INK.ivory },
	todo: { word: "TO DO", mark: INK.dim, text: INK.green },
	done: { word: "DONE", mark: INK.dim, text: INK.green },
};
const statusOf = (t: ConferenceScreenTask): Status => (t.status in STATUS ? t.status : "todo");

// --- Drawing ---

type Ctx = CanvasRenderingContext2D;
interface Pen {
	ctx: Ctx;
	measure(size: number, bold?: boolean): Measure;
	/** `top` is the top of the capitals. */
	text(text: string, x: number, top: number, size: number, color: string, opts?: { bold?: boolean; right?: boolean }): number;
	rule(x: number, y: number, w: number, color?: string): void;
	box(x: number, y: number, w: number, h: number, color: string): void;
}

function makePen(ctx: Ctx): Pen {
	const font = (size: number, bold?: boolean) => {
		ctx.font = `${bold ? 700 : 500} ${size}px ${FAMILY}`;
	};
	const box: Pen["box"] = (x, y, w, h, color) => {
		ctx.fillStyle = color;
		ctx.fillRect(x, y, w, h);
	};
	return {
		ctx,
		box,
		measure: (size, bold) => (t) => {
			font(size, bold);
			return ctx.measureText(t).width;
		},
		text(t, x, top, size, color, { bold, right } = {}) {
			font(size, bold);
			ctx.textAlign = right ? "right" : "left";
			ctx.textBaseline = "alphabetic";
			ctx.fillStyle = color;
			ctx.fillText(t, x, top + cap(size));
			return ctx.measureText(t).width;
		},
		rule: (x, y, w, color = INK.line) => box(x, y, w, 2, color),
	};
}

/** Four shapes, so that a state reads without its colour: triangle, half square, open square, square with a tick. */
function mark(p: Pen, status: Status, x: number, top: number, size: number): void {
	const { ctx } = p;
	const color = STATUS[status].mark;
	ctx.fillStyle = ctx.strokeStyle = color;
	ctx.lineWidth = size * 0.13;
	const e = ctx.lineWidth / 2;
	if (status === "blocked") {
		ctx.beginPath();
		ctx.moveTo(x + size / 2, top);
		ctx.lineTo(x + size, top + size);
		ctx.lineTo(x, top + size);
		ctx.fill();
		return;
	}
	if (status === "done") {
		ctx.fillRect(x, top, size, size);
		ctx.strokeStyle = INK.glass;
		ctx.beginPath();
		ctx.moveTo(x + size * 0.22, top + size * 0.52);
		ctx.lineTo(x + size * 0.43, top + size * 0.73);
		ctx.lineTo(x + size * 0.79, top + size * 0.27);
		ctx.stroke();
		return;
	}
	ctx.strokeRect(x + e, top + e, size - e * 2, size - e * 2);
	if (status === "active") ctx.fillRect(x, top, size / 2, size);
}

/** Room and state, the title, one optional line below it, and the rule. Returns the top of the body. */
function header(p: Pen, o: { left: string; right: string; rightColor?: string; title: string; sub?: string }): number {
	const right = fitText(o.right.toUpperCase(), INNER * 0.42, p.measure(S, true));
	const rw = right ? p.text(right, W - EDGE, EDGE, S, o.rightColor ?? INK.green, { bold: true, right: true }) : 0;
	p.text(fitText(o.left.toUpperCase(), INNER - rw - GUTTER, p.measure(S)), EDGE, EDGE, S, INK.dim);
	let y = EDGE + cap(S) + 30;
	const title = clean(o.title) || "Untitled";
	if (p.measure(L, true)(title) <= INNER) {
		p.text(title, EDGE, y, L, INK.ivory, { bold: true });
		y += cap(L);
	} else {
		const lines = wrapText(title, INNER, 2, p.measure(M, true));
		lines.forEach((t, i) => p.text(t, EDGE, y + i * 44, M, INK.ivory, { bold: true }));
		y += cap(M) + (lines.length - 1) * 44;
	}
	if (o.sub) {
		y += 24;
		p.text(fitText(o.sub, INNER, p.measure(S)), EDGE, y, S, INK.green);
		y += cap(S);
	}
	p.rule(EDGE, y + 28, INNER);
	return y + 30;
}

/** One or two lines at the bottom margin: a label and its text. Returns the bottom of the body. */
function footer(p: Pen, label: string, raw: string | undefined, color: string): number {
	const x = EDGE + (label ? p.measure(S, true)(`${label}  `) : 0);
	const lines = wrapText(raw, W - EDGE - x, 2, p.measure(S));
	if (!lines.length) return H - EDGE;
	const top = H - EDGE - cap(S) - (lines.length - 1) * 36;
	p.text(label, EDGE, top, S, color, { bold: true });
	lines.forEach((t, i) => p.text(t, x, top + i * 36, S, INK.ivory));
	p.rule(EDGE, top - 28, INNER);
	return top - 28;
}

/** Space between a rule and the capitals below it. */
const PAD = 30;
const ROW_ROOMY = 84;
const ROW_TIGHT = 42;

/** Few tasks get two lines each; many get one line each, below a count that also explains the marks. */
function taskList(p: Pen, tasks: ConferenceScreenTask[], y0: number, y1: number): void {
	const sorted = [...tasks].sort((a, b) => ORDER.indexOf(statusOf(a)) - ORDER.indexOf(statusOf(b)));
	const room = y1 - y0;
	if (sorted.length * ROW_ROOMY <= room) {
		const layout = (big: boolean) => {
			const size = big ? L : M, lead = big ? 62 : 44, low = big ? 20 : 13;
			const x = EDGE + (big ? 76 : 52);
			const cell = (room - PAD) / sorted.length;
			const spare = cell - PAD - cap(size) - low - cap(S);
			const maxLines = Math.max(1, Math.min(3, 1 + Math.floor(spare / lead)));
			const wrapped = sorted.map((t) => wrapText(t.title, EDGE + MAIN_W - x, 9, p.measure(size, big)));
			return { size, lead, low, x, cell, big, maxLines, fits: wrapped.every((w) => w.length <= maxLines) };
		};
		const large = layout(true);
		const { size, lead, low, x, cell, big, maxLines } = sorted.length <= 2 && large.fits ? large : layout(false);
		sorted.forEach((t, i) => {
			const st = statusOf(t);
			const lines = wrapText(t.title, EDGE + MAIN_W - x, maxLines, p.measure(size, big));
			const top = y0 + PAD + cell * i;
			if (i && cell > 100 && !big) p.rule(EDGE, top - PAD, MAIN_W);
			mark(p, st, EDGE, top, cap(size));
			lines.forEach((s, k) => p.text(s, x, top + k * lead, size, STATUS[st].text, { bold: big }));
			const under = top + cap(size) + (lines.length - 1) * lead + low;
			const w = p.text(STATUS[st].word, x, under, S, st === "blocked" ? INK.red : INK.dim, { bold: true });
			const owner = fitText(t.owner, MAIN_W - (x - EDGE) - w - 32, p.measure(S));
			if (owner) p.text(owner, x + w + 32, under, S, INK.green);
		});
		return;
	}
	// Count line, rows, and one line for what is left over.
	let lines = Math.max(2, Math.floor((room - PAD) / ROW_TIGHT));
	const rest = sorted.length > lines - 1 ? sorted.length - (lines - 2) : 0;
	const shown = sorted.slice(0, sorted.length - rest);
	lines = shown.length + 1 + (rest ? 1 : 0);
	const pitch = Math.min(56, (room - PAD) / lines);
	const at = (i: number) => y0 + PAD + i * pitch;
	const g = cap(S);
	let x = EDGE;
	for (const st of ORDER) {
		const n = sorted.filter((t) => statusOf(t) === st).length;
		if (!n) continue;
		mark(p, st, x, at(0), g);
		x += g + 10;
		x += p.text(`${n} ${STATUS[st].word}`, x, at(0), S, st === "blocked" ? INK.red : INK.dim, { bold: true }) + 24;
	}
	const ownerW = p.measure(S)("0".repeat(12));
	const hasOwner = shown.some((t) => clean(t.owner));
	const tx = EDGE + g + 18;
	shown.forEach((t, i) => {
		const st = statusOf(t);
		const y = at(i + 1);
		mark(p, st, EDGE, y, g);
		p.text(fitText(t.title, MAIN_W - (tx - EDGE) - (hasOwner ? ownerW + 24 : 0), p.measure(S)), tx, y, S, STATUS[st].text);
		const owner = fitText(t.owner, ownerW, p.measure(S));
		if (owner) p.text(owner, EDGE + MAIN_W - ownerW, y, S, INK.dim);
	});
	if (rest) p.text(`+ ${rest} more`, tx, at(lines - 1), S, INK.dim);
}

/** A bar of equal parts. `filled` may be a fraction of a part. */
function segments(p: Pen, x: number, y: number, w: number, count: number, filled: number, color: string): void {
	const gap = 4;
	const cw = (w - gap * (count - 1)) / count;
	for (let i = 0; i < count; i++) {
		const cx = x + i * (cw + gap);
		p.box(cx, y, cw, 16, INK.line);
		const part = Math.max(0, Math.min(1, filled - i));
		if (part > 0) p.box(cx, y, cw * part, 16, color);
	}
}

/** The one large number of a screen. A percentage needs no word below it, and a plain count needs no bar. */
function numeral(p: Pen, y: number, big: string, unit: string, count: number, filled: number): number {
	let top = y + PAD;
	const fits = p.measure(XL, true)(big) <= RAIL_W;
	p.text(big, RAIL_X - (fits ? 6 : 0), top, fits ? XL : L, INK.ivory, { bold: true });
	top += cap(XL) + 20;
	if (unit) {
		p.text(unit, RAIL_X, top, S, INK.dim, { bold: true });
		top += cap(S) + 18;
	}
	if (count) {
		segments(p, RAIL_X, top, RAIL_W, count, filled, INK.green);
		top += 16 + 26;
	}
	return top;
}

const toneOf = (m: WorkMetric) => (m.status === "bad" ? INK.red : m.status === "warn" ? INK.amber : INK.ivory);

function trendLine(p: Pen, series: number[], x: number, y: number, w: number, h: number): void {
	const lo = Math.min(...series), span = Math.max(...series) - lo || 1;
	const { ctx } = p;
	const px = (i: number) => x + (w - 8) * (i / (series.length - 1));
	const py = (v: number) => y + h - ((v - lo) / span) * h;
	ctx.strokeStyle = INK.green;
	ctx.lineWidth = 3;
	ctx.lineJoin = "round";
	ctx.beginPath();
	series.forEach((v, i) => (i ? ctx.lineTo(px(i), py(v)) : ctx.moveTo(px(i), py(v))));
	ctx.stroke();
	p.box(px(series.length - 1) - 5, py(series[series.length - 1]!) - 5, 10, 10, INK.ivory);
}

const urgency = (m: WorkMetric) => (m.status === "bad" ? 0 : m.status === "warn" ? 1 : 2);
/** An alarm mark goes with the colour, so that the state reads without it. */
const valueOf = (m: WorkMetric) => `${urgency(m) < 2 ? "! " : ""}${clean(m.value)}`;
const trendOf = (m: WorkMetric) => (Array.isArray(m.trend) ? m.trend : []).filter((v) => Number.isFinite(v)).slice(-24);

/** Whole words only: a label with no room for its first word is left out. */
const labelText = (p: Pen, m: WorkMetric, max: number): string => {
	const label = clean(m.label).toUpperCase(), measure = p.measure(S);
	return measure(`${label.split(" ")[0]}…`) <= max || measure(label) <= max ? fitText(label, max, measure) : "";
};
/** A number that loses digits is a different number, so a long value gets smaller type and then the full width. */
function valueText(p: Pen, m: WorkMetric, sizes: number[], max: number, full: number): [string, number] {
	const value = valueOf(m);
	const size = sizes.find((z) => p.measure(z, true)(value) <= max) ?? S;
	const measure = p.measure(size, true);
	const first = `${urgency(m) < 2 ? "! " : ""}${clean(m.value).split(" ")[0]}…`;
	return [fitText(value, measure(first) <= max ? max : full, measure), size];
}

/** The rail: label above value with the trend at the right. When cells are low, one line each, alarms first. */
function metricList(p: Pen, metrics: WorkMetric[], x: number, w: number, y0: number, y1: number, topRule: boolean): void {
	const room = y1 - y0;
	const roomy = metrics.length * 78 <= room;
	const slots = Math.max(1, Math.floor(room / ROW_TIGHT));
	const cut = !roomy && metrics.length > slots;
	const list = cut ? [...metrics].sort((a, b) => urgency(a) - urgency(b)).slice(0, slots > 1 ? slots - 1 : 1) : metrics;
	const cell = room / (cut && slots > 1 ? slots : list.length);
	list.forEach((m, i) => {
		const top = y0 + cell * i;
		if (i || topRule) p.rule(x, top - 1, w);
		if (!roomy) {
			const y = top + (cell - cap(S)) / 2;
			const vw = p.text(valueText(p, m, [S], w * 0.7, w)[0], x + w, y, S, toneOf(m), { bold: true, right: true });
			p.text(labelText(p, m, w - vw - 20), x, y, S, INK.dim);
			return;
		}
		const low = cell > 100 ? 18 : 13;
		const block = cap(S) + low + cap(M);
		const y = cell > 120 ? top + PAD : top + (cell - block) / 2;
		const delta = fitText(m.delta, w * 0.4, p.measure(S));
		const dw = delta ? p.text(delta, x + w, y, S, INK.green, { right: true }) : 0;
		p.text(labelText(p, m, w - dw - 20), x, y, S, INK.dim);
		const [value, size] = valueText(p, m, [M, S], w, w);
		const vw = p.text(value, x, y + block - cap(size), size, toneOf(m), { bold: true });
		const trend = trendOf(m);
		const tw = Math.min(140, w - vw - 28);
		if (trend.length > 2 && tw > 60) trendLine(p, trend, x + w - tw, y + block - cap(M), tw, cap(M));
	});
	if (cut && slots > 1) p.text(`+ ${metrics.length - list.length} more`, x, y0 + cell * list.length + (cell - cap(S)) / 2, S, INK.dim);
}

/** Numbers without tasks take the main area: columns with a large value and a wide trend. */
function metricColumns(p: Pen, metrics: WorkMetric[], w: number, y0: number, y1: number): void {
	const wide = w > MAIN_W ? 3 : 2;
	const cols = Math.min(wide, metrics.length);
	const rows = Math.min(2, Math.ceil(metrics.length / cols));
	const cw = (w - GUTTER * (cols - 1)) / cols;
	const cell = (y1 - y0) / rows;
	metrics.slice(0, cols * rows).forEach((m, i) => {
		const x = EDGE + (i % cols) * (cw + GUTTER);
		const row = Math.floor(i / cols);
		const top = y0 + row * cell + PAD;
		if (row) p.rule(x, top - PAD, cw);
		const delta = fitText(m.delta, cw * 0.4, p.measure(S));
		const dw = delta ? p.text(delta, x + cw, top, S, INK.green, { right: true }) : 0;
		p.text(labelText(p, m, cw - dw - 20), x, top, S, INK.dim);
		const [value, size] = valueText(p, m, [L, M, S], cw, cw);
		const vy = top + cap(S) + 26;
		p.text(value, x, vy, size, toneOf(m), { bold: true });
		const trend = trendOf(m);
		const ty = vy + cap(L) + 32;
		const th = Math.min(110, y0 + (row + 1) * cell - PAD - ty);
		if (trend.length > 2 && th > 24) trendLine(p, trend, x, ty, cw, th);
	});
}

function drawBoard(p: Pen, s: Extract<ScreenState, { kind: "board" }>): void {
	const c = s.content;
	const tasks = (Array.isArray(c.tasks) ? c.tasks : []).filter((t) => clean(t?.title));
	const metrics = (Array.isArray(c.metrics) ? c.metrics : []).filter((m) => clean(m?.label) && clean(m?.value));
	const pct = Number.isFinite(c.progressPct) ? Math.max(0, Math.min(100, Math.round(c.progressPct!))) : null;
	const blocked = tasks.filter((t) => statusOf(t) === "blocked").length;
	const done = tasks.filter((t) => statusOf(t) === "done").length;
	const who = clean(s.lead) || clean(c.updatedBy);
	const status = clean(c.statusText) || (blocked ? `${blocked} blocked` : tasks.length && done === tasks.length ? "Complete" : "In progress");
	const decision = clean(c.decision);
	const y1 = decision ? footer(p, "DECIDE", decision, INK.amber) : footer(p, "NOTE", c.notes, INK.dim);
	const titleH = p.measure(L, true)(clean(c.title)) <= INNER ? cap(L) : cap(M) + 44;
	const bodyWithSub = y1 - (EDGE + cap(S) + 30 + titleH + 24 + cap(S) + 30);
	// The line below the title is the first thing to go when the tasks need its place.
	const sub = clean(c.subtitle);
	const empty = !tasks.length && !metrics.length && pct === null;
	const keepSub = sub && !empty && (tasks.length <= 1 || tasks.length * ROW_ROOMY <= bodyWithSub);
	const top = header(p, {
		left: [s.room, who && (s.team && s.team > 1 ? `${who} + ${s.team - 1}` : who)].filter(Boolean).join(" · "),
		right: status,
		title: c.title,
		sub: keepSub ? sub : undefined,
	});
	// A board with one task, or with numbers that have no trend, sits lower: it is as near to the middle as the standby text.
	const sparse = tasks.length === 1 ? metrics.length < 2 : !tasks.length && metrics.length < 4 && metrics.every((m) => trendOf(m).length < 3);
	const y0 = sparse && !empty ? top + Math.max(0, (y1 - top - 290) / 2) : top;
	if (empty) {
		const lines = wrapText(sub || "No tasks on this board yet.", INNER, Math.max(1, Math.floor((y1 - y0 - 40) / 76)), p.measure(L));
		const block = cap(L) + (lines.length - 1) * 76;
		lines.forEach((t, i) => p.text(t, EDGE, y0 + (y1 - y0 - block) / 2 + i * 76, L, INK.green));
		return;
	}
	if (tasks.length) taskList(p, tasks, y0, y1);
	const dial = (): number => {
		if (pct !== null) return numeral(p, y0, `${pct}%`, "", 10, pct / 10);
		if (done) return numeral(p, y0, `${done}/${tasks.length}`, "DONE", Math.min(20, tasks.length), (done / tasks.length) * Math.min(20, tasks.length));
		return numeral(p, y0, `${tasks.length}`, tasks.length === 1 ? "TASK OPEN" : "TASKS OPEN", 0, 0);
	};
	if (!tasks.length) {
		if (pct !== null) dial();
		if (metrics.length) metricColumns(p, metrics, pct !== null ? MAIN_W : INNER, y0, y1);
		return;
	}
	if (pct === null && metrics.length) metricList(p, metrics, RAIL_X, RAIL_W, y0, y1, false);
	else {
		const y = dial();
		if (metrics.length) metricList(p, metrics, RAIL_X, RAIL_W, y, y1, true);
	}
}

function drawMeeting(p: Pen, s: Extract<ScreenState, { kind: "meeting" }>): void {
	const m = s.meeting;
	const msgs = m.messages.filter((x) => clean(x.body));
	const last = msgs[msgs.length - 1];
	let y0 = header(p, {
		left: `${s.room} · ${m.projectName}`,
		right: m.interruptedByOperator ? "Manager has the floor" : "Meeting in session",
		rightColor: m.interruptedByOperator ? INK.amber : INK.green,
		title: m.agenda || m.projectName,
	});
	const y1 = H - EDGE;
	if (!last) y0 += 40;
	const rounds = Math.max(1, Math.min(20, Math.round(m.maxAutoRounds) || 1));
	let y = numeral(p, y0, `${m.round}/${m.maxAutoRounds}`, "ROUND", rounds, m.round);
	const speaker = last && !m.interruptedByOperator ? last.speakerName : "";
	const fit = Math.max(1, Math.floor((y1 - y + 12) / 38));
	// The person who speaks is always on the list.
	const people = [...s.people].sort((a, b) => Number(b === speaker) - Number(a === speaker));
	const names = people.length > fit ? people.slice(0, fit - 1) : people;
	for (const name of names) {
		const on = name === speaker;
		if (on) p.box(RAIL_X, y, 8, cap(S), INK.ivory);
		p.text(fitText(name, RAIL_W - 28, p.measure(S, on)), RAIL_X + 28, y, S, on ? INK.ivory : INK.green, { bold: on });
		y += 38;
	}
	if (names.length < people.length) p.text(`+ ${people.length - names.length} more`, RAIL_X + 28, y, S, INK.dim);

	if (!last) {
		wrapText("The meeting starts when the first person speaks.", MAIN_W, 3, p.measure(L)).forEach((t, i) => p.text(t, EDGE, y0 + PAD + i * 76, L, INK.green));
		return;
	}
	const isOp = last.speakerId === "operator";
	const nameOf = (x: (typeof msgs)[number]) => (x.speakerId === "operator" ? "Manager" : x.speakerName);
	p.text(fitText(nameOf(last), MAIN_W, p.measure(S, true)), EDGE, y0 + PAD, S, isOp ? INK.amber : INK.dim, { bold: true });
	const earlier = msgs.slice(0, -1).slice(-2).reverse();
	const base = earlier.length ? y1 - cap(S) - (earlier.length - 1) * 40 : y1;
	const limit = earlier.length ? base - 28 : y1;
	const qy = y0 + PAD + cap(S) + 24;
	const short = wrapText(last.body, MAIN_W, 99, p.measure(L));
	const big = cap(L) + (short.length - 1) * 74 <= limit - qy - 20;
	const size = big ? L : M, lead = big ? 74 : 48;
	const lines = big ? short : wrapText(last.body, MAIN_W, Math.max(1, 1 + Math.floor((limit - qy - 24 - cap(M)) / lead)), p.measure(M));
	lines.forEach((t, i) => p.text(t, EDGE, qy + i * lead, size, INK.ivory));
	if (!earlier.length) return;
	p.rule(EDGE, base - 28, MAIN_W);
	const nw = p.measure(S)("0".repeat(11));
	earlier.forEach((x, i) => {
		p.text(fitText(nameOf(x), nw, p.measure(S)), EDGE, base + i * 40, S, INK.dim);
		p.text(fitText(x.body, MAIN_W - nw - 20, p.measure(S)), EDGE + nw + 20, base + i * 40, S, INK.green);
	});
}

function drawStandby(p: Pen, s: Extract<ScreenState, { kind: "standby" }>): void {
	const y0 = header(p, { left: "Standby", right: `${s.seats} seats`, title: s.room });
	const y1 = footer(p, "", "Please leave each chair as you found it.", INK.dim);
	const lines = ["This room is reserved.", "You will hear when it is yours."];
	const block = cap(L) * 2 + 40;
	lines.forEach((t, i) => p.text(t, EDGE, y0 + (y1 - y0 - block) / 2 + i * (cap(L) + 40), L, i ? INK.dim : INK.green));
}

export function drawScreen(ctx: Ctx, state: ScreenState): void {
	ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
	ctx.fillStyle = INK.glass;
	ctx.fillRect(0, 0, W, H);
	const p = makePen(ctx);
	if (state.kind === "standby") drawStandby(p, state);
	else if (state.kind === "meeting") drawMeeting(p, state);
	else drawBoard(p, state);
}

// --- The screen in the room ---

export interface ConferenceScreen {
	mesh: THREE.Mesh;
	texture: THREE.CanvasTexture;
	/** Draws and uploads only when the content is different. */
	show(state: ScreenState): void;
}

export function createConferenceScreen(roomId: string, maxAniso: number): ConferenceScreen {
	const canvas = document.createElement("canvas");
	canvas.width = W * SCALE;
	canvas.height = H * SCALE;
	const ctx = canvas.getContext("2d")!;
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.anisotropy = maxAniso;
	texture.minFilter = THREE.LinearMipmapLinearFilter;
	// Dark anti-glare glass: the picture is only light, and the room shows in the surface as soft shapes.
	const material = new THREE.MeshPhysicalMaterial({
		color: 0x020303,
		emissive: 0xffffff,
		emissiveMap: texture,
		emissiveIntensity: 0.8,
		roughness: 0.3,
		specularIntensity: 0.45,
		metalness: 0,
	});
	const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN_W_M, SCREEN_H_M), material);
	mesh.name = `ConferenceScreen_${roomId}`;
	let last = "";
	return {
		mesh,
		texture,
		show(state) {
			const key = screenKey(state);
			if (key === last) return;
			last = key;
			drawScreen(ctx, state);
			texture.needsUpdate = true;
		},
	};
}
