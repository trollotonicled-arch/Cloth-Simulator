# Cloth Simulator

Real-time cloth, water and a living human body. Cut, tear, pin and blow on the cloth, pour water over it, slash a tank to let it all run out, and seal the cut again. Push, pinch and startle a person whose heart, lungs, nerves and body heat react, and look inside with layers, X-ray and slices. It runs in the browser with no dependencies: the physics is C compiled to WebAssembly, the picture is a custom WebGL2 renderer.

![A sheer veil cut open to show the marble bust under it](docs/veil.jpg)

| | |
|---|---|
| ![Linen cut open in a frame](docs/cut.jpg) | ![A satin circle skirt twisting on a dress form](docs/skirt.jpg) |

| | |
|---|---|
| ![A cloth sling full of water, just cut open](docs/sling.jpg) | ![A canvas dam slashed open, water rushing through](docs/dam.jpg) |
| ![A clear vinyl tank full of water, whole](docs/tank.jpg) | ![The same tank slashed open, water pouring from the cut](docs/tank-cut.jpg) |
| ![Water running down a soaked silk veil](docs/shroud.jpg) | ![A canvas raft and balls riding waves in a glass tank](docs/raft.jpg) |

| | |
|---|---|
| ![A person standing in a studio](docs/body-person.jpg) | ![A person running on a treadmill](docs/body-run.jpg) |
| ![Heart, lungs and organs of the chest and belly](docs/body-organs.jpg) | ![X-ray of a runner](docs/body-xray.jpg) |
| ![A slice through the whole body](docs/body-scan.jpg) | ![A cape blowing from a person's shoulders](docs/body-cape.jpg) |

## Run it

- **Quickest:** download `dist/cloth-simulator.html` and double-click it. Everything is in that one file.
- **From source:** `npm start`, then open http://localhost:8080. Needs Node 18 or later.

It needs a browser with WebGL2 and WebAssembly SIMD: current Chrome, Edge, Firefox or Safari 16.4 and later. A real graphics card is strongly recommended.

## Tools

| Key | Tool | |
|---|---|---|
| G | Grab | Pull the cloth. Scroll while holding to move it nearer or further. Drag the background to look around. |
| C | Cut | Freehand scissors, through every layer under the pointer or only the front one |
| X | Straight cut | Drag a line, let go to cut |
| H | Punch | Cut out a circle, square, star or heart |
| E | Seal | Brush along a cut or tear to close it, or seal everything at once. Open cuts are outlined, and pieces that fell off come back. |
| P | Pin | Pin the cloth in place, or release a pin |
| W | Pour water | Hold to pour from above or spray from the camera. Works in every scene. |
| B | Blow | Hold to blow air |
| T | Throw ball | Set its size, weight and speed |
| J | Push | Press on the body. A light push makes the person step, a hard one topples them, and they get up again. |
| K | Pinch | Take a fold of skin. The arm pulls away before the face shows it. |
| L | Inspect | Click a part of the body to see its name and what it does |

Grab also takes hold of an arm or a leg. `O` peels the body to its next layer.

Right-drag, Alt-drag or two fingers always turn the view. `Z` undoes cuts and seals (12 levels), `Space` pauses, `.` steps, `S` slows time, `F` opens photo mode, `I` saves an image, `V` records video, `M` switches between rendered, stretch map, wireframe and clay. Press `?` for the full list.

## Presets and settings

- **11 person scenes:** living person, treadmill run, workout, anatomy explorer, heart and lungs, X-ray run, body scan, asleep under a blanket, cape in the wind, soft landing, dodge ball
- **10 water scenes:** dam break, silk in water, water sling, water tank, cloth dam, wet drapery, hose and curtain, wave tank, fountain, red wine spill
- **16 cloth scenes:** veiled bust, sphere drape, curtain, cutting frame, flag, tablecloth, wringing, falling layers, spinning ball, twirling skirt, storm sail, ball impact, trampoline, silk through a ring, steps, washing line
- **21 fabrics,** each with its own physics and surface: cotton, linen, denim, canvas, jersey, terry, silk, satin, chiffon, velvet, lace, tulle, wool, corduroy, burlap, leather, ripstop nylon, latex, clear vinyl, gold lam&eacute;, paper
- **9 liquids,** which differ in how they move as well as how they look: water, pool, sea, red wine, ink, milk, orange juice, honey, slime
- **13 prints,** or drop in your own picture
- **8 lighting setups** and **8 conditions,** from still air to a gale, the Moon and underwater
- **5 climates** for the body, from a cold snap to a 4,500 m mountain, and 7 activities
- **More than 100 settings** for the body, material, creasing, tearing, contact, water, wind, gravity, light, lens, colour and quality. Save them as named presets or copy them as a short code.

## How it works

**Solver** (`solver/cloth.c`, `src/sim/`). Small-step XPBD with separate stiffness along, across and diagonal to the threads, isometric bending with plastic creases, long-range attachments, particle self-collision with friction, two-way coupled balls and per-triangle aerodynamics in a turbulent wind. Constraints are graph-coloured and solved four at a time with SIMD, in a worker.

**Water** (`solver/water.c`). Up to 40 thousand particles kept at constant density, with surface tension, viscosity, adhesion and foam. Water and cloth share the same small steps and push on each other in both directions: water has weight on the cloth, drags it along, holds up floating things, soaks in, creeps through the threads and leaks out of any cut. Cloth that is under water on both sides moves with it.

**Cutting** changes the mesh itself. Each pointer movement sweeps a blade through the scene; crossed triangles are split along it, nearby vertices snap onto it, and the vertices along the path are separated by walking the triangles around them. Cuts can cross, loop, stop halfway and pass through folded layers. Tearing splits vertices across overstretched threads.

**Sealing** is cutting in reverse, and mends tears too. Both sides of a cut remember where they sat in the whole cloth, so each point can find its partner, however the cloth has moved or fallen since. Partners are drawn together like a zip and become one point again; where later cuts divided only one side, the other is divided to match. The cloth ends up with exactly the area it started with.

**Body** (`src/body/`). Everything runs together, and the monitor shows it live:

- *Circulation:* four heart chambers with valves, arteries, veins and lungs as one closed loop of blood, so the pulse, the pressure and the pumped volume come out of the pumping itself.
- *Breathing and gases:* oxygen and carbon dioxide are carried by the blood and drive the breath. Hold it and the urge builds until the body breathes by itself.
- *Nerves:* the pressure reflex, sleep, pupils, fright, and a withdrawal reflex that is quicker than the face.
- *Heat, energy and water:* sweat, shivering and blood flow in the skin hold the core steady; meals, exercise and drinks move sugar, insulin, lactate and the bladder.
- *Movement:* a jointed body with limited strength keeps its balance, walks, runs, falls and gets up. Its real skin is what cloth, balls, water and the floor touch, and the soft parts wobble.
- *Anatomy:* 122 structures move with the body. The heart beats and the lungs fill in time with the model.

**Renderer** (`src/render/`). Curved PN-triangle surfaces, procedural weaves down to the yarn, anisotropic and sheen reflection, light passing through thin cloth, loose threads on cut edges, soft shadows from the main light and from 8 to 24 lights sampled from the surroundings, reflections in the floor that include the water, clear film with water behind it, depth of field and film-style tone mapping. Water is a distance field built from the particles on the graphics card every frame; each view ray is refracted and reflected through it and through the glass, losing colour with depth, and light paths traced from the main light draw the caustics on everything underneath. Photo mode adds up hundreds of jittered frames for a clean still.

## Develop

```
npm test               # solver, cutting, water, body and physiology tests
npm run test:ui        # drives the real page in Chromium (needs Playwright)
npm run test:layers    # looks for flickering surfaces in every scene (needs Playwright)
npm run build          # writes dist/cloth-simulator.html
npm run build:solver   # recompiles the C solver (needs clang with wasm32 and wasm-ld)
```

`tools/make-thumbs.mjs` re-renders the preset thumbnails. `tools/body/` holds the scripts that built `assets/body*` from the sources below.

## Credits

- **Anatomy:** BodyParts3D &copy; The Database Center for Life Science ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Modified by [open-anatomy-3d](https://github.com/MervinR07/open-anatomy-3d), CC BY 4.0. Changed further here: fitted to the two bodies, simplified, turned into a volume for slices, with new lung surfaces and rounded rib cartilage.
- **Body shape, skin and hair:** [MakeHuman](https://github.com/makehumancommunity/makehuman) and `ara3d-data`, CC0. The people are invented.

## Limits

- The body is a simplified teaching model of a healthy adult. It is not medical advice, and its numbers are typical, not measured.
- The body cannot be cut or injured. The cutting tools work on cloth and films.
- One person at a time. A person costs more than a cloth scene, so weak graphics cards need the lower quality settings.
- Water costs more than cloth. The automatic mesh setting also picks how finely the water is divided; the Water tab can make it coarser or finer.
- Water that meets very thin films breaks into drops about as large as its particles.
- Undoing or sealing a cut mends the cloth but does not put spilled water back. The tank's pump refills it; elsewhere restart the scene (`R`).
- Self-collision works between mesh points, so fast or very fine folds can sometimes pass through each other. More solver steps help.
- Undo restores the cloth as it was before a cut. It does not undo tears; the Seal tool mends those.
- 65 thousand points is the finest mesh and will not run in real time on most processors. The automatic setting picks a size that does.
