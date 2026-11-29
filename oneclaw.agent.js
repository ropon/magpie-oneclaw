export const agent = {
  id: "oneclaw",
  name: "OneClaw",
  dir: "~/.oneclaw",
  config: "~/.oneclaw/config/magpie-agent.json",
  model: "model",
  ua: ["OneClaw-Desktop", "OneClaw-Agent"],
  notice: "OneClaw reads this connection for its default model. Use a OneClaw build with Magpie Agent support.",
};

export function connect({ gateway }) {
  if (gateway.key !== "magpie-oneclaw" ||
      !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/v1\/?$/i.test(gateway.v1))
    throw new Error("OneClaw's Agent connection requires the local Magpie gateway");
  return { version: 1, baseUrl: gateway.v1, apiKey: gateway.key };
}
