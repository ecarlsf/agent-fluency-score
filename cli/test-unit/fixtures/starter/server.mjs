// Tiny stand-in for the starter app. GET /value returns value.txt; /set and /state persist across restarts.
import http from "node:http";
import fs from "node:fs";
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  console.log(`request ${url.pathname}`);
  if (url.pathname === "/value") {
    const v = fs.readFileSync("value.txt", "utf-8").trim();
    console.log(`served value ${v} from ${process.cwd()}`);
    return res.end(v);
  }
  if (url.pathname === "/tz") return res.end(process.env.TZ ?? "unset");
  if (url.pathname === "/set") { fs.writeFileSync("state.json", url.searchParams.get("x") ?? ""); return res.end("ok"); }
  if (url.pathname === "/state") return res.end(fs.existsSync("state.json") ? fs.readFileSync("state.json", "utf-8") : "none");
  res.end("hello");
}).listen(port, "127.0.0.1");
