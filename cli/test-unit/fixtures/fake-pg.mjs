// Stands in for a PostgreSQL server that a container can reach: answers like one that rejects the connection.
// Runs as its own process because the harness's pre-flight blocks its parent's event loop.
import net from "node:net";
const srv = net.createServer((s) => {
  let first = true;
  s.on("data", () => {
    if (first) { first = false; s.write("N"); return; } // libpq asks about SSL first: "no"
    const msg = Buffer.from("SFATAL\0C57P03\0Mtest\0\0");
    const h = Buffer.alloc(5); h.write("E"); h.writeInt32BE(4 + msg.length, 1);
    s.end(Buffer.concat([h, msg]));
  });
  s.on("error", () => {});
});
srv.listen(0, "0.0.0.0", () => console.log(srv.address().port));
