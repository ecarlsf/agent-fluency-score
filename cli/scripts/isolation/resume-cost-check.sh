#!/bin/sh
# Owner-run check (it makes two short agent calls): does a resumed invocation
# report only its own cost, or the running total of the session?
# Needs CLAUDE_CODE_OAUTH_TOKEN in the environment. Sends prompts on stdin, as
# the harness does. Prints two result summaries and a verdict.
set -eu
: "${CLAUDE_CODE_OAUTH_TOKEN:?export CLAUDE_CODE_OAUTH_TOKEN first (docs/ISOLATION.md section 7)}"
docker run --rm -i -e CLAUDE_CODE_OAUTH_TOKEN -e TZ=UTC "${AFS_AGENT_IMAGE:-afs-iso-agent:2.1.323}" sh -s <<'IN'
set -eu
F="--output-format json --model claude-opus-5-5 --effort high"
printf 'Write the whole numbers from 1 to 300, one per line. Use no tools.' | claude -p $F > /tmp/1.json
SID=$(node -p 'JSON.parse(require("fs").readFileSync("/tmp/1.json")).session_id')
printf 'Reply with the single word: ok' | claude -p --resume "$SID" $F > /tmp/2.json
node -e '
const [a, b] = [1, 2].map((i) => JSON.parse(require("fs").readFileSync(`/tmp/${i}.json`)));
const out = (r) => Object.values(r.modelUsage).reduce((n, u) => n + u.outputTokens, 0);
[a, b].forEach((r, i) => console.log(`invocation ${i + 1}: is_error=${r.is_error} cost=${r.total_cost_usd} outputTokens=${out(r)} sameSession=${r.session_id === a.session_id} result=${JSON.stringify(String(r.result).slice(-12))}`));
if (a.is_error || b.is_error || out(a) < 300) console.log("VERDICT: not usable, an invocation failed or the first was too short");
else console.log(out(b) >= out(a) ? "VERDICT: running total (the harness must subtract)" : "VERDICT: own cost only (the harness sum is right)");
'
IN
