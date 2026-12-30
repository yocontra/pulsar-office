import type { ReactNode } from "react";

const PALETTE_KEY = /Mac|iP/.test(navigator.platform) ? "⌘ K" : "Ctrl K";

/** Every key the game answers to. The full legend is drawn from this list. */
const GROUPS: Array<{ title: string; keys: Array<[string[], string]> }> = [
	{
		title: "Move",
		keys: [
			[["W", "A", "S", "D"], "Walk"],
			[["Shift"], "Sprint"],
			[["Space"], "Jump"],
			[["Click"], "Look around"],
			[["Esc"], "Free the pointer"],
		],
	},
	{
		title: "People",
		keys: [
			[["F"], "Open screen or report"],
			[["E"], "Take, hire, sit"],
			[["V"], "Microphone"],
			[["G"], "Next person waiting"],
			[["X"], "Terminate"],
		],
	},
	{
		title: "Floor",
		keys: [
			[["Tab"], "Floor plan"],
			[[PALETTE_KEY], "Go to anything"],
			[["M"], "Wing meeting"],
			[["L"], "Leads meeting"],
			[["C"], "Intercom"],
		],
	},
	{
		title: "Building",
		keys: [
			[["B"], "Cut the power"],
			[["O"], "Overview"],
			[["U"], "Hide interface"],
			[["H"], "These controls"],
		],
	},
	{
		title: "Equipment",
		keys: [
			[["1", "2", "3"], "Select"],
			[["Q"], "Holster"],
			[["R"], "Reload"],
			[["Click"], "Use, hold to charge"],
			[["Right click"], "Aim"],
		],
	},
];

export const Key = ({ children }: { children: ReactNode }) => <kbd className="hud-key">{children}</kbd>;

export function KeyLegend({ touch }: { touch: boolean }) {
	return (
		<section className="hud-legend" aria-label="Controls">
			{touch && <p className="hud-legend-touch">Drag to look. Hold the pad to walk. Tap a prompt to use it.</p>}
			{GROUPS.map((g) => (
				<div key={g.title} className="hud-legend-group">
					<h2>{g.title}</h2>
					<dl>
						{g.keys.map(([keys, label]) => (
							<div key={label}>
								<dt>{keys.map((k) => <Key key={k}>{k}</Key>)}</dt>
								<dd>{label}</dd>
							</div>
						))}
					</dl>
				</div>
			))}
		</section>
	);
}

export function IntroLegend({ touch }: { touch: boolean }) {
	if (touch) return <div className="hud-line hud-intro">Drag to look. Hold the pad to walk.</div>;
	return (
		<div className="hud-line hud-intro" role="note" aria-label="Basic controls">
			<span><Key>W</Key><Key>A</Key><Key>S</Key><Key>D</Key> Walk</span>
			<span><Key>Click</Key> Look</span>
			<span><Key>F</Key> Use</span>
			<span><Key>V</Key> Speak</span>
			<span><Key>Tab</Key> Floor plan</span>
			<span><Key>H</Key> All controls</span>
		</div>
	);
}
