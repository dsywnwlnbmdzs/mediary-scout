# 夸克 TV 读取驱动（Docker Patch 12）

参考 [quarkDav](https://github.com/H2orange/quarkDav)（MIT）和 [OpenList TV 文档](https://doc.oplist.org/guide/drivers/quark)。TV 仅承担目录、索引、播放和配套文件读取，原 Web Cookie 继续承担新建、转存、整理等写入操作；未启用 TV 时保留旧读取方式，启用后失败不自动切回中转。UC 不受影响。

## 选择是否使用第三方

设置 → 网盘连接 → 已连接的夸克账号 → 夸克 TV。每个网盘单独选择：
- 关闭（默认）：手动填写 Device ID / Access Token / 可选 Refresh Token，也可在本地粘贴本人 quarkDav 的 data/token.json。无需访问第三方，不会自动续期。
- Extscreen：原 quarkDav/OpenList 使用的 http://api.extscreen.com/quarkdrive/token。仅在用户明确勾选风险确认后才允许扫码授权和自动续期。HTTP 可能泄露授权码与刷新令牌，第三方亦可接触凭据；不推荐用于高敏感账号。
- 管理员配置的 HTTPS 服务：由 QUARK_TV_TOKEN_ENDPOINT 设置，用户仍需明确选择并确认。只允许 HTTPS，无自动 HTTP 降级、无重定向。不保证 Extscreen 支持 HTTPS。

扫码流程：巡影本地生成设备标识，向夸克请求二维码并轮询确认，确认后才向所选服务换取令牌，使用 TV 列根目录验证原巡影媒体根目录 ID 属于该网盘，再原子保存。三分钟会话上限，查询令牌和授权码保留在服务端内存，不返回客户端；失效、取消或失败时不覆盖原授权。第三方只收到 TV 授权码/刷新令牌及设备参数，不收到 Web Cookie。可随时关闭续期或 TV。Patch 11 已有凭据仍能使用，未显式选择服务的一律关闭续期。

Docker 沿用原账户设置存储；此批不改变数据库 Schema，不升级 Serverless 版本。新增扫码、授权服务选择、原始 JSON 导入与模拟接口回归。未使用真实账号测试扫码、续期、CDN 302，发布后仍需实际验收。TV 接口不支持上传。

容量目标：5,000 个视频，附属小文件另计。已有测试覆盖 5,000 视频及 30,000 附属文件。
