import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

const CHANNEL_NAME = "pulsar.session";
const PASSKEY_FLAG = "pulsar.passkey";

type ChannelMsg =
	| { t: "ask" }
	| { t: "token"; token: string }
	| { t: "drop"; token: string };

export interface PendingApprovalMeta {
	requestId: string;
	agentId: string;
	inputHash?: string;
	sessionRules?: unknown;
	tool?: string;
	detail?: string;
}

let sessionToken: string | null = null;
const listeners = new Set<(verified: boolean) => void>();

function notify() {
	const ok = Boolean(sessionToken);
	for (const fn of listeners) fn(ok);
}

// Adopt verified-human sessions seamlessly from any open Pulsar Web UI tab
let channel: BroadcastChannel | null = null;
try {
	if (typeof BroadcastChannel === "function") {
		channel = new BroadcastChannel(CHANNEL_NAME);
		channel.onmessage = (ev: MessageEvent) => {
			const m = ev.data as ChannelMsg | null;
			if (!m || typeof m !== "object") return;
			if (m.t === "ask") {
				if (sessionToken) channel?.postMessage({ t: "token", token: sessionToken });
			} else if (m.t === "token" && typeof m.token === "string" && m.token.length > 0 && m.token.length <= 200) {
				if (m.token !== sessionToken) {
					sessionToken = m.token;
					notify();
				}
			} else if (m.t === "drop" && m.token === sessionToken) {
				sessionToken = null;
				notify();
			}
		};
		channel.postMessage({ t: "ask" });
	}
} catch {}

export function getSessionToken(): string | null {
	return sessionToken;
}

export function isHumanVerified(): boolean {
	return Boolean(sessionToken);
}

export function setHumanSessionToken(token: string | null): void {
	const prev = sessionToken;
	sessionToken = token;
	notify();
	try {
		if (token) channel?.postMessage({ t: "token", token });
		else if (prev) channel?.postMessage({ t: "drop", token: prev });
	} catch {}
}

export function onVerifiedChange(fn: (verified: boolean) => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
	return {
		"X-Pulsar": "1",
		...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
		...extra,
	};
}

function deviceLabel(): string {
	const ua = navigator.userAgent;
	if (/iPhone/.test(ua)) return "iPhone";
	if (/iPad/.test(ua)) return "iPad";
	if (/Android/.test(ua)) return "Android";
	if (/Mac/.test(ua)) return "Mac";
	if (/Windows/.test(ua)) return "Windows PC";
	if (/CrOS/.test(ua)) return "Chromebook";
	if (/Linux/.test(ua)) return "Linux PC";
	return "this browser";
}

function hasPasskey(): boolean {
	try {
		return Boolean(localStorage.getItem(PASSKEY_FLAG));
	} catch {
		return false;
	}
}

function rememberPasskey(): void {
	try {
		localStorage.setItem(PASSKEY_FLAG, "1");
	} catch {}
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
	const res = await fetch(path, {
		method: "POST",
		headers: authHeaders({ "Content-Type": "application/json" }),
		body: JSON.stringify(body),
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		const msg =
			(data as { error?: { message?: string } })?.error?.message ||
			`HTTP ${res.status}`;
		const err = new Error(msg) as Error & { status?: number; code?: string };
		err.status = res.status;
		err.code = (data as { error?: { code?: string } })?.error?.code;
		throw err;
	}
	return data as T;
}

type AuthOptionsJSON = Parameters<typeof startAuthentication>[0]["optionsJSON"];
type RegOptionsJSON = Parameters<typeof startRegistration>[0]["optionsJSON"];

async function signInPasskey(): Promise<void> {
	const o = await postJson<{ requestId: string; options: AuthOptionsJSON }>(
		"/api/v1/session/options",
		{ device: deviceLabel() },
	);
	const assertion = await startAuthentication({ optionsJSON: o.options });
	const v = await postJson<{ token: string }>("/api/v1/session/verify", {
		requestId: o.requestId,
		assertion,
	});
	setHumanSessionToken(v.token);
	rememberPasskey();
}

async function registerPasskey(): Promise<void> {
	const { options } = await postJson<{ options: RegOptionsJSON }>(
		"/api/v1/passkeys/register/options",
		{ label: deviceLabel() },
	);
	const response = await startRegistration({ optionsJSON: options });
	const r = await postJson<{ token: string }>("/api/v1/passkeys/register/verify", {
		response,
	});
	setHumanSessionToken(r.token);
	rememberPasskey();
}

export async function proveHuman(): Promise<void> {
	if (hasPasskey()) {
		try {
			await signInPasskey();
			return;
		} catch (e) {
			const err = e as { code?: string; status?: number; name?: string };
			if (err.name === "NotAllowedError") throw e;
			// Fall back to registering if no passkey exists for this relying party
			if (err.code === "not_found" || err.status === 404 || err.status === 400) {
				await registerPasskey();
				return;
			}
			throw e;
		}
	}
	try {
		await registerPasskey();
	} catch (e) {
		const err = e as { name?: string };
		if (err.name === "InvalidStateError") {
			await signInPasskey();
		} else {
			throw e;
		}
	}
}

export async function fetchPendingApprovals(): Promise<Map<string, PendingApprovalMeta>> {
	const out = new Map<string, PendingApprovalMeta>();
	const ac = new AbortController();
	const timer = window.setTimeout(() => ac.abort(), 4000);
	try {
		const res = await fetch("/api/v1/attention", { headers: authHeaders(), signal: ac.signal });
		if (!res.ok) return out;
		const data = (await res.json()) as {
			items?: Array<{
				agent?: { id?: string };
				approval?: {
					requestId?: string;
					inputHash?: string;
					sessionRules?: unknown;
					tool?: string;
					summary?: string;
					command?: string;
				} | null;
			}>;
		};
		for (const item of data.items ?? []) {
			const agentId = item.agent?.id;
			const ap = item.approval;
			if (!agentId || !ap?.requestId) continue;
			out.set(agentId, {
				requestId: ap.requestId,
				agentId,
				...(ap.inputHash ? { inputHash: ap.inputHash } : {}),
				...(ap.sessionRules !== undefined ? { sessionRules: ap.sessionRules } : {}),
				...(ap.tool ? { tool: ap.tool } : {}),
				...(ap.summary || ap.command ? { detail: ap.summary || ap.command } : {}),
			});
		}
	} catch {} finally {
		window.clearTimeout(timer);
	}
	return out;
}
