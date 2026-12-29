import { useState } from "react";
import { ExternalLink, RefreshCw, X } from "lucide-react";
import type { OfficeAgent } from "../../../src/shared/types.ts";

interface ManagerWebUiModalProps {
	mode: "live" | "demo";
	agents: OfficeAgent[];
	onInspectAgent: (agentId: string) => void;
	onKillAgent: (agent: OfficeAgent) => void;
	onClose: () => void;
}

export function ManagerWebUiModal({
	mode,
	agents,
	onInspectAgent,
	onKillAgent,
	onClose,
}: ManagerWebUiModalProps) {
	const [reloadKey, setReloadKey] = useState(0);
	const webUiUrl = "/p/web/";
	const alerts = agents.filter((a) => a.status === "needs-you" || a.needsYou !== null);
	const busy = agents.filter((a) => a.status === "busy");

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="lumon-panel manager-webui-panel"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
						<span className="lumon-panel-title">
							MANAGER TERMINAL · PULSAR WEB UI
						</span>
						<span className="manager-url-pill">{mode === "live" ? webUiUrl : "PREVIEW CONSOLE"}</span>
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
						{mode === "live" && (
							<>
								<button
									type="button"
									className="lumon-btn is-ghost"
									onClick={() => setReloadKey((k) => k + 1)}
									title="Reload embedded Web UI"
								>
									<RefreshCw size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
									RELOAD
								</button>
								<a
									className="lumon-btn is-ghost"
									href={webUiUrl}
									target="_blank"
									rel="noreferrer"
									style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 4 }}
								>
									<ExternalLink size={12} />
									TAB
								</a>
							</>
						)}
						<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
							<X size={12} style={{ verticalAlign: -2, marginRight: 3 }} />
							ESC CLOSE
						</button>
					</div>
				</div>

				{mode === "live" ? (
					<div className="manager-webui-frame-wrap">
						<iframe
							key={reloadKey}
							src={webUiUrl}
							title="Pulsar Web UI"
							className="manager-webui-iframe"
						/>
					</div>
				) : (
					<div className="manager-webui-fallback">
						<div className="manager-fallback-banner">
							In live Pulsar mode, this monitor embeds the full Pulsar Web UI at <code>/p/web/</code> directly inside the Boss's Office (safe even when <code>office</code> is mounted at <code>/</code>).
						</div>
						<div className="manager-fallback-stats">
							<div className="manager-stat-card">
								<span>TOTAL AGENTS</span>
								<strong>{agents.length}</strong>
							</div>
							<div className="manager-stat-card">
								<span>WORKING</span>
								<strong>{busy.length}</strong>
							</div>
							<div className="manager-stat-card is-alert">
								<span>NEEDS YOU</span>
								<strong>{alerts.length}</strong>
							</div>
							<div className="manager-stat-card">
								<span>IDLE / REPORT</span>
								<strong>{agents.length - busy.length - alerts.length}</strong>
							</div>
						</div>
						<div className="manager-agent-table">
							<div className="manager-table-head">
								<span>AGENT</span>
								<span>WING / PROJECT</span>
								<span>STATUS</span>
								<span>ACTIVITY</span>
								<span style={{ textAlign: "right" }}>ACTIONS</span>
							</div>
							{agents.map((a) => {
								const isAlert = a.status === "needs-you" || a.needsYou !== null;
								return (
									<div key={a.id} className={`manager-table-row ${isAlert ? "is-alert" : ""}`}>
										<span className="manager-agent-name">{a.name}</span>
										<span className="manager-agent-muted">{a.project}</span>
										<span className={`manager-status-badge ${isAlert ? "is-alert" : a.status === "busy" ? "is-busy" : ""}`}>
											{isAlert ? "NEEDS YOU" : a.status.toUpperCase()}
										</span>
										<span className="manager-agent-muted manager-ellipsis">
											{a.needsYou?.detail ?? a.workBoard?.summary ?? a.activity ?? "Standby"}
										</span>
										<span className="manager-row-actions">
											<button
												type="button"
												className="hud-key-btn"
												onClick={() => {
													onClose();
													onInspectAgent(a.id);
												}}
											>
												CRT
											</button>
											<button
												type="button"
												className="hud-key-btn is-danger"
												onClick={() => onKillAgent(a)}
											>
												SEVER
											</button>
										</span>
									</div>
								);
							})}
						</div>
					</div>
				)}
			</div>
		</div>
	);
}
