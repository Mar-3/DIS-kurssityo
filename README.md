# DIS Course Project

A React frontend, Vite development server, and Express backend in one repository.

## Getting started

Install the dependencies and start both development servers:

```bash
npm install
npm run dev
```

The frontend is available at [http://localhost:5173](http://localhost:5173). The Express server runs at [http://localhost:3001](http://localhost:3001), with a health-check endpoint at `/api/health`. Vite proxies frontend requests to `/api` through to Express.

## Production

Build the frontend and start the Express server:

```bash
npm run build
npm start
```

The frontend build is written to `dist` and served by Express.
