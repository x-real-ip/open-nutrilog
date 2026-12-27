import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { authHook } from './auth.ts';
import { config } from './config.ts';
import { langOf, pick } from './i18n.ts';
import { getProfile } from './services/profile.ts';
import { coreRoutes } from './routes/core.ts';
import { dataRoutes } from './routes/data.ts';
import { foodRoutes } from './routes/food.ts';
import { targetRoutes } from './routes/targets.ts';
import { integrationRoutes } from './routes/integration.ts';
import { aiRoutes } from './routes/ai.ts';
import { picnicRoutes } from './routes/picnic.ts';
import { pushRoutes } from './routes/push.ts';
import { settingsRoutes } from './routes/settings.ts';

export async function buildApp(opts: { logger?: boolean | { level: string } } = {}) {
  // One proxy in front: the address it saw is the last one in X-Forwarded-For. Trusting the whole header would let a
  // client make up its address, and with it dodge the brake on password guessing.
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: (_address: string, hop: number) => hop === 0, bodyLimit: 2 * 1024 * 1024 });

  await app.register(cookie);
  app.addHook('onRequest', authHook);

  app.setErrorHandler(async (err: any, _req, reply) => {
    // Errors carry English and Dutch text (UserError, AiError); the profile decides which one is shown.
    const lang = langOf(await getProfile().catch(() => null));
    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      return reply.code(400).send({ error: `${lang === 'nl' ? 'Ongeldige invoer' : 'Invalid input'}: ${issues}` });
    }
    const status = typeof err.status === 'number' ? err.status : typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (status >= 500) app.log.error(err);
    if (status >= 500 && !err.status) return reply.code(status).send({ error: lang === 'nl' ? 'Er ging iets mis op de server' : 'Something went wrong on the server' });
    return reply.code(status).send({ error: err.text ? pick(err.text, lang) : err.message });
  });

  await app.register(coreRoutes);
  await app.register(dataRoutes);
  await app.register(foodRoutes);
  await app.register(targetRoutes);
  await app.register(integrationRoutes);
  await app.register(settingsRoutes);
  await app.register(aiRoutes);
  await app.register(picnicRoutes);
  await app.register(pushRoutes);

  // Serve the built PWA with an SPA fallback.
  if (fs.existsSync(path.join(config.webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      setHeaders(res, filePath) {
        const name = path.basename(filePath);
        if (name === 'sw.js' || name === 'index.html' || name.endsWith('.webmanifest')) res.header('cache-control', 'no-cache');
        else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header('cache-control', 'public, max-age=31536000, immutable');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.method !== 'GET') return reply.code(404).send({ error: 'Not found' });
      // A missing file is a 404, not the app's page: a browser would keep that page as the script or photo it asked for.
      if (/^\/assets\/|\.(js|css|map|webp|png|svg)$/.test(req.url.split('?')[0])) return reply.code(404).send({ error: 'Not found' });
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    });
  }

  return app;
}
