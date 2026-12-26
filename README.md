# AI Calling Agent, by AkashaVyom Labs

Customers tap **Call us** on a shop's website. The shop's online staff ring first. The first person to accept gets the call. If nobody can answer, an AI assistant helps in Telugu, Hindi or English and saves orders and messages for the shop. If the AI cannot join, the customer gets a message form.

One installation serves many shops. Each shop has its own link, staff, products, answers, hours, limits and calls.

| Folder | What it is | Where it runs |
| --- | --- | --- |
| `web/` | All screens (React) | Cloudflare Pages |
| `server/` | Calls, logins and data (Express) | Render |
| `agent/` | The AI voice (LiveKit Agents and Gemini Live) | LiveKit Cloud |
| Database | Postgres | Neon |

> While you use Google's free plan, Google may use the calls to improve its products. Use only made-up names, numbers and orders until you move to a paid plan.

---

## A. Update from the first version

Update the server, the website and the agent together. An old agent does not work with the new server.

1. **Make a safety copy.** In Neon, create a branch of your database. Keep your old project folder too.
2. Open this new folder. Copy your old `server/.env` and `agent/.env` into the same places here.
3. Add two lines to `server/.env`: `PLATFORM_ADMIN_EMAIL` and `PLATFORM_ADMIN_PASSWORD`. This is your own login for creating shops. Use an email that no shop login uses.
4. Add one line to `agent/.env`: `GEMINI_THINKING_LEVEL=low`
5. In PowerShell:

```powershell
cd server
npm install
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run dev
```

6. In a second PowerShell window:

```powershell
cd web
npm install
npm run dev
```

`prisma:deploy` updates the database and keeps your shops, products, answers, staff and old calls. `prisma:seed` adds your platform login and the missing demo data. It does not change existing passwords, products or answers.

## B. Start fresh

Copy `.env.example` to `server/.env` and `agent/.env.example` to `agent/.env`. Fill in the values. Then run the commands in part A, step 5 and step 6.

## C. Open it

| Page | Address |
| --- | --- |
| Landing page | `http://localhost:5173/` |
| Customer call page | `http://localhost:5173/call/demo-shop` |
| Log in (you, admins and staff) | `http://localhost:5173/login` |

Your platform login opens **Shops**. Shop logins open that shop only.

**Add a shop:** log in as platform, choose *Add shop*, and send the login shown to the shop's admin. The admin chooses a new password, then adds hours, products, answers and staff.

## D. Start the AI

On Windows, some computers block files the agent needs, so run it on LiveKit Cloud.

```powershell
winget install LiveKit.LiveKitCLI
# Close and open PowerShell again
lk cloud auth
cd agent
lk agent create      # the first time
lk agent deploy      # every time after that
```

In LiveKit Cloud, open your agent's **Secrets** and set `GOOGLE_API_KEY`, `GEMINI_LIVE_MODEL`, `GEMINI_THINKING_LEVEL`, `SERVER_URL` and `AGENT_SHARED_SECRET`.

`SERVER_URL` must be an address the internet can reach, such as your Render address. LiveKit Cloud cannot reach `localhost`. So test the AI after the server is online.

On Linux, Mac or WSL you can run it on your computer instead: `cd agent`, then `uv run main.py dev`.

## E. Put it online

1. **Neon:** use a separate branch for online. Copy the pooled and direct addresses.
2. **Render:** create a Web Service with these settings (also in `render.yaml`):
   - Root directory: `server`
   - Build command: `npm install --include=dev && npm run build`
   - Start command: `npm run prisma:deploy && npm start`
   - Health check: `/api/health`
   - Add the values from `server/.env`. `WEB_ORIGIN` is your website address.
3. **Your login online:** on your computer, put the online database addresses and your platform login in `server/.env`, run `npm run platform:create`, then put your local values back.
4. **Cloudflare Pages:** root directory `web`, build command `npm run build`, output `dist`. Set `VITE_API_URL` to your Render address.
5. **LiveKit Cloud:** set the agent's `SERVER_URL` to your Render address and deploy it.

## F. Your logo

The logo is `web/src/assets/logo.svg`. Replace that file, with the same name, to change it everywhere.

---

## How a call moves

```
Customer calls
   |
   +-- Staff online and free? -- yes --> their screens ring (20 seconds)
   |                                        |-- first Accept wins --> staff call
   |                                        '-- nobody / declined --+
   '-- no ---------------------------------------------------------+--> AI joins --> AI call
                                                                          '-- AI cannot join --> message form
```

- Each step is saved in the database, so a server restart does not lose a call.
- After a refresh, both the customer and the staff member can come back to the call.
- If one side really leaves, the call ends by itself.
- Calls with staff are never recorded or saved as text. AI calls are saved as text, and the AI says so.

## How shops are kept apart

- The shop always comes from the login. It is never taken from the address or the request.
- Every query includes the shop. The database also refuses a line or request that points to another shop's call.
- Each customer and each AI gets a key for one call only.
- The platform login sees how many calls a shop had, not what customers said.
- Blocking a person signs them out at once.

## Run the tests

```powershell
cd web
npm run build
```

The server tests **delete data**, so they run only on a database with `test` in its address. Create an empty one, run `prisma:deploy` on it, set `DATABASE_URL` and `AGENT_SHARED_SECRET`, then run `npm test` in `server`. For the agent, run `uv run pytest` in `agent` (Linux, Mac or WSL).

## Before real customers use it

- **Paid plans.** Render's free server sleeps after 15 minutes, so the first customer waits about a minute. LiveKit's free AI also needs time to wake up. Google's free plan may use the calls.
- **One server only.** Live connections are kept by one server. Running several needs Redis.
- **Your own domain.** Then logins can use safer cookies. Today the login is kept in the browser tab.
- **Rules about customer data.** Decide how long to keep calls, and add a privacy page. An admin can delete a call today.
- **Backups and alerts.**
