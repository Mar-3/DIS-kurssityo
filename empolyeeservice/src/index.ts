import express from 'express';
import session from 'express-session';
import employeeRoutes from './routes/employeeRoutes';

const app = express();
const PORT = process.env.PORT || 3001;

app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'beancounter-dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 8 }, // 8h työvuoro
  })
);

app.use('/api/employees-module', employeeRoutes);

app.listen(PORT, () => {
  console.log(`Employees module running on http://localhost:${PORT}`);
});