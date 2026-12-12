# Freight Exception Desk

A bilingual operations workspace for dispatch teams handling delayed, damaged and misrouted freight. Staff can review deadlines, assign a responsible operator and record a resolution. Repeated carrier events share one case, with a history of every change.

![English dashboard showing the exception queue and response deadlines](docs/screenshots/desk-en.png)

[English case detail](docs/screenshots/case-en.png) · [Turkish mobile dashboard](docs/screenshots/desk-tr-mobile.png)

## Features

- Search by shipment tracking number, case reference, carrier event ID or carrier. Filter by status and exception type.
- Prioritize a queue of up to 100 matching cases by active status, escalation, priority and deadline.
- Assign and reassign active cases. A resolution requires an assignee and a note. Case updates reject stale revisions.
- Inspect a case timeline with the actor, responsible operator where applicable and a timestamp.
- Escalate high-priority damage and route issues after 30 minutes. Delays use a two-hour response window.
- Switch between English and Turkish while keeping the same page and filters. Dates use Istanbul time.
- In demo mode, add a fictional carrier event and replay it to inspect deduplication.

## Technology and architecture

| Technology | Reason |
| --- | --- |
| Angular and TypeScript | Standalone components, signals and strict template checks keep the case workflow strongly typed. |
| NestJS and Express | Dependency injection keeps HTTP handling separate from case rules, persistence and Redis services. A single origin serves the SPA and API. |
| PostgreSQL | A unique carrier event key, transaction boundaries and row locks protect intake, staff updates and audit history. |
| Redis | A sorted set indexes response deadlines. Expiring keys handle staff sessions and login throttling. |
| Docker Compose and GitHub Actions | Run the same services locally and in CI. Each verified branch produces a container image and backend test report. |

```mermaid
flowchart LR
    UI["Angular workspace"] --> API["NestJS API"]
    API --> Domain["Input rules and case workflows"]
    Domain --> PG[("PostgreSQL")]
    API --> Sessions["Staff sessions and throttling"]
    Sessions --> Redis[("Redis")]
    Domain --> Schedule["Deadline worker"]
    Schedule --> Redis
    Schedule --> PG
```

Carrier intake creates the event, case and initial history entry in one transaction. A repeated delivery with the same payload returns its existing case. If the payload differs for the same carrier key, the API returns a conflict. The deadline worker queries Redis and reconciles against PostgreSQL every five seconds, so missing Redis entries do not erase deadlines. A conditional database update and unique activity constraint prevent duplicate escalations.

## Database schema

```mermaid
erDiagram
    CARRIER_EVENTS ||--|| EXCEPTIONS : opens
    EXCEPTIONS ||--o{ ACTIVITIES : records
    CARRIER_EVENTS {
        uuid id PK
        string carrier
        string external_id
        string tracking
        string type
        timestamptz received_at
    }
    EXCEPTIONS {
        uuid id PK, FK
        bigint reference UK
        string state
        string priority
        string assignee
        timestamptz deadline
        timestamptz escalated_at
        timestamptz resolved_at
        int revision
    }
    ACTIVITIES {
        bigint id PK
        uuid exception_id FK
        string kind
        string actor
        string assignee
        string note
        timestamptz recorded_at
    }
```

PostgreSQL initializes the schema from [backend/schema.sql](backend/schema.sql) at startup. It enforces a composite unique key on `(carrier, external_id)`. Redis stores deadlines at `freight:escalation` and expires staff sessions after eight hours. Session lookup keys store a digest of the random cookie token.

## Run locally

Requirements are Docker with Compose v2 and Git. Node.js 24.15+ in the 24.x line or Node.js 26.x is needed to run browser tests outside Docker.

1. Clone the repository and enter the project directory.
2. Copy `.env.example` to `.env`. Set a strong value for each password and use distinct values of 14–128 characters for the dispatcher and lead accounts. Set `FREIGHT_DEMO=true` for the fictional data and event simulator.
3. Start the services.

   ```sh
   docker compose up --build -d --wait
   ```

4. Open [English](http://127.0.0.1:4205/en) or [Turkish](http://127.0.0.1:4205/tr). Sign in as `dispatcher` or `lead` using the corresponding password in your local `.env`.

The default image is bound to loopback. PostgreSQL and Redis have no published ports. A persistent installation should disable the simulator, provision private storage, serve behind HTTPS, configure `FREIGHT_ORIGIN` to its external origin and set `FREIGHT_SECURE_COOKIES=true`. Staff identities are installation-level accounts. The simulator provides the intake path for this portfolio deployment. Health checks run at `/api/health`.

## Verify locally

```sh
npm ci
npm run build
npm test
docker compose --profile verify run --rm --no-deps --build verify
npx playwright install chromium
npm run test:e2e
npm run screenshots
```

The integration suite uses its own PostgreSQL schema and Redis key prefix. The backend coverage gate requires at least 65% line coverage for the application modules exercised by the integration suite. Browser tests cover the full case workflow, bilingual navigation, responsive layout, skip navigation and automated accessibility checks. Enable demo mode and start the services before running the browser tests or capturing screenshots.

GitHub Actions builds and tests `main`, `dev` and `test`. Successful branch runs record their verified revision in the matching GitHub Environment and attach the runtime image and test report. Hosting is external to this workflow.

## Project structure

```text
backend/
  schema.sql
  src/
    domain.ts
    desk.ts
    infra.ts
    server.ts
    main.ts
    domain.test.ts
  tests/integration.test.mjs
frontend/
  main.ts
  desk.component.ts
  desk.component.html
  i18n.ts
  model.ts
  site.css
public/media/
tests/browser/
scripts/screenshots.mjs
docs/screenshots/
.github/workflows/verify.yml
```

## Portfolio focus

The case workflow demonstrates transactional idempotency, concurrency control and an audit trail. The response worker shows how to use a fast Redis index while preserving correct recovery from PostgreSQL. The browser suite exercises the complete workflow against real services.

## Future improvements

Add verified carrier webhooks, per-operator identity through SSO, role-based permissions, and outbound notifications with retry tracking.

## Visual asset

The [terminal image](public/media/terminal.webp) was generated for this project with the built-in ImageGen tool and optimized as WebP. DM Sans is self-hosted under the [SIL Open Font License](public/media/DM-Sans-LICENSE.txt).

<details>
<summary>Image generation prompt</summary>

Photorealistic editorial banner for a premium freight operations dashboard. View over a contemporary intermodal freight terminal at blue hour from an elevated three-quarter angle, disciplined rows of stacked slate and rust-orange shipping containers, one distant gantry crane, subtle warm work lights and soft fog, broad geometric sightlines. Focus to the right half for a wide dashboard panel crop, professional documentary photography, true-to-life equipment and proportions, warm amber and navy palette. No readable letters, no logos, no watermark, no close-up people.

</details>

## License

[MIT](LICENSE)
