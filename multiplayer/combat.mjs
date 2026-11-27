export const W = 720, H = 360, STEP = 1 / 30, ROUND = 100;
export const MAX_HP = 100;
const BEAM_TURN_PER_TICK = .09;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const idle = () => ({ x: 0, y: 0, fire: false, power: false });
export function newRound(round = 1, wins = [0, 0], serial = 1, pick = 'cat') {
  return {
    round, wins, serial, maxHp: MAX_HP, pick, obstacles: [], tick: 0, phase: 'countdown', countdown: 90,
    winner: null, seconds: ROUND, shots: [], drops: [],
    fighters: [188, 532].map(x => ({ x, y: 235, hp: MAX_HP, energy: 0, inv: 0, cool: 0,
      knockX: 0, knockY: 0, moving: false, attack: 0, hurt: 0 }))
  };
}

export function advance(game, inputs, pick = game.pick ?? 'cat') {
  if (!game.maxHp) {
    game.maxHp = MAX_HP;
    game.pick = pick;
    for (const p of game.fighters) p.hp *= MAX_HP / 5;
  }
  if (game.phase === 'countdown') {
    if (--game.countdown === 0) game.phase = 'fight';
    return game;
  }
  if (game.phase === 'between') {
    return --game.countdown === 0 ? newRound(game.round + 1, game.wins, game.serial + 1, pick) : game;
  }
  if (game.phase !== 'fight') return game;
  game.tick++;
  game.seconds = Math.max(0, ROUND - game.tick * STEP);
  game.obstacles = [0, 1].map(i => ({
    x: ((game.tick * .58 + 370 * i) % 780) - 30,
    y: i ? 284 : 207, r: 16
  }));
  const previous = game.fighters.map(p => ({ x: p.x, y: p.y }));
  game.fighters.forEach((p, i) => {
    const input = inputs[i];
    const magnitude = Math.hypot(input.x, input.y) || 1;
    const monkey = i === (pick === 'monkey' ? 0 : 1);
    p.boost = Math.max(0, (p.boost ?? 0) - 1);
    p.charge = Math.max(0, (p.charge ?? 0) - 1);
    const boost = p.boost > 0;
    const charging = p.charge > 0;
    p.moving = Boolean(input.x || input.y);
    const speed = boost ? 1.35 : charging ? .55 : 1;
    p.x = clamp(p.x + input.x / magnitude * 228 * STEP * speed + p.knockX, 48, W - 48);
    p.y = clamp(p.y + input.y / magnitude * 166 * STEP * speed + p.knockY, 182, H - 28);
    for (const obstacle of game.obstacles) {
      const from = distance(previous[i], obstacle);
      const to = distance(p, obstacle);
      if (to < obstacle.r + 13 && to < from) {
        p.x = previous[i].x;
        p.y = previous[i].y;
      }
    }
    p.knockX *= .75;
    p.knockY *= .75;
    p.inv = Math.max(0, p.inv - 1);
    p.cool = Math.max(0, p.cool - 1);
    if (!boost && !charging) p.energy = Math.min(100, p.energy + .16);
    const beam = p.charge === 0 && p.beamPending;
    if (charging) return;
    if (!beam && input.power && p.energy >= 100 && !boost) {
      p.energy = 0;
      p.specialUsed = (p.specialUsed ?? 0) + 1;
      if (monkey) p.boost = 450;
      else {
        p.charge = 20;
        p.beamPending = true;
      }
      return;
    }
    if (!beam && (p.cool || !input.fire)) return;
    p.beamPending = false;
    p.cool = beam ? 36 : boost ? 18 : 27;
    p.attack++;
    p.firedBeam = Boolean(beam);
    const target = previous[1 - i];
    const angle = distance(p, target) < .01 ? (i ? Math.PI : 0) : Math.atan2(target.y - p.y, target.x - p.x);
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const velocity = beam ? 24 : boost ? 16 : 13;
    game.shots.push({ x: p.x + dx * 16, y: p.y + dy * 16, vx: dx * velocity, vy: dy * velocity,
      owner: i, id: i + '-' + p.attack, life: beam ? 32 : 44, special: Boolean(beam) });
  });

  // Evaluate both sides in the same tick, including simultaneous knockouts.
  game.shots = game.shots.filter(shot => {
    const target = game.fighters[1 - shot.owner];
    if (shot.special) {
      const heading = Math.atan2(shot.vy, shot.vx);
      const aim = Math.atan2(target.y - shot.y, target.x - shot.x);
      const delta = aim - heading;
      const shortestTurn = Math.atan2(Math.sin(delta), Math.cos(delta));
      const angle = heading + clamp(shortestTurn, -BEAM_TURN_PER_TICK, BEAM_TURN_PER_TICK);
      const speed = Math.hypot(shot.vx, shot.vy);
      shot.vx = Math.cos(angle) * speed;
      shot.vy = Math.sin(angle) * speed;
    }
    shot.x += shot.vx;
    shot.y += shot.vy;
    if (!shot.special && game.obstacles.some(o => distance(shot, o) < o.r)) return false;
    if (distance(shot, target) < (shot.special ? 34 : 21) && !target.inv) {
      target.damage = Math.min(target.hp, shot.special ? 30 : 8);
      target.hp -= target.damage;
      target.hurt++;
      target.inv = 13;
      target.knockX = shot.vx * (shot.special ? .7 : .65);
      target.knockY = shot.vy * (shot.special ? .7 : .65);
      const attacker = game.fighters[shot.owner];
      if (!attacker.boost) attacker.energy = Math.min(100, attacker.energy + (shot.special ? 0 : 9));
      if (!target.boost) target.energy = Math.min(100, target.energy + 6);
      return false;
    }
    return --shot.life > 0 && shot.x > 0 && shot.x < W && shot.y > 0 && shot.y < H;
  });

  if (game.tick % 240 === 0) {
    const heal = game.tick % 480 === 0;
    game.drops.push({ x: W / 2, y: 200 + Math.random() * 105, life: 210, heal });
  }
  game.drops = game.drops.filter(drop => {
    const distances = game.fighters.map(p => drop.heal && (p.hp === 0 || p.hp === MAX_HP) ? Infinity : distance(p, drop));
    const closest = Math.min(...distances);
    if (closest >= 25 || distances[0] === distances[1]) return --drop.life > 0;
    const p = game.fighters[distances.indexOf(closest)];
    if (drop.heal) p.hp = Math.min(MAX_HP, p.hp + 8);
    else if (!p.boost) p.energy = Math.min(100, p.energy + 25);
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
