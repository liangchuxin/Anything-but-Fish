Anything but Fish API (Express, Mongoose, MongoDB Atlas)

Setup

Requires Node.js 22.12 or newer and MongoDB Atlas with transaction support.
In back-end run npm install, copy .env.example to .env, and configure:
  MONGODB_URI       Atlas connection string; URL-encode database-user credentials
  MONGODB_DB_NAME   application database name
  JWT_SECRET       random secret of at least 32 characters
  COOKIE_SECRET    separate stable random secret of at least 32 characters
  OPENAI_API_KEY   backend-only OpenAI key
  OPENAI_MODEL     an available model supporting the Responses API
Generate each secret separately with:
  node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
Keep actual credentials in the ignored back-end/.env. Keep secrets stable across
restarts and API instances. No secrets belong in frontend environment variables.
Allow the API host in Atlas Network Access and give the database user permission
to create indexes and use transactions. Startup waits for the connection and
indexes; missing database configuration or connection failure stops startup.
No application data is migrated or deleted by setup.

Run npm run dev (watch mode) or npm start in back-end. The default port is 8000.
Run npm install and npm run dev in front-end, then open http://localhost:5173.
Vite proxies /api to the backend. FRONTEND_ORIGIN must match the browser origin;
multiple explicitly allowed origins may be comma separated. CORS supports
credentialed GET, POST, PATCH, PUT, and OPTIONS only for configured origins.
GET /api/health returns 200 for a connected database and 503 when unavailable.
Database outages return a safe server error; there is no in-memory fallback.

Production requires NODE_ENV=production, HTTPS frontend origins, and Secure
cookies. AUTH_COOKIE_SECURE defaults to true in production; AUTH_COOKIE_SAME_SITE
is lax by default. Cross-site hosting requires none and Secure cookies. Set
TRUST_PROXY to the actual count of trusted reverse proxies. Prefer /api routing
on the frontend origin. The Render configuration builds the production frontend.
Persistent gameplay also needs the backend and its private environment values.

Authentication (/api/auth)

POST /register { email, password, questionId, answer } -> 201 { message }
POST /login { email, password } -> { user: { id, email } }
GET /me -> { user: { id, email, securityQuestionsSet } }
POST /logout {} -> 204
GET /security-questions -> { questions }
PUT /security-questions { password, questionId, answer } -> { message }
POST /recover-with-security-questions { email, questionId, answer } -> { resetToken, expiresAt }
POST /forgot-password { email } -> 503 { detail } (email delivery unavailable)
POST /reset-password { token, password } -> { message }

Older clients may omit both questionId and answer during registration. An
existing user can add a question with their current password after login.
Answers are normalized and hashed. Recovery tokens expire after 15 minutes.

Accounts, salted scrypt hashes, revocable sessions, and existing reset tokens are
stored in MongoDB. Auth JWTs are HttpOnly cookies. Signature, issuer, audience,
expiration, session ownership, and authVersion are checked server-side. Logout
revokes the session. Password reset requires an existing hashed token and consumes
it transactionally while revoking logins. There is no outgoing email integration.
Auth mutation requests require JSON. The auth rate limiter remains per process.

NPC chat and story (/api/game)

GET /characters -> { characters, progress }
GET /chat/:characterId?mode=daily|story -> { messages, hasMore, nextBefore }
GET /chat/:characterId?mode=daily|story&before=<sequence> -> earlier history
POST /chat/:characterId { mode, message } -> { reply }
GET /chapters -> { chapters, continue }
GET /chapters/:chapterId/progress -> { chapterId, entryId, furthestEntryId, completedAt }
POST /chapters/:chapterId/progress { entryId } -> saved progress
POST /chapters/:chapterId/complete {} -> { progress, alreadyCompleted, awardedItems }
POST /unlocks { chapterId, entryId } -> earned discovery identifiers
GET /inventory -> { capacity, items }
POST /inventory/claim { chapterId } -> inventory and awardedItems
GET /collections -> unlocked collection items
GET /plots -> unlocked archive categories
GET or PATCH /onboarding -> { storyGuideSeen, mainMenuGuideSeen, collectionsGuideSeen }

Chat retains daily/story prompt modes; both use one conversation per verified
player and character. Omitted mode defaults to daily. All messages and replies
are stored in MongoDB, with unique (ownerKey, characterId) and
(conversationId, sequence) indexes. Retention is 1000 messages (500 complete turns)
per conversation, with 100 messages per history page and 12 for OpenAI context.
Messages must be 1-2000 characters; replies are bounded at 4000 characters.
The 90-second database lease serializes concurrent sends across API instances.
A majority-acknowledged transaction commits the pair, sequence, and pruning;
a failed OpenAI request or transaction leaves no partial player-only turn.
Expired workers cannot overwrite a newer lease. A simultaneous send returns 409;
reload history before retrying if a send's outcome is uncertain.

Account identity always comes from the verified JWT/session, never a body userId.
Without an account cookie, the API issues abf_chat_guest: a signed HttpOnly cookie
containing only a random opaque identifier. COOKIE_SECRET signs it; MongoDB stores
only its hash. The cookie and guest identity expire after seven days. Guest
identity, conversation, message, and rate-limit records have TTL indexes; request
queries enforce expiry before background deletion. An invalid/expired account
cookie returns 401; an invalid/expired guest cookie receives a new guest identity.
Guests can reach Cislo, with reserved relationship guidance and no story facts.
They cannot unlock other characters or access account game data. Logging in uses
account history; a valid guest cookie remains available after logout. Histories
are never merged across identities.

Existing account character grants, authored chapter checkpoints, timeline filters,
and server-issued unlocks remain authoritative. Reading unlocks Ivan at entry
1002, Ona at 1003, and authored story facts at later checkpoints. Completion and
item rewards retain revision checks and retry-safe reward claims. The coin is
awarded on first completion of An Ancient Gold Coin. Entry 2066 awards the
butterfly specimen using the existing chapter reward claim. Client-supplied
identities, histories, relationship tiers, and story facts are rejected by chat.
Ona and Ivan remain in their first-assignment timeline. Static profiles, story
text, scenes, and item catalogs remain version-controlled content.

OpenAI credentials are read only by the backend. The Responses client uses
store:false, a 30-second timeout, no automatic retries, and 400 output tokens.
Missing model/key returns 503, upstream failure 502. MongoDB rate buckets enforce
20 valid sends per identity and 60 per IP per minute across processes/restarts.
Errors use { detail }; logs never include driver messages, keys, or prompts.

Settings and saves (/api/game, authenticated accounts)

GET /settings -> { settings: { soundVolume, ambientVolume, language } }
PATCH /settings { soundVolume, ambientVolume, language } -> { settings }
GET /saves -> { slots: [{ id, save }] }
PUT /saves/:id { chapterTitle, page } -> { slots }
POST /saves/:id/load -> { chapterTitle, page }

Settings persist in playerSettings (unique userId). Volumes are integers 0-100;
language is en or zh. New accounts use 70/50/en. Three slots, slot-1 through slot-3,
persist in saveSlots with a unique (userId, slotId) index. The UI still uses page
numbers, but the database saves canonical chapter/entry IDs and resolves current
page order when reading. Saving unread entries is rejected. Loading an empty
slot returns 409; unknown slots return 404. Loading restores story position through
existing progression rules and preserves inventory, rewards, and discoveries.

Tests

  npm test              backend unit/HTTP tests and optional Atlas suites
  npm run coverage      c8: 80% lines/functions and 70% branches, excluding server.js
  npm run test:api       in front-end: API contracts and explicit demo fixtures
  npm run build          in front-end: production build with mocks disabled

Atlas integration tests require TEST_MONGODB_URI in back-end/.env or the shell.
Use an SRV URI from a separate Atlas test deployment with permission to create/drop
temporary databases and indexes. The application deployment is rejected. Each
suite generates an abf_<suite>_test_<random> database, overriding the URI database,
and cleanup checks connection ownership and the exact generated name. Tests never
fall back to MONGODB_URI. Without TEST_MONGODB_URI, Mocha reports these tests as
pending, including authentication, chat restart/expiry/concurrency, inventory,
chapter rewards, and settings/save persistence. OpenAI calls are mocked.

Development with the example API configuration and production use the real APIs.
See front-end/readme.txt for the standalone game preview. Authentication and NPC
chat always require the backend.
