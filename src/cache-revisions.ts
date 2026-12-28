// Producer revisions of the caches that outlive the app process. A key covers a cache's inputs (settings, file stamps,
// models); the revision covers the code that turns them into the cached result. Bump it once per release, in the first
// commit after a release that changes what that code writes for unchanged inputs; while the value is unshipped, add
// later changes to its entry. Keep a test that an entry of the last released revision is not reused.
// Narration keeps its tags beside its producers: voiceCacheVersion (narration-generate.ts), 'design-v1' and 'preset-v1'
// (narration-voices.ts), 'audio-v2:' (narration-analysis.ts).

/**
 * Avatar disk cache: cat and drone roam renders. Rendering, items, materials, lighting, motion, speech timing.
 * 3: fur v2, studio light, contact shade, materials, roam easing, speech timing and visemes after f86d7ce; camera
 *    motion of spans over two minutes from 40 ms frame pairs (pans there turn the head again), and the paw and screen
 *    reactions of those spans read motion per 40 ms on a 25 Hz clock.
 *    Split and glow desks redrawn. Redrawn items: eye patches (closed eye under a smooth pad), giant bow tie (lower
 *    clip-on, wing flap), rainbow wig (curls round free ears) and every puff (seam at the back).
 *    Sparrow redrawn as a house sparrow: layered wing and tail feathers, contour plumage, head markings, conical bill.
 *    Items: reduced-detail grids keep their requested count, translucent parts draw in the transparent pass, two-ink
 *    paper, shorter Cloud Tip Hat and Pom-Pom Cone, Scanline Visor lines over the whole visor; companion
 *    loop flybys stay inside the frame.
 *    Motion: scheduled motions (avatar/motions.ts) change the rendered frames; the hat contact shade follows the hat.
 *    Companions 1.6 times larger, ruffs folded in depth, the brow slanting the upper lids, framed lenses glinting.
 *    Neon Jellyfish redrawn: see-through glass bell with a glowing margin, oral arms, twelve tentacles with glow dots.
 *    Pets redrawn as hero props: Lantern Bug-Bot, Delta Kite-Drone, Umbrella Bot.
 *    Grounded companions (avatar-items.ts) skip the screen roam, and their flybys go on through its window.
 *    High companion flybys round off short of the soft top bound instead of gliding flat along it.
 *    The roaming companion stays on screen, flybys pass in front of the ears, and the Paper Plane is drawn at 1.3.
 *    Neon City accessories redrawn: Fin Strip spikes, Hex-Tag Collar rim, Blank Tag Stack chain, Vent-Fan Cap blades,
 *    Tick-Mark Bill Cap ticks, Fibre-Optic Ruff, Split-Tone and Circuit-Trace lights, Pixel-Melt Beanie pixel,
 *    Contact-Pad Choker, Outline Bow Tie, Ticker Collar lights and the Glow-Stick Loop sleeve.
 *    The Neon Jellyfish, Jack-o'-Lantern, Candle Crown, Brow Reading Lamp, Outline Bow Tie and Glowing Vial Pendant cast
 *    their light on the cat, its items and the desk (ItemContext.light).
 *    Pets redrawn as hero props: Cube Swarm (LED cubes passing a packet of light), Light Koi (fan fins, glow trail),
 *    Book Moth (printed book pages, amber eyespots that light the cat), Paper Crane (folded origami).
 *    Alley Cat accessories redrawn: seated crown pieces (sardine tin, kraft visor, straw tiara, bottle caps, tin crown,
 *    paper boat, leaf), paper bag, flip-up and workshop goggles, taped browline, scuffed teardrops, bandana knot,
 *    storm-hat cords, tethered pendants and chains, closed pack straps, and the safety collar's amber flasher, which
 *    lights the throat fur as it flashes.
 *    Wizard School hats redrawn: seated Folded-Notes, Songbird Nest, Cauldron-Lid, Bookmark Cap and Mortarboard,
 *    joined Frost, Hedge and Two-Point Bell brims and points, straw weave, Quill Beret plume, lit moon phases, comet
 *    and constellations, Ivy Wreath leaves and the Gear Thinking-Cap wheels; the Moon-Phase Circlet, Comet Cap and
 *    Star-Chart Hat cast their light.
 *    Alley Cat pets redrawn as hero props: Balloon (latex egg, knot, twine and nut weight), Soap Bubbles (thin-film
 *    colours, blown from a toy wand, popping), Goldfish Bag (water bulb and meniscus, pleated tied neck, finned fish).
 *    The cat's W mouth line has a wider, softer centre (paired lip lobes, later scallop ramp).
 *    Pets redrawn as hero props: Wind-Up Mouse, Vending Cube, Magnet-Bot.
 *    Light Koi, Cube Swarm and six Neon City accessories (Glow-Stick Loop, Fibre-Optic Ruff, Tick-Mark Bill Cap, Fin
 *    Strip, Ticker Collar, Hex-Tag Collar) cast their light (ItemContext.light).
 *    Pets redrawn as hero props: Paper Plane, Alley Moth, Messenger Pigeon.
 *    Wizard School glasses and neckwear redrawn: Slung Besom straw fan, Rolled Star Map, Scrying Eyepiece facets, Mantle
 *    Collar clasp, Ribbon Pince-Nez, Down Ruff, Brow Reading Lamp, Potion Goggles glint, Soot-Top Squares brow, Spyglass,
 *    slung packs with closed straps, pendants and charms linked to their cords, Loupe Stack and Quill-Temple Specs; the
 *    Scrying Eyepiece pupil and the Moon & Star Lariat star cast their light.
 *    Pets redrawn as hero props that cast their light on the cat: Wisp, Star Motes, Candle Stub.
 *    Pets redrawn as hero props: Sparrow, Neon Jellyfish.
 *    Pets redrawn with lights: Firefly Trio (real fireflies whose lanterns flash in their own rhythms), Rain Cloud (a
 *    storm cloud with lightning), Winged Gold Orb (seamless gold in a warm aura, sails without dotted veins). They and
 *    the Patrol Drone's searchlight cast their light on the cat (ItemContext.light).
 *    More Wizard School hats redrawn: Page Halo writing and seals, Gilded Laurel leaves, Crescent Pin stone, Ink-Blot
 *    Beret nib and splash, Feathered Scholar plumes, Apprentice clasp, Candle Crown tapers, Night-Study fleece and cuff,
 *    Alchemist band, Toadstool edge and gills and Zigzag bindings; the Cloud-Tip Hat glows and casts its light.
 *    Neon City accessories pass 2: copper-socketed aerials, smoother Loading Ring, Outline Bow Tie, Side-Scope and Ticker
 *    lenses, headlamp bezel, Band and Scanline Visor frames, Vent-Fan Cap tape, Tag Stack enamels, beanie spring seat,
 *    Fin Strip rail on the crown, Glow-Stick Loop crimp, Split-Tone reticle, Tick-Mark Bill Cap panels; the Loading
 *    Ring, Night-Shift Headlamp, both visors, Glow Tube Rims and Pixel-Melt Beanie cast their light.
 *    Classic, Circus, Pirate, Angel & Demon and Wizard Club accessories redrawn: carved antlers, Dark Shades rim, brow
 *    mark, animated AR HUD, Silk Tie stripes, bat and gold bowties, Winged Diadem, Leather Flight Goggles, club beanie
 *    poms, tie pins and scarf chevrons, circus wigs, hats, noses, ruffs and collars, both eye patches; the Angel Halo,
 *    Demon Horns, Demon Collar, AR HUD, Bat Bowtie and five circus pieces cast their light.
 *    More Wizard School glasses and neckwear redrawn: Cauldron Pack brew over the lip, Loupe Stack hinge, Rolled Star
 *    Map parchment margin, Down Ruff fleece plumes, Tick-Ring marks, Moth-Wing lobes and grip, Nine-Knot wound knots,
 *    Quartz amethyst points, Wax-Drip runs, Honeycomb and Filter Disc bridges, Horn hinge rivets, Study-Hall tuck.
 *    23 more Alley Cat accessories redrawn (seated peaks, joined rims, cords and knots, rubber rain goggles); the Canvas
 *    Harness Pack's buckle indicator lights the chest fur.
 *    A fur fringe under the jaw lies back over the neck toward the chest, and the upper throat follows the open chin.
 *    Search drones: the Patrol Drone's searchlight sweeps across the cat twice a loop and warms to amber facing it;
 *    the Helper Drone's rings follow its own sweep and turn gold, and it casts its light too. About every three minutes
 *    (never in the first 90 s) either drone catches the cat: it locks on, flashes red twice and the cat squints.
 *    The Patrol Drone's lens turns inside a bezel fixed to the hull, so its dark lips never slide under the hood.
 *    Pets left the hat slot for a pet slot of their own: a look with a pet gets new cat and drone roam keys (its frames
 *    are unchanged), a look without one keeps its keys and renders.
 *    Holiday items: String-Lights Scarf, Glowing Reindeer Nose, Sparkler Headband, Midnight Clock, Four-Leaf Clover and
 *    four pets (Little Ghost, Bat, Snow Globe, Gingerbread Cat); the Witch Hat stone, Antler fairy lights, Party Hat
 *    sparkler, Star Glasses sweep and Gold Bowtie sequins cast their light; Santa Hat pompom glints.
 *    Brimmed hats press the crown fur flat, the crooked brims curl up over the head and the Party Hat sits on the fur.
 *    The Witch Hat and Crooked Leather Hat crowns stand on their brims, which rise over the skull at the sides; the
 *    Witch Hat's foot clears the skull there, its band has a level top on the crown and its buckle sits on the band.
 *    Flat discs carry their rim's texture units to the centre, so a brushed, metal or cloth finish on one no longer
 *    pinches towards it (Mended Straw Hat sign, collectible pin glyphs, club crests, Pinned Bandana medallion rim).
 * 4: the Quill and Ink-Blot Berets sit on the crown clear of the temple and ears; a roaming pet's clip draws no
 *    lighting backdrop (glow, halo, bokeh) around it.
 * 5: round crowns and cuffs on the Santa, Witch and Crooked Leather hats, Wizard School cones and berets.
 *    Santa and the low Wizard School caps, cones and berets press the fur flat under their bands.
 * 6: automatic comedy reactions (rage, sweat, cheer, laugh, defeat, sneak, upgraded startle/question), squash-stretch
 *    and micro-shake physics, procedural 3D visual gags, reaction rim glow, and automatic dynamic stage presence.
 * 7: 33 automatic cat avatar reactions (8 extended emotions, 7 subtle emotions with prosodic sarcasm and Qwen mood
 *    tagging, 6 viral/meme reactions with speech word cues, pure-audio beat vibing, and 16 new procedural 3D gags)
 *    plus the Absolute Cinema 1024x1024 transparent thumbnail preset.
 */
export const avatarRenderRevision = 7

/**
 * Face preview media and face detection rows: anything that changes the frames the export draws or seeks to
 * (filter graphs, seeks, compositing, transitions), since detections run on those frames.
 * 2: freeze frames seek half a frame earlier (ba1445b); joins on the integer frame plan, handles that stop at the kept
 *    footage, runner shader and displacement fixes, and the redrawn mid-run pictures of ten runner joins (such as Milk
 *    pour and Frost); VAAPI composites cut in whole frame ticks after whole-second preroll seeks; the cat pounce export
 *    draws its preview's motion (perspective crouch and leap, smooth fade-in). Small-face detail detects on the whole
 *    frame at its own resolution instead of 512 px tiles, which moves its boxes and scores.
 *    Range previews mask from the same first and last frames as exports (effect rows in whole frames).
 */
export const faceRenderRevision = 2

/** Playback proxies of GIF assets (media.ts proxyArgs and proxyVideoFilter). */
export const proxyRecipeRevision = 1
