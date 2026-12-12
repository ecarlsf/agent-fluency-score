const tz = await (await fetch(`${process.env.BASE_URL}/tz`)).text();
if (tz !== "UTC") { console.error(`app TZ is ${tz}, expected UTC`); process.exit(1); }
const got = await (await fetch(`${process.env.BASE_URL}/value`)).text();
if (got !== "42") {
  console.error(`expected 42 but got ${got} (app at ${process.env.APP_DIR}/value.txt)`);
  process.exit(1);
}
