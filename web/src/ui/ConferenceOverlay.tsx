import { useState } from "react";
import { Mic, MicOff, SkipForward, SlidersHorizontal, X } from "lucide-react";
import type { ConferenceScreenContent, MeetingState, OfficeAgent } from "../../../src/shared/types.ts";

interface ConferenceOverlayProps {
	meeting: MeetingState;
	agents: OfficeAgent[];
	bargeInActive: boolean;
	/** The player is looking around, so only one line stays. The panel keeps its state. */
	quiet: boolean;
	hidden: boolean;
	onToggleBargeIn: () => void;
	onInterruptSend: (text: string) => void;
	onUpdateBoard?: (content: ConferenceScreenContent) => void;
	onNextSpeaker: () => void;
	onAdjourn: () => void;
}

export function ConferenceOverlay({
	meeting,
	agents,
	bargeInActive,
	quiet,
	hidden,
	onToggleBargeIn,
	onInterruptSend,
	onUpdateBoard,
	onNextSpeaker,
	onAdjourn,
}: ConferenceOverlayProps) {
	const [draft, setDraft] = useState("");
	const [boardOpen, setBoardOpen] = useState(false);
	const [boardTitle, setBoardTitle] = useState(`${meeting.projectName} · LIVE STATUS`);
	const [boardPct, setBoardPct] = useState(60);
	const [boardNotes, setBoardNotes] = useState(meeting.agenda);

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!draft.trim()) return;
		onInterruptSend(draft.trim());
		setDraft("");
	};

	const saveBoard = () => {
		onUpdateBoard?.({
			roomKey: "conference-room",
			title: boardTitle.trim() || `${meeting.projectName} · STATUS`,
			subtitle: meeting.agenda,
			progressPct: boardPct,
			statusText: boardPct >= 100 ? "COMPLETE" : "IN PROGRESS",
			tasks: meeting.participantIds.slice(0, 6).map((pid, idx) => {
				const a = agents.find((it) => it.id === pid);
				return {
					id: `m-${idx}`,
					title: a?.activity || `Syncing on ${meeting.projectName}`,
					status: a?.status === "needs-you" ? "blocked" : a?.status === "idle" ? "done" : "active",
					owner: a?.name ?? pid,
				};
			}),
			notes: boardNotes.trim() || undefined,
			updatedBy: "Manager",
			updatedAt: Date.now(),
		});
		setBoardOpen(false);
	};

	return (
		<div className={`conference-overlay ${quiet ? "is-quiet" : ""}`} style={hidden ? { display: "none" } : undefined}>
			<div className="conference-head">
				<div>
					<div className="conference-title">
						Meeting: {meeting.projectName}
					</div>
					<div className="conference-sub">
						{meeting.interruptedByOperator
							? "Listening to you"
							: `Round ${meeting.round} of ${meeting.maxAutoRounds}. ${meeting.agenda}`}
					</div>
				</div>
				<div style={{ display: "flex", gap: 6 }}>
					{onUpdateBoard && (
						<button
							type="button"
							className={`hud-key-btn ${boardOpen ? "is-active-tab" : ""}`}
							onClick={() => setBoardOpen((v) => !v)}
							title="Update the big Conference Room screen live"
						>
							<SlidersHorizontal size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
							Board
						</button>
					)}
					<button type="button" className="hud-key-btn is-danger" onClick={onAdjourn}>
						<X size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
						Adjourn
					</button>
				</div>
			</div>

			{boardOpen && (
				<div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, background: "#03110e", border: "1px solid var(--lumon-border)" }}>
					<input
						className="lumon-input"
						style={{ padding: "5px 8px", fontSize: 11 }}
						value={boardTitle}
						onChange={(e) => setBoardTitle(e.target.value)}
						placeholder="Board title..."
					/>
					<div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 10, fontFamily: "var(--font-mono)" }}>
						<span style={{ color: "var(--lumon-muted)" }}>Progress</span>
						<input
							type="range"
							min={0}
							max={100}
							step={5}
							value={boardPct}
							onChange={(e) => setBoardPct(Number(e.target.value))}
							style={{ flex: 1 }}
						/>
						<span style={{ color: "var(--lumon-accent)", minWidth: 32, textAlign: "right" }}>{boardPct}%</span>
					</div>
					<input
						className="lumon-input"
						style={{ padding: "5px 8px", fontSize: 11 }}
						value={boardNotes}
						onChange={(e) => setBoardNotes(e.target.value)}
						placeholder="Status notes..."
					/>
					<div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
						<button type="button" className="hud-key-btn" onClick={saveBoard}>Update board</button>
					</div>
				</div>
			)}

			<div className="conference-attendees">
				{meeting.participantIds.map((pid) => {
					const a = agents.find((it) => it.id === pid);
					const isSpeaking = meeting.speakingAgentId === pid;
					return (
						<span key={pid} className={`conference-chip ${isSpeaking ? "is-speaking" : ""}`}>
							{isSpeaking ? "Speaking: " : ""}{a?.name ?? pid}
						</span>
					);
				})}
			</div>

			<div className="conference-log">
				{meeting.messages.length === 0 ? (
					<div style={{ color: "var(--lumon-muted)", fontSize: 11 }}>
						Gathering agents around the boardroom table...
					</div>
				) : (
					meeting.messages.slice(-8).map((m) => (
						<div key={m.id} className={`conference-msg ${m.speakerId === "operator" ? "is-operator" : ""}`}>
							<strong>{m.speakerName}{m.interrupted ? " (interrupting)" : ""}:</strong> {m.body}
						</div>
					))
				)}
			</div>

			<form className="conference-controls" onSubmit={submit}>
				<input
					className="lumon-input"
					placeholder="Interrupt & speak to the room..."
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
				/>
				<button type="submit" className="hud-key-btn">Say</button>
				<button
					type="button"
					className={`hud-key-btn ${bargeInActive ? "is-armory" : ""}`}
					onClick={onToggleBargeIn}
					title="Continuous mic barge-in interrupt"
				>
					{bargeInActive ? <Mic size={12} /> : <MicOff size={12} />}
				</button>
				<button type="button" className="hud-key-btn" onClick={onNextSpeaker} title="Next speaker">
					<SkipForward size={12} />
				</button>
			</form>
		</div>
	);
}
