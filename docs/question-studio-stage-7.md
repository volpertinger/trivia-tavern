# Question Studio: этап 7 — упаковка и интеграция

## Запуск

Windows: откройте «Банк вопросов» в launcher либо ярлык «Trivia Tavern — Банк вопросов» в меню Пуск. Portable: `TriviaTavern.exe --studio`. Окно launcher владеет процессами Studio и игры; закрытие окна завершает их. Уже запущенный launcher остаётся единственным экземпляром — для Studio используйте его кнопку.

macOS/Linux: `./trivia-tavern --studio`; игра — `./trivia-tavern`. Встроенный Node.js используется в обоих режимах, дополнительная установка не нужна. Откройте выведенную loopback-ссылку на том же компьютере. Для завершения нажмите Ctrl+C. Не передавайте ссылку с одноразовым ключом игрокам.

Рабочая область: Windows `%LOCALAPPDATA%/TriviaTavern/question-studio`; macOS `~/Library/Application Support/TriviaTavern/question-studio`; Linux `$XDG_DATA_HOME/TriviaTavern/question-studio` либо `~/.local/share/TriviaTavern/question-studio`. Она расположена отдельно от установки; обновление/замена portable-каталога её не удаляет. `TRIVIA_STUDIO_HOME` предназначен для изолированного тестирования вне установки.

Сохранение формы создаёт рабочую ревизию. Для игры остановите игровой сервер и используйте «Проверка и экспорт» → «Применить к следующей игре». Для обмена сохраните экспорт и скачайте пакет. Импорт сначала показывает diff и конфликты, затем создаёт рабочую ревизию; применение выполняется отдельно. После обновления поставляемого банка согласуйте baseline и повторно примените ревизию. Повреждённый или несовместимый active не подменяется другим банком молча.

## Проверки выпуска

| Проверка | Где выполняется |
| --- | --- |
| Read-only, CRUD, медиа, наборы, import/export, HTTP изоляция и браузер | node:test, Node.js 22/24/26 |
| Жизненный цикл из упакованного каталога: edit → apply → export → restart → game, запрет apply во время игры | `.github/scripts/studio-package.cjs`, все шесть платформенных пакетов |
| Отсутствие записей в установку, внешняя рабочая область | `tests/studio-package.test.cjs`, POSIX файлы установки read-only |
| Windows x64/arm64 portable и installer, повторная установка с сохранением settings | windows jobs |
| Linux x64/arm64, macOS Intel/Apple Silicon, shell launcher `--studio` | unix jobs |
| LAN/телефоны и отсутствие доступа к API/JSON Studio | room, workspace, transfer и package tests; Chromium/WebKit/Android |
| Обновление baseline без потери локальных изменений, конфликт вручную | studio-workspace и studio-transfer |

Старые тесты не переписаны. CI запускает тестовые файлы последовательно: несколько Chromium-процессов одновременно ранее иногда не успевали открыть DevTools. Полный набор проверок сохраняется. GitHub Release публикуется только после успешных тестов, шести сборок и мобильных заданий.

Установочный smoke запускает реальные установленные Node.js/Studio/игровой сервер; взаимодействие с WinForms проверяется компиляцией и входным аргументом, без автоматического кликанья графического launcher. Проверки пользовательского CRUD в Chromium остаются в основном наборе node:test. Удаление рабочих ревизий и внешнего пользовательского каталога не добавлялось.

## Для агента

Перед изменениями читайте AGENTS.md и архитектуру Studio. Контракт пакета, baseline и безопасный импорт описаны в question-studio-stage-6.md. Для изменения упаковки запускайте CI для конкретного SHA и проверяйте portable и installed jobs. Сохраняйте runtime, core, games, question-bank и studio вместе. Не записывайте пользовательский контент в Program Files/каталог приложения и не меняйте gameplay или банк в рамках упаковки.

## Воспроизводимость Chromium в CI

Node E2E используют Chromium из закреплённого Playwright (.github/mobile/package.json), установленный в каждом matrix job. TRIVIA_BROWSER указывает на wrapper с --no-first-run, --no-default-browser-check и --disable-dev-shm-usage. Это исключает зависимость от обновляемого Chrome в образе runner и ограниченного /dev/shm. Аргументы тестов передаются без изменения; проверки и тайм-ауты не ослабляются. Браузерные файлы выполняются последовательно. Сбой установки Chromium останавливает job до тестов.

## macOS ARM runner

Apple Silicon CI закреплён на macos-26 (arm64), Intel остаётся macos-15-intel. Переход с macos-15 вызван длительным queued без начала шагов, а не ошибкой сборки. Категория архитектуры и smoke не меняются: пакет содержит официальный Node darwin-arm64, реальный запуск проверяется на ARM Mac. Смена pool не гарантирует отсутствие очередей GitHub. Требования к конечной macOS определяются bundled Node, а не версией ОС runner. Справочник labels: https://docs.github.com/en/actions/reference/runners/github-hosted-runners .
