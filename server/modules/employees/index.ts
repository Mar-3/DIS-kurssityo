import type { Express } from 'express';
import employeeRoutes from './routes/employeeRoutes.js';
import { createDemoEmployeeRouter } from './demoRoutes.js';

export function registerEmployeeModule(app: Express): void {
  if (process.env.EMPLOYEES_DEMO_MODE === 'true') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('The in-memory employee demo mode is only available outside production.');
    }
    app.use('/api/employees-module', createDemoEmployeeRouter());
    return;
  }
  app.use('/api/employees-module', employeeRoutes);
}
