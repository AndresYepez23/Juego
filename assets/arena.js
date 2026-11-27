const $ = id => document.getElementById(id);
const canvas = $('arena');
const ctx = canvas.getContext('2d');
const stage = canvas.parentElement;
const characters = {
  cat: { name: 'Gatita', image: new Image(), src: 'assets/gatita.svg', color: '#ff76cc' },
  monkey: { name: 'Miquito', image: new Image(), src: 'assets/miquito.svg', color: '#64cfff' }
};
for (const c of Object.values(characters)) c.image.src = c.src;
const defaultRoster = ['cat', 'monkey'];
const W = 720, H = 360;
const protocol = 'juego.v1';
const codePattern = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const invitation = new URL(location.href).searchParams.get('sala')?.toUpperCase();
const seatRows = [0, 1].map(i => {
  const row = document.createElement('div');
  row.className = 'seat';
  const title = document.createElement('b'), label = document.createElement('span');
  row.append(title, label);
  $('seats').append(row);
  return { row, title, label, i };
});
const hud = [0, 1].map(i => {
  const el = $('p' + i);
  return {
    portrait: el.querySelector('img'), name: el.querySelector('strong'), health: el.querySelector('progress'), hp: el.querySelector('.hp-count'),
    special: $('energy' + i).previousElementSibling,
    wins: el.querySelector('.wins'), dots: el.querySelectorAll('.wins i'), energy: $('energy' + i)
  };
});
const poses = [0, 1].map(() => ({ attack: -1000, hurt: -1000 }));
let socket, room, seat = null, packet, previous, packetAt = 0, reconnect, reconnectAt = 0, audio;
let muted = false, busy = false, sentAt = 0, lastInput = '', fightCallout = 0, copying = false;
const heldKeys = new Map(), pointers = new Map(), pulses = new Map();
const keyMap = new Map(Object.entries({
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right', Space: 'fire', KeyE: 'power'
}));

function roster() {
  const pick = packet?.pick;
  return pick ? [pick, pick === 'cat' ? 'monkey' : 'cat'] : defaultRoster;
}

function sound(frequency, duration, end = 65, type = 'triangle') {
  if (muted || audio?.state !== 'running') return;
  const t = audio.currentTime;
  const oscillator = audio.createOscillator();
  const volume = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, t);
  oscillator.frequency.exponentialRampToValueAtTime(end, t + duration);
  volume.gain.setValueAtTime(.001, t);
  volume.gain.linearRampToValueAtTime(.13, t + .018);
  volume.gain.exponentialRampToValueAtTime(.001, t + duration);
  oscillator.connect(volume).connect(audio.destination);
  oscillator.start(t);
  oscillator.stop(t + duration);
}
function unlock() {
  if (muted || !window.AudioContext) return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') audio.resume().catch(() => {});
}
document.addEventListener('pointerdown', unlock);
document.addEventListener('keydown', unlock);
$('sound').onclick = () => {
  muted = !muted;
  $('sound').textContent = muted ? 'Sonido desactivado' : 'Sonido activado';
  $('sound').setAttribute('aria-pressed', String(!muted));
  if (!muted) unlock();
};

function setText(el, value) {
  if (el.textContent !== value) el.textContent = value;
}
function send(message) {
  if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 4096) socket.send(JSON.stringify(message));
}
function controls(force = false) {
  if (packet?.game?.phase !== 'fight' || packet.disconnected) return;
  const now = performance.now();
  for (const [control, until] of pulses) if (now >= until) pulses.delete(control);
  const active = new Set([...heldKeys.values(), ...pointers.values(), ...pulses.keys()]);
  const input = JSON.stringify({
    type: 'input', x: Number(active.has('right')) - Number(active.has('left')),
    y: Number(active.has('down')) - Number(active.has('up')),
    fire: active.has('fire'), power: active.has('power')
  });
  if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount >= 4096) return;
  if (input === lastInput && !force && now - sentAt < 200) return;
  lastInput = input;
  sentAt = now;
  socket.send(input);
}
function clearControls() {
  heldKeys.clear();
  pointers.clear();
  pulses.clear();
  controls(true);
}
window.addEventListener('blur', clearControls);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearControls(); });
window.addEventListener('keydown', event => {
  const control = keyMap.get(event.code);
  if (!control || !$('overlay').hidden || event.target.closest?.('input, textarea')) return;
  if (event.code === 'Space' && event.target.closest?.('button, a')) return;
  event.preventDefault();
  heldKeys.set(event.code, control);
  if (!event.repeat && (control === 'fire' || control === 'power')) pulses.set(control, performance.now() + 100);
  controls();
});
window.addEventListener('keyup', event => {
  if (heldKeys.delete(event.code)) controls();
});
// iOS can apply native zoom on touchend or gesture events even with pointer capture.
function preventGameGesture(event) {
  if (event.cancelable && document.documentElement.classList.contains('in-match')) event.preventDefault();
}
for (const type of ['touchmove', 'gesturestart', 'gesturechange']) {
  document.addEventListener(type, preventGameGesture, { passive: false });
}
document.addEventListener('touchend', event => {
  if (event.target.closest?.('.stage, #touch')) preventGameGesture(event);
}, { passive: false });

const pad = document.querySelector('.pad');
for (const button of document.querySelectorAll('[data-control]')) {
  button.addEventListener('pointerdown', event => {
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    const control = button.dataset.control;
    pointers.set(event.pointerId, control);
    if (control === 'fire' || control === 'power') pulses.set(control, performance.now() + 100);
    controls();
  });
  if (pad.contains(button)) button.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch' || !pointers.has(event.pointerId)) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-control]');
    if (target && pad.contains(target) && pointers.get(event.pointerId) !== target.dataset.control) {
      pointers.set(event.pointerId, target.dataset.control);
      controls();
    }
  });
  const release = event => { if (pointers.delete(event.pointerId)) controls(); };
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(event, release);
}

function renderUI() {
  const game = packet?.game;
  const finished = game?.phase === 'result';
  const inMatch = Boolean(game && !finished);
  const root = document.documentElement;
  if (inMatch !== root.classList.contains('in-match')) {
    root.classList.toggle('in-match', inMatch);
    if (inMatch) window.scrollTo(0, 0);
  }
  $('overlay').hidden = inMatch;
  if (inMatch && game) {
    const pan = 3 * Math.sin(game.tick / 520);
    stage.style.setProperty('--arena-pan', pan.toFixed(2) + '%');
  }
  $('menu').hidden = Boolean(room);
  $('lobby').hidden = !room || Boolean(game);
  $('result').hidden = !finished;
  $('touch').hidden = game?.phase !== 'fight' || Boolean(packet?.disconnected);
  const wsOpen = socket?.readyState === WebSocket.OPEN;
  const onlineCount = packet?.connected.filter(Boolean).length ?? 1;
  setText($('connection'), room ? (wsOpen ? onlineCount + ' / 2 EN LÍNEA' : 'RECONECTANDO') : 'VS ONLINE');
  const picks = roster();
  for (const side of hud.keys()) {
    const player = game?.fighters[side], stat = hud[side], character = characters[picks[side]];
    if (stat.portrait.getAttribute('src') !== character.src) stat.portrait.src = character.src;
    setText(stat.name, character.name);
    const maxHp = game ? game.maxHp ?? 5 : 100;
    stat.health.max = maxHp;
    stat.health.value = player?.hp ?? maxHp;
    setText(stat.hp, stat.health.value + '/' + maxHp);
    const power = picks[side] === 'monkey' ? 'TURBO' : 'RAYO';
    const countdown = player?.boost ? ' · ' + Math.ceil(player.boost / 30) + ' s' : player?.charge ? ' · CARGANDO' : '';
    setText(stat.special, power + ' P' + (side + 1) + countdown);
    stat.energy.value = Math.floor(player?.energy ?? 0);
    stat.energy.classList.toggle('charged', stat.energy.value === 100);
    const wins = game?.wins[side] ?? 0;
    stat.wins.setAttribute('aria-label', wins + ' rondas ganadas');
    stat.dots.forEach((dot, i) => dot.classList.toggle('filled', wins > i));
  }
  setText($('round'), 'RONDA ' + (game?.round ?? 1));
  setText($('time'), String(Math.ceil(game?.seconds ?? 100)).padStart(2, '0'));
  if (!room) return;
  if (!game) {
    setText($('roomCode'), room.code);
    const select = wsOpen && seat === 0 && packet && !packet.pick;
    $('choices').hidden = !select;
    setText($('lobbyTitle'), select ? 'Elige tu personaje' : 'Sala de espera');
    if (!copying) {
      setText($('lobbyStatus'), !wsOpen ? 'Conectando a la sala…' : packet?.pick
        ? 'Esperando al segundo jugador…' : seat === 1 ? 'PLAYER 1 elige primero.' : '');
    }
    for (const { row, title, label, i } of seatRows) {
      setText(title, 'PLAYER ' + (i + 1) + (seat === i ? ' · Tú' : ''));
      const online = wsOpen && packet?.connected[i];
      setText(label, (online ? 'En línea' : 'Desconectado') + (packet?.pick ? ' · ' + characters[picks[i]].name : ''));
      row.classList.toggle('online', online);
    }
  }
  if (finished) {
    setText($('resultTitle'), game.winner === null ? '¡Empate!' : game.winner === seat ? '¡Victoria!' : 'Derrota');
    setText($('resultStatus'), !wsOpen ? 'Restableciendo la conexión…' : packet.ready[seat]
      ? 'Esperando la revancha del rival…' : game.forfeit ? 'Se agotó el tiempo de reconexión.' : 'Marcador ' + game.wins.join(' – '));
    $('rematch').disabled = !wsOpen || Boolean(packet.ready[seat]);
  }
}

function updatePacket(next) {
  const before = packet?.game, game = next.game;
  if (before?.serial === game?.serial && game) {
    game.fighters.forEach((p, i) => {
      const last = before.fighters[i];
      if (p.specialUsed && p.specialUsed !== last.specialUsed) {
        if (p.boost) sound(220, .28, 880, 'square');
        else sound(90, .65, 1050, 'sine');
      }
      if (p.attack !== last.attack) {
        poses[i].attack = performance.now();
        if (p.firedBeam) {
          sound(520, .48, 76, 'sawtooth');
          sound(1050, .34, 125, 'sine');
        } else sound(650, .14, 140);
      }
      if (p.hurt !== before.fighters[i].hurt) {
        poses[i].hurt = performance.now();
        sound(165, .19, 54, 'sawtooth');
      }
    });
  }
  previous = before?.serial === game?.serial ? before : null;
  if (!previous) for (const pose of poses) pose.attack = pose.hurt = -1000;
  packetAt = performance.now();
  if (game?.phase === 'fight' && before?.phase === 'countdown') {
    fightCallout = packetAt + 750;
    sound(420, .24, 775);
  }
  packet = next;
  if (!game || game.phase !== 'fight' || packet.disconnected) clearControls();
  else if (before?.phase !== 'fight') controls(true);
  if (game && !before && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (game?.phase === 'result' && before?.phase !== 'result') sound(390, .5, 790);
  renderUI();
}

function openSocket() {
  if (!room) return;
  const currentRoom = room;
  const url = new URL('/api/rooms/' + room.code + '/socket', location.origin);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url, [protocol, room.token]);
  socket = ws;
  ws.onmessage = event => {
    if (socket !== ws || room !== currentRoom) return;
    const data = JSON.parse(event.data);
    if (data.type === 'welcome') {
      seat = data.seat;
      reconnectAt = 0;
      lastInput = '';
    } else if (data.type === 'state') updatePacket(data);
  };
  ws.onclose = event => {
    if (socket !== ws || room !== currentRoom) return;
    clearControls();
    if (event.code === 4001 || event.code === 4004) {
      leave(event.code === 4004 ? 'La sala caducó.' : 'La sesión se abrió en otra pestaña.');
      return;
    }
    reconnectAt ||= Date.now();
    if (Date.now() - reconnectAt > (seat === null ? 8500 : 44_000)) {
      leave('No se pudo conectar a la sala. Comprueba el código o crea otra.');
      return;
    }
    renderUI();
    reconnect = setTimeout(openSocket, 1100);
  };
}
function remember(data) {
  room = data;
  sessionStorage.setItem('juego.sala', JSON.stringify(data));
  renderUI();
  openSocket();
}
function leave(message = '') {
  const old = socket;
  socket = room = packet = previous = null;
  seat = null;
  reconnectAt = 0;
  copying = false;
  clearTimeout(reconnect);
  old?.close();
  clearControls();
  sessionStorage.removeItem('juego.sala');
  history.replaceState(null, '', location.pathname);
  setText($('menuStatus'), message);
  renderUI();
}
async function enter(code) {
  if (busy) return;
  if (code && !codePattern.test(code)) {
    setText($('menuStatus'), 'Escribe los 8 caracteres del código.');
    return;
  }
  busy = true;
  $('create').disabled = $('join').querySelector('button').disabled = true;
  setText($('menuStatus'), 'Conectando…');
  try {
    const response = await fetch(code ? '/api/rooms/' + code + '/join' : '/api/rooms', { method: 'POST' });
    if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('El servicio de salas no está disponible.');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    history.replaceState(null, '', location.pathname);
    remember(data);
  } catch (error) {
    setText($('menuStatus'), error.message === 'Failed to fetch' ? 'Comprueba tu conexión e inténtalo otra vez.' : error.message);
  } finally {
    busy = false;
    $('create').disabled = $('join').querySelector('button').disabled = false;
  }
}
$('create').onclick = () => enter();
$('join').onsubmit = event => {
  event.preventDefault();
  enter($('code').value.trim().toUpperCase());
};
$('copy').onclick = async () => {
  const currentRoom = room;
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('sala', room.code);
  copying = true;
  try {
    await navigator.clipboard.writeText(url.href);
    if (room === currentRoom) setText($('lobbyStatus'), 'Enlace copiado.');
  } catch {
    if (room === currentRoom) setText($('lobbyStatus'), 'Comparte el código ' + room.code + '.');
  }
  setTimeout(() => {
    if (room !== currentRoom) return;
    copying = false;
    renderUI();
  }, 2200);
};
$('leave').onclick = $('exit').onclick = () => leave();
$('rematch').onclick = () => send({ type: 'rematch' });
for (const button of document.querySelectorAll('[data-pick]')) {
  button.onclick = () => send({ type: 'pick', character: button.dataset.pick });
}
if (invitation) $('code').value = invitation;
try {
  const saved = JSON.parse(sessionStorage.getItem('juego.sala'));
  if (saved && codePattern.test(saved.code) && typeof saved.token === 'string' &&
      (!invitation || invitation === saved.code)) remember(saved);
} catch { sessionStorage.removeItem('juego.sala'); }

function ellipse(x, y, rx, ry, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
}
function spark(x, y, radius, color, spin) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(spin);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.lineTo(radius * .19, -radius * .19);
  ctx.lineTo(radius, 0);
  ctx.lineTo(radius * .19, radius * .19);
  ctx.lineTo(0, radius);
  ctx.lineTo(-radius * .19, radius * .19);
  ctx.lineTo(-radius, 0);
  ctx.lineTo(-radius * .19, -radius * .19);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
function drawFighter(p, character, i, direction, now, winner) {
  if (!character.image.complete || !character.image.naturalWidth) return;
  const dt = now - poses[i].attack, hit = now - poses[i].hurt;
  const moving = p.moving ? 3.5 : 1.5;
  const bob = reduced.matches ? 0 : winner === i ? Math.abs(Math.sin(now / 150)) * 15 : Math.sin(now / (p.moving ? 58 : 270) + i) * moving;
  ellipse(p.x, p.y + 8, 37, 7, '#2a17465c');
  ellipse(p.x, p.y + 7, 29, 3, character.color + '88');
  ctx.save();
  ctx.translate(p.x, p.y - bob);
  ctx.scale(direction, 1);
  if (dt < 220 && !reduced.matches) {
    ctx.translate(Math.sin(dt / 220 * Math.PI) * 12, 0);
    ctx.rotate(.1 * Math.sin(dt / 220 * Math.PI));
  }
  if (hit < 245) {
    ctx.rotate(-.09);
    ctx.filter = 'brightness(1.55) saturate(.72)';
  } else if (!p.hp) {
    ctx.rotate(-.22);
    ctx.globalAlpha = .72;
  }
  if (p.boost) {
    for (let i = 0; i < 3; i++) ellipse(-45 - i * 8, -24 - i * 11, 14, 2, '#ffe68c99');
  }
  ctx.drawImage(character.image, -57, -104, 114, 114);
  if (p.charge) {
    ctx.shadowColor = '#8be6ff';
    ctx.shadowBlur = 18;
    ellipse(30, -31, 7 + (20 - p.charge) * .55, 9, '#d9f8ff');
    spark(30, -31, 13, '#fff', reduced.matches ? 0 : now / 110);
  }
  ctx.restore();
  if (hit < 420 && p.damage) {
    ctx.save();
    ctx.font = '900 22px system-ui';
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#401829';
    ctx.fillStyle = p.damage >= 20 ? '#fff2a7' : '#ffabcd';
    ctx.globalAlpha = Math.min(1, (420 - hit) / 120);
    const y = p.y - 107 - (reduced.matches ? 0 : hit * .06);
    ctx.strokeText('-' + p.damage, p.x, y);
    ctx.fillText('-' + p.damage, p.x, y);
    ctx.restore();
  }
  if (hit < 300) {
    ctx.save();
    ctx.globalAlpha = 1 - hit / 300;
    const burst = 1 + hit / 110;
    for (let n = 0; n < 5; n++) {
      const angle = 1.26 * n;
      spark(p.x + Math.cos(angle) * 22 * burst, p.y - 43 + Math.sin(angle) * 17 * burst, 12, '#fff0be', angle);
    }
    ctx.restore();
  }
}
let arenaAspect = W / H;
new ResizeObserver(([entry]) => {
  const { width, height } = entry.contentRect;
  if (width && height) arenaAspect = width / height;
}).observe(canvas);

function drawFrame(now) {
  // Map the full world to the viewport while keeping sprites and effects proportional.
  const viewWidth = Math.max(W, H * arenaAspect);
  const viewHeight = viewWidth / arenaAspect;
  const horizontal = viewWidth / W, vertical = viewHeight / H;
  ctx.setTransform(canvas.width / viewWidth, 0, 0, canvas.height / viewHeight, 0, 0);
  ctx.clearRect(0, 0, viewWidth, viewHeight);
  const game = packet?.game;
  const rosterNow = roster();
  const preview = [{ x: 130, y: 267, hp: 5 }, { x: 590, y: 267, hp: 5 }];
  const alpha = packet?.disconnected ? 1 : Math.min(1, (now - packetAt) / 66);
  const fighters = (game?.fighters ?? preview).map((p, i) => {
    const last = previous?.fighters[i];
    return { ...p, x: (last ? last.x + (p.x - last.x) * alpha : p.x) * horizontal,
      y: (last ? last.y + (p.y - last.y) * alpha : p.y) * vertical };
  });
  if (!reduced.matches) for (let i = 0; i < 13; i++) {
    const x = (i * 103 + now * .012) % W, y = (96 + i * 73 - now * .009 % 350 + 360) % H;
    ellipse(x * horizontal, y * vertical, 1.15, 1.15, '#fff4ffaa');
  }
  if (game?.maxHp) {
    const offset = game.tick * .58;
    ctx.fillStyle = '#c6ebff52';
    for (let i = 0; i < 10; i++) {
      const x = (i * 80 + offset) % 800 - 40;
      ctx.fillRect(x * horizontal, 351 * vertical, 44 * horizontal, 2);
    }
  }
  for (const obstacle of game?.obstacles ?? []) {
    const { r } = obstacle;
    const y = obstacle.y * vertical;
    const x = obstacle.x * horizontal;
    ellipse(x, y + 4, r + 7, 7, '#29163b77');
    ctx.fillStyle = '#35304f';
    ctx.fillRect(x - r, y - 24, r * 2, 25);
    ctx.strokeStyle = '#c6adff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - r, y - 24, r * 2, 25);
    ctx.fillStyle = '#ffc982';
    ctx.fillRect(x - r + 5, y - 17, r * 2 - 10, 4);
  }
  for (const drop of game?.drops ?? []) {
    const y = drop.y * vertical - (reduced.matches ? 13 : 13 + Math.sin(now / 160) * 3);
    ellipse(drop.x * horizontal, drop.y * vertical + 6, 14, 4, '#3b24536b');
    ctx.save();
    ctx.shadowColor = drop.heal ? '#ff82b9' : '#ffdc6d';
    ctx.shadowBlur = 14;
    ellipse(drop.x * horizontal, y, 11, 11, drop.heal ? '#db4e98' : '#784bb5');
    spark(drop.x * horizontal, y, 8, '#fff2bc', drop.heal ? Math.PI / 4 : now / 1900);
    ctx.restore();
  }
  for (const shot of game?.shots ?? []) {
    const x = shot.x - shot.vx * (1 - alpha) * 1.7, y = shot.y - shot.vy * (1 - alpha) * 1.7;
    const color = characters[rosterNow[shot.owner]].color;
    ctx.save();
    ctx.translate(x * horizontal, y * vertical - 30);
    ctx.rotate(Math.atan2(shot.vy * vertical, shot.vx * horizontal));
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    if (shot.special) {
      ctx.shadowColor = '#82dfff';
      ellipse(-32, 0, 59, 15, '#55abffb8');
      ellipse(-26, 0, 49, 8, '#ccf6ff');
      ellipse(4, 0, 18, 13, '#f4feff');
    } else if (rosterNow[shot.owner] === 'cat') {
      ellipse(-8, 0, 17, 6, color);
      spark(2, 0, 11, '#fff9fc', now / 190);
    } else {
      ctx.rotate(Math.sin(now / 95) * .6);
      ctx.shadowColor = '#ffdc62';
      ctx.fillStyle = '#ffe06d';
      ctx.strokeStyle = '#795024';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-13, -8);
      ctx.quadraticCurveTo(-4, 5, 13, -3);
      ctx.quadraticCurveTo(9, 11, -6, 8);
      ctx.quadraticCurveTo(-14, 4, -13, -8);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
  const order = fighters[0].y <= fighters[1].y ? [0, 1] : [1, 0];
  for (const i of order) {
    const winner = ['result', 'between'].includes(game?.phase) ? game.winner : null;
    drawFighter(fighters[i], characters[rosterNow[i]], i, fighters[1 - i].x >= fighters[i].x ? 1 : -1, now, winner);
  }
  let callout = '';
  if (game && game.phase !== 'result' && packet.disconnected) callout = 'Reconectando… ' + Math.max(0, Math.ceil((packet.disconnected.deadline - Date.now()) / 1000));
  else if (game?.phase === 'countdown') callout = Math.ceil(game.countdown / 30);
  else if (game?.phase === 'between') callout = game.winner === null ? 'Ronda empatada' : characters[rosterNow[game.winner]].name + ' gana la ronda';
  else if (game?.phase === 'fight' && now < fightCallout) callout = '¡A COMBATIR!';
  $('callout').hidden = callout === '';
  setText($('callout'), String(callout));
  controls();
  requestAnimationFrame(drawFrame);
}
renderUI();
requestAnimationFrame(drawFrame);
