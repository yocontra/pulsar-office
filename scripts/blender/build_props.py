"""Build every prop GLB in web/public/models from the modules in scripts/blender/props.

    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_props.py
    ... -- --only office-chair          one prop (substring of the file name)

Each module in props/ defines OUTPUT (the .glb file name) and build() (creates the meshes
in the empty scene). The runner resets the scene, calls build(), validates and exports.
"""
import importlib
import os
import pkgutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import common, mesh  # noqa: E402
import props  # noqa: E402


def main():
    only = common.arg_value("--only")
    built = 0
    for info in sorted(pkgutil.iter_modules(props.__path__), key=lambda i: i.name):
        mod = importlib.import_module(f"props.{info.name}")
        if only and only not in mod.OUTPUT:
            continue
        common.reset_scene()
        mod.build()
        mesh.export(mod.OUTPUT)
        built += 1
    if built == 0:
        raise RuntimeError(f"no prop matched --only {only!r}")
    print(f"[props] built {built} GLB file(s)")


if __name__ == "__main__":
    main()
