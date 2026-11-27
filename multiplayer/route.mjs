const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const codePattern = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
export const protocol = 'juego.v1';
export function answer(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}
export async function route(request, env) {
  const url = new URL(request.url);
  if (request.headers.get('Origin') !== url.origin) return answer({ error: 'Origen no permitido.' }, 403);
  if (!env.ROOMS) return answer({ error: 'El servicio de salas no está configurado.' }, 503);
  if (url.pathname === '/api/rooms' && request.method === 'POST') {
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => ALPHABET[n & 31]).join('');
      const token = await env.ROOMS.getByName(code).create();
      if (token) return answer({ code, token }, 201);
    }
    return answer({ error: 'No se pudo reservar una sala.' }, 503);
  }
  const [, api, rooms, code, action, extra] = url.pathname.split('/');
  if (api !== 'api' || rooms !== 'rooms' || !codePattern.test(code ?? '') || extra !== undefined) {
    return answer({ error: 'Código de sala inválido.' }, 404);
  }
  const room = env.ROOMS.getByName(code);
  if (action === 'join' && request.method === 'POST') {
    const result = await room.join();
    if (result.status !== 200) return answer({ error: result.error }, result.status);
    return answer({ code, token: result.token });
  }
  if (action === 'socket' && request.method === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
    return room.fetch(request);
  }
  return answer({ error: 'Ruta no disponible.' }, 404);
}
