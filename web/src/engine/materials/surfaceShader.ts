import * as THREE from "three";

/**
 * World-space surface detail for the large planes of the office. One GLSL body per kind, so there is one program per kind.
 * `material.color` stays the true mean albedo: every body multiplies it by a factor whose mean is 1.
 */
export type SurfaceKind = "ceiling" | "carpet" | "terrazzo" | "wall" | "diffuser" | "metal" | "carpetTile" | "enamel" | "perforated";

export interface SurfaceTextures {
	ceiling?: THREE.Texture;
	paint?: THREE.Texture;
	carpet?: THREE.Texture;
	terrazzo?: THREE.Texture;
	macro?: THREE.Texture;
}

/** Mean of the blue channel (detail maps) or of the linear colour (terrazzo). Printed by build_surface_maps.py. */
export const MAP_MEAN = {
	ceiling: 0.876,
	paint: 0.9,
	carpet: 0.414,
	terrazzo: [0.5546, 0.5373, 0.4982] as const,
};

const VERT_DECL = /* glsl */ `
varying vec3 vSfPos;
varying vec3 vSfN;
varying vec2 vSfUv;
#ifdef SF_DATA
attribute vec4 aSurf;
varying vec4 vSfData;
#endif
`;

const VERT_MAIN = /* glsl */ `
{
	vec4 sfP = vec4(transformed, 1.0);
	vec3 sfN = objectNormal;
	#ifdef USE_INSTANCING
		sfP = instanceMatrix * sfP;
		sfN = mat3(instanceMatrix) * sfN;
	#endif
	vSfPos = (modelMatrix * sfP).xyz;
	vSfN = mat3(modelMatrix) * sfN;
	vSfUv = uv;
	#ifdef SF_DATA
		vSfData = aSurf;
	#endif
}
`;

const FRAG_DECL = /* glsl */ `
varying vec3 vSfPos;
varying vec3 vSfN;
varying vec2 vSfUv;
#ifdef SF_DATA
varying vec4 vSfData;
#endif
uniform sampler2D uSfDetail;
uniform sampler2D uSfMacro;
uniform vec3 uSfMean;
vec3 sfNormal;
float sfRough;
float sfMetal;
float sfEmit;
float sfHash(vec2 p) {
	vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
	q += dot(q, q.yzx + 33.33);
	return fract((q.x + q.y) * q.z);
}
vec2 sfHash2(vec2 p) { return vec2(sfHash(p + 17.3), sfHash(p + 71.9)); }
/** Quarter-turn number 0..3 as a rotation matrix. */
mat2 sfTurn(float h) {
	float k = floor(h * 4.0);
	return k < 1.0 ? mat2(1.0, 0.0, 0.0, 1.0) : k < 2.0 ? mat2(0.0, 1.0, -1.0, 0.0) : k < 3.0 ? mat2(-1.0, 0.0, 0.0, -1.0) : mat2(0.0, -1.0, 1.0, 0.0);
}
vec2 sfUnpack(vec3 t) { return t.xy * 2.0 - 1.0; }
/** Pixel coverage of a line of half-width hw at distance d, for footprint fw. */
float sfLine(float d, float hw, float fw) {
	float f = max(fw, 1e-5);
	return clamp((hw - abs(d)) / f + 0.5, 0.0, 1.0) * min(1.0, 2.0 * hw / f);
}
`;

const BODY: Record<Exclude<SurfaceKind, "carpetTile" | "perforated">, string> = {
	/* uv = tile units (one tile is about 0.6 m). */
	ceiling: /* glsl */ `
	vec2 id = floor(vSfUv), f = vSfUv - id;
	vec2 h = sfHash2(id + floor(vSfPos.y * 10.0));
	float h3 = sfHash(id * 1.7 + 5.1);
	mat2 R = sfTurn(h.x);
	vec3 t = textureGrad(uSfDetail, R * (f - 0.5) + h, R * dFdx(vSfUv), R * dFdy(vSfUv)).rgb;
	vec3 mac = texture2D(uSfMacro, vSfUv * 0.31 + h * 3.0).rgb;
	vec3 tone = vec3(t.b / uSfMean.x) * (1.0 + (h.y - 0.5) * 0.09 + (mac.r - 0.5) * 0.06);
	tone *= mix(vec3(1.0), vec3(1.0, 0.975, 0.92), h3 * h3);
	float wet = step(0.994, h3) * mac.b * smoothstep(0.62, 0.2, length(f - h));
	tone *= mix(vec3(1.0), vec3(0.74, 0.58, 0.36), min(wet * 1.2, 0.75));
	vec2 e2 = min(f, 1.0 - f) * 0.6;
	float e = min(e2.x, e2.y) - 0.012;
	tone *= mix(0.60, 1.0, smoothstep(-0.001, 0.010, e));
	// The 24 mm T-bar face is drawn here and not as geometry, so it has exact coverage at every distance.
	vec2 fw = fwidth(vSfUv) * 0.6;
	float bar = max(sfLine(e2.x, 0.012, fw.x), sfLine(e2.y, 0.012, fw.y));
	diffuseColor.rgb *= mix(tone, vec3(1.03) * (1.0 + (mac.r - 0.5) * 0.06), bar);
	vec2 n = (1.0 - bar) * ( (sfUnpack(t) * R) * 0.9 + (f - 0.5) * mix(0.006, 0.05, h.y * h.y) + (h - 0.5) * 0.012);
	sfNormal = vec3(n.x, -1.0, n.y);
	sfRough = mix(0.94, 0.4, bar);
	`,

	/* uv = metres from the floor centre. aSurf = (door x, door z, half x, half z of the desk block); half x < 0 = corridor. */
	carpet: /* glsl */ `
	vec2 p = vSfPos.xz * vec2(1.0, -1.0);
	vec3 mac = texture2D(uSfMacro, p * 0.083).rgb;
	vec3 mac2 = texture2D(uSfMacro, p.yx * 0.29 + 0.37).rgb;
	vec2 q = p / 1.3;
	vec2 dx = dFdx(q), dy = dFdy(q);
	float px = length(max(abs(dx), abs(dy))) * 1.3;
	#ifdef SF_TILES
		// 0.5 m carpet tiles laid quarter-turned: the pile direction alternates, and each tile has its own dye lot.
		vec2 tid = floor(vSfUv / 0.5), tf = vSfUv - tid * 0.5;
		float turned = mod(tid.x + tid.y, 2.0), lot = sfHash(tid + 9.0);
		if (turned > 0.5) { q = vec2(q.y, -q.x); dx = vec2(dx.y, -dx.x); dy = vec2(dy.y, -dy.x); }
		q += sfHash2(tid) * 3.0;
	#endif
	float l = (mac.r * 0.7 + mac2.r * 0.3) * 14.0, i = floor(l), k = fract(l);
	vec3 a = textureGrad(uSfDetail, q + sin(vec2(3.0, 7.0) * i), dx, dy).rgb;
	vec3 b = textureGrad(uSfDetail, q + sin(vec2(3.0, 7.0) * (i + 1.0)), dx, dy).rgb;
	vec3 t = mix(a, b, smoothstep(0.25, 0.75, k - 0.3 * (a.b - b.b)));

	vec2 u = vSfUv;
	float wear;
	if (vSfData.z < 0.0) {
		wear = exp(-pow(u.x / 0.62, 2.0));
	} else {
		vec2 door = vSfData.xy, toward = clamp(door, -vSfData.zw, vSfData.zw) - door;
		vec2 pd = u - door;
		float s = clamp(dot(pd, toward) / max(dot(toward, toward), 0.01), 0.0, 1.0);
		float d1 = length(pd - toward * s);
		vec2 bd = abs(u) - vSfData.zw;
		float d2 = abs(length(max(bd, 0.0)) + min(max(bd.x, bd.y), 0.0) - 0.35);
		wear = max(exp(-pow(d1 / 0.48, 2.0)), 0.75 * exp(-pow(d2 / 0.42, 2.0)));
	}
	// One continuous lane: only its strength drifts, over several metres.
	wear *= 0.85 + 0.3 * mac.r;

	vec3 V = normalize(cameraPosition - vSfPos);
	// Vacuum marks: strokes 0.36 m wide lay the pile in opposite directions, so they show only through the view angle.
	#ifdef SF_TILES
	float lay = (turned * 2.0 - 1.0) * (1.0 - 0.7 * wear);
	float nap = 1.0 + (lot - 0.5) * 0.05 + lay * (0.008 + 0.03 * (V.z * V.z - V.x * V.x));
	vec2 te = min(tf, 0.5 - tf);
	float seam = 0.7 * max(sfLine(te.x, 0.0009, px), sfLine(te.y, 0.0009, px));
	#else
	float stroke = u.x + (mac.r - 0.5) * 0.10 + (mac2.r - 0.5) * 0.05;
	float lay = clamp(sin(stroke * 8.7266) * 5.0, -1.0, 1.0) * (1.0 - 0.85 * wear) * (0.35 + 0.65 * sfHash(vec2(floor(stroke / 0.36), 4.0)));
	float nap = 1.0 + lay * (0.022 + 0.05 * V.z * (1.0 - V.y));
	float seam = sfLine(mod(vSfPos.x + 0.55 + (mac2.g - 0.5) * 0.002, 3.66) - 1.83, 0.0016, px);
	#endif
	float tone = t.b / uSfMean.x;
	vec3 col = mix(vec3(0.86, 0.94, 1.06), vec3(1.14, 1.06, 0.94), clamp(tone * 0.5, 0.0, 1.0));
	tone = mix(tone, 0.55 + tone * 0.45, wear * 0.55);
	col *= tone * nap * (1.0 + (mac.r - 0.5) * 0.16) * (1.0 - 0.45 * seam);
	float g = dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1));
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(g) * vec3(1.12, 1.05, 0.9) + 0.012, wear * 0.2) * col;
	// Fibre ends catch light at a low angle.
	diffuseColor.rgb *= 1.0 + 0.45 * pow(1.0 - clamp(V.y, 0.0, 1.0), 4.0);
	vec2 n = sfUnpack(t);
	#ifdef SF_TILES
		if (turned > 0.5) n = vec2(-n.y, n.x);
		n = n * mix(1.25, 0.6, wear) + (turned > 0.5 ? vec2(0.05, 0.0) : vec2(0.0, 0.05));
	#else
		n = n * mix(1.25, 0.6, wear) + vec2(0.0, lay * 0.05);
	#endif
	sfNormal = vec3(n.x, 1.0, -n.y);
	sfRough = 0.97;
	`,

	/* uv = metres from the floor centre. */
	terrazzo: /* glsl */ `
	vec2 g = vSfUv / 1.22 + 0.5, id = floor(g), f = g - id;
	vec2 h = sfHash2(id + 3.0);
	mat2 R = sfTurn(h.x);
	vec2 q = vSfUv / 0.6;
	vec3 t = textureGrad(uSfDetail, R * q + h, R * dFdx(q), R * dFdy(q)).rgb;
	vec3 mac = texture2D(uSfMacro, vSfUv * 0.21 + 0.11).rgb;
	vec3 mac2 = texture2D(uSfMacro, vSfUv.yx * 0.83).rgb;
	float lum = dot(t, vec3(0.3333)) / uSfMean.y;
	diffuseColor.rgb *= t / uSfMean * (1.0 + (h.y - 0.5) * 0.05 + (mac.r - 0.5) * 0.10);
	vec2 e2 = min(f, 1.0 - f) * 1.22;
	vec2 fw = fwidth(vSfUv);
	float strip = max(sfLine(e2.x, 0.0024, fw.x), sfLine(e2.y, 0.0024, fw.y));
	float gap = max(sfLine(e2.x - 0.0031, 0.0007, fw.x), sfLine(e2.y - 0.0031, 0.0007, fw.y));
	diffuseColor.rgb *= 1.0 - 0.6 * gap;
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.56, 0.40, 0.17) * (0.8 + 0.4 * mac2.r), strip);
	sfMetal = mix(metalness, 0.92, strip);
	float dull = smoothstep(0.42, 0.66, mac.r) * 0.08 + mac2.g * 0.03 + (mac2.r - 0.5) * 0.03;
	sfRough = clamp(roughness + dull - 0.05 * step(lum, 0.55), 0.08, 0.8);
	sfRough = mix(sfRough, 0.34 + 0.2 * mac2.r, strip);
	vec2 n = (h - 0.5) * 0.0035 + (mac2.rb - 0.5) * 0.004;
	sfNormal = vec3(n.x, 1.0, -n.y);
	`,

	/* uv = (metres along the wall, height). aSurf = (joint pitch, wall length, height of the horizontal joint, wall seed). */
	wall: /* glsl */ `
	vec3 N = normalize(vSfN);
	vec3 T = abs(N.y) > 0.5 ? vec3(1.0, 0.0, 0.0) : cross(vec3(0.0, 1.0, 0.0), N);
	vec3 B = cross(N, T);
	vec2 u = vSfUv, fw = fwidth(u);
	float pitch = vSfData.x, len = vSfData.y, yj = vSfData.z;
	vec2 cell = vec2(pitch > 0.0 ? floor(u.x / pitch) : 0.0, step(yj, u.y)) + vSfData.w * 7.0;
	vec2 h = sfHash2(cell);
	vec3 t = texture2D(uSfDetail, u * 2.0 + h).rgb;
	vec3 mac = texture2D(uSfMacro, u * 0.23 + h).rgb;
	vec3 low = texture2D(uSfMacro, u * vec2(0.9, 1.3) + h.yx).rgb;
	float tone = t.b / uSfMean.x * (1.0 + (h.x - 0.5) * 0.028 + (mac.r - 0.5) * 0.07);
	float base = exp(-max(u.y - 0.1, 0.0) / 0.2);
	float rub = min(1.0, low.g * (base * 1.7 + 0.10)) * smoothstep(0.34, 0.56, mac.r + base * 0.12);
	tone *= 1.0 - 0.06 * base * (0.4 + mac.r) - rub * 0.42;
	diffuseColor.rgb *= tone * mix(vec3(1.0), vec3(1.0, 0.985, 0.95), base * 0.5);
	vec2 n = sfUnpack(t) * 0.55 + (mac.rb - 0.5) * 0.012;
	sfRough = roughness + (mac.r - 0.5) * 0.12 + rub * 0.15;

	// Shadow-gap joints, 9 mm wide and 9 mm deep. The eye ray is traced into the slot, so the joint has true parallax.
	const float HW = 0.0045, DEEP = 0.009;
	vec3 V = normalize(cameraPosition - vSfPos);
	vec3 r = vec3(-dot(V, T), -dot(V, B), max(dot(V, N), 0.02));
	float du = 1.0, dv = u.y - yj;
	if (pitch > 0.0 && u.x > pitch * 0.5 && u.x < len - pitch * 0.5) du = u.x - floor(u.x / pitch + 0.5) * pitch;
	if (yj <= 0.0) dv = 1.0;
	float cu = sfLine(du, HW, fw.x), cv = sfLine(dv, HW, fw.y);
	float c = max(cu, cv);
	if (c > 0.0) {
		bool vert = cu >= cv;
		float d = vert ? du : dv, dir = vert ? r.x : r.y;
		float side = dir > 0.0 ? HW - d : HW + d;
		float depth = min(DEEP, side * r.z / max(abs(dir), 1e-3));
		bool hitSide = depth < DEEP;
		float shade = mix(0.70, 0.24, depth / DEEP) * (hitSide ? 1.0 : 0.8);
		diffuseColor.rgb *= mix(1.0, shade, c);
		vec2 sn = hitSide ? (vert ? vec2(-sign(dir), 0.0) : vec2(0.0, -sign(dir))) : vec2(0.0);
		n = mix(n, sn * 1.6, c);
		sfRough = mix(sfRough, 0.9, c);
	}
	// 2 mm eased edge on both sides of a joint.
	float eu = abs(du) - HW, ev = abs(dv) - HW;
	n.x += sign(-du) * sfLine(eu - 0.001, 0.001, fw.x) * (1.0 - c) * 0.7;
	n.y += sign(-dv) * sfLine(ev - 0.001, 0.001, fw.y) * (1.0 - c) * 0.7;
	sfNormal = N + T * n.x + B * n.y;
	`,

	/* Instanced unit plane that faces down; uv 0..1 over the lens. */
	diffuser: /* glsl */ `
	const float PITCH = 0.0095;
	vec2 p = vSfPos.xz;
	vec3 V = normalize(cameraPosition - vSfPos);
	vec2 q = fract(p / PITCH) - 0.5;
	float fw = max(fwidth(p.x), fwidth(p.y)) / PITCH;
	float vis = smoothstep(0.55, 0.16, fw);
	vec2 facet = abs(q.x) > abs(q.y) ? vec2(sign(q.x), 0.0) : vec2(0.0, sign(q.y));
	float ridge = smoothstep(0.0, 0.12, min(abs(abs(q.x) - abs(q.y)), 0.5 - max(abs(q.x), abs(q.y))));
	float seed = sfHash(floor(p * 0.8 + 0.5) + 2.0);
	vec3 mac = texture2D(uSfMacro, p * 0.6 + seed).rgb;
	float ndv = abs(V.y);
	float tubes = 1.0 + 0.22 * cos(6.2831853 * vSfUv.y * 4.0 + 3.14159);
	vec2 e = min(vSfUv, 1.0 - vSfUv);
	float ends = mix(0.72, 1.0, smoothstep(0.0, 0.11, e.x)) * mix(0.80, 1.0, smoothstep(0.0, 0.07, e.y));
	float cutoff = mix(0.70, 1.04, smoothstep(0.08, 0.62, ndv));
	float lens = 1.0 + vis * (0.42 * dot(facet, V.xz) - 0.24 * (1.0 - ridge));
	float dust = 1.0 - 0.10 * mac.b * smoothstep(0.35, 0.0, min(e.x, e.y)) - 0.05 * mac.g;
	// Close to clipping, as on a photograph that is exposed for the walls; the tubes behind the acrylic stay just visible.
	sfEmit = 0.62 * tubes * ends * cutoff * lens * dust * (0.97 + 0.06 * seed);
	diffuseColor.rgb *= dust;
	sfNormal = vec3(facet.x * 0.35 * vis, -1.0, facet.y * 0.35 * vis);
	sfRough = roughness;
	`,

	/* Satin metal: handling marks and fine scratches change the gloss, not the colour. */
	metal: /* glsl */ `
	vec3 N = normalize(vSfN), an = abs(N);
	vec2 u = an.x > 0.6 ? vSfPos.zy : an.y > 0.6 ? vSfPos.xz : vSfPos.xy;
	vec3 mac = texture2D(uSfMacro, u * 1.7).rgb;
	vec3 fine = texture2D(uSfMacro, u.yx * 7.0).rgb;
	diffuseColor.rgb *= 1.0 + (mac.r - 0.5) * 0.06;
	sfRough = clamp(roughness + (mac.r - 0.5) * 0.05 + fine.g * 0.10, 0.1, 0.9);
	sfNormal = N + vec3(fine.r - 0.5, mac.r - 0.5, fine.b - 0.3) * 0.006;
	`,

	/* Stove-enamelled sheet steel, projected along the dominant axis. Hands polish the gloss, the colour stays. */
	enamel: /* glsl */ `
	vec3 N = normalize(vSfN), aN = abs(N);
	vec2 p = aN.y > 0.6 ? vSfPos.xz : aN.x > aN.z ? vSfPos.zy : vSfPos.xy;
	vec3 t = texture2D(uSfDetail, p * 1.4).rgb, mac = texture2D(uSfMacro, p * 0.45).rgb;
	diffuseColor.rgb *= (0.5 + 0.5 * t.b / uSfMean.x) * (1.0 + (mac.r - 0.5) * 0.06);
	sfRough = clamp(roughness + (mac.r - 0.5) * 0.22 + (mac.b - 0.3) * 0.08, 0.15, 0.95);
	vec2 bump = sfUnpack(t) * 0.18;
	#ifdef SF_PERF
		// 6 mm holes on a 25 mm pitch. They fade to their mean coverage when they are smaller than a pixel.
		vec2 c = fract(p / 0.025) - 0.5;
		float fw = max(fwidth(p.x), fwidth(p.y)), r = length(c) * 0.025;
		float hole = mix(clamp((0.003 - r) / max(fw, 1e-5) + 0.5, 0.0, 1.0), 0.0452, smoothstep(0.005, 0.0125, fw)) * step(0.6, aN.x);
		float lip = clamp(1.0 - abs(r - 0.0034) / max(fw, 0.0006), 0.0, 1.0) * (1.0 - smoothstep(0.001, 0.003, fw)) * step(0.6, aN.x);
		diffuseColor.rgb *= 1.0 - 0.93 * hole;
		sfRough = mix(sfRough, 0.95, hole);
		bump += normalize(c + 1e-4) * lip * 0.5;
	#endif
	sfNormal = N + (aN.y > 0.6 ? vec3(bump.x, 0.0, bump.y) : aN.x > aN.z ? vec3(0.0, bump.y, bump.x) : vec3(bump, 0.0));
	`,
};

const DETAIL: Record<SurfaceKind, keyof SurfaceTextures> = {
	ceiling: "ceiling",
	carpet: "carpet",
	terrazzo: "terrazzo",
	wall: "paint",
	diffuser: "macro",
	metal: "macro",
	carpetTile: "carpet",
	enamel: "paint",
	perforated: "paint",
};

/** Floors, walls and carpets carry the aSurf attribute. */
const HAS_DATA: Partial<Record<SurfaceKind, true>> = { carpet: true, carpetTile: true, wall: true };

/** Adds the detail of `kind` to a material. Without its maps the material keeps its plain mean albedo. */
export function applySurface<T extends THREE.MeshStandardMaterial>(mat: T, kind: SurfaceKind, maps: SurfaceTextures): T {
	// What a bullet meets here (props/Wrecks.ts).
	mat.userData.surface = { ceiling: "plaster", wall: "plaster", terrazzo: "plaster", carpet: "carpet", carpetTile: "carpet", diffuser: "lamp", metal: "metal", enamel: "metal", perforated: "metal" }[kind];
	const detail = maps[DETAIL[kind]];
	const macro = maps.macro;
	if (!detail || !macro) return mat;
	const mean =
		kind === "terrazzo"
			? new THREE.Vector3(...MAP_MEAN.terrazzo)
			: new THREE.Vector3().setScalar(kind === "ceiling" ? MAP_MEAN.ceiling : DETAIL[kind] === "carpet" ? MAP_MEAN.carpet : MAP_MEAN.paint);
	const prev = mat.onBeforeCompile;
	const prevKey = mat.customProgramCacheKey.bind(mat);
	const prevId = Object.hasOwn(mat, "customProgramCacheKey") ? prevKey() : "";
	mat.onBeforeCompile = (shader, renderer) => {
		prev.call(mat, shader, renderer);
		shader.uniforms.uSfDetail = { value: detail };
		shader.uniforms.uSfMacro = { value: macro };
		shader.uniforms.uSfMean = { value: mean };
		const def = (HAS_DATA[kind] ? "#define SF_DATA\n" : "") + (kind === "carpetTile" ? "#define SF_TILES\n" : kind === "perforated" ? "#define SF_PERF\n" : "");
		const body = BODY[kind === "carpetTile" ? "carpet" : kind === "perforated" ? "enamel" : kind];
		shader.vertexShader = `${def}${shader.vertexShader}`
			.replace("#include <common>", `#include <common>\n${VERT_DECL}`)
			.replace("#include <project_vertex>", `#include <project_vertex>\n${VERT_MAIN}`);
		shader.fragmentShader = `${def}${shader.fragmentShader}`
			.replace("#include <common>", `#include <common>\n${FRAG_DECL}`)
			.replace(
				"#include <map_fragment>",
				`#include <map_fragment>\nsfEmit = 1.0; sfMetal = metalness; sfRough = roughness; sfNormal = vSfN;\n{\n${body}\n}`,
			)
			.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = sfRough;")
			.replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = sfMetal;")
			.replace(
				"#include <normal_fragment_maps>",
				"#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(normalize(sfNormal), 0.0)).xyz);",
			)
			.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= sfEmit;");
	};
	mat.customProgramCacheKey = () => `${prevId}|surface-${kind}`;
	return mat;
}
