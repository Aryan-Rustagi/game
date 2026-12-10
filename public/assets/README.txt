Drop optional custom 3D models and background images into this folder (public/assets/).
Vite serves everything in public/assets/ at /assets/... automatically.

Supported filenames (optional overrides in public/assets/):
- dohyo.glb             -> Custom 3D sumo ring (replaces procedural dohyo)
- sumo_red.glb          -> Virender override (Slot 1)
- sumo_blue.glb         -> Piyush override (Slot 2)
- sumo_yellow.glb       -> Aryan override (Slot 3)
- sumo_green.glb        -> Prateek override (Slot 4)
- background_night.jpg  -> Optional Night Stadium background image

By default, players load assets/sumo-wrestler-character.glb (and fall back to
the procedural 3D rikishi if unavailable). Any per-slot .glb above overrides that player.
