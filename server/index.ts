import express from 'express';
import session from 'express-session';
import { resolve } from 'node:path';
import { registerEmployeeModule } from './modules/employees/index.js';

const app = express();
const port = Number(process.env.PORT) || 3001;

app.disable('x-powered-by');
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'beancounter-dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 8 },
  }),
);

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', message: 'Service is healthy.' });
});

registerEmployeeModule(app);
app.use(express.static(resolve(process.cwd(), 'dist')));

app.listen(port, '127.0.0.1', () => {
  console.log(`Bean Counter server running at http://127.0.0.1:${port}`);
});
