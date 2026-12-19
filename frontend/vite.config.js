import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// The frontend always calls the API at the relative path /api. In development Vite forwards
// those requests to the backend; in the Docker image nginx does (see nginx.conf.template).
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
  const apiTarget = env.API_PROXY_TARGET || 'http://127.0.0.1:3001';

  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: { '/api': apiTarget },
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
      proxy: { '/api': apiTarget },
    },
  };
});
