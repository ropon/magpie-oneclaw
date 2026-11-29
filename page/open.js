(async () => {
  await magpie.ready;
  const language = magpie.theme?.lang || "en";
  const dark = magpie.theme?.dark ? "dark" : "light";
  document.getElementById("status").textContent = language.startsWith("zh") ? "正在打开 OneClaw…" : "Opening OneClaw…";
  const options = await magpie.options.get();
  const port = Number(options?.port ?? 3479);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid OneClaw page port");
  const target = new URL(magpie.service || `http://127.0.0.1:${port}/`);
  target.searchParams.set("lang", language);
  target.searchParams.set("appearance", dark);
  location.replace(target.href);
})().catch(error => { document.getElementById("status").textContent = error.message; });
