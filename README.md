# Isle — Tropical Archipelago Explorer

An endless procedural archipelago rendered entirely with WebGPU (React + Vite + Tailwind shell, single-file build):
Tidewater's sea, boat, sky and lighting over island29's islands, with lakes, rivers and wetlands you can dive into.

```
npm install
npm run build        # -> dist/index.html (everything inlined)
```

Sources over 30 KB are mirrored as byte parts in `<file>.parts/` (`node tools/split.mjs` after editing a whole file,
`node tools/reassemble.mjs` to rebuild the wholes from the parts).

## What this revision changed

### Triangles: far fewer, same picture

Every vegetation layer (trees, understory, grass, and the kelp / reeds / stones under fresh water) used to be drawn
whole — the full disc round the camera — in the main view and then again in every shadow cascade. Most of those
triangles were clipped after their vertex work was done.

`src/isle/vegetation/CellCull.js` now writes each layer's instance buffer cell by cell in *sector order* (by bearing
from the eye) and every pass draws only the runs of cells whose bounds meet **that pass's own frustum**:

| pass | drawn before | drawn now |
| --- | --- | --- |
| main view, landscape | 100 % of the disc | ~28–34 % |
| main view, portrait phone | 100 % | ~11–16 % |
| shadow cascade 0 (near, every frame) | every near caster | ~4 % of them |
| shadow cascade 1 (every 2nd frame) | every near caster | ~27 % |
| shadow cascade 2 (every 4th frame) | every near caster, full detail | far-LOD stand-ins (about 1/8 of the triangles) |

Nothing visible is dropped: a cell's bounds hold every instance at its largest scale, with its camera-facing leaf
cards and the widest sway the wind can give it. Densities, draw distances, LOD distances and capacities are untouched,
and the water is not involved at all.

Also: the ground is drawn *after* what stands on it (early depth rejection instead of shading hidden terrain), the HUD
only touches the DOM when something changed, and the always-visible controls no longer blur the canvas behind them.

The menu (☰) shows a live `triangles · draws / frame` read-out under **Quality**.

### Shadows: cheaper, cleaner

* Near cascade: contact-hardening filter in 5 depth loads + 8 bilinear comparisons (was 9 + 12 unfiltered loads), with
  a fixed dither — the old per-frame noise expected a temporal resolve this build does not have, and boiled.
* Other cascades and the water: a 3×3 tent filter in 4 bilinear comparisons (was 5 rotated taps): no noise.
* High tier shadow map 2048 → 1536.

### Water surface

* **Swamp algae** rewritten: an exact integer-lattice noise (the old `fract(sin(dot()))` hash broke into hard squares
  on phone GPUs), domain-warped mats that gather along the banks, clumpy feathered fringes, and every scale filtered
  by the pixel's footprint so distant water no longer shimmers into dashes. Covers roughly a quarter less water.
* **No clouds in water reflections** (`skyReflectionRadiance`); land and trees still reflect.

### Fresh water

* Kelp and weed blades are a clearer green-gold in lakes, rivers and wetlands, with more light through the blade.

### Interface

* Full-screen button in the top-right rail (key `F`); controls respect the safe area.
* The boat prompt ("board / take the helm / leave") is a small chip over the right-hand controls and the speed gauge a
  slim strip at the top, instead of a stack across the middle of the view.

## Checks that run without a GPU

```
node tools/test-cull-views.mjs        # culler vs the engine's own cameras: nothing in view is left undrawn
node tools/test-cull-flora.mjs        # flora buffers hold exactly what the original loop put there
node tools/test-cull-freshwater.mjs   # same for the freshwater growth
node tools/algae-preview.mjs out.png  # renders the algae pattern (exact port of the WGSL) for tuning
```
