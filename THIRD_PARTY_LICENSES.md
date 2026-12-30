# Third-Party Licenses

## Microsoft Rocketbox Avatar Library (MIT)
The bundled character GLBs (`dist/web/models/refiner-*.glb`) are derived from the [Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox) (`Business_Male_01`, `Business_Female_01`, `Business_Male_02`, `Business_Female_02`), licensed under the MIT License.

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`dist/web/models/motion.bin` holds walk, run, stand, talk, cup and seated motion capture loops from the same library (`Assets/Animations`: `m_`/`f_` `walk_neutral`, `run_neutral`, `idle_neutral_01`, `gestic_talk_neutral_01`, `drink_idle`, `sit_table_idle_neutral_01`), converted by `scripts/blender/bake_motion.py`. Same copyright holder and MIT License: Copyright (c) 2020 Microsoft.

## Poly Haven (CC0 1.0)
The bundled PBR surface texture maps and indoor environment HDRI (`dist/web/textures/`) are sourced from [Poly Haven](https://polyhaven.com/) under CC0 1.0 Universal (public domain).

Three models are reduced versions of Poly Haven models, also CC0 1.0 (see `assets-src/scripts/fetch_scans.py` and `scripts/blender/build_scans.py`):
- `dist/web/models/scan-plant.glb`: [Potted Plant 02](https://polyhaven.com/a/potted_plant_02) by Rico Cilliers
- `dist/web/models/scan-coffee.glb`: [Coffee Cart 01](https://polyhaven.com/a/CoffeeCart_01) by Joe Seabuhr (the brewer, pots and tins only)
- `dist/web/models/scan-lounge-chair.glb`: [Mid Century Lounge Chair](https://polyhaven.com/a/mid_century_lounge_chair) by Kuutti Siitonen

## ambientCG (CC0 1.0)
The surface maps `dist/web/textures/surfaces/carpet.jpg` and `terrazzo.jpg` are derived from the scans [Carpet012](https://ambientcg.com/view?id=Carpet012) and [Terrazzo013](https://ambientcg.com/view?id=Terrazzo013) by [ambientCG](https://ambientcg.com/) under CC0 1.0 Universal (public domain). The other maps in that folder are procedural and made for this project.

## MakeHuman (CC0 1.0)
The first-person hand in `dist/web/models/fp-hands.glb` is derived from the base mesh, body targets and default rig of [MakeHuman](https://github.com/makehumancommunity/makehuman), and its nail mask from [MPFB](https://github.com/makehumancommunity/mpfb2). The MakeHuman project released these assets under CC0 1.0 Universal (public domain). The skin maps, the shirt cuff and the sleeve in that file are made for this project.

## Three.js Draco Decoder (Apache 2.0)
The local Draco WebAssembly decoder files (`dist/web/draco/`) come from `three/examples/jsm/libs/draco` (Google Draco, Apache License 2.0).

## Rapier (Apache 2.0)
The physics of people who fall (`dist/web/assets/rapier-*.js`) is [Rapier](https://rapier.rs/) by Dimforge, from the package [`@dimforge/rapier3d-compat`](https://github.com/dimforge/rapier.js), Apache License 2.0.
