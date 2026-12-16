# Music

The ten existing round scores remain generated with the Web Audio API. Three
licensed MP3 cues add energy to the events around question play:

| Cue | Project file | Use | Source |
| --- | --- | --- | --- |
| Funky Intro 17 Seconds — Loksii | `core/assets/music/funky-intro.mp3` | Opening bumper; it flows into the topic presentation | [Pixabay track 489848](https://pixabay.com/music/soft-house-funky-intro-17-seconds-489848/) |
| Quiz Master — BackgroundMusicMaster | `core/assets/music/quiz-master.mp3` | Music under the topic presentation | [Pixabay track 382651](https://pixabay.com/music/upbeat-quiz-master-382651/) |
| Gameshow Brazz — John Bartmann (Freesound) | `core/assets/music/gameshow-brazz.mp3` | One-shot between-round transition | [Pixabay track 658](https://pixabay.com/music/house-gameshow-brazz-658/) |

All three source pages identify the tracks as free to use under the Pixabay
Content License. The license summary permits free use and adaptation without
requiring attribution, and prohibits distributing the asset on a standalone
basis. These tracks are bundled only as part of Trivia Tavern's playable game.
The source pages and this record should be kept with the audio files if they are
moved or replaced. Sources were checked on 2026-12-06.

The host music selector stores enabled catalog IDs in local storage. Event cues
are served from the local application, so the game does not need an internet
connection to play them. The opening bumper automatically advances to the topic
track; when that presentation ends, the normal round score starts. The
between-round cue returns to the active score when the cue finishes. Muting and
the existing score playlist controls continue to apply.

During an individual answer, playback is temporarily reduced to 35% of the host's chosen volume. Finishing the answer or closing the question restores that chosen volume; track selection and playback position remain in the existing playlist.


## Prepared soundtrack assets (stage 3)

Ten original backgrounds and six MVP event cues are mastered and packaged in `core/assets/music/background/` and `core/assets/music/cues/`, with provenance, hashes and post-codec loudness measurements in `manifest.json`. They are prepared assets; the current player still uses the existing synthesized scores and three licensed cues above. Playback integration is a separate next stage.

The new audio uses original mathematical timbres and AI-assisted arrangements, without third-party recordings, soundfonts or models. Public game/repository/release distribution is intended; no exclusive copyright guarantee is claimed. The code license is not automatically asserted for audio. Source WAVs and processed 24-bit WAV masters remain in separate external archives. The [stage 3 documentation](music-production-stage-3.md) describes reproduction, processing, measurements and the listening acceptance boundary.
