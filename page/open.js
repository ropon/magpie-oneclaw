(async () => {
  await magpie.ready;
  const language = magpie.theme?.lang || "en";
  const dark = magpie.theme?.dark ? "dark" : "light";
  document.getElementById("status").textContent = language.startsWith("zh") ? "正在打开 OneClaw…" : "Opening OneClaw…";
  let service = magpie.service;
  if (!service) {
    const options = await magpie.options.get();
    const port = Number(options?.port ?? 3479);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid OneClaw page port");
    service = `http://127.0.0.1:${port}/`;
  }
  const target = new URL(service);
  target.searchParams.set("lang", language);
  target.searchParams.set("appearance", dark);
  if (magpie.theme?.tokens) target.hash = new URLSearchParams(magpie.theme.tokens).toString();
  location.replace(target.href);
})().catch(error => { document.getElementById("status").textContent = error.message; });
