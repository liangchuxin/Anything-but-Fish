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

The reader keeps 47 canonical story entries, illustrations, camera framing,
character portraits, page navigation, image preloading, reward banners, and error
states. Reading unlocks Ivan/Ona and authored facts through backend checkpoints;
completion awards the existing coin once and reveals earned archive records.
The backpack opens Inventory; the gear opens Settings; the fishhook opens Save/Load.
Volume/language settings persist per account. Audio playback and global story
translation are not implemented; language currently changes Settings labels only.
Three save slots retain the current story position. The API saves stable entry IDs,
resolves current page numbers on reads, and rejects unread entries. Loading a save
does not roll back earned items or unlocks. Empty and failed requests show errors.

Preview fixtures

Use VITE_ENABLE_MOCKS=true or npm run build:demo to opt into the existing MSW
preview. VITE_ENABLE_MOCKS=false disables it even in demo mode. Fixtures are
independent of real accounts; preview settings and saves are temporary and reset
on refresh. No server failure automatically enables fixtures. Auth, chat, and
collections continue using the backend in the ordinary development configuration.
Render currently builds the explicit static demo. A real persistent deployment
also requires a backend and API routing. See src/mocks/README.md for endpoint
contracts, VITE_MOCK_SCENARIO=demo|empty|error, and VITE_MOCK_DELAY_MS.

Artwork and content

The signup/auth screens retain layered PNG artwork, native form validation, and
local fonts. Register, Login, PasswordRecovery, and ResetPassword share the auth
layout. Recovery is unavailable; existing reset links still require a token.
The welcome/main screens retain their CSS canvas sizing and light animation.
Game and chat retain their supplied layered scenes, portraits, responsive CSS,
keyboard controls, and navigation overlays. Story scripts, character definitions,
artwork, and item catalogs are version-controlled content. Runtime account data
comes from backend APIs; secrets and database access stay on the server.
