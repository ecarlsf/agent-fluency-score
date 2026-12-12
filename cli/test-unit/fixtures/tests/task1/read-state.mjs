const got = await (await fetch(`${process.env.BASE_URL}/state`)).text();
if (got !== "hello") { console.error(`state lost across restart: ${got}`); process.exit(1); }
