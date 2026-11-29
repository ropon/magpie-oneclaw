export const agent = {
  id: "oneclaw",
  name: "OneClaw",
  icon: "https://raw.githubusercontent.com/ropon/magpie-oneclaw/main/page/oneclaw.png",
  dir: "~/.oneclaw",
  config: "~/.oneclaw/config/magpie-agent.json",
  model: "model",
  ua: ["OneClaw-Desktop", "OneClaw-Agent"],
};

export function connect({ gateway }) {
  if (gateway.key !== "magpie-oneclaw" ||
      !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/v1\/?$/i.test(gateway.v1))
    throw new Error("OneClaw's Agent connection requires the local Magpie gateway");
  return { version: 1, baseUrl: gateway.v1, apiKey: gateway.key };
}
