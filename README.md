# 金蝶云星空 WebAPI for DeepSeek Harness

在 DSH 中使用金蝶云星空经典 WebAPI。业务校验、组织权限、单据和流程由金蝶处理。使用 DSH 0.2.2-alpha.2 与 Node 24.22.2 开发验证。

| 功能 | WebAPI |
| --- | --- |
| 分页查询、查看单据、简单账表 | ExecuteBillQuery、View、GetSysReportData |
| 暂存、保存、批量保存 | Draft、Save、BatchSave |
| 提交、审核、反审核、删除 | Submit、Audit、UnAudit、Delete |
| 下推、分配、分组、弹性域 | Push、Allocate、GroupSave、FlexSave |
| 表单的原生操作，例如租户已启用的关闭操作 | ExecuteOperation，逐一授权操作编码 |

[金蝶接口与参数说明](https://vip.kingdee.com/article/490771221039228672) · [第三方应用登录示例](https://vip.kingdee.com/article/682898686929631488)

## 安装

```sh
dsh plugin --profile web add github:seletatech/dsh-kingdee-erp#v0.1.1
```

在启动 DSH 的受控环境中注入以下变量，然后启动 `dsh web`。安装插件和配置凭据可以分开进行。先用独立测试账套和测试 DSH Home。

| 环境变量 | 值 |
| --- | --- |
| `KINGDEE_URL` | 经典 WebAPI 基地址，如 `https://erp.example.com/K3Cloud/` |
| `KINGDEE_ACCOUNT` | 账套/数据中心 ID |
| `KINGDEE_USER` | 获第三方系统登录授权的金蝶集成用户 |
| `KINGDEE_APP_ID` / `KINGDEE_APP_SECRET` | 金蝶分配的应用 ID 和密钥 |
| `KINGDEE_GRANTS` | 逗号分隔的 `操作:表单ID`，如 `ExecuteBillQuery:SAL_SaleOrder,View:SAL_SaleOrder` |

需要写入时，逐项加入 `Save:SAL_SaleOrder` 之类的授权。通用操作使用 `ExecuteOperation:表单ID:操作编码`。用金蝶侧权限限定实际可读字段、组织及可写范围。当前配置是一套 DSH 进程一套金蝶身份，适合单人或同一信任域的实例。企业多角色部署应为各信任域隔离进程与凭据。凭据从受信任的启动环境注入，避免将凭据放到 Agent 的工作区或可读环境里。

## 使用

给 DSH 说“查已授权账套的销售订单，先取 20 行，显示单号和日期”。工具调用示例：

```json
{"operation":"ExecuteBillQuery","form_id":"SAL_SaleOrder","data_json":"{\"FieldKeys\":\"FBillNo,FDate\",\"OrderString\":\"FID ASC\",\"StartRow\":0,\"Limit\":20}"}
```

查询已授权的 BOM 时使用 `ExecuteBillQuery:ENG_BOM`，向工具传入 `bom_version` 和 `data_json={"Limit":20}`。插件按 FNumber 精确筛选，返回组织、状态、子项、单位和用量。按组织选择适用版本后再计算用料。

`data_json` 接收原生 JSON 参数。查询和报表每次最多 200 行，通过 `StartRow` 翻页。字段、状态、工作流、操作编码与转换规则以租户的在线 WebAPI 文档为准。结果保留金蝶 JSON，并给出业务成功标记。已授权的写操作仍会触发 DSH 单次审批，审批内容包含实际发送参数。批量操作失败时可能有部分成功，超时也可能已执行。再次调用前先回查金蝶。

此版本使用经典 WebAPI 的第三方应用登录及 Cookie 会话。租户需启用 `LoginByAppSecret`。公开测试覆盖本地协议和原生 DSH 执行器，真实租户应先用测试账套验证认证及表单兼容性。工作流代办、附件传输和需要其他鉴权协议的产品线未接入。

## 本地验证

```sh
npm ci --ignore-scripts
npm test
npm pack --dry-run
```

测试使用合成数据及环回 WebAPI，验证查询报文、登录会话、权限拒绝、写入确认和金蝶业务错误。
