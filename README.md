# lifelog-query

无状态只读查询端点 — Grafana `/api/ds/query` 形状的轻量替代。

Glance 的 custom-api 组件本来就只认这个请求/响应形状：POST `{queries:[{refId, rawSql}]}`，
拿回 `results.<refId>.frames[0].data.values` 按列序渲染。本服务把 Grafana 容器换成一个
Vercel Function：直连 Neon（只读账号），执行只读 SQL，原样返回帧格式。

## 接口

- `POST /api/ds/query`：body `{queries:[{refId, rawSql}]}`，`Authorization: Bearer $QUERY_TOKEN`
- `GET /api/health`：`{"status":"ok"}`

约束：仅单条 SELECT/WITH（拒绝多语句与写关键字），一次最多 8 个查询。

## 环境变量

| 变量 | 说明 |
|---|---|
| `DATABASE_URL` | Neon 连接串（建议只读角色 `grafanareader`，pooler 即可） |
| `QUERY_TOKEN` | Bearer token，与 Glance 侧 `GRAFANA_VIEWER_TOKEN` 填同一个值 |

## 本地运行

```bash
npm install
DATABASE_URL=postgresql://... QUERY_TOKEN=xxx npm run dev   # http://127.0.0.1:18083
```

## 设计原则

- 无状态：无本地磁盘、无会话，冷启即可服务；扩缩容由平台按调用量计费。
- 只读：建议数据库账号本身只读（`USAGE+SELECT`），端点再做语句门禁兜底。
- 兼容形状：响应帧列序与 Grafana postgres 数据源一致，消费方模板零改动（只改 URL 与 token）。
