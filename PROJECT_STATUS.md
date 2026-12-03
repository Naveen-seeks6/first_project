# TableBite / Coffee Palace — Development Status & Architecture

**Last Updated:** December 2, 2026  
**Project Directory:** `/Users/naveenkumar/first_project/tablebite`

TableBite (configured for **ARM Coffee Place / Coffee Palace**) is a zero-dependency, full-stack contactless QR dine-in ordering, Kitchen Display System (KDS), and payment web application.

---

## 1. Development Progress

### ✅ Completed Features (Working Locally)
1. **Diner QR Ordering Frontend** (`index.html`, `app.js`, `styles.css`, `manifest.json`)
   - Mobile-first menu interface with **6 categories** and **83 products** seeded in SQLite.
   - Real-time search, dietary filters (Veg / Non-Veg), and horizontal category navigation.
   - Portion & add-on customization drawer with special cooking instructions.
   - Persistent cart drawer with automatic **5% GST** calculation.
   - Table binding via QR URL (`/?table=4` or `/table/4`) and live order status tracker with confetti confirmation.

2. **Admin & Kitchen Display System (KDS)** (`admin.html`, `admin.js`, `admin.css`)
   - **Live KDS Kanban Board:** Real-time order pipeline (`new` → `in_kitchen` → `ready` → `served`) with audio chime alerts.
   - **Menu Management CMS:** Add, edit, delete dishes, and toggle out-of-stock (`86`) availability.
   - **Sales Analytics:** Today's revenue, total orders, average order value (AOV), occupied tables, and top-selling dishes.
   - **Tables & QR Standees:** Pure JavaScript SVG QR generator (`qr-generator.js`) with single & batch A4/Letter standee printing.
   - **Shop Settings:** UI to manage restaurant identity, tax %, guest Wi-Fi, UPI VPA, custom standee QR image, PayU credentials, and Supabase configuration.

3. **Payment Integrations** (`server.js`, `merchant_qr.png`, `merchant_qr.jpg`)
   - **Direct UPI QR:** Configured for `7702971510@ybl` (`Rupani Naveen Kumar`) with dynamic UPI intent links and custom PhonePe standee QR display.
   - **PayU India Payment Gateway:** Hosted Web Checkout (`POST /api/payu/initiate`) and callback verification (`POST/GET /api/payu/callback`) using SHA-512 request and reverse response hash verification (currently in `test` mode).

4. **Staff Authentication** (`server.js`, `admin.html`, `admin.js`)
   - **Supabase Auth:** `POST /api/auth/login` verifies staff email & password against Supabase GoTrue (`/auth/v1/token?grant_type=password`).
   - **Kitchen Tablet PIN:** Quick `1234` PIN fallback for fast kitchen tablet access.

5. **Cloud & Deployment Preparation** (`vercel.json`, `api/index.js`, `supabase-schema.sql`, `supabase.js`, `sync-to-supabase.js`)
   - Vercel serverless function wrapper (`api/index.js`) and URL rewrites (`vercel.json`).
   - Full PostgreSQL schema, Row Level Security (RLS) policies, and seed data (`supabase-schema.sql`).
   - Supabase PostgREST data adapter (`supabase.js`).

### ⏳ Remaining Before Full Cloud Production (Vercel + Supabase)
- **Switch API Routes to Supabase:** `POST /api/auth/login` already uses Supabase Auth, while menu, order, table, and settings routes in `server.js` still query local SQLite (`db.prepare(...)`). Because Vercel serverless functions do not persist local SQLite files, those routes need to route through `supabaseDb` (`supabase.js`) when `useSupabase()` is active.
- **Run Supabase Schema & Update `.env`:** Execute `supabase-schema.sql` in the Supabase SQL Editor and set the active `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `.env` and Vercel Environment Variables.
- **Production PayU Cutover:** Switch `PAYU_MODE` from `test` to `live` and set production merchant key & salt.

---

## 2. Technologies Used

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | HTML5, CSS3, Vanilla JavaScript (ES6+) | Mobile-first diner UI, dark-mode Admin/KDS, PWA `manifest.json` |
| **QR Codes** | Custom Pure JS SVG Generator (`qr-generator.js`) | Generates table QR codes locally with zero external API calls |
| **Backend** | Node.js (>= 22) Native HTTP (`node:http`, `node:crypto`) | Zero-dependency REST API, static file server, SHA-512 signing, native `fetch()` |
| **Local Database** | SQLite (`node:sqlite` / `DatabaseSync`) | Embedded relational database (`tablebite.sqlite`) with WAL mode & foreign keys |
| **Cloud Database & Auth** | Supabase (PostgreSQL, PostgREST, GoTrue Auth) | Cloud relational storage, RLS policies, and staff email/password login |
| **Payments** | UPI Deep-Link / Standee QR & PayU India | Direct UPI QR settlements + PayU Hosted Checkout |
| **Security** | Rate Limiting, Path Guard, SHA-512, RLS | 120 req/min/IP rate limiter, static path traversal check, PayU hash verification |
| **Deployment Target** | Vercel Serverless | Edge static hosting + serverless `/api/*` routing via `vercel.json` |

---

## 3. Project File Structure

```text
tablebite/
├── api/
│   └── index.js             # Vercel serverless function entrypoint
├── index.html               # Diner-facing mobile QR menu UI
├── styles.css               # Diner UI styling & responsive bottom sheets
├── app.js                   # Diner client controller (menu, cart, checkout, tracker)
├── menu-data.js             # Static fallback menu catalog
├── admin.html               # Staff Admin & KDS portal UI
├── admin.css                # Dark-mode Admin/KDS styling
├── admin.js                 # Staff portal controller (auth, KDS, CMS, analytics, settings)
├── qr-generator.js          # Pure JS QR Code Model 2 SVG generator
├── server.js                # Node.js HTTP server & REST API router
├── db.js                    # SQLite connection & schema initialization
├── seed.js                  # Local SQLite database seeder
├── supabase.js              # Supabase PostgREST client adapter
├── supabase-schema.sql      # PostgreSQL schema, RLS policies & full seed SQL
├── sync-to-supabase.js      # CLI script to push SQLite data to Supabase
├── vercel.json              # Vercel rewrites (/api/*, /admin, /table/:num)
├── manifest.json            # PWA manifest
├── merchant_qr.png / .jpg   # Cropped PhonePe merchant QR standee images
├── tablebite.sqlite         # Local SQLite database file
└── .env                     # Local environment variables (ignored in production git)
```

---

## 4. API Endpoints (`server.js`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/menu` | Fetch all categories and dishes |
| `POST` | `/api/menu` | Create a new dish |
| `PUT` | `/api/menu/:id` | Update an existing dish |
| `DELETE` | `/api/menu/:id` | Delete a dish |
| `PATCH` | `/api/products/:id/toggle-stock` | Toggle in-stock / sold-out (`86`) status |
| `GET` | `/api/tables` | List all dining tables & QR tokens |
| `GET` | `/api/tables/:tableNumber` | Get details for a specific table |
| `GET` | `/api/tables/:tableNumber/qr` | Generate SVG QR code for a table |
| `POST` | `/api/orders` | Create a new dine-in order |
| `GET` | `/api/orders` | List all orders (with line items) |
| `GET` | `/api/orders/:id` | Get single order details |
| `PATCH` | `/api/orders/:id/status` | Advance KDS order status |
| `POST` | `/api/orders/:id/pay` | Confirm UPI/Cash payment |
| `POST` | `/api/payu/initiate` | Generate SHA-512 hash & PayU checkout payload |
| `POST/GET` | `/api/payu/callback` | Verify PayU response hash & redirect diner |
| `GET` | `/api/settings` | Fetch restaurant settings |
| `PUT/POST` | `/api/settings` | Update restaurant & payment settings |
| `POST` | `/api/auth/login` | Authenticate via Supabase Auth or staff PIN |
| `GET` | `/api/admin/analytics` | Fetch revenue, order counts, AOV & top dishes |

---

## 5. Quick Start (Local Development)

```bash
cd /Users/naveenkumar/first_project/tablebite
node seed.js    # Optional: initialize/reset local SQLite data
node server.js  # Starts server on http://localhost:3000
```

- **Diner Menu:** `http://localhost:3000/?table=4`
- **Admin & KDS Portal:** `http://localhost:3000/admin`
