import { useEffect, useMemo, useState } from "react";
import type { BossFolderItem, OfficeAgent } from "../../../src/shared/types.ts";
import type { RoomSpec } from "../engine/FloorLayout.ts";

interface QuickJumpItem {
	id: string;
	label: string;
	sub: string;
	badge: string;
	alert?: boolean;
	run: () => void;
}

interface QuickJumpModalProps {
	agents: OfficeAgent[];
	rooms: RoomSpec[];
	bossFolders: BossFolderItem[];
	onJumpAgent: (agentId: string) => void;
	onJumpRoom: (roomId: string) => void;
	onJumpSpecial: (where: "lobby" | "boss" | "weapons" | "conference" | "coffee" | "overview" | "webui" | "breaker" | "map" | "intercom" | "controls") => void;
	onCallMeeting: (room: RoomSpec) => void;
	onCallLeadsMeeting: () => void;
	onOpenFolder: (agentId: string) => void;
	onDismissFolder: (agentId: string) => void;
	onClose: () => void;
}

export function QuickJumpModal({
	agents,
	rooms,
	bossFolders,
	onJumpAgent,
	onJumpRoom,
	onJumpSpecial,
	onCallMeeting,
	onCallLeadsMeeting,
	onOpenFolder,
	onDismissFolder,
	onClose,
}: QuickJumpModalProps) {
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState(0);

	const items = useMemo<QuickJumpItem[]>(() => {
		const list: QuickJumpItem[] = [
			{ id: "act-webui", label: "Open Web Console (/p/web/)", sub: "Full dashboard modal from anywhere", badge: "Web", run: () => onJumpSpecial("webui") },
			{ id: "act-leads", label: "Call Project Leads Meeting [L]", sub: "Gather 1 lead from every project wing in the Boardroom", badge: "Leads", run: () => onCallLeadsMeeting() },
			{ id: "act-overview", label: "Toggle Floor Overview (Cutaway)", sub: "Isometric roof-off view [O]", badge: "Camera", run: () => onJumpSpecial("overview") },
			{ id: "act-breaker", label: "Main Breaker [B]", sub: "Cut the power. Only the lever brings it back", badge: "Power", run: () => onJumpSpecial("breaker") },
			{ id: "act-map", label: "Floor Plan [Tab]", sub: "Map of every wing and desk", badge: "Map", run: () => onJumpSpecial("map") },
			{ id: "act-intercom", label: "Intercom [C]", sub: "Broadcast to a project or everyone, and read the message log", badge: "Comms", run: () => onJumpSpecial("intercom") },
			{ id: "act-controls", label: "Show Controls [H]", sub: "Every key and what it does", badge: "Help", run: () => onJumpSpecial("controls") },
			{ id: "room-conf", label: "Conference Room", sub: "Project meetings & live voice barge-in", badge: "Room", run: () => onJumpSpecial("conference") },
			{ id: "room-coffee", label: "Coffee Room", sub: "Break lounge, espresso bar & idle chat", badge: "Lounge", run: () => onJumpSpecial("coffee") },
			{ id: "room-boss", label: "Boss's Office", sub: "Manager terminal & delivered folders", badge: "Room", run: () => onJumpSpecial("boss") },
			{ id: "room-weapons", label: "Weapons Room", sub: "Bat, Hand Saw, Tactical Sidearm", badge: "Armory", run: () => onJumpSpecial("weapons") },
			{ id: "room-lobby", label: "Reception Lobby", sub: "Fleet Board & elevator", badge: "Room", run: () => onJumpSpecial("lobby") },
		];
		for (const r of rooms) {
			list.push({
				id: `mtg-${r.id}`,
				label: `Call Meeting: ${r.displayName}`,
				sub: `Gather ${r.agentCount} agents in Conference Room`,
				badge: "Meeting",
				run: () => onCallMeeting(r),
			});
			list.push({
				id: `wing-${r.id}`,
				label: `${r.displayName} Wing`,
				sub: `${r.agentCount}/${r.desks.length} desks · ${r.busyCount} busy`,
				badge: r.hasAlert ? `! ${r.alertCount} waiting` : "Wing",
				alert: r.hasAlert,
				run: () => onJumpRoom(r.id),
			});
		}
		for (const a of agents) {
			const isAlert = a.status === "needs-you" || a.needsYou !== null;
			list.push({
				id: `agent-${a.id}`,
				label: a.name,
				sub: `${a.project} · ${a.branch ?? "main"} · ${a.needsYou?.detail ?? a.activity ?? a.status}`,
				badge: isAlert ? "! Waiting" : a.status,
				alert: isAlert,
				run: () => onJumpAgent(a.id),
			});
		}
		return list;
	}, [agents, rooms, onJumpAgent, onJumpRoom, onJumpSpecial, onCallMeeting]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return items.slice(0, 18);
		return items.filter((it) => `${it.label} ${it.sub} ${it.badge}`.toLowerCase().includes(q)).slice(0, 18);
	}, [items, query]);

	useEffect(() => {
		setSelected(0);
	}, [query]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.code === "ArrowDown") {
				e.preventDefault();
				setSelected((i) => Math.min(filtered.length - 1, i + 1));
			} else if (e.code === "ArrowUp") {
				e.preventDefault();
				setSelected((i) => Math.max(0, i - 1));
			} else if (e.code === "Enter" && filtered[selected]) {
				e.preventDefault();
				onClose();
				filtered[selected]!.run();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [filtered, selected, onClose]);

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div className="lumon-panel" style={{ width: "min(680px, 94vw)" }} onClick={(e) => e.stopPropagation()}>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">Go to</span>
					<button type="button" className="lumon-btn is-ghost" onClick={onClose}>Close</button>
				</div>
				<div className="lumon-panel-body" style={{ gap: 10 }}>
					<input
						className="lumon-input"
						placeholder="A person, a wing, a meeting or a command"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						autoFocus
					/>
					<div className="quickjump-list">
						{filtered.map((it, idx) => (
							<button
								key={it.id}
								ref={idx === selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
								type="button"
								className={`quickjump-item ${idx === selected ? "is-selected" : ""} ${it.alert ? "is-alert" : ""}`}
								onMouseEnter={() => setSelected(idx)}
								onClick={() => {
									onClose();
									it.run();
								}}
							>
								<div style={{ textAlign: "left", minWidth: 0 }}>
									<div className="quickjump-label">{it.label}</div>
									<div className="quickjump-sub">{it.sub}</div>
								</div>
								<span className={`manager-status-badge ${it.alert ? "is-alert" : ""}`}>{it.badge}</span>
							</button>
						))}
					</div>
					{bossFolders.length > 0 && (
						<div className="boss-inbox-strip">
							<div style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--lumon-brass)", marginBottom: 6 }}>
								Delivered to your desk ({bossFolders.length})
							</div>
							{bossFolders.slice(0, 4).map((f) => (
								<div key={f.agentId} className="boss-inbox-row">
									<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
										<strong>{f.agentName}</strong> · {f.summary}
									</span>
									<span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
										<button type="button" className="hud-key-btn" onClick={() => { onClose(); onOpenFolder(f.agentId); }}>Open</button>
										<button type="button" className="hud-key-btn is-danger" onClick={() => onDismissFolder(f.agentId)}>Dismiss</button>
									</span>
								</div>
							))}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
