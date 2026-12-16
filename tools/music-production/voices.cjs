'use strict';
// These are procedural timbres, not sampled or physically accurate instruments.
const voices = {
 lute: {partials:[1,.44,.22,.12,.07],attack:.012,decay:4.5,release:.12},
 bass: {partials:[1,.24,.08],attack:.025,decay:2.7,release:.16},
 bassoon: {partials:[1,.15,.5,.12,.21,.06,.08],attack:.06,decay:.55,release:.16,vibrato:.0015},
 marimba: {partials:[1,.06,.13,.02],attack:.008,decay:7,release:.09},
 celesta: {partials:[1,.12,.32,.04,.12],attack:.012,decay:2.9,release:.2},
 harp: {partials:[1,.4,.18,.06],attack:.016,decay:3.3,release:.18},
 harpsichord: {partials:[1,.6,.36,.24,.14,.1],attack:.008,decay:5,release:.09},
 oboe: {partials:[1,.4,.65,.2,.28,.12],attack:.07,decay:.65,release:.15,vibrato:.002},
 pizzicato: {partials:[1,.38,.21,.1],attack:.014,decay:6,release:.12},
 accordion: {partials:[1,.45,.3,.2,.12],attack:.07,decay:.4,release:.16,vibrato:.0025},
 flute: {partials:[1,.12,.035],attack:.09,decay:.45,release:.18,vibrato:.002},
 pad: {partials:[1,.18,.06],attack:.4,decay:.15,release:.5,vibrato:.001},
 vibraphone: {partials:[1,.02,.18,.02],attack:.02,decay:1.8,release:.25,vibrato:.001},
 clarinet: {partials:[1,.04,.42,.02,.17,.01,.06],attack:.06,decay:.6,release:.15},
 organ: {partials:[1,.38,.24,.14,.06],attack:.1,decay:.1,release:.22},
 cello: {partials:[1,.42,.22,.15,.1],attack:.13,decay:.45,release:.25,vibrato:.002},
 mandolin: {partials:[1,.55,.25,.14,.08],attack:.01,decay:6,release:.1},
 wood: {partials:[1,.3,.12],attack:.004,decay:24,release:.035},
 brass: {partials:[1,.48,.24,.12],attack:.07,decay:.7,release:.18}
};
module.exports=voices;
