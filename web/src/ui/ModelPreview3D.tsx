import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

interface ModelPreview3DProps {
	src: string;
	title: string;
	height?: number | string;
	expanded?: boolean;
	onExpand?: () => void;
}

function formatTris(tris: number): string {
	if (tris >= 1_000_000) return `${(tris / 1_000_000).toFixed(2)}M TRIS`;
	if (tris >= 1000) return `${(tris / 1000).toFixed(1)}K TRIS`;
	return `${tris} TRIS`;
}

const TEX_KEYS = ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap", "alphaMap"];

export function ModelPreview3D({ src, title, height = 250, expanded = false, onExpand }: ModelPreview3DProps) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
	const [triCount, setTriCount] = useState<number>(0);
	const [wireframe, setWireframe] = useState(false);
	const wireframeRef = useRef(false);
	const materialsRef = useRef<THREE.MeshStandardMaterial[]>([]);
	const resetFnRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		wireframeRef.current = wireframe;
		for (const mat of materialsRef.current) {
			mat.wireframe = wireframe;
			mat.needsUpdate = true;
		}
	}, [wireframe]);

	useEffect(() => {
		const container = hostRef.current;
		if (!container || !src) return;

		setStatus("loading");
		setTriCount(0);
		materialsRef.current = [];

		let disposed = false;
		let rafId = 0;

		const width = container.clientWidth || 320;
		const heightPx = container.clientHeight || 240;

		const renderer = new THREE.WebGLRenderer({
			antialias: true,
			alpha: true,
			powerPreference: "high-performance",
		});
		renderer.setPixelRatio(window.devicePixelRatio);
		renderer.setSize(width, heightPx);
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.1;
		renderer.outputColorSpace = THREE.SRGBColorSpace;
		renderer.domElement.style.display = "block";
		renderer.domElement.style.width = "100%";
		renderer.domElement.style.height = "100%";
		container.innerHTML = "";
		container.appendChild(renderer.domElement);

		const scene = new THREE.Scene();

		const pmrem = new THREE.PMREMGenerator(renderer);
		const roomEnv = new RoomEnvironment();
		const envRT = pmrem.fromScene(roomEnv, 0.04);
		scene.environment = envRT.texture;

		const hemi = new THREE.HemisphereLight(0xeefcf6, 0x162b24, 0.72);
		const key = new THREE.DirectionalLight(0xffffff, 1.35);
		key.position.set(3.2, 4.8, 3.6);
		const rim = new THREE.DirectionalLight(0x88f5d0, 0.55);
		rim.position.set(-3.4, 2.2, -3.2);
		scene.add(hemi, key, rim);

		const grid = new THREE.GridHelper(3.4, 12, 0x2f7d65, 0x11362c);
		grid.position.y = -0.002;
		scene.add(grid);

		const camera = new THREE.PerspectiveCamera(38, width / Math.max(1, heightPx), 0.05, 100);
		camera.position.set(2.2, 1.4, 2.8);

		const controls = new OrbitControls(camera, renderer.domElement);
		controls.enableDamping = true;
		controls.dampingFactor = 0.08;
		controls.autoRotate = true;
		controls.autoRotateSpeed = 1.4;
		controls.minDistance = 0.6;
		controls.maxDistance = 14;
		const stopRotateOnDrag = () => {
			controls.autoRotate = false;
		};
		controls.addEventListener("start", stopRotateOnDrag);

		const base = (import.meta.env.BASE_URL || "./").replace(/\/?$/, "/");
		const draco = new DRACOLoader();
		draco.setDecoderPath(`${base}draco/`);
		const loader = new GLTFLoader();
		loader.setDRACOLoader(draco);

		let loadedRoot: THREE.Object3D | null = null;
		let mixer: THREE.AnimationMixer | null = null;
		let defaultDist = 3.2;
		let targetY = 0.6;

		const applyDefaultCamera = () => {
			const d = defaultDist;
			camera.position.set(d * 0.65, targetY + d * 0.42, d * 0.82);
			controls.target.set(0, targetY, 0);
			controls.autoRotate = true;
			controls.update();
		};
		resetFnRef.current = applyDefaultCamera;

		loader.load(
			src,
			(gltf) => {
				if (disposed) {
					disposeObject(gltf.scene);
					return;
				}
				const root = gltf.scene;
				loadedRoot = root;

				// Center & normalize scale to fit studio pedestal cleanly
				const rawBox = new THREE.Box3().setFromObject(root);
				const rawSize = new THREE.Vector3();
				const rawCenter = new THREE.Vector3();
				rawBox.getSize(rawSize);
				rawBox.getCenter(rawCenter);
				const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.001);
				const scale = 1.9 / maxDim;
				root.scale.setScalar(scale);
				root.position.set(-rawCenter.x * scale, -rawBox.min.y * scale, -rawCenter.z * scale);

				const stdMats: THREE.MeshStandardMaterial[] = [];
				let tris = 0;
				root.traverse((obj) => {
					const mesh = obj as THREE.Mesh;
					if (!mesh.isMesh) return;
					const geo = mesh.geometry;
					if (geo) {
						if (geo.index) tris += Math.round(geo.index.count / 3);
						else if (geo.attributes.position) tris += Math.round(geo.attributes.position.count / 3);
					}
					const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
					for (const m of mats) {
						if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial || "wireframe" in m) {
							const sm = m as THREE.MeshStandardMaterial;
							sm.wireframe = wireframeRef.current;
							stdMats.push(sm);
						}
					}
				});
				materialsRef.current = stdMats;
				setTriCount(tris);
				scene.add(root);

				const normBox = new THREE.Box3().setFromObject(root);
				const sphere = new THREE.Sphere();
				normBox.getBoundingSphere(sphere);
				targetY = Math.max(0.2, sphere.center.y);
				const halfFov = THREE.MathUtils.degToRad(camera.fov * 0.5);
				defaultDist = Math.max(1.8, (sphere.radius / Math.sin(halfFov)) * 1.15);
				applyDefaultCamera();

				if (gltf.animations.length > 0) {
					mixer = new THREE.AnimationMixer(root);
					mixer.clipAction(gltf.animations[0]!).play();
				}

				setStatus("ready");
			},
			undefined,
			() => {
				if (!disposed) setStatus("error");
			},
		);

		const resizeObserver = new ResizeObserver(() => {
			if (disposed || !hostRef.current) return;
			const w = hostRef.current.clientWidth || 320;
			const h = hostRef.current.clientHeight || 240;
			camera.aspect = w / Math.max(1, h);
			camera.updateProjectionMatrix();
			renderer.setPixelRatio(window.devicePixelRatio);
			renderer.setSize(w, h);
		});
		resizeObserver.observe(container);

		const timer = new THREE.Timer();
		const tick = () => {
			if (disposed) return;
			rafId = requestAnimationFrame(tick);
			timer.update();
			const dt = Math.min(0.05, timer.getDelta());
			mixer?.update(dt);
			controls.update();
			renderer.render(scene, camera);
		};
		rafId = requestAnimationFrame(tick);

		function disposeObject(obj: THREE.Object3D) {
			const seenGeo = new Set<THREE.BufferGeometry>();
			const seenMat = new Set<THREE.Material>();
			const seenTex = new Set<THREE.Texture>();
			obj.traverse((node) => {
				const mesh = node as THREE.Mesh;
				if (mesh.geometry && !seenGeo.has(mesh.geometry)) {
					seenGeo.add(mesh.geometry);
					mesh.geometry.dispose();
				}
				if (mesh.material) {
					const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
					for (const m of mats) {
						if (seenMat.has(m)) continue;
						seenMat.add(m);
						const rec = m as unknown as Record<string, unknown>;
						for (const k of TEX_KEYS) {
							const tex = rec[k] as THREE.Texture | undefined;
							if (tex && tex.isTexture && !seenTex.has(tex)) {
								seenTex.add(tex);
								tex.dispose();
							}
						}
						m.dispose();
					}
				}
				const sk = (node as THREE.SkinnedMesh).skeleton;
				if (sk) sk.dispose();
			});
		}

		return () => {
			disposed = true;
			cancelAnimationFrame(rafId);
			resizeObserver.disconnect();
			timer.dispose();
			if (mixer && loadedRoot) {
				mixer.stopAllAction();
				mixer.uncacheRoot(loadedRoot);
			}
			if (loadedRoot) disposeObject(loadedRoot);
			grid.geometry.dispose();
			if (Array.isArray(grid.material)) grid.material.forEach((m) => m.dispose());
			else grid.material.dispose();
			controls.removeEventListener("start", stopRotateOnDrag);
			controls.dispose();
			draco.dispose();
			roomEnv.dispose();
			envRT.dispose();
			pmrem.dispose();
			renderer.dispose();
			renderer.forceContextLoss();
			if (renderer.domElement.parentNode === container) {
				container.removeChild(renderer.domElement);
			}
			resetFnRef.current = null;
			materialsRef.current = [];
		};
	}, [src]);

	const stopProp = (e: React.SyntheticEvent) => e.stopPropagation();

	return (
		<div
			onMouseDown={stopProp}
			onMouseUp={stopProp}
			onWheel={stopProp}
			onContextMenu={stopProp}
			style={{
				position: "relative",
				width: "100%",
				height,
				background: "radial-gradient(circle at 50% 38%, #0e352b 0%, #04110e 78%, #020907 100%)",
				overflow: "hidden",
				cursor: status === "ready" ? "grab" : "default",
				userSelect: "none",
			}}
			aria-label={`Interactive 3D preview of ${title}`}
		>
			<div ref={hostRef} style={{ position: "absolute", inset: 0 }} />

			{status === "loading" && (
				<div
					style={{
						position: "absolute",
						inset: 0,
						display: "grid",
						placeItems: "center",
						pointerEvents: "none",
						color: "#5ef2c2",
						fontFamily: "var(--font-mono)",
						fontSize: 11,
						letterSpacing: "0.08em",
					}}
				>
					LOADING 3D MODEL...
				</div>
			)}

			{status === "error" && (
				<div
					style={{
						position: "absolute",
						inset: 0,
						display: "grid",
						placeItems: "center",
						pointerEvents: "none",
						color: "#ff9ba3",
						fontFamily: "var(--font-mono)",
						fontSize: 11,
						letterSpacing: "0.08em",
					}}
				>
					FAILED TO LOAD 3D MODEL
				</div>
			)}

			{status === "ready" && (
				<>
					<div
						style={{
							position: "absolute",
							top: 8,
							left: 8,
							display: "flex",
							gap: 6,
							pointerEvents: "none",
							fontFamily: "var(--font-mono)",
							fontSize: 9,
							letterSpacing: "0.08em",
							color: "#b7f7df",
						}}
					>
						<span
							style={{
								background: "rgba(4, 17, 14, 0.78)",
								border: "1px solid rgba(94, 242, 194, 0.3)",
								padding: "2px 6px",
							}}
						>
							3D · {formatTris(triCount)}
						</span>
					</div>

					<div
						style={{
							position: "absolute",
							top: 8,
							right: 8,
							display: "flex",
							gap: 5,
							zIndex: 2,
						}}
					>
						<button
							type="button"
							className={`hud-key-btn ${wireframe ? "is-active-tab" : ""}`}
							style={{ fontSize: 9, padding: "2px 6px" }}
							onClick={(e) => {
								e.stopPropagation();
								setWireframe((w) => !w);
							}}
						>
							WIRE
						</button>
						<button
							type="button"
							className="hud-key-btn"
							style={{ fontSize: 9, padding: "2px 6px" }}
							onClick={(e) => {
								e.stopPropagation();
								resetFnRef.current?.();
							}}
						>
							RESET
						</button>
						{onExpand && !expanded && (
							<button
								type="button"
								className="hud-key-btn"
								style={{ fontSize: 9, padding: "2px 6px" }}
								onClick={(e) => {
									e.stopPropagation();
									onExpand();
								}}
							>
								EXPAND
							</button>
						)}
					</div>

					<div
						style={{
							position: "absolute",
							bottom: 6,
							left: 8,
							pointerEvents: "none",
							fontFamily: "var(--font-mono)",
							fontSize: 9,
							letterSpacing: "0.06em",
							color: "rgba(183, 247, 223, 0.72)",
							background: "rgba(4, 17, 14, 0.62)",
							padding: "2px 6px",
						}}
					>
						DRAG TO ORBIT · SCROLL ZOOM
					</div>
				</>
			)}
		</div>
	);
}
