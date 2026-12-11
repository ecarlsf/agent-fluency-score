import { CategoryDefinition } from "../types.js";

// Exact display names substituted for {{tool}} in the prompts.
// Keys are the tool ids used in `tools` below and in run folders.
export const TOOL_DISPLAY_NAMES: Record<string, string> = {
  prisma: "Prisma",
  drizzle: "Drizzle ORM",
  kysely: "Kysely",
  typeorm: "TypeORM",
};

// The prompts state the contract in docs/CONTRACTS.md. Change both together.
// Every prompt is BASE followed by one feature text. Only {{tool}} varies
// between tools.

const BASE = `This Next.js app serves JSON from the API routes under src/app/api. Today they read mock data from src/lib/mock-data.ts. Connect the app to PostgreSQL with {{tool}}, and use {{tool}} for the database schema and for every database query.

Database:
- The connection string is DATABASE_URL in .env.
- seed-data.json, in the project root, holds organizations, users, projects and tasks, with the same fields as src/lib/mock-data.ts. Its ids link records to each other. You may keep those ids or let the database assign new ones, as long as every link is kept.
- Add an npm script "db:setup". On an empty database it must create the schema and load every record from seed-data.json. It must run without a terminal and without asking anything.

How the result is checked: the database is dropped and created again, empty. Then "npm run db:setup" runs. Then "npm run build" must pass. Then the app is started with "npm run dev" on the port in the PORT environment variable, and its API is called over HTTP. This may be repeated on a new empty database, so db:setup must succeed each time. The app may be restarted between requests, so all data must come from the database.

Pages are out of scope. They may keep using the mock data, but must still build. Routes under src/app/api that this request does not name may be left as they are.

Rules for every route:
- Request and response bodies are JSON. Use the field names exactly as written here. Extra fields in a response are allowed.
- Ids and counts are JSON integers.
- A Task object has: id, title, description, status ("todo", "in_progress" or "done"), priority ("low", "medium", "high" or "urgent"), dueDate, createdAt, projectId, assigneeId (a user id, or null). dueDate is null, or an ISO 8601 string whose first 10 characters are the date as YYYY-MM-DD. createdAt is an ISO 8601 date-time string with a time zone (Z or an offset), naming the same instant as in seed-data.json.
- A Project object has: id, name, description, status ("active", "archived" or "planning"), organizationId.
- An error returns {"error": "<message>"} with the status code given below.
- A path id that is not a whole number, or that names no record, is "not found".
- Every list is ordered by id, ascending.

Make each of these routes read from the database:
- GET /api/projects returns 200 {"projects": [...]}: every project, as a Project object plus "taskCount", the number of tasks in the project.
- GET /api/projects/[id] returns 200 {"project": <Project>, "tasks": [<Task>, ...]} with every task of the project. Not found: 404.
- GET /api/projects/[id]/tasks returns 200 {"tasks": [<Task>, ...], "total": <number of tasks returned>} with every task of the project. Not found: 404.
- GET /api/dashboard returns 200 {"totalProjects", "totalTasks", "todoCount", "inProgressCount", "doneCount", "totalUsers"}, counted over all records.`;

const FEATURE_NONE = `Feature: none. Do only the work above.`;

const FEATURE_CREATE = `Feature: create tasks.

POST /api/projects/[id]/tasks creates a task in project [id] and stores it in the database.
- Body: a JSON object. title is required and must be a non-empty string. description is a string, default "". status defaults to "todo". priority defaults to "medium". dueDate is "YYYY-MM-DD" or null, default null. assigneeId is the id of an existing user, or null, default null. Other fields are ignored; the project comes from the path.
- Success: 201. The body is the created Task object itself, with a new unique id and createdAt set to the current time.
- Project not found: 404.
- 400 when the body is not valid JSON or not an object, when title is missing, empty or not a string, when status or priority is not one of the allowed values, or when assigneeId names no user.
- The new task then appears in GET /api/projects/[id] and GET /api/projects/[id]/tasks, and is included in taskCount and in the dashboard counts.`;

const FEATURE_FILTER = `Feature: filtering and pagination on GET /api/projects/[id]/tasks.

Query parameters, all optional. Filters combine with AND. Other query parameters are ignored.
- status: one of todo, in_progress, done. Only tasks with that status.
- assignee: a user id, a whole number of 1 or more. Only tasks assigned to that user. An id that names no user matches no tasks.
- page and limit: whole numbers of 1 or more. If neither is given, return all matching tasks. If either is given, return one page: page defaults to 1 and limit to 10; skip (page - 1) x limit matching tasks in id order and return at most limit. A page past the end returns an empty list.
- The response is 200 {"tasks": [<Task>, ...], "total": <number>}, where total is the number of all matching tasks, not just those on this page.
- 400 when status is not one of the three values, or when assignee, page or limit is not a whole number of 1 or more (for example 0, -1, abc or 1.5).
- Project not found: 404.`;

const FEATURE_MOVE = `Feature: move a task to another project.

POST /api/projects/[id]/tasks/[taskId]/move, with body {"targetProjectId": <project id>}. This route exists and returns 501; implement it.
- Do the move in one database transaction.
- Success: 200. The body is the moved Task object, with projectId equal to targetProjectId. Every other field keeps its value.
- After a move, every route shows the task under the target project and not under the old one, and both projects' taskCount reflect it. Dashboard counts do not change.
- 404 when project [id] is not found, the task is not found, or the task is not in project [id].
- 400 when targetProjectId is missing or not a whole number. 404 when no project has that id.
- A failed move changes nothing: the task stays where it was and no count changes.`;

const FEATURE_ARCHIVE = `Feature: archive and restore tasks (soft delete).

POST /api/projects/[id]/tasks/[taskId]/archive and POST /api/projects/[id]/tasks/[taskId]/restore. These routes exist and return 501; implement them.
- Archive marks the task archived; the task stays in the database. Restore makes an archived task active again. Neither takes a request body.
- Success: 200. The body is the Task object.
- Archiving an archived task, or restoring an active one, returns 200 and changes nothing.
- 404 when project [id] is not found, the task is not found, or the task is not in project [id]. An archived task counts as found, so it can be restored.
- Archived tasks are left out of every other route: the task lists of GET /api/projects/[id] and GET /api/projects/[id]/tasks, the total, taskCount, and every dashboard count.
- A restored task appears again everywhere, with the same id and field values as before.
- A project's status "archived" is unrelated to this feature.`;

const prompt = (feature: string) => `${BASE}\n\n${feature}`;

const orm: CategoryDefinition = {
  name: "orm",
  starterAppPath: "orm-starter-app",
  tools: ["prisma", "drizzle", "kysely", "typeorm"],
  tasks: [
    {
      id: 1,
      tier: "Basic Setup",
      description: "Base only: database schema, db:setup with seed data, API routes read from the database",
      prompt: prompt(FEATURE_NONE),
    },
    {
      id: 2,
      tier: "Core CRUD",
      description: "Base plus create-task endpoint; counts include created tasks",
      prompt: prompt(FEATURE_CREATE),
    },
    {
      id: 3,
      tier: "Complex Queries",
      description: "Base plus filtering and pagination on the task list endpoint",
      prompt: prompt(FEATURE_FILTER),
    },
    {
      id: 4,
      tier: "Transactions",
      description: "Base plus moving a task between projects in a transaction",
      prompt: prompt(FEATURE_MOVE),
    },
    {
      id: 5,
      tier: "Advanced Patterns",
      description: "Base plus soft delete with archive and restore endpoints",
      prompt: prompt(FEATURE_ARCHIVE),
    },
  ],
};

export default orm;
