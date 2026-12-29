# Smart Fest

**Smart Fest** is the GitHub repository for the **Festigo** project — a smart Puja tourism, festival discovery, live map navigation, AI-powered itinerary planning platform, and full-stack Admin Panel for Tripura.

## About the Festigo Project

Festigo helps residents and visitors discover Durga Puja, Kali Puja, and community festival pandals across Agartala and all eight districts of Tripura, plan optimized multi-stop trips, compare multiple connecting routes, and navigate with real-time GPS location support.

### Key Features

- **Tripura Puja Directory (`Explore Nearby`)**: Search and filter verified and community-listed pujas across West Tripura, Gomati, Sepahijala, South Tripura, Khowai, Dhalai, Unakoti, and North Tripura by category, district, locality, or verification status.
- **Interactive Smart Map (`Live Map`)**: OpenFreeMap + MapLibre GL JS base map with user GPS detection, nearby facility discovery (parking, toilets, hospitals, food, petrol pumps), road advisories, and Travel Mode selection (`Drive`, `Motorcycle`, `Walk`).
- **Multiple Route Options & Shortest Route Priority**: Displays connecting routes (`Route 1`, `Route 2`, `Route 3`) with distinct colors, automatic `Shortest Route` calculation, conservative `<minutes>+ min` travel estimates, and `Est. ETA` display.
- **AI Smart Itinerary & My Trips**: Multi-destination road-network route optimization with half-day, full-day, and custom trip planning plus saved trips support.
- **Live Festival Countdowns**: Real-time IST countdowns for Durga Puja and Kali Puja 2027.
- **Mobile-Responsive Admin Panel (`/admin.html`)**: Protected with salted `scrypt` authentication, HMAC-signed `HttpOnly` sessions, and Role-Based Access Control (`Super Admin`, `Moderator`, `Content Editor`) backed by SQLite (`node:sqlite`) for managing Festivals, Puja Locations, Users, Content & Alerts, Itineraries, Banners/Categories, Feedback Reports, and Admin Settings.
- **Mobile-First Web & Capacitor Android App**: Served from `www/` via Node (`server/server.js`) and packaged for Android with Capacitor (`android/`).

## Architecture & Hosting Note (Why Node.js Hosting Is Required)

SMART FEST requires a **Node.js backend (`server/server.js`) and SQLite database (`node:sqlite`, Node `>= 22.5.0`)** to run:
- Protected Admin authentication (`/api/admin/auth/*`) & CRUD APIs (`/api/admin/*`)
- SQLite storage (`server/data/smartfest.db`) and image uploads (`www/uploads/`)
- Secure server-side traffic/routing proxy (`/api/traffic/*`) keeping API keys out of browser code

**GitHub Pages** only hosts static HTML/CSS/JS files and **cannot run Node.js or SQLite**. To publish the full application online via GitHub, connect this repository to a GitHub-connected Node.js cloud host such as **Render** (using the included `render.yaml`), **Railway**, **Koyeb**, or a Linux VPS.

## Local Setup

1. Ensure **Node.js v22.5+ (recommended v24+)** is installed.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure optional environment variables:
   Copy `.env.example` to `.env` and set any optional keys (`TOMTOM_API_KEY`, `GOOGLE_MAPS_SERVER_KEY`, `GOOGLE_MAPS_PUBLIC_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`). Never commit `.env` to GitHub.
4. Run automated checks:
   ```bash
   npm test
   ```
5. Start the local server:
   ```bash
   npm start
   ```
6. Open `http://localhost:3000` (User App) or `http://localhost:3000/admin.html` (Admin Panel).

## GitHub-Connected Online Deployment (Render Blueprint)

1. Push your repository to GitHub (`main` branch). The included GitHub Actions workflow (`.github/workflows/ci.yml`) automatically runs `npm test` on every push.
2. On [Render](https://render.com), choose **New + → Blueprint** (or **New Web Service**) and connect your GitHub repository (`Smart-Fest`).
3. Render automatically reads `render.yaml` (`NODE_VERSION: 24.13.0`, `npm ci`, `npm start`, health check `/api/health`).
4. Add your private environment variables (`TOMTOM_API_KEY`, `GOOGLE_MAPS_SERVER_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`) safely in the Render Dashboard → Environment.
5. *(Recommended for production data persistence)*: Attach a Render Persistent Disk mounted at `/var/data` and set `DATA_DIR=/var/data` and `UPLOADS_DIR=/var/data/uploads` in Environment Variables so SQLite data and uploaded images persist across deploys.
