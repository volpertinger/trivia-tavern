'use strict';

function transferView() {
  const root = panel('Проверка, применение и обмен');
  field(root, 'Сохранено', state.revision.id);
  field(root, 'Применено', state.active?.id ?? 'Используется поставляемый банк');
  field(root, 'Экспортировано', state.lastExport?.revision ?? 'Ещё не экспортировано');
  root.append(node('p', 'Применение действует при следующем запуске игрового сервера. Завершите игру и остановите сервер перед применением.'));
  const report = node('div'); report.id = 'transfer-report';
  const errors = error => {
    status(error.status === 409 ? 'Операция не выполнена: остановите игру либо обновите рабочую ревизию и повторите проверку.' : error.message, true);
    if (error.details) detailJson(report, 'Подробности', error.details);
  };
  root.append(append(node('div', null, 'actions'),
    button('Проверить готовность', async () => {
      try {
        const result = await postEditor('/validate', { baseRevision: state.revision.id });
        report.replaceChildren(node('p', result.ready ? 'Готово к применению и публикации.' : 'Есть ошибки готовности.'));
        for (const issue of [...result.issues, ...result.warnings]) {
          const item = node('div', issue.code + ' · ' + (issue.entityId ?? '') + ' · ' + issue.message, 'issue ' + issue.severity);
          const entry = entries().find(e => e.topic.id === issue.entityId || e.cards.some(w => w.card.id === issue.entityId));
          if (entry) item.append(button('Перейти', () => showQuestion(entry.topic.id, issue.entityId)));
          report.append(item);
        }
      } catch (error) { errors(error); }
    }),
    button('Применить к следующей игре', async () => {
      if (!window.confirm('Применить сохранённую ревизию к следующему запуску игры?')) return;
      try { await postEditor('/apply', { baseRevision: state.revision.id }); await refresh(); status('Ревизия применена. Запустите игровой сервер заново.'); }
      catch (error) { errors(error); }
    })));
  root.append(node('h3', 'Экспорт'));
  const mode = editorControl(root, 'export-mode', 'Режим', 'draft', { choices: [['draft', 'Черновик'], ['publishable', 'Готово к публикации']] });
  const allLabel = node('label', 'Включить все используемые медиа (самодостаточный пакет)');
  const all = node('input'); all.type = 'checkbox'; all.id = 'export-all-media'; allLabel.prepend(all); root.append(allLabel);
  root.append(button('Создать экспорт', async () => {
    try {
      const result = await postEditor('/export', { baseRevision: state.revision.id, mode: mode.value, selfContained: all.checked });
      const link = node('a', 'Скачать пакет JSON'); link.href = result.download; link.download = 'question-studio-' + result.id + '.json';
      report.replaceChildren(node('p', 'Экспорт сохранён: ' + result.id), link);
      detailJson(report, 'Manifest и зависимости от baseline', result.manifest);
      status('Экспорт создан. Пакет содержит JSON, медиа, manifest и инструкцию проверки.');
    } catch (error) { errors(error); }
  }));
  root.append(node('h3', 'Импорт'));
  root.append(node('p', 'Выберите экспорт Studio или отдельные JSON-файлы. Для отдельных файлов укажите путь в репозитории. Сначала просмотрите изменения и разрешите конфликты.'));
  const picker = node('input'); picker.type = 'file'; picker.multiple = true; picker.accept = '.json,.png,.jpg,.jpeg,.webp'; picker.id = 'import-files'; picker.setAttribute('aria-label', 'Файлы импорта');
  const fileList = node('div'), importReport = node('div');
  let selected = [], packet, choices = {}, plan, rebase = false;
  picker.addEventListener('change', async () => {
    selected = []; packet = null; plan = null; choices = {}; rebase = false; fileList.replaceChildren(); importReport.replaceChildren();
    try {
      if ([...picker.files].reduce((n, f) => n + f.size, 0) > 64 * 1024 * 1024) throw new Error('Файлы превышают 64 MiB.');
      for (const file of picker.files) {
        if (!/\.json$/i.test(file.name)) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = ''; for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
          const control = editorControl(fileList, 'import-path-' + selected.length, file.name + ' — путь', 'question-bank/media/questions/' + file.name);
          selected.push({ text: { encoding: 'base64', data: btoa(binary) }, control }); continue;
        }
        const text = await file.text();
        if (picker.files.length === 1) { const value = JSON.parse(text); if (value.manifest && value.files) { packet = value; fileList.append(node('p', 'Пакет: ' + file.name)); return; } }
        const suggested = file.name === 'sets.json' ? 'games/polnoch/questions/sets.json' : ['bank.json', 'additional-questions.json', 'editor-metadata.json'].includes(file.name) ? 'question-bank/' + file.name : 'question-bank/drafts/' + file.name;
        const control = editorControl(fileList, 'import-path-' + selected.length, file.name + ' — путь', suggested);
        selected.push({ text, control });
      }
    } catch (error) { status('Не удалось прочитать импорт: ' + error.message, true); }
  });
  const body = () => ({ baseRevision: state.revision.id, package: packet ?? { files: Object.fromEntries(selected.map(({ text, control }) => [control.value, text])) }, choices, rebase });
  const preview = async () => {
    try {
      const input = body();
      if (!packet && new Set(selected.map(x => x.control.value)).size !== selected.length) throw new Error('Пути файлов не должны повторяться.');
      plan = await postEditor('/import/preview', input);
      importReport.replaceChildren(); detailJson(importReport, 'Изменения', plan.diff);
      for (const conflict of plan.conflicts) {
        const item = node('div', null, 'entity');
        detailJson(item, conflict.path, conflict);
        for (const [value, label] of [['local', 'Оставить локальное'], ['incoming', 'Взять входящее']]) item.append(button(label, async () => { choices[conflict.path] = value; await preview(); }));
        importReport.append(item);
      }
      if (plan.issues.some(i => i.severity === 'error')) detailJson(importReport, 'Замечания проверки', plan.issues.filter(i => i.severity === 'error'));
      importReport.append(button('Подтвердить импорт', async () => {
        if (!window.confirm('Создать рабочую ревизию с выбранными изменениями?')) return;
        try { await postEditor('/import/commit', { ...input, planHash: plan.planHash }); await refresh(); status('Импорт сохранён в рабочую ревизию. Применение к игре выполняется отдельно.'); }
        catch (error) { errors(error); }
      }, { disabled: !plan.canCommit }));
    } catch (error) { plan = null; errors(error); }
  };
  root.append(picker, fileList, button('Предпросмотр импорта', preview),
    button('Согласовать с поставляемой версией', async () => { rebase = true; choices = {}; await preview(); }), importReport, report);
}
