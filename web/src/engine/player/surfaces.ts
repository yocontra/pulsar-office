import * as THREE from "three";

type Detail = "wood-x" | "wood-y" | "ash" | "parkerised" | "plate" | "skin" | "steel" | "blued" | "leather" | "cloth";
interface Surface { color: number; roughness: number; metalness: number; detail?: Detail; clearcoat?: number }

/** Physically plausible surfaces by material name; the GLB keeps its normal maps. */
const SURFACES: Record<string, Surface> = {
	// Hot blue: iron oxide on steel. Dark, and the reflection does the work.
	GunSlide: { color: 0x45474b, roughness: 0.34, metalness: 1, detail: "blued" },
	GunSteel: { color: 0x54565a, roughness: 0.34, metalness: 1, detail: "blued" },
	// Parkerised: a matte phosphate coat.
	GunFrame: { color: 0x3f4040, roughness: 0.56, metalness: 0.85, detail: "parkerised" },
	GunBarrel: { color: 0xa9abac, roughness: 0.3, metalness: 1, detail: "steel" },
	GunBrass: { color: 0xd8b066, roughness: 0.34, metalness: 1, detail: "steel" },
	GunWalnut: { color: 0x4e3223, roughness: 0.52, metalness: 0, detail: "wood-y", clearcoat: 0.1 },
	GunSlideDot: { color: 0xcfccb8, roughness: 0.5, metalness: 0 },
	BatAsh: { color: 0xb08a5e, roughness: 0.46, metalness: 0, detail: "ash", clearcoat: 0.2 },
	BatTape: { color: 0x2b2826, roughness: 0.84, metalness: 0, detail: "leather" },
	SawSteel: { color: 0x5d6063, roughness: 0.27, metalness: 1, detail: "plate" },
	SawEdge: { color: 0xc3c6c7, roughness: 0.26, metalness: 1, detail: "steel" },
	SawBrass: { color: 0xb8924f, roughness: 0.42, metalness: 1, detail: "steel" },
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
/** `worn` is 1 on edges that are rubbed bare. A bevel under a millimetre turns 90 degrees, so its curvature stands out. */
const WEAR = (amount: string, finish: string): string => /* glsl */ `
	float turn = length(fwidth(vNormal)) / max(length(fwidth(vViewPosition)), 1e-5);
	float worn = smoothstep(220.0, 800.0, turn) * smoothstep(0.3, 0.68, dNoise(vObj * 95.0) * 0.7 + dNoise(vObj * 420.0) * 0.3) * ${amount};
	${finish}
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.42, 0.41), worn);`;
const BODY: Record<Detail, string> = {
	"wood-y": WOOD("vObj"),
	"wood-x": WOOD("vObj.yxz"),
	leather: `float g = dNoise(vObj * 1400.0); diffuseColor.rgb *= 0.7 + 0.5 * dNoise(vObj * 60.0) * g; dRough = 0.12 - 0.3 * smoothstep(0.55, 0.9, dNoise(vObj * 34.0));`,
	cloth: `diffuseColor.rgb *= 0.86 + 0.2 * dNoise(vObj * vec3(1500.0, 1500.0, 240.0)) + 0.08 * dNoise(vObj * 45.0);`,
	// Bare metal shows where the surface turns sharply and hands or a holster rub it.
	blued: WEAR("0.75", `dRough = (dNoise(vObj * 34.0) - 0.5) * 0.16 + (dNoise(vObj * 210.0) - 0.5) * 0.07 - 0.08 * worn;
		diffuseColor.rgb *= mix(0.86, 1.1, dNoise(vObj * 52.0));`),
	parkerised: WEAR("0.5", `dRough = (dNoise(vObj * 1900.0) - 0.5) * 0.16 + (dNoise(vObj * 40.0) - 0.5) * 0.12 - 0.2 * worn;
		diffuseColor.rgb *= 0.84 + 0.3 * dNoise(vObj * 1500.0);`),
	// Saw plate: lines of the grinder along the blade, a grey bloom of old oil, bright scratches from the cut.
	plate: `float line = dNoise(vObj * vec3(22.0, 2600.0, 900.0)), bloom = dNoise(vObj * vec3(24.0, 60.0, 24.0)) * 0.6 + dNoise(vObj * 150.0) * 0.4;
		float cut = smoothstep(0.8, 0.95, dNoise(vObj * vec3(9.0, 1500.0, 9.0)));
		diffuseColor.rgb = mix(diffuseColor.rgb * mix(0.72, 1.12, bloom) * (0.94 + 0.12 * line), vec3(0.4), cut * 0.35);
		dRough = (line - 0.5) * 0.1 + (bloom - 0.5) * 0.24;`,
	// Ash: pale, straight, with dark open pores in bands along the length. Dents and dirt on the barrel.
	ash: `vec3 wp = vObj; float warp = dNoise(wp * vec3(26.0, 3.0, 26.0)) * 1.6;
		float ring = 0.5 + 0.5 * sin((wp.x + wp.z * 0.35) * 1000.0 + warp * 5.0); ring = pow(ring, 3.0);
		float pore = smoothstep(0.5, 0.85, dNoise(wp * vec3(1300.0, 26.0, 1300.0))) * ring;
		float dirt = smoothstep(0.52, 0.8, dNoise(wp * vec3(40.0, 14.0, 40.0))) * smoothstep(0.25, 0.5, wp.y);
		diffuseColor.rgb *= mix(1.04, 0.78, ring * 0.75) * (1.0 - 0.45 * pore) * (1.0 - 0.3 * dirt) * (0.9 + 0.2 * dNoise(wp * vec3(80.0, 2.0, 80.0)));
		dRough = 0.18 * pore + 0.14 * dirt;`,
	// Handled steel: fine machining lines, and grease marks where the light catches.
	steel: `float s = dNoise(vObj * 1800.0); float grease = dNoise(vObj * 46.0) * 0.6 + dNoise(vObj * 130.0) * 0.4;
		diffuseColor.rgb *= 0.96 + 0.05 * s; dRough = (s - 0.5) * 0.05 + (grease - 0.5) * 0.09;`,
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
		// The baked roughness has mirror-like patches; on an even finish they read as dark smudges.
		if (s.metalness > 0.5) mat.roughnessMap = mat.metalnessMap = null;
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

const BUMP = /* glsl */ `
	vec3 bump(vec3 n, vec3 view, float h) {
		vec3 px = dFdx(view), py = dFdy(view), r1 = cross(py, n), r2 = cross(n, px);
		float det = dot(px, r1);
		vec3 b = abs(det) * n + sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
		float len = length(b);
		return len > 0.0 ? b / len : n;
	}
	float footprint(vec3 view) { return length(dFdx(view)) + length(dFdy(view)); }`;

/** The maps carry the anatomy; pores and the fine diamond lines of the skin come from the shader at any distance. */
export function handSkin(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
	mat.onBeforeCompile = (sh) => {
		sh.vertexShader = sh.vertexShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vObj;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvObj = position;");
		sh.fragmentShader = sh.fragmentShader
			.replace("#include <common>", `#include <common>\n${NOISE}${BUMP}`)
			.replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
				float isSkin = smoothstep(0.3, 0.38, roughnessFactor);
				float cells = abs(dNoise(vObj * 640.0) - 0.5) * 1.4 + dNoise(vObj * 1500.0 + 7.0) * 0.5;
				roughnessFactor = clamp(roughnessFactor + (cells - 0.6) * 0.14 * isSkin, 0.2, 0.9);`)
			.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
				normal = bump(normal, vViewPosition, cells * 0.00013 * isSkin * smoothstep(0.0022, 0.0005, footprint(vViewPosition)));`);
	};
	mat.customProgramCacheKey = () => "held-hand";
	return mat;
}

/** Woven cloth: twill for the jacket, a fine plain weave for the shirt. */
export function sleeveCloth(mat: THREE.MeshStandardMaterial, kind: "suit" | "shirt"): THREE.MeshStandardMaterial {
	const suit = kind === "suit";
	mat.color.setHex(suit ? 0x3a4148 : 0xe0dfd8);
	mat.roughness = suit ? 0.9 : 0.8;
	mat.side = THREE.DoubleSide;
	mat.defines = { ...mat.defines, USE_UV: "" };
	mat.onBeforeCompile = (sh) => {
		sh.vertexShader = sh.vertexShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vObj; varying vec2 vCloth;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvObj = position; vCloth = uv;");
		sh.fragmentShader = sh.fragmentShader
			.replace("#include <common>", `#include <common>\nvarying vec2 vCloth;${NOISE}${BUMP}
				float weave(vec2 c) {
					${suit ? "float a = sin((c.x + c.y) * 6.2832), b = sin(c.x * 6.2832 * 3.0); return a * 0.7 + b * 0.3;" : "return sin(c.x * 6.2832) * sin(c.y * 6.2832);"}
				}`)
			.replace("#include <color_fragment>", `#include <color_fragment>
				float near = smoothstep(0.0013, 0.0003, footprint(vViewPosition)), thread = weave(vCloth * ${suit ? "150.0" : "230.0"});
				diffuseColor.rgb *= 1.0 + ${suit ? "0.09" : "0.03"} * thread * near + ${suit ? "0.1" : "0.02"} * (dNoise(vObj * vec3(1300.0, 1300.0, 300.0)) - 0.5);`)
			.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
				normal = bump(normal, vViewPosition, thread * near * ${suit ? "0.00004" : "0.00002"});`);
	};
	mat.customProgramCacheKey = () => `held-${kind}`;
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
