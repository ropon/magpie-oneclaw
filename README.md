# OneClaw for Magpie

在 Magpie 左侧的「插件 → OneClaw」管理模型账号，查看按天用量，以及浏览会话和请求上下文。

## 安装

在 Magpie 的「插件 → 发现」搜索 **OneClaw**。也可以在 **添加插件** 输入 `github:ropon/magpie-oneclaw`，或运行：

```sh
magpie plugin add github:ropon/magpie-oneclaw
```

需要一个带 `oneclaw-management.mjs` 的 OneClaw Desktop 构建。插件在 macOS 上会自动查找 `/Applications/OneClaw.app`。其他安装位置可在插件选项里设置 `oneclawResources` 为安装包的 Resources 目录。对于尚未包含管理入口的 OneClaw 安装包，可以使用带管理入口的 OneClaw 源码检出。

源码检出需已安装 OneClaw 依赖。在 Magpie 的插件选项填写绝对路径：

```json
{
  "oneclawSource": "/path/to/OneClaw",
  "nodeExecutable": "/path/to/node",
  "profile": "/path/to/oneclaw-profile"
}
```

Node 需 22.19 或更新。省略 `profile` 时使用 OneClaw 默认 profile 或当前环境的 `ONECLAW_HOME`。服务默认绑定本机 3479，端口冲突时可用 `port` 调整。

## 功能

- **模型**：添加或编辑自定义模型，设默认账号，从 Magpie 网关的模型目录选模型。模型配置和凭据由 OneClaw 保存。
- **用量**：今天、最近 7 天、最近 30 天、全部和指定日期。也可以点每日用量图跳到当天。日期按 OneClaw 宿主的本地时区计算。
- **会话**：按标题或项目路径搜索，浏览历史消息、工具名称和结果。会话里的「提示词详情」展示已保存的系统上下文、请求来源和变更摘要，用户原文在消息列表中。

插件根据需要调用本地管理进程。已保存的用量和会话可以在 OneClaw Desktop 关闭时读取。启用 Magpie Web 页面访问时，能打开此插件页的已认证用户也可以访问该机器上选定的 OneClaw profile。

## English

Install `github:ropon/magpie-oneclaw` in Magpie and open **Plugins → OneClaw**. The plugin needs a compatible OneClaw build or source checkout. It edits models through OneClaw's account API and reads the local session and usage journals. Choose a date in **Usage**, or click a day in the trend. **Sessions** includes the saved messages and per-request prompt context.
