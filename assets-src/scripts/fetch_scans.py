"""Fetch the Poly Haven (CC0) models that scripts/blender/build_scans.py turns into GLBs.

    python3 -I assets-src/scripts/fetch_scans.py [out_dir]     # default: assets-src/raw/scans

Every file is checked against the MD5 that the Poly Haven API publishes.
"""
import hashlib, json, os, sys, urllib.request

ASSETS = ("potted_plant_02", "CoffeeCart_01", "mid_century_lounge_chair")
ALLOWED = ("gltf", "bin", "jpg", "png")
ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "raw", "scans"))


def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "asset-fetch/1.0"}), timeout=60).read()


for name in ASSETS:
    files = json.loads(get(f"https://api.polyhaven.com/files/{name}"))
    entry = files["gltf"]["1k"]["gltf"]
    folder = os.path.join(ROOT, name)
    wanted = {os.path.basename(entry["url"]): entry, **entry.get("include", {})}
    # The glTF leaves out the cut-out mask of leaves.
    for key, maps in files.items():
        if "alpha" in key.lower():
            f = maps["1k"].get("png") or maps["1k"]["jpg"]
            wanted["textures/" + os.path.basename(f["url"])] = f
    for rel, f in wanted.items():
        path = os.path.normpath(os.path.join(folder, rel))
        if not path.startswith(folder + os.sep) or path.rsplit(".", 1)[-1] not in ALLOWED:
            raise SystemExit(f"unexpected file {rel}")
        data = get(f["url"])
        if hashlib.md5(data).hexdigest() != f["md5"]:
            raise SystemExit(f"checksum mismatch {rel}")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as out:
            out.write(data)
    print(name, "ok")
