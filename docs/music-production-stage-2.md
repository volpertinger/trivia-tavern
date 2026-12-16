# Soundtrack production, stage 2

The owner accepted pilot v2 and authorized stage 2 on 2026-12-16 with a zero-ruble budget. The accepted quiz tempo is 94 BPM. Stage 2 renders ten backgrounds and exactly six MVP cues; optional cues and runtime integration remain deferred until listening approval.

## Architecture and reproduction

`tools/music-production/catalog.cjs` is the canonical score configuration. It retains all ten stable IDs, contains separate motifs, keys, instrument combinations and seeds, and defines the six cue durations. `voices.cjs` defines original additive timbres; their names describe approximate colors, not sampled acoustic instruments. `render.cjs` separates score composition, synthesis and batch export. Only Node.js built-ins are required. No network, cloud generation, dependencies, external models, recordings or soundfonts are used. The earlier pilot is retained separately for reference.

From the repository root:

```
node --test tools/music-production/render.test.cjs
node tools/music-production/render.cjs ../music-stage2-audio
```

Generated masters and note-event score JSON stay outside the working repository. Every WAV is PCM stereo 44.1 kHz / 16-bit. The ten backgrounds last 194–216 seconds, with independent bass, arpeggios, sparse melody, section variations, a reduced bridge and final cadence. The cues share D-major colors and a D–F-sharp–A–D announcement motif. Topics is an explicitly circular 24-second arrangement. Finite room reflections use dry source copies, avoiding recursive feedback and respecting the loop boundary. Background peak targets 0.42; cue peak 0.5. This is basic render safety, not the stage 3 loudness master. MP3 encoding and LUFS/true-peak mastering are deferred.

`manifest.json` records each exact configuration, SHA-256, date, source/version, seed, prompt, distribution intent, attribution and numeric checks. Note-event scores permit arrangement inspection. Timestamps differ on repeat export; audio hashes are deterministic for the same Node runtime and parameters. Cross-engine bit-identical floating-point rendering is not promised.

## Provenance and distribution

All audio is mathematical synthesis of original AI-assisted arrangements. No external audio/model license is involved. Intended distribution includes the game, public repository and releases; no exclusive copyright guarantee is claimed for AI-assisted composition. The project's code license is not asserted to automatically cover audio. Existing third-party game cues and their notices remain unchanged. No credentials or payment details are recorded.

## Acceptance boundary

One candidate per track/cue, no optional assets and no changes to gameplay, saved preferences, player or active assets. The archive is a listening candidate set, not an accepted final soundtrack. All assets have `listened:false`: full subjective listening was not performed by the agent. Numeric PCM validation cannot establish tasteful timbres, conversational comfort or lack of resemblance to existing music. Owner review must precede stage 3 processing and stage 4 integration.

## Checks

New tests cover catalog completeness and stable IDs, 3–5 minute durations, deterministic and distinct scores, parameter rejection, all timbres/cues, stereo PCM headers, fades, nonzero RMS, headroom and a bounded loop seam. Full source-repository CI is required before merge. Local supplied copies have no Git metadata and may differ from current main, so their existing server failures alone are not attributed to this change.
