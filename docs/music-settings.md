# Music selection before a game

The packaged manifest is the source of track IDs, titles, paths and defaultEnabled flags. The browser catalog is generated from it; the Windows launcher reads the same manifest. Only cat-jazz and cat-clarinet are selected by default among background tracks. The ten earlier backgrounds remain selectable. Cues remain enabled by default.

The launcher sends the checked background IDs in TRIVIA_SETUP.musicTracks, including an empty array for no background. The server validates the array against known background IDs and rejects duplicates and cue IDs. The host adopts the selection once per room, preserving cue and mute preferences, and remembers changes across reloads. The host settings menu opens the existing shared music dialog. Reset restores catalog defaults. A v2 playlist containing all former background tracks is migrated to the two new defaults; explicit partial or empty choices are preserved. The launcher selection takes precedence for a new room.

Two uploaded 60-second Sound WAVs were encoded as 160 kbps, 44.1 kHz stereo MP3 with loudness normalization. Source and runtime hashes are in the manifest. MP3s are packaged with the game and served through the existing manifest allowlist. No external audio URL is needed.
