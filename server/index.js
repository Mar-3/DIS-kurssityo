import express from 'express';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { createSalesModule, registerSalesRoutes, salesRequestErrorHandler } from './dist/modules/sales/index.js';

const app = express();
const port = Number(process.env.PORT) || 3001;
const host = process.env.HOST || '127.0.0.1';
const clientDist = resolve(fileURLToPath(new URL('../dist', import.meta.url)));

app.use(express.json());

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', message: 'Palvelin on yhteydessä.' });
});

const salesModule = createSalesModule();
const salesRouter = registerSalesRoutes(Router(), salesModule, (request) => {
  const auth = request.auth;
  const user = request.user;
  if (typeof auth === 'object' && auth !== null && 'employeeId' in auth && typeof auth.employeeId === 'string') {
    return auth.employeeId;
  }
  if (typeof user === 'object' && user !== null && 'employeeId' in user && typeof user.employeeId === 'string') {
    return user.employeeId;
  }
  return null;
});
app.use('/api/sales', salesRouter);
app.use(salesRequestErrorHandler);

app.use(express.static(clientDist));

app.listen(port, host, () => {
  console.log(`Express-palvelin käynnissä: http://${host}:${port}`);
});
