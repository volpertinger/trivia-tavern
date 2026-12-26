'use strict';
window.TriviaMusicEvents = {
  preferences(saved,catalog) {
    const all=catalog.map(t=>t.id), defaults=catalog.filter(t=>t.defaultEnabled!==false).map(t=>t.id), oldCues=['opening','topics','round-transition'];
    const retiredBackgrounds=new Set(['intro','quiz','estimate','list','final','snowfall','travelers','candles','toast','starlight','cat-jazz','cat-clarinet']);
    // A selection of removed backgrounds becomes the current defaults, not silence.
    // Preserve intentional silence, available tracks, cue choices and mute independently.
    const migrate=ids=>{
      const set=new Set(ids);
      if (ids.some(id=>retiredBackgrounds.has(id)) && !catalog.some(t=>t.kind==='background' && set.has(t.id))) {
        for (const t of catalog) if (t.kind==='background' && t.defaultEnabled!==false) set.add(t.id);
      }
      return set;
    };
    if ([2,3].includes(saved?.version) && Array.isArray(saved.enabled)) {
      const selected=migrate(saved.enabled);
      return {version:3,enabled:all.filter(id=>selected.has(id)),muted:saved.muted===true,launchRoomId:typeof saved.launchRoomId==='string'?saved.launchRoomId:undefined};
    }
    if (!Array.isArray(saved)) return {version:3,enabled:defaults,muted:false};
    if (!saved.length) return {version:3,enabled:[],muted:false};
    const selected=migrate(saved), hasCues=saved.some(id=>oldCues.includes(id));
    return {version:3,muted:false,enabled:all.filter(id=>selected.has(id)||(!hasCues&&oldCues.includes(id))||['question-timeout','answer-timeout','game-end'].includes(id))};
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
