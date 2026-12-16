'use strict';
window.TriviaMusicEvents = {
  preferences(saved,catalog) {
    const all=catalog.map(t=>t.id), oldCues=['opening','topics','round-transition'];
    if (saved?.version===2 && Array.isArray(saved.enabled)) return {version:2,enabled:all.filter(id=>saved.enabled.includes(id)),muted:saved.muted===true};
    if (!Array.isArray(saved)) return {version:2,enabled:all,muted:false};
    if (!saved.length) return {version:2,enabled:[],muted:false};
    const hasCues=saved.some(id=>oldCues.includes(id));
    return {version:2,muted:false,enabled:all.filter(id=>saved.includes(id)||(!hasCues&&oldCues.includes(id))||['question-timeout','answer-timeout','game-end'].includes(id))};
  },
  watcher(emit) {
    const observed=new Map(), fired=new Set();
    return {observe(kind,key,remaining) {
      if(!Number.isFinite(remaining)) return;
      const token=kind+':'+key, previous=observed.get(token); observed.set(token,remaining);
      if (remaining<=0 && previous>0 && !fired.has(token)) { fired.add(token); emit(kind,key); }
    },prime(kind,key,remaining){if(Number.isFinite(remaining))observed.set(kind+':'+key,remaining);},clear(){observed.clear();fired.clear();}};
  }
};
