import express from 'express';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const port = Number(process.env.PORT) || 3001;
const clientDist = resolve(fileURLToPath(new URL('../dist', import.meta.url)));

app.use(express.json());

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', message: 'Palvelin on yhteydessä.' });
});

app.use(express.static(clientDist));

app.listen(port, '127.0.0.1', () => {
  console.log(`Express-palvelin käynnissä: http://127.0.0.1:${port}`);
});
