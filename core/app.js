'use strict';

{
  const { id: packId, revision, title: packTitle, titleHighlight, quiz, estimates, lists, finalClue, scoring = {} } = gameContent;
  const key = `party-games:${packId}:v${revision}:individual`;
  const stakeDefaults = { maxStake: null, deductOnMiss: true };
  const auctionRules = { ...stakeDefaults, ...scoring.auction };
  const finalRules = { ...stakeDefaults, ...scoring.final };
  let nextCardId = 0;
  const board = quiz.map(([title, cards]) => ({
    title,
    cards: cards.map(([question, answer, special], row) => ({
      id: nextCardId++,
      question,
      answer,
      special,
      price: (row + 1) * 100
    }))
  }));
  const cards = board.flatMap(column => column.cards.map(card => ({ ...card, title: column.title })));
  const minPlayers = 2;
  const maxPlayers = 12;
  const defaultName = index => 'Игрок ' + (index + 1);
  const fresh = count => ({ scores: Array(count).fill(0), played: [], final: false, history: [] });
  const freshGames = count => ({ quiz: fresh(count), estimate: fresh(count), list: fresh(count) });
  let state = { mode: 'quiz', names: [defaultName(0), defaultName(1)], games: freshGames(minPlayers) };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.games?.[saved.mode] && Array.isArray(saved.names)) state = saved;
  } catch {}

  const el = id => document.getElementById(id);
  const dialog = el('dialog');
  const body = el('body');
  let timerId;
  const game = () => state.games[state.mode];
  const escapeText = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  document.title = packTitle;
  const title = el('title');
  if (titleHighlight && packTitle.endsWith(titleHighlight)) {
    title.append(packTitle.slice(0, -titleHighlight.length));
    const highlight = document.createElement('span');
    highlight.textContent = titleHighlight;
    title.append(highlight);
  } else {
    title.textContent = packTitle;
  }

  const player = index => escapeText(state.names[index].trim() || defaultName(index));
  const playerIndices = () => state.names.map((_, index) => index);
  const save = () => { try { localStorage.setItem(key,JSON.stringify(state)); } catch {} };

  function render() {
    const current = game();
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed',button.dataset.mode === state.mode));
    el('scores').innerHTML = current.scores.map((score,index) => '<div class="player"><input aria-label="Имя игрока '+(index+1)+'" maxlength="28" value="'+escapeText(state.names[index])+'"><output>'+score+'</output></div>').join('');
    el('scores').querySelectorAll('input').forEach((input,index) => input.oninput = () => { state.names[index] = input.value; save(); });
    el('undo').disabled = !current.history.length;

    if (state.mode === 'quiz') {
      el('game').innerHTML = '<div class="board">' + board.map(({ title, cards: columnCards }) =>
        '<div class="column"><div class="category">'+escapeText(title)+'</div>' + columnCards.map(({ id, price }) => {
          const used = current.played.includes(id);
          return '<button class="tile" data-card="'+id+'" aria-label="'+escapeText(title)+', '+price+(used?' — сыграно':'')+'" '+(used||current.final?'disabled':'')+'>'+(used?'✓':price)+'</button>';
        }).join('')+'</div>'
      ).join('') + '</div><div class="footer"><p>Выберите тему и стоимость вопроса</p><button class="primary" id="final">'+(current.final?'Итоги':'Финал со ставками')+'</button></div>';
      const grid = el('game').querySelector('.board');
      grid.style.setProperty('--columns', board.length);
      grid.style.setProperty('--rows', Math.max(...board.map(column => column.cards.length)));
      el('game').querySelectorAll('[data-card]').forEach(button => button.onclick = () => openQuiz(Number(button.dataset.card)));
      el('final').onclick = current.final ? showResults : openFinal;
      el('progress').textContent = 'Сыграно '+current.played.length+' из '+cards.length;
      return;
    }
    const numeric = state.mode === 'estimate';
    const total = numeric ? estimates.length : lists.length;
    const index = current.played.length;
    el('game').innerHTML = '<div class="panel"><h2>'+(numeric?'Ближе к числу':'Всё по списку')+'</h2><p>'+(numeric?'Каждый игрок записывает свою оценку. Очко получает тот, кто ближе к правильному числу.':'Игроки самостоятельно записывают слова из списка ведущего. За каждое совпадение — очко.')+'</p><button class="primary" id="next">'+(index<total?'Открыть задание':'Итоги')+'</button></div>';
    el('next').onclick = index >= total ? showResults : numeric ? () => openEstimate(index) : () => openList(index);
    el('progress').textContent = 'Сыграно '+index+' из '+total;
  }

  function open(content) {
    clearInterval(timerId);
    dialog.oncancel = null;
    body.innerHTML = content;
    if (!dialog.open) dialog.showModal();
    body.querySelector('h2')?.focus();
  }

  function close() {
    clearInterval(timerId);
    dialog.close();
  }
  dialog.addEventListener('close',() => clearInterval(timerId));

  function heading(text) {
    return '<h2 id="dialog-title" tabindex="-1">'+text+'</h2>';
  }
  function timing(seconds, reference) {
    el('start-timer').onclick = () => {
      clearInterval(timerId);
      const deadline = Date.now()+seconds*1000;
      const tick = () => {
        const left = Math.max(0,Math.ceil((deadline-Date.now())/1000));
        el('clock').textContent = '0:'+String(left).padStart(2,'0');
        el('clock').classList.toggle('expired',left===0);
        if (!left) clearInterval(timerId);
      };
      tick();
      timerId = setInterval(tick,150);
    };
    el('reveal').onclick = () => {
      clearInterval(timerId);
      el(reference).hidden = false;
      el('reveal').hidden = true;
      el('start-timer').hidden = true;
    };
  }

  function timerMarkup() {
    return '<div class="row"><button id="start-timer">Запустить таймер</button><strong id="clock" class="timer" role="timer"></strong><button id="reveal">Показать ответ</button></div>';
  }
  function commit(deltas,id,final=false) {
    const current = game();
    current.history.push({scores:[...current.scores],played:[...current.played],final:current.final});
    current.scores = current.scores.map((score,index) => score+deltas[index]);
    if (final) current.final = true;
    else current.played.push(id);
    save();
    close();
    render();
  }
  function actions(label) {
    return '<div class="row"><button class="primary" id="commit">'+label+'</button><button id="close">Назад</button></div>';
  }

  function openPlayers() {
    const count = state.names.length;
    open(heading('Игроки') + '<p>Каждый играет за себя. Имена можно менять прямо на табло.</p>' +
      '<form id="player-setup" class="stake"><label>Количество игроков <input name="count" type="number" required ' +
      'min="' + minPlayers + '" max="' + maxPlayers + '" value="' + count + '"></label>' +
      '<div class="row"><button class="primary">Сохранить</button><button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('player-setup').onsubmit = event => {
      event.preventDefault();
      const newCount = Number(new FormData(event.currentTarget).get('count'));
      if (!Number.isInteger(newCount) || newCount < minPlayers || newCount > maxPlayers) return;
      if (count !== newCount) {
        const inProgress = Object.values(state.games).some(mode => mode.played.length || mode.final);
        if (inProgress && !confirm('Изменение числа игроков начнёт новую партию во всех режимах. Продолжить?')) return;
        state.names = Array.from({ length: newCount }, (_, index) => state.names[index] ?? defaultName(index));
        state.games = freshGames(newCount);
        save();
        render();
      }
      close();
    };
  }

  function choosePlayer(label, prompt, candidates, onSelect) {
    open(heading(label) + '<p>' + prompt + '</p><div class="row">' +
      candidates.map(index => '<button data-player="' + index + '">' + player(index) + '</button>').join('') +
      '<button id="close">Назад</button></div>');
    body.querySelectorAll('[data-player]').forEach(button => {
      button.onclick = () => onSelect(Number(button.dataset.player));
    });
    el('close').onclick = close;
  }

  function openQuiz(id) {
    const card = cards[id];
    if (card.special?.type === 'cat') {
      const label = 'Кот в мешке · ' + card.price;
      choosePlayer(label, 'Кто открыл плитку?', playerIndices(), chooser => {
        const candidates = playerIndices().filter(index => index !== chooser);
        if (candidates.length === 1) openRegular(card, candidates[0]);
        else choosePlayer(label, 'Кому ' + player(chooser) + ' передаёт вопрос?', candidates, recipient => openRegular(card, recipient));
      });
      return;
    }
    if (card.special?.type === 'auction') {
      openAuction(card);
      return;
    }
    openRegular(card);
  }

  function openRegular(card, recipient = null) {
    const prefix = recipient === null ? '' : 'Кот в мешке · ';
    const label = prefix + escapeText(card.special?.topic ?? card.title) + ' · ' + card.price;
    const eligible = recipient === null ? playerIndices() : [recipient];
    const recipientNotice = recipient === null ? '' : '<p>Отвечает ' + player(recipient) + '.</p>';
    open(heading(label) + recipientNotice + questionMarkup(card.question) + '<div id="answer" hidden>' +
      answerMarkup(card.answer) + '<fieldset class="row"><legend>Кому начислить очки</legend>' +
      eligible.map(index => '<label><input type="radio" name="winner" value="' + index + '"> ' + player(index) + ' (+' + card.price + ')</label>').join('') +
      '<label><input type="radio" name="winner" value="-1" checked> Никому</label></fieldset>' +
      actions('Завершить вопрос') + '</div><button id="leave-question">Назад</button>');
    timing(20, 'answer');
    el('commit').onclick = () => {
      const winner = Number(body.querySelector('[name="winner"]:checked').value);
      commit(playerIndices().map(index => index === winner ? card.price : 0), card.id);
    };
    el('close').onclick = close;
    el('leave-question').onclick = close;
    const reveal = el('reveal').onclick;
    el('reveal').onclick = () => {
      reveal();
      el('leave-question').hidden = true;
    };
  }

  function questionMarkup(question) {
    return '<div class="question">' + escapeText(question) + '</div>' + timerMarkup();
  }

  function answerMarkup(answer) {
    return '<div class="answer">' + escapeText(answer) + '</div>';
  }

  function collectStakes(label, prompt, rules, onSubmit) {
    const maxima = game().scores.map(score => Math.min(Math.max(score, 0), rules.maxStake ?? Infinity));
    const consequence = rules.deductOnMiss
      ? 'За ошибку или пропуск ставка списывается.'
      : 'За ошибку или пропуск начисляется 0.';
    open(heading(label) + '<p>' + prompt + '</p><p>' + consequence + '</p><form id="stakes" class="stake">' +
      maxima.map((max, index) => '<label>' + player(index) + ' (0–' + max + ') <input aria-label="Ставка игрока ' +
        (index + 1) + '" name="stake' + index + '" type="number" required value="0" min="0" max="' + max + '" step="1"></label>').join('') +
      '<p id="stake-note" role="status"></p><div class="row"><button class="primary">Открыть вопрос</button>' +
      '<button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('stakes').onsubmit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const stakes = maxima.map((_, index) => Number(data.get('stake' + index)));
      if (stakes.some((stake, index) => !Number.isInteger(stake) || stake < 0 || stake > maxima[index])) return;
      onSubmit(stakes);
    };
  }

  function openAuction(card) {
    const label = 'Аукцион · ' + escapeText(card.special.topic ?? card.title);
    collectStakes(label, 'Игроки записывают ставки тайно. Ноль означает пас. Отвечает игрок с наибольшей ставкой.', auctionRules, stakes => {
      if (stakes.every(stake => stake === 0)) {
        openRegular(card);
        return;
      }
      const highest = Math.max(...stakes);
      const leaders = playerIndices().filter(index => stakes[index] === highest);
      if (leaders.length > 1) {
        el('stake-note').textContent = 'Наибольшие ставки равны. Проведите повторные торги.';
        return;
      }
      openStakeQuestion(label, card.question, card.answer, leaders, stakes, auctionRules, card.id);
    });
  }

  function openFinal() {
    const label = 'Финал · ' + escapeText(finalClue[0]);
    collectStakes(label, 'Игроки записывают ставки тайно. Соберите их, внесите в поля и откройте вопрос.', finalRules, stakes => {
      openStakeQuestion(label, finalClue[1], finalClue[2], playerIndices(), stakes, finalRules, null);
    });
  }

  function openStakeQuestion(label, question, answer, participants, stakes, rules, cardId) {
    const final = cardId === null;
    const prompt = participants.length === 1
      ? 'Отвечает ' + player(participants[0]) + '. Ставка — ' + stakes[participants[0]] + '.'
      : 'Каждый игрок записывает свой ответ до сигнала.';
    open(heading(label) + '<p>' + prompt + '</p>' + questionMarkup(question) +
      '<div id="answer" hidden>' + answerMarkup(answer) + '<p>Отметьте верные ответы.</p><div class="row">' +
      participants.map(index => '<label><input type="checkbox" id="right-' + index + '"> ' +
        player(index) + ' (' + stakes[index] + ')</label>').join('') +
      '</div><button class="primary" id="commit">' + (final ? 'Подвести итоги' : 'Записать результат') + '</button></div>');
    dialog.oncancel = event => event.preventDefault();
    timing(final ? 30 : 20, 'answer');
    el('commit').onclick = () => {
      const deltas = stakes.map(() => 0);
      for (const index of participants) {
        const stake = stakes[index];
        if (el('right-' + index).checked) deltas[index] = stake;
        else if (rules.deductOnMiss) deltas[index] = -stake;
      }
      commit(deltas, cardId, final);
      if (final) showResults();
    };
  }

  function openEstimate(index) {
    const [clue,answer,explanation] = estimates[index];
    open(heading('Ближе к числу')+'<div class="question">'+escapeText(clue)+'</div><p>Введите по одному числу от каждого игрока.</p><form id="guesses" class="stake">'+
      playerIndices().map(index => '<label>'+player(index)+' <input aria-label="Ответ игрока '+(index+1)+'" name="guess'+index+'" type="number" required min="0" max="999999999" step="1"></label>').join('')+
      '<div class="row"><button class="primary">Сравнить ответы</button><button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('guesses').onsubmit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const distances = playerIndices().map(index => Math.abs(Number(data.get('guess'+index))-answer));
      const points = distances.map(distance => Number(distance===Math.min(...distances)));
      open(heading('Ближе к числу')+'<div class="question">'+answer.toLocaleString('ru-RU')+'</div><div class="answer">'+escapeText(explanation)+'</div><p>'+points.map((point,index) => player(index)+' · +'+point+' (разница '+distances[index].toLocaleString('ru-RU')+')').join(' / ')+'</p>'+actions('Записать результат'));
      el('commit').onclick = () => commit(points,index);
      el('close').onclick = close;
    };
  }

  function openList(index) {
    const [clue,words] = lists[index];
    open(heading('Всё по списку')+'<div class="question">'+escapeText(clue)+'</div><p>Запишите до шести вариантов. После сигнала сдайте листки ведущему.</p>'+timerMarkup()+
      '<div id="answer" hidden>'+playerIndices().map(index => '<section><p class="tag">'+player(index)+'</p><div class="checklist">'+words.map(word => '<label><input type="checkbox" data-player="'+index+'"> '+escapeText(word)+'</label>').join('')+'</div></section>').join('')+actions('Записать результат')+'</div>');
    timing(35,'answer');
    el('commit').onclick = () => commit(playerIndices().map(index => body.querySelectorAll('[data-player="'+index+'"]:checked').length),index);
    el('close').onclick = close;
  }

  function showResults() {
    const scores = game().scores;
    const ranking = playerIndices().sort((a, b) => scores[b] - scores[a]);
    const leaders = ranking.filter(index => scores[index] === scores[ranking[0]]).map(player);
    const result = leaders.length === 1 ? 'Победа — ' + leaders[0] : 'Ничья — ' + leaders.join(', ');
    open(heading(result) + '<div class="answer">' +
      ranking.map(index => player(index) + ' · ' + scores[index]).join('<br>') + '</div><button id="close">Закрыть</button>');
    el('close').onclick = close;
  }

  el('players').onclick = openPlayers;
  el('rules').onclick = () => {
    open(heading('Как играть')+'<ul class="rules">'+
      '<li>Выберите ведущего, задайте число игроков и впишите имена на табло. Каждый играет за себя.</li>'+
      '<li><b>Викторина.</b> Игроки по очереди выбирают плитки. После чтения вопроса ведущий даёт слово тому, кто первым подал сигнал. За правильный ответ начислите стоимость вопроса, за неверный ответ или пропуск начислите 0. После ошибки ведущий может дать слово другому игроку, который ещё не отвечал. Все ответы открытые. Покажите ответ после попыток, затем завершите вопрос.</li>'+
      '<li><b>Кот в мешке.</b> Открывший плитку передаёт вопрос любому другому игроку. Только выбранный игрок может ответить и заработать цену плитки.</li>'+
      '<li><b>Аукцион.</b> Игроки делают тайные ставки до открытия вопроса. Отвечает игрок с наибольшей ставкой. При равенстве наибольших ставок повторите торги. Если все пасуют, разыграйте плитку как обычный вопрос.</li>'+
      '<li><b>Финал.</b> Откройте его в любой момент. Все игроки тайно записывают свои ставки, затем письменно отвечают на вопрос.</li>'+
      '<li><b>Ставки.</b> Ставка ограничена текущим счётом и лимитом режима. За верный ответ прибавляется ставка. За ошибку или пропуск ставка списывается только там, где это включено в настройках набора.</li>'+
      '<li><b>Ближе к числу.</b> Игроки пишут по одному целому неотрицательному числу. Очко получают все, чьи ответы одинаково близки к правильному числу и ближе остальных.</li>'+
      '<li><b>Всё по списку.</b> Игроки записывают до шести слов за 35 секунд. Ведущий открывает список и отмечает совпадения, включая однозначные синонимы. Повторы считаются один раз.</li>'+
      '<li>В каждой игре свой счёт. Таймер визуальный. Ведущий запускает его после чтения и объявляет окончание времени. «Отменить ход» возвращает последний завершённый вопрос или финал.</li>'+
      '</ul><button id="close">К игре</button>');
    el('close').onclick = close;
  };
  el('undo').onclick = () => {
    const current = game();
    const previous = current.history.pop();
    if (previous) Object.assign(current,previous);
    save();
    render();
  };
  el('reset').onclick = () => {
    if (!confirm('Сбросить счёт и задания выбранной игры?')) return;
    state.games[state.mode] = fresh(state.names.length);
    save();
    render();
  };
  document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => {
    state.mode = button.dataset.mode;
    save();
    render();
  });
  if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
    el('fullscreen').hidden = false;
    el('fullscreen').onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch { alert('Полноэкранный режим недоступен в этом окне.'); }
    };
    document.addEventListener('fullscreenchange',() => {
      el('fullscreen').textContent = document.fullscreenElement ? 'Выйти из полного экрана' : 'На весь экран';
    });
  }
  render();
}
