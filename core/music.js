'use strict';
window.quizMusic = (() => {
  const catalog = window.quizMusicCatalog || [];
  const byId = new Map(catalog.map(track => [track.id, track]));
  const backgroundIds = catalog.filter(track => track.kind === 'background').map(track => track.id);
  const cueIds = catalog.filter(track => track.kind === 'cue').map(track => track.id);
  const musicUrl = file => location.protocol === 'file:' ? '../../core/assets/music/' + file : '/core/assets/music/' + file;
  let enabled = new Set(catalog.filter(track => track.defaultEnabled !== false).map(track => track.id));
  let queue = backgroundIds.filter(id => enabled.has(id)), index = 0, background, cue, active = false, endedGame = false;
  let session = false, reportedSession = false;
  let generation = 0, cueGeneration = 0, volume = 1, answering = false, title = '', listener, transitioning = false;
  const seen = new Set();
  const priorities = { 'game-end': 3, opening: 2, 'round-transition': 2, topics: 2, 'question-timeout': 1, 'answer-timeout': 1 };
  function report(value) { if (title === value && reportedSession === session) return; title = value; reportedSession = session; listener?.(value); }
  function ramp(item,target) {
    const ticket = item.ramp = (item.ramp || 0) + 1;
    if (!item.started || !window.requestAnimationFrame || !target) { item.audio.volume = target; return; }
    const from = item.audio.volume, started = Date.now();
    function step() {
      if (item.ramp !== ticket) return;
      const ratio = Math.min(1,(Date.now()-started)/160);
      item.audio.volume = from + (target-from)*ratio;
      if (ratio < 1) window.requestAnimationFrame(step);
    }
    window.requestAnimationFrame(step);
  }
  function updateVolume() {
    if (background) ramp(background,volume * (answering || cue && !transitioning ? .35 : 1));
    if (cue) ramp(cue,volume);
  }
  function dispose(item) { if (!item) return; item.ramp = (item.ramp || 0) + 1; item.audio.onended = item.audio.onerror = null; item.audio.pause(); }
  function cancelCue() { cueGeneration++; dispose(cue); cue = undefined; transitioning = false; updateVolume(); }
  function stop() { generation++; active = false; session = false; cancelCue(); dispose(background); background = undefined; report(''); }
  // User pause preserves the current background item and its playback position.
  function pause() { generation++; active = false; session = false; cancelCue(); background?.audio.pause(); report(''); }
  function make(id) { const audio = new window.Audio(musicUrl(byId.get(id).file)); audio.preload = 'metadata'; audio.loop = !!byId.get(id).loop; return {id,audio}; }
  async function startBackground(failed = new Set()) {
    if (typeof window.Audio !== 'function') { active = false; session = false; report(''); return false; }
    if (!active || endedGame || transitioning || !queue.length || typeof window.Audio !== 'function') return false;
    const request = generation;
    if (!background || background.id !== queue[index]) { dispose(background); background = make(queue[index]); }
    const item = background;
    item.audio.onended = () => {
      if (request !== generation || item !== background || !active || endedGame || transitioning) return;
      dispose(background); background = undefined; index = (index + 1) % queue.length; startBackground();
    };
    item.audio.onerror = () => {
      if (item !== background || request !== generation || !active) return;
      failed.add(item.id); dispose(item); background = undefined;
      if (failed.size >= queue.length) {
        active = false;
        if (!cue && !cueIds.some(id => enabled.has(id))) session = false;
        report(cue ? byId.get(cue.id).title : '');
        return;
      }
      index = (index + 1) % queue.length; startBackground(failed);
    };
    updateVolume();
    try { await item.audio.play(); }
    catch (error) {
      if (request !== generation || item !== background) return false;
      if (error?.name === 'NotAllowedError') { active = false; session = false; dispose(item); background = undefined; report(''); return false; }
      item.audio.onerror?.(); return false;
    }
    if (request !== generation || item !== background || !active || endedGame || transitioning) { if (item !== background || !active || endedGame || transitioning) item.audio.pause(); return false; }
    item.started = true;
    if (!cue) report(byId.get(item.id).title);
    return true;
  }
  function resumeBackground() {
    if (!queue.length) { active = false; report(cue ? byId.get(cue.id).title : ''); return false; }
    if (!active || endedGame) { if (!cue) report(''); return false; }
    if (background && !transitioning) report(byId.get(background.id).title);
    return startBackground();
  }
  async function playCue(id, key) {
    if (!byId.has(id) || !cueIds.includes(id) || endedGame) return false;
    if (key !== undefined) { const token = id + ':' + key; if (seen.has(token)) return false; seen.add(token); if (seen.size > 256) seen.delete(seen.values().next().value); }
    const isTransition = ['opening','round-transition','topics'].includes(id), isEnd = id === 'game-end';
    if (cue && priorities[cue.id] > priorities[id]) return false;
    if (cue?.id === id && isTransition) return true;
    if (isEnd) { endedGame = true; active = false; session = false; generation++; dispose(background); background = undefined; }
    cancelCue(); transitioning = isTransition;
    if (isTransition) { active = true; generation++; background?.audio.pause(); }
    if (!enabled.has(id)) {
      if (isTransition && id !== 'topics') return playCue('topics');
      transitioning = false; if (isEnd) { report(''); return false; } return resumeBackground();
    }
    if (!isTransition && !isEnd && !session) return false;
    if (typeof window.Audio !== 'function') { transitioning = false; active = false; session = false; report(''); return false; }
    const request = ++cueGeneration, item = make(id); cue = item; updateVolume(); report(byId.get(id).title);
    function finished(failed = false) {
      if (request !== cueGeneration || cue !== item) return;
      dispose(item); cue = undefined; transitioning = false; updateVolume();
      if (isEnd) { report(''); return; }
      if (isTransition && id !== 'topics') { playCue('topics'); return; }
      if (failed && id === 'topics') { active = false; report(''); return; }
      resumeBackground();
    }
    item.audio.onended = () => finished(); item.audio.onerror = () => finished(true);
    try { await item.audio.play(); }
    catch (error) {
      if (request !== cueGeneration || cue !== item) return false;
      if (error?.name === 'NotAllowedError') { cancelCue(); active = false; session = false; report(''); return false; }
      finished(true); return false;
    }
    if (request !== cueGeneration || cue !== item) { item.audio.pause(); return false; }
    item.started = true;
    return true;
  }
  function play(mode) {
    if (endedGame) return Promise.resolve(false);
    if (!enabled.size) { session = false; report(''); return Promise.resolve(false); }
    session = true;
    if (cueIds.includes(mode)) return playCue(mode);
    if (endedGame) return Promise.resolve(false);
    cancelCue();
    if (!queue.length) { active = false; report(''); return Promise.resolve(false); }
    active = true; return startBackground();
  }
  function setPlaylist(ids) {
    enabled = new Set(catalog.filter(track => Array.isArray(ids) && ids.includes(track.id)).map(track => track.id));
    const currentId = background?.id; queue = backgroundIds.filter(id => enabled.has(id)); index = Math.max(0, queue.indexOf(currentId));
    if (!enabled.size) { stop(); return; }
    if (background && !enabled.has(background.id)) { generation++; dispose(background); background = undefined; }
    if (cue && !enabled.has(cue.id)) { const wasTransition = transitioning; cancelCue(); if (wasTransition && enabled.has('topics')) { playCue('topics'); return; } }
    if (!queue.length) { dispose(background); background = undefined; if (!cue) { active = false; report(''); } return; }
    if (active && !transitioning) resumeBackground();
    else if (!cue && !active) report('');
  }
  function skip() {
    if (endedGame) { cancelCue(); report(''); return; }
    if (cue) { const id = cue.id, transition = transitioning; cancelCue(); if (transition && id !== 'topics') { playCue('topics'); return; } resumeBackground(); return; }
    if (!active || !queue.length) return;
    generation++; dispose(background); background = undefined; index = (index + 1) % queue.length; startBackground();
  }
  function setVolume(value) { if (!Number.isFinite(value)) return; volume = Math.max(0,Math.min(1,value)); updateVolume(); }
  function setAnswering(value) { answering = !!value; updateVolume(); }
  function cancelEvents() { const wasTransition = transitioning; cancelCue(); if (wasTransition && active && !endedGame) resumeBackground(); else report(background && active && !endedGame ? byId.get(background.id).title : ''); }
  function newGame() { stop(); index = 0; endedGame = false; seen.clear(); }
  return {catalog,play,pause,stop,skip,setPlaylist,setVolume,setAnswering,cue:playCue,cancelEvents,newGame,
    set onChange(value) {listener=value;},get enabled() {return session;},get playing() {return active || !!cue;} };
})();
