# Test mode

The Windows launcher offers «Тестовый режим» and its dependent «Сразу открыть финал» option. Options are passed through TRIVIA_SETUP and validated by the server; startFinal requires testMode. They are session options, never settings.json preferences.

Normal rooms still require the configured minimum and all players ready. Test rooms permit zero players; any connected players must still be ready. The host stores the session mode on the current quiz and exposes the final immediately in test mode. Starting at the final opens the selected set's final after the lobby starts. With players, the existing bidding and adjudication flow is used. With zero players, the host previews questions and the final, runs the timer, reveals answers and completes questions without submitting fabricated participants to server scoring. The shared screen still receives presentations through the usual stage channel.

Usage: select a playable set in the Windows GUI, enable test mode, optionally enable immediate final, launch the server and click «Начать игру» on the host page. No phones are required. Offline index.html retains its existing behavior.
