# ReviewPilot

AI-powered pull request reviews for GitHub, built as a TypeScript monorepo.

Architecture diagram: [`docs/architecture.excalidraw`](docs/architecture.excalidraw) (open it at [excalidraw.com](https://excalidraw.com) or with the VS Code Excalidraw extension).

## Credits and license

ReviewPilot is based on **Open Review** by Mihir, licensed under the GNU AGPL-3.0, and modified by Ishwarsingh Girase in 2026. This project stays under the same license (see [`LICENSE`](LICENSE)). If you run a modified version as a public service, you must make its source code available.

## Run locally

**You need:** Node 20+, pnpm 10 (`corepack enable`), Docker Desktop, and accounts for GitHub, Google AI Studio and Pinecone.

### 1. Install and start infrastructure

```sh
pnpm install
pnpm infra        # Redis :6379, Redis Commander :8081, Postgres :5444 (Docker Desktop must be running)
pnpm db:push      # create the database tables
```

### 2. Fill in `.env` at the repo root

Every value marked `[YOU FILL]` needs an outside account. `pnpm dev` copies this file into each app and service folder (`pnpm env:sync` does it on demand).

- **Pinecone:** create an index named `code-review` with **dimension 1024** and metric **cosine**, then copy your API key.
- **Gemini:** create an API key at https://aistudio.google.com/apikey.
- **GitHub OAuth App** (dashboard sign-in): https://github.com/settings/developers. Set the callback URL to `http://localhost:3000/api/auth/callback/github`.
- **GitHub App** (the review bot): see step 3.

### 3. Expose the webhook and create the GitHub App

GitHub can't reach `localhost`, so open a tunnel to the API server (port 5001). Pick one:

```sh
npx smee-client --url https://smee.io/<your-channel> --target http://localhost:5001/api/webhooks/github   # webhook URL = https://smee.io/<your-channel>
# or
ngrok http 5001      # webhook URL = https://<id>.ngrok-free.app/api/webhooks/github
```

Create the app at https://github.com/settings/apps/new:

- **Webhook URL:** the smee channel URL as-is, or for ngrok `https://<id>.ngrok-free.app/api/webhooks/github`. **Webhook secret:** `GITHUB_BOT_WEBHOOK_SECRET` from `.env`.
- **Repository permissions:** Pull requests (read & write), Issues (read & write), Checks (read & write), Contents (read-only), Metadata (read-only).
- **Subscribe to events:** Pull request, Push, Create (installation events are sent automatically).

Then put the App ID, the app's URL slug and the generated private key (`.pem` contents) into `.env`.

### 4. Start everything

```sh
pnpm dev
```

| What | URL |
|---|---|
| Web dashboard | http://localhost:3000 |
| API server | http://localhost:5001/health |
| Streaming (SSE) | http://localhost:5002 |
| Redis Commander | http://localhost:8081 |

### 5. Try it

1. Open http://localhost:3000 and **sign in with GitHub first**. An installation is linked to your account only if you've already signed in.
2. On **Repositories**, click *Add repositories* and install your GitHub App on a test repo. The repo is then indexed into Pinecone.
3. Open a pull request in that repo. The bot posts a "processing" comment, then inline comments and a summary. Follow progress live under **Review History**.

## Data Flows

### 1. When a User Installs the Bot to a Repository

```mermaid
sequenceDiagram
    participant User
    participant GitHub
    participant Web as apps/web
    participant WS as apps/server (webhook route)
    participant DB as packages/db
    participant RI as services/repo-indexer

    User->>Web: User initiates GitHub App installation
    Web->>GitHub: Redirect to GitHub OAuth
    GitHub->>Web: OAuth callback with installation token
    Note over Web,GitHub: User selects repositories to install

    GitHub->>WS: Webhook: installation created
    WS->>DB: Create installation record
    DB-->>WS: Installation created

    loop For each repository
        WS->>DB: Upsert repository
        WS->>DB: Upsert RepositoryBranch (default branch)
        WS->>DB: Create RepoIndexingJob (status: pending)
    end

    WS->>RI: Add job to repo-index queue (with branchId, jobId)
    RI->>DB: Update job status to "processing"
    RI->>DB: Update branch indexingStatus to "indexing"
    RI->>GitHub: Fetch repository files
    RI->>RI: Filter excluded files (package.json, images, binaries, etc.)
    RI->>RI: Compute file hash (SHA-256)
    RI->>RI: Chunk large files (500 lines, 50 overlap)
    RI->>DB: Create/update IndexedFile records
    RI->>DB: Create FileChunk records with embeddings
    RI->>RI: Store vectors in Pinecone
    RI->>DB: Update job status to "completed"
    RI->>DB: Update branch indexingStatus to "indexed"
```

### 2. Repository Indexing Flow (Detailed)

```mermaid
flowchart TD
    A[Start Indexing Job] --> B{Job already processing?}
    B -->|Yes| C[Skip - avoid duplicates]
    B -->|No| D[Update job status: processing]
    D --> E[Update branch indexingStatus: indexing]
    E --> F[Fetch files from GitHub]
    F --> G[Filter excluded files]
    G --> H{For each file}
    H --> I{File exists in DB?}
    I -->|Yes| J{Hash changed?}
    J -->|No| K[Skip - file unchanged]
    J -->|Yes| L[Delete old chunks, re-index]
    I -->|No| M[Create new IndexedFile]
    M --> N[Chunk file content]
    N --> O[Generate embeddings]
    O --> P[Create FileChunk records]
    P --> Q[Upsert vectors to Pinecone]
    Q --> R{More files?}
    R -->|Yes| H
    R -->|No| S{Any failures?}
    S -->|Yes| T[Update job status: pending, schedule retry]
    S -->|No| U[Update job status: completed]
    U --> V[Update branch indexingStatus: indexed]
```

### 3. When a User Raises a Pull Request

```mermaid
sequenceDiagram
    participant User
    participant GitHub
    participant WS as apps/server (webhook route)
    participant DB as packages/db
    participant PP as services/pr-processor
    participant RI as services/repo-indexer
    participant AIR as services/ai-review-worker

    User->>GitHub: Creates/opens PR
    GitHub->>WS: Webhook: pull_request opened

    WS->>DB: Find repository
    DB-->>WS: Repository found
    WS->>PP: Add job to pr-review queue

    PP->>GitHub: Get PR details & diff
    PP->>DB: Create review record (status: pending)
    PP->>RI: Add job to pr-context queue
    PP->>PP: Add job to pr-comment (initial comment)

    PP->>GitHub: Post "processing" comment

    RI->>RI: Fetch similar code from vector store
    RI->>AIR: Add job to pr-ai-review queue

    AIR->>AIR: Generate AI code review
    AIR->>DB: Update review record (status: completed)
    AIR->>PP: Add job to pr-issues queue
    AIR->>PP: Add job to pr-comment (summary)

    PP->>GitHub: Post inline comments for each issue
    PP->>GitHub: Post summary comment
```

## Indexing Features

### File Filtering

The repo-indexer automatically excludes:

- **Package files**: `package.json`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`
- **Binary assets**: Images (`.png`, `.jpg`, `.gif`, `.svg`, `.webp`), Videos, PDFs
- **Build artifacts**: `node_modules`, `dist`, `build`, `.next`, `.nuxt`
- **Minified files**: `.min.js`, `.min.css`, `.map`
- **System files**: `.DS_Store`, `Thumbs.db`

### Chunking Strategy

- **Chunk size**: 500 lines
- **Overlap**: 50 lines (for context continuity)
- Each chunk gets its own embedding stored in `FileChunk` table

### Retry Mechanism

- **Retryable errors**: Rate limits, quota exceeded
- **Max retries**: 3
- **Backoff**: Exponential (60s, 120s, 240s)
- Failed jobs are marked as `pending` and retried automatically

### Diff-Based Indexing (Production Optimization)

The system uses intelligent diff-based indexing to avoid full re-indexing:

**Branch Create Event:**

- If base branch is indexed → mark new branch as indexed (no job)
- If base branch not indexed → trigger full indexing

**Push Event:**

- Compare `before` (old commit SHA) vs `after` (new commit SHA)
- If identical → skip indexing
- If different → create diff-based job with baseCommitSha + headCommitSha

**Worker Logic:**

- Uses GitHub Compare API: `GET /repos/{owner}/{repo}/compare/{base}...{head}`
- Only fetch changed files (added, modified, removed)
- Skip unchanged files via hash comparison
- Delete removed files from index

**Edge Cases Handled:**

- Force push → fallback to full indexing
- First commit (no base) → fallback to full indexing
- Large diff (500+ files) → fallback to full indexing

## What's inside?

### Apps and Packages

- `apps/web`: a [Next.js](https://nextjs.org/) app
- `apps/server`: a Node.js API server
- `packages/ai`: AI utilities shared across services
- `packages/db`: Prisma database client
- `packages/kafka`: Kafka utilities
- `packages/logger`: logging utility shared across services
- `packages/redis`: Redis client
- `packages/types`: shared TypeScript types
- `services/ai-review-worker`: AI review worker service
- `services/pr-processor`: PR processor and GitHub comment service
- `services/repo-indexer`: Repository indexing service
- `services/streaming-service`: SSE service for live review progress

Each package/app is 100% [TypeScript](https://www.typescriptlang.org/).

### Utilities

- [TypeScript](https://www.typescriptlang.org/) for static type checking
- [Biome](https://biomejs.dev/) for linting and formatting (ESLint in `apps/web`)
- [Turborepo](https://turbo.build/) for build orchestration

### Build

To build all apps and packages, run the following command:

```sh
pnpm build
```

### Develop

To develop all apps and packages, run the following command:

```sh
pnpm dev
```

You can develop a specific package by using a filter:

```sh
pnpm dev --filter=web
pnpm dev --filter=ai-review-worker
```

## Roadmap - Feature Parity with CodeRabbit

### Already Implemented ✅

- PR webhook handling
- Repository indexing with Pinecone vector store
- AI code review generation (Gemini)
- Inline comments + summary with walkthrough, sequence diagrams, poem
- GitHub Check Run integration
- Real-time streaming (SSE)
- Dashboard with review history
- Repository management page

### Todo List - Missing Features

- [ ] **Chat/Conversation** - Chat interface for follow-up questions about code
- [x] **Auto-PR description** - Automatically generate PR descriptions
- [ ] **Custom review rules** - Configurable rules (security, performance, best practices)
- [ ] **Accept/Reject UI** - Dashboard to accept AI suggestions directly
- [ ] **Security-specific scanning** - Dedicated vulnerability detection
- [ ] **Test generation** - Suggest or generate tests
- [ ] **Code explanation** - Ask for explanations of specific code sections
- [ ] **Review automation rules** - Configure when to auto-review (labels, paths, authors)
- [ ] **Team/Organization management** - Multi-tenant support
- [ ] **Billing/Subscription** - Monetization features
- [ ] **API for external access** - Programmatic integrations
- [x] **Review analytics** - Statistics on review patterns
- [ ] **File deep-dive view** - Detailed per-file review UI in dashboard
- [ ] **Commit-level analysis** - Analyze individual commits (beyond just PRs)
- [ ] **Notification preferences** - Granular alert settings
