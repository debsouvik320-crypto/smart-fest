# Smart Fest

**Smart Fest** is the GitHub repository for the **Festigo** project — a smart Puja tourism, festival discovery, live map navigation, and AI-powered itinerary planning platform for Tripura.

## About the Festigo Project

Festigo helps residents and visitors discover Durga Puja, Kali Puja, and community festival pandals across Agartala and all eight districts of Tripura, plan optimized multi-stop trips, compare multiple connecting routes, and navigate with real-time GPS location support.

### Key Features

- **Tripura Puja Directory (`Explore Nearby`)**: Search and filter verified and community-listed pujas across West Tripura, Gomati, Sepahijala, South Tripura, Khowai, Dhalai, Unakoti, and North Tripura by category, district, locality, or verification status.
- **Interactive Smart Map (`Live Map`)**: OpenFreeMap + MapLibre GL JS base map with user GPS detection, nearby facility discovery (parking, toilets, hospitals, food, petrol pumps), road advisories, and Travel Mode selection (`Drive`, `Motorcycle`, `Walk`).
- **Multiple Route Options & Shortest Route Priority**: Displays connecting routes (`Route 1`, `Route 2`, `Route 3`) with distinct colors, automatic `Shortest Route` calculation, conservative `<minutes>+ min` travel estimates, and `Est. ETA` display.
- **AI Smart Itinerary & My Trips**: Multi-destination road-network route optimization with half-day, full-day, and custom trip planning plus saved trips support.
- **Live Festival Countdowns**: Real-time IST countdowns for Durga Puja 2027 and Kali Puja 2027.
- **Mobile-First Web & Capacitor Android App**: Served from `www/` via Node (`server/server.js`) and packaged for Android with Capacitor (`android/`).

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Optional live traffic / routing API configuration:
   Copy `.env.example` to `.env` and add optional keys (`GOOGLE_MAPS_SERVER_KEY`, `GOOGLE_MAPS_PUBLIC_KEY`, `TOMTOM_API_KEY`). Base maps and OSRM road routing work without paid keys.
3. Start the local server:
   ```bash
   npm start
   ```
4. Open `http://localhost:3000` in your browser.
