#!/usr/bin/env bash
# Rebuild every GLB in web/public/models from source, then run the QA gate.
#
#   scripts/blender/build_all.sh            # props + characters + QA
#   scripts/blender/build_all.sh props      # only the ten prop GLBs
#   scripts/blender/build_all.sh characters # only refiner-0..3 (+ characterClips.generated.ts)
#   scripts/blender/build_all.sh qa         # only the QA report
#
# Needs Blender 5.3 (override the binary with BLENDER=/path/to/blender). The Rocketbox
# source avatars (MIT) are fetched once into assets-src/raw/ when they are missing.
set -euo pipefail
cd "$(dirname "$0")/../.."
BLENDER="${BLENDER:-/opt/homebrew/bin/blender}"
STEP="${1:-all}"

run() {
	"$BLENDER" --background --factory-startup --python-exit-code 1 --python "$@"
}

if [[ "$STEP" == "all" || "$STEP" == "props" ]]; then
	run scripts/blender/build_props.py
fi
if [[ "$STEP" == "all" || "$STEP" == "characters" ]]; then
	[[ -d assets-src/raw/rocketbox/Business_Male_01 ]] || bun assets-src/scripts/fetch_rocketbox.ts
	run scripts/blender/build_characters.py
fi
if [[ "$STEP" == "all" || "$STEP" == "qa" ]]; then
	run scripts/blender/qa_assets.py
fi
