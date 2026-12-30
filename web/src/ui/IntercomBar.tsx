import { useState } from "react";
import type { OfficeAgent, OfficeMessageEvent, TalkRequest } from "../../../src/shared/types.ts";

interface IntercomBarProps {
	agents: OfficeAgent[];
	messages: OfficeMessageEvent[];
	projects: string[];
	onSend: (req: TalkRequest) => void;
	onJumpAgent: (agentId: string) => void;
	onClose: () => void;
}

export function IntercomBar({ agents, messages, projects, onSend, onJumpAgent, onClose }: IntercomBarProps) {
	const [tab, setTab] = useState<"compose" | "log">("compose");
	const [scope, setScope] = useState<"agent" | "project" | "all">("agent");
	const [targetId, setTargetId] = useState(agents[0]?.id ?? "");
	const [project, setProject] = useState(projects[0] ?? "");
	const [priority, setPriority] = useState<"normal" | "urgent" | "fyi">("normal");
	const [body, setBody] = useState("");

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!body.trim()) return;
		if (scope === "agent" && !targetId) return;
		if (scope === "project" && !project) return;
		onSend({
			scope,
			priority,
			body: body.trim(),
			...(scope === "agent" ? { agentId: targetId } : {}),
			...(scope === "project" ? { project } : {}),
		});
		setBody("");
		onClose();
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="lumon-panel"
				style={{ width: "min(620px, 94vw)" }}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">Floor Intercom · Pneumatic Tube Comms</span>
					<div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
						<button type="button" style={{ whiteSpace: "nowrap" }} className={`hud-key-btn ${tab === "compose" ? "is-active-tab" : ""}`} onClick={() => setTab("compose")}>
							BROADCAST
						</button>
						<button type="button" style={{ whiteSpace: "nowrap" }} className={`hud-key-btn ${tab === "log" ? "is-active-tab" : ""}`} onClick={() => setTab("log")}>
							TUBE LOG ({messages.length})
						</button>
						<button type="button" className="lumon-btn is-ghost" style={{ whiteSpace: "nowrap" }} onClick={onClose}>Close</button>
					</div>
				</div>

				{tab === "compose" ? (
					<form className="lumon-panel-body" onSubmit={submit}>
						<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
							<div className="lumon-field">
								<label htmlFor="com-scope">Scope</label>
								<select
									id="com-scope"
									className="lumon-select"
									value={scope}
									onChange={(e) => setScope(e.target.value as "agent" | "project" | "all")}
								>
									<option value="agent">Single Agent</option>
									<option value="project">Whole Project Wing</option>
									<option value="all">All Agents (Fleet Broadcast)</option>
								</select>
							</div>
							<div className="lumon-field">
								<label htmlFor="com-prio">Priority</label>
								<select
									id="com-prio"
									className="lumon-select"
									value={priority}
									onChange={(e) => setPriority(e.target.value as "normal" | "urgent" | "fyi")}
								>
									<option value="normal">Normal</option>
									<option value="urgent">Urgent</option>
									<option value="fyi">FYI</option>
								</select>
							</div>
						</div>

						{scope === "agent" && (
							<div className="lumon-field">
								<label htmlFor="com-target">Recipient</label>
								<select
									id="com-target"
									className="lumon-select"
									value={targetId}
									onChange={(e) => setTargetId(e.target.value)}
								>
									{agents.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name} — {a.project} ({a.status})
										</option>
									))}
								</select>
							</div>
						)}

						{scope === "project" && (
							<div className="lumon-field">
								<label htmlFor="com-proj">Project Wing</label>
								<select
									id="com-proj"
									className="lumon-select"
									value={project}
									onChange={(e) => setProject(e.target.value)}
								>
									{projects.map((p) => (
										<option key={p} value={p}>{p}</option>
									))}
								</select>
							</div>
						)}

						<div className="lumon-field">
							<label htmlFor="com-msg">Message (sent via Pneumatic Tube)</label>
							<input
								id="com-msg"
								className="lumon-input"
								placeholder="Status check on your current task?"
								value={body}
								onChange={(e) => setBody(e.target.value)}
								autoFocus
							/>
						</div>
						<div style={{ display: "flex", justifyContent: "flex-end" }}>
							<button type="submit" className="lumon-btn">
								Transmit Memo
							</button>
						</div>
					</form>
				) : (
					<div className="lumon-panel-body" style={{ maxHeight: 400, gap: 8 }}>
						{messages.length === 0 ? (
							<div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--lumon-muted)" }}>
								No pneumatic memos recorded yet.
							</div>
						) : (
							[...messages].reverse().slice(0, 60).map((m) => (
								<div key={m.id} className="tube-log-row">
									<div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: m.priority === "urgent" ? "#ff7c87" : "var(--lumon-accent)" }}>
										<span>
											{m.fromName.toUpperCase()} → {(m.toLabel || "FLEET").toUpperCase()}
											{m.priority === "urgent" ? " · URGENT" : ""}
										</span>
										<span style={{ opacity: 0.7 }}>{new Date(m.at).toLocaleTimeString()}</span>
									</div>
									<div style={{ fontSize: 12, margin: "3px 0" }}>{m.body}</div>
									{m.fromId !== "operator" && (
										<button
											type="button"
											className="hud-key-btn"
											onClick={() => {
												onClose();
												onJumpAgent(m.fromId);
											}}
										>
											JUMP TO {m.fromName.toUpperCase()}
										</button>
									)}
								</div>
							))
						)}
					</div>
				)}
			</div>
		</div>
	);
}
