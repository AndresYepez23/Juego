import { route } from '../../multiplayer/route.mjs';

export const onRequest = ({ request, env }) => route(request, env);
