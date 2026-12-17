# Mansour Gold, Hail Branch #5 (Souq Barzan): parametric 3D model

Client: Mansour Holding Group, Projects Management Department.
Identity ID-04 (Emerald-Gold), revision R7.1.

A Blender Python (`bpy`) script builds the whole shop from one file, `config.yaml`, and renders it with Cycles. To change a dimension or a colour, edit the number in `config.yaml` and run the script again.

| File | What it is |
|---|---|
| `config.yaml` | Every dimension (mm), material, light, render setting and camera. The only file you need to edit. |
| `build_shop.py` | Builds the model, saves a `.blend` and renders the views. |
| `assets/mansour_logo_horizontal.svg` | Official logo (fan + "mansour" + "منصور"), taken as vectors from the design package. Used on the logo band and the fascia. |
| `assets/mansour_logo_stacked.svg` | Stacked version. Used on the LG-02 plaque, the WL-02 panel and the counter logos. |
| `tools/extract_logo_from_pdf.py` | Extracts a vector logo from a PDF page (how the two SVGs were made). |
| `tools/mini_yaml.py` | Reads `config.yaml` inside Blender, whose bundled Python has no PyYAML. |
| `renders/` | Rendered views. |

## Run it

You need Blender 4.2 or later (tested with 5.3). Run these commands from this folder.

Build the model and render every camera at full quality:

```bash
blender -b -P build_shop.py -- --config config.yaml
```

Quick low-resolution check (960×540, 48 samples):

```bash
blender -b -P build_shop.py -- --config config.yaml --preview
```

Render only some views, at a chosen size and sample count:

```bash
blender -b -P build_shop.py -- --views view1_customer_area,view3_shopfront --res 1920x1080 --samples 256
```

Build only, then open the model in the Blender UI to look around:

```bash
blender -P build_shop.py -- --no-render
```

Without a Blender install, the `bpy` module from PyPI works too (Python 3.13 for bpy 5.3):

```bash
pip install bpy pyyaml
```

```bash
python build_shop.py --config config.yaml --preview
```

Output goes to `renders/`: one PNG per camera plus `mansour_hail_branch5.blend`. On CPU, a 1920×1080 frame at 128 samples takes about 5 to 10 minutes. Set `render.device: GPU` to use CUDA, OptiX, HIP or Metal.

## How the model is driven

All lengths are in millimetres. The plans give the coordinates:

- **X**: across the shop, 0 = inside face of the left wall (wall B).
- **D**: depth from the shopfront line (0) to the back wall A (9400).
- **Z**: height above FFL ±0.000.

Each wall is described as a list of runs, from left to right as you face it from inside the shop (`walls:` in the config). Each run has a `type` (`cabinet`, `velvet`, `column`, `tech`, `panel` or `corner`) and a `len`. The script warns if a wall's runs don't add up to the wall length.

Examples of edits:

| To change… | Edit |
|---|---|
| Counter depth 700 → 750 | `counter.depth: 750`. The legs, customer zone and gate move with it. |
| Staff aisle | `counter.staff_aisle` |
| Where the left counter leg and gate stop | `counter.left_leg_end_d` |
| Drawer / display / header heights | `wall_cabinet.drawers`, `display`, `header` |
| Logo band height | `logo_band.bottom`, `logo_band.top` |
| Logo size or position on the band | `logo_band.walls.<wall>.frames` (`u0`, `u1`, `logo_height`) |
| Emerald colour | `materials.FN-02_emerald.color` |
| Gold finish (shine / brushing) | `materials.FN-03_gold.roughness`, `anisotropic` |
| Light levels | `lighting.*.power`, `lighting.logo_halo.strength` |
| A camera | `cameras.<name>.location`, `target`, `lens` |

## What is modelled, and from which sheet

| Element | Sheets | Notes |
|---|---|---|
| Room 5700 × 9400, walls 200, ceiling +3200, raised centre +3450 with 20 mm shadow gap and cove LED, slab +4000 | A-100, A-103, A-301 | Raised panel extents measured off A-103. |
| Wall display DC-01, 400 deep: recessed emerald plinth, drawers to 880, 40 mm gold-edged ledge, 1480 glass display with ivory pads and gold necklaces, 300 header with LED, gold edge at 2700 | A-201, A-202, A-502 | Units are split at max 1200 (right wall 8 × 1125). |
| Black-velvet diamond section on the left wall, 2950 between the two pilasters, white-gold pieces | A-202 | |
| Logo band LB-01, 2700–3200, full emerald panel with gold top and bottom lines and chamfered (hexagon) gold frames. Raised gold logo with a warm LED halo behind, on wall A and wall C (the "L") | A-201, A-202, A-502 | Wall B carries the same band and frames without a logo. |
| Fluted pilasters: off-white with fine gold flutes up to 2700, a gold line at the transition, emerald above | A-202 | The two SP-01 separators on wall A stop at 2700 under the band, as on A-201. |
| TC-01 technical cabinet 700 wide, emerald with gold pulls | A-201, A-502 | |
| WL-02 entrance-side panel: emerald, chamfered gold frame, stacked logo | A-202 note 4 | |
| U sales counter SC-01/02, 700 deep × 1200 high: emerald recessed plinth 100, ivory body, emerald recessed band with a gold zig-zag and stepped line, gold-trimmed ledge, low-iron glass showcase with gold clips and posts, gold trays with bangles and rings, LED. Staff-side drawers with gold handles | A-100, A-501 | Customer zone works out at 2300, as drawn. |
| CL-LG counter logo panels (1 on the back counter, 2 on the right counter) | A-101, A-501 | |
| GT-01 gate 600 × 1200 at grid 6300: fluted emerald, gold top and base | A-101, A-502 | Shown closed. |
| DP-01 pedestals 400 × 400 × 1320 behind the fixed glass: emerald, gold top and base, glass cover | A-401, A-502 | |
| Shopfront: 3600 opening, frameless 12 mm glass 2700 high, double door 2000 × 2200 with long gold pulls, transom, marble threshold | A-401 | |
| Fascia: emerald from 2700 to 4900 with gold lines, raised gold horizontal logo with halo on the 1200 sign band | A-401 | |
| Piers: left = off-white fluted pilaster, right = emerald panel with the chamfered emerald LG-02 plaque (960 × 1440), gold frames and stacked logo | A-401 | |
| Lighting at 3000 K: 12 twin-square downlights L1, 5 tracks with 26 spot heads L2, wall-washer slots L3, counter L4, cabinet L5, cove and halo LEDs | A-103, S-02 | Positions measured off A-103. |
| Floor: white polished porcelain 1200 × 600 | S-02 | |

## Assumptions to verify on site

- Wall thickness 200, slab +4000 and the existing beam at D ≈ 6270 are carried over as "VERIFY" from the drawings.
- The left-wall pilasters (170) and the SP-01 separators (471) are taken from the plan; their sizes are marked "verify" on A-202.
- The logo band panel sits 20 mm off the wall, behind the 400-deep cabinets, as in the A-502 section. To bring it forward flush with the cabinet fronts, set `logo_band.offset_from_wall: 400`.
- Not modelled: MS-01 laser-cut pattern (ID-04 uses a full emerald band instead), brass wall lights on SP-01, roller shutter, HVAC diffusers, power, CCTV and fire items (E-101, E-102), loose counter mirrors.
- The renders show design intent. Final colours follow the approved samples.

## Source package

The drawings used here are **MHG-PMD-HAI R6 "Ivory Salon"** (24/11/2026). Geometry follows that package. Colours and finishes follow identity ID-04 (FN-01 off-white #F2EDE2, FN-02 emerald #123D34, FN-03 champagne gold #B39558) as given in the R7.1 brief. If the R7.1 ID-04 package changes any dimension, update `config.yaml`.
