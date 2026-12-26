# Музыка

Музыка звучит только в окне ведущего. При показе тем начинается фоновый плейлист. По умолчанию в нём три локальных MP3 — Midnight Velvet, Fireside Waltz и The Swinging Cat. После последней выбранной композиции снова играет первая. Плейлист работает через сервер и при открытии файла без интернета.

При смене раундов, ответах, истечении таймеров и показе итогов воспроизведение продолжается с текущей позиции и на выбранной громкости. Служебные сигналы остаются в каталоге ресурсов, но игра их не воспроизводит. В меню «Звук» сохраняются выбор фоновых треков и громкость. Пустой список отключает музыку.

Каталог и происхождение: `core/assets/music/manifest.json`; статический браузерный каталог: `core/music-catalog.js`. После изменений manifest выполните `node tools/music-production/build-catalog.cjs`. [Архитектура, миграция настроек и проверки](music-playback-stage-4.md) · [Мастеринг](music-production-stage-3.md).

Три фоновые композиции созданы в OpenAI Sound и выбраны владельцем; служебные сигналы сохранились из прежнего набора локально синтезированных оригинальных аранжировок. Предусмотрено распространение в игре, репозитории и релизах; исключительная охрана авторским правом для AI-assisted музыки не гарантируется. Кодовая лицензия не автоматически распространяется на аудио. Исходные фоновые WAV сохранены в библиотеке владельца; их хеши указаны в manifest. Полное субъективное прослушивание не выполнялось агентом.

## Сохранённые прежние аудиофайлы

Следующие три файла больше не входят в активный каталог, но сохранены без изменений. Их происхождение и условия остаются учтены:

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

