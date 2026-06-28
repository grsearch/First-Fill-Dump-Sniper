# First-Fill Dump Sniper

Solana PumpSwap 大额卖单监控与纸上交易服务。系统默认 `PAPER_MODE`，任何无法确认的解析、池状态、费用或健康状态都会跳过开仓。当前版本不包含真金执行器，也会拒绝切换到 `LIVE_MODE`。

## 已实现

- Solana webhook 代币接入、地址校验、去重与 Birdeye eligibility 过滤。
- 独立 Worker 接收 ShredStream UDP；异常退出后自动退避重启。
- 只处理能确定解析的顶层直接 PumpSwap sell；Jupiter/未知 CPI 路由记录后跳过。
- RPC 持续同步池金库余额和 slot，并驱动纸上持仓估值、止盈、止损和按 slot 强制退出。
- 使用 PumpSwap 官方 SDK 的动态费用模型，包括 LP、协议、创建者及费用档位，而不是固定 `feeBps`。
- PostgreSQL 持久化、Redis 健康检查、结构化日志、WebSocket 控制台。
- `TRADING_OFF`、`MONITOR_ONLY`、`PAPER_MODE` 和紧急停止。
- 所有写接口使用管理令牌；控制台令牌只保存在当前浏览器标签页。

## 安全边界

- `LIVE_MODE` 明确不可用，不读取私钥，也不会构造或发送真金交易。
- 同槽或未来槽的 RPC 快照可能已经包含目标卖单，因此会拒绝用它重复投影。
- 池 mint、池地址及两个金库账户必须与链上 Pool 账户一致。
- ShredStream、RPC slot、池同步、数据库或执行器不是新鲜的 `OK` 状态时拒绝开仓。
- Shred 阶段没有执行后的 inner instructions，因此不声称支持 Jupiter CPI 抢跑。
- Birdeye 只用于 eligibility 和展示，不用于触发或退出报价。

## 本地启动

需要 Node.js 22+、pnpm 和 Docker。

```bash
cp .env.example .env
docker compose up -d
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm build
pnpm start
```

打开 <http://127.0.0.1:8787>。先替换 `.env` 中所有 `replace-...` 值。

生产环境必须配置：

- 至少 24 字符且非占位符的 `API_ADMIN_TOKEN`
- `DATABASE_URL`
- `SOLANA_RPC_URL`
- `BIRDEYE_API_KEY`
- `SHREDSTREAM_PORT`

## ShredStream

在 ShredStream 控制台把流量指向服务器公网 IPv4 和 `SHREDSTREAM_PORT`，并开放对应 UDP 端口。Linux 接收缓冲建议：

```bash
sudo cp deploy/99-first-fill-udp.conf /etc/sysctl.d/99-first-fill-udp.conf
sudo sysctl --system
```

接收 Worker 使用官方 shredstream SDK。直接 sell 的 discriminator 与账户顺序来自 PumpSwap 官方 IDL；地址表无法完整解析、账户缺失或 quote mint 不是 WSOL 时会标记为不确定并跳过。

## 纸上验收

开发模拟入口默认关闭。只在隔离环境设置 `ENABLE_DEV_INGEST=true`，然后先调用 `POST /api/dev/seed` 写入 ACTIVE token 和手工池，再调用 `POST /api/dev/observations` 输入 sell。

进入未来 LIVE 阶段前，至少收集 100 个有效 dump signals，并检查 0-slot 率、p95 延迟、skip reason 分布、池状态准确性和退出报价。不要把开发模拟数据当作 LIVE 验收数据。

## systemd 部署

```bash
sudo useradd --system --home /opt/first-fill-bot --shell /usr/sbin/nologin firstfill
sudo mkdir -p /opt/first-fill-bot
sudo chown -R firstfill:firstfill /opt/first-fill-bot
sudo cp deploy/first-fill-bot.service /etc/systemd/system/
sudo cp .env /etc/first-fill-bot.env
sudo chmod 600 /etc/first-fill-bot.env
sudo systemctl daemon-reload
sudo systemctl enable --now first-fill-bot
journalctl -u first-fill-bot -f
```

## 主要 API

- `POST /webhook/add-token`
- `GET /api/status`, `/api/watchlist`, `/api/signals`, `/api/trades`, `/api/positions`
- `GET /api/pnl/daily`, `/api/pnl/monthly`, `/api/latency`, `/api/health`, `/api/config`
- `POST /api/config`, `/api/mode`, `/api/position/:id/close`
- `POST /api/pools`（仅开发模拟模式）
- `WS /ws/dashboard`

## 官方资料

- [PumpSwap SDK](https://github.com/pump-fun/pump-swap-sdk)
- [PumpSwap IDL](https://github.com/pump-fun/pump-public-docs/tree/main/idl)
- [Birdeye Token Overview](https://docs.birdeye.so/reference/get-defi-token_overview)
- [Birdeye Token Creation Info](https://docs.birdeye.so/reference/get-defi-token_creation_info)
- [ShredStream SDK](https://docs.shredstream.com/en/receiving-data/sdk-quickstart)
