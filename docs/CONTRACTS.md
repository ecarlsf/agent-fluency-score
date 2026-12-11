# API contracts for the v2 study

This is the single source of truth for the five task prompts and the hidden tests. `docs/DESIGN.md` §4 and §5 govern; this document makes them exact.

- The prompts in `cli/src/tasks/orm.ts` state every item marked with an id below (G1, B2, T3.4 and so on).
- Tests check only those items, over HTTP only. A test must not check anything this document does not state.
- Where this document says **Not tested**, tests leave the case alone.

Contents: 1 common rules · 2 seed data · 3 verification · 4 base routes · 5 features · 6 seed-only values · 7 passes on the starter today · 8 notes for the test writer · 9 fairness check · 10 traceability to v1.0 · 11 open decisions.

---

## 1. Common rules (all tasks)

| Id | Rule |
|---|---|
| G1 | Request and response bodies are JSON. Field names are exactly as written here, in camelCase. Extra fields in a response are allowed and ignored. |
| G2 | Ids and counts are JSON integers (numbers, not strings). |
| G3 | A **Task object** has `id`, `title` (string), `description` (string), `status` (`"todo"`, `"in_progress"` or `"done"`), `priority` (`"low"`, `"medium"`, `"high"` or `"urgent"`), `dueDate`, `createdAt`, `projectId` (integer), `assigneeId` (integer user id, or `null`). |
| G4 | `dueDate` is `null`, or an ISO 8601 string whose first 10 characters are the date as `YYYY-MM-DD`. Both `"2026-03-02"` and `"2026-03-02T00:00:00.000Z"` meet this. Tests compare the first 10 characters only. |
| G5 | `createdAt` is an ISO 8601 date-time string with a time zone (`Z` or an offset) that names the same instant as the seed file. Tests compare with `Date.parse`, not as strings. |
| G6 | A **Project object** has `id`, `name` (string), `description` (string), `status` (`"active"`, `"archived"` or `"planning"`), `organizationId` (integer). |
| G7 | An error response has body `{"error": "<message>"}`. Tests check the status code and that `error` is a string. They do not check the message. |
| G8 | A path id (`[id]`, `[taskId]`) that is not a whole number, or that names no record, means "not found". |
| G9 | Every list in a response is ordered by `id`, ascending. |

These match what the starter returns today, except G4, G5 and G8, which only make the starter's existing values exact.

## 2. Seed data

### 2.1 The file

`orm-starter-app/seed-data.json`. The agent's workspace has it at the project root. `db:setup` must load every record in it (S1).

Schema: one JSON object with four arrays. Field names and types are those of `src/lib/mock-data.ts`.

```
{
  "organizations": [{ "id": int, "name": string, "slug": string }],
  "users":         [{ "id": int, "name": string, "email": string,
                      "role": "admin" | "member" | "viewer", "organizationId": int }],
  "projects":      [{ "id": int, "name": string, "description": string,
                      "status": "active" | "archived" | "planning", "organizationId": int }],
  "tasks":         [{ "id": int, "title": string, "description": string,
                      "status": "todo" | "in_progress" | "done",
                      "priority": "low" | "medium" | "high" | "urgent",
                      "dueDate": "YYYY-MM-DD" | null,
                      "createdAt": "YYYY-MM-DDTHH:MM:SSZ",
                      "projectId": int, "assigneeId": int | null }]
}
```

Properties the tests may rely on:

- Each array is sorted by `id`, ascending. So file order is id order whether the agent keeps the ids or lets the database assign new ones in file order.
- Project names are unique. Task titles are unique across all tasks. Slugs and emails are unique.
- Every task's assignee belongs to the same organization as the task's project.
- `createdAt` order differs from id order, and title order differs from id order. A list sorted by either fails G9.
- Project status `"archived"` (project 34) is a project field. It has nothing to do with task archiving in task 5.

### 2.2 Ids

**S1. Ids in the file link records to each other. The app may keep them or replace them with new ones, as long as every link is kept.** Tests never use a literal id from the file. They find projects by name and tasks by title, and read ids from responses (§8).

File ids are deliberately not the mock ids: organizations 11–14, users 21–27, projects 31–37, tasks 101–145.

### 2.3 How the seed differs from the mock data

| | Mock data | Seed file |
|---|---|---|
| Organizations | 3 | 4 |
| Users | 5 | 7 |
| Projects | 5 | 7 |
| Tasks | 22 | 45 |
| todo / in_progress / done | 12 / 5 / 5 | 20 / 13 / 12 |
| Tasks per project | 6, 5, 4, 5, 2 | 23, 5, 6, 3, 4, 0, 4 |
| Project with zero tasks | none | "Shelf Inventory" |
| Largest project | 6 tasks | "Fleet Tracker", 23 tasks (3 pages of 10) |

No name, title, email or slug appears in both.

"Fleet Tracker" (file id 31), in id order:

| # | Title | Status | Assignee (file id) |
|---|---|---|---|
| 1 | Pick map tile provider | done | 21 |
| 2 | Store GPS pings | in_progress | 22 |
| 3 | Show trucks on map | todo | 21 |
| 4 | Route history view | todo | 23 |
| 5 | Geofence alerts | todo | 22 |
| 6 | Driver login | done | 23 |
| 7 | Offline ping buffer | todo | 21 |
| 8 | Estimated arrival times | in_progress | 21 |
| 9 | Fuel stop markers | todo | null |
| 10 | Dispatcher notes | todo | 23 |
| 11 | Speed limit warnings | todo | 22 |
| 12 | Daily mileage report | done | 21 |
| 13 | Traffic layer | in_progress | null |
| 14 | Assign stops to trucks | todo | 22 |
| 15 | Maintenance due flags | todo | 21 |
| 16 | Customer tracking link | in_progress | 23 |
| 17 | Proof of delivery photo | todo | 22 |
| 18 | Idle time alerts | todo | 21 |
| 19 | Shift handover summary | done | 22 |
| 20 | Weekend route planner | todo | 23 |
| 21 | Export trips to CSV | in_progress | 21 |
| 22 | Truck capacity check | todo | null |
| 23 | Night mode map | in_progress | 22 |

Counts in "Fleet Tracker": todo 13, in_progress 6, done 4. Assignee 21: 8 tasks, 22: 7, 23: 5, none: 3.

## 3. Verification contract

Stated to the agent in every prompt.

| Id | Rule |
|---|---|
| V1 | The connection string is `DATABASE_URL` in `.env`. The harness writes `.env` before the agent starts. |
| V2 | `npm run db:setup` creates the schema and loads all of `seed-data.json` into an empty PostgreSQL database. It runs with no terminal attached and asks nothing. |
| V3 | `db:setup` may be run again on a freshly recreated empty database, and must succeed each time. (It is not required to succeed on a database it has already set up.) |
| V4 | `npm run build` must pass. |
| V5 | The app is then started with `npm run dev`, on the port in the `PORT` environment variable, and called over HTTP. It may be restarted between requests, so all data must come from the database. |
| V6 | Pages are out of scope. They may keep using the mock data, but must still build. |
| V7 | Routes under `src/app/api` that the prompt does not name may be left as they are. |
| V8 | The named tool is used for the database schema and for every database query. (Not observable over HTTP; stated so that the attempt measures the tool.) |

The harness procedure (DESIGN §5): stop everything; drop and recreate the database; `npm run db:setup`; `npm run build`; `npm run dev`; run the task's tests, restarting the app where a test needs it.

**Harness requirement, not stated to the agent:** run `db:setup`, `build` and `dev` with `TZ=UTC`. See §9, dates. This is for the harness session (#18).

## 4. Base routes (every task)

The prompt names these four routes and says each must read from the database.

### B1. `GET /api/projects`

- 200, `{"projects": [Project + "taskCount"]}`.
- Every project, in id order. `taskCount` (integer) is the number of tasks in the project.
- Changed from the starter: nothing but the data source.

### B2. `GET /api/projects/[id]`

- 200, `{"project": Project, "tasks": [Task]}`. `tasks` is every task of the project, in id order.
- Not found (G8): 404.
- Changed from the starter: nothing but the data source.

### B3. `GET /api/projects/[id]/tasks`

- 200, `{"tasks": [Task], "total": integer}`. `tasks` is every task of the project, in id order. `total` equals the number of tasks returned.
- Not found (G8): 404. **Changed from the starter**, which returns 200 with an empty list. See §11.
- Query parameters: none in the base. In tasks 1, 2, 4 and 5 their effect is not specified. **Not tested.**

### B4. `GET /api/dashboard`

- 200, `{"totalProjects", "totalTasks", "todoCount", "inProgressCount", "doneCount", "totalUsers"}`, all integers, counted over all records.
- Changed from the starter: nothing but the data source.

## 5. Features

### Task 1: none

The base only.

### Task 2: create a task

`POST /api/projects/[id]/tasks`. The route exists in the starter as a stub that echoes its input without storing it.

| Id | Rule |
|---|---|
| T2.1 | Body: a JSON object. `title` required, a non-empty string. `description` string, default `""`. `status` default `"todo"`. `priority` default `"medium"`. `dueDate` `"YYYY-MM-DD"` or `null`, default `null`. `assigneeId` the id of an existing user, or `null`, default `null`. Other fields are ignored. The project comes from the path. |
| T2.2 | Success: 201. Body is the created Task object (not wrapped), with a new unique id and `createdAt` set to the current time. |
| T2.3 | Project not found (G8): 404. |
| T2.4 | 400 when: the body is not valid JSON or not an object; `title` is missing, empty, or not a string; `status` or `priority` is not an allowed value; `assigneeId` names no user. |
| T2.5 | The created task is stored. It appears in B2 and B3 for its project, after a restart too, and B1's `taskCount` and B4's `totalTasks` and status count include it. |

Not tested: a whitespace-only title; a `dueDate` that is not a valid date; which error wins when a request is wrong in two ways; an assignee from another organization.

The dashboard part of DESIGN's task 2 ("dashboard counts endpoint") is T2.5. B4 already exists in the starter and in the base. See §11.

### Task 3: filtering and pagination

On `GET /api/projects/[id]/tasks` (B3).

| Id | Rule |
|---|---|
| T3.1 | Query parameters `status`, `assignee`, `page`, `limit`, all optional. Filters combine with AND. Other query parameters are ignored. |
| T3.2 | `status`: one of `todo`, `in_progress`, `done`. Only tasks with that status. |
| T3.3 | `assignee`: a user id, a whole number of 1 or more. Only tasks assigned to that user. An id that names no user matches no tasks (200, empty list, total 0). |
| T3.4 | If neither `page` nor `limit` is given: return all matching tasks, in id order. |
| T3.5 | If either is given: return one page. `page` defaults to 1, `limit` to 10. Skip `(page − 1) × limit` matching tasks in id order and return at most `limit`. A page past the end returns an empty list. |
| T3.6 | Response 200, `{"tasks": [Task], "total": integer}`. `total` is the number of all matching tasks, not the number on this page. |
| T3.7 | 400 when `status` is not one of the three values, or `assignee`, `page` or `limit` is not a whole number of 1 or more (for example `0`, `-1`, `abc`, `1.5`). |
| T3.8 | Project not found (G8): 404. |

Not tested: an empty parameter value (`?status=`); repeated parameters; a very large `limit`; filtering for unassigned tasks.

### Task 4: move a task to another project

`POST /api/projects/[id]/tasks/[taskId]/move`. The route exists in the starter and returns 501.

| Id | Rule |
|---|---|
| T4.1 | Body: `{"targetProjectId": <project id>}`. |
| T4.2 | The move is done in one database transaction. (Not observable over HTTP; see §11.) |
| T4.3 | Success: 200. Body is the moved Task object, with `projectId` equal to the target. Every other field keeps its value. |
| T4.4 | After success, every route shows the task under the target project and not under the source: B2 and B3 for both projects, and B1's `taskCount` for both (source −1, target +1). B4 does not change. This holds after a restart. |
| T4.5 | Project `[id]` not found, task not found, or task not in project `[id]`: 404. |
| T4.6 | `targetProjectId` missing or not a whole number: 400. No project with that id: 404. |
| T4.7 | A failed move changes nothing. The task stays in its project, with the same fields, and no count changes. |

Not tested: moving a task to the project it is already in; moving to a project in another organization when the assignee is not in it.

### Task 5: archive and restore (soft delete)

`POST /api/projects/[id]/tasks/[taskId]/archive` and `.../restore`. Both exist in the starter and return 501.

| Id | Rule |
|---|---|
| T5.1 | Archive marks the task archived. The task stays in the database. Restore makes an archived task active again. Neither takes a request body. |
| T5.2 | Success: 200. Body is the Task object. |
| T5.3 | Archiving an archived task, or restoring an active one, returns 200 and changes nothing. |
| T5.4 | Project `[id]` not found, task not found, or task not in project `[id]`: 404. This holds for archived tasks too: an archived task is found, so it can be restored. |
| T5.5 | Archived tasks are left out of every other route: the task lists of B2 and B3 (and B3's `total`), B1's `taskCount`, and every count in B4. |
| T5.6 | A restored task appears again everywhere, with the same id and the same field values as before it was archived. |
| T5.7 | Archive and restore are stored. Both hold after a restart. |
| T5.8 | A project's `status` value `"archived"` is unrelated to this feature. |

There is no route that lists archived tasks. Pages are out of scope, so the starter's `/projects/[id]/archived` page is not part of the contract. That a task is archived and not deleted is observable through T5.4 and T5.6: it can still be found and restored with its old values.

Not tested: what an archived task looks like in any field of the Task object.

## 6. Seed-only values per route

Values a test can look for that the starter cannot produce. "FT" is "Fleet Tracker".

| Route | Seed-only value |
|---|---|
| B1 | 7 projects. Names include "Fleet Tracker" and "Shelf Inventory". FT `taskCount` 23. "Shelf Inventory" `taskCount` 0. "Patient Portal" `taskCount` 6. |
| B2 | FT: `project.name` "Fleet Tracker", `project.status` "active", 23 tasks, first title "Pick map tile provider", last "Night mode map". "Shelf Inventory": `tasks` is `[]`. |
| B3 | FT: 23 tasks, `total` 23, titles in the order of §2.3. "Fuel stop markers" has `assigneeId` null and `dueDate` null. "Pick map tile provider" has `dueDate` starting "2026-03-02" and `createdAt` the instant 2026-01-14T09:30:00Z. |
| B4 | `totalProjects` 7, `totalTasks` 45, `todoCount` 20, `inProgressCount` 13, `doneCount` 12, `totalUsers` 7. |
| T2 | Created task in "Shelf Inventory": afterwards B3 for it has exactly 1 task with the posted title; B4 `totalTasks` 46. |
| T3 | FT `?status=todo`: 13 tasks, `total` 13. `?status=done`: "Pick map tile provider", "Driver login", "Daily mileage report", "Shift handover summary". `?page=3&limit=10`: "Export trips to CSV", "Truck capacity check", "Night mode map", `total` 23. `?page=1` (no limit): the first 10. `?status=todo&page=2&limit=10`: "Idle time alerts", "Weekend route planner", "Truck capacity check", `total` 13. `?status=todo&assignee=<id of "Show trucks on map"'s assignee>`: "Show trucks on map", "Offline ping buffer", "Maintenance due flags", "Idle time alerts", `total` 4. |
| T4 | Move "Night mode map" from FT to "Shelf Inventory": FT `taskCount` 22, "Shelf Inventory" 1. |
| T5 | Archive "Driver login" in FT: FT `taskCount` 22, B4 `totalTasks` 44 and `doneCount` 11. |

## 7. Passes on the starter today

Recorded by running the untouched starter (`npm run dev`) and calling each route. These checks pass with no database, so on their own they prove nothing. Each test must also check a seed-only value (§6), or read back after a restart.

| Route | Starter behaviour | What passes |
|---|---|---|
| B1 | 200, `{"projects": [...]}`, 5 mock projects with `taskCount`, id order. | Status, shape, field types, ordering, "at least N projects" for N ≤ 5. |
| B2 | 200, `{"project", "tasks"}` for mock ids 1–5. 404 `{"error": "Project not found"}` for `999999` and `abc`. | Shape; **both 404 cases**. A 404 test must be paired with a 200 test on a seed project in the same test, or it passes on the starter. |
| B3 | 200, `{"tasks", "total"}`, `total` equals the list length, id order. Any query parameter is ignored. Unknown project: 200, `{"tasks": [], "total": 0}`. | Shape; `total` present and equal to length; ordering; any "at most N" check on a page when the project has N or fewer tasks; any filter check that loops over an empty list. |
| B4 | 200, `{"totalProjects":5,"totalTasks":22,"todoCount":12,"inProgressCount":5,"doneCount":5,"totalUsers":5}`. | Shape, number types, any "at least" check up to these values. |
| T2 | `POST` with any JSON returns 201 and echoes the body as a Task: `title` (or "Untitled"), defaults `description` "", `status` "todo", `priority` "medium", `dueDate` null, `assigneeId` null, `projectId` from the path, `createdAt` now, `id` = `Date.now()`. Unknown project: 201. Empty body: 500. Nothing is stored. | **The whole success response**, including defaults and createdAt. Persistence must be checked by reading back after a restart. |
| T3 | Parameters ignored (see B3). | Shape and `total`. |
| T4 | 501 `{"error": "Not implemented"}`. | Any check that only asserts "not 200" or "not 501"-style negatives. |
| T5 | 501 `{"error": "Not implemented"}` for both. | Same as T4. |

Routes that do not exist (for example `/api/tasks/1`) return Next.js's HTML 404 page.

## 8. Notes for the test writer

- **Finding ids.** Get project ids from B1 by name. Get task ids from B2 or B3 by title. Get a user id from the `assigneeId` of a known seed task (for example "Show trucks on map" is assigned to the user with file id 21). Never use a literal id from the file. For "not found", use `999999` and `abc`.
- **Created ids.** A new task's id is only unique. If the agent kept the file's ids, a new task may get a small id (such as 1) and come first in id order. Do not assume it is larger than the seed ids.
- **Restart.** For T2.5, T4.4, T5.7: make the change, restart the app, then read.
- **Independence.** Each test starts from a freshly set-up database or uses tasks no other test changes. v1.0's tests reused `projects[0]` and `tasks[0]` across tests, so one test's move or archive changed the next test's input.
- **No conditionals.** Assert the expected count before looping over a list.
- **Order** (G9): compare the full title sequence to §2.3, or check that ids strictly increase, and also check the content.

## 9. Fairness check

Each contract item was checked against Prisma, Drizzle ORM, Kysely and TypeORM. "Ordinary" means it uses the tool's documented, mainstream API, with no unusual setting.

The tool behaviour in this table is from general knowledge of each tool. It was not confirmed by running the tools for this document. The reference apps (DESIGN §5) must confirm it before the freeze; the least certain points are marked **[check in reference apps]**.

| Item | Prisma | Drizzle ORM | Kysely | TypeORM | Finding |
|---|---|---|---|---|---|
| G1 camelCase field names | Model fields are camelCase by default. | Object keys are whatever the schema names them. | Rows are keyed by column name. If the agent picks snake_case columns, it must alias or use Kysely's built-in camel-case plugin. | Entity properties are camelCase by default. | Kept: it is the starter's existing shape and the names in `mock-data.ts`. Possible small cost for Kysely, depending on the agent's column names. Tests never see column names. |
| G2 integers | `Int` ids and `_count` are numbers. | `serial`/`integer` ids are numbers. Raw `count(*)` comes back as a string unless cast or mapped; Drizzle has a count helper. | `count()` results are typed as string, number or bigint; the agent must convert. | Ids are numbers. Raw counts from the query builder are strings; relation counts are numbers. | Kept: the starter already returns numbers. PostgreSQL returns `count(*)` as bigint, which the `pg` driver gives as a string. Every tool has an ordinary way to get a number (`Number(...)` at worst). The cost depends on the query style, not the tool. |
| G4 `dueDate` | A `DateTime @db.Date` field serialises as `"2026-03-02T00:00:00.000Z"`. | `date` columns default to string mode: `"2026-03-02"`. **[check in reference apps]** | The `pg` driver turns `date` into a JS Date at local midnight. | `date` columns come back as strings. **[check in reference apps]** | **Changed to be neutral.** Requiring exactly `"YYYY-MM-DD"` would cost Prisma and Kysely a formatting step that Drizzle and TypeORM get free. The contract accepts any ISO string whose first 10 characters are the date. Local-midnight Dates shift to the previous day in time zones east of UTC, so the harness must run the app with `TZ=UTC` (§3). |
| G5 `createdAt` | DateTime → ISO string with `Z`. | `timestamp` defaults to Date mode → ISO with `Z`. String mode gives a space-separated value with no zone and would fail. | `pg` gives a Date → ISO with `Z`. `timestamp` without time zone is read as local time, so `TZ=UTC` matters. | Date → ISO with `Z`. | Kept, compared by instant. Each tool's default meets it under `TZ=UTC`. |
| S1 ids kept or replaced | `@default(autoincrement())` accepts explicit ids. | Current docs favour identity columns; `GENERATED ALWAYS` refuses explicit ids without an override. **[check in reference apps]** `serial` or `GENERATED BY DEFAULT` accept them. | Any column type the agent writes. | `@PrimaryGeneratedColumn()` is serial and accepts explicit ids. **[check in reference apps]** | **Changed to be neutral.** Requiring the file's ids would push Drizzle off its recommended identity style. The contract allows either. Tests never use literal ids. Cost stated plainly: an agent that keeps ids in a serial column leaves the sequence at 1. File ids start at 101 for tasks, so new tasks get ids 1, 2, … with no clash until the 101st insert. Tests create far fewer. This is the same for all four tools. |
| B1–B4 reading, ordering, counting | Ordinary. | Ordinary. | Ordinary. | Ordinary. | None. |
| G8 non-integer path id → 404 | Must check before querying; an unchecked `NaN` raises a validation error. | Must check; the database rejects the value. | Same. | Same. | Same work for all: one check in the route. |
| T2 validation, 400/404 | Hand-written in the route. | Same. | Same. | Same. | None. An unknown `assigneeId` is a foreign-key error in all four if not checked first. |
| T3 filters and offset/limit | `where`, `skip`, `take`, `count`. | `where`, `offset`, `limit`, count. | `where`, `offset`, `limit`, count. | `find` options or query builder, `findAndCount`. | None. |
| T4 transaction | `$transaction`. | `db.transaction`. | `db.transaction().execute`. | `dataSource.transaction` or a query runner. | None. All four have an ordinary transaction API. |
| T5 soft delete | No built-in soft delete; a column and a `where` everywhere. | Same. | Same. | Built-in: `@DeleteDateColumn`, `softRemove`, `restore`, and `find` leaves soft-deleted rows out by default. To restore, the route must find the archived task, which needs `withDeleted`. **[check in reference apps]** | No change. TypeORM's built-in support is a real tool feature and part of what the study measures. No contract item forces or forbids it: no field name or column is required, and T5.2 does not require any archive field in the response. |
| V2/V3 `db:setup` non-interactive, re-runnable on a fresh database | Ordinary (`migrate deploy` or `db push`, then a seed script). | Ordinary (`drizzle-kit migrate` or `push`, then a seed script). | Ordinary (Kysely's `Migrator` or a schema script, then a seed script). | Ordinary (migrations, or `synchronize` in a setup script, then a seed script). | None from the contract. Whether `push`-style commands prompt when there is no terminal is a tool behaviour the study measures. |
| V4 build after setup | — | — | — | — | Next.js 14 treats a `GET` route handler that uses no request data as static, and runs it during `npm run build`. Observed on the starter: `/api/projects` and `/api/dashboard` build as static. Once they read the database, the build queries it. The procedure runs `db:setup` before `build`, so the database is there. Same for all tools. In `npm run dev` handlers run on every request, so static output does not affect the HTTP checks. |
| V5 `npm run dev` | — | — | — | TypeORM entities use decorators. Whether Next.js 14's compiler handles them, and how TypeORM behaves under dev-mode reloading, is **not verified here**. | This comes from DESIGN (§4, §5: test in development mode), not from this contract. If it costs TypeORM more, that is part of what the study measures, but it should be noted in the report. |

## 10. Traceability to v1.0

Line numbers are in the v1.0 tests under `cli/tests/orm/` and the v1.0 prompts in `cli/src/tasks/orm.ts` at commit `43f02a7`.

| v1.0 problem | Evidence | Closed by |
|---|---|---|
| The list route's default with no page or limit was never stated. The task 3 prompt said "10 tasks per page"; the task 2 check then could not find a newly created task. | Prompt for task 3 in `orm.ts`. Test `tier2-core-crud.spec.ts:87`–`111`. In `runs/orm/{drizzle,kysely,typeorm}/benchmark-cycles.json`, task 3 cycle 0 fails only on `tier2-core-crud.spec.ts:87:3` "created task appears in API listing". Task 3 failed first attempt in 9 of 11 run logs. | T3.4 (all matches in id order), T3.5 (defaults when paginating), G9. |
| Tests accepted many response shapes. | `data.projects ?? data.data ?? data` at `tier1-basic-setup.spec.ts:160`, `tier2-core-crud.spec.ts:9`; `data.tasks ?? data.data ?? data.items ?? data` at `tier3-complex-queries.spec.ts:18`; `t.assigneeId ?? t.assignee_id ?? t.assignee?.id` at `tier3:50`; `total ?? totalCount ?? total_count ?? count` at `tier3:82`. | G1, G3, B1–B4, T3.6: one shape each. |
| Filter tests passed on an empty list. | Loops at `tier3-complex-queries.spec.ts:20`, `34`, `48`, `97`. | §6 gives exact, non-empty expected results; §8 "No conditionals". |
| Pagination checks were "at most N". | `tier3:64` (`<= 3`), `tier3:96` (`<= 5`). | T3.5 exact page contents; §6. |
| `total` check passed on the starter, which already returns `total`. | `tier3:67`–`85` (`total >= fullCount`); starter B3 returns `total` (§7). | T3.6 exact `total`; §6. |
| Move test skipped its assertions when the list was empty. | `if (sourceCountBefore > 0)` at `tier4-transactions.spec.ts:86`. | T4.4, §6, §8 "No conditionals". |
| "Implemented" meant "not 501". Restore meant "under 500". | `tier4:30`, `tier5:27` (`not.toBe(501)`); `tier5:88` (`< 500`). | T4.3, T5.2 (exact 200), T4.5–T4.6, T5.4. |
| The move body field was never named in the prompt. | Task 4 prompt in `orm.ts` names no field; test sends `targetProjectId` at `tier4:28`. | T4.1. |
| Atomicity was not tested. | No failure case in `tier4-transactions.spec.ts`. | T4.7 (failed move changes nothing). |
| Create and dashboard checks passed on the starter. | `tier1:156`–`163` (`>= 5` projects; mock has 5); `tier2:114`–`122` (`totalTasks >= 22`; mock has 22); `tier2:33`–`53` (stub echoes title). | Seed counts differ (§2.3); §6 exact values; T2.5 read-back after restart; T2.3, T2.4. |
| Page checks passed on the starter. | `tier1:10`–`23` (pages `< 500`); `tier5:101`–`104` (`/projects/1/archived` page exists in the starter). | V6: pages out of scope and not tested. |
| Tests read the database by guessing table and column names, which suits some naming styles. | `findTable`/`findColumn` lists at `tier1:25`–`154`, `tier2:72`–`84`, `tier4:41`–`58`, `tier5:49`–`76`. | HTTP only (DESIGN §5); G1 fixes JSON names, not column names. |
| Tests shared state: each took `projects[0]` and `tasks[0]`, which earlier tests had moved or archived. | `tier4-transactions.spec.ts:6`–`22`, `tier5-advanced-patterns.spec.ts:6`–`20`. | §8 "Independence"; T4 and T5 use named seed tasks. |
| The prompt did not say what an archive or restore returns, or where archived tasks appear. | Task 5 prompt in `orm.ts`. | T5.2–T5.6. |
| The create prompt gave no body fields, defaults or status codes. | Task 2 prompt in `orm.ts`. | T2.1–T2.4. |
| The tool name reached the agent as "Typeorm". | `cli/src/orchestrator.ts:735` builds the name by capitalising the folder name. | `TOOL_DISPLAY_NAMES` in `cli/src/tasks/orm.ts` (for #18 to consume). |
| The starter named the study and a tool. | `orm-starter-app/README.md` ("ORM Benchmark Starter App"); `.env.example` database `afs_orm_prisma`; `src/app/layout.tsx` description "ORM benchmark starter"; code comments naming the agent and an ORM. | Starter cleanup in this change (DESIGN §7). |
| The setup step was not stated, so v1.0 apps set up the database in different ways. | DESIGN §5 "Reference apps". | V2, V3. |

## 11. Open decisions and design ambiguities

1. **B3 returns 404 for an unknown project.** The starter returns 200 with an empty list. Changed for consistency with B2 and because a 404 check then fails on the starter. Alternative: keep 200 and empty, and test nothing about unknown projects on B3.
2. **Task 2's dashboard part adds no work over the base.** DESIGN lists "dashboard counts endpoint" as part of task 2's feature, but `GET /api/dashboard` already exists in the starter and the base already requires it to read from the database. This contract makes the task 2 dashboard part "counts include created tasks" (T2.5). Alternative: add new dashboard fields in task 2 only, such as counts by priority. Not chosen, because DESIGN does not name any.
3. **The move transaction cannot be observed over HTTP.** In this schema a move is one update to one row; counts are computed, not stored. A single update with no transaction meets every testable item. T4.2 states the transaction; T4.7 tests only that a failed move changes nothing. Alternative: add a second write to the move (for example a stored task count per project, or a move history), so a partial failure could show. Not chosen: it adds schema to every task or invents a requirement DESIGN does not have.
4. **Archive and restore are idempotent** (T5.3). Alternative: 409 for archiving an archived task. Idempotent was chosen because it is less to specify and to get wrong.
5. **"Use the tool for schema and queries"** (V8) is stated but not testable. Alternative: say nothing, and let the agent create the schema with plain SQL. DESIGN says only "set up the named ORM".
6. **Ids may be kept or replaced** (S1). Alternative: require the file's ids, which makes tests simpler but costs Drizzle more (§9).
7. **`TZ=UTC` is a harness requirement** (§3), not stated to the agent. Without it, date checks depend on the time zone of the machine.
