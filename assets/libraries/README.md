# Local Vendor Libraries

PREPRESS DESK is designed to run 100% offline with zero external CDN requests once dependencies are placed locally.

## Current Phase (Phase 1)
- **Icons:** Crisp 24×24 Lucide SVG icon paths are bundled directly in `assets/js/components/icons.js` (no external script or network required).

## Upcoming Phases
No stub scripts are loaded in `index.html` during Phase 1 to prevent unused payload or console errors. Real local UMD/minified vendor bundles will be added here in their respective phases:
- **Phase 5:** `chart.js` (Chart.js for interactive dashboard analytics)
- **Phase 6:** `xlsx.js` (SheetJS for Excel `.xlsx` exports)
- **Phase 6:** `jspdf.js` (jsPDF for PDF report exports)
