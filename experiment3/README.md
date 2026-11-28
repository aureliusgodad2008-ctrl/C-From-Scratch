# India Multi-City AQI & Industrial Emission Auditor

A full-stack multi-city air quality monitoring and industrial emission auditing web application powered by a **C backend engine (`test.c`)**, binary `.DAT` storage (**30 stations across 6 Indian cities** + **8 industrial units**), a zero-dependency **Java 21 HTTP bridge (`Server.java`)**, and a responsive mobile/tablet/desktop **vanilla HTML/CSS/JS** frontend with **Chart.js** and **WebGL2**.

## Project Structure

- `test.c` — Core C engine (6-band CPCB AQI calculation, health advisories, station/industry management, emission violation & penalty auditing).
- `Server.java` — Lightweight Java `HttpServer` serving `public/` and bridging `/api/*` requests to the compiled C binary via `ProcessBuilder`.
- `public/` — Web frontend (`index.html`, `architecture.html`, `style.css`, `script.js`).
- `*.DAT` — Binary flat-file storage (`STATIONS.DAT`, `AQI_DATA.DAT`, `INDUSTRY.DAT`, `AUDIT.DAT`).
- `Dockerfile` — Multi-stage container build for Linux/cloud hosting.

## Run Locally

1. **Compile the C backend:**
   - Windows: `gcc test.c -o aqi_system.exe`
   - Linux/macOS: `gcc test.c -o aqi_system`
2. **Compile & start the Java server:**
   ```bash
   javac Server.java
   java Server
   ```
3. Open `http://localhost:8080` in your browser.

## Environment Variables

- `PORT` — HTTP port (default: `8080`)
- `OFFICIAL_PASSWORD` — Official login password (default: `AIR2026`)
- `DATA_DIR` — Optional directory for `*.DAT` files (e.g., `/app/data` when mounting a persistent Docker volume)

## Automated Tests

```powershell
powershell -ExecutionPolicy Bypass -File tests/run_tests.ps1
```

## Deploy as a Website (Docker)

```bash
docker build -t mumbai-aqi-auditor .
docker run -p 8080:8080 -e OFFICIAL_PASSWORD="your-secret-password" mumbai-aqi-auditor
```

You can deploy directly from GitHub to **Render**, **Railway**, or **Fly.io** using the included `Dockerfile`. Attach a persistent volume if you want changes to `*.DAT` files to survive container restarts.
