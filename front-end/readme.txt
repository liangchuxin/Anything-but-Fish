Anything but Fish frontend (React + Vite)

Requires Node.js 22.12 or newer. In front-end run:
  npm install
  cp .env.example .env
  npm run dev
Open http://localhost:5173. In a second terminal start the configured backend
with npm run dev in back-end. Normal development and npm run build use real APIs.
Set Atlas credentials, JWT_SECRET, a stable COOKIE_SECRET, OPENAI_API_KEY, and
OPENAI_MODEL only in back-end/.env; see ../back-end/readme.txt for setup and tests.
Frontend .env contains public configuration only:
  VITE_API_BASE_URL=/api
  API_PROXY_TARGET=http://127.0.0.1:8000
Vite proxies /api during development. Production needs same-origin API routing
or an absolute VITE_API_BASE_URL and matching backend CORS/cookie configuration.
Restart Vite after changing environment values.

Verification:
  npm run test:api    API response, cookie/cancellation contracts, explicit demo tests
  npm run build       production build using real APIs
  npm run build:demo  explicit static course preview using temporary browser fixtures

Persistent gameplay

Continue without logging in allows previewing the story and chatting with Cislo.
The API issues a signed HttpOnly guest cookie valid for seven days. Login and
/me restore a verified account through the existing HttpOnly JWT; browser storage
never holds authentication tokens. Requests include credentials and use no-store.
Different accounts and guests have isolated conversation histories. An account's
story progress, rewards, inventory, settings, and save slots persist in MongoDB.
Guests cannot access those account-only game APIs or unlock later NPCs.

/chat loads unlocked characters from the server. /chat/:name keeps the existing
Cislo/Ona/Ivan artwork and daily/story controls. Both modes share one ongoing
conversation per character. Opening chat loads persisted history; earlier pages
can be requested, and failures can reload history. A successful send adds the
complete player/reply pair. The API stores at most 1000 messages per conversation
and uses 12 recent messages for OpenAI context. No client-supplied story facts or
player IDs are trusted by the server.

The reader has 48 entries in An Ancient Gold Coin and 66 in The White Bench.
Continue restores the last reading position. Completing chapter one grants the
coin and opens chapter two. Reaching the last entry of chapter two awards the
butterfly specimen once. Completed stories are available in Plots.
The backpack opens Inventory, the gear opens Settings and the fishhook opens Save/Load.
Settings persist per account. Language changes the settings labels and both
chapters in the reader and Plots. Music follows ambient volume. Dialogue beeps,
navigation and one-shot effects follow sound volume.
Three save slots retain the current story position. The API saves stable entry IDs,
resolves current page numbers on reads, and rejects unread entries. Loading a save
does not roll back earned items or unlocks. Empty and failed requests show errors.

Preview fixtures

With neither VITE_API_BASE_URL nor API_PROXY_TARGET configured, npm run dev
starts the MSW game preview. Use npm run build:demo for a static preview or
VITE_ENABLE_MOCKS=true to enable it explicitly. VITE_ENABLE_MOCKS=false disables
it even in demo mode. A failed API request never switches modes.
The preview starts with a fixed profile. Settings, saves, guides, chapter
progress, inventory and archives reset on reload. Authentication and NPC chat
still use the real backend. VITE_MOCK_SCENARIO accepts demo, empty or error.
VITE_MOCK_DELAY_MS controls the simulated response time and defaults to 250.

Artwork and content

The signup/auth screens retain layered PNG artwork, native form validation, and
local fonts. Register, Login, PasswordRecovery, and ResetPassword share the auth
layout. New accounts choose a recovery question. Older accounts can skip setup
and return to the page that prompted login. Password reset links still work.
The welcome/main screens retain their CSS canvas sizing and light animation.
Game and chat retain their supplied layered scenes, portraits, responsive CSS,
keyboard controls, and navigation overlays. Story scripts, character definitions,
artwork, and item catalogs are version-controlled content. Runtime account data
comes from backend APIs; secrets and database access stay on the server.
