export type WeaponKind = "bat" | "saw" | "gun";

const FIRING_PHRASE_RE =
	/\b(you(?:'|’)?re\s+fired|you\s+are\s+fired|consider\s+yourself\s+fired|i(?:'|’)?m\s+firing\s+you|fire\s+(?:him|her|them|this\s+agent|that\s+agent|yourself)|you(?:'|’)?re\s+terminated|you\s+are\s+terminated|terminate\s+(?:(?:this|that)\s+)?(?:agent|session)|terminate\s+yourself|pack\s+your\s+(?:desk|things|box)|clean\s+out\s+your\s+desk)\b/i;

export function isFiringPhrase(text: string): boolean {
	if (!text) return false;
	const normalized = text.replace(/\s+/g, " ").trim();
	return FIRING_PHRASE_RE.test(normalized);
}

export const WEAPON_LABELS: Record<WeaponKind, string> = {
	bat: "WALNUT BAT",
	saw: "SEVERANCE SAW",
	gun: "LUMON SIDEARM",
};
