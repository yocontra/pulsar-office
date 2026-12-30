import { useCallback, useEffect, useRef, useState } from "react";

const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const INTRO_MIN_MS = 8000;
const HINT_MS = 12_000;
const HOLD_MS = 350;
/** After drag-look, the mouse must reach this strip to bring the toolbar back. */
const TOP_STRIP_PX = 96;
const SEEN_KEY = "pulsar-office.controls-seen";

const storedSeen = () => {
	try {
		return window.localStorage.getItem(SEEN_KEY) === "1";
	} catch {
		return false;
	}
};

const isTyping = (e: Event) => /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? "");

export interface HudMode {
	/** The toolbar and every clickable control are shown. */
	controls: boolean;
	/** The full key legend is shown. */
	legend: boolean;
	/** The short first-run legend is shown. */
	intro: boolean;
	/** The small "H Controls" reminder is shown. */
	hint: boolean;
	touch: boolean;
	toggleLegend: () => void;
}

/**
 * Decides how much interface is on screen. Quiet is the resting state. The controls come back when the
 * player frees the pointer or asks for them with H or "?", and stay on for touch, which has no other way.
 */
export function useHudMode({ ready, pointerLocked, modalOpen }: { ready: boolean; pointerLocked: boolean; modalOpen: boolean }): HudMode {
	const [touch, setTouch] = useState(() => window.matchMedia?.("(pointer: coarse)").matches ?? false);
	const [free, setFree] = useState(false);
	const [pinned, setPinned] = useState(false);
	const [peek, setPeek] = useState(false);
	const [moved, setMoved] = useState(false);
	const [introElapsed, setIntroElapsed] = useState(false);
	const [seen, setSeen] = useState(storedSeen);
	const [hintDone, setHintDone] = useState(false);

	const lockedRef = useRef(pointerLocked);
	const modalRef = useRef(modalOpen);
	const pinnedRef = useRef(pinned);
	lockedRef.current = pointerLocked;
	modalRef.current = modalOpen;
	pinnedRef.current = pinned;

	const wasLocked = useRef(false);
	useEffect(() => {
		if (pointerLocked) {
			setFree(false);
			setPinned(false);
		} else if (wasLocked.current) {
			setFree(true);
		}
		wasLocked.current = pointerLocked;
	}, [pointerLocked]);

	useEffect(() => {
		if (!ready) return;
		const t = window.setTimeout(() => setIntroElapsed(true), INTRO_MIN_MS);
		return () => window.clearTimeout(t);
	}, [ready]);

	const intro = ready && !seen && !(moved && introElapsed);

	useEffect(() => {
		if (!ready || seen || intro) return;
		setSeen(true);
		try {
			window.localStorage.setItem(SEEN_KEY, "1");
		} catch {}
	}, [ready, seen, intro]);

	useEffect(() => {
		if (!ready || intro) return;
		const t = window.setTimeout(() => setHintDone(true), HINT_MS);
		return () => window.clearTimeout(t);
	}, [ready, intro]);

	useEffect(() => {
		let press: { x: number; y: number } | null = null;
		let dragLook = false;
		let travel = 0;
		let helpDownAt = 0;
		let helpWasPinned = false;
		const moveKeys = new Set<string>();

		const onPointerDown = (e: PointerEvent) => {
			setTouch(e.pointerType === "touch");
			if ((e.target as HTMLElement | null)?.tagName !== "CANVAS") return;
			if (e.pointerType === "touch") {
				setMoved(true);
				return;
			}
			if (e.button !== 0) return;
			press = { x: e.clientX, y: e.clientY };
			setFree(false);
			setPinned(false);
		};
		const onPointerUp = () => {
			press = null;
			travel = 0;
		};
		const onPointerMove = (e: PointerEvent) => {
			if (e.pointerType === "touch" || lockedRef.current) return;
			if (press) {
				if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) dragLook = true;
				return;
			}
			if (e.buttons || moveKeys.size) return;
			travel += Math.abs(e.movementX) + Math.abs(e.movementY);
			if (travel < 12) return;
			if (!dragLook || e.clientY < TOP_STRIP_PX) setFree(true);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.code === "Escape") {
				setPinned(false);
				setFree(true);
				return;
			}
			if (isTyping(e) || modalRef.current || e.metaKey || e.ctrlKey || e.altKey) return;
			if (MOVE_KEYS.has(e.code)) {
				moveKeys.add(e.code);
				travel = 0;
				setMoved(true);
				setFree(false);
				return;
			}
			if ((e.code === "KeyH" || e.key === "?") && !e.repeat) {
				e.preventDefault();
				helpDownAt = performance.now();
				helpWasPinned = pinnedRef.current;
				setPeek(true);
			}
		};
		const onKeyUp = (e: KeyboardEvent) => {
			moveKeys.delete(e.code);
			if (!helpDownAt || (e.code !== "KeyH" && e.code !== "Slash" && e.key !== "?")) return;
			const tapped = performance.now() - helpDownAt < HOLD_MS;
			helpDownAt = 0;
			setPeek(false);
			// A hold is a look at the keys. A tap keeps them open and frees the pointer to click.
			if (!tapped) return;
			setPinned(!helpWasPinned);
			if (!helpWasPinned) document.exitPointerLock?.();
		};
		const onBlur = () => {
			moveKeys.clear();
			helpDownAt = 0;
			press = null;
			setPeek(false);
		};
		window.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("pointerup", onPointerUp, true);
		window.addEventListener("pointermove", onPointerMove);
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("keyup", onKeyUp);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("pointerup", onPointerUp, true);
			window.removeEventListener("pointermove", onPointerMove);
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("keyup", onKeyUp);
			window.removeEventListener("blur", onBlur);
		};
	}, []);

	const legend = pinned || peek;
	const controls = touch || free || legend;
	return {
		controls,
		legend,
		intro: intro && !legend,
		hint: !intro && !legend && (controls || !hintDone),
		touch,
		toggleLegend: useCallback(() => setPinned((v) => !v), []),
	};
}
