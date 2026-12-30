import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEX_DIR = join(import.meta.dir, "../../web/public/textures");
const HDRI_DIR = join(TEX_DIR, "hdri");

interface PolyHavenFiles {
	Diffuse?: Record<string, { jpg?: { url: string }; png?: { url: string } }>;
	nor_gl?: Record<string, { jpg?: { url: string }; png?: { url: string } }>;
	Rough?: Record<string, { jpg?: { url: string }; png?: { url: string } }>;
	ao?: Record<string, { jpg?: { url: string }; png?: { url: string } }>;
	hdri?: Record<string, { hdr?: { url: string } }>;
}

async function download(url: string, dest: string): Promise<void> {
	if (existsSync(dest)) {
		console.log(`  [skip] ${dest}`);
		return;
	}
	const res = await fetch(url, {
		headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
	});
	if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
	const buf = await res.arrayBuffer();
	await writeFile(dest, new Uint8Array(buf));
	console.log(`  [ok]   ${dest} (${(buf.byteLength / 1024).toFixed(0)} KB)`);
}

async function pickTexture(
	category: string,
	preferred: string[],
): Promise<string> {
	for (const id of preferred) {
		const res = await fetch(`https://api.polyhaven.com/info/${id}`, {
			headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
		});
		if (res.ok) return id;
	}
	const list = (await (
		await fetch(`https://api.polyhaven.com/assets?t=textures&c=${category}`, {
			headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
		})
	).json()) as Record<string, unknown>;
	const first = Object.keys(list)[0];
	if (!first) throw new Error(`No Poly Haven texture for category ${category}`);
	return first;
}

async function fetchPbrSet(slug: string, assetId: string): Promise<void> {
	console.log(`\nTexture set ${slug} <- ${assetId}`);
	const dir = join(TEX_DIR, slug);
	await mkdir(dir, { recursive: true });
	const files = (await (
		await fetch(`https://api.polyhaven.com/files/${assetId}`, {
			headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
		})
	).json()) as PolyHavenFiles;

	const grab = async (
		group: Record<string, { jpg?: { url: string }; png?: { url: string } }> | undefined,
		outBase: string,
	) => {
		if (!group) return;
		const resKey = group["1k"] ? "1k" : group["2k"] ? "2k" : Object.keys(group)[0];
		if (!resKey) return;
		const url = group[resKey]?.jpg?.url ?? group[resKey]?.png?.url;
		if (!url) return;
		const ext = url.endsWith(".png") ? "png" : "jpg";
		await download(url, join(dir, `${outBase}.${ext}`));
	};

	await Promise.all([
		grab(files.Diffuse, "albedo"),
		grab(files.nor_gl, "normal"),
		grab(files.Rough, "roughness"),
		grab(files.ao, "ao"),
	]);
}

async function fetchHdri(preferred: string[]): Promise<void> {
	await mkdir(HDRI_DIR, { recursive: true });
	let chosen = "";
	for (const id of preferred) {
		const res = await fetch(`https://api.polyhaven.com/info/${id}`, {
			headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
		});
		if (res.ok) {
			chosen = id;
			break;
		}
	}
	if (!chosen) {
		const list = (await (
			await fetch("https://api.polyhaven.com/assets?t=hdris&c=indoor", {
				headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
			})
		).json()) as Record<string, unknown>;
		chosen = Object.keys(list)[0]!;
	}
	console.log(`\nHDRI <- ${chosen}`);
	const files = (await (
		await fetch(`https://api.polyhaven.com/files/${chosen}`, {
			headers: { "User-Agent": "pulsar-office-asset-builder/1.0" },
		})
	).json()) as PolyHavenFiles;
	const url = files.hdri?.["1k"]?.hdr?.url ?? files.hdri?.["2k"]?.hdr?.url;
	if (!url) throw new Error(`No HDR URL for ${chosen}`);
	await download(url, join(HDRI_DIR, "office-env.hdr"));
}

const sets: Array<[string, string, string[]]> = [
	["walnut", "wood", ["walnut_veneer", "dark_wood", "american_walnut", "wood_cabinet_worn_long"]],
	["metal", "metal", ["brushed_metal", "metal_plate_02", "clean_metal", "blue_metal_plate"]],
];

for (const [slug, cat, prefs] of sets) {
	const id = await pickTexture(cat, prefs);
	await fetchPbrSet(slug, id);
}

await fetchHdri([
	"empty_warehouse_01",
	"studio_small_09",
	"studio_small_03",
	"modern_buildings_night",
	"photo_studio_01",
	"hospital_room",
	"small_empty_room_3",
]);
console.log("\nAll Poly Haven CC0 PBR textures & HDRI fetched.");

// Packed maps of the large planes: CC0 scans from ambientCG plus procedural height fields, built by build_surface_maps.py.
const scanDir = await mkdtemp(join(tmpdir(), "surface-scans-"));
for (const id of ["Carpet012", "Terrazzo013"]) {
	const dir = join(scanDir, id);
	await mkdir(dir, { recursive: true });
	const zip = join(dir, `${id}.zip`);
	const res = await fetch(`https://ambientcg.com/get?file=${id}_2K-JPG.zip`, { headers: { "User-Agent": "asset-builder/1.0" } });
	if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${id}`);
	await writeFile(zip, new Uint8Array(await res.arrayBuffer()));
	await Bun.$`unzip -qo ${zip} -d ${dir}`;
}
await Bun.$`uv run --with pillow --with numpy --with scipy python ${join(import.meta.dir, "build_surface_maps.py")} ${scanDir} ${join(TEX_DIR, "surfaces")}`;
await rm(scanDir, { recursive: true, force: true });
