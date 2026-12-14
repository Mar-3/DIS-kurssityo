import type { Express } from 'express';
import employeeRoutes from './routes/employeeRoutes.js';

export function registerEmployeeModule(app: Express): void {
  app.use('/api/employees-module', employeeRoutes);
}
