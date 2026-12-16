# Music playback architecture — stage 4

Authorized by the owner on 2026-12-16. Stage 4 connects the existing mastered assets; no further composition or paid services. The owner explicitly approved updating existing music tests for the new file-based contract. The separate stage 5 release/acceptance campaign remains deferred; implementation tests and CI are required for this stage.

## Catalog and preferences

`core/assets/music/manifest.json` remains canonical for provenance and asset paths. `tools/music-production/build-catalog.cjs` emits the small immutable `core/music-catalog.js` loaded before the player. No runtime JSON fetch is required, including under file://. Preserve the old actual catalog background order: intro, quiz, estimate, list, final, snowfall, travelers, candles, toast, starlight. All 10 stable background IDs and the three old cue IDs survive, alongside question-timeout, answer-timeout and game-end. Optional cues are not enabled or generated.

The playlist storage key remains `trivia-tavern:music-playlist`. Version 2 stores `{version:2,enabled:[IDs],muted:boolean}`. Legacy empty arrays stay empty. Legacy nonempty arrays with explicit old cue choices keep those choices; arrays without any cue entries use the former default-three-cue interpretation. New MVP cues default on for nonempty legacy lists. Version 2 retains explicit choices and mute. Volume uses the existing 0–100 key; background and service sounds appear in separate groups with common volume. The old music controls and title reporting remain available.

## Player and scheduler

`core/music.js` uses HTMLAudioElement without requiring AudioContext. At most one background element and one cue are active. Backgrounds follow enabled catalog order, advance on ended, wrap, and preserve the current element/position when game modes change. MP3s already carry fades; natural asset endings provide the transition, without preloading the full catalog. HTTP paths start `/core/assets/music/`; file paths are relative to the host game page.

Each background start has a generation lease; each cue has its own lease. Stale ended/error/play-promise callbacks cannot replace a new scene or revive stopped audio. Media failures try each enabled background at most once per attempt. Autoplay rejection stops without retry loops, permitting a later explicit user action. A missing Audio implementation fails safely. A zero volume remains zero through all callbacks.

Opening/round-transition flow into looping topics while the intro scene remains active. Scene exit cancels that chain and resumes the same background position. Timeout cues overlay the running background. Priority is game-end > transitions/topics > timeout. Cue identities are deduplicated with a bounded set; game reset clears it. Game-end stops background and pending cues, latches the terminal state and never starts ordinary music until a new game. Closing the results also cannot resume background.

Answering and timeout ducking use a single 0.35 background coefficient (never multiply to 0.1225); cue volume uses the un-ducked configured volume. Browser requestAnimationFrame ramps run for 160 ms; environments without it apply changes directly. Muting is immediate. Ramps carry cancellation tickets so disposed media cannot be changed by stale frames.

## Event wiring

Offline/test timers emit only in their actual expiry branch with a unique timer identity, once per timer. The current controller identity blocks cancelled interval callbacks; pause/resume cannot replay an already-fired cue. Shared timers use `core/music-events.js` watchers scoped to their question/final: a positive remaining time must have been observed before transition to zero. Loading an expired snapshot does not replay it. General/final and individual-answer IDs are distinct; each answer attempt includes its deadline. Scene exit and adjudication completion cancel pending cues. Scoring, stakes, eligibility, manual judgments and server timing rules are unchanged.

The first start plays opening; following round intros play round-transition. Captured intro identity prevents old slide/timer callbacks from closing or replacing another scene. The results event is emitted after winners are presented. A fresh game/reset clears terminal audio state. Phones do not load the music catalog/player and never duplicate sound.

## Server and packaging

The game server explicitly reads the canonical manifest and allowlists only safe `background/<id>.mp3` and `cues/<id>.mp3` paths. Catalog/events scripts are host resources. MP3 responses support a single byte range (206), suffix ranges, bounded ends, and 416 for invalid/unsatisfiable ranges. Bank JSON and other private paths remain blocked. Existing Windows packaging copies core recursively, including catalog, event code, manifest and MP3s. Existing licensed audio is retained unchanged and no longer selected by this catalog.

## Validation

Updated music tests cover real asset paths, order/wrap, cue chaining, position preservation, skip, empty lists, cancellation, pending play, autoplay and decoder failure, priorities, game-end terminal behavior, volume/ducking, migration and timeout identity. New timer tests exercise actual extracted timer functions; HTTP tests request all 16 MP3s and byte ranges against the real server and verify private-bank denial. A real Chromium test decodes native MP3 media over both file:// and HTTP. A dedicated browser helper drives CDP so tests wait for asynchronous media completion instead of relying on virtual-time dump-dom behavior.

The packaged-asset test's runtimeIntegrated assertion changes to true; the source mastering archive remains the historical stage 3 deliverable. Full subjective listening and the complete stage 5 platform/release acceptance remain separate. No claim is made that numeric or browser checks substitute for subjective listening.

A requested audio session is distinct from a currently playing background: cue-only sessions still deliver timeouts, while explicit stop/mute disables pending service audio. The optional enabled getter lets the host mute such a session between cues. Empty selections and rejected autoplay do not claim an enabled session.
