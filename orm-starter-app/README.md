# ProjectHub

A small project management app.

## Stack

- **Framework:** Next.js 14 (App Router)
- **Database:** PostgreSQL (connection via `DATABASE_URL` in `.env`)
- **UI:** Tailwind CSS + shadcn/ui
- **Data:** Mock data in `src/lib/mock-data.ts`. Seed data for a database in `seed-data.json`.

## Pages

| Route | Description |
|-------|-------------|
| `/` | Landing page |
| `/dashboard` | Organization stats overview |
| `/projects` | Project list |
| `/projects/[id]` | Project detail with task list |
| `/projects/[id]/tasks/new` | New task form |
| `/projects/[id]/archived` | Archived tasks |

## API Routes

| Endpoint | Description |
|----------|-------------|
| `GET /api/dashboard` | Dashboard stats |
| `GET /api/projects` | List projects with task counts |
| `GET /api/projects/[id]` | One project with its tasks |
| `GET /api/projects/[id]/tasks` | List tasks for a project |
| `POST /api/projects/[id]/tasks` | Create a task (not stored yet) |
| `POST /api/projects/[id]/tasks/[taskId]/move` | Move a task to another project (not implemented) |
| `POST /api/projects/[id]/tasks/[taskId]/archive` | Archive a task (not implemented) |
| `POST /api/projects/[id]/tasks/[taskId]/restore` | Restore an archived task (not implemented) |

## Data Model

Defined in `src/lib/mock-data.ts`:

- **Organization**: id, name, slug
- **User**: id, name, email, role, organizationId
- **Project**: id, name, description, status, organizationId
- **Task**: id, title, description, status, priority, dueDate, createdAt, projectId, assigneeId

## Setup

```bash
npm install
cp .env.example .env   # Set DATABASE_URL
npm run dev
```
