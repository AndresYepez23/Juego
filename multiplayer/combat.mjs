export const W = 720, H = 360, STEP = 1 / 30, ROUND = 60;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const idle = () => ({ x: 0, y: 0, fire: false, power: false });
export function newRound(round = 1, wins = [0, 0], serial = 1) {
  return {
    round, wins, serial, tick: 0, phase: 'countdown', countdown: 90,
    winner: null, seconds: ROUND, shots: [], drops: [],
    fighters: [188, 532].map(x => ({ x, y: 235, hp: 5, energy: 0, inv: 0, cool: 0,
      knockX: 0, knockY: 0, moving: false, attack: 0, hurt: 0 }))
  };
}

export function advance(game, inputs) {
  if (game.phase === 'countdown') {
    if (--game.countdown === 0) game.phase = 'fight';
    return game;
  }
  if (game.phase === 'between') {
    return --game.countdown === 0 ? newRound(game.round + 1, game.wins, game.serial + 1) : game;
  }
  if (game.phase !== 'fight') return game;
  game.tick++;
  game.seconds = Math.max(0, ROUND - game.tick * STEP);
  const previous = game.fighters.map(p => ({ x: p.x, y: p.y }));
  game.fighters.forEach((p, i) => {
    const input = inputs[i];
    const magnitude = Math.hypot(input.x, input.y) || 1;
    p.moving = Boolean(input.x || input.y);
    p.x = clamp(p.x + input.x / magnitude * 228 * STEP + p.knockX, 48, W - 48);
    p.y = clamp(p.y + input.y / magnitude * 166 * STEP + p.knockY, 182, H - 28);
    p.knockX *= .75;
    p.knockY *= .75;
    p.inv = Math.max(0, p.inv - 1);
    p.cool = Math.max(0, p.cool - 1);
    p.energy = Math.min(100, p.energy + .21);
    const special = input.power && p.energy >= 100;
    if (p.cool || (!special && !input.fire)) return;
    if (special) p.energy = 0;
    p.cool = special ? 44 : 27;
    p.attack++;
    const target = previous[1 - i];
    const angle = distance(p, target) < .01 ? (i ? Math.PI : 0) : Math.atan2(target.y - p.y, target.x - p.x);
    const dx = Math.cos(angle), dy = Math.sin(angle);
    game.shots.push({ x: p.x + dx * 16, y: p.y + dy * 16, vx: dx * 13, vy: dy * 13,
      owner: i, id: i + '-' + p.attack, life: special ? 50 : 34, special });
  });

  // Evaluate both sides in the same tick, including simultaneous knockouts.
  game.shots = game.shots.filter(shot => {
    shot.x += shot.vx;
    shot.y += shot.vy;
    const target = game.fighters[1 - shot.owner];
    if (distance(shot, target) < (shot.special ? 40 : 24) && !target.inv) {
      target.hp = Math.max(0, target.hp - (shot.special ? 2 : 1));
      target.hurt++;
      target.inv = 23;
      target.knockX = shot.vx * (shot.special ? 1.5 : 1);
      target.knockY = shot.vy * (shot.special ? 1.5 : 1);
      const attacker = game.fighters[shot.owner];
      attacker.energy = Math.min(100, attacker.energy + (shot.special ? 0 : 15));
      target.energy = Math.min(100, target.energy + 11);
      return false;
    }
    return --shot.life > 0 && shot.x > 0 && shot.x < W && shot.y > 0 && shot.y < H;
  });

  if (game.tick % 240 === 0) {
    const heal = game.tick % 480 === 0;
    game.drops.push({ x: W / 2, y: 200 + Math.random() * 105, life: 210, heal });
  }
  game.drops = game.drops.filter(drop => {
    const distances = game.fighters.map(p => drop.heal && (p.hp === 0 || p.hp === 5) ? Infinity : distance(p, drop));
    const closest = Math.min(...distances);
    if (closest >= 25 || distances[0] === distances[1]) return --drop.life > 0;
    const p = game.fighters[distances.indexOf(closest)];
    if (drop.heal) p.hp++;
    else p.energy = Math.min(100, p.energy + 25);
    return false;
  });

  const [a, b] = game.fighters;
  if (!a.hp || !b.hp || !game.seconds) {
    game.winner = a.hp === b.hp ? null : Number(b.hp > a.hp);
    if (game.winner !== null) game.wins[game.winner]++;
    const decisive = game.wins.includes(2) || game.round === 3;
    if (decisive) game.winner = game.wins[0] === game.wins[1] ? null : Number(game.wins[1] > game.wins[0]);
    game.phase = decisive ? 'result' : 'between';
    game.countdown = 75;
  }
  return game;
}
