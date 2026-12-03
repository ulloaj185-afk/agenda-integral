import { createServer } from 'node:http';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const carpeta = new URL('./datos/', import.meta.url);
await mkdir(carpeta, { recursive: true });

createServer(async (req, res) => {
  // Servidor de laboratorio accesible desde Android mediante adb reverse.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  const ruta = /^\/actividades\/([a-f0-9-]{36})$/.exec(req.url ?? '');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  if (!ruta) { res.writeHead(404).end(); return; }
  const destino = new URL(`${ruta[1]}.json`, carpeta);

  try {
    if (req.method === 'GET') {
      const contenido = await readFile(destino);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(contenido);
      return;
    }
    if (req.method === 'DELETE') {
      await rm(destino, { force: true });
      res.writeHead(204).end();
      return;
    }
    if (req.method !== 'PUT') { res.writeHead(405).end(); return; }

    req.setEncoding('utf8');
    let cuerpo = '';
    for await (const parte of req) {
      cuerpo += parte;
      if (cuerpo.length > 65536) { res.writeHead(413).end(); return; }
    }
    const datos = JSON.parse(cuerpo);
    const { titulo, categoria, fechaISO } = datos ?? {};
    if (typeof titulo !== 'string' || !titulo.trim() ||
        typeof categoria !== 'string' || typeof fechaISO !== 'string' || Number.isNaN(Date.parse(fechaISO))) {
      res.writeHead(400).end();
      return;
    }

    // PUT conserva un archivo por ID, incluso si Android repite el envío.
    const temporal = new URL(`${randomUUID()}.tmp`, carpeta);
    await writeFile(temporal, JSON.stringify({ id: ruta[1], titulo, categoria, fechaISO }, null, 2));
    await rename(temporal, destino);
    res.writeHead(204).end();
  } catch (error) {
    const codigo = error instanceof SyntaxError ? 400 : error.code === 'ENOENT' ? 404 : 500;
    res.writeHead(codigo).end();
  }
}).listen(8787, '127.0.0.1', () => console.log('Agenda AP4 · http://127.0.0.1:8787'));
