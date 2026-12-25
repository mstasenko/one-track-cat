// The avatar item catalogue: one row per wearable. Ids are stored in saved projects, so a shipped id is never renamed
// or removed. Row order is the picker order: groups appear in the order of their first row, and Randomize draws from
// the same lists. Each row needs a drawing function under the same id in the renderer's item drawers.

/** A `pet` floats or sits beside the cat and joins its head flybys and, unless `grounded`, the screen roam. */
export type AvatarItemSlot = 'hat' | 'glasses' | 'neckwear' | 'pet'

/**
 * How an item sits on the cat. `worn` (default) tucks the ears under a hat; `fitted` pinches them closer, `brim`
 * leaves room under a wide brim; `floating` hats keep the ears free; a `pack` is worn on the back and adds strap and
 * shoulder motion.
 */
export type AvatarItemFit = 'worn' | 'fitted' | 'brim' | 'floating' | 'pack'

export interface AvatarItemSpec {
  readonly id: string
  readonly slot: AvatarItemSlot
  readonly group: string
  readonly label: string
  readonly fit?: AvatarItemFit
  /** `free`: a worn hat that sits between the ears or bands the brow; the ears stay up with their hair. */
  readonly ears?: 'free'
  /** A glasses-slot piece worn below the eyes (a clown nose): the brow whiskers and the temples stay as without glasses. */
  readonly face?: true
  /** A pet that cannot fly naturally (a goldfish bag, a wind-up toy): it joins the head flybys but never roams the screen. */
  readonly grounded?: true
  /** Extra canvas around the 512 px avatar square, as a fraction of its side (wide back items). */
  readonly expand?: { readonly xPad: number; readonly topPad: number }
  /** Measured triangle ceiling at product detail (0.50 preview, 0.42 and 0.35 export) above its slot's default (item-budget.test.ts). */
  readonly budget?: number
}

export const avatarItems = [
  { id: 'beanie', slot: 'hat', group: 'Classic', label: 'Knit Beanie', fit: 'fitted', budget: 10494 },
  { id: 'cap', slot: 'hat', group: 'Classic', label: 'Baseball Cap', fit: 'fitted', budget: 6000 },
  { id: 'crown', slot: 'hat', group: 'Classic', label: 'Royal Crown', budget: 6632 },
  { id: 'witch', slot: 'hat', group: 'Classic', label: 'Halloween Witch Hat', fit: 'brim', budget: 6666 },
  { id: 'santa', slot: 'hat', group: 'Classic', label: 'Christmas Santa Hat', budget: 15336 },
  { id: 'antlers', slot: 'hat', group: 'Classic', label: 'Christmas Reindeer Antlers', budget: 4144 },
  { id: 'party', slot: 'hat', group: 'Classic', label: 'New Year Party Hat', budget: 11338 },
  { id: 'new-year-sparkler-headband', slot: 'hat', group: 'Classic', label: 'New Year Sparkler Headband', fit: 'fitted', ears: 'free' },
  { id: 'wizard-crooked-hat', slot: 'hat', group: 'Classic', label: 'Crooked Leather Hat', fit: 'brim', budget: 8320 },
  { id: 'angel-halo', slot: 'hat', group: 'Angel & Demon', label: 'Angel Halo', fit: 'floating', budget: 4256 },
  { id: 'demon-horns', slot: 'hat', group: 'Angel & Demon', label: 'Demon Horns', fit: 'fitted', ears: 'free' },
  { id: 'wizard-club-beanie-red', slot: 'hat', group: 'Wizard Club', label: 'Club Beanie, Red & Gold', fit: 'fitted' },
  { id: 'wizard-club-beanie-green', slot: 'hat', group: 'Wizard Club', label: 'Club Beanie, Green & Silver', fit: 'fitted' },
  { id: 'wizard-club-beanie-blue', slot: 'hat', group: 'Wizard Club', label: 'Club Beanie, Blue & Bronze', fit: 'fitted' },
  { id: 'wizard-club-beanie-yellow', slot: 'hat', group: 'Wizard Club', label: 'Club Beanie, Yellow & Black', fit: 'fitted' },
  { id: 'wizard-diadem', slot: 'hat', group: 'Wizard Club', label: 'Winged Diadem', fit: 'fitted', ears: 'free' },
  { id: 'alley-paper-bag', slot: 'hat', group: 'Alley Cat', label: 'Paper Bag', fit: 'fitted' },
  { id: 'alley-straw-hat', slot: 'hat', group: 'Alley Cat', label: 'Mended Straw Hat', fit: 'fitted' },
  { id: 'alley-watch-cap', slot: 'hat', group: 'Alley Cat', label: 'Dockside Watch Cap', fit: 'fitted' },
  { id: 'alley-cone-tip', slot: 'hat', group: 'Alley Cat', label: 'Street Cone Tip', fit: 'fitted' },
  { id: 'alley-cap-crown', slot: 'hat', group: 'Alley Cat', label: 'Bottle-Cap Crown', ears: 'free' },
  { id: 'alley-newsboy-cap', slot: 'hat', group: 'Alley Cat', label: 'Newsboy Cap', fit: 'fitted' },
  { id: 'alley-dot-workcap', slot: 'hat', group: 'Alley Cat', label: 'Dotted Work Cap', fit: 'fitted' },
  { id: 'alley-sweep-cap', slot: 'hat', group: 'Alley Cat', label: 'Sweep’s Cap', fit: 'fitted' },
  { id: 'alley-bucket-hat', slot: 'hat', group: 'Alley Cat', label: 'Dented Bucket Hat', fit: 'brim' },
  { id: 'alley-storm-hat', slot: 'hat', group: 'Alley Cat', label: 'Storm Hat', fit: 'brim' },
  { id: 'alley-noodle-lid', slot: 'hat', group: 'Alley Cat', label: 'Noodle-Box Lid', ears: 'free' },
  { id: 'alley-leaf-cap', slot: 'hat', group: 'Alley Cat', label: 'Gutter-Leaf Cap', ears: 'free' },
  { id: 'alley-card-visor', slot: 'hat', group: 'Alley Cat', label: 'Cardboard Visor', ears: 'free' },
  { id: 'alley-sardine-helm', slot: 'hat', group: 'Alley Cat', label: 'Sardine-Tin Helmet', ears: 'free' },
  { id: 'alley-news-boat', slot: 'hat', group: 'Alley Cat', label: 'Newsprint Boat', ears: 'free' },
  { id: 'alley-tin-crown', slot: 'hat', group: 'Alley Cat', label: 'Tin-Can Crown', ears: 'free' },
  { id: 'alley-sign-hat', slot: 'hat', group: 'Alley Cat', label: 'Blank Road-Sign Hat', ears: 'free' },
  { id: 'alley-straw-tiara', slot: 'hat', group: 'Alley Cat', label: 'Drinking-Straw Tiara', ears: 'free' },
  { id: 'alley-knot-bandana', slot: 'hat', group: 'Alley Cat', label: 'Knotted Bandana Cap', fit: 'fitted' },
  { id: 'neon-antenna-beanie', slot: 'hat', group: 'Neon City', label: 'Antenna Beanie', fit: 'fitted' },
  { id: 'neon-aerial-circlet', slot: 'hat', group: 'Neon City', label: 'Rooftop Aerial Circlet', ears: 'free' },
  { id: 'neon-pixel-beanie', slot: 'hat', group: 'Neon City', label: 'Pixel-Melt Beanie', fit: 'fitted' },
  { id: 'neon-loading-ring', slot: 'hat', group: 'Neon City', label: 'Loading Ring', fit: 'floating' },
  { id: 'neon-fan-cap', slot: 'hat', group: 'Neon City', label: 'Vent-Fan Cap', fit: 'fitted' },
  { id: 'neon-tick-cap', slot: 'hat', group: 'Neon City', label: 'Tick-Mark Bill Cap', fit: 'fitted' },
  { id: 'neon-headlamp', slot: 'hat', group: 'Neon City', label: 'Night-Shift Headlamp', ears: 'free' },
  { id: 'neon-fin-strip', slot: 'hat', group: 'Neon City', label: 'Fin Strip', ears: 'free' },
  { id: 'school-apprentice-hat', slot: 'hat', group: 'Wizard School', label: 'Apprentice Point Hat' },
  { id: 'school-candle-crown', slot: 'hat', group: 'Wizard School', label: 'Candle Crown' },
  { id: 'school-star-chart-hat', slot: 'hat', group: 'Wizard School', label: 'Star-Chart Hat' },
  { id: 'school-night-study-cap', slot: 'hat', group: 'Wizard School', label: 'Night-Study Cap' },
  { id: 'school-moon-circlet', slot: 'hat', group: 'Wizard School', label: 'Moon-Phase Circlet', ears: 'free' },
  { id: 'school-ivy-wreath', slot: 'hat', group: 'Wizard School', label: 'Ivy Wreath', ears: 'free' },
  { id: 'school-zigzag-band', slot: 'hat', group: 'Wizard School', label: 'Zigzag Headband', ears: 'free' },
  { id: 'school-gilded-laurel', slot: 'hat', group: 'Wizard School', label: 'Gilded Laurel', ears: 'free' },
  { id: 'school-crescent-pin', slot: 'hat', group: 'Wizard School', label: 'Crescent Pin', ears: 'free' },
  { id: 'school-hedge-hat', slot: 'hat', group: 'Wizard School', label: 'Hedge Hat', fit: 'brim' },
  { id: 'school-frost-hat', slot: 'hat', group: 'Wizard School', label: 'Frost Hat', fit: 'brim' },
  { id: 'school-botanist-hat', slot: 'hat', group: 'Wizard School', label: 'Botanist’s Straw Hat', fit: 'brim' },
  { id: 'school-toadstool-cap', slot: 'hat', group: 'Wizard School', label: 'Toadstool Cap' },
  { id: 'school-quill-beret', slot: 'hat', group: 'Wizard School', label: 'Quill Beret', fit: 'fitted' },
  { id: 'school-inkblot-beret', slot: 'hat', group: 'Wizard School', label: 'Ink-Blot Beret', fit: 'fitted' },
  { id: 'school-bell-hat', slot: 'hat', group: 'Wizard School', label: 'Two-Point Bell Hat' },
  { id: 'school-cloud-tip-hat', slot: 'hat', group: 'Wizard School', label: 'Cloud-Tip Hat' },
  { id: 'school-comet-cap', slot: 'hat', group: 'Wizard School', label: 'Comet Cap', fit: 'fitted' },
  { id: 'school-notes-hat', slot: 'hat', group: 'Wizard School', label: 'Folded-Notes Hat', ears: 'free' },
  { id: 'school-mortarboard', slot: 'hat', group: 'Wizard School', label: 'Mortarboard', ears: 'free' },
  { id: 'school-lid-hat', slot: 'hat', group: 'Wizard School', label: 'Cauldron-Lid Hat', ears: 'free' },
  { id: 'school-alchemist-cap', slot: 'hat', group: 'Wizard School', label: 'Alchemist’s Skullcap', fit: 'fitted' },
  { id: 'school-feather-cap', slot: 'hat', group: 'Wizard School', label: 'Feathered Scholar Cap', fit: 'fitted' },
  { id: 'school-gear-cap', slot: 'hat', group: 'Wizard School', label: 'Gear Thinking-Cap', fit: 'fitted' },
  { id: 'school-bookmark-cap', slot: 'hat', group: 'Wizard School', label: 'Bookmark Cap', ears: 'free' },
  { id: 'school-page-halo', slot: 'hat', group: 'Wizard School', label: 'Page Halo', fit: 'floating' },
  { id: 'school-songbird-nest', slot: 'hat', group: 'Wizard School', label: 'Songbird Nest', ears: 'free' },
  { id: 'circus-rainbow-wig', slot: 'hat', group: 'Circus', label: 'Rainbow Curl Wig', ears: 'free', budget: 4480 },
  { id: 'circus-bald-cap', slot: 'hat', group: 'Circus', label: 'Bald Cap & Side Tufts' },
  { id: 'circus-puff-wig', slot: 'hat', group: 'Circus', label: 'Two-Tone Puff Wig', ears: 'free' },
  { id: 'circus-mini-top-hat', slot: 'hat', group: 'Circus', label: 'Mini Top Hat & Daisy', ears: 'free' },
  { id: 'circus-flower-bowler', slot: 'hat', group: 'Circus', label: 'Spring-Flower Bowler', ears: 'free' },
  { id: 'circus-pompom-cone', slot: 'hat', group: 'Circus', label: 'Pom-Pom Cone Hat', ears: 'free' },

  { id: 'round', slot: 'glasses', group: 'Classic', label: 'Round Glasses' },
  { id: 'shades', slot: 'glasses', group: 'Classic', label: 'Dark Shades' },
  { id: 'star', slot: 'glasses', group: 'Classic', label: 'New Year Star Glasses' },
  { id: 'christmas-reindeer-nose', slot: 'glasses', group: 'Classic', label: 'Christmas Glowing Reindeer Nose', face: true },
  { id: 'wizard-round', slot: 'glasses', group: 'Classic', label: 'Round Glasses & Brow Mark' },
  { id: 'cyber-hud', slot: 'glasses', group: 'Classic', label: 'Cyberpunk AR HUD', budget: 3350 },
  { id: 'wizard-novelty-specs', slot: 'glasses', group: 'Wizard Club', label: 'Novelty Specs' },
  { id: 'wizard-goggles', slot: 'glasses', group: 'Wizard Club', label: 'Leather Flight Goggles' },
  { id: 'pirate-black-patch', slot: 'glasses', group: 'Pirate', label: 'Black Eye Patch' },
  { id: 'pirate-stitched-patch', slot: 'glasses', group: 'Pirate', label: 'Stitched Leather Eye Patch' },
  { id: 'pirate-captain-patch', slot: 'glasses', group: 'Pirate', label: 'Captain’s Skull Eye Patch' },
  { id: 'alley-workshop-goggles', slot: 'glasses', group: 'Alley Cat', label: 'Workshop Goggles' },
  { id: 'alley-taped-browline', slot: 'glasses', group: 'Alley Cat', label: 'Taped Browline Frames' },
  { id: 'alley-heart-lenses', slot: 'glasses', group: 'Alley Cat', label: 'Heart Lenses' },
  { id: 'alley-teardrop-lenses', slot: 'glasses', group: 'Alley Cat', label: 'Scratched Teardrop Lenses' },
  { id: 'alley-bottle-specs', slot: 'glasses', group: 'Alley Cat', label: 'Bottle-Bottom Specs' },
  { id: 'alley-chain-monocle', slot: 'glasses', group: 'Alley Cat', label: 'Monocle on a Chain' },
  { id: 'alley-welding-goggles', slot: 'glasses', group: 'Alley Cat', label: 'Flip-Up Welding Goggles' },
  { id: 'alley-rain-goggles', slot: 'glasses', group: 'Alley Cat', label: 'Rain Goggles' },
  { id: 'alley-louvre-shades', slot: 'glasses', group: 'Alley Cat', label: 'Louvre Shades' },
  { id: 'alley-flip-clipons', slot: 'glasses', group: 'Alley Cat', label: 'Flip-Up Clip-Ons' },
  { id: 'neon-band-visor', slot: 'glasses', group: 'Neon City', label: 'Neon Band Visor' },
  { id: 'neon-tube-rims', slot: 'glasses', group: 'Neon City', label: 'Glow Tube Rims' },
  { id: 'neon-scanline-visor', slot: 'glasses', group: 'Neon City', label: 'Scanline Visor' },
  { id: 'neon-split-lenses', slot: 'glasses', group: 'Neon City', label: 'Split-Tone Lenses' },
  { id: 'neon-trace-frames', slot: 'glasses', group: 'Neon City', label: 'Circuit-Trace Frames' },
  { id: 'neon-side-scope', slot: 'glasses', group: 'Neon City', label: 'Side-Scope Monocle' },
  { id: 'school-horn-rectangles', slot: 'glasses', group: 'Wizard School', label: 'Horn Rectangle Glasses' },
  { id: 'school-honeycomb-rims', slot: 'glasses', group: 'Wizard School', label: 'Honeycomb Rims' },
  { id: 'school-soot-squares', slot: 'glasses', group: 'Wizard School', label: 'Soot-Top Squares' },
  { id: 'school-quill-specs', slot: 'glasses', group: 'Wizard School', label: 'Quill-Temple Specs' },
  { id: 'school-filter-discs', slot: 'glasses', group: 'Wizard School', label: 'Filter Discs' },
  { id: 'school-tick-monocle', slot: 'glasses', group: 'Wizard School', label: 'Tick-Ring Monocle' },
  { id: 'school-ribbon-pince-nez', slot: 'glasses', group: 'Wizard School', label: 'Ribbon Pince-Nez' },
  { id: 'school-potion-goggles', slot: 'glasses', group: 'Wizard School', label: 'Potion Goggles' },
  { id: 'school-loupe-stack', slot: 'glasses', group: 'Wizard School', label: 'Loupe Stack' },
  { id: 'school-moth-lorgnette', slot: 'glasses', group: 'Wizard School', label: 'Moth-Wing Lorgnette' },
  { id: 'school-scry-eyepiece', slot: 'glasses', group: 'Wizard School', label: 'Scrying Eyepiece' },
  { id: 'school-brow-lamp', slot: 'glasses', group: 'Wizard School', label: 'Brow Reading Lamp' },
  { id: 'circus-red-nose', slot: 'glasses', group: 'Circus', label: 'Round Red Nose', face: true },
  { id: 'circus-nose-cheeks', slot: 'glasses', group: 'Circus', label: 'Red Nose & Rosy Cheeks', face: true },

  { id: 'bowtie', slot: 'neckwear', group: 'Classic', label: 'Red Bowtie' },
  { id: 'tie', slot: 'neckwear', group: 'Classic', label: 'Silk Tie' },
  { id: 'bat-bowtie', slot: 'neckwear', group: 'Classic', label: 'Halloween Bat Bowtie' },
  { id: 'scarf', slot: 'neckwear', group: 'Classic', label: 'Winter Knit Scarf', budget: 4928 },
  { id: 'new-year-midnight-clock', slot: 'neckwear', group: 'Classic', label: 'New Year Midnight Clock Pendant' },
  { id: 'christmas-string-lights-scarf', slot: 'neckwear', group: 'Classic', label: 'Christmas String-Lights Scarf' },
  { id: 'gold-bowtie', slot: 'neckwear', group: 'Classic', label: 'New Year Gold Bowtie' },
  { id: 'st-patricks-clover', slot: 'neckwear', group: 'Classic', label: "St Patrick's Four-Leaf Clover Charm" },
  { id: 'angel-wings', slot: 'neckwear', group: 'Angel & Demon', label: 'Angel Wings', fit: 'pack', budget: 8880 },
  { id: 'angel-light-wings', slot: 'neckwear', group: 'Angel & Demon', label: 'Light Wings', fit: 'pack', expand: { xPad: 0.42, topPad: 0.16 } },
  { id: 'demon-wings', slot: 'neckwear', group: 'Angel & Demon', label: 'Demon Wings', fit: 'pack' },
  { id: 'demon-collar', slot: 'neckwear', group: 'Angel & Demon', label: 'Demon Collar', budget: 3814 },
  { id: 'demon-wings-collar', slot: 'neckwear', group: 'Angel & Demon', label: 'Demon Wings + Collar', fit: 'pack', budget: 8550 },
  { id: 'wizard-club-scarf-red', slot: 'neckwear', group: 'Wizard Club', label: 'Club Scarf, Red & Gold' },
  { id: 'wizard-club-tie-red', slot: 'neckwear', group: 'Wizard Club', label: 'Club Tie, Red & Gold' },
  { id: 'wizard-club-scarf-green', slot: 'neckwear', group: 'Wizard Club', label: 'Club Scarf, Green & Silver' },
  { id: 'wizard-club-tie-green', slot: 'neckwear', group: 'Wizard Club', label: 'Club Tie, Green & Silver' },
  { id: 'wizard-club-scarf-blue', slot: 'neckwear', group: 'Wizard Club', label: 'Club Scarf, Blue & Bronze' },
  { id: 'wizard-club-tie-blue', slot: 'neckwear', group: 'Wizard Club', label: 'Club Tie, Blue & Bronze' },
  { id: 'wizard-club-scarf-yellow', slot: 'neckwear', group: 'Wizard Club', label: 'Club Scarf, Yellow & Black' },
  { id: 'wizard-club-tie-yellow', slot: 'neckwear', group: 'Wizard Club', label: 'Club Tie, Yellow & Black' },
  { id: 'alley-harness-pack', slot: 'neckwear', group: 'Alley Cat', label: 'Canvas Harness Pack', fit: 'pack' },
  { id: 'alley-pin-bandana', slot: 'neckwear', group: 'Alley Cat', label: 'Pinned Bandana' },
  { id: 'alley-bell-collar', slot: 'neckwear', group: 'Alley Cat', label: 'Brass Bell Collar' },
  { id: 'alley-fishbone-pendant', slot: 'neckwear', group: 'Alley Cat', label: 'Fish-Bone Pendant' },
  { id: 'alley-key-ring', slot: 'neckwear', group: 'Alley Cat', label: 'Key Ring' },
  { id: 'alley-cap-tag-collar', slot: 'neckwear', group: 'Alley Cat', label: 'Cap-Tag Collar' },
  { id: 'alley-padlock-chain', slot: 'neckwear', group: 'Alley Cat', label: 'Padlock Chain' },
  { id: 'alley-bike-chain', slot: 'neckwear', group: 'Alley Cat', label: 'Bike-Chain Collar' },
  { id: 'alley-safety-collar', slot: 'neckwear', group: 'Alley Cat', label: 'Reflective Safety Collar' },
  { id: 'alley-tin-whistle', slot: 'neckwear', group: 'Alley Cat', label: 'Tin Whistle' },
  { id: 'alley-fishing-float', slot: 'neckwear', group: 'Alley Cat', label: 'Fishing Float' },
  { id: 'alley-rope-collar', slot: 'neckwear', group: 'Alley Cat', label: 'Frayed Rope Collar' },
  { id: 'alley-triangle-bandana', slot: 'neckwear', group: 'Alley Cat', label: 'Triangle Bandana' },
  { id: 'alley-denim-kerchief', slot: 'neckwear', group: 'Alley Cat', label: 'Denim Neckerchief' },
  { id: 'alley-shoelace-bow', slot: 'neckwear', group: 'Alley Cat', label: 'Shoelace Bow' },
  { id: 'alley-darned-scarf', slot: 'neckwear', group: 'Alley Cat', label: 'Darned Alley Scarf' },
  { id: 'alley-bedroll', slot: 'neckwear', group: 'Alley Cat', label: 'Bedroll', fit: 'pack' },
  { id: 'alley-shoebox-pack', slot: 'neckwear', group: 'Alley Cat', label: 'Shoebox Pack', fit: 'pack' },
  { id: 'alley-fish-crate', slot: 'neckwear', group: 'Alley Cat', label: 'Fish Crate', fit: 'pack' },
  { id: 'alley-instrument-case', slot: 'neckwear', group: 'Alley Cat', label: 'Small Instrument Case', fit: 'pack' },
  { id: 'alley-bindle', slot: 'neckwear', group: 'Alley Cat', label: 'Bindle', fit: 'pack' },
  { id: 'alley-slung-umbrella', slot: 'neckwear', group: 'Alley Cat', label: 'Slung Umbrella', fit: 'pack' },
  { id: 'neon-lamp-pack', slot: 'neckwear', group: 'Neon City', label: 'Lamp-Arm Pack', fit: 'pack' },
  { id: 'neon-ticker-collar', slot: 'neckwear', group: 'Neon City', label: 'Ticker Collar' },
  { id: 'neon-glow-loop', slot: 'neckwear', group: 'Neon City', label: 'Glow-Stick Loop' },
  { id: 'neon-hex-tag', slot: 'neckwear', group: 'Neon City', label: 'Hex-Tag Collar' },
  { id: 'neon-contact-choker', slot: 'neckwear', group: 'Neon City', label: 'Contact-Pad Choker' },
  { id: 'neon-tag-stack', slot: 'neckwear', group: 'Neon City', label: 'Blank Tag Stack' },
  { id: 'neon-outline-bow', slot: 'neckwear', group: 'Neon City', label: 'Outline Bow Tie' },
  { id: 'neon-fibre-ruff', slot: 'neckwear', group: 'Neon City', label: 'Fibre-Optic Ruff' },
  { id: 'school-vial-pendant', slot: 'neckwear', group: 'Wizard School', label: 'Glowing Vial Pendant' },
  { id: 'school-moon-lariat', slot: 'neckwear', group: 'Wizard School', label: 'Moon & Star Lariat' },
  { id: 'school-knit-scarf', slot: 'neckwear', group: 'Wizard School', label: 'Study-Hall Scarf' },
  { id: 'school-library-key', slot: 'neckwear', group: 'Wizard School', label: 'Library Key' },
  { id: 'school-acorn-locket', slot: 'neckwear', group: 'Wizard School', label: 'Acorn Locket' },
  { id: 'school-compass-locket', slot: 'neckwear', group: 'Wizard School', label: 'Compass Locket' },
  { id: 'school-tea-ball', slot: 'neckwear', group: 'Wizard School', label: 'Tea-Ball Charm' },
  { id: 'school-ink-bottle', slot: 'neckwear', group: 'Wizard School', label: 'Ink-Bottle Necklace' },
  { id: 'school-seal-medallion', slot: 'neckwear', group: 'Wizard School', label: 'Wax-Seal Medallion' },
  { id: 'school-knot-cord', slot: 'neckwear', group: 'Wizard School', label: 'Nine-Knot Cord' },
  { id: 'school-quartz-choker', slot: 'neckwear', group: 'Wizard School', label: 'Quartz Choker' },
  { id: 'school-wax-collar', slot: 'neckwear', group: 'Wizard School', label: 'Wax-Drip Collar' },
  { id: 'school-herb-sachet', slot: 'neckwear', group: 'Wizard School', label: 'Herb Sachet' },
  { id: 'school-bookmark-bow', slot: 'neckwear', group: 'Wizard School', label: 'Bookmark Bow' },
  { id: 'school-stripe-tie', slot: 'neckwear', group: 'Wizard School', label: 'Scholar’s Tie' },
  { id: 'school-wing-collar', slot: 'neckwear', group: 'Wizard School', label: 'Wing Collar' },
  { id: 'school-mantle-collar', slot: 'neckwear', group: 'Wizard School', label: 'Mantle Collar' },
  { id: 'school-down-ruff', slot: 'neckwear', group: 'Wizard School', label: 'Down Ruff' },
  { id: 'school-book-strap', slot: 'neckwear', group: 'Wizard School', label: 'Book Strap', fit: 'pack' },
  { id: 'school-scroll-case', slot: 'neckwear', group: 'Wizard School', label: 'Scroll Case', fit: 'pack' },
  { id: 'school-spyglass', slot: 'neckwear', group: 'Wizard School', label: 'Spyglass', fit: 'pack' },
  { id: 'school-star-map', slot: 'neckwear', group: 'Wizard School', label: 'Rolled Star Map', fit: 'pack' },
  { id: 'school-slung-besom', slot: 'neckwear', group: 'Wizard School', label: 'Slung Besom', fit: 'pack' },
  { id: 'school-cauldron-pack', slot: 'neckwear', group: 'Wizard School', label: 'Cauldron Pack', fit: 'pack' },
  { id: 'circus-dot-ruff', slot: 'neckwear', group: 'Circus', label: 'Polka-Dot Ruff' },
  { id: 'circus-tiered-ruff', slot: 'neckwear', group: 'Circus', label: 'Two-Tier Ruff' },
  { id: 'circus-giant-bowtie', slot: 'neckwear', group: 'Circus', label: 'Giant Dotted Bow Tie' },
  { id: 'circus-pompom-collar', slot: 'neckwear', group: 'Circus', label: 'Pom-Pom Collar' },
  { id: 'halloween-little-ghost', slot: 'pet', group: 'Classic', label: 'Halloween Little Ghost' },
  { id: 'christmas-snow-globe', slot: 'pet', group: 'Classic', label: 'Christmas Snow Globe', grounded: true },
  { id: 'halloween-bat', slot: 'pet', group: 'Classic', label: 'Halloween Bat' },
  { id: 'christmas-gingerbread-cat', slot: 'pet', group: 'Classic', label: 'Christmas Gingerbread Cat', grounded: true },
  { id: 'wizard-winged-orb', slot: 'pet', group: 'Wizard Club', label: 'Winged Gold Orb' },
  { id: 'alley-paper-plane', slot: 'pet', group: 'Alley Cat', label: 'Paper Plane' },
  { id: 'alley-sparrow', slot: 'pet', group: 'Alley Cat', label: 'Sparrow' },
  { id: 'alley-moth', slot: 'pet', group: 'Alley Cat', label: 'Alley Moth' },
  { id: 'alley-firefly-trio', slot: 'pet', group: 'Alley Cat', label: 'Firefly Trio' },
  { id: 'alley-balloon', slot: 'pet', group: 'Alley Cat', label: 'Balloon' },
  { id: 'alley-soap-bubbles', slot: 'pet', group: 'Alley Cat', label: 'Soap Bubbles' },
  { id: 'alley-rain-cloud', slot: 'pet', group: 'Alley Cat', label: 'Rain Cloud' },
  { id: 'alley-messenger-pigeon', slot: 'pet', group: 'Alley Cat', label: 'Messenger Pigeon' },
  { id: 'alley-windup-mouse', slot: 'pet', group: 'Alley Cat', label: 'Wind-Up Mouse', grounded: true },
  { id: 'alley-goldfish-bag', slot: 'pet', group: 'Alley Cat', label: 'Goldfish Bag', grounded: true },
  { id: 'neon-helper-drone', slot: 'pet', group: 'Neon City', label: 'Helper Drone' },
  { id: 'neon-patrol-drone', slot: 'pet', group: 'Neon City', label: 'Patrol Drone', budget: 4078 },
  { id: 'neon-lantern-bug', slot: 'pet', group: 'Neon City', label: 'Lantern Bug-Bot' },
  { id: 'neon-jellyfish', slot: 'pet', group: 'Neon City', label: 'Neon Jellyfish', grounded: true },
  { id: 'neon-cube-swarm', slot: 'pet', group: 'Neon City', label: 'Cube Swarm' },
  { id: 'neon-light-koi', slot: 'pet', group: 'Neon City', label: 'Light Koi', grounded: true },
  { id: 'neon-magnet-bot', slot: 'pet', group: 'Neon City', label: 'Magnet-Bot', grounded: true },
  { id: 'neon-vending-cube', slot: 'pet', group: 'Neon City', label: 'Vending Cube', grounded: true },
  { id: 'neon-kite-drone', slot: 'pet', group: 'Neon City', label: 'Delta Kite-Drone' },
  { id: 'neon-umbrella-bot', slot: 'pet', group: 'Neon City', label: 'Umbrella Bot' },
  { id: 'school-wisp', slot: 'pet', group: 'Wizard School', label: 'Wisp' },
  { id: 'school-star-motes', slot: 'pet', group: 'Wizard School', label: 'Star Motes' },
  { id: 'school-candle-stub', slot: 'pet', group: 'Wizard School', label: 'Candle Stub', grounded: true },
  { id: 'school-book-moth', slot: 'pet', group: 'Wizard School', label: 'Book Moth' },
  { id: 'school-paper-crane', slot: 'pet', group: 'Wizard School', label: 'Paper Crane' },
  { id: 'school-jack-o-lantern', slot: 'pet', group: 'Wizard School', label: 'Jack-o’-Lantern', grounded: true }
] as const satisfies readonly AvatarItemSpec[]

type ItemRow = typeof avatarItems[number]
type SlotRow<S extends AvatarItemSlot> = Extract<ItemRow, { slot: S }>
export type AvatarItemId = ItemRow['id']
export type AvatarSlotItem<S extends AvatarItemSlot> = 'none' | SlotRow<S>['id']

const itemsById: ReadonlyMap<string, AvatarItemSpec> = new Map(avatarItems.map((item) => [item.id, item]))

/** The catalogue row of an id; undefined for 'none' and for ids that are not in the catalogue. */
export function avatarItem(id: string): AvatarItemSpec | undefined {
  return itemsById.get(id)
}

export function avatarItemFit(id: string): AvatarItemFit {
  return itemsById.get(id)?.fit ?? 'worn'
}

export function avatarItemEarsFree(id: string): boolean {
  return itemsById.get(id)?.ears === 'free'
}

export function avatarItemOnFace(id: string): boolean {
  return itemsById.get(id)?.face === true
}

function slotRows(slot: AvatarItemSlot): readonly ItemRow[] {
  return avatarItems.filter((item) => item.slot === slot)
}

// The casts below only narrow ids to the slot that slotRows just filtered by; TypeScript cannot follow a filter
// through the generic slot parameter.

/** Every value a slot accepts, 'none' first. */
export function avatarSlotIds<S extends AvatarItemSlot>(slot: S): readonly AvatarSlotItem<S>[] {
  return ['none', ...slotRows(slot).map((item) => item.id as AvatarSlotItem<S>)]
}

export function avatarSlotOptions<S extends AvatarItemSlot>(slot: S): readonly { value: AvatarSlotItem<S>; label: string }[] {
  return avatarSlotIds(slot).map((value) => ({ value, label: avatarItem(value)?.label ?? 'None' }))
}

/** Picker groups of a slot, in catalogue order. */
export function avatarSlotGroups<S extends AvatarItemSlot>(slot: S): readonly { label: string; ids: readonly SlotRow<S>['id'][] }[] {
  const groups = new Map<string, SlotRow<S>['id'][]>()
  for (const item of slotRows(slot)) {
    const ids = groups.get(item.group) ?? []
    ids.push(item.id as SlotRow<S>['id'])
    groups.set(item.group, ids)
  }
  return [...groups].map(([label, ids]) => ({ label, ids }))
}
