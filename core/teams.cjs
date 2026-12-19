'use strict';

const { randomInt } = require('node:crypto');

// Shuffle once and deal round-robin: every player appears exactly once and
// the difference between the largest and smallest team is at most one.
function distributeTeams(players, count, avatars, colors, draw = randomInt) {
  if (!Number.isInteger(count) || count < 2 || count > players.length) {
    throw new RangeError('Invalid team count');
  }
  const shuffled = players.map(player => player.id);
  for (let index = shuffled.length - 1; index > 0; index--) {
    const other = draw(index + 1);
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  const teams = Array.from({ length: count }, (_, id) => ({
    id, name: `Команда ${id + 1}`, avatarId: avatars[id % avatars.length],
    color: colors[id % colors.length], members: [], captainId: null, configured: false
  }));
  shuffled.forEach((id, index) => teams[index % count].members.push(id));
  for (const team of teams) team.captainId = team.members[draw(team.members.length)];
  return teams;
}

module.exports = { distributeTeams };
