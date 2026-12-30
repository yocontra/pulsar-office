import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const AVATARS = [
	"Business_Male_01",
	"Business_Female_01",
	"Business_Male_02",
	"Business_Female_02",
	"Business_Male_03",
	"Business_Female_03",
	"Business_Male_04",
	"Business_Female_04",
] as const;

const RAW_DIR = join(import.meta.dir, "../raw/rocketbox");
const API_BASE =
	"https://api.github.com/repos/microsoft/Microsoft-Rocketbox/contents/Assets/Avatars/Professions";

interface GhEntry {
	name: string;
	size: number;
	download_url: string | null;
	type: string;
}

async function fetchJson<T>(url: string): Promise<T> {
	const res = await fetch(url, {
		headers: {
			"User-Agent": "pulsar-office-asset-builder/1.0",
			Accept: "application/vnd.github+json",
		},
	});
	if (!res.ok) {
		throw new Error(`HTTP ${res.status} fetching ${url}`);
	}
	return (await res.json()) as T;
}

async function downloadFile(url: string, dest: string): Promise<void> {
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
	console.log(`  [ok]   ${dest} (${(buf.byteLength / 1024 / 1024).toFixed(2)} MB)`);
}

async function fetchAvatar(name: string): Promise<void> {
	console.log(`\nFetching ${name}...`);
	const dir = join(RAW_DIR, name);
	const texDir = join(dir, "Textures");
	await mkdir(texDir, { recursive: true });

	const exportsList = await fetchJson<GhEntry[]>(`${API_BASE}/${name}/Export`);
	// Prefer facial FBX for jaw/lip-sync bones, fallback to standard FBX.
	const facial = exportsList.find((e) => e.name.endsWith("_facial.fbx"));
	const plain = exportsList.find(
		(e) => e.name.endsWith(".fbx") && !e.name.endsWith("_facial.fbx"),
	);
	const chosen = facial ?? plain;
	if (!chosen?.download_url) {
		throw new Error(`No FBX found for ${name}`);
	}
	await downloadFile(chosen.download_url, join(dir, chosen.name));

	const texList = await fetchJson<GhEntry[]>(`${API_BASE}/${name}/Textures`);
	await Promise.all(
		texList
			.filter((t) => t.type === "file" && t.download_url)
			.map((t) => downloadFile(t.download_url!, join(texDir, t.name))),
	);
}

await mkdir(RAW_DIR, { recursive: true });
for (const avatar of AVATARS) {
	await fetchAvatar(avatar);
}
console.log("\nAll Microsoft Rocketbox avatars fetched.");
