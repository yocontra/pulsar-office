/** Box scene ray tracer shared by the baker and by glossy materials. World units are metres. */
export const GI_TRACE_GLSL = /* glsl */ `
uniform highp sampler2D uGiBoxes; // 4 texels per box: min, max, albedo, emission
uniform highp sampler2D uGiCells; // per 1 m column: offset, count, solid boxes (listed first), ceiling height
uniform highp sampler2D uGiIndex;
uniform vec4 uGiCellInfo; // originX, originZ, cellsX, cellsZ

struct GiHit { float t; int box; vec3 n; };

int giIndexAt(int i) { return int(texelFetch(uGiIndex, ivec2(i & 1023, i >> 10), 0).r); }

void giBoxHit(int b, vec3 ro, vec3 rd, vec3 inv, inout GiHit hit) {
	ivec2 bt = ivec2((b & 255) * 4, b >> 8);
	vec3 t0 = (texelFetch(uGiBoxes, bt, 0).xyz - ro) * inv;
	vec3 t1 = (texelFetch(uGiBoxes, bt + ivec2(1, 0), 0).xyz - ro) * inv;
	vec3 a = min(t0, t1), z = max(t0, t1);
	float tn = max(a.x, max(a.y, a.z)), tf = min(z.x, min(z.y, z.z));
	if (tn > 1e-4 && tn < tf && tn < hit.t) {
		hit.t = tn; hit.box = b;
		hit.n = -sign(rd) * vec3(equal(a, vec3(tn)));
	}
}

bool giTrace(vec3 ro, vec3 rd, float tMax, out GiHit hit) {
	hit.t = tMax; hit.box = -1; hit.n = vec3(0.0);
	rd += vec3(lessThan(abs(rd), vec3(1e-5))) * 1e-5;
	vec3 inv = 1.0 / rd;
	vec2 p = ro.xz - uGiCellInfo.xy;
	ivec2 cell = ivec2(floor(p));
	ivec2 stp = ivec2(sign(rd.xz));
	vec2 next = (vec2(cell) + step(0.0, rd.xz) - p) * inv.xz;
	vec2 dt = abs(inv.xz);
	ivec2 dim = ivec2(uGiCellInfo.zw);
	for (int s = 0; s < 96; s++) {
		if (cell.x < 0 || cell.y < 0 || cell.x >= dim.x || cell.y >= dim.y) break;
		vec4 c = texelFetch(uGiCells, cell, 0);
		int off = int(c.x), solid = int(c.z), n = int(c.y);
		for (int i = 0; i < solid; i++) giBoxHit(giIndexAt(off + i), ro, rd, inv, hit);
		float tCell = min(next.x, next.y);
		// Floor, ceiling and lamps: only in the column where the ray leaves the room height
		if (((rd.y > 0.0 ? c.w : 0.0) - ro.y) * inv.y <= tCell + 1e-3)
			for (int i = solid; i < n; i++) giBoxHit(giIndexAt(off + i), ro, rd, inv, hit);
		if (hit.t <= tCell || tCell > tMax) break;
		if (next.x < next.y) { next.x += dt.x; cell.x += stp.x; } else { next.y += dt.y; cell.y += stp.y; }
	}
	return hit.box >= 0;
}
uniform highp sampler2D uGiLightCells; // offset, count of the panels near each column (indices live in uGiIndex)
const float GI_NEAR = 16.0;
/** Cosine at an emitter for a ray that travels along l towards it. */
float giLightCos(float facing, vec3 l) {
	if (facing < 1.5) return l.y;
	if (facing < 2.5) return -l.x;
	if (facing < 3.5) return l.x;
	if (facing < 4.5) return -l.z;
	if (facing < 5.5) return l.z;
	return abs(l.z);
}
vec3 giAlbedo(int b) { return texelFetch(uGiBoxes, ivec2((b & 255) * 4 + 2, b >> 8), 0).rgb; }
vec3 giEmission(int b) { return texelFetch(uGiBoxes, ivec2((b & 255) * 4 + 3, b >> 8), 0).rgb; }
`;

/**
 * Radiance of the ceiling around a reflected hit, box-filtered over the reflection cone.
 * Gives clean, roughness-correct panel reflections from a single ray.
 */
export const GI_CEILING_GLSL = /* glsl */ `
vec3 giCeilingGlow(vec3 hp, float width) {
	ivec2 cell = ivec2(floor(hp.xz - uGiCellInfo.xy));
	if (any(lessThan(cell, ivec2(0))) || any(greaterThanEqual(cell, ivec2(uGiCellInfo.zw)))) return vec3(0.0);
	vec2 c = texelFetch(uGiLightCells, cell, 0).rg;
	vec3 sum = vec3(0.0);
	vec2 w = vec2(max(width, 0.004));
	for (int i = 0; i < int(c.y); i++) {
		int b = giIndexAt(int(c.x) + i);
		ivec2 bt = ivec2((b & 255) * 4, b >> 8);
		vec4 first = texelFetch(uGiBoxes, bt, 0);
		if (first.w > 1.5) continue; // a side lamp is not in the ceiling
		vec2 lo = first.xz, hi = texelFetch(uGiBoxes, bt + ivec2(1, 0), 0).xz;
		if (min(hi.x - lo.x, hi.y - lo.y) < 0.05) continue; // nor is a picture lamp
		vec2 k = smoothstep(lo - w, lo + w, hp.xz) * (1.0 - smoothstep(hi - w, hi + w, hp.xz));
		sum += giEmission(b) * k.x * k.y;
	}
	return sum;
}
`;

/** Six-direction irradiance volume stored as a 2D atlas: columns are height slices, rows are +X -X +Y -Y +Z -Z. */
export const GI_VOLUME_GLSL = /* glsl */ `
uniform highp sampler2D uGiVolume;
uniform vec3 uGiOrigin;
uniform vec3 uGiVoxel;
uniform vec3 uGiDim;

vec3 giFetch(vec3 q, float dir) {
	vec2 xz = clamp(q.xz, vec2(0.5), uGiDim.xz - 0.5);
	float y = clamp(q.y - 0.5, 0.0, uGiDim.y - 1.0);
	float y0 = floor(y), y1 = min(y0 + 1.0, uGiDim.y - 1.0);
	vec2 s = 1.0 / vec2(uGiDim.x * uGiDim.y, uGiDim.z * 6.0);
	vec2 base = vec2(xz.x, xz.y + dir * uGiDim.z);
	return mix(textureLod(uGiVolume, (base + vec2(y0 * uGiDim.x, 0.0)) * s, 0.0).rgb,
		textureLod(uGiVolume, (base + vec2(y1 * uGiDim.x, 0.0)) * s, 0.0).rgb, y - y0);
}
/** Irradiance at a surface. n shades, g pushes the lookup off the surface so that walls cannot leak. */
vec3 giIrradiance(vec3 wp, vec3 n, vec3 g) {
	vec3 q = (wp + g * uGiVoxel * 0.98 - uGiOrigin) / uGiVoxel;
	vec3 w = n * n;
	return giFetch(q, n.x > 0.0 ? 0.0 : 1.0) * w.x + giFetch(q, n.y > 0.0 ? 2.0 : 3.0) * w.y + giFetch(q, n.z > 0.0 ? 4.0 : 5.0) * w.z;
}
`;

export const FULLSCREEN_VERT = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** One batch of cosine-weighted rays per voxel face. Every voxel uses the same directions, so there is no grain. */
export const BAKE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
${GI_TRACE_GLSL}
${GI_VOLUME_GLSL}
uniform int uFirst;
uniform int uRays;
uniform bool uBounce;
uniform sampler2D uMask;
out vec4 outColor;

bool inside(vec3 p) {
	ivec2 cell = ivec2(floor(p.xz - uGiCellInfo.xy));
	if (any(lessThan(cell, ivec2(0))) || any(greaterThanEqual(cell, ivec2(uGiCellInfo.zw)))) return true;
	vec2 c = texelFetch(uGiCells, cell, 0).rg;
	for (int i = 0; i < int(c.y); i++) {
		int b = giIndexAt(int(c.x) + i);
		ivec2 bt = ivec2((b & 255) * 4, b >> 8);
		if (all(greaterThan(p, texelFetch(uGiBoxes, bt, 0).xyz)) && all(lessThan(p, texelFetch(uGiBoxes, bt + ivec2(1, 0), 0).xyz))) return true;
	}
	return false;
}

void main() {
	vec2 px = floor(gl_FragCoord.xy);
	float iy = floor(px.x / uGiDim.x), dir = floor(px.y / uGiDim.z);
	vec3 v = vec3(px.x - iy * uGiDim.x, iy, px.y - dir * uGiDim.z);
	vec3 p = uGiOrigin + (v + 0.5) * uGiVoxel;
	if (texelFetch(uMask, ivec2(v.xz), 0).r < 0.5 || inside(p)) { outColor = vec4(0.0); return; }
	float axis = floor(dir * 0.5), sgn = mod(dir, 2.0) < 0.5 ? 1.0 : -1.0;
	vec3 N = vec3(equal(vec3(axis), vec3(0.0, 1.0, 2.0))) * sgn;
	vec3 T = N.yzx, B = N.zxy;
	vec3 sum = vec3(0.0);
	// Nearby panels: one stratified shadow ray each. Smooth where random hits would leave blotches.
	ivec2 cell = ivec2(floor(p.xz - uGiCellInfo.xy));
	vec2 lc = texelFetch(uGiLightCells, cell, 0).rg;
	vec2 lu = fract(vec2(0.7548776662, 0.5698402909) * float(uFirst / uRays + 1) + 0.5);
	vec3 direct = vec3(0.0);
	for (int i = 0; i < int(lc.y); i++) {
		int b = giIndexAt(int(lc.x) + i);
		vec3 e = giEmission(b);
		if (e.r + e.g + e.b <= 0.0) continue;
		ivec2 bt = ivec2((b & 255) * 4, b >> 8);
		vec3 lo = texelFetch(uGiBoxes, bt, 0).xyz, hi = texelFetch(uGiBoxes, bt + ivec2(1, 0), 0).xyz;
		if (distance((lo.xz + hi.xz) * 0.5, p.xz) > GI_NEAR) continue;
		float facing = texelFetch(uGiBoxes, bt, 0).w;
		vec3 size = hi - lo;
		// Sample point and area on the lit face
		vec3 q = facing < 1.5 ? vec3(mix(lo.x, hi.x, lu.x), lo.y, mix(lo.z, hi.z, lu.y))
			: facing < 3.5 ? vec3(facing < 2.5 ? hi.x : lo.x, mix(lo.yz, hi.yz, lu))
			: vec3(mix(lo.x, hi.x, lu.x), mix(lo.y, hi.y, lu.y), facing < 4.5 ? hi.z : facing < 5.5 ? lo.z : (p.z > hi.z ? hi.z : lo.z));
		float area = facing < 1.5 ? size.x * size.z : facing < 3.5 ? size.y * size.z : size.x * size.y;
		vec3 d = q - p;
		float d2 = dot(d, d), dist = sqrt(d2);
		vec3 l = d / dist;
		float c = dot(l, N);
		float cl = giLightCos(facing, l);
		if (c <= 0.0 || cl <= 0.0) continue;
		GiHit h;
		if (giTrace(p, l, dist - 0.002, h) && h.box != b) continue;
		direct += e * c * cl * area / max(d2, 0.03);
	}
	for (int i = 0; i < uRays; i++) {
		// R2 low-discrepancy sequence mapped to a cosine-weighted hemisphere
		vec2 u = fract(vec2(0.7548776662, 0.5698402909) * float(uFirst + i + 1) + 0.5);
		float r = sqrt(u.x), phi = 6.28318530718 * u.y;
		vec3 rd = normalize(T * (r * cos(phi)) + B * (r * sin(phi)) + N * sqrt(max(1e-4, 1.0 - u.x)));
		GiHit h;
		if (giTrace(p, rd, 60.0, h)) {
			ivec2 bt = ivec2((h.box & 255) * 4, h.box >> 8);
			vec2 lp = (texelFetch(uGiBoxes, bt, 0).xz + texelFetch(uGiBoxes, bt + ivec2(1, 0), 0).xz) * 0.5;
			// Panels within reach were already counted above. The rest (far panels, screens, signs) count here.
			float facing = texelFetch(uGiBoxes, bt, 0).w;
			if (facing > 0.5 && facing < 1.5 && distance(lp, p.xz) > GI_NEAR && giLightCos(facing, rd) > 0.0) sum += giEmission(h.box);
			if (uBounce) sum += giAlbedo(h.box) * giIrradiance(p + rd * h.t, h.n, h.n) * 0.31830988618;
		}
	}
	outColor = vec4(direct + sum * (3.14159265359 / float(uRays)), 1.0);
}
`;

/** Publishes a finished batch and fills voxels inside solids from their open neighbours. */
/** While circuits switch: the stored full light times the live level of the lamps near each column, plus what glowed before. */
export const SWITCH_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uFull;
uniform sampler2D uRest;
uniform sampler2D uLevel;
uniform float uRestGain;
uniform vec3 uGiDim;
out vec4 outColor;
void main() {
	ivec2 px = ivec2(gl_FragCoord.xy);
	vec4 full = texelFetch(uFull, px, 0);
	float level = texelFetch(uLevel, px % ivec2(uGiDim.xz), 0).r;
	outColor = vec4(full.rgb * level + texelFetch(uRest, px, 0).rgb * uRestGain, full.a);
}
`;

export const RESOLVE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform vec3 uGiDim;
out vec4 outColor;
void main() {
	ivec2 px = ivec2(gl_FragCoord.xy);
	vec4 c = texelFetch(uSrc, px, 0);
	if (c.a > 0.5) { outColor = c; return; }
	ivec2 tile = ivec2(uGiDim.xz);
	ivec2 lo = (px / tile) * tile, hi = lo + tile - 1;
	vec4 s = vec4(0.0);
	for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
		vec4 k = texelFetch(uSrc, clamp(px + ivec2(x, y), lo, hi), 0);
		s += vec4(k.rgb, 1.0) * step(0.5, k.a) * ((x == 0 || y == 0) ? 2.0 : 1.0);
	}
	outColor = s.a > 0.0 ? vec4(s.rgb / s.a, 1.0) : vec4(0.0);
}
`;

/**
 * Soft contact shadows from people, furniture and loose things, each a few boxes. The blocked part of
 * the ceiling light has a closed form, so there is no shadow map, no noise and no hard edge.
 */
export const GI_OCCLUDER_GLSL = /* glsl */ `
#define GI_MAX_OCC 64
uniform vec4 uGiOcc[GI_MAX_OCC];  // centre of a box, squared reach
uniform vec4 uGiOccHalf[GI_MAX_OCC];  // half extents
uniform highp usampler2D uGiOccGrid;  // per half-metre cell: the 16 strongest boxes, 8 bits each, 255 = end
uniform vec2 uGiOccOrigin;
uniform int uGiOff;
// Share of the light that near boxes take away: the size that each box shows in this direction, over the distance.
float giOcclusion(vec3 p, vec3 n) {
	float v = 1.0;
	if ((uGiOff & 1) != 0) return v;
	ivec2 cell = ivec2(floor((p.xz - uGiOccOrigin) * 2.0));
	if (any(lessThan(cell, ivec2(0))) || any(greaterThanEqual(cell, ivec2(64)))) return v;
	uvec4 list = texelFetch(uGiOccGrid, cell, 0);
	for (int k = 0; k < 16; k++) {
		uint i = (list[k >> 2] >> uint((k & 3) * 8)) & 255u;
		if (i == 255u) break;
		vec4 s = uGiOcc[i];
		vec3 d = s.xyz - p, h = uGiOccHalf[i].xyz;
		float d2 = dot(d, d);
		if (d2 > s.w) continue;
		// Points on the box itself keep their light.
		if (all(lessThan(abs(d), h * 1.08 + 0.006))) continue;
		vec3 w = abs(d) * inversesqrt(d2);
		float area = 4.0 * (h.y * h.z * w.x + h.x * h.z * w.y + h.x * h.y * w.z);
		float c = clamp(dot(n, d) * inversesqrt(d2) * 0.9 + 0.1, 0.0, 1.0);
		v *= 1.0 - c * area / (3.1416 * d2 + area) * (1.0 - d2 / s.w);
	}
	// Many boxes together (legs, seat, chair, person) hide the same part of the ceiling more than once. Bounced light stays.
	return 0.24 + 0.76 * pow(v, 1.7);
}
`;
