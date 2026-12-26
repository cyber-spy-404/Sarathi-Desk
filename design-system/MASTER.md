# SarathiDesk Design System (`MASTER.md`)

**Visual Personality:** *Ultra-Light Glacier Blue Ice-Glass Portal* — crisp, airy, trustworthy, and fast to scan across **Light** (default) and **Dark** themes.

## 1. Color Tokens & Contrast (WCAG 2.2 AA >= 4.5:1)

- **Hero Ice-Glass Gradient (Light):** `#EAF6FF → #D3EBFF → #B9DEFF` with `#0A1F44` deep navy ink (`--hero-ink`) and frosted translucent pills.
- **Hero Gradient (Dark):** `#0A1F44 → #0D3E7C → #1579E6` with `#EAF6FF` ink.
- **Primary Accent:** Glacier Blue (`#1372DA` Light / `#5BAFF9` Dark).
- **Canvas & Frosted Glass Surfaces:** `#F7FBFF` canvas, translucent frosted glass (`rgba(255,255,255,0.82–0.92)` + `backdrop-filter: blur(10–22px) saturate(140–165%)`, layered inset white highlight + soft Glacier edge border). Dark mode uses `#06132B` / `#0A1F44` surfaces with calibrated `>= 4.5:1` contrast.
- **Semantic Status Colors:** Pending (`#B45309` / `#FFFBEB`), Processing (`#1D4ED8` / `#EFF6FF`), Approved (`#047857` / `#ECFDF5`), Rejected (`#B91C1C` / `#FEF2F2`), Hot Badge (`#F97316 → #EA580C`, white ink).

## 2. Typography & Spacing

- **UI / Headings:** `Plus Jakarta Sans` (`text-wrap: balance` on headings, `text-wrap: pretty` on descriptions).
- **Financial / IDs / Timestamps:** `JetBrains Mono` with `font-variant-numeric: tabular-nums`.
- **Spacing Scale:** `4, 8, 12, 16, 20, 24, 32, 48px`.
- **Concentric Radii:** Cards `18–22px` (inner wells `10–14px`), Hero bottom curve `28px`, Search/pills `999px`.

## 3. Navigation, Motion & Surface Craft

- **Homepage:** 5 Hot Services row (`.hot-services-grid`: 5-col desktop, 3-col tablet, 2×2 + full-width bottom card mobile) + live Application Status KPIs.
- **All Services Navigation:** Left slide-over ice-glass sidebar drawer (`#sdNavDrawer`) with rounded-square category icons and inline expandable sub-service accordions (21 categories / 85 services), plus centered desktop `Services ▾` mega-menu and `/services` directory.
- **Motion:** Compositor-only (`transform: translate3d()`, `scale()`, `opacity`), `animation-fill-mode: backwards` on stagger entrances so `:hover` lift and `:active` `scale(0.96)` always fire cleanly, `@media (hover: hover)` hover scoping, named `transition-property` only (zero `transition: all`), zero-FOUC theme loader (`public/js/theme.js`), and full `@media (prefers-reduced-motion: reduce)` + `@media (prefers-reduced-transparency: reduce)` fallbacks.
