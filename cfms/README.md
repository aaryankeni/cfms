# CFMS: College Feedback Management System (backend + front end)

Aaryan Nilesh Keni | 150096725197 | B.Tech CSE 2025-29, ITM Skills University | Guide: Mr. Suraj Sahani

Node.js server with **no npm dependencies** (Node 18 or newer). It serves the front end from `public/` and the REST API from `/api/*`, so one deployment gives you both links.

## Run locally
```
node server.js          # http://localhost:3000
node test.js            # 33 end-to-end API tests
```
Demo accounts (password `demo123` for all): `STU-2026` (student), `FAC-014` (faculty), `HOD-CSE` (HOD), `admin` (administrator).

## Deploy (free, about 5 minutes) on Render
1. Create a GitHub repository and upload everything in this folder (`server.js`, `package.json`, `render.yaml`, `public/`, `test.js`, `README.md`).
2. Go to render.com, sign in with GitHub, choose **New > Blueprint** (or **New > Web Service**) and select the repository.
   - If you choose Web Service: Runtime **Node**, Build command *(leave empty)*, Start command `node server.js`, Plan **Free**.
3. After the first deploy Render shows your URL, for example `https://cfms-xxxx.onrender.com`.

Your two links:
- **Frontend deployment link:** `https://<your-service>.onrender.com/`
- **Backend deployment link:** `https://<your-service>.onrender.com/api/health` (API base: `https://<your-service>.onrender.com/api`)

Notes: the free plan sleeps after about 15 minutes idle, so the first request can take about 50 seconds; open the link once before your demo. The free disk is not permanent, so data resets to the sample data on every redeploy or restart. For permanent data, attach a Render Disk and set the environment variable `DATA_DIR` to its mount path.

### Optional: host front end and backend separately
Deploy the same repository on Render (backend). Then upload only the `public/` folder to Netlify or Vercel and edit `public/config.js` to `window.CFMS_API = "https://<your-service>.onrender.com";`. CORS is open by default; restrict it with the environment variable `CORS_ORIGIN`.

## API
| Method and path | Role | Purpose (SRS) |
|---|---|---|
| GET /api/health | public | Health check |
| POST /api/login | public | Login with role, userId, password; locks after 3 failures for 15 min (R1, UC1) |
| POST /api/logout | any | End session |
| GET /api/campaigns | any | Campaign list, shaped by role (R9) |
| POST /api/campaigns | admin | Launch campaign; closing date must be after today (R8, TC3) |
| POST /api/campaigns/:id/close, /release | admin | Close campaign, then release results (R8, R15) |
| POST /api/campaigns/:id/submit | student | Submit 1 to 5 ratings, comment, anonymous flag; one per student per campaign (R10, R12, R13, R14) |
| GET /api/campaigns/:id/summary | faculty, admin | Averages, distribution, comments; withheld below 5 responses; faculty only after release (R15, R16, Sec. 15.2) |
| POST /api/campaigns/:id/followup | hod | Follow-up for open campaigns below 50% response |
| GET /api/reports, /api/reports.csv | admin | Report table and CSV export (R17) |
| GET /api/audit | admin | Audit log (R22) |

## How the SRS rules are enforced on the server
- Passwords are stored only as salted scrypt hashes.
- `submissions` (who has submitted) is separate from `responses` (what was submitted); an anonymous response has `studentId: null`.
- Responses are stored at a random position, with date-only timestamps, and the audit log has no user id for submissions, so order and timing cannot reveal who answered.
- Role checks on every route, input validation, 20 KB body limit, security headers, session expiry after 30 minutes idle.
- The front end escapes all typed text before drawing it.

## Limits
Storage is a JSON file, which is fine for a demo but not for many users; a real deployment would use MySQL or PostgreSQL as the SRS states. The department average on the faculty screen is a fixed sample value (4.0). Registration, password reset and comment moderation (R2, R20, R21) are not implemented.
