'use strict';

{
  const { id: packId, revision, title: packTitle, titleHighlight, quiz, estimates, lists, finalClue, scoring = {} } = gameContent;
  const key = `party-games:${packId}:v${revision}`;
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
  const fresh = () => ({scores:[0,0], played:[], final:false, history:[]});
  const initial = () => ({mode:'quiz',names:['Команда 1','Команда 2'],games:{quiz:fresh(),estimate:fresh(),list:fresh()}});
  let state = initial();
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

  const team = index => escapeText(state.names[index].trim() || 'Команда ' + (index + 1));
  const save = () => { try { localStorage.setItem(key,JSON.stringify(state)); } catch {} };

  function render() {
    const current = game();
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed',button.dataset.mode === state.mode));
    el('scores').innerHTML = current.scores.map((score,index) => '<div class="team"><input aria-label="Название команды '+(index+1)+'" maxlength="28" value="'+escapeText(state.names[index])+'"><output>'+score+'</output></div>').join('');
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
    el('game').innerHTML = '<div class="panel"><h2>'+(numeric?'Ближе к числу':'Всё по списку')+'</h2><p>'+(numeric?'Обе команды записывают свои оценки. Побеждает та, чей ответ ближе к правильному числу.':'Обе команды письменно угадывают слова из списка ведущего. За каждое совпадение — очко.')+'</p><button class="primary" id="next">'+(index<total?'Открыть задание':'Итоги')+'</button></div>';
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

  function openQuiz(id) {
    const card = cards[id];
    if (card.special?.type === 'cat') {
      const label = 'Кот в мешке · ' + card.price;
      open(heading(label) + '<p>Какая команда выбрала плитку? Вопрос достанется её соперникам.</p>' +
        '<div class="row">' + [0, 1].map(index => '<button data-chooser="' + index + '">' + team(index) + '</button>').join('') +
        '<button id="close">Назад</button></div>');
      body.querySelectorAll('[data-chooser]').forEach(button => {
        button.onclick = () => openRegular(card, 1 - Number(button.dataset.chooser));
      });
      el('close').onclick = close;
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
    const eligible = recipient === null ? [0, 1] : [recipient];
    const recipientNotice = recipient === null ? '' : '<p>Отвечает ' + team(recipient) + '.</p>';
    open(heading(label) + recipientNotice + questionMarkup(card.question) + '<div id="answer" hidden>' +
      answerMarkup(card.answer) + '<fieldset class="row"><legend>Кому начислить очки</legend>' +
      eligible.map(index => '<label><input type="radio" name="winner" value="' + index + '"> ' + team(index) + ' (+' + card.price + ')</label>').join('') +
      '<label><input type="radio" name="winner" value="-1" checked> Никому</label></fieldset>' +
      actions('Завершить вопрос') + '</div><button id="leave-question">Назад</button>');
    timing(20, 'answer');
    el('commit').onclick = () => {
      const winner = Number(body.querySelector('[name="winner"]:checked').value);
      commit([0, 1].map(index => index === winner ? card.price : 0), card.id);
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
      maxima.map((max, index) => '<label>' + team(index) + ' (0–' + max + ') <input aria-label="Ставка команды ' +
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
    collectStakes(label, 'Команды записывают ставки тайно. Ноль означает пас. Отвечает команда с большей ставкой.', auctionRules, stakes => {
      if (stakes.every(stake => stake === 0)) {
        openRegular(card);
        return;
      }
      if (stakes[0] === stakes[1]) {
        el('stake-note').textContent = 'Ставки равны. Попросите команды изменить ставки или спасовать.';
        return;
      }
      openStakeQuestion(label, card.question, card.answer, stakes[0] > stakes[1] ? [0] : [1], stakes, auctionRules, card.id);
    });
  }

  function openFinal() {
    const label = 'Финал · ' + escapeText(finalClue[0]);
    collectStakes(label, 'Команды записывают ставки тайно. Соберите их, внесите в поля и откройте вопрос.', finalRules, stakes => {
      openStakeQuestion(label, finalClue[1], finalClue[2], [0, 1], stakes, finalRules, null);
    });
  }

  function openStakeQuestion(label, question, answer, participants, stakes, rules, cardId) {
    const final = cardId === null;
    const prompt = participants.length === 1
      ? 'Отвечает ' + team(participants[0]) + '. Ставка — ' + stakes[participants[0]] + '.'
      : 'Обе команды записывают свои ответы до сигнала.';
    open(heading(label) + '<p>' + prompt + '</p>' + questionMarkup(question) +
      '<div id="answer" hidden>' + answerMarkup(answer) + '<p>Отметьте верные ответы.</p><div class="row">' +
      participants.map(index => '<label><input type="checkbox" id="right-' + index + '"> ' +
        team(index) + ' (' + stakes[index] + ')</label>').join('') +
      '</div><button class="primary" id="commit">' + (final ? 'Подвести итоги' : 'Записать результат') + '</button></div>');
    dialog.oncancel = event => event.preventDefault();
    timing(final ? 30 : 20, 'answer');
    el('commit').onclick = () => {
      const deltas = [0, 0];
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
    open(heading('Ближе к числу')+'<div class="question">'+escapeText(clue)+'</div><p>Когда обе команды запишут ответ, введите два числа.</p><form id="guesses" class="stake">'+
      [0,1].map(index => '<label>'+team(index)+' <input aria-label="Ответ команды '+(index+1)+'" name="guess'+index+'" type="number" required min="0" max="999999999" step="1"></label>').join('')+
      '<div class="row"><button class="primary">Сравнить ответы</button><button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('guesses').onsubmit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const distances = [0,1].map(index => Math.abs(Number(data.get('guess'+index))-answer));
      const points = distances.map(distance => Number(distance===Math.min(...distances)));
      open(heading('Ближе к числу')+'<div class="question">'+answer.toLocaleString('ru-RU')+'</div><div class="answer">'+escapeText(explanation)+'</div><p>'+points.map((point,index) => team(index)+' · +'+point+' (разница '+distances[index].toLocaleString('ru-RU')+')').join(' / ')+'</p>'+actions('Записать результат'));
      el('commit').onclick = () => commit(points,index);
      el('close').onclick = close;
    };
  }

  function openList(index) {
    const [clue,words] = lists[index];
    open(heading('Всё по списку')+'<div class="question">'+escapeText(clue)+'</div><p>Запишите до шести вариантов. После сигнала обменяйтесь листками.</p>'+timerMarkup()+
      '<div id="answer" hidden>'+[0,1].map(index => '<section><p class="tag">'+team(index)+'</p><div class="checklist">'+words.map(word => '<label><input type="checkbox" data-team="'+index+'"> '+escapeText(word)+'</label>').join('')+'</div></section>').join('')+actions('Записать результат')+'</div>');
    timing(35,'answer');
    el('commit').onclick = () => commit([0,1].map(index => body.querySelectorAll('[data-team="'+index+'"]:checked').length),index);
    el('close').onclick = close;
  }

  function showResults() {
    const [first,second] = game().scores;
    const title = first===second ? 'Ничья!' : 'Победа — '+team(first>second?0:1);
    open(heading(title)+'<div class="answer">'+team(0)+' · '+first+'<br>'+team(1)+' · '+second+'</div><button id="close">Закрыть</button>');
    el('close').onclick = close;
  }

  el('rules').onclick = () => {
    open(heading('Как играть')+'<ul class="rules">'+
      '<li>Разделитесь на две команды и выберите ведущего. Названия команд редактируются прямо на табло.</li>'+
      '<li><b>Викторина.</b> Команды по очереди выбирают клетку. После чтения вопроса любой игрок может подать условный сигнал, например поднять руку. Ведущий даёт слово первой команде. За правильный ответ начислите стоимость вопроса, за неверный ответ или пропуск начислите 0. После ошибки соперники получают одну попытку. Все ответы открытые. Покажите ответ после попыток, затем завершите вопрос.</li>'+
      '<li><b>Кот в мешке.</b> Команда, открывшая плитку, передаёт вопрос соперникам. Только они могут ответить и заработать цену плитки.</li>'+
      '<li><b>Аукцион.</b> Команды делают тайные ставки до открытия вопроса. Отвечает команда с большей ставкой. При равных положительных ставках повторите торги. Если обе команды пасуют, разыграйте плитку как обычный вопрос.</li>'+
      '<li><b>Финал.</b> Откройте его в любой момент. Сначала команды тайно записывают ставки, затем обе письменно отвечают на вопрос.</li>'+
      '<li><b>Ставки.</b> Ставка ограничена текущим счётом и лимитом режима. За верный ответ прибавляется ставка. За ошибку или пропуск ставка списывается только там, где это включено в настройках набора.</li>'+
      '<li><b>Ближе к числу.</b> Команды пишут по одному целому неотрицательному числу. Ближайший ответ приносит одно очко. При одинаковой разнице очко получают обе команды.</li>'+
      '<li><b>Всё по списку.</b> Команды записывают до шести слов за 35 секунд. Ведущий открывает список и отмечает совпадения, включая однозначные синонимы. Повторы считаются один раз.</li>'+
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
    state.games[state.mode] = fresh();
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
