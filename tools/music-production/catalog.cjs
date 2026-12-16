'use strict';
const backgrounds=[
 ['quiz','Тёплый очаг',94,62,'major','lute','celesta',[0,4,2,1,4,2,0,1]],
 ['list','Гномы опять что-то варят',108,60,'major','marimba','bassoon',[0,2,1,4,2,5,4,1]],
 ['snowfall','Зимняя магия',76,65,'major','harp','celesta',[4,2,1,0,2,4,5,2]],
 ['estimate','Королевский дурачок',100,62,'major','harpsichord','oboe',[0,2,4,3,2,1,4,2]],
 ['travelers','Барды на минималках',112,67,'major','lute','accordion',[0,1,4,2,5,4,1,2]],
 ['starlight','Кабачок у края вселенной',82,60,'major','vibraphone','pad',[2,4,6,4,1,2,5,4]],
 ['candles','Подозрительно умная жаба',95,62,'minor','pizzicato','clarinet',[0,2,1,3,2,4,1,0]],
 ['final','Бухгалтерия некроманта',80,57,'minor','cello','organ',[0,4,3,2,1,3,4,2]],
 ['intro','Последняя кружка эльфа',72,62,'major','harp','flute',[4,2,0,1,2,5,4,2]],
 ['toast','Тост за сомнительный интеллект',115,60,'major','mandolin','accordion',[0,2,4,5,4,2,1,4]]
].map(([id,title,bpm,root,mode,accompaniment,lead,motif],i)=>({id,title,kind:'background',bpm,root,mode,accompaniment,lead,motif,seed:16122026+i*997,bars:Math.ceil(192*bpm/240/8)*8,prompt:'Original cozy magical tavern instrumental; space for conversation; playful restrained energy; no vocals, artist imitation or borrowed recordings.'}));
const cues=[
 {id:'opening',title:'Старт игры',duration:6.5,voice:'brass',notes:[62,66,69,74,73,74],times:[.1,.65,1.2,2,3.6,4.5]},
 {id:'round-transition',title:'Новый раунд',duration:4,voice:'oboe',notes:[62,66,69,74],times:[.1,.55,1,1.8]},
 {id:'topics',title:'Демонстрация тем',duration:24,voice:'accordion',loop:true},
 {id:'question-timeout',title:'Общий таймер',duration:1.8,voice:'bassoon',notes:[74,66,62],times:[.04,.4,.85]},
 {id:'answer-timeout',title:'Таймер игрока',duration:1,voice:'wood',notes:[78,74],times:[.02,.34]},
 {id:'game-end',title:'Итоги игры',duration:12,voice:'brass',notes:[62,66,69,74,78,76,74],times:[.1,.8,1.5,2.5,4,5.5,7.5]}
].map((c,i)=>({...c,kind:'cue',seed:17122026+i,root:62,mode:'major',bpm:120,prompt:'Original warm playful fantasy tavern UI cue, no voice, no harsh transient.'}));
module.exports={backgrounds,cues,catalog:[...backgrounds,...cues]};
