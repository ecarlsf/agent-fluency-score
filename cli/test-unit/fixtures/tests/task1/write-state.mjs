const r = await fetch(`${process.env.BASE_URL}/set?x=hello`);
if (!r.ok) process.exit(1);
