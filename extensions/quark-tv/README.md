# 夸克 TV 读取驱动

两个版本共用同一实现。依据 [quarkDav](https://github.com/H2orange/quarkDav)（MIT）与 [OpenList TV 驱动文档](https://doc.oplist.org/guide/drivers/quark) 的接口能力，TV 仅承担目录、索引、播放和字幕/NFO 读取。原已授权的 Web Cookie 继续承担新建、转存、整理等写入操作；无 TV 凭据时保留旧读取方式，启用后失败不自动切回带宽中转。UC 不受影响。

在设置 → 网盘连接 → 已连接的夸克账号 → 夸克 TV 导入本人已授权的 Device ID / Access Token / 可选 Refresh Token。保存前用 TV 列根目录确认原巡影媒体根目录 ID 确实属于该网盘；不匹配不保存。凭据不会从页面/API 返回。Serverless 使用 D1 加密账户设置；原 Docker 沿用原账户设置的存储机制。

两个参考实现的 token relay 默认是明文 HTTP，本项目不启用。只在部署管理员明确配置可信的 HTTPS `QUARK_TV_TOKEN_ENDPOINT` 时尝试续期，按返回令牌执行 CAS 更新，避免覆盖另一次授权。没有服务或刷新失效时需重新授权。独立 TV 扫码、真实 CDN 302 播放与真实 token 续期尚待验收。TV 接口不支持上传，本次不声称 NFO/海报写入完成。

容量目标：5,000 个视频，附属小文件另计；测试 5,000 个视频分布在 5,000 个目录并带 30,000 个配套文件。原 Docker 不改变原数据库。
