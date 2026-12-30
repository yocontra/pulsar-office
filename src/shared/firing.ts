export type WeaponKind = "bat" | "saw" | "gun";

const FIRING_PHRASE_RE =
	/\b(you(?:'|’)?re\s+fired|you\s+are\s+fired|consider\s+yourself\s+fired|i(?:'|’)?m\s+firing\s+you|fire\s+(?:him|her|them|this\s+agent|that\s+agent|yourself)|you(?:'|’)?re\s+terminated|you\s+are\s+terminated|terminate\s+(?:(?:this|that)\s+)?(?:agent|session)|terminate\s+yourself|pack\s+your\s+(?:desk|things|box)|clean\s+out\s+your\s+desk)\b/i;

const NEGATION_BEFORE_FIRE_RE =
	/\b(don'?t|do\s+not|never|not|won'?t|wouldn'?t|shouldn'?t|can'?t|avoid|stop\s+before)\b[^.!?]{0,24}\b(fire|fired|firing|terminate|terminated|pack|clean\s+out)\b/i;

export function isFiringPhrase(text: string): boolean {
	if (!text) return false;
	const normalized = text.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();
	if (NEGATION_BEFORE_FIRE_RE.test(normalized)) return false;
	return FIRING_PHRASE_RE.test(normalized);
}

export type VoiceCommand =
	| { kind: "approve" }
	| { kind: "deny" }
	| { kind: "next-alert" }
	| { kind: "call-leads-meeting" }
	| { kind: "call-meeting"; wing?: string }
	| { kind: "adjourn-meeting" }
	| { kind: "go-to"; target: string }
	| { kind: "addressed"; name: string; body: string }
	| { kind: "talk"; body: string };

/** Parse concise spoken operator intents before routing to an agent or meeting. */
export function parseVoiceCommand(raw: string): VoiceCommand {
	const text = raw.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();
	if (!text) return { kind: "talk", body: "" };
	const clean = text.replace(/[.!?]+$/g, "").trim();

	if (/^(?:please\s+)?(?:approve|approved|yes\s+approve|allow\s+it|go\s+ahead\s+and\s+approve)$/i.test(clean)) {
		return { kind: "approve" };
	}
	if (/^(?:please\s+)?(?:deny|denied|reject|stop\s+that|do\s+not\s+approve|don't\s+approve)$/i.test(clean)) {
		return { kind: "deny" };
	}
	if (/^(?:next\s+(?:alert|blocker|issue)|who\s+needs\s+me)$/i.test(clean)) {
		return { kind: "next-alert" };
	}
	if (/^(?:adjourn|end|close|wrap\s+up)\s+(?:the\s+)?meeting$/i.test(clean)) {
		return { kind: "adjourn-meeting" };
	}
	if (/^(?:(?:call|start|hold)\s+(?:a\s+)?(?:project\s+)?leads?\s+meeting|meet\s+(?:with\s+)?(?:the\s+)?(?:project\s+)?leads?|project\s+leads?\s+(?:meeting|sync)|leads?\s+sync|all[\s-]hands(?:\s+meeting)?)$/i.test(clean)) {
		return { kind: "call-leads-meeting" };
	}
	const callMeeting = /^(?:call|start|hold)\s+(?:a\s+)?meeting(?:\s+(?:with|for|in)\s+(.+))?$/i.exec(clean);
	if (callMeeting) {
		return {
			kind: "call-meeting",
			...(callMeeting[1]?.trim() ? { wing: callMeeting[1].trim() } : {}),
		};
	}
	const goTo = /^(?:go\s+to|take\s+me\s+to|jump\s+to)\s+(?:the\s+)?(.+)$/i.exec(clean);
	if (goTo && goTo[1]?.trim()) {
		return { kind: "go-to", target: goTo[1].trim() };
	}
	// "@Mark, check CI" or "Mark-S, check CI"
	const addressed = /^@?([A-Za-z][A-Za-z0-9_-]{1,24})\s*[,:]\s+(.+)$/.exec(text);
	if (addressed && addressed[1] && addressed[2]) {
		return { kind: "addressed", name: addressed[1], body: addressed[2].trim() };
	}
	return { kind: "talk", body: text };
}

export const WEAPON_LABELS: Record<WeaponKind, string> = {
	bat: "WALNUT BAT",
	saw: "ROTARY SAW",
	gun: "TACTICAL SIDEARM",
};
