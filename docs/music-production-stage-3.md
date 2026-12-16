# Stage 3: mastering and packaging

Authorized by the owner on 2026-12-16 after delivery of the stage 2 set. Stage 4 playback integration remains deferred. The original stage 2 WAV files are unchanged.

## Reproduce

Install FFmpeg and ffprobe separately, then set `FFMPEG` and `FFPROBE` to their executables if they are not on PATH. From the repository root:

```
node tools/music-production/master.cjs ../music-stage2-audio ../music-stage3-audio
node --test tools/music-production/master.test.cjs tools/music-production/assets.test.cjs
```

Output must be a fresh directory separate from source masters. The script verifies all 16 source SHA-256 values before processing, uses argument arrays without a shell, and stops on a failed FFmpeg process or an export that fails validation. No network or paid service is used by the pipeline. Tool binaries are not bundled with the game.

The production run used FFmpeg 9.1 essentials from https://www.gyan.dev/ffmpeg/builds/ . Downloaded archive SHA-256: `835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c`, checked against the publisher's checksum. The manifest records the actual executable version for each run. This external processing tool introduces no third-party musical samples or model weights.

## Processing decisions

Background target: -20 LUFS-I; long cue target: -18 LUFS-I. The two-pass loudnorm filter takes its measured I, true peak, LRA, threshold and offset from the first pass. A -2 dBTP processing ceiling leaves headroom for lossy encoding; every completed MP3 is decoded and measured again and must remain below -1 dBTP. Long outputs must be within 0.8 LU of their target. Short cues under three seconds use fixed gain to -6 dBTP rather than relying on their gated integrated loudness. Their subjective perceived loudness still needs listening review.

Topics uses constant gain constrained by both integrated loudness and peak, preserving its circular 24-second arrangement. Gapless Xing metadata is written. The decoded MP3 must remain 24 seconds, with a cross-boundary sample jump under 0.03. This numeric bound does not prove a perceptually seamless transition in every player.

The already composed attacks, fade-outs and natural tails are retained; no extra trimming or fade is applied blindly. The source masters have no supplied leading padding and no loop fades. Source WAVs remain 16-bit. Processed WAVs are PCM 24-bit stereo / 44.1 kHz; exporting at 24 bits preserves processing precision but does not recover missing source detail. MP3 is 160 kbps stereo / 44.1 kHz for every asset, including short cues.

## Files and runtime boundary

Only final MP3s and the canonical manifest go into `core/assets/music/background/`, `core/assets/music/cues/` and `core/assets/music/manifest.json`. The three old active MP3 cues remain untouched. The manifest has no fetch dependency and is not yet consumed by the player. File paths in it are relative to its directory; `master.file` refers to an external archive, not a runtime dependency.

The existing Windows packaging recursively includes `core/`, and the existing server already serves MP3 as audio/mpeg. No player, preferences, timers, rules or question bank is changed. The next stage must implement playback and validate file:// and server behavior with the new catalog. Master WAVs remain outside Git in the master archive; original source WAVs and score JSON remain in the stage 2 archive. Audio provenance and distribution intent are inherited per asset; the code license is not automatically asserted for the audio.

## Results

16 MP3 files total 41,869,774 bytes (39.93 MiB), below the 65 MiB target. Post-codec background loudness is -20.44 to -20.45 LUFS-I; long cues -18.44 to -18.74. All decoded true peaks are below -1 dBTP. Topics decodes to exactly 1,058,400 stereo frames at 44.1 kHz (24 seconds), with a seam jump of approximately 0.0001684. The manifest contains exact measurements and hashes for every MP3 and processed master.

Full subjective listening has not been performed by the agent and remains marked `listened:false`. Numerical loudness, format, hashes and loop checks do not replace owner listening acceptance. Stage 4 integration is not authorized by this stage's implementation.
