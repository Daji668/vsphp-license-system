# VSPHP 免费卡密验证系统

**面向软件授权与激活验证的 PHP 验证系统，可在自己的服务器独立部署。**

VSPHP 将卡密验证、应用管理、设备管理与代理运营集中到一个网页后台，适合需要搭建卡密系统、软件授权后台或项目授权验证服务的开发者。提供完整部署包、安装向导和配套运行组件，支持通过宝塔 Linux 面板部署。

**部署后即可体验免费版本。** 完成安装并连通官方授权服务后，系统会自动开通免费开发者版，无需手动申请激活码或联系人工开通。

[官方网站](https://vsphp.cn) · [下载完整部署包](https://github.com/Daji668/vsphp-license-system/releases/latest) · [图文与视频教程](https://vsphp.cn/tutorials.html) · **QQ 交流群：1128810842**

Self-hosted PHP license authentication and card-key verification system, with a web administration console and guided deployment.

## 为什么使用 VSPHP

- **自己的授权后台**：在自有服务器和独立域名部署，使用自己的数据库管理应用、卡密与业务记录。
- **从部署到接入有完整流程**：提供安装脚本、网页安装向导和客户端接入配置，减少手工拼接环境的步骤。
- **先用免费版开展验证**：安装成功并连接官方授权服务后，自动开通基础卡密验证能力，再按项目需要选择其他版本。
- **日常管理集中处理**：应用、卡密、设备、代理和操作记录在同一套系统内管理。

## 真实界面

以下为 VSPHP 官方公开的真实后台截图，部分敏感字段已在原图中遮盖。截图中的高级功能是否可用，以当前版本授权为准。

### 数据总览

![VSPHP 卡密验证系统真实后台数据总览](assets/screenshots/console-overview.png)

### 应用管理

![VSPHP 软件授权验证系统真实应用管理界面](assets/screenshots/console-apps.png)

### 客户端接入

![VSPHP 卡密验证客户端接入配置界面](assets/screenshots/console-integration.png)

### 代理后台

![VSPHP 卡密系统真实代理后台界面](assets/screenshots/agent-portal.png)

## 系统能力

| 模块 | 用途 |
| --- | --- |
| 应用管理 | 创建和编辑应用，导出接入配置，管理应用公告与维护状态。 |
| 卡密管理 | 生成、搜索、导入卡密，查看激活与到期信息，进行状态及批量管理。 |
| 设备管理 | 查看在线设备、关联设备码和授权状态，管理设备黑名单。 |
| 代理运营 | 管理代理账号、余额、制卡与充值记录，配置代理价格。 |
| 业务配置 | 管理应用版本更新、云端参数与云函数。 |
| 操作记录 | 查看后台操作日志，便于定位配置及业务问题。 |

上表介绍系统提供的管理模块，具体可用范围由对应版本授权决定。**免费开发者版可使用基础卡密验证，不启用文件哈希与守卫指纹。**

## 下载

请前往 [GitHub Releases](https://github.com/Daji668/vsphp-license-system/releases/latest) 下载 **vsphp-license-system-2026.12.04.zip**，或使用[官网发布页](https://vsphp.cn/download.html)。

本次 GitHub 发布包：

| 项目 | 内容 |
| --- | --- |
| 文件名 | `vsphp-license-system-2026.12.04.zip` |
| 文件大小 | 35,905,774 字节，约 34.24 MiB |
| SHA-256 | `33f62110ea1735ccce912bd6c30997e929add9abec85c97ab4a82d7b27b2b2e1` |

GitHub 附件采用 ASCII 英文文件名 `vsphp-license-system-2026.12.04.zip`，便于稳定下载与校验。它与原始分发文件 `免费卡密验证系统.zip` 的内容完全一致，仅文件名不同，SHA-256 相同。

上述校验值对应本仓库此次发布的附件；官网下载的其他版本请以官网对应版本的校验值为准。

Linux 校验命令：

```bash
sha256sum 'vsphp-license-system-2026.12.04.zip'
```

## 部署环境

| 项目 | 要求 |
| --- | --- |
| 服务器 | Linux x86_64，glibc 环境 |
| PHP | PHP 8.1–8.6，NTS 版本 |
| 数据库 | 独立 MySQL 数据库 |
| Web 服务 | Nginx 或 Apache |
| PHP 扩展 | PDO MySQL、cURL、OpenSSL、sodium、mbstring、fileinfo |
| 域名与目录 | 独立域名；网站运行目录为 `web/public`，建议启用 HTTPS |

安装脚本会安装并检查匹配版本的 XLoad Loader。请使用完整部署包，保留 `web`、`deploy`、`10086` 与 `install.sh` 的相对位置。

## 宝塔部署步骤

1. 在宝塔创建 PHP 网站和独立 MySQL 数据库。以下以站点目录 `/www/wwwroot/example.com`、域名 `example.com` 为例，请替换为实际值。
2. 将完整部署包上传并解压到站点目录。网站运行目录设为 **`/web/public`**，不要将公共父目录 `/www/wwwroot` 直接作为站点目录。
3. 使用 root 进入发行目录，按实际 Web 服务执行安装命令。

**Nginx：**

```bash
cd /www/wwwroot/example.com
bash install.sh --web-server nginx --site-root /www/wwwroot/example.com --domain example.com
```

**Apache：**

```bash
cd /www/wwwroot/example.com
bash install.sh --web-server apache --site-root /www/wwwroot/example.com --domain example.com
```

4. 确保站点运行用户可写 `web/private` 与 `web/var`，代码文件保持非全员可写。
5. 访问 `https://example.com/install.php`，填写数据库、管理员和站点地址，完成安装自检与初始化。
6. 连通官方授权服务后，系统自动开通免费开发者版，登录后台即可开始体验。

具体操作可参考[官网图文与视频教程](https://vsphp.cn/tutorials.html)。

## 免费版本与升级

- **免费版自动开通**：完成初始化并连通官方授权服务后，自动申请免费开发者版，不需要手工提交机器码或填写激活码。
- **基础验证先行**：免费开发者版提供基础卡密验证；Plus、Pro、Pro Max 等版本权益按对应授权开通，下载或重新部署不会自动开启付费功能。
- **高级防护按升级流程接入**：如需启用相应版本的文件哈希、守卫指纹等能力，须重新生成完整接入包，重新编译并签名客户端，再按流程采集基线并确认启用。PHP 后台无需为此重装。详见[升级接入教程](https://vsphp.cn/tutorials.html#paid-upgrade)。

## 常见问题

**这是哪种形式的源码包？**  
本仓库提供可独立部署的正式发行包，包含 PHP 后台、前端资源、安装向导、XLoad Loader 和部署文件。部分核心文件采用受保护的发行形式，发行内容包含作者签名完整性校验。

**是否需要申请免费版激活码？**  
不需要。完成安装并连接官方授权服务后，系统会自动开通免费开发者版。如果未成功开通，请检查安装自检结果和服务器网络连接，或加入 QQ 群咨询。

**能否只替换某个 PHP 文件？**  
请按完整发行包部署，保留文件及目录关系。文件带有完整性校验，单独替换核心文件可能导致校验失败。

**重装时需要保留哪些内容？**  
先备份自己的数据库、站点配置与安装身份。通用发行包不包含客户数据库、密钥与日志；重新部署时，官方授权中心会识别已有服务器授权记录。

## 官网与技术支持

- 官方网站：**https://vsphp.cn**
- 部署文档与视频教程：https://vsphp.cn/tutorials.html
- 官方 QQ 交流群：**1128810842**，可在 QQ 内搜索群号加入。

部署、配置或项目接入中有不清楚的地方，欢迎随时加入交流群咨询。提交问题时，附上环境版本、操作步骤及已遮盖敏感信息的报错截图，更方便定位。

本仓库发布内容及第三方组件的使用范围，以作者说明和包内已有许可文件为准。
