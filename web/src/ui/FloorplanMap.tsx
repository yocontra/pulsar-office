import type { HandoffLink, OfficeAgent } from "../../../src/shared/types.ts";
import type { FloorLayout, RoomSpec } from "../engine/FloorLayout.ts";

interface FloorplanMapProps {
	layout: FloorLayout;
	agents: OfficeAgent[];
	handoffs?: HandoffLink[];
	agentPositions?: Array<{ agentId: string; x: number; z: number; locomotion: string }>;
	playerPos: { x: number; z: number };
	onTeleportLobby: () => void;
	onTeleportBoss: () => void;
	onTeleportWeaponsRoom: () => void;
	onTeleportConference: (roomIndex?: number) => void;
	onTeleportCoffee: () => void;
	onTeleportRoom: (roomId: string) => void;
	onTeleportAgent: (agentId: string) => void;
	onCallMeeting: (room: RoomSpec) => void;
	onCallLeadsMeeting: () => void;
	onClose: () => void;
}

export function FloorplanMap({
	layout,
	agents,
	handoffs = [],
	agentPositions = [],
	playerPos,
	onTeleportLobby,
	onTeleportBoss,
	onTeleportWeaponsRoom,
	onTeleportConference,
	onTeleportCoffee,
	onTeleportRoom,
	onTeleportAgent,
	onCallMeeting,
	onCallLeadsMeeting,
	onClose,
}: FloorplanMapProps) {
	const pad = 3.5;
	const minX = layout.bounds.minX - pad;
	const maxX = layout.bounds.maxX + pad;
	const minZ = layout.bounds.minZ - pad;
	const maxZ = layout.bounds.maxZ + pad;
	const width = maxX - minX;
	const height = maxZ - minZ;
	const uiScale = Math.max(1, Math.max(width, height) / 48);

	const toX = (wx: number) => wx - minX;
	const toY = (wz: number) => wz - minZ;

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="lumon-panel"
				style={{ width: "min(860px, 95vw)" }}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">
						Operations Floor Radar · Click Any Room or Agent Dot to Jump
					</span>
					<div style={{ display: "flex", gap: 8 }}>
						<button
							type="button"
							className="lumon-btn"
							onClick={() => {
								onClose();
								onCallLeadsMeeting();
							}}
						>
							CALL PROJECT LEADS [L]
						</button>
						<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
							TAB CLOSE
						</button>
					</div>
				</div>
				<div className="lumon-panel-body">
					<svg
						className="floorplan-svg"
						viewBox={`0 0 ${width} ${height}`}
						role="img"
						aria-label="Office floorplan map"
					>
						{/* All Conference Rooms (Main Boardroom + extra side subagent team rooms) */}
						{layout.conferenceRooms.map((cRoom, idx) => (
							<g key={cRoom.id} className="floorplan-room" onClick={() => onTeleportConference(idx)}>
								<rect
									x={toX(cRoom.minX)}
									y={toY(cRoom.minZ)}
									width={cRoom.maxX - cRoom.minX}
									height={cRoom.maxZ - cRoom.minZ}
									fill="#103028"
									stroke="#5ef2c2"
									strokeWidth={0.2 * uiScale}
								/>
								<text
									x={toX(cRoom.center.x)}
									y={toY(cRoom.center.z + 0.25)}
									textAnchor="middle"
									fill="#d8f8ed"
									fontSize={0.85 * uiScale}
									fontFamily="SF Mono, monospace"
									fontWeight={700}
								>
									{cRoom.label}
								</text>
							</g>
						))}

						{/* Coffee Room / Break Lounge off East corridor */}
						<g className="floorplan-room" onClick={onTeleportCoffee}>
							<rect
								x={toX(layout.coffeeRoom.minX)}
								y={toY(layout.coffeeRoom.minZ)}
								width={layout.coffeeRoom.maxX - layout.coffeeRoom.minX}
								height={layout.coffeeRoom.maxZ - layout.coffeeRoom.minZ}
								fill="#2a2417"
								stroke="#e2ba6e"
								strokeWidth={0.18}
							/>
							<text
								x={toX(layout.coffeeRoom.center.x)}
								y={toY(layout.coffeeRoom.center.z + 0.25)}
								textAnchor="middle"
								fill="#f7e5bc"
								fontSize={0.85}
								fontFamily="SF Mono, monospace"
								fontWeight={700}
							>
								COFFEE ROOM
							</text>
						</g>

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
							<g key={r.id}>
								<g className="floorplan-room" onClick={() => onTeleportRoom(r.id)}>
									<rect
										x={toX(r.minX)}
										y={toY(r.minZ)}
										width={r.maxX - r.minX}
										height={r.maxZ - r.minZ}
										fill={r.hasAlert ? "#3d0810" : "#0e3d28"}
										stroke={r.hasAlert ? "#ff2e42" : "#5ef2c2"}
										strokeWidth={(r.hasAlert ? 0.24 : 0.14) * uiScale}
									/>
									<text
										x={toX(r.center.x)}
										y={toY(r.minZ + 1.5 * uiScale)}
										textAnchor="middle"
										fill={r.hasAlert ? "#ffc8ce" : "#d8f8ed"}
										fontSize={0.95 * uiScale}
										fontFamily="SF Mono, monospace"
										fontWeight={700}
									>
										{r.displayName}
									</text>
									<text
										x={toX(r.center.x)}
										y={toY(r.maxZ - 0.8 * uiScale)}
										textAnchor="middle"
										fill={r.hasAlert ? "#ff6e7b" : "#7ad4b8"}
										fontSize={0.6 * uiScale}
										fontFamily="SF Mono, monospace"
									>
										{r.agentCount}/{r.desks.length} DESKS
										{r.hasAlert ? ` · ! ${r.alertCount} ALERT` : ""}
									</text>
								</g>
								{/* Call Meeting chip */}
								{r.agentCount > 0 && (
									<g
										className="floorplan-room"
										onClick={(e) => {
											e.stopPropagation();
											onCallMeeting(r);
										}}
									>
										<rect
											x={toX(r.center.x - 2.3 * uiScale)}
											y={toY(r.minZ + 2.1 * uiScale)}
											width={4.6 * uiScale}
											height={1.15 * uiScale}
											rx={0.2 * uiScale}
											fill="rgba(16, 62, 50, 0.9)"
											stroke="#5ef2c2"
											strokeWidth={0.08 * uiScale}
										/>
										<text
											x={toX(r.center.x)}
											y={toY(r.minZ + 2.86 * uiScale)}
											textAnchor="middle"
											fill="#d8f8ed"
											fontSize={0.54 * uiScale}
											fontFamily="SF Mono, monospace"
											fontWeight={700}
										>
											CALL MEETING
										</text>
									</g>
								)}
								{/* Clickable agent dots inside room */}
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
											r={(a ? 0.52 : 0.34) * (uiScale > 1.3 ? 1.15 : 1)}
											style={{ cursor: a ? "pointer" : "default" }}
											fill={
												!a
													? "rgba(180,220,206,0.22)"
													: isAlert
														? "#ff2e42"
														: a.status === "busy"
															? "#5ef2c2"
															: "#9ec8ba"
											}
											stroke={a ? "#061411" : "none"}
											strokeWidth={0.08}
											onClick={(e) => {
												if (!a) return;
												e.stopPropagation();
												onTeleportAgent(a.id);
											}}
										>
											{a && (
												<title>{`${a.name} (${a.status}) · ${a.branch ?? "main"} — ${a.needsYou?.detail ?? a.activity ?? ""}`}</title>
											)}
										</circle>
									);
								})}
							</g>
						))}

						{/* Live handoff / wait beams between desks */}
						{handoffs.map((h, i) => {
							const a = layout.desksByAgent.get(h.fromId);
							const b = layout.desksByAgent.get(h.toId);
							if (!a || !b) return null;
							return (
								<line
									key={`hf-${i}`}
									x1={toX(a.seatPos.x)}
									y1={toY(a.seatPos.z)}
									x2={toX(b.seatPos.x)}
									y2={toY(b.seatPos.z)}
									stroke="#ffbe5c"
									strokeWidth={0.14}
									strokeDasharray="0.45 0.3"
								/>
							);
						})}

						{/* Weapons Room / Severance Armory */}
						<g className="floorplan-room" onClick={onTeleportWeaponsRoom}>
							<rect
								x={toX(layout.weaponsRoom.minX)}
								y={toY(layout.weaponsRoom.minZ)}
								width={layout.weaponsRoom.maxX - layout.weaponsRoom.minX}
								height={layout.weaponsRoom.maxZ - layout.weaponsRoom.minZ}
								fill="#29120b"
								stroke="#ff8547"
								strokeWidth={0.22}
							/>
							<text
								x={toX(layout.weaponsRoom.center.x)}
								y={toY(layout.weaponsRoom.center.z - 0.5)}
								textAnchor="middle"
								fill="#ffd8c2"
								fontSize={0.85}
								fontFamily="SF Mono, monospace"
								fontWeight={700}
							>
								WEAPONS
							</text>
							<text
								x={toX(layout.weaponsRoom.center.x)}
								y={toY(layout.weaponsRoom.center.z + 0.8)}
								textAnchor="middle"
								fill="#ffb38a"
								fontSize={0.85}
								fontFamily="SF Mono, monospace"
								fontWeight={700}
							>
								ROOM
							</text>
						</g>

						{/* Boss's Office executive suite */}
						<g className="floorplan-room" onClick={onTeleportBoss}>
							<rect
								x={toX(layout.bossOffice.minX)}
								y={toY(layout.bossOffice.minZ)}
								width={layout.bossOffice.maxX - layout.bossOffice.minX}
								height={layout.bossOffice.maxZ - layout.bossOffice.minZ}
								fill="#0f2d24"
								stroke="#c9a65a"
								strokeWidth={0.22}
							/>
							<text
								x={toX(layout.bossOffice.center.x)}
								y={toY(layout.bossOffice.center.z - 0.5)}
								textAnchor="middle"
								fill="#f3dca2"
								fontSize={0.9}
								fontFamily="SF Mono, monospace"
								fontWeight={700}
							>
								BOSS'S
							</text>
							<text
								x={toX(layout.bossOffice.center.x)}
								y={toY(layout.bossOffice.center.z + 0.8)}
								textAnchor="middle"
								fill="#f3dca2"
								fontSize={0.9}
								fontFamily="SF Mono, monospace"
								fontWeight={700}
							>
								OFFICE
							</text>
						</g>

						{/* Live moving agents overlay */}
						{agentPositions.map((ap) => {
							const a = agents.find((it) => it.id === ap.agentId);
							if (!a) return null;
							const moving = ap.locomotion === "walking-to-boss" || ap.locomotion === "sprinting-back" || ap.locomotion === "in-meeting";
							if (!moving && ap.locomotion !== "at-boss-desk") return null;
							return (
								<circle
									key={`live-${ap.agentId}`}
									cx={toX(ap.x)}
									cy={toY(ap.z)}
									r={0.44}
									style={{ cursor: "pointer" }}
									fill={ap.locomotion === "sprinting-back" ? "#ffbe5c" : "#5ef2c2"}
									stroke="#061411"
									strokeWidth={0.12}
									onClick={(e) => {
										e.stopPropagation();
										onTeleportAgent(ap.agentId);
									}}
								>
									<title>{`${a.name} (${ap.locomotion})`}</title>
								</circle>
							);
						})}

						{/* Player marker */}
						<circle
							cx={toX(playerPos.x)}
							cy={toY(playerPos.z)}
							r={0.55 * uiScale}
							fill="#ffe08a"
							stroke="#061411"
							strokeWidth={0.14 * uiScale}
						/>
					</svg>
				</div>
			</div>
		</div>
	);
}
