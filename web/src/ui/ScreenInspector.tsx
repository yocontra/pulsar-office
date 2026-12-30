import { useEffect, useState } from "react";
import type { OfficeAgent, WorkChart, WorkMediaItem } from "../../../src/shared/types.ts";
import { ModelPreview3D } from "./ModelPreview3D.tsx";

interface ScreenInspectorProps {
	agent: OfficeAgent;
	lines: string[];
	source?: "desk" | "boss-folder";
	onClose: () => void;
	onSend: (text: string) => void;
	onApprove: (approved: boolean) => void;
	onKill: () => void;
	onVoiceTalk: () => void;
}

function useAuthedMediaUrl(url: string): string {
	const [resolved, setResolved] = useState(() => (url.startsWith("/api/") ? "" : url));
	useEffect(() => {
		if (!url.startsWith("/api/")) {
			setResolved(url);
			return;
		}
		let cancelled = false;
		let objUrl = "";
		void fetch(url, { headers: { "X-Pulsar": "1" } })
			.then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
			.then((blob) => {
				if (cancelled) return;
				objUrl = URL.createObjectURL(blob);
				setResolved(objUrl);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
			if (objUrl) URL.revokeObjectURL(objUrl);
		};
	}, [url]);
	return resolved;
}

function MediaItemView({
	item,
	large = false,
	onExpandModel,
}: {
	item: WorkMediaItem;
	large?: boolean;
	onExpandModel?: (item: WorkMediaItem, resolvedSrc: string) => void;
}) {
	const src = useAuthedMediaUrl(item.url);
	const maxH = large ? 480 : 340;
	if (item.kind === "video") {
		return src ? (
			<video
				src={src}
				controls
				autoPlay
				loop
				muted
				playsInline
				style={{ width: "100%", display: "block", maxHeight: maxH, background: "#000" }}
			/>
		) : (
			<div style={{ height: large ? 260 : 180, display: "grid", placeItems: "center", color: "#5ef2c2", fontFamily: "var(--font-mono)", fontSize: 12 }}>
				LOADING VIDEO...
			</div>
		);
	}
	if (item.kind === "model") {
		return src ? (
			<ModelPreview3D
				src={src}
				title={item.title}
				height={large ? 360 : 250}
				onExpand={onExpandModel ? () => onExpandModel(item, src) : undefined}
			/>
		) : (
			<div style={{ height: large ? 360 : 250, display: "grid", placeItems: "center", color: "#5ef2c2", fontFamily: "var(--font-mono)", fontSize: 12, background: "radial-gradient(circle, #0e352b 0%, #04110e 100%)" }}>
				LOADING 3D MODEL...
			</div>
		);
	}
	return src ? (
		<a href={src} target="_blank" rel="noreferrer" style={{ display: "block", background: "#020b09" }}>
			<img
				src={src}
				alt={item.title}
				style={{ width: "100%", display: "block", maxHeight: maxH, objectFit: "contain" }}
			/>
		</a>
	) : (
		<div style={{ height: large ? 260 : 180, display: "grid", placeItems: "center", color: "#5ef2c2", fontFamily: "var(--font-mono)", fontSize: 12 }}>
			LOADING IMAGE...
		</div>
	);
}

function SvgChartCard({ chart, large = false }: { chart: WorkChart; large?: boolean }) {
	const w = large ? 760 : 640;
	const h = large ? 260 : 220;
	const padL = 52;
	const padR = 18;
	const padT = 26;
	const padB = 30;
	const pw = w - padL - padR;
	const ph = h - padT - padB;

	let maxVal = chart.target ?? 1;
	let minVal = 0;
	for (const s of chart.series) {
		for (const pt of s.points) {
			if (pt.y > maxVal) maxVal = pt.y;
			if (pt.y < minVal) minVal = pt.y;
		}
	}
	const span = Math.max(0.01, (maxVal - minVal) * 1.15);
	const yFor = (val: number) => padT + ph - ((val - minVal) / span) * ph;
	const palette = ["#5ef2c2", "#ffbe5c", "#74b9ff", "#ff5c6a"];

	return (
		<div
			style={{
				background: "#03110e",
				border: "1px solid rgba(94, 242, 194, 0.3)",
				padding: 12,
			}}
		>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					marginBottom: 6,
					fontFamily: "var(--font-mono)",
					fontSize: 11,
					letterSpacing: "0.08em",
				}}
			>
				<span style={{ color: "#d8ffee", fontWeight: 700 }}>{chart.title.toUpperCase()}</span>
				<span style={{ color: "#5ef2c2" }}>
					{chart.series[0]?.points.at(-1)?.y}
					{chart.unit}
					{chart.target !== undefined ? ` (budget ${chart.target}${chart.unit})` : ""}
				</span>
			</div>
			<svg viewBox={`0 0 ${w} ${h}`} style={{ width: "100%", height: "auto", display: "block" }}>
				{[0, 0.5, 1].map((frac) => {
					const py = padT + ph - frac * ph;
					const val = minVal + frac * span;
					return (
						<g key={frac}>
							<line
								x1={padL}
								y1={py}
								x2={padL + pw}
								y2={py}
								stroke="rgba(94,242,194,0.14)"
								strokeWidth={1}
							/>
							<text
								x={padL - 8}
								y={py + 4}
								textAnchor="end"
								fill="#70bfa6"
								fontSize={10}
								fontFamily="SF Mono, monospace"
							>
								{val >= 10 ? val.toFixed(0) : val.toFixed(2)}
							</text>
						</g>
					);
				})}
				{chart.target !== undefined && (
					<line
						x1={padL}
						y1={yFor(chart.target)}
						x2={padL + pw}
						y2={yFor(chart.target)}
						stroke="#ffd166"
						strokeDasharray="6 4"
						strokeWidth={1.5}
					/>
				)}
				{chart.series.map((s, si) => {
					const col = s.color || palette[si % palette.length]!;
					const n = s.points.length;
					if (chart.kind === "bar") {
						const bw = Math.max(12, ((pw / Math.max(1, n)) * 0.65) / Math.max(1, chart.series.length));
						return (
							<g key={s.label}>
								{s.points.map((pt, pi) => {
									const bx = padL + (pi / Math.max(1, n)) * pw + si * (bw + 3) + 8;
									const by = yFor(pt.y);
									return (
										<rect
											key={String(pt.x)}
											x={bx}
											y={by}
											width={bw}
											height={Math.max(1, padT + ph - by)}
											fill={col}
											opacity={0.9}
										/>
									);
								})}
							</g>
						);
					}
					const pts = s.points
						.map((pt, pi) => `${padL + (pi / Math.max(1, n - 1)) * pw},${yFor(pt.y)}`)
						.join(" ");
					return (
						<g key={s.label}>
							<polyline fill="none" stroke={col} strokeWidth={2.5} points={pts} />
							{s.points.map((pt, pi) => (
								<circle
									key={String(pt.x)}
									cx={padL + (pi / Math.max(1, n - 1)) * pw}
									cy={yFor(pt.y)}
									r={3.5}
									fill={col}
								/>
							))}
						</g>
					);
				})}
				{/* X labels */}
				{chart.series[0]?.points.map((pt, pi, arr) => (
					<text
						key={String(pt.x)}
						x={padL + (pi / Math.max(1, chart.kind === "bar" ? arr.length : arr.length - 1)) * pw + (chart.kind === "bar" ? 20 : 0)}
						y={h - 8}
						textAnchor="middle"
						fill="#70bfa6"
						fontSize={10}
						fontFamily="SF Mono, monospace"
					>
						{pt.x}
					</text>
				))}
			</svg>
		</div>
	);
}

export function ScreenInspector({
	agent,
	lines,
	source = "desk",
	onClose,
	onSend,
	onApprove,
	onKill,
	onVoiceTalk,
}: ScreenInspectorProps) {
	const isReport = source === "boss-folder";
	const board = agent.workBoard;
	const hasArtifacts = Boolean(
		board && (board.charts.length > 0 || board.media.length > 0 || board.metrics.length > 0),
	);
	const [tab, setTab] = useState<"artifacts" | "context">(hasArtifacts ? "artifacts" : "context");
	const [draft, setDraft] = useState("");
	const [expandedModel, setExpandedModel] = useState<{ item: WorkMediaItem; src: string } | null>(null);
	const isAlert = agent.status === "needs-you" || agent.needsYou !== null;

	// Close expanded 3D model lightbox on Escape before closing the inspector
	useEffect(() => {
		if (!expandedModel) return;
		const onEsc = (e: KeyboardEvent) => {
			if (e.code === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setExpandedModel(null);
			}
		};
		window.addEventListener("keydown", onEsc, true);
		return () => window.removeEventListener("keydown", onEsc, true);
	}, [expandedModel]);

	// Bind Y/N hotkeys for instant approval/deny when inspector is open
	useEffect(() => {
		if (!isAlert) return;
		const onKey = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement | null)?.tagName;
			if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
			if (e.code === "KeyY") {
				e.preventDefault();
				onApprove(true);
			} else if (e.code === "KeyN") {
				e.preventDefault();
				onApprove(false);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [isAlert, onApprove]);

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!draft.trim()) return;
		onSend(draft.trim());
		setDraft("");
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className={`lumon-panel ${isAlert ? "is-alert" : ""}`}
				style={{
					width: isReport ? "min(1240px, 96vw)" : "min(1040px, 94vw)",
					maxHeight: isReport ? "94vh" : "92vh",
				}}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">
						{isReport ? "EXECUTIVE REPORT DOSSIER · " : ""}
						{agent.name} · {agent.harness} · {agent.project}
						{agent.branch ? ` (${agent.branch})` : ""}
					</span>
					<div style={{ display: "flex", gap: 6 }}>
						<button
							type="button"
							className={`lumon-btn ${tab === "artifacts" ? "" : "is-ghost"}`}
							onClick={() => setTab("artifacts")}
						>
							Work Artifacts
						</button>
						<button
							type="button"
							className={`lumon-btn ${tab === "context" ? "" : "is-ghost"}`}
							onClick={() => setTab("context")}
						>
							Raw Context
						</button>
						<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
							Close
						</button>
					</div>
				</div>
				<div className="lumon-panel-body">
					{isAlert && agent.needsYou && (
						<div
							style={{
								padding: "10px 14px",
								border: "1px solid #ff2e42",
								background: "rgba(110,12,24,0.65)",
								display: "flex",
								justifyContent: "space-between",
								alignItems: "center",
								gap: 12,
							}}
						>
							<span style={{ fontSize: 13 }}>
								<strong>{agent.needsYou.reason.toUpperCase()}:</strong>{" "}
								{agent.needsYou.detail ?? "Agent requires operator decision."}
							</span>
							<div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
								<button
									type="button"
									className="lumon-btn is-approve"
									onClick={() => onApprove(true)}
								>
									Approve
								</button>
								<button
									type="button"
									className="lumon-btn is-danger"
									onClick={() => onApprove(false)}
								>
									Deny
								</button>
							</div>
						</div>
					)}

					{tab === "artifacts" && (
						<div style={{ display: "flex", flexDirection: "column", gap: isReport ? 16 : 12 }}>
							<div
								style={{
									padding: isReport ? "16px 20px" : "12px 16px",
									background: "rgba(16, 56, 46, 0.55)",
									border: "1px solid rgba(94, 242, 194, 0.28)",
									fontSize: isReport ? 16 : 14,
									lineHeight: 1.55,
								}}
							>
								<strong
									style={{
										fontFamily: "var(--font-mono)",
										fontSize: isReport ? 11 : 10,
										letterSpacing: "0.1em",
										color: "#5ef2c2",
										marginRight: 10,
									}}
								>
									{(board?.category ?? "general").toUpperCase()}
								</strong>
								{board?.summary ?? agent.activity ?? "Working on assigned task."}
							</div>

							{board && board.metrics.length > 0 && (
								<div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${isReport ? 180 : 150}px, 1fr))`, gap: isReport ? 12 : 8 }}>
									{board.metrics.map((m) => (
										<div
											key={m.label}
											style={{
												padding: isReport ? "14px 16px" : "10px 12px",
												background: "#041411",
												border: `1px solid ${m.status === "bad" ? "#ff2e42" : m.status === "warn" ? "#ffd166" : "rgba(94,242,194,0.35)"}`,
											}}
										>
											<div style={{ fontFamily: "var(--font-mono)", fontSize: isReport ? 11 : 10, color: "#80c4ae", textTransform: "uppercase" }}>
												{m.label}
											</div>
											<div style={{ fontFamily: "var(--font-mono)", fontSize: isReport ? 26 : 20, fontWeight: 700, marginTop: 4 }}>
												{m.value}{" "}
												{m.delta && (
													<span style={{ fontSize: isReport ? 13 : 11, color: m.status === "bad" ? "#ff7c87" : "#5ef2c2" }}>
														{m.delta}
													</span>
												)}
											</div>
										</div>
									))}
								</div>
							)}

							{board?.charts.map((ch) => (
								<SvgChartCard key={ch.id} chart={ch} large={isReport} />
							))}

							{board && board.media.length > 0 && (
								<div style={{ display: "grid", gridTemplateColumns: board.media.length > 1 ? "1fr 1fr" : "1fr", gap: isReport ? 14 : 10 }}>
									{board.media.map((item) => (
										<div
											key={item.id}
											style={{
												background: "#03110e",
												border: "1px solid rgba(94,242,194,0.3)",
												overflow: "hidden",
											}}
										>
											<MediaItemView
												item={item}
												large={isReport}
												onExpandModel={(m, resolvedSrc) => setExpandedModel({ item: m, src: resolvedSrc })}
											/>
											<div style={{ padding: isReport ? "10px 14px" : "8px 10px", fontFamily: "var(--font-mono)", fontSize: isReport ? 12 : 11 }}>
												<strong style={{ color: "#5ef2c2" }}>{item.kind.toUpperCase()}</strong>{" "}
												· {item.title}
												{item.caption && (
													<div style={{ color: "#80c4ae", fontSize: isReport ? 11 : 10, marginTop: 3 }}>{item.caption}</div>
												)}
											</div>
										</div>
									))}
								</div>
							)}

							{!hasArtifacts && (
								<div style={{ padding: 24, textAlign: "center", fontFamily: "var(--font-mono)", fontSize: isReport ? 13 : 12, color: "#80c4ae" }}>
									No visual artifacts published yet. Agents push charts/videos via <code>.office/artifacts.json</code> or <code>report_artifact</code>.
								</div>
							)}
						</div>
					)}

					{tab === "context" && (
						<div
							className="crt-terminal-view"
							style={{
								minHeight: isReport ? 380 : 280,
								maxHeight: isReport ? "62vh" : 420,
								fontSize: isReport ? 13 : 12,
							}}
						>
							{lines.length > 0
								? lines.join("\n")
								: `> Connected to ${agent.name} (${agent.id})\n> Status: ${agent.status}\n> ${agent.activity ?? "Awaiting instruction..."}`}
						</div>
					)}
				</div>

				<form className="lumon-input-row lumon-panel-foot" onSubmit={submit}>
					<input
						className="lumon-input"
						placeholder={`Instruct ${agent.name}...`}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						autoFocus
					/>
					<button type="submit" className="lumon-btn">
						Send
					</button>
					<button type="button" className="lumon-btn is-ghost" onClick={onVoiceTalk}>
						Voice
					</button>
					<button type="button" className="lumon-btn is-danger" onClick={onKill}>
						Sever
					</button>
				</form>
			</div>

			{expandedModel && (
				<div
					className="modal-backdrop"
					style={{ zIndex: 70 }}
					onClick={(e) => {
						e.stopPropagation();
						setExpandedModel(null);
					}}
				>
					<div
						className="lumon-panel"
						style={{ width: "min(980px, 94vw)", maxHeight: "90vh" }}
						onClick={(e) => e.stopPropagation()}
					>
						<div className="lumon-panel-head">
							<span className="lumon-panel-title">3D MODEL · {expandedModel.item.title}</span>
							<button type="button" className="lumon-btn is-ghost" onClick={() => setExpandedModel(null)}>
								ESC CLOSE
							</button>
						</div>
						<ModelPreview3D
							src={expandedModel.src}
							title={expandedModel.item.title}
							height="min(68vh, 620px)"
							expanded
						/>
						{expandedModel.item.caption && (
							<div style={{ padding: "10px 16px", fontFamily: "var(--font-mono)", fontSize: 11, color: "#80c4ae", borderTop: "1px solid var(--lumon-border)" }}>
								{expandedModel.item.caption}
							</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
}
