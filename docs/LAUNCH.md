# Launch guide

This guide documents how to run Jagro locally on Monday and how to deploy the read-only demo Docker container to Render.

## Local setup and run

### Prerequisites

- Node.js version 22.18 or higher (Node 24 recommended for native TypeScript execution)
- Python 3.12 (required for test scripts)
- Git

Jagro has zero runtime npm dependencies. You do not need to run `npm install` before starting the server.

### Steps to run locally

1. Check out the repository:
   ```bash
   git clone <repository-url>
   cd jagro
   ```

2. Verify that unit and acceptance tests pass:
   ```bash
   make check
   ```

3. Start the local web server:
   ```bash
   make serve
   ```
   Alternatively, run the server with the read-only demo flag:
   ```bash
   node packages/web/src/server.ts --demo
   ```

4. Open your browser:
   Navigate to `http://localhost:4173`.
   The web interface will load with sample visits. In demo mode, visits process locally with zero model calls and zero external API dependencies.

## Deploying to Render Free Web Service

You can host the read-only demo on Render's Free Web Service tier using the repository `Dockerfile`.

### Build configuration

- Environment: Docker
- Dockerfile path: `./Dockerfile`
- Docker Context: `.`

### Environment variables

Set these environment variables in your Render service settings:

| Variable | Value | Purpose |
|---|---|---|
| `HOST` | `0.0.0.0` | Binds server to all network interfaces |
| `PORT` | `4173` | Internal listening port |
| `JAGRO_TYPE` | `outfit` | Font token configuration |

### Start command override

To force read-only demo mode in the container, set the Docker Start Command override in Render:
```bash
node packages/web/src/server.ts --demo
```

### Cold start notice

Render free tier instances spin down after fifteen minutes of inactivity. The first visitor after idle will experience a delay of roughly thirty seconds while the container boots. Subsequent requests respond immediately.
