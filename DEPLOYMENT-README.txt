VSPHP 免费卡密验证系统

官方网站：https://vsphp.cn
官方 QQ 群：1128810842

部署后即可体验免费版本。
按下方步骤完成安装并连接官方授权服务后，系统会自动开通免费开发者版，无需手动申请授权。
部署、配置或项目接入中有不清楚的地方，欢迎加入官方 QQ 群交流咨询。

支持 Linux x86_64、glibc、PHP 8.1–8.6 NTS。宝塔需启用 PDO MySQL、curl、OpenSSL、sodium、mbstring、fileinfo 等运行扩展。

1. 解压完整目录，保留 web、deploy、10086 与 install.sh 的相对位置。
2. 宝塔创建 PHP 站点，运行目录设为 web/public；创建独立 MySQL 数据库。
3. 使用 root 在发行目录执行与本站 Web 服务对应的命令：
   Nginx：bash install.sh --web-server nginx --site-root /实际站点根目录 --domain 你的域名
   Apache：bash install.sh --web-server apache --site-root /实际站点根目录 --domain 你的域名
   脚本负责安装并检查匹配版本的 XLoad Loader。
4. 站点运行用户须可写 web/private 与 web/var；代码文件保持非全员可写。访问 /install.php，填写数据库、管理员和站点地址完成初始化。
5. 完成初始化并连接官方授权服务后，系统自动开通免费开发者版，登录后台即可开始体验；后续可按需要升级其他版本。

发行文件包含作者签名完整性校验，须完整部署，不要单独替换文件。客户安装身份、密钥、数据库与日志由本机生成，不包含在通用包中。

重装已有站点前请另行保存本人的数据库、配置与安装身份；通用发行包不包含这些客户数据。已有授权安装绑定如需重置，应在提供者后台按实际授权规则办理。
