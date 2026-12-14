# DIS Course Project

A React frontend, Vite development server, and Express backend in one repository.

## Getting started

Install the dependencies and start both development servers:

```bash
npm install
npm run dev
```

The frontend is available at [http://localhost:5173](http://localhost:5173). The Express server runs at [http://localhost:3001](http://localhost:3001), with a health-check endpoint at `/api/health`. Vite proxies frontend requests to `/api` through to Express.

## Sales API container

The Sales module currently uses in-memory repositories, so no PostgreSQL container is needed for lookup and cart API checks. Build and run the API container from this directory:

```bash
docker build -t bean-counter-sales .
docker run --rm --name bean-counter-sales -p 3001:3001 bean-counter-sales
```

Then check the health endpoint and a fixture catalog product:

```powershell
Invoke-RestMethod http://localhost:3001/api/health
Invoke-RestMethod http://localhost:3001/api/sales/products/4006381333931
```

Cart, order, payment, and receipt data is temporary and resets when the container stops. Checkout and payment routes require a trusted employee identity from the application authentication layer; that integration is not connected yet. The container is for exercising the current backend slice, not for durable sales or real card processing.

## Production

Build the frontend and start the Express server:

```bash
npm run build
npm start
```

The frontend build is written to `dist` and served by Express.
