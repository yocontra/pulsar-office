import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { FloorLayout } from "../engine/FloorLayout.ts";

interface FloorplanMapProps {
	layout: FloorLayout;
	agents: OfficeAgent[];
	playerPos: { x: number; z: number };
	onTeleportLobby: () => void;
	onTeleportRoom: (roomId: string) => void;
	onClose: () => void;
}

export function FloorplanMap({
	layout,
	agents,
	playerPos,
	onTeleportLobby,
	onTeleportRoom,
	onClose,
}: FloorplanMapProps) {
	const pad = 3.5;
	const minX = layout.bounds.minX - pad;
	const maxX = layout.bounds.maxX + pad;
	const minZ = layout.bounds.minZ - pad;
	const maxZ = layout.bounds.maxZ + pad;
	const width = maxX - minX;
	const height = maxZ - minZ;

	const toX = (wx: number) => wx - minX;
	const toY = (wz: number) => wz - minZ;

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="lumon-panel"
				style={{ width: "min(820px, 95vw)" }}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">
						Lumon Severed Floor Directory · Click Any Wing to Fast-Travel
					</span>
					<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
						TAB CLOSE
					</button>
				</div>
				<div className="lumon-panel-body">
					<svg
						className="floorplan-svg"
						viewBox={`0 0 ${width} ${height}`}
						role="img"
						aria-label="Office floorplan map"
					>
						{/* Corridor spine */}
						<rect
							x={toX(layout.corridor.minX)}
							y={toY(layout.corridor.minZ)}
							width={layout.corridor.maxX - layout.corridor.minX}
							height={layout.corridor.maxZ - layout.corridor.minZ}
							fill="#0d2621"
							stroke="#3d9980"
							strokeWidth={0.14}
						/>

						{/* Lobby */}
						<g className="floorplan-room" onClick={onTeleportLobby}>
							<rect
								x={toX(layout.lobby.minX)}
								y={toY(layout.lobby.minZ)}
								width={layout.lobby.maxX - layout.lobby.minX}
								height={layout.lobby.maxZ - layout.lobby.minZ}
								fill="#11342c"
								stroke="#5ef2c2"
								strokeWidth={0.18}
							/>
							<text
								x={toX(0)}
								y={toY(0.5)}
								textAnchor="middle"
								fill="#d8f8ed"
								fontSize={1.1}
								fontFamily="SF Mono, monospace"
								fontWeight={600}
							>
								RECEPTION
							</text>
						</g>

						{/* Project rooms */}
						{layout.rooms.map((r) => (
							<g
								key={r.id}
								className="floorplan-room"
								onClick={() => onTeleportRoom(r.id)}
							>
								<rect
									x={toX(r.minX)}
									y={toY(r.minZ)}
									width={r.maxX - r.minX}
									height={r.maxZ - r.minZ}
									fill={r.hasAlert ? "#3d0810" : "#0e3d28"}
									stroke={r.hasAlert ? "#ff2e42" : "#5ef2c2"}
									strokeWidth={r.hasAlert ? 0.24 : 0.14}
								/>
								<text
									x={toX(r.center.x)}
									y={toY(r.minZ + 1.5)}
									textAnchor="middle"
									fill={r.hasAlert ? "#ffc8ce" : "#d8f8ed"}
									fontSize={0.95}
									fontFamily="SF Mono, monospace"
									fontWeight={700}
								>
									{r.displayName}
								</text>
								<text
									x={toX(r.center.x)}
									y={toY(r.maxZ - 0.8)}
									textAnchor="middle"
									fill={r.hasAlert ? "#ff6e7b" : "#7ad4b8"}
									fontSize={0.62}
									fontFamily="SF Mono, monospace"
								>
									{r.agentCount}/{r.desks.length} DESKS
									{r.hasAlert ? ` · ! ${r.alertCount} ALERT` : ""}
								</text>
								{/* Agent dots inside room */}
								{r.desks.map((d) => {
									const a = d.agentId
										? agents.find((it) => it.id === d.agentId)
										: null;
									const isAlert = a?.status === "needs-you" || a?.needsYou != null;
									return (
										<circle
											key={d.key}
											cx={toX(d.seatPos.x)}
											cy={toY(d.seatPos.z)}
											r={0.34}
											fill={
												!a
													? "rgba(180,220,206,0.22)"
													: isAlert
														? "#ff2e42"
														: a.status === "busy"
															? "#5ef2c2"
															: "#9ec8ba"
											}
										/>
									);
								})}
							</g>
						))}

						{/* Player marker */}
						<circle
							cx={toX(playerPos.x)}
							cy={toY(playerPos.z)}
							r={0.55}
							fill="#ffe08a"
							stroke="#061411"
							strokeWidth={0.14}
						/>
					</svg>
				</div>
			</div>
		</div>
	);
}
