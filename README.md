# lifelog-query

[Glance](https://github.com/Myka2003/glance) 的无状态查询服务。通过只读数据库角色访问 Neon，沿用 `results.<refId>.frames[0].data.values` 列式协议。不需要 Grafana、持久卷或公网域名。

## 运行

Node 24。通过进程环境或平台的运行时密钥注入 `DATABASE_URL`（最小权限只读角色，禁止 owner）和独立 `QUERY_TOKEN`（对应站点 `LIFELOG_QUERY_TOKEN`）。缺失即拒绝启动；旧匿名开关和 Grafana 令牌不生效。

```bash
npm ci --ignore-scripts
node --test
npm start
```

| 环境 | 地址 | 查询权限 |
| --- | --- | --- |
| 本地默认 | `127.0.0.1:18083` | `QUERY_PROFILE=public`，公开文娱、健康体育和工程视图 |
| 本地完整 | `HOST=127.0.0.1 QUERY_PROFILE=local npm start` | 同一展示契约，保留回环限制，不再接受旧的健康底表 SQL |
| 公开版 Dockerfile | `HOST=0.0.0.0 PORT=18083` | `public`，只对站点内部网络开放，不映射宿主机端口 |

`server.js` 是标准容器入口，`api/` 下旧平台适配器不打入镜像。生产只读角色要独立限制可读表与视图，不能因为有查询清单就扩大授权。数据库连接和服务令牌均不能下发到浏览器。

## 资源与退出

`lib/server.js` 管理认证、请求上限、截止时间和退出，`lib/handler.js` 校验完整批次并适配帧，`lib/pool.js` 仅负责调度与有界缓存。共享范围是一台服务进程的一套凭据，不跨数据库或实例复用。每个调用方有独立的取消信号和 refId；最后一个订阅者离开才取消底层 fetch。取消 HTTP 不等于已确认 PostgreSQL 后端终止，生产只读角色还应设置语句超时。

| 运行时变量 | 默认值 | 作用 |
| --- | ---: | --- |
| `MAX_REQUESTS` | 40 | 在途请求，超限返回 503，不阻塞探活 |
| `DB_CONCURRENCY` | 6 | 同时执行的不同 SQL，另有最多 24 个排队任务 |
| `QUERY_TIMEOUT_MS` | 4500 | 含排队的请求期限；超时 504 |
| `CACHE_TTL_MS` / `CACHE_KIB` | 30000 / 2048 | 缓存成功帧，按序列化字节估算；任一为零关闭缓存，仍合并并发 |
| `DRAIN_MS` | 10000 | 停止接入后等待已有请求的上限，必须短于平台终止宽限 |

默认按需模式的缓存不后台刷新，不兜底错误结果；V8 老生代上限与容器内存上限不是同一个指标。只有固定的、无用户身份差异的只读查询才适合这个共享策略。增加多用户数据前必须按授权范围隔离。

## 跨区部署可选：公开查询预载

默认不开启。只用于单一公开授权域：`node scripts/query-lock.mjs ../glance-site/config/pages --public-manifest > public.json` 会先核对锁文件，再仅输出公开 SQL；将文件只读挂载并设置 `PUBLIC_PRELOAD_FILE`。启动先验证清单和每条摘要，最多四路并发，整批成功才替换内存结果，单版序列化大小受 `CACHE_KIB` 限制（切换时会短时持有两版）。`/api/ready` 就绪才启动 web。仅成功批次可服务；没有版本或已超过 24 小时时返回 503。重启不保留内存数据。一次批次 90 秒上限，失败从 30 秒开始指数退避；正常每 `PUBLIC_REFRESH_SECONDS` 秒重载，默认 3600，范围 900–21600。不是同一个数据库事务，且即使零访问也会唤醒数据库。这个模式不使用 `CACHE_TTL_MS`；网页自身的组件缓存仍会增加可见延迟。

可选的 `PUBLIC_ASSET_MAP` 和 `PUBLIC_ASSET_FIELDS` 只用于预载。将已验证的 HTTPS 对象 URL 在指定图片列中精确映射为同源 `/assets/...`，未命中保留原值；不会转发任意 URL。资产清单、静态文件和版本组合须一起验收，不能将私有桶放入清单。

## 持续交付

- PR 只跑测试及镜像探针。上游仓库 main 收到 push 且 Actions 变量 `GLANCE_AUTO_DEPLOY=true` 时，校验同一镜像的归档后通过 query 专用受限通道交付。只有隔离探针及 Coolify 切换后的真实检查通过，deliver 任务才成功。
- 首次配置、暂停、重试、兼容性及回退见 [站点交付文档](https://github.com/Myka2003/glance/tree/main/deploy/delivery)。只改查询代码也要满足当前站点及已审批公开预载清单。改 SQL 或权限需独立审核，不将数据库部署绑定到 push。
- 手动 `workflow_dispatch` 用于发布 GHCR 镜像，不会自动替换生产实例。

## 档案快照与命名查询

运动序列读 serving.archive_sport 的 basis 标记与最多 64 个相对时间点。录制摘要优先；关联摘要、按分钟匹配的曲线和仅由样本计算的均值/峰值区分呈现，缺失不补零。工程日历为账户范围合计；展示目录仍仅限审核通过的公开仓库，私有及组织条目不出现在列表、语言或搜索索引。

内网 preview 附可组合的 metrics（标题/数字/单位/相对查询串）、distribution（分类/计数/查询串/色板位置）、ranking（标题/显示值/副标题/查询串）等长列；工程 wall 是去旧精选的纯集合，旧 cols 保持回退。分母来自同一批完整公开档案，不用页内条数、年度或 Top N。按数据仓 db/queries/archive-insights.sql 对账；未标注语言也计一仓。

启用公共预载后，额外读取数据仓的三个 archive 视图。先校验整批输入，再生成并检查限额；失败或超限保留上一代，最长 24 小时。唯一允许浏览器 GET 的内容为 /archive/v1/{media,sport,engineering}/index 与相同前缀下的公开条目 UUID。preview 仅供 Glance 组装。索引不含完整评论或运动曲线。无任意过滤参数、直接查库或 GitHub 请求。外网入口必须匹配精确路由并去掉 cookie 与鉴权头，不要直接暴露服务端口。


`POST /api/ds/query` 的每个条目只能选择 `queryId` 或 `rawSql` 之一。如 `{"refId":"heatDays","queryId":"sport.heat"}`。工程页只用 `engineering.github.heat` 和 `engineering.github.years`，仅返回日总量和基于日总量的年统计。健康体育只用 [7 个固定查询](named-queries.json)，没有参数或用户输入拼接，读取数据仓授权的 `serving.sport_*` 图表视图。原始活动名、绝对位置、设备、会话标识和睡眠原始记录未授权。轨迹只显示归一化抽稀图形。预载使用冻结的 18 条旧版文娱 SQL（scripts/legacy-media.json，用于回退），另加命名查询（7 健康、2 工程、2 文娱；与旧清单相同的去重）和 3 条私有装配语句；不要把命名查询再塞进 public.json。

## 请求与发布

- `GET /api/health`：`{"status":"ok"}`，不访问数据库。上线必须另做一次真实数据探针。
- `POST /api/ds/query`：`Authorization: Bearer $QUERY_TOKEN`，JSON `{queries:[{refId,rawSql}]}`。最多 64 KiB、1–8 个查询、refId 不重复。先校验整批再查库。未认证 401、非法请求 400、未批准的 SQL 403、过大 413、数据库错误 502；不返回部分结果和内部错误信息。
- `queries.lock.json` 为首期过渡策略，按 SQL 去首尾空白后的完整 UTF-8 字节计算 SHA-256，不接受任意 SELECT。正式业务 SQL 在数据仓维护。未来迁移到命名查询和参数后可移除此过渡协议。

在新站点版本和查询服务版本配对前核对清单，参数指向站点仓的页面目录：

```bash
node scripts/query-lock.mjs ../glance-site/config/pages --check
```

若失败，审查站点 SQL 与数据仓的差异、返回列、公开范围及授权。去掉 `--check` 只向 stdout 打印候选清单，审核通过再更新锁文件和测试，禁止运行时自动放行。更换查询时先让新查询端兼容旧站点或用隔离环境同时验证新版本对。

`.github/workflows/image.yml` 在 PR/main push 验证；只有在主分支显式手动触发才发布经过验证的镜像到 GHCR。不自动部署。完整部署与回滚流程见站点仓 `docs/HANDOFF-LOCAL-DEV.md`。
