# Cloth Simulator

Real-time cloth and water. Cut, tear, pin and blow on the cloth, pour water over it, fill it, soak it, and slash a sling to let it all run out. It runs in the browser with no dependencies: the physics is C compiled to WebAssembly, the picture is a custom WebGL2 renderer.

![A sheer veil cut open to show the marble bust under it](docs/veil.jpg)

| | |
|---|---|
| ![Linen cut open in a frame](docs/cut.jpg) | ![A satin circle skirt twisting on a dress form](docs/skirt.jpg) |

| | |
|---|---|
| ![A cloth sling full of water, just cut open](docs/sling.jpg) | ![A canvas dam slashed open, water rushing through](docs/dam.jpg) |
| ![Water running down a soaked silk veil](docs/shroud.jpg) | ![A canvas raft and balls riding waves in a glass tank](docs/raft.jpg) |

## Run it

- **Quickest:** download `dist/cloth-simulator.html` and double-click it. Everything is in that one file.
- **From source:** `npm start`, then open http://localhost:8080. Needs Node 18 or later.

It needs a browser with WebGL2 and WebAssembly SIMD: current Chrome, Edge, Firefox or Safari 16.4 and later. A real graphics card is strongly recommended.

## Tools

| Key | Tool | |
|---|---|---|
| G | Grab | Pull the cloth. Scroll while holding to move it nearer or further. Drag the background to look around. |
| C | Cut | Freehand scissors, through every layer under the pointer |
| X | Straight cut | Drag a line, let go to cut |
| H | Punch | Cut out a circle, square, star or heart |
| P | Pin | Pin the cloth in place, or release a pin |
| W | Pour water | Hold to pour from above or spray from the camera. Works in every scene. |
| B | Blow | Hold to blow air |
| T | Throw ball | Set its size, weight and speed |

Right-drag, Alt-drag or two fingers always turn the view. `Z` undoes cuts (12 levels), `Space` pauses, `.` steps, `S` slows time, `F` opens photo mode, `I` saves an image, `V` records video, `M` switches between rendered, stretch map, wireframe and clay. Press `?` for the full list.

## Presets and settings

- **9 water scenes:** dam break, silk in water, water sling, cloth dam, wet drapery, hose and curtain, wave tank, fountain, red wine spill
- **16 cloth scenes:** veiled bust, sphere drape, curtain, cutting frame, flag, tablecloth, wringing, falling layers, spinning ball, twirling skirt, storm sail, ball impact, trampoline, silk through a ring, steps, washing line
- **20 fabrics,** each with its own physics and surface: cotton, linen, denim, canvas, jersey, terry, silk, satin, chiffon, velvet, lace, tulle, wool, corduroy, burlap, leather, ripstop nylon, latex, gold lam&eacute;, paper
- **9 liquids,** which differ in how they move as well as how they look: water, pool, sea, red wine, ink, milk, orange juice, honey, slime
- **13 prints,** or drop in your own picture
- **8 lighting setups** and **8 conditions,** from still air to a gale, the Moon and underwater
- **100 settings** for material, creasing, tearing, contact, water, wind, gravity, light, lens, colour and quality. Save them as named presets or copy them as a short code.

## How it works

**Solver** (`solver/cloth.c`, `src/sim/`). Small-step XPBD with separate stiffness along, across and diagonal to the threads, isometric bending with plastic creases, long-range attachments, particle self-collision with friction, two-way coupled balls and per-triangle aerodynamics in a turbulent wind. Constraints are graph-coloured and solved four at a time with SIMD, in a worker.

**Water** (`solver/water.c`). Up to 40 thousand particles kept at constant density, with surface tension, viscosity, adhesion and foam. Water and cloth share the same small steps and push on each other in both directions: water has weight on the cloth, drags it along, holds up floating things, soaks in, creeps through the threads and leaks out of any cut. Cloth that is under water on both sides moves with it.

**Cutting** changes the mesh itself. Each pointer movement sweeps a blade through the scene; crossed triangles are split along it, nearby vertices snap onto it, and the vertices along the path are separated by walking the triangles around them. Cuts can cross, loop, stop halfway and pass through folded layers. Tearing splits vertices across overstretched threads.

**Renderer** (`src/render/`). Curved PN-triangle surfaces, procedural weaves down to the yarn, anisotropic and sheen reflection, light passing through thin cloth, loose threads on cut edges, soft shadows from the main light and from 8 to 24 lights sampled from the surroundings, planar reflections, depth of field and film-style tone mapping. Water is a distance field built from the particles on the graphics card every frame; each view ray is refracted and reflected through it and through the glass, losing colour with depth, and light paths traced from the main light draw the caustics on everything underneath. Photo mode adds up hundreds of jittered frames for a clean still.

## Develop

```
npm test               # solver, cutting and water tests
npm run test:ui        # drives the real page in Chromium (needs Playwright)
npm run build          # writes dist/cloth-simulator.html
npm run build:solver   # recompiles the C solver (needs clang with wasm32 and wasm-ld)
```

`tools/make-thumbs.mjs` re-renders the preset thumbnails.

## Limits

- Water costs more than cloth. The automatic mesh setting also picks how finely the water is divided; the Water tab can make it coarser or finer.
- Water that meets very thin films breaks into drops about as large as its particles.
- Undoing a cut mends the cloth but does not put spilled water back. Restart the scene (`R`) for that.
- The reflection of the scene in shiny floors leaves out the water.
- Self-collision works between mesh points, so fast or very fine folds can sometimes pass through each other. More solver steps help.
- Undo restores the cloth as it was before a cut. It does not undo tears.
- 65 thousand points is the finest mesh and will not run in real time on most processors. The automatic setting picks a size that does.
