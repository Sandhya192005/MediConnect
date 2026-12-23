# MediConnect

[![Tests](https://github.com/Sandhya192005/MediConnect/actions/workflows/tests.yml/badge.svg)](https://github.com/Sandhya192005/MediConnect/actions/workflows/tests.yml)

Hospital appointment booking app — Next.js frontend, Django REST backend, PostgreSQL/PostGIS, Redis, all in Docker.

## Run it

```bash
cp .env.example .env          # then set DJANGO_SECRET_KEY
docker compose up -d --build                                   # everything except the frontend
docker compose exec backend python manage.py seed              # sample hospitals + doctors
docker compose exec backend python manage.py createsuperuser   # admin login
cd frontend; npm install; npm run dev                          # the frontend, on Windows (port 3000)
```

- The frontend runs on Windows with `npm run dev`, not in Docker. Its Docker service has a compose **profile** (`frontend`), so `docker compose up` and Docker Desktop's ▶ Start don't start it, and it can't take port 3000 by accident. To run it in Docker instead (and not `npm run dev` at the same time): `docker compose --profile frontend up -d frontend`.
- App: http://localhost:3000
- API: http://localhost:8000/api/
- API docs (Swagger, try every endpoint in the browser): http://localhost:8000/api/docs/ · ReDoc: http://localhost:8000/api/redoc/ · raw OpenAPI schema: http://localhost:8000/api/schema/
- Django admin: http://localhost:8000/admin/
- Mailpit (all emails the app sends): http://localhost:8025
- PostgreSQL from your PC (pgAdmin etc.): `localhost:5434`, db/user/password `mediconnect`

### Background jobs (Celery)

- `celery_worker` sends emails (booked / confirmed / cancelled / reminders). Logs: `docker compose logs -f celery_worker`
- `celery_beat` runs every 5 min (24h + 1h reminders) and hourly (mark past appointments completed).
- Redis: db 0 = Celery queue, db 1 = task results, db 2 = Django cache (doctor time slots), db 3 = Channels.

### Search (Elasticsearch)

- PostgreSQL is the source of truth; Elasticsearch (http://localhost:9200) keeps a search copy of doctors and hospitals.
- Indexes are kept in sync automatically: model signals → Celery task → Elasticsearch.
- Rebuild from scratch any time: `docker compose exec backend python manage.py search_index --rebuild` (the `seed` command does this too).
- Features: typo tolerance (fuzzy), everyday-word synonyms ("heart" → cardiology), autocomplete, department/city facets, fee filter, highlights.
- If Elasticsearch is down, `/api/search/` returns 503 and the frontend falls back to the basic database search.

| Endpoint | What |
|---|---|
| `GET /api/search/?q=&department=&city=&min_fee=&max_fee=&page=` | doctor search + facets |
| `GET /api/search/?type=hospitals&q=&city=` | hospital search |
| `GET /api/search/suggest/?q=` | autocomplete |

### Nearby hospitals (PostGIS + Leaflet)

- `GET /api/hospitals/nearby/?lat=&lng=&radius_km=10&limit=20&department=`: hospitals inside the radius, nearest first, with `distance_km` and `doctor_count`. PostGIS `ST_DWithin` + `ST_Distance` on a spatially indexed `geography` column.
- Input is validated: lat −90..90, lng −180..180, radius 0.5–50 km, limit ≤ 50.
- `GET /api/hospitals/cities/`: browse by city without sharing your location (`/api/hospitals/?city=`).
- `location_verified`: set by an admin (Django admin action) after checking the pin. Unverified pins show as "Approximate location". Moving a pin resets it.
- **Book appointment** (`/doctors`) is the one place where patients find a hospital and book (owner requests 2026-11-18). There is no separate "Find hospitals" page any more: `/hospitals` forwards here, keeping `?q=`. `/hospitals/<id>` is still the hospital page with its doctors and a small OpenStreetMap map of where it is.
  - **Search bar:** hospital, doctor, specialty or area ("Apollo", "heart", "Anna Nagar"), typos allowed; a fee filter; and specialty and city chips.
  - **Buttons:** **Instant booking only**, **Near me** and **Show map**.
  - **Results, in order:**
    1. **MediConnect hospitals:** book instantly, with matching specialists.
    2. **Other hospitals:** every other listed hospital, 20 at a time with "Show more". Cards show the area without house numbers or postcodes, specialties, "Request appointment" and **View details**.
    3. **Doctors listed on hospital websites:** shown when searching.
  - **Near me** asks for the location only when pressed. It then shows one list, nearest first, with "x km away" ("about" when the pin isn't verified) and a distance filter. The first time in an area, that area's hospitals load from OpenStreetMap in the background. `/doctors?near=1` (the footer's "Hospitals near me", the dashboard's nearby card) starts here.
  - **Show map** opens a map of the hospitals currently listed, with the patient (blue), MediConnect hospitals (teal) and others (grey). Tapping a pin highlights its card. Hospitals without a pin are counted, never placed.
  - **Backend:** `GET /api/search/?type=hospitals&q=&city=&partners=0|1&size=20&page=` (`0` = not partners, `1` = partners only) also returns `cities`; `partner-hospitals` results include `latitude`/`longitude`. Every word typed must match.

### All hospitals on the map (OpenStreetMap directory)

- Near me shows **every hospital** in the area, not only partners. `GET /api/hospitals/nearby/` and `GET /api/hospitals/city/?name=Chennai` return `is_partner`, `has_website`, and `loading_more`.
- The map is split into ~11 km tiles (`OsmTile`). A tile not refreshed in 24 h is downloaded in the background (Celery `sync_osm_tile_task`, Overpass API, no key), saved as `source=osm` hospitals, and indexed in one bulk Elasticsearch update. Existing hospitals (same name within 300 m) are linked by `osm_id`, never duplicated or overwritten.
- Search (`/doctors`, "Find hospitals or doctors") shows three groups:
  - **MediConnect hospitals** (`GET /api/search/partner-hospitals/?q=&department=&city=&max_fee=`): partner hospitals, each with its specialties and the specialists that match the search ("heart" → the hospitals with cardiologists, typos allowed). Opening one shows its doctors grouped by specialty (`/hospitals/<id>?specialty=Cardiology`). Works without Elasticsearch too (plain database matching).
  - **Other hospitals**: not on MediConnect yet, from the map and their own websites.
  - **Doctors listed on hospital websites** (`GET /api/search/listed-doctors/?q=`).
- Opening a hospital page (logged in) reads its website with Playwright if the saved copy is older than 24 h. The page has a doctor search box.
- Most OpenStreetMap entries have no website, so MediConnect looks for it on **Wikidata** (free, no key): first through the Wikidata link on the map entry (during the map import), then, when a patient opens a hospital without one, by name. A name match is accepted only if it's within 15 km, or a hospital group from the same country (`DIRECTORY_COUNTRY_QID`, default India). Each hospital is searched at most once per 30 days; the patient can still paste a website. The page shows where a website came from (`website_source`: OpenStreetMap / Wikidata / added by a patient, the last two "not confirmed by the hospital").

### Hospital lookup from its own website (Playwright)

Flow: patient looks up a hospital → served from PostgreSQL if collected < 24 h ago → otherwise a background job: OpenStreetMap (address, pin, website) → URL safety + robots.txt → Playwright (Chromium) reads up to 6 useful pages on that site → built-in patterns extract doctors/departments/timings/contacts (no AI: the OpenAI key is only for the chatbot) → saved with source URL + time → live notification.

- `POST /api/scraper/lookup/` `{q}` or `{url}` → `{matches, job}`; `GET /api/scraper/jobs/<id>/`; `GET /api/scraper/hospitals/<id>/`; `POST /api/scraper/hospitals/<id>/refresh/` (at most hourly per hospital; 10 lookups/hour per user).
- Doctor pages the homepage doesn't link to (common on big hospital sites, e.g. MIOT's "Meet the doctors" profiles) are found through the site's **sitemap**. A page titled "Dr. Name | …" counts as that doctor's profile, with the specialty taken from its address. Removed (404) pages are skipped, and reading stops after 100 s.
- A hospital mapped twice ("MIOT Hospital" and "MIOT International", 140 m apart) borrows its twin's website, labelled "from the same hospital listed nearby".
- Scraped hospitals are `source=scraped`, `is_approved=False`: viewable for checking, not listed as partners. `ScrapedDoctor` rows are information only, never bookable slots.
- Non-partner hospitals: the hospital's own booking link/phone, plus `POST /api/appointment-requests/` (always "Pending – not confirmed" until an admin confirms at `/admin/requests`).
- Booked on the hospital's own website/phone? `POST /api/external-appointments/` lets the patient add it ("Booked directly with the hospital – added by you"). MediConnect only sends the 24 h / 1 h reminders; it never blocks a slot or counts as a MediConnect booking.
- Containers: `scraper_worker` (Celery `scraper` queue, Chromium, 1 browser at a time) and `mockhospital` (fictional demo site at http://localhost:8090, `http://mockhospital/` inside Docker).
- Real-browser test: `docker compose exec -e SCRAPER_LIVE=1 scraper_worker pytest apps/scraper/tests.py::test_live_mock_site`

### AI assistant (OpenAI)

- Set `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`, default `gpt-4o-mini`) in `.env`, then `docker compose up -d --force-recreate backend`.
- `POST /api/chat/` `{message, session_id?, location?: {lat, lng}}` → `{session_id, reply, proposals, emergency, emergency_notice}`; `GET /api/chat/history/`.
- The model uses tools that run our own code: `search_doctors`, `get_available_slots`, `find_hospitals`, `my_appointments`, `propose_booking`.
- **The assistant never books.** `propose_booking` only rechecks the slot and returns a card; the patient books with the card's Confirm button (normal `/api/appointments/` API).
- Safety: no diagnosis or medicines (system prompt), emergency keywords always show a 112/108 banner, 1000-char message limit, 20 messages / 10 min per user (Redis), key stays on the server.
- Tests use a scripted fake OpenAI client (no key, no cost).

### Live notifications (Django Channels)

- The backend runs on Daphne (ASGI), so it serves HTTP and WebSockets on port 8000.
- Browser connects to `ws://localhost:8000/ws/notifications/?token=<JWT access token>`.
- When the Celery worker creates a notification it publishes it to Redis; Channels delivers it to every open tab of that user.
- Messages from the server: `hello` (unread count), `notification` (new item + unread count), `pong`. Close code `4401` = token invalid → frontend refreshes and reconnects.

Seeded doctor logins: `anita.rao@mediconnect.dev` (and others from `apps/doctors/management/commands/seed.py`) / `Doctor@123`.

### API docs (Swagger, drf-spectacular)

- **http://localhost:8000/api/docs/** lists every endpoint (220 paths, grouped by the part after `/api/`: auth, doctors, appointments, …) with its fields, and **Try it out → Execute** sends a real request.
- **Logging in:** open `POST /api/auth/login/`, Try it out, send `{"email": …, "password": …, "role": "patient"}` (or doctor / hospital / lab / pharmacy / admin), copy `access` from the answer, click **Authorize** at the top and paste it. The lock icons close; requests now go as that user. Tokens expire after a while: log in again.
- It runs against the **real local database**: GET is safe, but POST / PATCH / DELETE really change data.
- Built from the code itself (`drf-spectacular` reads the views and serializers), so it can't go out of date. Views that build their JSON by hand have no serializer to read: Swagger then offers a free JSON body (a file picker for uploads) and a "JSON object" answer (`config/schema.py`); their exact fields are in the view's code.
- Open to anyone while `DJANGO_DEBUG=1` (local development); otherwise only staff (e.g. logged in to Django admin). Tests: `config/test_api_docs.py` (the schema is valid OpenAPI, every write has a body, access rules).
- `manage.py spectacular --file schema.yml --validate` writes the schema to a file (e.g. to import into Postman: File → Import).

### Home page (designed with the taste skill)

- `/` is a standalone page, `frontend/public/home/index.html`, built with the taste-skill UI kit (its parts in `frontend/public/home/assets`) and served through a rewrite in `frontend/next.config.ts`.
- Sections: hero with the assistant offering a free slot, bookings beside a doctor's calendar, features (hospitals near you, hospital websites, reminders, visits booked by phone), requests to other hospitals, 3 booking steps, FAQ, and the close with the footer.
- The app pages share its look: Funnel Display and Funnel Sans, navy ink, the teal `#0e8073`, pill buttons and flat colour.

## Tests

```bash
docker compose exec backend pytest
```

### End-to-end tests (Playwright)

A real Chromium drives the real app: the Next.js frontend plus the Docker backend. Run from PowerShell:

```powershell
cd e2e
npm install                      # first time only
npx playwright install chromium  # first time only (~90 MB browser)
npx playwright test              # starts the frontend itself if it isn't already running on :3000
npx playwright test --headed     # watch the browser
npx playwright show-report       # HTML report; failed tests keep a screenshot, video and trace
```

Before each run, `global-setup.ts` calls `manage.py e2e_setup`. It resets its own `e2e.*` accounts (password `E2e@12345`), an "E2E Partner Hospital" with a doctor who works every day, and an "E2E Mock Website Hospital" whose website is the mock site. It never touches other data, and refuses to run unless `DJANGO_DEBUG=1`. To remove that test data afterwards (e.g. to keep your own accounts and dashboards clean), run `docker compose exec backend python manage.py e2e_cleanup`: it deletes only `e2e.*` accounts (with everything they created) and the "E2E …" hospitals, then rebuilds the search index.

### Demo data for a project review

`demo_setup` creates a clearly-labelled demo you can show live, and `demo_cleanup` removes it again. It never touches other data and only runs with `DJANGO_DEBUG=1`.

```powershell
docker compose exec backend python manage.py demo_setup      # run it on the morning of the review
docker compose exec backend python manage.py demo_cleanup    # afterwards
```

- **Five made-up hospitals, all connected:** "MediConnect Demo Hospital", "Demo Children's Hospital", "Demo Bone & Joint Clinic" and "Demo Women's Care Hospital" in Chennai, plus "Demo Multispeciality Hospital" in Coimbatore. They have no real address and an unverified map pin, because they don't exist. A real hospital's name is never used for demo data.
- **11 doctors** across Cardiology, General Medicine, Pediatrics, Orthopedics, Neurology, Gynecology, Dermatology and ENT. The main demo hospital's two doctors work 08:00–20:00 every day, so a live booking always works; the others work Monday–Saturday.
- **Hospital logins:** two of the hospitals (the main one and the Children's) have one, with staff records (doctors and nurses, with salaries). So the platform dashboard shows 5 connected hospitals but 2 hospital accounts.
- **Patients:** three, with health details: one with an allergy, one who answered "No" to everything, one with conditions and medicines.
- **Appointments:**
  - 15 completed visits over the past four weeks;
  - 8 upcoming bookings, only on each doctor's working days;
  - today's queue: one patient checked in with token 1, and one still to arrive. This only works between 08:00 and 20:00, which is why the command is run on the review day.
- **Logins:** written to `backend/.demo-logins.json` (gitignored). All demo accounts share one password: a new random one each run, or your own with `--password`. Accounts are `demo.*@mediconnect.dev`.
- **Platform dashboard:** while the demo exists, its counts include the demo accounts and demo hospitals.

| Test | What it proves |
|---|---|
| `auth.spec.ts` | sign up, log out, wrong password, role-protected pages |
| `booking.spec.ts` | two browsers: the patient books, the doctor's bell updates live (WebSocket), the slot shows as taken, the patient cancels |
| `search.spec.ts` | MediConnect hospitals with matching specialists (typos, everyday words), specialists grouped by specialty, autocomplete |
| `map.spec.ts` | fake GPS in Chennai, Leaflet map with tiles and pins, partners-only filter, open a hospital |
| `hospital-website.spec.ts` | opening a hospital → Celery → Playwright in `scraper_worker` reads the mock site → doctors appear → search inside them |
| `chatbot.spec.ts` | the assistant's reply is faked in the browser (no OpenAI call); its booking card books through the real API |

Real hospital websites and OpenAI are never called by these tests.

## Progress

- [x] Phase 1 — Docker, JWT auth, roles (patient / doctor / admin)
- [x] Phase 2 — Hospitals, departments, doctors, weekly hours, slot booking
- [x] Phase 3 — Celery + Redis + email notifications
- [x] Phase 4 — Real-time in-app notifications (Django Channels)
- [x] Phase 5 — Elasticsearch search
- [x] Phase 6 — Nearby hospitals map (PostGIS + Leaflet)
- [x] Phase 7 — OpenAI chatbot (the key now works; a live chat with it hasn't been checked by hand yet)
- [x] Phase 7.5 — Hospital lookup from its own website (Playwright) + appointment requests
- [x] Phase 8 — Playwright end-to-end tests (`e2e/`)

### Pharmacies and labs on the patient's map (started 2026-12-04, branch `feature_connections`)

Owner request: patients see every pharmacy and lab on an OpenStreetMap map, also those not on MediConnect. Only MediConnect-approved ones take orders online; the others are "call or visit", like hospitals. The scraper reads their own websites (phone, timings, address, lab tests and prices, services). Profit share with connected hospitals: a background job works out each side's share from every bill (pharmacy profit, lab paid amount); both see the share amounts only.

- [x] Phase A — OpenStreetMap import (below)
- [x] Phase B — Patient map page (below)
- [x] Phase C — Reading their websites (below)
- [x] Phase D — Profit share (below)
- [x] Phase E — Chatbot, README, full runs (below)

#### Platform admin: Connection Requests with All requests / Waiting / Accepted (2026-12-17)

Owner request: **one Connection Requests page** for hospitals, pharmacies, labs and doctors (separate pages per kind were tried the same day and removed at the owner's request). Tabs **All requests / Waiting / Accepted** with counts over all four sections (Waiting opens first).
- Shared tab frame and loader in `components/ConnectRequests.tsx` (each section fetches all its requests once and the tab filters them, so counts and tabs agree); sections `HospitalConnectRequests`, `ProviderRequests` (pharmacy, lab), `DoctorRequests`.
- Fixed on the way: the doctor request list reused a shared queryset, so "All requests" kept showing its first answer until the server restarted (`REQ_QS.all()`; regression test `test_the_request_list_is_fresh_on_every_call`).
- e2e: `platform.spec.ts` checks the Waiting, Accepted and All requests tabs.

#### My Appointments as one list, like My Payments (2026-12-23)

Owner request ("not one after another, arrange it like My Payments"). `components/PatientAppointments.tsx` puts every kind in **one list** sorted by date (Upcoming: soonest first; Past: latest first): MediConnect bookings, appointment requests and visits booked directly with a hospital. Above it: a search ("Search my appointments": doctor, hospital, specialty, reason, status), **Type** chips with counts (All / MediConnect bookings / Requests / Booked directly) and **Upcoming / Past**; the title shows "Appointments (1 of 3)" while filtering. **+ Add a visit booked directly** opens the old form. Each row: a calendar-style `DateTile` (month band, day, weekday, time; grey when cancelled or declined), an avatar or icon, the name and status, a type badge, details, directions/map, and its action (Cancel / Remove) on the right. Requests go by their date (so a request declined for next week stays in Upcoming with its reason). Later the same day the owner asked to drop the separate "Requests" type: requests now show as **MediConnect bookings** (same badge and chip; a pending one says "Waiting for the hospital to confirm the time."), so the chips are All / MediConnect bookings / Booked directly. Rows keep their ids (`appointment-…`, `request-…`, `booked-direct-…`); a notification for a past item switches to Past. `RequestList.tsx` and `ExternalAppointmentList.tsx` were removed; the doctor's Appointments page still uses `AppointmentList` (with the new row look).

#### My Payments as one statement (2026-12-23)

Owner request: the hospital slips, lab bills and pharmacy bills were three lists one after another; now one professional list (`app/patient/payments/page.tsx`). Every bill, newest first, in a table: Date · From (icon, name, a Hospital / Lab / Pharmacy badge) · Bill no. and items · Status (with the paid date and method) · Amount · **Bill** (opens it; the owner asked for "Bill", not "View"). Filters: **From** (All / Hospitals / Labs / Pharmacies, with counts) and **Status** (All / Waiting to be paid / Paid; no Cancelled filter at the owner's request, cancelled bills show under All), plus the one search; the title shows "Bills (1 of 4)" while filtering. No summary cards (the owner asked to remove them). Rows keep their names (`Slip …`, `Lab bill …`, `Pharmacy bill …`) and links (`Open slip …` etc.); the old `PatientLabBills` / `PatientPharmacyBills` lists were removed. e2e `patient-search.spec.ts` checks the filters.

#### Chat between a patient and a lab about an order (2026-12-23)

Owner request: a chat box between the patient and the lab, based on the tests. One conversation per lab order.
- **Backend** (`labs/chat.py`, model `LabOrderMessage`, table `lab_order_message`, migration `labs/0009`): `GET/POST /api/labs/orders/<id>/messages/` (the order's patient only) and `/api/lab/orders/<id>/messages/` (the order's lab only); `GET /api/labs/chat-unread/` and `/api/lab/chat-unread/` give `{order_id: unread}`. Opening the chat marks the other side's messages read (`read_at`, shown as "Seen"). 1–1000 characters; a cancelled order's chat stays readable but closed. Each message notifies the other side in the app (`kind="lab_chat"`, "Message from …", "About <tests>: …"), but not again while the last one is unread. Doctors, hospitals and the platform admin never see it. Tests `apps/labs/test_chat.py`.
- **Frontend** (`components/LabChat.tsx`: `LabChat`, `ChatButton`, `useChatUnread`): a **Chat** button with a red unread count on each order on My Lab Orders and on the lab's Test Orders; the box shows "About: <tests>", bubbles by day, Sent/Seen, Enter to send (Shift+Enter for a new line); it refreshes on live notifications and every 10 s while open. A chat notification opens that order (the lab's list switches to All).
- e2e `lab-chat.spec.ts`. Database backup: `mediconnect-before-lab-chat-2026-12-23.dump`.
- **Delete chat** (owner request, same day): a button in the chat's header (with a confirm). Like records, it removes the conversation from that side's view only (`hidden_for_patient` / `hidden_for_lab`, migration `labs/0010`; `DELETE` on the same `messages/` URL); the other side keeps its copy, and a message both sides deleted is removed from the database. New messages after a delete show as usual. Backup `mediconnect-before-lab-chat-delete-2026-12-23.dump`.
- Fix (owner report, same day): Test Orders hid orders the lab added at its counter once finished, so a patient's message on one was never seen. Such orders are now listed when they have chat messages (`test_a_walk_in_order_with_messages_is_on_test_orders`), and a note "New messages on N orders not shown here. Show all orders" appears when the current tab hides an order with new messages.

#### My Lab Orders: search, and Open/Close for each order's tracking (2026-12-23)

Owner request: a **search box** on Your orders (`ListSearch`, `labOrderSearchParts` in `lib/search.ts`: tests, lab, city, status, "completed", sample ID, who ordered, bill number, date, amount; every word must match; the count shows "(1 of 4)"). Each order now shows only its summary (tests, lab, amount, date, status); **Open** (`Open tracking: <tests>`, `aria-expanded`) shows the tracking (timeline, home visit, report link, bill, note, Cancel order) and **Close** hides it. A notification link to `#lab-order-<id>` opens that order. e2e `lab.spec.ts` checks the search and Open/Close; `lab-home.spec.ts` opens the order before checking the home visit.

#### Book a lab test from the lab's page; "My Lab Orders" (2026-12-23)

Owner request: patients find a lab in **Pharmacies & Labs**, open its page and book there; the old Book Lab Test page becomes **My Lab Orders** and lists only what they ordered.
- **A lab's page** (`/patient/places/mc-<id>`, approved labs): the header (logo, name, "On MediConnect", "Diagnostic laboratory · On MediConnect since …", address, phone, directions, website) with four facts (tests available, prices from, fastest result, home collection), then **Tests Available in <lab>** and a sticky **Your booking** card (ticked tests, total, home collection, note, Order), plus **Home collection hours**. After ordering: "See it in My Lab Orders". `GET /api/places/item/<key>/` now also returns `lab_id`, `collection_hours`, `connected_since` for approved labs.
- In the results, a MediConnect lab's **Book a test** opens that page.
- **My Lab Orders** (`/patient/lab-tests`, same address): "Recommended by your doctor", **Your orders**, and a **Find a lab to book a test** button (Pharmacies & Labs, Labs). A recommendation's **Book at a lab** opens Pharmacies & Labs with `?rec=<id>`; the lab opened from there ticks the matching tests (and says which it doesn't list).
- The recommendation notification now says "Find a lab in Pharmacies & Labs to book them." The chatbot guide is updated. Shared code: `LabBooking`, `LabFacts`, `useOpenRecommendation` in `components/LabOrders.tsx` (the in-page lab search and Open/Close were removed).

#### "Lab Tests" is now "Book Lab Test" (2026-12-23)

Owner request: the patient's menu item and page are called **Book Lab Test** (same address, `/patient/lab-tests`). Renamed everywhere a user sees it: the sidebar (`lib/nav.ts`), the page title, the hint on a lab's page in Pharmacies & Labs, the doctor-recommendation notification ("Book them at any lab on Book Lab Test"), an error message, and the chatbot guide. e2e `lab.spec.ts` opens it from the menu by its new name.

#### Lab Tests: Open a lab, Close it (2026-12-23)

Owner request: on the patient's **Lab Tests**, the search results list each lab (address, number of tests, "Home collection") with an **Open** button. Open shows that lab's **profile page** (owner request, same day: "professional"): a header with the logo, name, "On MediConnect" badge, since when, the hospital it belongs to, address, phone (tap to call) and Directions; four facts (tests available, prices from, fastest result, home collection); **Tests Available in <lab>** (sample, time to result, preparation, price; a test search when there are more than 5); a sticky **Your booking** card (ticked tests, total, home collection, note, Order); and the lab's **Home collection hours**. Recommendations and My lab orders are hidden while it's open. **Close** goes back to the results with the search kept (and clears the ticked tests). `GET /api/labs/` now also returns `logo_url`, `connected_since`, `collection_hours`, `latitude`/`longitude`/`location_verified` (never the lab's email, staff or bills; test `test_a_connected_labs_public_profile`). A lab's address no longer repeats the city when it already names it (`placeLine`). `LabOrders.tsx` `OrderForm`; e2e `lab.spec.ts` (open, close, open again, book), `lab-home.spec.ts`, `lab-recommend.spec.ts`.

#### Search on the Notifications page, every role (2026-12-22)

Owner request: a search box on top of **Notifications** for every role. Any words, any order and case, matched in the title or the message ("accepted confirmed", a name, a bill number); it combines with All / Recent / Past and the Date, and "Load more" pages through the matches. The page waits 300 ms after typing before searching. The list is paged (30 at a time), so the search runs on the server: `GET /api/notifications/?q=` (each word `icontains` title or message, at most 10 words of 100 characters; only your own notifications). Tests: `notifications/tests.py::test_the_notifications_page_searches_title_and_message`, e2e `notifications-page.spec.ts`.

#### Patients search their records, prescriptions and payments (2026-12-22)

Owner request: a search box on **My Medical Records**, **My Prescriptions** and **My Payments**.
- Any words, any order, any case ("chest x-ray", "apollo cbc"). Records and prescriptions are found by title, type, doctor, hospital, lab, file name or date; My Payments has one box for hospital slips, lab bills and pharmacy bills (place, bill number, items, status, payment method, date or amount).
- Panel titles show "(1 of 3)" while searching; "No … match" when nothing fits; ✕ or Esc clears it. The box shows only when there is something to search.
- It filters the list already on the page (these lists are loaded whole), so there is no new API. `lib/search.ts` (`matchesSearch`, `recordSearchParts`, `billSearchParts`, `countLabel`) and `components/ListSearch.tsx` (not `SearchBox.tsx`, which is Book Appointment's search with suggestions). `PatientLabBills` / `PatientPharmacyBills` take the search as `q`.
- e2e `patient-search.spec.ts`.

#### Calculator for every role (patients: on their bills) (2026-12-22)

Owner request: a calculator button floats at the bottom right, next to the chatbot (`components/CalculatorWidget.tsx`, mounted in `app/layout.tsx`), for doctor, hospital, lab, pharmacy and platform admin accounts everywhere, and for **patients only on their bills** (My Payments and each hospital, lab or pharmacy bill, `/patient/payments*`); leaving those pages closes it (both added the same day).
- Tap or type (Enter = equals, Backspace, Esc closes); `+ − × ÷`, brackets, decimals, `%`. Like a shop calculator, `%` after + or − is a percentage of the left side (`1000 + 18%` = 1,180 for GST, `500 − 10%` = 450); elsewhere it divides by 100. Answers use Indian grouping (1,23,456.5), the last 5 sums are kept (tap one to reuse it) and "Copy result" copies the plain number.
- The arithmetic is a small parser in `lib/calc.ts`, **never `eval`**, so typed text can only be arithmetic; mistakes get plain words ("Can't divide by zero", "A bracket is not closed"). Nothing is sent to the server.
- One floating panel at a time: opening the calculator closes the chat and the other way round (a `mc-panel-open` window event).
- e2e `calculator.spec.ts` (tapping, typing, brackets, the history, divide by zero, chat/calculator switching; the hospital and platform admin have it; the patient only on My Payments, gone again on the Dashboard; each in a fresh browser).

#### Employees' ID proofs and certificates (2026-12-22)

Owner request: every role that adds employees keeps copies of their **Aadhaar card, PAN card, degree certificates** (or Other, with a name).
- Hospital: on a doctor's, nurse's or staff member's page (Doctor / Nurse / Staff Management → Open) → **ID proofs and certificates**. Lab and pharmacy: Employees → **Open** the person → the same box.
- Pick the document, optionally say which one (e.g. B.Sc Nursing), choose a PDF, JPG or PNG → **Add document**; **Open** shows it in the page, **Remove** deletes it.
- Backend: `staff.EmployeeDocument` (table `employee_document`, migration `staff/0009`, belongs to one `StaffMember` or one `ProviderStaff`, DB check). `staff/employee_docs.py` adds `documents/`, `documents/<id>/` (DELETE) and `documents/<id>/file/` to both employee APIs (`/api/hospital-admin/staff/<id>/`, `/api/provider/staff/<id>/`). Files are checked like medical records (real PDF/JPG/PNG, size limit), kept in private storage and served only to that business's own account (another business gets 404). At most 20 per employee. Deleting a document, the employee or the business deletes the files.
- Tests: `staff/test_employee_docs.py`; e2e `staff-pages.spec.ts` (a nurse's degree certificate: add, open, a fake PDF refused, remove) and `lab.spec.ts` (an employee's page: details, Edit, Aadhaar).
- Lab and pharmacy **Employees work like a hospital's staff** (owner request, same day): the list shows name, role, join date and status with **Open**; the employee's page (`/lab/staff/<id>`, `/pharmacy/staff/<id>`, `ProviderEmployeePage.tsx`) has a header with Edit and Delete, **Work** and **Contact and salary** sections (time here, yearly salary) and the documents. Employees gained an optional **Address** like hospital staff (`ProviderStaff.address`, migration `providers/0009`).

#### One back button on every page (2026-12-22)

Owner request: pages opened through a link showed the app's **← Back** button and their own back link. The own links are gone, so only **← Back** remains: bills and payment slips (`SlipPage`), Doctor Management / Patient Management / staff member pages, and the connected pharmacy / lab detail, customer and report pages (`LinkReport.tsx`). The public sign-in pages keep their "Home" link (they have no app frame).

#### Patient sign-up fills My Profile (2026-12-22)

Owner request: a new patient gives their profile details while signing up.
- **Required:** phone, date of birth, gender. **Optional:** address, and under a folded "Health details": blood group, height, weight, allergies / long-term conditions / regular medicines (Yes / No, like My Profile) and an emergency contact (`components/SignupDetails.tsx`).
- `POST /api/auth/register/` takes `patient: {...}` with the same fields and checks as My Profile (`PatientDetailsSerializer`); the account and its profile are saved together or not at all. Every problem is reported at once; the sign-up page shows them in plain words. Doctors' sign-up is unchanged (phone, if given, must be 7-15 digits).
- Tests: `test_a_patient_gives_their_profile_details_at_sign_up`; e2e `auth.spec.ts` signs up with the details and checks My Profile.

#### Doctors write a prescription; MediConnect makes the PDF (2026-12-22)

Owner request: doctors can't always upload a PDF or photo of a prescription, so **Add a prescription** (Patient Prescription & Tests) now has **Write it** (the default) and **Upload a file**.
- Write it: one row per medicine (name, dose, morning / afternoon / night, before or after food, days, instructions; up to 20), plus advice, title and note.
- The server makes an A4 PDF (`records/written_prescription.py`, **reportlab 4.4.10** + charset-normalizer 3.5.3): the doctor's name, qualification and hospital, the patient's name, ID, age and gender, the date, a medicine table (1-0-1 style), advice and note. It is saved exactly like an uploaded prescription, so the patient (My Prescriptions, My Medical Records) and pharmacies (by patient ID) see it with nothing new.
- `POST /api/records/prescriptions/` takes `items` (JSON or a JSON string in a form) when there's no `file`; rows are checked (a name, days 1-365, food before/after).
- Tests: `test_a_written_prescription_becomes_a_pdf_the_patient_and_pharmacy_see`; e2e `lab-recommend.spec.ts` writes one and uploads one.
- **Hospital or own clinic** (owner request, same day: a doctor may work at a hospital in the morning and their own clinic in the evening): under the Patient ID, "Where are you seeing this patient?" applies to **both the prescription and the recommended tests**. It offers only the doctor's own hospital (default; it gets the pharmacy's and lab's profit share, as before) or **My own clinic** (`place=clinic`: the prescription has no `issued_by_hospital` and the recommendation no `hospital`, so no hospital share; an optional clinic name is printed on a written PDF and remembered in the browser). Never another hospital, so a share can't be sent elsewhere. Tests: `test_a_prescription_from_the_doctors_own_clinic_gives_the_hospital_no_share`, `test_tests_recommended_at_the_doctors_own_clinic_give_the_hospital_no_share`.
- The **"Prescriptions you added"** and **"Tests you recommended"** lists below the forms were removed (owner request, same day). The patient still has both (My Prescriptions, My Medical Records, Lab Tests) and the doctor sees them through Patient Records; the doctor can no longer withdraw a recommendation or follow its booking on this page.

#### No top-bar search; the brand line for every role (2026-12-18)

Owner request: the top-bar quick search is gone for every role (patients and the platform admin had it). Every page's top bar now shows "**MediConnect** is your Better Partner", as doctors, hospitals, labs and pharmacies already had, followed by the role: "(Patient)", "(Doctor)", "(Hospital)", "(Lab)", "(Pharmacy)" or "(Admin)". Patients search hospitals and doctors on Book an Appointment. e2e: `no-show.spec.ts` checks the patient dashboard.

#### Connection Requests: waiting requests only (2026-12-18)

Owner report: Connection Requests showed All requests (0) / Waiting (0) / Accepted (0).
- Doctors connected before doctor requests existed had no request, so Doctors → Accepted was empty. Migration `doctors/0004` gives each one an accepted request (backup first: `mediconnect-before-doctor-request-backfill-2026-12-18.dump`).
- Then (owner request, same day): Connection Requests shows **only waiting requests**; the All requests / Waiting / Accepted tabs are gone. Once accepted, a request's doctor, hospital, pharmacy or lab shows on its Connected … page. The kind buttons and red waiting badges stay; the page opens on the first kind with something waiting.

#### Back button on pages reached through a link (2026-12-18)

Owner request: an **← Back** button on every page you open through a link (not a sidebar menu item), for every role.
- In `AppShell` (`BackButton`): hidden on pages that are a menu item. It goes back to the page you came from; if the page was opened directly (new tab, refresh) it goes to the matching menu page (or the dashboard).
- The old in-page links ("← Customers", "← Patients", "← My Medical Records", "← Pharmacies & Labs", "← Book an Appointment", the request-detail back links) were replaced by it; logged-out visitors on public hospital and doctor pages keep their own link.
- e2e: `back-button.spec.ts`; `lab.spec.ts` and `records.spec.ts` use the button.

#### Notifications page for every role (2026-12-17)

Owner request: a **Notifications** item in every role's sidebar (just under Dashboard, with a red unread count), opening `/notifications`, the same page for patient, doctor, hospital, lab, pharmacy and platform admin.
- Every notification of the signed-in user, newest first, grouped by day (Today, Yesterday, then the date); unread ones are tinted with a dot. "Load more" past 30.
- Filters: **All / Recent** (last 7 days) **/ Past** (older), and a **Date**; they combine. Mark all read, Clear all, delete one.
- Opening one marks it read and goes to its page with the item outlined, like the bell; new ones appear live.
- API: `GET /api/notifications/` takes `when=recent|past`, `date=YYYY-MM-DD` (India time), `limit` (≤ 100), `offset`, and returns `total`; with no filters it is the bell's latest 30, as before. Only ever your own.
- Tests: `test_the_notifications_page_filters_by_recent_past_and_date`; e2e `notifications-page.spec.ts`.

#### Swagger API docs (2026-12-17)

`drf-spectacular` 0.28.0 (+ its 7 helper packages, pinned): `/api/docs/` (Swagger UI), `/api/redoc/`, `/api/schema/`. See "API docs" under Run it. Checked in a real browser: login, Authorize, `GET /api/auth/me/` → 200.

#### Connection Requests: one button per kind with a waiting badge (2026-12-17)

Owner request: on Connection Requests, buttons **Doctors · Hospitals · Pharmacies · Labs**, each with a red badge of how many requests are waiting; clicking one shows only that kind's requests. The tabs All requests / Waiting / Accepted (with that kind's counts) work inside the chosen kind.
- The page opens on the first kind with requests waiting (else Doctors). A notification about one request opens its kind on All requests and outlines it.
- All four lists stay loaded (only the chosen one is shown), so every badge is right (`ConnectRequestsPage({sections})` in `components/ConnectRequests.tsx`).
- The sidebar logo of a hospital account opened `/hospital` (a 404); it now opens the hospital dashboard `/admin`.
- e2e: `chooseRequestKind(page, "Hospitals")` in `tests/helpers.ts`; `platform.spec.ts` and `connection-settings.spec.ts` check the badges.

#### Appointment requests to website hospitals removed (2026-12-17)

Owner decision: patients call a hospital that isn't on MediConnect (or book on its website) themselves; MediConnect doesn't pass requests on.
- Removed: the platform admin's **Appointment Requests** page and menu item, its rows in the dashboard's "Waiting for you" box, the admin's Confirm/Decline actions, the request form and the doctors' "Request" buttons on website hospitals, and the chatbot's `website_requests_waiting` tool.
- `POST /api/appointment-requests/` now accepts only requests for a doctor a connected hospital added ("Listed by the hospital · not bookable online"); that hospital still answers them. Anything else gets "Call the hospital or use its website…". The platform admin's list is always empty.
- Kept: the hospital's phone and website buttons, and "Already booked on their website or by phone? Add it to get reminders". Old requests stay readable (and cancellable) for the patient; no data was changed.

#### View details before approving a connection request (2026-12-17)

Owner request: before accepting, the platform admin sees the full details and the documents of whoever asked.
- Every card on **Connection Requests** has **View details**. It opens the same page as for a connected one (`/admin/hospitals/<id>`, `/admin/labs/<id>`, `/admin/pharmacies/<id>`, `/admin/connected-doctors/<id>`, with `?from=requests` so the back link returns to Connection Requests).
- Those detail APIs now also open a hospital, lab, pharmacy or doctor that has a connection request (not only connected ones); anyone else not connected is still 404. They return `documents` and `request_status`. The page shows "Not connected · Request waiting" (or Changes asked, Declined, …) instead of "Connected to MediConnect", and a **Documents** box where each file opens in the viewer (`components/RequestDetailBits.tsx`).
- Tests: `test_the_platform_admin_views_a_waiting_{hospital,lab,doctor}_…`; e2e `platform.spec.ts` and `connection-settings.spec.ts` open View details and a document before deciding.

#### Notifications open the exact item: phase 2 (2026-12-17)

Owner request: a notification opens its list with **that item outlined** (phase 1 already opened bills, lab orders and connection pages directly).
- **How:** the link ends in `#<kind>-<id>` (e.g. `/patient/appointments#appointment-12`). The list gives each item that `id`, and `lib/highlight.ts` (`useHighlight`) scrolls to it and outlines it for 4 seconds (`.highlight-flash` in `globals.css`). The bell hands the target over directly (`highlightNext`), because the lists load after the page and Next.js doesn't tell a page when only the `#` part changes. Clicking the same notification again outlines it again.
- **Covered:** appointments (patient, doctor, hospital: the hospital page tries each tab in turn and clears filters; the patient's list looks in Past too), appointment requests and bookings made directly with a hospital, medical records and prescriptions, lab orders, doctors' test recommendations and home visits, connection requests (hospital, lab/pharmacy, doctor: the page switches to All), and support messages (both sides).
- **Old notifications** keep their old links and still open the list, just without an outline.
- **Tests:** `notifications/tests.py::test_notification_links_point_at_the_exact_item`, updated link checks in `test_no_show.py` and `support/tests.py`; e2e `notification-highlight.spec.ts`.

#### Doctors connect with MediConnect too: phase 2 (2026-12-17)

Owner request: doctors also ask MediConnect to connect them, with documents, from **Settings → MediConnect connection**.
- **Why it matters:** until connected, patients **can't book** the doctor and the doctor **can't open patients' records** by patient ID (403 with a message pointing to Settings). This changes the earlier rule that any doctor account could open records.
- **Documents** (verification app, now with a doctor owner): Medical council registration, Medical degree certificate and Government photo ID (required), Specialist degree (optional). Locked while MediConnect checks them; only the doctor and the platform admin can open them.
- **Flow** (`doctors/connection.py`, `DoctorConnectionRequest`, one waiting request per doctor): Request connection → Withdraw request while waiting → the platform admin approves, declines or asks for changes (a note is needed) in the **Doctors** section of **Connection Requests**. **Connected Doctors** (`/admin/connected-doctors`, first of the Connected pages: Doctors, Hospitals, Pharmacies, Labs) is built like Connected Hospitals / Pharmacies / Labs: every connected doctor, including those kept connected from before (no request, so they never appear in Connection Requests), with search, **View details** (profile, practice, bookable or why not, documents, connection history, real visit counts) and **Disconnect** (with a reason). API `/api/platform/connected-doctors/` (`?q=`, `<id>/`, `<id>/disconnect/`). A connected doctor may **Leave MediConnect** with a reason. Each step notifies the other side.
- **Who must ask:** every new doctor account, self-registered or created by a hospital. **Existing doctors stay connected** (owner decision; migration `doctors.0003` marks them). e2e and demo doctors are connected by `e2e_setup` / `demo_setup`.
- **Doctor Dashboard** shows "Not connected to MediConnect yet" with a link to Settings until approved.
- **API:** `GET/POST /api/doctors/me/connection/`, `withdraw/`, `leave/`; `GET /api/platform/doctor-requests/?status=` with `approve/`, `decline/`, `ask-changes/`, `disconnect/`.
- **Data:** `DoctorProfile.is_verified` + `verified_at`; every bookable-doctor filter (doctor list, partner search, listed doctors, chatbot, analytics, hospital partner check) also needs `is_verified`. Backend tests keep making doctors connected by default (`NEW_DOCTORS_CONNECTED` in `conftest.py`); the doctor connection tests switch it off. Backup first: `mediconnect-before-doctor-connection-2026-12-17.dump`.
- **Tests:** `doctors/test_connection.py` (3); e2e `connection-settings.spec.ts` (new doctor test).

#### MediConnect connection in Settings: phase 1, hospitals, labs, pharmacies (2026-12-17)

Owner request: request, withdraw and leave the MediConnect connection from **Settings**. Phase 1 covers hospital, lab and pharmacy; phase 2 (above) adds doctors.
- **Settings → MediConnect connection** (`components/ConnectionSettings.tsx`):
  - **Not connected:** the same box as on the Dashboard: Request connection with address, phone and documents, or Ask again / Fix and send again. Both boxes now also have **Withdraw request** while MediConnect hasn't answered.
  - **Connected:** "Connected to MediConnect, since <date>" and **Leave MediConnect**. Leaving needs a reason and shows a warning that patients won't find you until you ask again; records, bills and employees stay.
- **API:** `POST /api/hospital-admin/connection/withdraw/` and `.../leave/ {reason}`, plus the same under `/api/provider/connection/`. `GET .../connection/` now also returns `connected_since`.
- **What leaving does:** the same as the platform admin's disconnect: `is_approved=False`, hidden and unbookable. The reason is kept in the connection history.
- **New request statuses:** `withdrawn` ("Withdrawn") and `left` ("Left MediConnect"). Migrations `hospitals.0021` and `providers.0008` change only the allowed choices. Backup first: `mediconnect-before-connection-settings-2026-12-17.dump`.
- **Platform admin:** notified ("… withdrew its request", "… left MediConnect: <reason>"). The Connection requests list shows these statuses with the reason.
- **Tests:** `hospitals/test_connections.py::test_from_settings_a_hospital_withdraws_its_request_and_can_leave_mediconnect`, `providers/tests.py::test_from_settings_a_lab_withdraws_its_request_and_can_leave_mediconnect`; e2e `connection-settings.spec.ts`.

#### Revenue: real percentages in "Agreed share" (2026-12-16)

Owner request: the lab's or pharmacy's own row no longer says "The rest". It shows just the percentage it keeps: "85%" when a hospital takes 15% (one line per hospital if several, the hospital's name on hover; "100%" when no share is agreed). Each hospital row shows its % with "accepted" under it, or "Not agreed yet". The owner asked for just the number after trying longer wordings. e2e: `lab-link-report.spec.ts`.

#### Pharmacy: Revenue page (2026-12-16)

Owner request: the lab's Revenue page for pharmacies too (**Revenue** in the pharmacy menu, after Shelves). It's the same page (`components/ProviderRevenue.tsx`, `kind` lab | pharmacy; was `LabRevenue.tsx`), with the pharmacy's numbers:
- **Total revenue**: every sale that isn't cancelled. Sales are paid at the counter, so nothing is pending. Under it: the pharmacy's **profit** (price minus purchase price, less discounts), which only the pharmacy sees, plus a note if some units have no purchase price.
- **Split and Who gets what**: as for the lab. A hospital's amount is its agreed % of the **profit** on sales made on its prescriptions after the agreement; the pharmacy keeps the rest, so the parts add up to the total. The column is "Sales on their prescriptions".
- API `GET /api/pharmacy/revenue/` (`pharmacy/revenue.py`, pharmacies only). The lab API's own part is now called `business` in both (was `lab`).
- Tests: `providers/test_shares.py::test_the_pharmacy_revenue_page_splits_the_total_between_the_pharmacy_and_each_hospital`; e2e `profit-share.spec.ts` (₹50 sale, ₹20 profit, hospital ₹2, pharmacy ₹48).

#### Profit share: the % box opens only when asked (2026-12-16)

Owner request: once a share is agreed, the percentage box no longer stays on the page. The Profit share panel shows a single **Propose a share** button, or **Propose a new share** once one is agreed. Clicking it opens the % box and note with **Send proposal** and **Cancel**; after sending, the box closes again. Code: `SharePanel` in `components/LinkReport.tsx` (`proposing` state). e2e: `profit-share.spec.ts`.

#### Every notification opens its own page: phase 1 (2026-12-16)

Owner request: in every role, clicking a notification opens the page of the thing it is about, not a general list. Phase 1 covers notifications whose item already has its own page:
- **Patient:** hospital payment slip → `/patient/payments/<slip>`; lab bill → `/patient/payments/lab/<bill>`; pharmacy bill → `/patient/payments/pharmacy/<sale>`.
- **Lab:** "New test order" and "Test order cancelled" → that patient's page `/lab/patients/<patient ID>`, with their orders, reports and bills (`labs.services.lab_patient_page`).
- **Platform admin:** "Lab/Pharmacy details changed" → `/admin/labs/<id>` or `/admin/pharmacies/<id>`; "Hospital details changed" → `/admin/hospitals/<id>` (connected hospitals).
- Already direct: connection and profit-share notifications (above), scraping results (`/hospitals/<id>`), stock alerts (`/pharmacy/medicines?show=low`).
- Notifications saved before this change keep their old link.

Phase 2 (still to do) covers items that have only a list page: appointments, medical records, lab tests, connection requests and support. That list will open with the item highlighted.
- Test: `labs/test_hospital_report.py::test_lab_and_bill_notifications_open_their_own_page`.

#### Connection notifications open the connection's own page (2026-12-16)

Owner request: clicking a "Profit share proposed" notification used to open the list (Connected Hospitals / Connect Labs / Connect Pharmacy), so you had to find the hospital yourself. Now the Profit share proposed / agreed / declined notifications and "Connected" open **that connection's details page**, where the share is accepted or declined: `/lab/hospitals/<id>`, `/pharmacy/hospitals/<id>`, `/admin/connect-labs/<id>`, `/admin/connect-pharmacy/<id>`. Request, declined and disconnected notifications still open the list, since there's no details page then. Code: `tell_other_side(..., details=True)` in `providers/links.py`. The bell now reloads its list each time it opens (`reload` in `lib/notifications.tsx`): before, a list loaded at login kept old links until the page was refreshed. Notifications saved before the fix were updated to their connection's page. Test: `providers/test_shares.py::test_share_notifications_open_the_connections_own_page`.

#### Lab: Revenue page (2026-12-16)

Owner request: a separate **Revenue** item in the lab's menu, with **Total revenue** in the middle and a professional split showing each part's share: the lab, ABC Hospital, EFG Hospital and so on.
- **Total revenue**: every live lab bill, paid and pending, from all customers. Cancelled bills are left out. Under it: "₹… paid · ₹… waiting to be paid".
- **The split**: one bar with a part for the lab and one for each hospital with a share. The share % is printed on each part; hover or keyboard focus shows the name, amount and %; a legend names the parts.
  - Chart choice (dataviz skill): one whole in a few parts reads best as a tall segmented bar, not a ring.
  - Colours: brand blue for the lab, then fixed validated slots, so a hospital keeps its colour. After 4 hospitals the rest fold into "Other hospitals".
- **Who gets what** table, which is also the chart's text version: agreed %, their patients' bills, amount (with "₹… of it when paid"), % of total, View details, and a Total row (100%).
- A hospital's amount = its agreed % of its patients' bills made after the agreement (`providers.shares` entries, counted + waiting). The lab keeps the rest, so the parts always add up to the total. Only the lab sees the page.
- API `GET /api/lab/revenue/` (`labs.views.LabRevenueView`, labs only). Tests: `labs/test_hospital_report.py::test_the_revenue_page_splits_the_total_between_the_lab_and_each_hospital`; e2e `lab-link-report.spec.ts` (now with a 10 % agreement: ₹400 → ₹360 lab / ₹40 hospital).

#### Lab: test requests split into hospital customers and own customers (2026-12-16)

Owner request: the lab sees its test requests from hospital customers and from its own customers separately. A hospital's connection page stays limited to that hospital's patients.
- **Dashboard:** three new cards, **All test requests**, **From hospitals** and **Your own customers**. Each shows the total plus "N in progress · N completed" (cancelled ones aren't counted) and its **Open patients** link opens Patients on that tab (`/lab/patients?source=hospital|own`; owner request, it first went to Test Orders). Data: `requests` in `/api/lab/dashboard/`.
- **Test Orders:** tabs **All Customers (N) / Customers from Hospital (N) / My Own Customers (N)**, the same names as Patients, next to To do / Report ready / Cancelled / All. API: `?source=hospital|own` on `/api/lab/orders/`, and `/api/lab/orders/counts/` (same filters).
- "From a hospital" = a hospital doctor's recommendation, or a walk-in's prescription naming a connected hospital (`labs.views.ORDER_FROM_HOSPITAL`). This is the same rule as the bills' Customers from Hospital.
- **Revenue split** (owner request): **Paid this month** and **Waiting to be paid** show "From hospitals ₹… · your own ₹…" under the amount (`money_split`).
- **Hospital shares** on the Dashboard (owner request: a lab can be connected with many hospitals). One row per connected hospital:
  - the agreed % ("Not agreed yet" if none);
  - **Revenue**: that hospital's referred patients' bills here, paid and pending, not cancelled;
  - **Hospital's share**, with "+ ₹… when paid" for pending bills, and **Your share**, both from the share entries of paid bills;
  - **View details**, which opens the connection page.

  Data: `hospitals` in `/api/lab/dashboard/` (`labs.views._hospital_shares`). Labs still have no profit figure (no cost per test).
- **No "Received" anywhere** (owner request): it was removed from the Hospital shares table and from the lab's connection page (Connected Hospitals → View details), where the Received / Pending card was. Both sides of a lab connection now see the same four cards (Test requests, In progress, Patients, Total revenue). Each bill still shows Pending / Completed.
- Tests: `labs/test_hospital_report.py::test_the_lab_sees_test_requests_split_by_hospital_and_own_customers`, `::test_the_lab_dashboard_splits_revenue_and_shows_each_hospitals_share`; e2e `lab-link-report.spec.ts`.

#### Customers from the hospital at a connected lab, like Patient Management (2026-12-16)

Owner request: the hospital opens a connected lab and sees the customers who came with its own recommendation or prescription, each with their details and bills, like Patient Management. Owner decisions:
- The lab's profit stays private: the hospital sees **its own share** only.
- The hospital sees the customers' **phone and address**.
- It's built inside each lab's and pharmacy's details page, not as a new page. Phase 1 = lab, phase 2 = pharmacy.

**Phase 1 (lab):**
- **Connect Labs → View details** has a new **Customers from your hospital** panel. Each row shows the name, patient ID, phone · address, the number of tests, the bills, and **your share**, with **Open bill** (the newest bill) and **Open**. Search matches name, ID, phone or address.
- **Open** goes to `/admin/connect-labs/<link>/patients/<patient ID>`: name, ID, age, gender, phone, address, bills total and your share. Below that, **Bills (N)** shows each bill's number, date, tests, amount, payment status and your share, each with **Open bill**. Then **Tests and reports**.
- **Open bill** goes to `/admin/connect-labs/<link>/bills/<bill>`: the lab's printable bill (`SlipPage`), served by `GET /api/hospital-admin/provider-links/<link>/bills/<bill>/`. That endpoint returns only bills of the hospital's referred customers at that lab, only while connected (otherwise 403), and 404 for any other bill or hospital.
- The report rows (`labs/hospital_report.py`) now carry the patient's age, gender, phone and address (`labs.patients.contact`: the lab's copy, else a home visit's, else the patient's own), plus the bill's id and date.
- Tests: `labs/test_hospital_report.py::test_the_hospital_sees_its_customers_contact_and_opens_their_bills`; e2e `lab-link-report.spec.ts`.

**Phase 2 (pharmacy):**
- **Connect Pharmacy → View details** gets the same **Customers from your hospital** panel. It covers sales on a prescription from the hospital or its doctors. Customers are grouped by patient ID, else by phone number, like the pharmacy's own Customers page. Each row has the number of orders (bills), the bills total, your share, **Open bill** and **Open**. The page's **Medicines sold** (units) card was removed on both sides, because each bill lists its medicines and quantities (owner request). The hospital's view has no long **Orders** list either: each customer's orders are inside their page (Open). The pharmacy's own view keeps its Orders list. The same for labs: the hospital's view has no long **Test requests** list (each patient's tests are inside their page); the lab's own view keeps it.
- **Open** goes to `/admin/connect-pharmacy/<link>/customers/<key>`: details, **Bills (N)** (each sale with its medicines, amount, Completed / Cancelled, your share and **Open bill**), then **Medicines and prescriptions**.
- **Open bill** goes to `/admin/connect-pharmacy/<link>/bills/<sale>`: the pharmacy's printable bill (`pharmacy.sales.sale_data`, which has no profit or purchase prices). It uses the same endpoint as the lab, limited to sales with `rx_hospital` = this hospital at this pharmacy.
- The pharmacy report rows (`pharmacy/hospital_report.py`) now carry `key`, age, gender, phone and address. Phone and address are what the counter typed, else the patient's own.
- Lab and pharmacy share one list and one person page in `components/LinkReport.tsx` (`HospitalCustomers`, `LinkCustomerPage`). The lab route folder was renamed `[pid]` → `[key]`; the address is unchanged.
- Tests: `pharmacy/test_hospital_report.py::test_the_hospital_sees_its_customers_contact_and_opens_their_bills`; e2e `pharmacy-link-report.spec.ts`, `lab-link-report.spec.ts`, `profit-share.spec.ts`.

#### Address for doctors, nurses and other staff (2026-12-15)

- **Hospital → Doctors / Nurses / Staff** (all one `StaffMember` form): an optional **Address** box next to Phone and Email. The person's page shows it under **Contact and salary**. New column `staff_member.address` (migration `staff.0008`). Database backup before it: `mediconnect-before-staff-address-2026-12-15.dump`.
- Like phone, email and salary, it appears on the hospital's own pages only. It is never shown to patients: "Listed by the hospital" doctors keep public fields only, and `test_listed.py::test_only_safe_details_are_public` now also checks for `address`.
- Tests: `staff/tests.py::test_doctors_nurses_and_other_staff_have_an_address`; e2e `staff-pages.spec.ts`.

#### Address on the patient's profile (2026-12-15)

- **My Profile → Edit profile** has an optional **Address** under Personal information, and the profile shows it. New column `patient_profile.address` (migration `accounts.0011`). Database backup before it: `mediconnect-before-patient-address-2026-12-15.dump`.
- **Hospital → Patient Management** uses the same address:
  - an Address box in **New patient** (saved on the new account's profile);
  - the address under the phone on the patient's page, editable in **Edit details**;
  - the address on each row of the list, and the search matches it.
- Labs and pharmacies fill it in from the patient ID. The address they typed themselves comes first, then the patient's own. A lab's "Patient without ID" also saves the address on the new account's profile.
- Tests: `pharmacy/test_prescriptions.py::test_the_address_on_the_patients_profile_fills_in_at_the_counter`, `labs/test_walkin.py::test_the_lab_sees_the_address_on_the_patients_profile`, `staff/test_patients.py::test_the_hospital_keeps_the_patients_address`; e2e `settings.spec.ts`, `patient-management.spec.ts`.

#### Patient without ID; the lab collects phone and address (2026-12-15)

- **Lab → Patients → Patient without ID** (owner request): like a hospital's New patient, the lab types first name, phone (required), last name, address, email, date of birth and gender. MediConnect creates a patient account **without a password** (placeholder email when none is given) and a patient ID. The lab lands on the patient's page, which shows "Patient ID P… created. Give it to the patient" and has **Add report and bill** open. `POST /api/lab/patients/` (`labs/patients.py`, reuses `staff.patients.NewPatientSerializer`).
- **Phone and address at the lab** (owner decision; replaces "the lab sees name, ID, age and gender only"):
  - "Add report and bill" has Phone and Address, filled in with what the lab already has.
  - The new table `lab_patient` (`labs.LabPatient`, migration `labs.0008`) keeps the lab's own copy. A blank answer never wipes it, and the patient's account is not changed.
  - The Patients list and the patient page show them, falling back to a home visit's phone and address, then the account phone. Search also matches phone and address.
  - Health details stay hidden.
- **Pharmacy → Customers → Patient without ID** (the button was "New sale"): a quick sale with name, phone and address and **no account**. Such customers stay grouped by phone.
- **The patient ID fills in the details**: at the pharmacy counter, typing a valid patient ID shows "✓ <name>: details filled in" and fills the empty Customer name, Phone (from the patient's account) and Address (the last one this pharmacy typed for them; patient accounts have no address) fields. An unknown ID shows "No patient with this ID". The lab already fills phone and address from the ID on the patient's page.
- `e2e_cleanup` also removes accounts an "E2E …" lab created. Tests: `labs/test_walkin.py::test_patient_without_id_gets_an_account_and_the_lab_keeps_phone_and_address`; e2e `lab.spec.ts` (new test), `pharmacy-sales.spec.ts`. Database backup before the migration: `mediconnect-before-lab-patient-2026-12-15.dump`.

#### Pharmacy Customers, like a hospital's Patient Management (2026-12-15)

- Owner request: the pharmacy keeps each customer's details (phone, address, medicines, bills) together instead of separate Sales & Bills and Prescriptions pages. Menu: Dashboard · Medicines · Shelves · **Customers** · Connected Hospitals · Employees · Pharmacy Profile · Settings.
- **Customers** (`/pharmacy/customers`): **New sale** (the counter, for a new walk-in), **Patient ID → Find patient**, and the three tabs **All Customers / Customers from Hospital / My Own Customers**. Each row shows name, patient ID, phone, address, customer type, medicines bought, bills and money spent, then **Open bill** (newest bill) and **Open**.
- **A customer's page** (`/pharmacy/customers/<key>`): details, **New sale** filled in for them, their **prescriptions** (patients only; "Fill this prescription" links the sale), and all their **bills** (Open bill, Cancel).
- Who is one customer (owner decision): a patient ID → key `P123456`; otherwise **grouped by phone** (last 10 digits) → `phone-9840012345`; neither → `sale-<id>`. No account is created. Phone and address are the newest typed at the counter (else the patient account's phone).
- API (`pharmacy/customers.py`): `GET /api/pharmacy/customers/?q=&source=` (+ `counts`), `GET /api/pharmacy/customers/<key>/` (customer + sales). `/pharmacy/sales` and `/pharmacy/prescriptions` redirect to Customers; the printable bill `/pharmacy/sales/<id>` stays. Test `pharmacy/test_prescriptions.py::test_customers_group_by_patient_id_or_phone`; e2e `pharmacy-sales.spec.ts`, `pharmacy-prescription.spec.ts`.

#### Doctors get no lab notifications (2026-12-15)

- Owner decision: in India the doctor isn't told about a patient's lab work. The doctor no longer gets "Recommended tests booked", "Lab report ready", "Lab order cancelled" or "Recommendation closed" notifications (`labs/services.py`, `labs/recommend.py`; the helpers `_doctors_of` / `doctors_to_tell` are gone).
- The doctor can still see each recommendation's status on Patient Prescription & Tests, and the report in the patient's records. Patients and labs are notified as before. Texts and the chatbot guides were updated.

#### Lab Patients, like a hospital's Patient Management (2026-12-15)

- Owner request: instead of a separate Bills page, keep bills with the patient's reports, as the hospital does. The lab menu is now Dashboard · Test Orders · **Patients** · Home Collection · Connected Hospitals · Employees · Lab Profile · Settings.
- **Patients** (`/lab/patients`): "Add a patient: Patient ID" → Find patient, then the three tabs **All Customers / Customers from Hospital / My Own Customers** with each patient's customer type (the hospital, or Own · Walk-in / Online), tests (count, in progress, latest tests), reports and payment (Pending ₹ / Paid ₹ / No bill). API `GET /api/lab/patients/?q=&source=` (`labs/patients.py`): patients with an order, bill or uploaded report at this lab; name, ID, age and gender only (no contact or health details).
- **A patient's page** (`/lab/patients/<id>`): the patient card (reports, amount waiting), **Add report and bill** (the walk-in form), Reports from your lab, and **Bills** (edit, mark paid, print).
- Pharmacy too: **Open bill** on every Sales & Bills row (was "Bill") and on each "Filled here" line of a prescription (Prescriptions → patient ID).
- **Open bill** on every patient row, for labs and for the hospital's Patient Management: it opens the patient's newest bill (lab: `last_bill` in `/api/lab/patients/`; hospital: `last_bill` in `/api/hospital-admin/patients/`, the newest slip that isn't cancelled). All bills stay on the patient's page.
- `/lab/reports` and `/lab/bills` redirect to Patients; the printable bill (`/lab/bills/<id>`) stays. Test: `labs/test_walkin.py::test_the_lab_patients_list_has_tests_reports_and_payment`; e2e `lab.spec.ts`, `lab-bills.spec.ts`, `lab-link-report.spec.ts`.

#### Lab made simpler: online orders, walk-in reports, three bill lists (2026-12-14)

- Owner request: the lab's Test Orders / Test Catalog / Bills pages were confusing. Each page now has one job:
  - **Test Orders**: only tests patients booked online (also from their doctors' recommendations), moved along sample → processing → report. Older walk-in orders still in progress stay until done (`GET /api/lab/orders/?online=1`). The "New walk-in order" button is gone.
  - **Patient Reports**: the walk-in counter. After Find patient, one form, "Walk-in patient: report and bill", takes:
    - the tests and their prices (typed; prices fill in from the lab's price list);
    - the report type and file;
    - "Prescription from" a connected hospital;
    - the payment (Not paid yet, or the method) and a discount.
    
    `POST /api/lab/walk-in-reports/` (`labs/walkin.py`) makes, in one transaction:
    - a finished order (report ready, so the patient's Lab Tests shows Completed);
    - the record in the patient's My Medical Records;
    - the bill (in Bills and the patient's My Payments).
  - **Bills**: three tabs with their own columns, like the pharmacy:
    - **All Customers**;
    - **Customers from Hospital**: tests a hospital's doctor recommended, or a walk-in whose prescription names a connected hospital. Shows the hospital and doctor.
    - **My Own Customers**: walk-in / booked online / home collection, with the visit address.
    
    Every bill shows its tests and report. A status filter replaces the old status tabs. API: `GET /api/lab/bills/?source=hospital|own` plus `counts`; each bill has `source`, `source_hospital`, `source_doctor`, `order_kind`, `address`, `tests` and `report`.
  - **Test Catalog** left the menu: the price list is now **Lab Profile → Tests & prices**. `/lab/tests` redirects there. Patients still book from it online.
- Tests: `labs/test_walkin.py` (4); e2e `lab.spec.ts`, `lab-bills.spec.ts`, `lab-link-report.spec.ts` updated. The chatbot's lab guide matches the new menu.

#### Pharmacy Sales & Bills: three customer lists (2026-12-14)

- Owner request: the sales list has three tabs with their own columns:
  - **All Customers**: bill no. and time, customer (name, patient ID), phone, customer type ("From <hospital>" or "Own customer"), medicines, amount and payment method, status with Bill / Cancel.
  - **Customers from Hospital**: sales on a doctor's prescription that names a hospital (`Sale.rx_hospital`): patient, phone, hospital, doctor, prescription (title and date), medicines, amount, status.
  - **My Own Customers**: every other sale (walk-ins, own patients): customer, phone, address, prescription ("Seen: …" note or "Not needed"), medicines, amount, status.
- The counter takes an optional **phone** and **address** (`Sale.customer_phone`, `customer_address`, migration `pharmacy.0006`). Patient accounts store no address, so the address is what the counter typed.
- API: `GET /api/pharmacy/sales/?source=hospital|own` plus `counts` (all / hospital / own) for the tab numbers; search also matches phone and hospital. Each sale gives `source`, `rx_hospital`, `rx_doctor`, `rx_title`, `rx_date`, `rx_note` and `patient.address`.
- Tests: `pharmacy/test_prescriptions.py::test_sales_split_into_customers_from_hospital_and_own_customers`; e2e `pharmacy-sales.spec.ts`.

#### Login never reveals an account's role (2026-12-14)

- Owner request: logging in on the wrong role card used to say "This is a doctor account, not a patient account" and offer "Log in as Doctor". That told anyone with the email and password what kind of account it was.
- Now the login form sends the chosen role (`role`) to `POST /api/auth/login/`, and the server refuses another role's account with **exactly the same answer as a wrong password** (401, no tokens). Without `role` (sign-up, scripts) any role may log in, as before.
- Tests: `accounts/tests.py::test_login_with_the_wrong_role_looks_like_a_wrong_password`; e2e `auth.spec.ts`.

#### Find a Medicine removed: stock stays with the pharmacy (2026-12-08)

- Owner decision: patients never see a pharmacy's stock. Stock, shelves and sales are only for the pharmacy's own account.
- Removed: the patient's **Find a Medicine** page (`/patient/medicines`), its API (`/api/pharmacies/find/`, `pharmacy/finder.py`) and the Elasticsearch `medicines` index (signals, task, `rebuild_all`).
- A pharmacy's page on **Pharmacies & Labs** no longer lists "Medicines in stock": it shows details, call and directions, and for one on MediConnect a link to **My Prescriptions** (the pharmacy finds those by the patient ID).
- The chatbot's patient and pharmacy guides and the home page were updated. Step 9 below is kept as history.

#### Prescriptions page and Lab Tests timeline (2026-12-07)

- Owner request: prescriptions get their own place, My Medical Records keeps every file, and Lab Tests is only for booking tests and following them.
- **Only doctors add prescriptions** (Patient Prescription & Tests). A patient can't upload one or turn a file into one (the upload form has no "Prescription" type and the server refuses it); prescriptions patients uploaded before stay in their records.
- **Pharmacies see only doctor-added prescriptions** the patient keeps (`records.services.doctor_prescriptions()`, used by `records_visible_to` and the sale's prescription link).
- **My Prescriptions** (patient menu, `/patient/prescriptions`, `GET /api/records/my-prescriptions/`): exactly what a pharmacy sees by the patient ID, with Open/Download. The files also stay in My Medical Records.
- **Lab Tests** (patient): booking, doctors' recommended tests, and a timeline per order (Ordered → Sample collected → Processing → **Completed**). A completed order links to the report in My Medical Records; the results table and the "My results over time" chart were taken off this page (the values are in the report). The lab's own screens are unchanged.
- Tests: `pharmacy/test_prescriptions.py`; e2e `lab.spec.ts`, `lab-recommend.spec.ts`, `pharmacy-prescription.spec.ts`.

#### Profile photos for every role (2026-12-07)

- Owner request: every role can have a photo (hospitals, labs and pharmacies: their logo), shown in the top bar. The upload card on the profile pages was taken off at the owner's request (2026-12-07) and came back at the top of each role's **Edit profile** (2026-12-22; the platform admin, who has no profile page: **Settings**): Upload, Change or Remove; the top bar updates at once.
- Backend (`apps/accounts/photos.py`, table `profile_photo`): the upload is never stored as sent. Pillow (new dependency, `Pillow==11.0.0`) opens it, refuses anything that isn't a real JPG/PNG/WEBP up to 5 MB (and "decompression bombs" over 40 million pixels), turns phone photos upright, crops the middle square, shrinks it to 400×400 and saves a **new JPEG**, so hidden data such as the GPS spot where a phone photo was taken is gone. Files live in the private storage; replacing, removing or deleting the account deletes the old file.
- Who sees it (owner decisions): a doctor's photo and a business's logo are public (`GET /api/photos/<user_id>/<version>/`, cached for a year because a new photo gets a new link) and appear on Book Appointment, doctor and hospital pages, the patient's appointments, and Pharmacies & Labs. A patient's photo is only for the patient and the doctors / hospital accounts who look them up by patient ID (`GET /api/records/patients/<id>/photo/`, same speed limit as the lookup); never other patients, labs or pharmacies. The platform admin's photo is only theirs.
- API: `GET/POST/DELETE /api/auth/me/photo/`; `/api/auth/me/` gives `photo_version` and `photo_url`; doctors carry `photo_url`, hospitals and partner search results `logo_url`, appointments `doctor_photo_url`, pharmacy/lab places `logo_url`.
- `backend/requirements.txt` now also pins the packages our packages need (kombu, httpx, pydantic, …): a rebuild had pulled kombu 5.7.0, which refuses redis 5.2.1, and Celery stopped sending tasks.
- Tests: `accounts/test_photos.py` (hidden GPS removed, formats, refusals, replace/remove, public vs private, care team), `providers/test_patient_places.py` (logo), e2e `photos.spec.ts`.

#### Documents with a connection request (2026-12-04)

- Owner request: a hospital, pharmacy or lab sends its licence and registrations with its connection request, and the platform admin checks them before approving. New app `apps/verification`: `BusinessDocument` (table `business_document`, one file per document type per business, in the private storage like medical records; opened only through `GET /api/business-documents/<id>/file/` by the business's own account or the platform admin; never patients).
- Documents (owner chose, Tamil Nadu rules). **Hospital:** Clinical Establishment registration certificate and Biomedical waste authorisation (required); Fire NOC, NABH accreditation, GST certificate (optional). **Pharmacy:** Drug licence (Form 20 / 21) and Registered pharmacist's certificate (required); GST certificate, Shop & Establishment registration (optional). **Lab:** Clinical Establishment registration certificate and Pathologist's medical council registration (required); NABL accreditation, Biomedical waste authorisation, GST certificate (optional).
- Rules (`verification/services.py`): a request can't be sent while a required document is missing; documents are locked while the request waits and once connected; the admin can't approve while one is missing; **Ask for changes** (`POST .../ask-changes/ {note}`, new status "Changes requested") sends the request back, the business replaces documents and sends the same request again. Businesses connected before this (ABC Hospital) stay connected; if disconnected, asking again needs the documents.
- Pages (phase 2): the business's **Request connection** form has a Documents list (Required / Optional, Upload, Open, Replace, Remove; locked while waiting), and the note plus **Fix and send again** when MediConnect asks for changes. The platform admin's **Connection Requests** shows each request's documents (opened in the page, `BusinessDocuments.FileViewer`, shared with Medical Records), missing required ones in red, and **Approve** (off while one is missing) / **Ask for changes** / **Decline**. Tests: `verification/tests.py`, e2e `platform.spec.ts` (documents, ask for changes, send again, decline, approve).

#### A page for each pharmacy and lab (2026-12-04)

- Owner request "build like hospital page": the name of each pharmacy or lab on **Pharmacies & Labs** opens its page (`/patient/places/<key>`, `components/PlacePage.tsx`; API `GET /api/places/item/mc-<id>/` or `osm-<id>/`). Header: name, Lab/Pharmacy, the label, address, Get directions, call, website. Left: the map and, for OpenStreetMap places, hours and **Read their website**. Right: an **approved lab**'s tests with prices and **Book a test**; pharmacies: call or visit (their stock list was removed 2026-12-08); otherwise "not verified by MediConnect / not on MediConnect: call them" (owner rule A: online only when approved).
- The search lives in the page address (`?near=`, `?city=`, `&q=`, `&kind=`, `&r=`), so Back from a place's page and a refresh keep the results.
- Tests: `providers/test_patient_places.py`, e2e `places.spec.ts`.

#### Signed-up businesses without a map pin (2026-12-04)

- Owner report: "PQR Pharmacy" (signed up, no map pin, not approved) didn't show for patients: the map search measures distance, so a business without a pin was never found. Now it is found when a patient searches its **name**, or its **city** ("No map pin yet", its phone; not on the map, no directions). Near me alone still can't place it. These rows come after the 50 nearest map places, never cut off by that limit (`providers/patient_places.py`). A **Search** box with a button at the top of the page finds pharmacies and labs **by name alone**, without Near me or a city (`GET /api/places/search/`: every signed-up business with that name, pinned or not, and the OpenStreetMap places already loaded); with Near me or a city chosen, the searched name filters those results. Tests: `providers/test_patient_places.py`, e2e `places.spec.ts`.

#### Phase E: wrap-up (2026-12-04)

- Chatbot guides cover Pharmacies & Labs, Read their website and the profit share (added in phases B-D).
- Full backend suite: 446 passed, 1 skipped. Whole e2e suite (10 s wait): 46 of 59 passed; the 13 others timed out while `next dev` was slow to send a page (traces: 5-13 s, or not finished; every API call under 0.5 s; no server errors). With a 60 s wait 18 of the 19 tests in those 10 files passed.
- The one left, `hospital-profile.spec.ts`, failed even with 60 s: the profile was saved with the old name and address (the server keeps them: checked through the API). The edit form updated with `setF({ ...f, … })`, a copy of the form from an earlier render; on a busy page that can put back what was typed. Now `setF(cur => …)` (`app/admin/hospital/page.tsx`); the test passed 3 times in a row after the fix (it also passed twice before it, so the race isn't proven, only made impossible). Nine other forms use the old pattern and are unchanged.

#### Phase D: profit share (2026-12-04)

- On a connection's details page (both sides), **Profit share**: either side proposes the hospital's percentage, the other accepts or declines (a note to decline), the proposer may withdraw it. An accepted one applies to bills made from then on and replaces the one before; older bills keep their percentage (`providers.ShareAgreement`, one waiting and one agreed per link, 0–100 %, database rules).
- The "automation agent" is Celery: a save signal on every pharmacy sale and lab bill (made, edited, paid, reopened, cancelled) queues a job once the change is committed, which works the bill's share out again (`providers/shares.py`, `signals.py`, `tasks.py`; `providers.ShareEntry`, one per bill). Accepting an agreement queues the same for the link's bills since then. Pharmacy: a % of the sale's profit (price − batch cost, less discounts; units without a purchase price left out). Lab: a % of the bill, counted once paid (a pending bill shows what it will be; cancelled: not counted).
- Both sides see each bill's two shares and the totals; the pharmacy's profit (the base) only itself. A share can't be deleted on its own agreement (RESTRICT), but deleting the business removes them together.
- Note: from the hospital's share and the percentage, the profit can be worked out (share ÷ %).
- Tests: `providers/test_shares.py` (3); providers, pharmacy, labs, billing 102 pass; e2e `profit-share.spec.ts` (with the real Celery worker).

#### Phase C: reading their websites (2026-12-04)

- A place from OpenStreetMap with a website gets **Read their website** on the map. One read per place at a time, a read copy is kept 24 h (failed or blocked: 1 h), 10 presses per patient per hour (`providers/place_sites.py`). It is never automatic, so browsing the map never reads real websites.
- The job (`scraper.tasks.read_place_site_task`, `scraper` queue) reuses the hospital scraper's safety: no private addresses, robots.txt, same site only, at most 4 pages (contact, timings, tests, prices, services), no logins. `browser.fetch_pages` takes `useful` and `use_sitemap` (hospitals unchanged). Rules only, never AI: phones, hours, address, services (home collection, home delivery, 24 hours, online reports, NABL, health packages, online orders, insurance), and for labs tests with prices. Saved in `place_website` with the source page and read time; shown as information only, never bookable; its phone fills the Call button when the map has none.
- Test target: mock pages `backend/scraper_mock/site/lab/` and `pharmacy/`; `e2e_setup` adds the map lab "E2E Mock City Labs" whose website is the mock lab page (`e2e_cleanup` removes it). Tests: `providers/test_place_sites.py` (address lookups faked, the real safety check runs), e2e `place-website.spec.ts`.

#### Phase B: patient map page (2026-12-04)

- Patient menu **Pharmacies & Labs** (`/patient/places`, `components/PlacesMap.tsx`): Near me or a city, within 1–20 km, All / Pharmacies / Labs, a name filter; a list nearest first beside an OpenStreetMap map. While new squares load it looks again every 5 s (8 times at most).
- Each place: kind, distance, address, hours, and a label: **On MediConnect** (approved: Book a test / Check medicine stock), **Not verified by MediConnect** (signed up, not approved: call or visit), **From OpenStreetMap** (call or visit). Call (the first number when several are listed), Website, Get directions, Show on map.
- API `GET /api/places/nearby/` and `/api/places/city/` (`providers/patient_places.py`; signed-in users): signed-up businesses with a pin (approved or not) and OpenStreetMap places, an OpenStreetMap copy of a signed-up business shown once; never a business's email; inputs checked, at most 50 results.
- Tests: `providers/test_patient_places.py`; e2e `places.spec.ts` (stays inside one loaded square, so it never calls OpenStreetMap).

#### Phase A: OpenStreetMap import (2026-12-04)

- New tables `map_place` (`providers.MapPlace`: kind, OpenStreetMap id, name, address, pin, phone, website, opening hours) and `place_tile`. No existing table changed; the hospital import is untouched.
- `providers/places.py` works like the hospital directory: ~11 km squares, refreshed every 24 h, one background job per square, never twice (`scraper.tasks.sync_place_tile_task`, normal worker); Overpass query in `scraper/overpass.health_places_in_box`. `same_place()` tells an OpenStreetMap entry and a signed-up business apart (same distinctive name within 200 m).
- Checked against the real OpenStreetMap: central Chennai (square 130_802) gave 137 places, 123 pharmacies and 14 labs; only 6 list a website and 11 a phone.
- Tests: `providers/test_places.py` (OpenStreetMap faked).

### Hospital ↔ pharmacy / lab connections (started 2026-12-01, branch `feature_connections`)

Owner request: a hospital connects with pharmacies (**Connect Pharmacy**) and labs (**Connect Labs**); once connected, each side sees the medicine purchases / lab tests of that hospital's patients (only those, never other hospitals' or walk-in customers). Owner decisions: either side may ask, the other accepts or declines; "from this hospital" = prescriptions the hospital or its doctors added and tests its doctors recommended (the hospital saved on each when it's made); profit stays private to the pharmacy or lab; lab money comes from its bills (billed, received, pending).

- [x] Phase 1 — Connections (below)
- [x] Phase 2 — The hospital saved on prescriptions and test recommendations (below)
- [x] Phase 3 — Pharmacy report (pharmacy and hospital views) (below)
- [x] Phase 4 — Lab report (lab and hospital views) (below)
- [x] Phase 5 — Chatbot, README, e2e and full runs (below)

#### Phase 5: wrap-up (2026-12-02)

- The chatbot's hospital, lab and pharmacy guides explain the **View details** pages (read-only; no new tools).
- Full backend suite (2026-12-01): 430 passed, 1 skipped. Whole e2e suite (2026-12-02): 57 of 59 passed. The other two, `payments.spec.ts` and `staff-pages.spec.ts`, timed out while `next dev` compiled a page (traces: about 10 s for the page). On reruns `staff-pages` passed; `payments` failed twice more at the 10 s limit, then passed twice with a 60 s limit.
- Pharmacy report fix (2026-12-02): each sale keeps its own hospital (`Sale.rx_hospital`, pharmacy 0004/0005; backup taken first), so it stays in the report if the patient deletes the prescription; a prescription shows only to a side that may still see it (`records_visible_to`). Backend after the fix: 433 passed, 1 skipped. Known limit: labs have no profit figure (no cost per test): Received / Pending instead.

#### Phase 4: the lab report (2026-12-01)

- Clicking a connected lab (hospital, **Connect Labs → View details**, `/admin/connect-labs/<id>`) or a connected hospital (lab, **Connected Hospitals → View details**, `/lab/hospitals/<id>`) opens the details: test requests, in progress / completed, patients, total revenue, and each request with the patient (name, ID), tests and prices, the recommending doctor, the **test status** (In Progress / Completed / Cancelled), the **payment status** from its lab bill (Pending / Completed, or no bill yet) and the **lab report** (open / download).
- "Referred by the hospital" = orders booked from a recommendation by one of its doctors (`LabRecommendation.hospital`, phase 2). Walk-ins, patients' own bookings and other hospitals' referrals are never included. Only while connected, own links only.
- **Money** (labs record no cost per test; owner decision): total revenue = the order's live bills, for both sides; **Received** (paid bills) and **Pending** (unpaid) only on the lab's view (that card was removed on 2026-12-16 at the owner's request; each bill still shows Pending / Completed).
- Code: `labs/hospital_report.py`, `components/LinkReport.tsx` (`LabLinkReportPage`). Tests: `labs/test_hospital_report.py`, e2e `lab-link-report.spec.ts`.
- Walk-ins (2026-12-02): when a walk-in's prescription names a connected hospital, the lab picks it in **Prescription from** on the walk-in order form (`LabOrder.referred_by_hospital`, labs 0007; backup taken first). The order then counts in that hospital's report, marked "recorded by the lab"; the patient sees it on their order. Only hospitals the lab is connected with are accepted.

#### Phase 3: the pharmacy report (2026-12-01)

- Clicking a connected pharmacy (hospital, **Connect Pharmacy → View details**, `/admin/connect-pharmacy/<id>`) or a connected hospital (pharmacy, **Connected Hospitals → View details**, `/pharmacy/hospitals/<id>`) opens the details: medicine orders, patients, medicines sold, total sales, and each order with the patient (name, ID), medicines, the prescription (open / download) and the payment status (**Completed**, or Cancelled: pharmacy sales are paid at the counter).
- Only sales filled against a prescription from that hospital or its doctors (`issued_by_hospital`, phase 2); sales without a prescription and other hospitals' prescriptions are never included. Only while connected (403 otherwise), each side its own links only (404).
- **Profit only on the pharmacy's view**: price − the purchase price of the batch each unit came from (first to expire first), less discounts; units whose batch has no purchase price are left out and counted.
- Code: `pharmacy/hospital_report.py`, `report/` on both link APIs (`providers/links.py`), `components/LinkReport.tsx`. Tests: `pharmacy/test_hospital_report.py` (what counts, the profit sum, the hospital never sees profit, connected-only, own links only), e2e `pharmacy-link-report.spec.ts`.

#### Phase 2: the hospital saved on prescriptions and test recommendations (2026-12-01)

- `MedicalRecord.issued_by_hospital` and `LabRecommendation.hospital` (new nullable fields; database backup taken first). Set when the record or recommendation is made: the uploading hospital, or the hospital the doctor works at **then**, so a doctor moving later doesn't move history. Patients' and labs' own uploads come from no hospital.
- Existing rows were filled in by data migrations (`records 0008`, `labs 0006`): a hospital's upload → that hospital; a doctor's → the doctor's current hospital (the best known).
- Shown as `issued_by_hospital_name` on records and `hospital_name` on recommendations. Test: `staff/test_patients.py` (hospital upload, doctor prescription and recommendation, the doctor moving, a patient's own upload).

#### Phase 1: connections (2026-12-01)

- New table `hospital_provider_link` (`providers.HospitalLink`): status pending / connected / declined / withdrawn / disconnected, who asked, the message, the decline note, the disconnect reason. **One open link per hospital and business** (a partial unique constraint in PostgreSQL); a pharmacy or lab may connect with several hospitals. Separate from "Belongs to" (`Provider.hospital`) and from MediConnect's own approval, which are unchanged.
- Rules (`providers/links.py`): the hospital must be connected with MediConnect; any signed-up pharmacy or lab may take part, approved by MediConnect or not (owner decision 2026-12-04); the side that didn't ask accepts or declines (a note is needed); the asker may withdraw while it waits; either side may disconnect (a reason is needed); rows are locked while they change. The other side is notified each time.
- API: hospital `/api/hospital-admin/provider-links/` (`?kind=pharmacy|lab`, `directory/`, `<id>/accept|decline|cancel|disconnect/`); lab or pharmacy `/api/provider/hospital-links/` (the same actions).
- Pages: hospital **Connect Pharmacy** (`/admin/connect-pharmacy`) and **Connect Labs** (`/admin/connect-labs`); lab and pharmacy **Connected Hospitals** (`/lab/hospitals`, `/pharmacy/hospitals`): Requests for you, Connected, Find, Sent requests, Past. Chatbot guides follow the menus.
- Tests: `providers/test_links.py` (both directions, notes and reasons, only connected businesses, only your own links, the database rule), e2e `connections.spec.ts`.

### Lab and pharmacy plan (started 2026-11-30, branch `feature_lab_pharmacy`)

Owner request: two new roles. A **lab** keeps its employees and uploads patients' lab reports, which appear in the patient's medical records. A **pharmacy** (medical shop) keeps its employees, its medicine stock and where each medicine sits on the shelves (rack, row, column).
Owner decisions: labs and pharmacies are **their own businesses** (own sign-up; the platform admin approves them, like hospitals; they may say which hospital they belong to). **Limited record access**: a lab sees only the reports it uploaded, a pharmacy only prescriptions, and every view is logged.

- [x] Step 1 — Roles and accounts (below)
- [x] Step 2 — Lab reports into the patient's medical records (below)
- [x] Step 3 — Lab test catalog, orders, result values and trends (below)
- [x] Step 4 — Home sample collection (below)
- [x] Step 5 — Lab bills and dashboard (below)
- [x] Step 6 — Pharmacy medicines, shelves and batches (below)
- [x] Step 7 — Pharmacy sales, bills, expiry and low-stock alerts (below)
- [x] Step 8 — Prescription fill (below)
- [x] Step 9 — Medicine finder for patients (below; removed 2026-12-08 at the owner's request)
- [x] Step 10 — Chatbot tools for labs and pharmacies (below)

#### Patient Prescription & Tests: the doctor adds a prescription (2026-12-01)

- The doctor's **Recommend Tests** page became **Patient Prescription & Tests**: the Patient ID is typed once, then **Add a prescription** (the doctor's PDF or photo, optional title and note) and **Recommend tests** sit side by side, with "Prescriptions you added" and "Tests you recommended" below.
- The prescription is a normal record of type *prescription* uploaded by the doctor (`records/prescriptions.py`, `GET`/`POST /api/records/prescriptions/`; no new table). Prescriptions stay uploaded files: typed treatment notes remain removed. The patient sees it in My Medical Records ("Uploaded by Dr. …") and is notified; **a pharmacy that enters the patient ID sees it** with the patient's other prescriptions (the existing Step 8 rule), and can fill it. If the patient deletes it, it's gone for everyone.
- Long menu names now wrap onto two lines instead of being cut.

#### Doctors recommend tests; patients pick the lab (2026-12-01)

- **Why:** in real life the doctor writes "take these tests" and the patient goes to a lab of their choice. So a doctor no longer places a lab order at a lab they pick.
- **Doctor:** the menu item **Recommend Tests** (was Lab Orders). The doctor enters the Patient ID and the test names (suggestions from the tests labs on MediConnect offer; any name may be typed) and an optional note. Each recommendation shows its progress: waiting for the patient, booked at the lab, report ready. The doctor is told when the patient books it and when the report is ready, and can withdraw one while it waits.
- **Patient:** **Lab Tests** shows "Recommended by your doctor". **Book at a lab** ticks the matching tests at the lab they choose, and says when that lab doesn't list one. **Done elsewhere** closes it and tells the doctor.
- **Data:** a new table `lab_recommendation` (`labs.LabRecommendation`, `labs/recommend.py`); booking links the order. Orders doctors placed before stay as history. API: `/api/labs/recommendations/` (+ `close/`), `/api/labs/test-names/`; `POST /api/labs/orders/` is for patients only and takes `recommendation`.
- Tests: `labs/tests.py` (the whole flow, privacy, no double booking, nothing half-saved), e2e `lab-recommend.spec.ts`.

#### Step 10: chatbot tools for labs and pharmacies (2026-11-30)

- The assistant now answers a lab's and a pharmacy's own questions from their data. It is **read-only**, like every chatbot tool: it never sells, cancels, uploads or changes anything.
  - **Lab** (`chatbot/lab_tools.py`):
    - `lab_summary`: orders to do by step, today's work, average time to report, money;
    - `lab_orders`: open orders or one status;
    - `lab_home_visits`: a day's visits;
    - `lab_tests_catalog`: tests, prices, values and normal ranges;
    - `lab_bills`: unpaid and paid this month.
  - **Pharmacy** (`chatbot/pharmacy_tools.py`):
    - `pharmacy_summary`;
    - `find_on_shelf`: "where is Dolo 650?" → `A-3-2`, with units in stock and the next expiry;
    - `low_stock`;
    - `expiring_stock`: within N days, at most 180, plus expired units;
    - `pharmacy_sales`: a day's bills, total, payment methods, most sold.
- **Same numbers as the pages**: the dashboards' counting moved into `labs.views.lab_dashboard()` and `pharmacy.views.pharmacy_dashboard()`, which both the pages and the chat use.
- **Own data only**: each tool re-checks the account's own lab or pharmacy, and `run_tool` refuses any tool outside the role's list. A lab can't use pharmacy tools, and patients can't use either.
- **Nothing private goes to the chat**: chat messages go to OpenAI, so the tools never send a patient's address, phone, health details or files. Names, patient IDs, tests and statuses only.
- **Fixed on the way**:
  - Since Step 1, the chat window treated lab and pharmacy accounts as patients: patient intro, patient example questions and the "Share my location" option. It now has its own intro, subtitle, placeholder and example questions for each ("Where is Dolo 650?", "Which bills are unpaid?").
  - Normal ranges in the chat said "70.000–100.000"; they now say "70–100".
- **Tests**:
  - `chatbot/test_provider_tools.py`: 3 tests, covering each tool against real rows, nothing private in the results, another lab or pharmacy seeing only its own, and each role limited to its own tools.
  - `providers/tests.py` was updated (labs and pharmacies now have tools).
  - The full backend suite passes (416, 1 skipped).
  - e2e `pharmacy.spec.ts` checks the pharmacy's assistant shows its own example questions. `chatbot.spec.ts` still passes.

**The lab and pharmacy plan is complete (Steps 1–10).**

#### Step 9: medicine finder for patients (2026-11-30; removed 2026-12-08, see above)

- **Find a medicine** (patients, `/patient/medicines`):
  - The patient types a brand or generic name; spelling mistakes are fine ("paracetmol", "crocn").
  - **Near me** shares the browser's location for that search, within 2–50 km. Or they type a **city** (no location needed).
  - They see the connected pharmacies that have it, with **"In stock" only (never the number of units)**, the price per unit, distance, phone, **Get directions** (Google Maps, using the pin) and a **map** (the hospital map, reused).
  - Rx medicines say "bring your prescription". The page reminds patients to call before going.
- **How it works** (`pharmacy/finder.py`, `GET /api/pharmacies/find/?q=&lat=&lng=&radius_km=&city=`):
  - A new Elasticsearch index **`medicines`** holds names only (brand, generic, maker; never stock), kept in sync by signals and the Celery task `index_medicine_task`; `rebuild_all` includes it.
  - Matches allow typos, partial typing, brand ↔ generic (the generic name is indexed with each brand) and synonyms. New synonyms: paracetamol/acetaminophen, salbutamol/albuterol, adrenaline/epinephrine.
  - **PostgreSQL decides what's there**: connected pharmacies only (unconnected ones stay invisible), active medicines, unexpired batches with units left.
  - **PostGIS** handles distance: the input is validated, the radius is at most 50 km, results are sorted closest first, at most 50 pharmacies.
  - If Elasticsearch is down, a plain database search is used (`degraded: true`, the page says "simple search for now").
- **The pharmacy's map pin**: Pharmacy (and Lab) profile → **Map pin**. A pin a business sets itself counts as confirmed (`location_verified`), the same rule as hospitals. The profile API takes `latitude`/`longitude`.
- **Fixed on the way**: creating a search index could fail with "index already exists" when a rebuild and a Celery worker created it at the same moment. `create_index` now accepts that the other process won. This was seen in `e2e_setup`.
- The Celery worker and Beat were restarted to load the new indexing task.
- `HospitalMap` takes `viewHref`: `null` hides "View hospital" for pharmacies.
- **Chatbot**: the patient guide explains Find a medicine; the pharmacy guide explains the map pin.
- **Tests**:
  - `pharmacy/test_finder.py`: 8 tests, against real test indexes. They cover near me (closest first, radius, never counts), sold-out / expired / switched-off medicines not found, typos / brand / generic / synonym, city without location, input checks, the 50 cap, the fallback without Elasticsearch, and a pharmacy's own pin.
  - The full backend suite passes (413, 1 skipped).
  - New e2e `medicine-finder.spec.ts`: a connected pharmacy pins itself; the patient finds it "near me" with a typo (the browser location is faked) and by city.

#### Step 8: prescription fill (2026-11-30)

Migration `pharmacy 0003` (`Sale.prescription`).
- **Prescriptions page** (`/pharmacy/prescriptions`):
  - The pharmacy enters a patient ID and sees **only that patient's prescriptions**: the ones the patient keeps, never their other records or health details. This follows the owner's "limited access" decision.
  - The patient's name, ID, age and gender are shown, to be sure it's the right person.
  - **Open** shows a prescription in the page.
  - Every lookup and every file opened is in the patient's **Access history**, under a new **Pharmacies** filter. Lookups are throttled like doctors' lookups.
- **Fill this prescription** opens the counter with the patient and the prescription linked (a "Filling … for patient …" banner, with **Unlink**).
  - **Rx medicines need no "prescription seen" note when a prescription is linked.** The written note still works for paper prescriptions.
  - The bill names the prescription and appears in the patient's My payments.
  - The prescription then shows **"Filled here"** with the bill number, the medicines and the amount. Each pharmacy sees only its own fills.
- **Rules**:
  - Only a prescription-type record the patient keeps can be linked.
  - It must belong to the sale's patient; with a linked prescription, the sale's patient is taken from it.
  - `records_visible_to` gives a pharmacy only prescriptions; labs still never see them.
- **API**: `/api/pharmacy/patients/<patient_id>/prescriptions/`; `POST /api/pharmacy/sales/` takes `prescription`.
- **Chatbot**: the pharmacy guide explains filling prescriptions; the patient guide says a pharmacy sees only prescriptions.
- **Tests**:
  - `pharmacy/test_prescriptions.py`: 4 tests, covering prescriptions only (no scans, no hidden records, no health details) with logging, linking the sale and "filled here" per pharmacy, the link rules, and labs still blind to prescriptions.
  - The full backend suite passes (405, 1 skipped).
  - New e2e `pharmacy-prescription.spec.ts`: the patient uploads a prescription, the pharmacy finds it by ID, fills it without a note, it shows "Filled here", and the patient sees the pharmacy's look and the bill.
  - **The whole e2e suite passes: 54/54.** The lab results test and this test now delete, at the end, the records they add to the shared E2E patient, which `records.spec.ts` expects to have none.

#### Step 7: counter sales, bills and daily stock alerts (2026-11-30)

Migration `pharmacy 0002`; rules in `pharmacy/sales.py`.
- **The counter** (Sales & bills, `/pharmacy/sales`):
  - Type a medicine: the matches show their shelf place and stock. Add it and set the quantity.
  - Optionally give a **patient ID**, so the bill also appears in the patient's **My payments**, and/or a customer name.
  - Then a discount, the payment method, and **Sell**.
  - Prescription (**Rx**) medicines need "**Prescription seen**" (doctor, date); the Sell button stays off until it's filled. Step 8 will link the patient's uploaded prescription.
  - Every sale prints as a bill (the slip view).
  - **Cancel** needs a reason and puts the units back.
- **First-expiry-first-out**:
  - A sale takes units from the unexpired batch that expires soonest, then the next. **Expired stock is never sold.** A sale bigger than the unexpired stock is refused, and nothing is taken.
  - Each line remembers which batches it used (`SaleItemBatch`), so cancelling puts the units back into exactly those batches. A batch that has been sold from can't be deleted.
- **Integrity in PostgreSQL**, as for appointments: one transaction per sale, the pharmacy row locked (one bill number at a time, e.g. `LP-2026-0001`), and every batch it touches locked (`select_for_update`). A batch's quantity can never go below zero (a database check).
  - A test runs two real threads that sell the last 3 units at the same moment: one sale goes through, the other is refused, and stock ends at 0.
- **Daily stock alerts** (`pharmacy.tasks.stock_alerts`, Celery Beat at **08:00** every day):
  - One "Stock check" notification per pharmacy account: what is low or out of stock (by name), batches expiring within 30 days and within 90 days, and expired units to take off the shelf.
  - Nothing is sent when all is well.
  - The worker and Beat were restarted to load it.
- **Patients**: My payments has a **Pharmacy bills** list (when they gave their patient ID), and they get a "Pharmacy bill" notification.
- **Pharmacy dashboard**: sales today and this month (cancelled sales not counted).
- **Fixed on the way**: picking a medicine at the counter could wipe what was typed next, while its price was loading.
- **API**: `/api/pharmacy/sales/` (+ `cancel/`), `/api/pharmacy/my-bills/` (patients).
- **Tests**:
  - `pharmacy/test_sales.py`: 7 tests, covering first-expiry-first-out with expired stock left untouched, cancel restoring the same batches, the Rx note and the patient's bill, sale rules and privacy, the database's below-zero guard, the two-thread race, and the daily alert text (and silence when all is well).
  - The full backend suite passes (401, 1 skipped).
  - New e2e `pharmacy-sales.spec.ts`: sell 8 (5 from the batch expiring first + 3 from the next), the Rx sale waits for the note, cancel restores stock, the patient sees and opens the bill. `pharmacy.spec.ts` still passes.

#### Step 6: pharmacy medicines, shelves and stock batches (2026-11-30)

New app `pharmacy` (migration `pharmacy 0001`; API under `/api/pharmacy/`, pharmacy accounts only, each limited to its own data).
- **Racks** (Shelves page, `/pharmacy/shelves`):
  - A name (e.g. A, Fridge) and its size in rows × columns of boxes (1–30 each).
  - A place is written **rack-row-column**, e.g. `A-3-2` = rack A, 3rd row from the top, 2nd box from the left. Several medicines may share a box.
  - The page draws the rack **box by box**. Clicking a box lists what's in it; boxes with low stock say so.
  - **Find a medicine on the shelves** searches brand, generic name or maker, and "Show on rack" **lights up the box**.
  - A rack can't shrink below a medicine on it, or be deleted while it holds medicines.
- **Medicines** (`/pharmacy/medicines`):
  - Each has a brand name, generic name, strength, form, maker, what one unit is (tablet, strip, bottle…), price per unit, a "warn when stock is at" level, **needs a prescription** (shown as **Rx**), stocked or not, and its place.
  - The same name + strength + form can't be added twice.
  - Filters: Low stock, Expiring in 30 days, Expired stock, No place yet, Not stocked.
  - A medicine with stock left can't be deleted; switch it off instead.
- **Stock batches**:
  - **Receive stock** with the batch number, expiry date, units, cost per unit and supplier. Batches are listed first-to-expire first, ready for Step 7's sales.
  - **Stock counts only unexpired batches.** Expired units are shown separately and never count.
  - A count can be corrected, e.g. after a stock check, but units left can never exceed units received.
- **Database checks**:
  - a rack's name is unique per pharmacy, and its size is 1–30;
  - a medicine is unique per pharmacy (name, strength, form), its price is ≥ 0, and its place is all three parts or none;
  - a batch number is unique per medicine, and units left ≤ units received.
  - Medicines **restrict** deleting their rack, but deleting the pharmacy removes everything together.
- **Pharmacy dashboard** (`/api/pharmacy/dashboard/`): medicines stocked (and how many have no place), low and out of stock, units expiring in 30 days, expired units.
- **Menu**: Medicines and Shelves replace "Medicines & shelves (Soon)". The chatbot's pharmacy guide explains them.
- **Tests**:
  - `pharmacy/tests.py`: 6 tests, covering racks and places, the box grid, batches/stock/expiry and filters, find + dashboard, privacy between pharmacies and roles, and the database checks.
  - The full backend suite passes (394, 1 skipped).
  - New e2e `pharmacy.spec.ts`: add a rack, a medicine at A-3-2 and a batch of 100; "paracet" lights up box A-3-2; the dashboard counts it.

#### Step 5: lab bills and the lab dashboard (2026-11-30)

Migration `labs 0003`; rules in `labs/billing.py`.
- **Bills** follow the hospital payment-slip rules and reuse their money checks and line cleaning (`billing/services.py`):
  - **Make bill** on an order creates a pending bill with one line per test, at the price copied onto the order.
  - On the new **Bills** page (`/lab/bills`) the lab adds lines (e.g. Home collection), a discount and a note, then marks it **paid** with a method (cash, UPI, card, insurance, other).
  - A paid bill is locked; **Set back to pending** needs a reason, which stays on the bill. A pending bill can be cancelled, and then a new one can be made.
  - Numbers run per lab and year, e.g. `CD-2026-0001`, made under a lab-row lock.
- **Database checks**: a number is unique per lab; one live (not cancelled) bill per order; amounts ≥ 0; a paid bill has a method and a date.
  - A bill **restricts** deleting its order or lab on their own, but deleting a patient still removes their orders and bills together. `e2e_cleanup` deletes test bills first.
- **Printing**: the API returns a bill in the same shape as a hospital slip, so the slip view prints it unchanged (`/lab/bills/<id>`, `/patient/payments/lab/<id>`).
- **Patients**: **My payments** now has a **Lab bills** list, and each order shows its bill. Patients are notified when a bill is made and when it's paid. A doctor never sees the patient's bills.
- **Lab dashboard** (`/api/lab/dashboard/`), counted from the lab's own rows only:
  - orders to do (waiting for a sample / in the lab), today's samples, reports and new orders, home visits today;
  - **average time from sample to report** (last 30 days);
  - paid this month, waiting to be paid, finished orders not billed yet;
  - reports ready per day (last 14 days, a `BarChart`) and the 5 most ordered tests this month.
  - This replaces Step 2's small row of report counts.
- **Chatbot**: the lab guide covers Bills and the dashboard; the patient guide mentions lab bills.
- **Tests**:
  - `labs/test_bills.py`: 5 tests, covering the default lines and the patient's view, edit / pay / reopen / cancel / new number, privacy and input checks, the database guards (including deleting a patient), and dashboard numbers from real rows.
  - The full backend suite passes (388, 1 skipped).
  - New e2e `lab-bills.spec.ts`: make a bill from an order, add a line and a discount, mark it paid by UPI, print it, the dashboard counts it, the patient sees it in My payments.
  - `lab.spec.ts`, `lab-home.spec.ts` and `payments.spec.ts` still pass.

#### Step 4: home sample collection (2026-11-30)

Migration `labs 0002`; rules in `labs/home.py`.
- **The lab's Home collection page** (`/lab/home`):
  - Weekly **collection hours**: day + from/to with AM/PM (the duty schedule's `TimeSelect`); several blocks a day are allowed, but not overlapping.
  - **Upcoming visits**, grouped by day, with the patient's address and phone, the tests and the collector. **Past** shows done and cancelled visits.
  - In the Test catalog, each test says whether "Sample can be collected at home".
- **Slots**: the hours are cut into 30-minute times, from 2 hours ahead up to 14 days ahead.
  - A time is free while one of the lab's **collectors** has no visit then. Collectors are the phlebotomists and lab technicians working there that day.
  - Booking picks the first free collector.
- **Integrity in PostgreSQL**, as for appointments:
  - Booking locks the lab row and checks the time again.
  - A partial unique constraint refuses the same collector twice in one slot, and a second live visit for one order.
- **Patients**:
  - When ordering (only if the lab has hours and **every** chosen test allows it), they tick "Collect the sample at my home" and pick a day, a time, their address and phone. The order and the visit are saved together, or neither is.
  - For an open order a doctor placed, they use **Book home collection** on the order. **Cancel home visit** keeps the order.
  - The address and phone are shown only to the patient and the lab. The ordering doctor sees the time only.
- **The lab**:
  - **Sample collected** marks the visit done, and fills in "collected by" with the home collector.
  - "Can't make the home visit" cancels just the visit, with a reason the patient sees.
  - Cancelling the order also cancels its visit.
  - Notifications go to the lab when a visit is booked or cancelled, and to the patient when the lab cancels.
- **Lab dashboard**: "Home visits today". **Chatbot**: the patient and lab guides explain home collection.
- **API**:
  - `/api/labs/<lab>/home-slots/?date=`
  - `/api/labs/orders/` with `home: {slot_start, address, phone}`
  - `/api/labs/orders/<id>/home/` (POST to book, DELETE to cancel)
  - `/api/lab/home-hours/` (GET/PUT), `/api/lab/home-visits/?when=`, `/api/lab/orders/<id>/home-cancel/`
- **Fixed on the way**: on phones, the Lab tests, Lab orders and Patient reports pages could become wider than the screen. Their two-column grids now have an explicit single column on small screens.
- **Tests**:
  - `labs/test_home.py`: 8 tests, with the clock frozen at 09:00. They cover the slot rules, booking with the order, one collector never booked twice (and a second collector adding room), the database guard, the booking rules (nothing left behind when one fails), booking later, cancelling and rebooking, collecting, the lab cancelling, the hours editor, and the address hidden from doctors.
  - The full backend suite passes (383, 1 skipped).
  - New e2e `lab-home.spec.ts`: the lab sets its hours in the app, the patient books a home visit, the lab sees it and marks the sample collected. `lab.spec.ts` still passes.

#### Step 3: lab test catalog, orders, results and trends (2026-11-30)

New app `labs` (migration `labs 0001`; rules in `labs/services.py`):
- **Test catalog** (`/lab/tests`):
  - Each test has a name, code, sample type, price, hours to result, preparation (shown to patients) and a "taking orders" switch.
  - Each test lists the **values it measures**, each with a unit and a normal range.
  - Database checks: a name is unique per lab, the price is ≥ 0, and a range's low limit is not above its high limit.
- **Orders** come from three places:
  - A **patient** books at a lab (Lab tests page).
  - A **doctor** orders for a patient ID (Lab orders page).
  - The lab adds a **walk-in** by patient ID (logged in the patient's access history, as in Step 2).
  - Patients and doctors see only **connected** labs, the same rule as hospitals. An unconnected lab can still take walk-ins.
- **Steps**: Ordered → Sample collected → Processing → Report ready.
  - Each step locks the order row, so two clicks can't both move it.
  - Collecting a sample gives it a sample ID, e.g. `CD-261130-003`: the lab's initials, the date and a running number. Numbers are made under a lab-row lock, and the database makes them unique per lab.
  - The lab can record who collected the sample and who checked the report (its own current employees only).
  - **Report ready** needs the report file. It goes into the patient's medical records (Step 2), and the patient and the ordering doctor are told.
  - **Cancel**: the patient or doctor can cancel until the sample is taken; after that only the lab can, and it must give a reason the patient sees.
- **Results**:
  - The lab enters values per test. Each value copies its unit and normal range from the catalog at that moment, so later catalog edits never change old results.
  - Each value is marked **Low / Normal / High**.
  - Patients and doctors see the values only once the report is ready. High and Low are written out in words, not shown by colour alone.
- **Trends**: Lab tests → "My results over time" shows each value over time, with the normal range as a shaded band (new `TrendChart` in `components/Charts.tsx`, built with the dataviz guidance).
- **Menus**:
  - Lab: Test orders, Test catalog.
  - Patient: Lab tests.
  - Doctor: Lab orders.
  - The lab dashboard shows "Test orders to do".
  - The chatbot guides cover all of these.
- **API**:
  - The lab's side: `/api/lab/tests/`, `/api/lab/orders/` (+ `collect/`, `process/`, `results/`, `ready/`, `cancel/`).
  - Patients and doctors: `/api/labs/` (connected labs and their tests), `/api/labs/orders/` (+ `cancel/`), `/api/labs/trends/`.
- `e2e_cleanup` deletes a test lab's orders first. A lab's orders protect it from deletion, because they are patients' history.
- **Tests**:
  - `labs/tests.py`: 9 tests, covering the whole journey, a doctor's order, walk-ins, the order rules, cancelling, checks on result input, sample ID uniqueness and trends.
  - The full backend suite passes (375, 1 skipped).
  - e2e `lab.spec.ts` now has 2 tests. The new one: the lab adds a test, the patient books it, the lab takes it to "Report ready", and the patient sees "▲ High" and the chart.

#### Step 2: lab reports into the patient's medical records (2026-11-30)

Owner decision: **any signed-up lab may upload**, connected with MediConnect or not, because labs keep their own records here.
- **Patient reports** page (`/lab/reports`):
  - The lab enters a patient ID and sees only the patient's name, ID, age and gender, so it can check it's the right person. It never sees health details or other records.
  - It uploads a PDF, JPG or PNG as a lab report, scan, X-ray or other (never a prescription or discharge summary).
  - It sees only the reports it uploaded itself, and can delete its own copy.
  - **Recent uploads** lists all of the lab's reports, with search by title, patient name or patient ID.
- **The patient**:
  - Sees the report in My medical records ("Uploaded by <lab>") and gets a "New medical record" notification.
  - Their doctors and hospitals can open it like any other record.
  - Each side deletes only its own copy, the same rule as hospital uploads.
  - Every lab lookup and every file it opens is in the patient's **Access history**, under a new **Labs** filter.
- **Lab dashboard**: real counts of reports this month, reports in total, and patients served.
- **Backend**:
  - `MedicalRecord.uploaded_by_provider` and `hidden_for_provider` (migration `records 0006`).
  - `records_visible_to` limits a lab to its own uploads; pharmacies see nothing yet.
  - `delete_for_provider`, and `log_access(place=…)`.
  - API: `/api/provider/patients/<patient_id>/` (lookup, logged, throttled like doctors' lookups), `.../records/` (upload), `.../records/<id>/` (delete), `/api/provider/reports/`.
- **Chatbot**: the lab guide explains Patient reports.
- **Tests**:
  - `providers/test_lab_records.py`: 8 tests, including a lab never seeing the patient's own records or another lab's, prescriptions being refused, and each side's delete.
  - The full backend suite passes (366, 1 skipped).
  - New e2e `lab.spec.ts`: a fresh lab adds an employee and uploads a report by patient ID; the patient sees it and the lab's visit, then removes it while the lab keeps its copy.
  - `records.spec.ts` and `patient-management.spec.ts` still pass.

#### Step 1: roles and accounts (2026-11-30)

- New roles `lab` and `pharmacy` (`accounts 0009`). New app `providers` (migration `providers 0001`):
  - `Provider` (table `provider`): kind, name, contact details, city, an optional pin (never invented), an optional hospital it belongs to, and `is_approved` (unapproved = invisible to patients, as for hospitals).
  - `ProviderAccount` links the login to its business.
  - `ProviderConnectionRequest`: at most one pending request per business, enforced by the database.
  - `ProviderStaff`: employees with no login. Lab roles are lab technician, phlebotomist, pathologist, receptionist, delivery and other; pharmacy roles are pharmacist, pharmacy assistant, cashier, receptionist, delivery and other. Database checks: salary ≥ 0, and the leaving date is not before joining.
- **Sign-up**: `POST /api/auth/register-provider/ {kind, email, password, name, city, phone}`. The business's email is its login, the same as hospitals. On the website: Sign up → "Lab" or "Pharmacy". `/api/auth/me/` returns `provider` ({id, kind, name, is_approved}).
- **Login**: new **Lab** and **Pharmacy** role cards. The chosen card must match the account, as for the other roles.
- **Lab / pharmacy pages** (`/lab/*`, `/pharmacy/*`):
  - **Dashboard**: real employee counts and monthly salaries, the connection box (Request connection → waiting → declined/disconnected with the reason → Ask again), and "Soon" cards for the next steps.
  - **Employees**: add, edit, mark as left or delete; search and filters.
  - **Profile**: name, phone, address, city, and the connected hospital it belongs to. A connected business can't empty its address or phone, and a change of name or city notifies the platform admin.
  - The menu shows the later steps as "Soon".
  - API: `/api/provider/overview/`, `profile/`, `connection/`, `staff/` (+ `staff/kinds/`), all limited to the account's own business (permissions `IsProvider` / `IsLab` / `IsPharmacy` in `accounts/permissions.py`).
- **Platform admin**:
  - **Connection requests** now also lists labs and pharmacies (Approve, or Decline with a note).
  - New page **Labs & pharmacies** lists connected ones with **Disconnect** (a reason is needed).
  - API: `/api/platform/provider-requests/`, `/api/platform/connected-providers/`.
- **Chatbot**: labs and pharmacies get their own role (a guide to their pages, no data tools yet). Before this they would have been treated as patients.
- `e2e_cleanup` also removes test labs and pharmacies (named "E2E …" or run by an `e2e.*` account) and the admin notifications they caused.
- **Tests**:
  - `providers/tests.py`: 13 tests, including another lab's employees being a 404, employee roles that don't suit the business being refused, and lab accounts never reaching hospital or platform pages or patient records.
  - The full backend suite passes (357, 1 skipped, before the `e2e_cleanup` test was added).
  - e2e `auth.spec.ts`: 9/9.
  - Checked against the running server: sign-up, login, staff, connection request and the refusals.
  - Checked in the browser: sign-up → dashboard → request connection → add employee → profile.

### Dashboards plan (patient / doctor / admin)

Owner decisions (2026-11-16): one admin per hospital; a doctor may open the records of any patient who has had an appointment at their hospital, and every view is logged; the logged-in pages follow the owner's reference design (the public home page keeps its own look).

- [x] Step 1 — New look (frontend only): sidebar layout, login with Patient / Doctor / Admin tabs, and the three dashboards built from existing data. Planned features show "Soon" instead of made-up numbers.
- [x] Step 2 — Medical records: patients upload reports, scans and X-rays (stored privately, downloaded only through a permission check); patient IDs; doctors open records by patient ID, with an access log.
- [x] Step 3 — Patient queue for doctors: check-in, waiting / in consultation / done, token numbers, live updates.
- [x] Step 4 — Hospital management for admins: admins linked to one hospital, staff records for doctors and nurses (join date, salary, department), patient list, staff charts.
- [ ] Step 5 — Tests, docs and push.

#### The new look (Step 1)

- Logged-in users get the dashboard layout (`components/AppShell.tsx`): a sidebar with the role's menu, a top bar with quick search, notifications and the user. Patients get a dark teal sidebar, doctors and admins a light one. On phones the sidebar slides in from the menu button. `components/AppChrome.tsx` decides which frame a page gets: login/sign-up are full-screen, `/patient`, `/doctor`, `/admin`, `/doctors` and `/hospitals` use the dashboard layout when logged in, everything else the public bar and footer.
- Menus live in `lib/nav.ts`. Planned items are greyed out with "Soon" and aren't links.
- **Hospital sign-up** (owner request 2026-11-18; phase 1 of 2): sign-up's "I am a" offers **Patient, Doctor or Hospital**, and the login page's Hospital tab links to "Create a hospital account".
  - A hospital uses MediConnect as its management software (doctors, nurses, staff, salaries, patient records), connected or not.
  - Signing up creates the manager's login plus a **private** hospital (`source=account`). Patients can't see or book it until the platform admin connects it, and the dashboard says "Not connected to MediConnect yet".
  - Owner decision: like self-registered doctors, a new hospital account can open patients' records by patient ID straight away (no verification); every view is logged and shown to the patient.
  - **Phase 2, Connect with MediConnect** (done 2026-11-18):
    - The hospital dashboard shows "Request connection": address and phone (required, saved on the hospital because patients will see them) plus an optional message.
    - The platform admin gets a notification, a **Connection requests** page (`/admin/connections`, also in "Waiting for you") and **Approve / Decline**. A decline needs a reason, which the hospital sees, and it can "Ask again".
    - Approving connects the hospital (`is_approved`, `approved_at`): patients can find it, and doctors can choose it in their profile and take bookings. The hospital's admins are notified either way.
    - Model `hospitals.ConnectionRequest` (table `hospital_connection_request`; the database allows one pending request per hospital). API: `GET/POST /api/hospital-admin/connection/`, `GET /api/platform/connection-requests/?status=pending`, `POST …/<id>/approve/` and `…/<id>/decline/` (`{note}`).
    - A connected hospital has no map pin until one is set in Django admin; we never invent coordinates.
- **Hospital Appointments: the hospital confirms first** (owner request 2026-11-18):
  - **When it applies:** at a hospital with a Hospital account, as long as its switch "Confirm bookings before they reach doctors" is **on** (the default; `Hospital.confirm_bookings`).
  - **Booking:** the slot is **held** at once, so nobody else can take it (`Appointment.awaiting_hospital`). The patient sees "Waiting for hospital" and gets an email. The hospital's admins get a notification; the **doctor gets nothing yet**.
  - **The Appointments page** (`/admin/appointments`, in the hospital sidebar) has tabs To confirm (with a count), Today, Upcoming, Past and Cancelled, plus a doctor filter and the switch.
    - **Confirm:** the booking becomes confirmed, and the doctor gets it in their list with a notification and email, as does the patient.
    - **Decline:** needs a reason. The slot is freed, and the patient sees the reason (in-app and email).
  - **Rules for unconfirmed bookings:** not in the doctor's list or queue, no check-in, no reminders, never auto-completed. If one is cancelled before a Confirm (by the patient or the hospital), the doctor never sees it, and a patient's cancellation notifies the hospital.
  - **Hospitals without a Hospital account,** or with the switch off, work as before: the booking goes straight to the doctor.
  - **API:** `POST /api/appointments/<id>/hospital-confirm/`, `…/hospital-decline/` (`{reason}`), `GET /api/appointments/?awaiting=1`, `GET/PATCH /api/hospital-admin/booking-settings/`. The hospital overview has `counts.to_confirm`.
  - **Tests:** `e2e_setup` turns the switch off for "E2E Partner Hospital"; `hospital-appointments.spec.ts` turns it on for its own test. `demo_setup` adds 2 bookings waiting at MediConnect Demo Hospital.
- Login: four tabs, **Patient | Doctor | Hospital | Admin**. Hospital is for a hospital's manager (hospital admin), Admin only for the MediConnect platform admin. An account can only log in on its own tab: e.g. a patient on the Doctor tab gets "This is a patient account… Choose the Patient tab", and nothing is saved. Show/hide password, and **Remember me** (unticked = the login is kept in `sessionStorage` and ends when the browser closes).
- Patient dashboard: next appointment, hospitals near you (asks for the location only when you click "Use my location"), MediConnect hospitals with a Book button, upcoming appointments.
- Doctor dashboard: today's appointments, visits still to see, next patient, today's schedule with status pills, today's duty hours and hospital. It refreshes when a live notification arrives.
- Admin dashboard: bookable doctors, partner hospitals, today's appointments, and hospitals and appointment requests waiting for approval.

#### Medical records (Step 2)

- **Patient ID:** every patient gets a random ID like `P483920` (`accounts.PatientProfile`, created at sign-up; existing patients got one in a migration). It's in `GET /api/auth/me/` as `patient_id` and on the records page.
- **Patients** (`/patient/records`): upload PDF, JPG or PNG files up to 10 MB with a title, type (lab report, scan, X-ray, prescription, discharge summary, other), date and notes; download and delete them; see **Who opened your records**. Files are checked by their first bytes, not just the name, so a renamed program is refused.
- **Private files:** stored in the Docker volume `record_files` (`PRIVATE_MEDIA_ROOT=/data/private_media`), outside the code folder and OneDrive, under random names. They have no public URL: the only way to get one is `GET /api/records/<id>/file/`, which checks who is asking every time and always sends it as a download. Deleting a record (or the account) deletes the file.
- **Doctors** (`/doctor/records`, or the patient-ID box on the doctor dashboard): enter a patient ID to see the patient's medical history. **The patient ID is a general ID** (owner decision 2026-11-17, replacing the first rule of "patients with an appointment at your hospital"): any doctor or admin account can open any patient's records with it, wherever the patient was treated. Lookups are limited to 30 a minute per account. Known risk, accepted by the owner: doctor accounts aren't verified, so anyone who signs up as a doctor can do this too.
- **Access log:** every doctor lookup and file download is recorded (`records.RecordAccess`: who, which hospital, which file, when) and shown to the patient. The same doctor repeating the same action within a minute (a reload) counts once. Superusers can read the log in Django admin; the records themselves aren't in Django admin.
- Admins can't open records yet: per-hospital admins arrive in Step 4.

#### Patient queue (Step 3)

On the day of a visit: **not arrived → waiting (token) → in consultation → done**. The rules are in `backend/apps/appointments/queue.py`.

- **Check-in:** the patient taps **I've arrived** on their dashboard or My appointments page (allowed from 2 hours before their slot), or the doctor checks them in from the queue (any time that day). Check-in gives the next **token** for that doctor that day (1, 2, 3… in arrival order). Each step locks the doctor's row, so two patients checking in together never get the same token.
- **Doctor's queue** (`/doctor/queue`): now consulting (with **Open records** and **Done**), waiting by token (**Call in**), not arrived yet (**Check in**), done today. Only one patient can be in consultation per doctor: the app says "mark them done first", and a database rule (`one_consultation_at_a_time_per_doctor`) guarantees it.
- **Patient's view:** token number, how many people are ahead (a count only, never who), then **It's your turn**.
- **Live updates:** "Patient checked in" goes to the doctor and "It's your turn" to the patient, as in-app notifications over the existing WebSocket (no emails: one per queue step would be spam). Pages also refresh every 30 s.
- **Doctor dashboard:** Patients waiting and Current patient (#token, consulting…), with Waiting / In progress / Completed pills in today's schedule.
- The hourly auto-complete job no longer completes patients who checked in today: if the doctor is running late, they stay in the queue until marked done or the day ends.

#### Hospital admins (Step 4)

Owner decisions (2026-11-17): hospital admins open records like doctors (with the general patient ID, logged); nurses are staff records without a login.

- **Two kinds of admin.** A **hospital admin** (since 2026-11-19: a hospital account, role `hospital`) is linked to one hospital (`staff.HospitalAdmin`). They see only that hospital's staff, patients and appointments. The **platform admin** is a Django superuser: hospital approvals, departments, requests to non-partner hospitals and other users' website lookups are platform-only. Before Step 4 any `admin` account could approve any hospital.
- **Hospital accounts (since 2026-11-19):** a hospital is an account of its own, role `hospital`, logging in with the **hospital's email** (not a person's). It is made by the hospital sign-up (hospital name, hospital email, password, city, phone), or by a platform admin in Django admin (a user with role Hospital + a **Hospital profile** entry). Before 2026-11-19 these logins had role `admin`; migration `accounts 0008` converted them, named them after their hospital and copied their email into `all_hospitals.email`.
- **Doctors / Nurses** (`/admin/doctors`, `/admin/nurses`): staff records (`staff.StaffMember`) with department, designation, phone, email, join date, leaving date and monthly salary. A doctor's record can be linked to their MediConnect doctor account (only accounts at the same hospital, one record per doctor). The database refuses negative salaries, links on nurse records, and leaving before joining. Salaries are visible only to that hospital's admins (and superusers).
- **Patients** (`/admin/patients`): everyone with a booked, confirmed or completed visit at the hospital, with visits, last and next visit, and how many records they have. **Records** opens them, and **Open by patient ID** opens any patient's history; the patient sees "(hospital admin)" in their log.
- **Staff & salary** (`/admin/salary`): monthly payroll in total, for doctors and nurses, and by department.
- **Dashboard:** total doctors, nurses and patients, today's appointments and how many are waiting, the staff chart (doctors and nurses on staff at the end of each of the last 6 months; colours checked with a colour-blindness validator, with marker shapes and end labels as a second cue), and recent activity.
- A platform admin without a hospital sees the platform overview (hospitals awaiting approval, appointment requests).

### Reference-design features, Part 1 (shared by all three users)

- **Avatar menu** (top bar): Profile & settings, Contact support, Sign out.
- **Profile & settings** (`/settings`, owner's reference design 2026-11-18):
  - Opens as a clean **read-only profile**: a header card with initials, name, account type, patient ID, Phone / Email / Copy ID tiles, "Profile X% complete".
  - Then sections with UPPERCASE headings and label → value rows: Personal information, Body, Medical, Emergency contact, Security. Empty answers show "Not added".
  - **Edit** opens one form (name and phone plus health details) with **Save changes** / **Cancel**; both go back to the profile.
  - **Change password** (under Security; current password required, weak passwords refused).
  - Doctors and admins see Personal information and Security only.
- **Health details** (patients, on Profile & settings; owner request 2026-11-18). All optional:
  - date of birth (age is worked out), gender, height, weight (with its "updated on" date), BMI (worked out), blood group;
  - allergies, long-term conditions (tick list + other), current medicines, emergency contact.
  - Allergies, long-term conditions and medicines are each a **Yes / No question**; Yes opens the details (and needs something written), No is saved as "none", so a doctor can tell "none" from "not filled in".
  - A "Profile X% complete" bar counts the 9 questions.
  - Range checks: height 30–250 cm, weight 1–300 kg, phone 7–15 digits.
  - Doctors and admins see them read-only when they open the patient's records by patient ID, with allergies first in red.
- **Forgot password?** (login page → `/forgot-password` → email → `/reset-password`): a one-time link that expires after 1 hour. The answer is the same for unknown emails, and requests are limited to 3 an hour per email address and 20 an hour per network address. Locally the email arrives in Mailpit.
- **Need help? Contact support** (sidebar card → `/support`): send a message with a topic and see your messages and replies. Support's inbox gets an email (`SUPPORT_EMAIL`). The platform admin answers in Django admin → Support requests; saving a reply marks the request answered and notifies the user. Limited to 10 an hour per user.

### Other staff (hospital accounts)

Owner request (2026-11-18): besides doctors and nurses, a hospital manages its **other staff**.
- **Menu:** Doctors · Nurses · **Other staff** · Patients · Staff & salary.
- **Roles:** lab technician, pharmacist, receptionist, office / admin staff, housekeeping, security, and **Other**, which needs a job title (e.g. "Ambulance driver").
- **Other staff page** (`/admin/staff`): the same features as Doctors and Nurses (search, working now / left, add, edit with a leaving date, delete), plus a role filter.
- **API:** `GET /api/hospital-admin/staff/?kind=other_staff` (every kind except doctors and nurses) or `?kind=pharmacist,receptionist`.
- **Dashboard:** an "Other staff" card; the payroll and recent activity include them ("New ambulance driver added"). **Staff & salary** has an Other staff card and column.
- The staff chart still compares doctors and nurses.
- **Sidebar** (owner request 2026-11-18): Doctor management · Nurse management · Staff management (other staff) · Patient management · Staff & salary. Page headings match.
- **Payroll per month** (Staff & salary, `GET /api/hospital-admin/payroll/?months=6|12`, max 24):
  - the salary cost of each month, as a bar chart (axis in lakhs, full amount on hover) and a table (staff, doctors, nurses, other staff, total);
  - a person counts in every month they worked at least one day, with their full monthly salary.
  - MediConnect stores only each person's **current** salary, so past months use today's salaries; the page says so. Raises would need a salary history to show up.
- `demo_setup` adds other staff to both demo hospitals that have a Hospital login.

### Patient management: simple list columns (2026-11-22)

Owner request: the list shows only three things per patient (plus name, ID, phone, email and Open):
- **Visit**: the patient's visit date. The hospital sets or changes it inside the patient's page in a **Visit** box under the patient's name (**Set visit date** / **Change visit date** / **Clear**; moved out of Edit details because it was hard to find; past, today or upcoming; stored on `hospital_patient.visited_on`, migration `staff 0007`, column only added). If it isn't set, today's appointment at the hospital is used, else the next upcoming one, else the last completed one. The list shows **Not set** when there's no date.
- **Visit status** (added the same day, between Visit and Records): worked out from the visit date each day: before today **Past**, today **Current**, after today **Upcoming** (`staff/patients.pick_visit`).
- **Records**: how many records **this hospital uploaded** for the patient (not the patient's own uploads, and not ones the hospital deleted).
- **Payment**: **Pending ₹X** while any slip is unpaid, **Completed** when every slip is paid, "—" without slips.
- The old Visits / Last visit / Next visit columns are gone. Tests: `staff/test_patients.py` (+1), `staff/tests.py` updated; e2e `patient-management.spec.ts` sets an upcoming date and checks the columns.

### Patient management: fixing an email (2026-11-22)

- The list keeps only **Open** (owner request: editing stays inside the patient's page, **Edit details**). An Edit button in the list was tried and removed the same day.
- The hospital can now **set or change the email** of a patient it created, as long as the patient hasn't started using the app (no password): it's what the hospital's staff typed, so they can fix it. A patient who logs in themselves (or one the hospital didn't create) keeps their own email (`staff/patients.may_edit_email`, `can_edit_email` on the patient page).
- Tests: `staff/test_patients.py` covers both cases; e2e `patient-management.spec.ts` opens the patient, edits and fixes an email typo.

### Hospital profile as a professional profile (2026-11-24)

**Hospital profile** (`/admin/hospital`) now opens read-only: a header card (name, Connected / Not connected yet badge, address, **Edit profile**), three key facts (departments, map pin, patients can book), and sections **Contact** (phone, website, login email), **Address**, **Departments** (chips) and **Location** (map + Get directions as patients see it). **Edit profile** opens the same form as before (with **Cancel**); saving returns to the profile with "Saved." e2e `hospital-profile.spec.ts` updated.

### Doctor dashboard: no comparison with yesterday (2026-11-25)

The **Today's appointments** card shows today's count and "N completed" only; the "+N / −N from yesterday" line is gone (no extra request for yesterday's list). e2e `auth.spec.ts`.

### Need help?: emergency line for patients only (2026-11-25)

The red "In a medical emergency, call 112 or an ambulance on 108. Support can't help with emergencies." box on **Need help?** (`/support`) is no longer shown to doctor and hospital accounts; patients (and the platform admin) still see it. e2e `settings.spec.ts`.

### Date filter on hospital appointments (2026-11-24)

**Appointments** (hospital) has a **Date** filter next to **All doctors**, on every tab: Any date, Today, Tomorrow, Yesterday, This week (Mon–Sun), Next 7 days, Last 7 days, This month, Last month, **On a date…** (one date box) and **Between dates…** (From / To; reversed dates still work). **Clear filters** resets doctor and date. It filters the loaded list in the browser (`lib/dateFilter.ts`, local calendar dates). e2e `appointment-date-filter.spec.ts`.

### Hospitals write their own departments (2026-11-24)

**Suggestions while typing:** under the department box, matching departments appear as you type; click one (or ↓/↑ + Enter) to tick it. Spelling mistakes and doctor-style words are tolerated (`lib/departmentMatch.ts`: "gynocologist" → Gynecology, "kardiology" → Cardiology, "pediatrician" → Pediatrics; it compares word stems with an edit distance of 1 letter per 4 typed). The last option adds the typed text as a new department. Synonyms (e.g. "skin" → Dermatology) aren't covered.

In **Edit hospital profile → Departments**, besides ticking listed departments, the hospital can type one that isn't listed (**+ Add** or Enter). On save (`new_departments` on `PATCH /api/hospital-admin/profile/`) a name matching an existing department ignoring case reuses it; otherwise it's created and joins the shared list (patients can filter by it). Names: 2–100 characters, letters/digits/spaces and `& - ( ) . / , '`. Departments a hospital writes are marked as its own (`Department.created_by`, migration `hospitals/0019`); Every department the hospital has (and every one it wrote) gets an **×** in the form (`DELETE /api/hospital-admin/profile/departments/<id>/`): it's removed from the hospital at once; a department the hospital wrote also leaves the shared list when no other hospital, doctor account or staff record uses it (staff keep their department; platform departments like Cardiology always stay in the list). Tests in `staff/test_profile.py`; e2e departments named "E2E Dept …" are removed by `e2e_setup` / `e2e_cleanup`.

### Show on map from the hospital list (2026-11-24)

Each hospital card on **Book appointment** (MediConnect hospitals, Other hospitals, Near me) has **Get directions** (Google Maps, new tab) and **Show on map** side by side (bordered buttons). **Show on map** (when the hospital has a pin): it opens the map, zooms to that hospital, highlights its pin and opens its popup (View hospital · Get directions). `HospitalMap` `FocusSelected` (zooms only when the chosen hospital changes, so the patient can still move the map), and the fit-all-pins step is skipped then. e2e `hospitals.spec.ts`.

### Get directions on the hospital map (2026-11-24)

A **hospital's page** (Book appointment → a hospital) now has **Get directions** and **Show on map** buttons next to its name (Show on map scrolls to the page's map and opens the pin) and a **Get directions in Google Maps ↗** link under its map (the popup alone was too hidden). On **Book appointment → Show map**, each hospital pin's popup also has **Get directions ↗** (Google Maps, opens in a new tab) next to "View hospital". It uses the same link as on appointments: the exact pin when the location is confirmed, else the hospital's name and address. `directionsUrl` moved to `lib/directions.ts` (still re-exported from `HospitalPlace.tsx`). e2e `hospitals.spec.ts` checks the link.

### Doctor, nurse and staff pages, like Patient management (2026-11-22)

Owner request: the lists show each person with their department up front, and **Open** shows all their details.
- **Lists** (Doctor, Nurse and Staff management), laid out in labelled columns like Patient management (name | **Role** | **Department** | **Status** | Open; stacks on phones): only the **name**, a **role** badge (Doctor, Nurse, Housekeeping, Pharmacist…; the job title for "Other"), a **department** badge, a **Working here** / **Left …** badge and **Open** (simplified the same day at the owner's request: contact number, joined date, role line and salary are inside Open). Edit and Delete moved to the person's page. Search still finds department, specialization, phone and email.
- **A person's page** (`/admin/doctors/staff/<id>`, `/admin/nurses/<id>`, `/admin/staff/<id>`; `components/StaffMemberPage.tsx`): status (Working here / Left), **Work** (role, designation, department, specialization, qualification, joined, left on, time here) and **Contact and salary** (contact number, email, monthly and yearly salary, MediConnect account), with **Edit** (the same form) and **Delete**. A doctor with a MediConnect account also shows their **MediConnect doctor profile** (specialization, qualification, experience, fee, slot length, bookable) and their **Accepted / Rejected / Waiting** appointments (`components/DoctorAppointmentsPanel.tsx`, shared with `/admin/doctors/<doctor id>`).
- New optional fields on staff records: **specialization** and **qualification** (migration `staff 0006`, columns only added). For a linked doctor, the account's values are shown when the record leaves them empty. The staff API also returns `doctor_profile`.
- Tests: 1 new in `staff/tests.py`; 298 backend tests pass; all 42 Playwright tests pass in one run (incl. queue and notes). e2e `staff-pages.spec.ts` (a nurse: add, list with department, open, details, edit salary, delete; a doctor with an account: profile and appointments).

### Payment slips — Phase 2 of 2 (screens) (2026-11-21)

- **Patient management → a patient's page → Payments:** Pending and Paid totals; **New payment slip** with lines (description, quantity, price; + Add line, remove), discount, slip date, optional visit, notes, a **live total**, and "Already paid" (with the method) for bills paid on the spot. Each slip shows its number, status badge, total and lines, with **Slip** (view/print), **Mark as paid** (method + date), **Edit** and **Cancel** while pending, and **Back to pending** (reason required) once paid.
- **Patient list:** a **Pending** column with what each patient still owes the hospital (`pending_amount` in `GET /api/hospital-admin/patients/`).
- **Printable slip** (`/admin/payments/<id>`, `/patient/payments/<id>`): hospital name, address, phone and email; slip number, date and status; patient and patient ID; the visit; lines, subtotal, discount and total; paid on/by or "Payment pending. Amount due". **Print or save as PDF** uses the browser's print dialog; print styles show only the slip, on white (`.print-area` in `globals.css`). No new library.
- **Patient:** new menu item **My payments** (`/patient/payments`): Pending and Paid totals and every slip from every hospital, each openable and printable. It has the "MediConnect is your Better Partner" top bar like the other patient pages without search.
- `e2e_setup` clears the test hospital's slips each run. e2e `payments.spec.ts`: bill the E2E patient with two lines and a discount (live total ₹1,100.00) → print page → mark paid by UPI (locked) → the patient sees it in My payments.

### Payment slips in Patient management (2026-11-21) — Phase 1 of 2 (backend)

Owner decisions: an **itemised** slip, status **Pending / Completed**, the **patient sees** their slips, a **printable** slip page, and **completed slips are locked**.
- New app `billing`: tables `payment_slip` and `payment_item`. A slip has a number per hospital and year from the hospital's initials (`EPH-2026-0001`), a date, an optional visit, lines (description × quantity × price), an optional discount, notes, and the **total worked out by the server** (a total sent by the browser is ignored). Database checks: no negative amounts, one number per hospital, a completed slip always has a method and paid date.
- **Pending** slips can be edited or **cancelled** (optional reason). **Completed** = paid with **Cash, Card, UPI, Insurance or Other** and a paid date (today by default); it's locked and can only go **back to Pending with a reason**, which stays on the slip. A slip can also be created already paid.
- The patient gets in-app notifications: "New payment slip" and "Payment received".
- API: hospital `GET/POST /api/hospital-admin/payments/` (`?patient=`, `?status=`; totals pending/completed), `GET/PATCH …/<id>/`, `POST …/<id>/complete/`, `…/reopen/`, `…/cancel/` (only patients in its list, only its own slips); patient `GET /api/payments/` and `/api/payments/<id>/` (read-only). Each slip includes the hospital's name, address and phone, and the patient's name and ID, for the printed slip. Read-only in Django admin.
- Tests: `billing/tests.py` (6); 297 backend tests pass.

### Hospital Patient management — Phase 2 of 2 (screens) (2026-11-21)

- **Patient management** (`/admin/patients`): an **Add patient** box with two tabs, **Has a patient ID** and **New patient** (first and last name, phone; email, date of birth, gender optional; the page explains that no password is needed). The list shows every patient added or with a visit, with phone, email (or "No email"), visits, records and "Added by you", and an **Open** button. Search also finds phone numbers.
- **A patient's page** (`/admin/patients/<patient_id>`): name, ID, age, gender, phone, email, whether they use the app; **Edit details** (name, phone, email if they have none, and the same health details form the patient uses); **Medical records** (all of them, "Uploaded by <hospital>" on yours, Delete only on your uploads: "The patient keeps their copy") with an **Upload a record** form; **Visits at your hospital**; **Treatment notes**; **Add to my patients** / **Remove from my patients**. Opening it is logged for the patient.
- The separate **Patient records** menu item is gone for hospitals (doctors keep theirs); old `/admin/patients/records?id=` links open the patient's page.
- **Patient side:** My medical records shows "Uploaded by <hospital>"; deleting one says "<hospital> keeps its copy".
- Shared pieces: `components/RecordUploadForm.tsx` (moved out of the patient's page, `endpoint` prop), `HealthDetailsForm` takes `load`/`save` (patient's own API by default), `RecordList` shows the uploader and asks the right delete question.
- e2e: new `patient-management.spec.ts` (new patient without email → edit details → upload; add the E2E patient by ID → upload → the patient sees and removes it → the hospital still has it and deletes its copy); `admin` and `notes` specs updated.

### Hospital Patient management: add patients, details and records in one place (2026-11-21) — Phase 1 of 2 (backend)

Owner decisions: the hospital adds **every patient who visits**, whether or not they have a MediConnect account, and manages their details and medical records inside Patient management (the separate "Patient records" menu item goes in Phase 2).
- **The hospital's patient list** = patients it added (new table `hospital_patient`) + everyone with a visit booked there.
- **Add a patient** (`POST /api/hospital-admin/patients/add/`): by **patient ID** (already on MediConnect), or **new**: name and phone, optional email, date of birth, gender. A new patient gets a patient ID but **no password and no email** (hospitals and doctors open records by ID). Without an email they get a hidden placeholder on the reserved `no-email.mediconnect.invalid` domain, which never receives mail. A patient with an email can claim the account later with "Forgot password?". A used email is refused without revealing whose it is.
- **Open a patient** (`GET /api/hospital-admin/patients/<patient_id>/`): details, health details, records, treatment notes and visits at this hospital; logged in the patient's access log, like every records view. Any patient can be opened by ID; **editing** (`PATCH`: name, phone, email if they had none, health details) and **uploading records** need the patient in the hospital's list. **Both the hospital and the patient can edit health details.** `DELETE` removes a patient the hospital added from its list (the account stays; patients with visits stay listed).
- **Records the hospital uploads** (`POST …/records/`, `DELETE …/records/<id>/`): the patient sees them in My medical records ("Uploaded by <hospital>") and gets a "New medical record" notification. **Each side's Delete removes only its own copy** (`hidden_for_patient` / `hidden_for_hospital` on `MedicalRecord`); the record and file are deleted once neither side keeps it. The hospital can delete only its own uploads; the patient can't edit a hospital upload's details. Doctors and other hospitals see what the patient keeps.
- Tests: `staff/test_patients.py` (6); 291 backend tests pass. `e2e_setup`/`e2e_cleanup` remove patients created by E2E hospitals.

### New booking flow — Phase 2 of 2 (screens) (2026-11-21)

- **Booking page** (`/doctors/<id>`): reached from a hospital's specialist list (`?via=hospital`) it sends a hospital request and says "Booking through <hospital>: the hospital accepts your request and assigns a doctor, then the doctor confirms"; reached directly it says "Personal request to Dr. …". The chatbot's booking is a personal request ("✓ Request sent! Your time is held until the doctor accepts").
- **Statuses** everywhere: "Waiting for hospital", "Waiting for doctor", then Confirmed; the patient sees "Declined by the doctor/hospital: <reason>" or "Not confirmed before the appointment time".
- **Doctor → Appointments:** requests given to the doctor are highlighted ("Assigned to you by <hospital>" / "Personal request to you") with **Accept** and **Reject** (a reason is required).
- **Doctor → Duty schedule:** new **Duty assigned for you** list (accepted appointments still ahead, and from where) and a "N requests waiting for your answer" link; the weekly hours editor stays below.
- **Hospital → Appointments:** the on/off switch is gone (a short "How bookings reach your doctors" note instead). Tabs **To assign** and **Waiting for doctors** with counts. Each request has an **Accept & assign** box: a doctor dropdown (the patient's choice first; doctors who aren't free then are greyed out; a doctor who rejected it is marked) and Decline with a reason. After a rejection it shows "Dr X rejected it: <reason>" with **Reassign**.
- **Hospital → Doctor management:** an **Appointments** button on each doctor with a MediConnect account opens their page (`/admin/doctors/<id>`) with **Accepted / Rejected / Waiting for answer** tabs (a rejection shows the reason and "now with Dr Y" after a reassignment). A box lists doctors who chose the hospital in their profile but aren't on the staff list yet.
- **Hospital dashboard:** "N bookings to assign · N waiting for doctors".
- Fixed on the way: the hospital's Appointments page re-loaded (and lost a doctor just picked) whenever a notification refreshed the logged-in user; a late, repeated load of the doctor list could also undo a doctor just picked (it's now ignored, and a pick is never overwritten); the Assign dropdown says "Choose a doctor…" instead of showing an unselected doctor.
- Results: all 37 Playwright tests pass in one full run; type check and lint clean.
- e2e: `bookAsPatient` has the doctor accept by default (`{ accept: false }` / `{ source: "hospital" }` for requests); `booking.spec` (personal: doctor accepts live), `hospital-appointments.spec` rewritten (book through the hospital page → decline one → assign → doctor rejects → reassign → doctor accepts → Duty assigned → doctor page Accepted/Rejected); `chatbot` and `search` specs updated.

### New booking flow: hospital assigns, doctor accepts or rejects (2026-11-21) — Phase 1 of 2 (backend)

Owner decisions: **how the patient booked decides who approves.**

```
HOSPITAL request (patient booked through the hospital's page):
  patient books → hospital: Accept & assign (the chosen doctor, or another free doctor of theirs) / Decline (reason)
                → doctor:   Accept → "confirmed"  /  Reject (reason) → back to the hospital: reassign or decline
PERSONAL request (patient found the doctor directly), or a hospital without a hospital account:
  patient books → doctor:   Accept → "confirmed"  /  Reject (reason) → declined, the patient is told why
```
- New fields `appointments.source` (personal / hospital) and `awaiting_doctor`; new table `doctor_rejection` (every rejection is kept, also after the hospital reassigns). Rules in `appointments/flow.py`. Migration `appointments 0008` marks bookings already waiting for a hospital as hospital requests.
- The hospital's switch **"Confirm bookings before they reach doctors" is removed** (column `all_hospitals.confirm_bookings` dropped, migration `hospitals 0018`; database backed up first). The kind of request decides the flow instead.
- The slot stays held until the request is declined or cancelled, so there's no double booking. Only accepted appointments get reminders, the queue, treatment notes, no-show and auto-complete. Requests nobody answered before their time are cancelled by a new hourly job ("Booking not confirmed", `expire_unanswered_requests`).
- API: `POST /api/appointments/` takes `source`; `hospital-confirm/ {doctor?}` = Accept & assign; `GET assignable-doctors/` (the hospital's doctors: free at that time? already rejected it?); `doctor-accept/`; `doctor-reject/ {reason}`; `?awaiting=doctor` lists requests waiting for the doctor; `GET /api/hospital-admin/doctors/<id>/appointments/` (one doctor's waiting / accepted / rejected, for Doctor management). `booking-settings/` is gone.
- Notifications: the patient is emailed for "Booking received", "Appointment confirmed" (doctor accepted), declines (with the reason) and expiry; doctors and the hospital get in-app notifications ("New appointment request", "New appointment to accept", "Doctor rejected an appointment").
- Tests: `appointments/test_booking_flow.py` (9) replaces `test_hospital_confirmation.py`; 285 backend tests pass. Phase 2 (below) added the screens.

### Doctor's "My hospital & profile" redesigned (2026-11-21)

Owner request: a professional look after editing. The page (`/doctor/profile`) used to be only an open form. Now:
- It opens as a **read-only profile**: avatar, "Dr. name", specialization · qualification, hospital, an **Accepting bookings / Not bookable yet** badge, and three key facts (experience, consultation fee as "₹700", slot length). Below: **Hospital**, **Practice details** and **About you** sections. **View public page** opens what patients see.
- If patients can't book the doctor yet, a box says why: choose a hospital, set working hours (link to Duty schedule), or the hospital isn't connected yet.
- **Edit profile** opens the form, grouped into the same sections, with **Save changes** and **Cancel**; saving returns to the profile with "Profile saved.". The page heading matches the menu ("My hospital & profile").
- No backend change. e2e `doctor-profile.spec.ts` (view, cancel, save, puts the bio back).

### Duty schedule with AM/PM (2026-11-21)

The doctor's **Duty schedule** used the browser's time box, which shows AM/PM only on some computers (it follows the system clock setting), so the owner saw 24-hour times. Each time is now three dropdowns, **hour (1–12) : minutes (5-minute steps) AM/PM** (`components/TimeSelect.tsx`), the same on every computer and phone. The API still stores 24-hour "HH:MM", so nothing else changed. The doctor dashboard's "Today's duty" panel (renamed from "Duty today") shows times as "6:00 AM – 10:00 PM". e2e `duty-schedule.spec.ts` (changes a time, checks it after a reload, puts it back).

### Small menu and search changes (2026-11-21)

- The "Emergency? Call 112 or ambulance 108" line under Need help? is now shown to **patients only** (removed from the doctor, hospital and platform admin menus).
- Patients no longer get the top-bar "Search doctors, hospitals…" box on **My appointments**, **My medical records** and **Profile & settings** (it stays on their dashboard; Book appointment has its own search). On those pages and on Book appointment, the top bar shows "MediConnect is your Better Partner" instead. Doctors and hospitals (no top-bar search at all) see that line in the top bar on every page.
- e2e `admin`, `settings` and `no-show` specs check both.

### % trends on the hospital dashboard (2026-11-21)

The five cards on the hospital dashboard now show a change in percent (green ↑, red ↓, grey → for no change), counted from real data (`GET /api/hospital-admin/overview/` → `trends`, each `{now, before, change_pct}`):
- **Doctors, nurses, other staff:** on staff today vs on the last day of last month (from join and leave dates).
- **Patients:** the hospital's patients now vs at the start of this month (by when their booking was made).
- **Today's appointments:** vs the same weekday last week ("vs 2 last Saturday"), because weekdays differ.
- When there's nothing earlier (e.g. a new hospital, or 0 before), the card says "No earlier data to compare" instead of a made-up %.
- Tests: `staff/test_trends.py` (3, clock frozen on 2026-11-21); e2e `admin.spec.ts` checks the empty case.

### Patient ID shown, locked, on the patient's profile (2026-11-21)

- **Profile & settings → Personal information** has a **Patient ID** row with a "Can't be changed" badge (the header already showed it with Copy ID).
- **Edit profile** shows the Patient ID as a locked (greyed-out) field: "Given by MediConnect; it can't be changed."
- How it's made: when a patient account is created, a signal (`accounts/signals.py`) calls `PatientProfile.for_user`, which picks a random 6-digit number with Python's `secrets` (`P100000`–`P999999`, not counting up, so it can't be guessed) and retries if the database's unique check finds it taken. It is `editable=False` and read-only in the API.
- Tests: `test_the_patient_id_can_never_be_changed` (sending a new ID to `/api/auth/me/` or `/api/auth/me/patient/` changes nothing); e2e `settings.spec.ts` checks the row and the locked field.

### Patient records: its own menu item (2026-11-21)

Owner request: opening a patient's records by patient ID is a separate feature in the left menu, not on the dashboard.
- **Hospital:** new sidebar item **Patient records** (`/admin/patients/records`, after Patient management). It was only reachable through Patient management → "Open by patient ID" (that button is removed; each patient in the list still has its own Records link).
- **Doctor:** already had **Patient records** in the sidebar; the "Quick access to patient records" box is removed from the doctor dashboard.
- **Top bar:** doctors and hospitals no longer get a "Search patient by ID" box there (owner choice); patients keep their "Search doctors, hospitals…" box.
- Nothing changed in the backend; every records view is still logged for the patient. e2e `auth`, `records` and `admin` specs now open records through the menu item.

### No-show: "Didn't come" (2026-11-21)

Owner decisions: a no-show is marked **by hand** (never automatically: hospitals that don't use check-in would see real visits counted as missed), by the **doctor or the hospital**, and the patient gets an **in-app notification**.
- New appointment status `no_show`, shown as **Missed** (red), plus `no_show_by` (doctor / hospital); migration `appointments 0007`. Rules in `appointments/no_show.py`.
- **Didn't come** (`POST /api/appointments/<id>/no-show/`): only once the visit time has started, for up to 7 days, and only if nothing shows the patient came (not checked in, never called in, no treatment note). A visit the hourly job already auto-completed can still be marked (the job can't know). **Undo missed** (`undo-no-show/`) turns it back into a completed visit within the same 7 days.
- The API tells each viewer whether they may use the buttons (`can_mark_no_show`, `can_undo_no_show`), so the page doesn't repeat the rules.
- Buttons: the doctor's **Appointments → Past** and the hospital's **Appointments** (Today / Past). A missed visit gets no "Write note" button. The patient sees "You didn't come to this visit" and a "Missed appointment" notification (no email); Undo sends "Visit no longer marked as missed".
- **Hospital Reports** count no-shows: "N missed (no-show)" under Completed visits and a **Missed** column for doctors and departments. A no-show isn't a visit, so it doesn't make someone a new or returning patient. Earlier missed visits were auto-completed and can't be told apart.
- Fixed: the appointment lists (patient, doctor, hospital) could show an old answer when reloads overlapped (switching to Past while live notifications arrive showed "No past appointments"). Only the newest request fills the list now.
- Tests: `appointments/test_no_show.py` (12), report tests updated; e2e `no-show.spec.ts` (doctor marks + undoes, hospital marks, reports count it, the patient sees it). `e2e_setup` adds the patient "Mani Noshow" with a visit two days ago.

### Chatbot answers by role (2026-11-26, all 3 phases)

Owner request: the chatbot is on the patient, doctor, hospital and admin pages, and answers for the logged-in role. Owner decision: **read-only** (it explains where to do things; it never confirms, accepts, declines or deletes).
- New `chatbot/roles.py`: per role, what the assistant is for, a short "how do I...?" guide with the real menu names, and the tools it may use. The chat loop offers only that role's tools, and `run_tool` refuses any other (a doctor's chat can't reach patient or hospital tools).
- Patient: as before, plus `my_requests` (appointment requests: status, doctor, confirmed time or decline reason) and `my_payments` (pending/paid totals and slips); `search_doctors` also lists hospital-added doctors (not bookable online, with how to request).
- Doctor: `my_schedule` (a day's appointments with the queue and who is next), `my_appointments` (requests the hospital hasn't passed on stay hidden, as in the app), `requests_waiting_for_me`, `my_working_hours`.
- Hospital (phase 2): `chatbot/hospital_tools.py`, always limited to the account's own hospital and counted like its dashboard: `hospital_summary` (staff, patients, today's appointments, waiting now, to assign, waiting for doctors, requests for hospital-added doctors, monthly payroll), `hospital_appointments` (a day's list with counts per status and per doctor), `hospital_requests_waiting`, `hospital_doctors` (department, bookable online or added by the hospital, hours and appointments that day), `hospital_payments` (pending total, paid this month, latest unpaid). Checked against ABC Hospital's real data.
- Platform admin (phase 3): `chatbot/platform_tools.py`, numbers from `analytics/services.py` like the platform dashboard; each tool re-checks `is_platform_admin`: `platform_summary` (hospital accounts, connected hospitals, patients, doctors, appointments this month, with growth, and what is waiting: connection requests, open support messages, website appointment requests), `platform_growth` (3–12 months), `connection_requests_waiting`, `support_messages_open`, `website_requests_waiting`. Checked against the real database.
- Chat window: intro, example questions, subtitle and placeholder per role; "Share my location" only for patients.
- Tests: `chatbot/test_roles.py` (7, incl. a hospital never seeing another hospital's data and a non-superuser getting no platform data); all 19 chatbot tests pass; 345 backend tests pass; e2e `chatbot.spec.ts` passes. Not yet tried with real OpenAI replies (tests use scripted ones).

### Access history page for patients (2026-11-26)

Owner request: "Who opened your records" grew long (one patient had 25 entries from just 2 accounts), so it moved to its own page with filters.
- New page **Access history** (`/patient/records/access`): every time a doctor, hospital or the MediConnect admin opened the patient's records or a file, newest first, with filter chips **All · Doctors · Hospitals** (and **MediConnect admin** only if the admin ever looked), each with its count. Older hospital entries saved as "admin" count as hospitals.
- **My records** keeps a short box: how many times the records were opened, who opened them last and when, and **View access history**.
- `GET /api/records/access-log/` now returns the latest 200 entries (was 50). Logging is unchanged: every view is still recorded.
- e2e `records.spec.ts` checks the summary, the page and the filters.

### Treatment notes removed (2026-11-26)

Owner decision: prescriptions and visit details are uploaded as files (PDF, JPG, PNG) in **Medical records** (type "Prescription"), so the separate treatment notes are removed completely.
- Gone: the doctor's **Write note / Edit note** (appointments and queue), the patient's **Visit notes**, the **Treatment notes** panel on the hospital's patient page, and **Visit notes** in the doctor's patient-ID lookup and the queue's Patient details. API `/api/records/notes/` and the `notes` field in the lookups are gone.
- Database: the `treatment_note` table is dropped (migration `records/0005_remove_treatment_note`). The one note in the dev database is kept only in the backup `mediconnect-before-removing-treatment-notes-2026-11-26-1623.dump`.
- No-show: "the patient came" now means checked in or called in (a note no longer counts).
- Tests: `records/test_notes.py` and e2e `notes.spec.ts` removed; 338 backend tests pass.

### Requests for doctors added by the hospital (2026-11-26, phase 2 of 2)

Owner decisions: the patient can **request an appointment** with a doctor the hospital added itself; the hospital may **give the visit to another doctor** (e.g. another neurologist) if one is available, and otherwise **declines with a valid reason**.
- Built on the existing `AppointmentRequest` (never a reserved slot, "Pending – not confirmed" until answered). New fields (migration `0009_request_hospital_doctor`): `for_hospital` (answered by the hospital, not the platform admin), `staff_doctor` (asked for), `assigned_doctor`, `confirmed_date`, `confirmed_time`.
- Patient: **Request appointment** on the doctor's card on the hospital page (preferred date, morning/afternoon/evening, reason, call-back phone). Only doctors patients can see may be requested.
- Hospital: an **Appointment requests** box at the top of Appointments (hidden until there are any), with in-app notifications for new and cancelled requests. **Confirm** = doctor (the one asked for by default; same-department doctors listed first, then the others), date and time, optional note: `POST /api/appointment-requests/<id>/hospital-confirm/` `{doctor?, date?, time, note?}`. It refuses a doctor who doesn't work there that day, a time that has passed, and the same doctor twice at the same time (also against their online bookings when the doctor has a MediConnect account). **Decline** needs a reason of at least 5 characters: `hospital-decline/` `{reason}`.
- Patient notifications: confirmed (doctor, department, date and time; "Dr. X isn't available, so another doctor will see you" when reassigned) or declined (with the reason). My appointments → Appointment requests shows the confirmed time, the assigned doctor and the reason.
- The platform admin keeps answering only website-hospital requests; a hospital only sees its own. A connected hospital with only hospital-added doctors no longer shows the website-hospital request form.
- Tests: `staff/test_listed_requests.py` (8); e2e `hospital-doctor-requests.spec.ts` (request → hospital gives it to another neurologist → patient sees why; decline needs a reason → patient reads it).

### Doctors added by the hospital are shown to patients (2026-11-26, phase 1 of 2)

Owner request: "all the doctors should be listed whether they have a doctor account in MediConnect or not". Shiva, a neurologist ABC Hospital added in Doctor management (no doctor account), didn't appear when patients searched "neurology", because the search only listed doctors with an account and working hours.
- New `staff/listed.py`: working doctors (staff records) of **connected** hospitals who can't be booked online (no account, or an account without working hours). Doctors who have left, nurses and other staff are never shown; a doctor whose linked account is bookable is shown once, as bookable.
- Only safe details are public: name, specialization, department, qualification, designation. Phone, email, salary and dates stay on the hospital's own pages.
- Search (`/api/search/partner-hospitals/`): hospitals now also appear with only hospital-added doctors; each result has `bookable_count` and `matching_listed_doctors` (matched by name or specialty, with the word-root / everyday-word / typo matching of `search/specialties.py`: "neurology", "nerology", "brain" all find Shiva). A fee limit leaves them out (no fee known). The hospital page API (`/api/scraper/hospitals/<id>/`) adds `hospital_listed_doctors`.
- Frontend: the search card says "Listed by the hospital · not bookable online" under such a doctor, and "Instant booking" only when the hospital has a bookable doctor. The hospital page has a "Doctors listed by the hospital" section with a "Not bookable online" badge and the hospital's phone number.
- Phase 2: "Request appointment" on these doctors (see above).
- Tests: `staff/test_listed.py` (13); 340 backend tests pass (1 opt-in live browser test skipped). Checked on the running server with ABC Hospital's real data.

### Specialist search for website doctors (2026-11-26)

Owner report: searching "gynecologist" among doctors read from hospital websites listed a cardiologist, a dermatologist and a neurologist. Cause: the typo-tolerant search compared letters, and almost every specialty ends in "-ologist".
- New `search/specialties.py`: specialties are compared by their **word root** (the ending is cut off first: "gynecologist" → "gynec", "cardiologist" → "cardi"), with typo tolerance only for medical words.
- It uses the **same everyday words** as the bookable search (`indexes.SYNONYMS`), so "women" and "pregnancy" find gynecologists too. Added "gynaecologist, obstetrics, obstetrician" to that list (run `manage.py search_index --rebuild` so Elasticsearch picks them up).
- Typed text matches a specialty only from the start of a word ("urologist" no longer matches "Neurologist"). The doctor-name typo check ignores specialty words, because some websites put the specialty in the name.
- Tests: `search/test_specialties.py` (21); 329 backend tests pass (1 opt-in live browser test skipped). Checked on the running server: "gynecologist", "gynocologist", "women" and "pregnancy" find only the SRM gynecologist; "urologist" finds nobody.

### Support inbox: Open / Closed only (2026-11-25)

A message gets one reply (the sender can't write back on it), so "Answered" and "Closed" meant the same thing to the sender. Owner decision: keep only **Open / Closed / All**.
- **Send reply** now closes the message (the "Send and close" button is gone). **Reopen** still brings a message back to Open; editing the reply closes it again. A reply written in Django admin closes it too.
- Migration `support/0002` turns any old "answered" message into "closed" (the dev database had none).
- On the sender's Need help? page, a closed message with a reply shows **Replied**; one closed without a reply shows **Closed**.
- Tests: `support/tests.py` updated (replying closes, "answered" is refused); e2e `settings.spec.ts` checks the Answered tab is gone and the doctor sees "Replied".

### Support inbox for the platform admin (2026-11-20)

"Need help?" messages from patients, doctors and hospitals used to be answered only in Django admin, and the platform admin got no notification. Now:
- A new message sends every platform admin an in-app notification ("New support message", links to the inbox). The email to the support address stays.
- **Support inbox** (`/admin/support`, platform admin menu): Open / Answered / Closed / All tabs (Answered removed 2026-11-25, see above); each message shows who sent it (patient, doctor or hospital), the topic and the text. **Send reply** (→ Answered) or **Send and close**; **Close** / **Reopen**. The sender gets a "Support replied" notification and sees the reply on their Need help? page, as before.
- The platform admin's sidebar box shows **Support inbox** with the open count (instead of "Need help?"), and the account menu says "Support inbox". Open messages also appear under "Waiting for you" on the platform dashboard.
- **Close without reply** (added 2026-11-21) on Open messages that need no answer (e.g. "thanks, it works now"): the message moves to Closed with no reply; the sender sees it as Closed. **Reopen** brings it back.
- API: `GET /api/support/inbox/?status=`, `POST /api/support/inbox/<id>/reply/ {reply, close}`, `POST /api/support/inbox/<id>/status/ {status}` (platform admin only). Django admin still works as a backup.
- Tests: 4 new in `support/tests.py`; e2e `settings.spec.ts` "contact support" now goes doctor → platform admin reply → doctor sees it.

### Connected hospitals replaces "Add hospital" (2026-11-20)

Owner decision: hospitals join MediConnect only by signing up and asking to connect; the platform admin accepts or declines (Connection requests). So the platform admin's old **Hospital approvals** page (an "Add hospital" form for hospitals without a login, plus a silent approve/unapprove toggle) is now **Connected hospitals** (`/admin/hospitals`):
- Lists the connected hospitals with their hospital account email, doctors, map pin and connection date; search by name or city (`GET /api/platform/connected-hospitals/?q=`).
- **Disconnect** needs a reason (`POST /api/platform/connected-hospitals/<id>/disconnect/ {note}`): patients can't find or book the hospital any more, appointments already booked stay, and the hospital gets a notification. Its dashboard shows "Disconnected from MediConnect" with the reason and **Ask again**. Kept in the connection history as a new status `disconnected` (migration `hospitals 0017`).
- The platform dashboard no longer lists "Hospital awaiting approval" (hand-added or website hospitals); it shows connection and appointment requests.
- Nothing in the database was deleted. Hospitals can still be edited in Django admin.
- Tests: 3 new in `hospitals/test_connections.py`; e2e `platform.spec.ts` now also disconnects the hospital.

### Hospital profile (2026-11-20)

New hospital menu item **Hospital profile** (`/admin/hospital`, `GET/PATCH /api/hospital-admin/profile/`, `staff/profile.py`): the hospital edits its own details.
- **Name, address, city, state, phone, website** and **departments** (picked from MediConnect's list). Changes apply at once, also for a connected hospital: patients see them straight away. A name or city change sends the platform admin an in-app notification. The account name follows the hospital's name (the dashboard greeting changes too).
- **Map pin:** the hospital clicks its entrance on the map (or uses "Use my current location"). Owner decision: the hospital's own pin counts as confirmed (`location_verified`), so patients' "Get directions" goes to that exact pin; the platform admin isn't involved and gets no notification for pins. Without a pin the hospital doesn't appear on the map or in "Near me".
- A connected hospital can change its address and phone but can't empty them (patients need them).
- The hospital email is the login, so it is read-only here (change it through Support).
- Tests: `staff/test_profile.py` (12), e2e `hospital-profile.spec.ts`. `e2e_cleanup` also removes "hospital details changed" notifications about E2E hospitals. Fixed an order-dependent chatbot test (it relied on the test search index not existing yet; it now uses the database search on purpose).

### Hospital Reports (2026-11-20)

The hospital menu's **Reports** item (was "Soon") now opens the hospital's own reports at `/admin/reports` (the platform admin still gets the platform reports at the same address). Period switch: 6 / 12 / 24 months. Everything is counted from the hospital's real appointments (`GET /api/hospital-admin/reports/?months=`, `staff/reports.py`):
- **Totals:** appointments (not cancelled), still upcoming, completed visits (with %), patients (with how many are new), cancellations split by who cancelled (patient, doctor, or declined by the hospital).
- **Appointments per month:** booked vs completed, by visit date.
- **Patients per month:** new (first visit at this hospital that month) vs returning.
- **Doctors** and **Departments** tables: appointments, completed, cancelled and patients in the period.
- No-shows were added on 2026-11-21 (see above). Staff and payroll stay on Staff & salary.

### Hospital accounts get their own role (2026-11-19)

Owner request: a hospital logs in as the hospital, not as a person.
- New role **`hospital`** in `users.role`; `admin` now means only the platform admin (superuser).
- New column **`all_hospitals.email`**: for a hospital account it is also its login email.
- **Sign-up:** choosing Hospital asks only for the hospital's name, city, phone, **hospital email** and password (no person's name). The account is named after the hospital, so the dashboard says "Good evening, ABC Hospital!".
- **Login:** Hospital tab = role `hospital`, Admin tab = the platform admin.
- **Existing accounts:** the demo hospital logins were converted by a migration. The test hospital "ABC Hospital" and its person login were deleted at the owner's request (database backed up first).
- Hospital pages keep their `/admin/...` addresses; their dashboard heading is now "Hospital dashboard". "Who opened your records" shows hospitals as "(hospital)".

### New logo and blue theme (2026-11-19)

- **Logo:** the owner's new design (navy `#00295C`). All logo files (full logo, icon, see-through icon, browser-tab icons) are generated from `frontend/public/logo-original.png`. The login panel shows the logo's tagline "Connect · Consult · Care".
- **Theme:** all blue, teal removed (owner's choice):
  - text in the logo navy, buttons and links in a brand blue made from it (`#1f4f9e`; white text on it reads 7.6:1);
  - light blue tints and a blue-grey ground; the patient sidebar in the logo navy.
  - Tailwind's `teal-*` scale is re-tuned to these blues in `globals.css`, so the whole app changed in one place.
- **Charts and maps:** brand blue + teal `#0f8f7e` for the second series, checked with the dataviz validator (colour-blind safe). On maps, MediConnect hospitals are blue and "You" is teal.
- **Home page:** its palette is regenerated with the taste skill's `start.mjs brand`. Its dark sections use the deepest navy (the kit's rule), and the layout checker passes at all five sizes. Mentions of "the map" were updated now that Find hospitals is part of Book appointment.
- **Status colours unchanged:** red for allergies, emergencies and errors; amber for waiting; green for done.

### Directions to the hospital (patients)

Owner request (2026-11-18): from their appointments, patients can find their way to the hospital.
- **Each upcoming appointment** (My appointments) shows the hospital's area plus three buttons:
  - **Get directions:** opens Google Maps in a new tab with the route. The patient's phone or browser supplies their own location; MediConnect never sees it. Verified pins use their exact coordinates; unverified ones use the hospital's name and address, since the pin could be wrong.
  - **Show on map:** a small OpenStreetMap map inside the card ("Approximate location: confirm with the hospital before you travel" when the pin isn't verified).
  - **Call hospital.**
- **"Your visit today"** has a **Directions** button next to "I've arrived".
- **Also on appointment requests** to hospitals that aren't on MediConnect (e.g. MIOT; pending or confirmed) and on **visits booked directly with a hospital**. A hospital typed in by hand gets directions by its name. All three use `components/HospitalPlace.tsx`.
- **API:** bookings include `hospital`, and requests and direct bookings include `hospital_place` (`id`, `address`, `city`, `phone`, `latitude`, `longitude`, `location_verified`); one helper, `appointments.serializers.hospital_place`.

### Reference-design features, Part 3 (doctor)

- **"+N from yesterday"** on the doctor dashboard's Today's appointments ("+2 from yesterday", "−1 from yesterday", "Same as yesterday"), from real appointments; cancelled visits aren't counted. *Removed 2026-11-25 (owner request): the card shows only today's count and how many are completed.*
- **Search patient by ID** in the top bar for doctors and hospital admins: typing an ID opens the patient's records. Patients keep the hospital and doctor search.
- **Treatment notes** (owner decision 2026-11-19: the patient and any doctor read them):
  - **Contents:** one note per visit, with a diagnosis, medicines (name and strength, dose, how often, days; up to 20), advice and an optional follow-up date.
  - **Writing:** the visit's doctor writes it on the day of the visit or after, from the **Patient queue** (while the patient is in consultation) or from **Appointments** (Write note / Edit note). Only that doctor can edit it; edits are marked "edited". No notes for cancelled, future or not-yet-confirmed visits.
  - **Reading:** the patient (My medical records → **Visit notes**), and any doctor or hospital admin through the patient-ID lookup, which is logged in the patient's "Who opened your records". Notes are not in Django admin, like reports.
  - **API:** `GET/POST /api/records/notes/` (patient: own notes; doctor: notes they wrote, `?appointment=`), `PATCH /api/records/notes/<id>/`. The patient lookup `/api/records/patients/<id>/` includes `notes`, and appointments include `treatment_note` (its id).
- **Patient Details panel** for the patient in consultation (Patient queue): name, patient ID, age and gender, health details (allergies first in red), recent reports and earlier visit notes. It uses the logged patient lookup. The dashboard's Current patient card links to it.

### Reference-design features, Part 2 (login and patient)

- **Login and sign-up panel:**
  - a drawn hospital illustration (`components/HospitalThumb.tsx`). It's drawn rather than a photo, because a photo would suggest a specific real hospital. It's hidden on screens under 800 px tall, so the panel never scrolls.
  - four feature icons: Book appointments, Hospitals near you, **Access medical records**, Trusted & secure.
  - Each tab's button says what it creates: "Create a patient / doctor / hospital account".
  - The button still says "Log in" rather than the reference's "Sign In", to match the rest of the site.
- **Patient menu:** "Find doctors" is now **Book appointment** (the MediConnect hospitals and their doctors, where booking starts).
- **Patient dashboard:**
  - **Download** buttons on Recent medical reports.
  - The Nearby hospitals card shows, after the patient shares their location, the **nearest hospital**: a small drawn picture, name, distance ("about" when its map pin isn't verified), area and "Instant booking" for partners. The area comes from the address without house numbers or postcodes.
  - No star ratings: MediConnect has no reviews, and made-up ratings would mislead patients.

### Platform analytics (platform admin)

The platform admin (the MediConnect owner, a Django superuser) gets a dashboard about the whole platform:

- **Dashboard** (`/admin`): totals of **patients**, **doctors** and **connected hospitals** with growth since the start of the month; **appointments this month** vs the same days last month; a chart of **active patients vs active doctors** (with at least one appointment that month, last 6 months); recent sign-ups and newly connected hospitals; and what's waiting for approval.
- **Reports & analytics** (`/admin/reports`, period 6 / 12 / 24 months):
  - **Platform usage:** new sign-ups (patients, doctors), active users, appointments booked vs completed, medical records uploaded, queue check-ins.
  - **Hospital growth:** connected hospitals at the end of each month, new hospitals per month, total patients and doctors alongside, and a table of every connected hospital with when it joined, its doctors, patients and appointments (all-time and last 30 days).
- **Hospital accounts:** hospitals that also run their management on MediConnect (staff, salaries, patient records), i.e. they have at least one **Hospital** login (an `admin_profile`). Counted on the dashboard (with growth and how many keep staff records), charted against connected hospitals in Reports, and shown per hospital ("Hospital account: Yes/No", staff count) in the connected-hospitals table. The date is when the hospital's first manager login was linked.
- A hospital counts as **connected** once approved. `Hospital.approved_at` records when; hospitals approved before 2026-11-17 use the date they were added, marked "approx.".
- Charts are plain SVG (`components/Charts.tsx`), one y-axis each, with colours checked for colour blindness, marker shapes, end labels, tooltips and a hidden data table for screen readers.
- API (platform admin only): `GET /api/platform/overview/`, `GET /api/platform/reports/?months=12`.

## Users and profiles in the database

Every login is one row in `users`; its `role` says which profile table holds the rest (renamed from Django's default names on 2026-11-17, no data changed).

| Table | One row per | Holds |
|---|---|---|
| `users` | login (patient, doctor, hospital or platform admin) | email, hashed password, name, phone, `role`, `is_superuser` |
| `patient_profile` | patient | the general patient ID (e.g. `P319973`), date of birth, gender, health details (height, weight, blood group, allergies, conditions, medicines, emergency contact) |
| `doctor_profile` | doctor | hospital, department, specialization, qualification, experience, fee |
| `hospital_profile` | hospital account (role `hospital`) | the one hospital it manages (renamed from `admin_profile` on 2026-11-19) |
| `all_hospitals` | hospital (from the map, signed up, or added by hand) | name, address, phone, website, map pin, connected (`is_approved`), "Hospital confirms first"; signed-up and map-imported hospitals alike (renamed from `hospitals_hospital` on 2026-11-19, then to `all_hospitals` the same day; its departments link table is `all_hospitals_departments`) |
| `staff_member` | doctor or nurse on a hospital's staff | join/leave date, monthly salary, department (nurses have no login) |

- **Patients and doctors** sign up on the website.
- **The platform admin** (the owner) is a user with `is_superuser` on, created once with `docker compose exec backend python manage.py createsuperuser`. It approves hospitals and creates hospital admins.
- **Hospital accounts** (role `hospital`) sign up themselves with the hospital's email, or a platform admin adds one in Django admin (user with role Hospital, then a **Hospital profile** linking it to the hospital).

## Main API endpoints

| Endpoint | Who | What |
|---|---|---|
| `POST /api/auth/register/`, `login/`, `refresh/`, `GET me/` | anyone | accounts + JWT |
| `GET /api/hospitals/`, `/api/departments/` | anyone (admin writes) | hospital data |
| `GET /api/doctors/?q=&department=&hospital=&city=` | anyone | doctor search |
| `GET /api/doctors/<id>/slots/?date=YYYY-MM-DD` | anyone | free time slots |
| `GET/PATCH /api/doctors/me/`, `GET/PUT /api/doctors/me/availability/` | doctor | own profile + hours |
| `GET/POST /api/appointments/` | patient / doctor / admin | list + book |
| `POST /api/appointments/<id>/cancel/` `confirm/` `complete/` | by role | change status |
| `POST /api/appointments/<id>/check-in/` | the patient (from 2 h before) or their doctor, on the day | join the queue, get a token |
| `POST /api/appointments/<id>/call-in/` | doctor | call a waiting patient in (one at a time) |
| `GET /api/appointments/queue/` | doctor | today's queue: `in_consultation`, `waiting`, `not_arrived`, `done` |
| `GET /api/hospital-admin/overview/` | hospital admin | dashboard counts, payroll, 6-month staff chart, recent activity |
| `GET/POST /api/hospital-admin/staff/`, `GET/PATCH/DELETE …/staff/<id>/` | hospital admin | doctors and nurses (`?kind=`, `?q=`, `?status=active\|left`) |
| `GET /api/hospital-admin/doctor-accounts/` | hospital admin | doctor accounts at the hospital without a staff record |
| `GET /api/hospital-admin/patients/?q=` | hospital admin | the hospital's patients with visits and record counts |
| `GET/POST /api/records/`, `GET/PATCH/DELETE /api/records/<id>/` | patient | own medical records (upload: multipart `title`, `record_type`, `record_date`, `notes`, `file`) |
| `GET /api/records/access-log/` | patient | who opened their records |
| `GET /api/records/patients/<patient_id>/` | doctor / admin | any patient's records by their general patient ID (logged, 30/min) |
| `GET /api/records/<id>/file/` | the patient, or any doctor / admin (logged) | download the file |
