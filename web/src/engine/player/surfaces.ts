import * as THREE from "three";

type Detail = "wood-x" | "wood-y" | "skin" | "steel" | "leather" | "cloth";
interface Surface { color: number; roughness: number; metalness: number; detail?: Detail; clearcoat?: number }

/** Physically plausible surfaces by material name; the GLB keeps its normal maps. */
const SURFACES: Record<string, Surface> = {
	GunSlate: { color: 0x7d848b, roughness: 0.42, metalness: 1, detail: "steel" },
	GunChrome: { color: 0xc4c8ca, roughness: 0.26, metalness: 1, detail: "steel" },
	GunBrass: { color: 0xd8b066, roughness: 0.34, metalness: 1, detail: "steel" },
	GunWalnut: { color: 0x5c3d2a, roughness: 0.55, metalness: 0, detail: "wood-y", clearcoat: 0.1 },
	BatWalnut: { color: 0x6e4a30, roughness: 0.5, metalness: 0, detail: "wood-y", clearcoat: 0.25 },
	BatLeather: { color: 0x43372e, roughness: 0.8, metalness: 0, detail: "leather" },
	BatBrass: { color: 0xd8b066, roughness: 0.36, metalness: 1, detail: "steel" },
	SawSteel: { color: 0xc3c7c9, roughness: 0.32, metalness: 1, detail: "steel" },
	SawBrass: { color: 0xd8b066, roughness: 0.36, metalness: 1, detail: "steel" },
	SawWalnut: { color: 0x65432c, roughness: 0.52, metalness: 0, detail: "wood-x", clearcoat: 0.15 },
	FPArmSuit: { color: 0x3a4148, roughness: 0.88, metalness: 0, detail: "cloth" },
	FPArmSuitDark: { color: 0x2b3036, roughness: 0.9, metalness: 0 },
	FPArmCuff: { color: 0xe4e3dc, roughness: 0.82, metalness: 0 },
	FPArmSkin: { color: 0xd0a288, roughness: 0.52, metalness: 0, detail: "skin" },
};

const NOISE = /* glsl */ `
varying vec3 vObj;
float dHash(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float dNoise(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
		mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
`;
const WOOD = (p: string): string => /* glsl */ `
	vec3 wp = ${p};
	float warp = dNoise(wp * vec3(38.0, 5.0, 38.0)) * 1.4 + dNoise(wp * vec3(9.0, 2.0, 9.0)) * 2.5;
	float ring = 0.5 + 0.5 * sin((wp.x * 1.0 + wp.z * 0.45) * 430.0 + warp * 5.5);
	ring = ring * ring;
	float pore = smoothstep(0.62, 0.9, dNoise(wp * vec3(900.0, 34.0, 900.0)));
	diffuseColor.rgb *= mix(0.72, 1.14, ring * 0.45 + 0.55 * dNoise(wp * vec3(60.0, 3.0, 60.0))) * (1.0 - 0.42 * pore);
	dRough = 0.16 * pore - 0.05 * ring;`;
const BODY: Record<Detail, string> = {
	"wood-y": WOOD("vObj"),
	"wood-x": WOOD("vObj.yxz"),
	leather: `float g = dNoise(vObj * 1400.0); diffuseColor.rgb *= 0.7 + 0.5 * dNoise(vObj * 60.0) * g; dRough = 0.12 - 0.3 * smoothstep(0.55, 0.9, dNoise(vObj * 34.0));`,
	cloth: `diffuseColor.rgb *= 0.86 + 0.2 * dNoise(vObj * vec3(1500.0, 1500.0, 240.0)) + 0.08 * dNoise(vObj * 45.0);`,
	// Handled steel: fine machining lines, and grease marks where the light catches.
	steel: `float s = dNoise(vObj * vec3(1500.0, 1500.0, 60.0)); float grease = dNoise(vObj * 46.0) * 0.6 + dNoise(vObj * 130.0) * 0.4;
		diffuseColor.rgb *= 0.9 + 0.12 * s; dRough = (s - 0.5) * 0.1 + (grease - 0.5) * 0.26;`,
	// Blood under the skin at the fingertips and knuckles, pores, and a little oil.
	skin: `float mott = dNoise(vObj * 70.0) * 0.6 + dNoise(vObj * 190.0) * 0.4; float pores = dNoise(vObj * 1700.0);
		float blood = smoothstep(0.075, 0.13, -vObj.z) * 0.6 + mott * 0.55;
		diffuseColor.rgb *= mix(vec3(1.05, 1.02, 0.98), vec3(1.0, 0.74, 0.66), clamp(blood, 0.0, 1.0)) * (0.93 + 0.1 * pores);
		dRough = (pores - 0.5) * 0.16 + (mott - 0.5) * 0.2;`,
};

/** Give known materials their real colour, plus fine detail computed in object space (no textures to download). */
export function applySurfaces(root: THREE.Object3D): void {
	root.traverse((o) => {
		const mat = (o as THREE.Mesh).material as THREE.MeshPhysicalMaterial | undefined;
		const s = mat && !Array.isArray(mat) ? SURFACES[mat.name] : undefined;
		if (!mat || !s) return;
		mat.color.setHex(s.color);
		// The baked colour maps repeat the base colour, which darkened every metal twice.
		mat.map = null;
		mat.roughness = s.roughness;
		mat.metalness = s.metalness;
		if (s.detail === "cloth" && mat.isMeshPhysicalMaterial) { mat.sheen = 0.25; mat.sheenColor.setHex(0x6a737c); }
		if (s.clearcoat !== undefined && mat.isMeshPhysicalMaterial) { mat.clearcoat = s.clearcoat; mat.clearcoatRoughness = 0.35; }
		if (!s.detail || mat.userData.detail) return;
		const detail = s.detail;
		mat.userData.detail = detail;
		mat.onBeforeCompile = (sh) => {
			sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vObj;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvObj = position;");
			sh.fragmentShader = sh.fragmentShader
				.replace("#include <common>", `#include <common>\n${NOISE}`)
				.replace("#include <color_fragment>", `#include <color_fragment>\nfloat dRough = 0.0; {${BODY[detail]}}`)
				.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + dRough, 0.12, 1.0);");
		};
		mat.customProgramCacheKey = () => `held-${detail}`;
		mat.needsUpdate = true;
	});
}

/** Skin for the generated hands: blood, creases, pores and nails follow the anatomy that the mesh carries. */
export function handSkin(): THREE.MeshStandardMaterial {
	const mat = new THREE.MeshStandardMaterial({ name: "FPHandSkin", color: 0xc99a7e, roughness: 0.5 });
	mat.onBeforeCompile = (sh) => {
		sh.vertexShader = sh.vertexShader
			.replace("#include <common>", "#include <common>\nattribute vec2 aSkin; attribute vec3 aNail; varying vec3 vObj; varying vec2 vSkin; varying vec3 vNail;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvObj = position; vSkin = aSkin; vNail = aNail;");
		sh.fragmentShader = sh.fragmentShader
			.replace("#include <common>", `#include <common>\n${NOISE}
				varying vec2 vSkin; varying vec3 vNail;
				float skinHeight(vec3 p) {
					// Pores, and the fine diamond lines between them.
					float a = dNoise(p * 620.0), b = dNoise(p * 1500.0 + 7.0);
					return (abs(a - 0.5) * 1.3 + b * 0.5);
				}`)
			.replace("#include <color_fragment>", `#include <color_fragment>
				float mott = dNoise(vObj * 75.0) * 0.55 + dNoise(vObj * 210.0) * 0.45;
				vec2 nl = vec2(vNail.x, vNail.y);
				float rim = pow(abs(nl.x), 3.0) + pow(abs(nl.y), 3.0);
				float nail = smoothstep(0.42, 0.56, vNail.z) * (1.0 - smoothstep(0.86, 0.94, rim));
				float fold = smoothstep(0.3, 0.55, vNail.z) * smoothstep(0.8, 0.94, rim) * (1.0 - smoothstep(0.98, 1.3, rim));
				float blood = clamp(vSkin.x * 0.85 + (mott - 0.5) * 0.5, 0.0, 1.0);
				diffuseColor.rgb *= mix(vec3(1.03, 1.02, 0.99), vec3(1.0, 0.70, 0.60), blood) * (0.94 + 0.12 * dNoise(vObj * 900.0));
				// Veins and tendons read as a faint cool tone on the back of the hand.
				diffuseColor.rgb *= mix(vec3(1.0), vec3(0.93, 0.97, 0.99), smoothstep(0.55, 0.8, dNoise(vec3(vObj.x * 95.0, 3.0, vObj.z * 26.0))) * step(0.0, vObj.y) * 0.6);
				// Light that enters a crease comes back red.
				diffuseColor.rgb *= mix(vec3(0.42, 0.24, 0.19), vec3(1.0), smoothstep(0.1, 0.95, vSkin.y));
				vec3 nailCol = mix(vec3(0.86, 0.60, 0.52), vec3(0.93, 0.86, 0.78), smoothstep(0.66, 0.8, nl.y));
				diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - 0.35 * fold), diffuse * 0.1 + nailCol * 0.62, nail);`)
			.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(0.46 + mott * 0.2, 0.27, nail);")
			.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
				{
					vec3 px = dFdx(vViewPosition), py = dFdy(vViewPosition);
					float foot = length(px) + length(py), hgt = skinHeight(vObj) * 0.00016 * (1.0 - nail) * smoothstep(0.0022, 0.0005, foot) - fold * 0.0003;
					vec3 r1 = cross(py, normal), r2 = cross(normal, px);
					float det = dot(px, r1);
					vec3 g = sign(det) * (dFdx(hgt) * r1 + dFdy(hgt) * r2);
					normal = normalize(abs(det) * normal + g);
				}`);
	};
	mat.customProgramCacheKey = () => "held-hand";
	return mat;
}

/** What a held object really mirrors here: bright ceiling panels, white walls, dark green carpet. */
export function officeEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
	const scene = new THREE.Scene();
	const gray = (r: number, g: number, b: number) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide });
	const wall = gray(0.62, 0.63, 0.61), dado = gray(0.1, 0.1, 0.1), ceil = gray(0.42, 0.43, 0.42), floor = gray(0.07, 0.13, 0.1), panel = gray(5, 5.1, 4.9);
	const room = new THREE.Mesh(new THREE.BoxGeometry(7, 3, 11), [wall, wall, ceil, floor, wall, wall]);
	scene.add(room);
	const base = new THREE.Mesh(new THREE.BoxGeometry(6.98, 0.14, 10.98), dado);
	base.position.y = -1.42;
	const panelGeo = new THREE.PlaneGeometry(1.2, 1.9).rotateX(Math.PI / 2);
	for (const x of [-1.9, 0, 1.9]) for (const z of [-3.6, -1.2, 1.2, 3.6]) {
		const p = new THREE.Mesh(panelGeo, panel);
		p.position.set(x, 1.48, z);
		scene.add(p);
	}
	// A dark doorway on one side gives metal an edge to show.
	const door = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 2.3), dado);
	door.position.set(3.45, -0.35, -1.5);
	door.rotation.y = -Math.PI / 2;
	scene.add(base, door);
	const gen = new THREE.PMREMGenerator(renderer);
	const target = gen.fromScene(scene, 0.02);
	gen.dispose();
	for (const o of [room, base, door]) o.geometry.dispose();
	panelGeo.dispose();
	for (const m of [wall, dado, ceil, floor, panel]) m.dispose();
	return target;
}
