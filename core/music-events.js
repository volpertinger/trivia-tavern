'use strict';
window.TriviaMusicEvents = {
  preferences(saved,catalog) {
    const all=catalog.map(t=>t.id), defaults=catalog.filter(t=>t.defaultEnabled!==false).map(t=>t.id), oldCues=['opening','topics','round-transition'];
    if (saved?.version===3 && Array.isArray(saved.enabled)) return {version:3,enabled:all.filter(id=>saved.enabled.includes(id)),muted:saved.muted===true,launchRoomId:typeof saved.launchRoomId==='string'?saved.launchRoomId:undefined};
    if (saved?.version===2 && Array.isArray(saved.enabled)) {
      const retired=catalog.filter(t=>t.kind==='background' && t.defaultEnabled===false);
      const wasDefault=retired.length>0 && retired.every(t=>saved.enabled.includes(t.id));
      return {version:3,enabled:catalog.filter(t=>wasDefault && t.kind==='background' ? t.defaultEnabled!==false : saved.enabled.includes(t.id)).map(t=>t.id),muted:saved.muted===true};
    }
    if (!Array.isArray(saved)) return {version:3,enabled:defaults,muted:false};
    if (!saved.length) return {version:3,enabled:[],muted:false};
    const hasCues=saved.some(id=>oldCues.includes(id));
    return {version:3,muted:false,enabled:all.filter(id=>saved.includes(id)||(!hasCues&&oldCues.includes(id))||['question-timeout','answer-timeout','game-end'].includes(id))};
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
