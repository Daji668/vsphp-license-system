<?php
declare(strict_types=1);

/** Standalone first-install service. Never loads an existing configuration or migrates a database. */
final class InstallerError extends RuntimeException {
    public function __construct(public readonly string $errorCode, string $message, public readonly int $status = 400) {
        parent::__construct($message);
    }
}

final class InstallerService {
    private readonly string $root;
    private const PRIVATE_FILES = ['license-master.key', 'license-signing-private.pem', 'license-wire-private.pem', 'tool-wire-private.pem'];

    public function __construct(string $root) {
        $resolved = realpath($root);
        if ($resolved === false || !is_dir($resolved) || !is_dir($resolved . '/public')) throw new InstallerError('INSTALL_READINESS', '安装目录不完整，请重新上传完整安装包。', 503);
        $this->root = rtrim($resolved, DIRECTORY_SEPARATOR);
    }

    private static function exists(string $path): bool { clearstatcache(true, $path); return @lstat($path) !== false; }

    private static function safePhpFile(string $path, int $maximumBytes): bool {
        clearstatcache(true, $path);
        $stat = @lstat($path);
        return is_array($stat)
            && ($stat['mode'] & 0170000) === 0100000
            && ($stat['mode'] & 0022) === 0
            && $stat['nlink'] === 1
            && $stat['size'] > 0
            && $stat['size'] <= $maximumBytes
            && !is_link($path)
            && realpath($path) === $path;
    }

    private function publicApiBridgeReady(): bool {
        return self::safePhpFile($this->root . '/public/10086/api.php', 65536)
            && self::safePhpFile(dirname($this->root) . '/10086/api.php', 1048576);
    }

    public function installed(): bool {
        return self::exists($this->root . '/.env') || self::exists($this->root . '/var/install.lock');
    }

    private function assertFresh(): void {
        if ($this->installed()) throw new InstallerError('ALREADY_INSTALLED', '检测到已有配置或安装锁，初始化已关闭，不会覆盖管理员、数据或密钥。', 409);
        foreach (self::PRIVATE_FILES as $name) {
            if (self::exists($this->root . '/var/' . $name)) throw new InstallerError('EXISTING_KEYS', '检测到已有安装密钥，初始化已关闭。请使用原配置或联系服务器管理员恢复。', 409);
        }
    }

    public static function secure(array $server): bool {
        return is_string($server['HTTPS'] ?? null) && $server['HTTPS'] !== '' && strtolower($server['HTTPS']) !== 'off';
    }

    public static function origin(array $server): string {
        if (!self::secure($server)) throw new InstallerError('HTTPS_REQUIRED', '请先启用站点 HTTPS，再通过 HTTPS 地址打开安装页面。', 400);
        $host = $server['HTTP_HOST'] ?? '';
        if (!is_string($host) || strlen($host) > 270 || preg_match('/[\x00-\x20\x7f\\\\\/%?#@]/', $host)) throw new InstallerError('INVALID_ORIGIN', '站点地址格式不正确。', 400);
        $parts = parse_url('https://' . $host);
        if (!is_array($parts) || !isset($parts['host']) || isset($parts['user']) || isset($parts['pass']) || isset($parts['path']) || isset($parts['query']) || isset($parts['fragment'])) throw new InstallerError('INVALID_ORIGIN', '站点地址格式不正确。', 400);
        $name = strtolower($parts['host']);
        if (filter_var(trim($name, '[]'), FILTER_VALIDATE_IP) === false && filter_var($name, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) === false) throw new InstallerError('INVALID_ORIGIN', '站点域名格式不正确。', 400);
        $port = $parts['port'] ?? 443;
        if (!is_int($port) || $port < 1 || $port > 65535) throw new InstallerError('INVALID_ORIGIN', '站点端口不正确。', 400);
        return 'https://' . $name . ($port === 443 ? '' : ':' . $port);
    }

    private static function basePath(array $server): string {
        $script = $server['SCRIPT_NAME'] ?? '';
        if (!is_string($script) || preg_match('~\A/(?:[A-Za-z0-9_-]+/)*install\.php\z~D', $script) !== 1) throw new InstallerError('INSTALL_READINESS', '请从站点的 install.php 页面进行安装。', 503);
        $directory = dirname($script);
        return $directory === '/' ? '' : $directory;
    }

    private static function assertSiteRoot(array $server): void {
        if (self::basePath($server) !== '') {
            throw new InstallerError('SITE_ROOT_REQUIRED', '请将本系统作为独立站点根部署，并将网站运行目录直接指向 web/public。', 503);
        }
    }

    private function privateRootSafe(array $server): bool {
        $documentRoot = is_string($server['DOCUMENT_ROOT'] ?? null) ? realpath($server['DOCUMENT_ROOT']) : false;
        if ($documentRoot === false) return false;
        $documentRoot = rtrim($documentRoot, DIRECTORY_SEPARATOR);
        // A /console alias is safe when the actual server document root is a sibling of this private project.
        return $this->root !== $documentRoot && !str_starts_with($this->root . DIRECTORY_SEPARATOR, $documentRoot . DIRECTORY_SEPARATOR);
    }

    public function readiness(array $server): array {
        $locked = $this->installed();
        $checks = [];
        $add = static function (string $key, string $label, bool $ok, string $hint) use (&$checks): void { $checks[] = ['key' => $key, 'label' => $label, 'ok' => $ok, 'hint' => $hint]; };
        $add('fresh', '首次安装状态', !$locked, $locked ? '已有配置或安装锁，初始化已关闭。' : '未发现已有安装配置。');
        $external = false;
        foreach (['DB_DRIVER', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD', 'APP_URL', 'LICENSE_MASTER_KEY_FILE', 'LICENSE_SIGNING_KEY_FILE', 'LICENSE_WIRE_KEY_FILE'] as $name) if (getenv($name) !== false) $external = true;
        $add('environment_config', '无外部运行配置冲突', !$external, $external ? 'PHP 运行环境已有数据库或密钥配置。请使用原配置，或由服务器管理员处理后再安装。' : '本站配置将由安装程序独立生成。');
        $add('php', 'PHP 8.1 或更新版本', PHP_VERSION_ID >= 80100, PHP_VERSION_ID >= 80100 ? '版本符合要求。' : '请在宝塔选择 PHP 8.1 或更新版本。');
        foreach (['pdo_mysql' => 'PDO MySQL', 'mbstring' => 'mbstring', 'openssl' => 'OpenSSL', 'sodium' => 'Sodium', 'curl' => 'cURL'] as $extension => $label) $add($extension, $label, extension_loaded($extension), extension_loaded($extension) ? '已启用。' : '请在 PHP 扩展中启用此扩展。');
        $secure = self::secure($server);
        $add('https', 'HTTPS 加密访问', $secure, $secure ? '已使用 HTTPS。' : '请启用证书并使用 HTTPS 地址打开此页面。');
        $private = $this->privateRootSafe($server);
        $add('webroot', '私有目录不对外公开', $private, $private ? '配置与密钥位于公开运行目录之外。' : '网站运行目录须设为 public；不要将项目根目录、app 或 var 设为公开目录。');
        $var = $this->root . '/var';
        $writable = is_writable($this->root) && (!self::exists($var) || (is_dir($var) && !is_link($var) && is_writable($var)));
        $add('writable', '安装目录可写', $writable, $writable ? '可创建私有配置和运行目录。' : '请让本站 PHP 运行用户能够写入项目根目录与 var。');
        $licenseRuntime = false; $licenseRuntimeHint = '';
        try { $this->ensureLicenseRuntime(); $licenseRuntime = true; $licenseRuntimeHint = '已准备本站独立授权身份目录。'; }
        catch (InstallerError $error) { $licenseRuntimeHint = $error->getMessage(); }
        $add('license_runtime', '授权运行目录可初始化', $licenseRuntime, $licenseRuntimeHint);
        $assets = $this->root . '/public/assets';
        $publicWritable = is_dir($assets) && !is_link($assets) && realpath($assets) === $assets && is_writable($assets) && !is_link($assets . '/client-trust.json');
        $add('public_key', '本站公钥文件可生成', $publicWritable, $publicWritable ? '可写入本站生成的签名公钥。' : '请让本站 PHP 运行用户能够写入 public/assets；该目录与公钥文件不能是符号链接。');
        $apiBridge = $this->publicApiBridgeReady();
        $add('authorization_endpoint', '授权接口自动入口', $apiBridge, $apiBridge ? '已提供 /10086/api.php，无需额外配置 Nginx 路由。' : '授权接口入口缺失或文件权限不安全，请重新上传完整安装包，不要创建符号链接。');
        $keyFree = true;
        foreach (self::PRIVATE_FILES as $name) if (self::exists($var . '/' . $name)) $keyFree = false;
        $add('keys', '未发现旧安装密钥', $keyFree, $keyFree ? '安装时生成独立密钥。' : '已有密钥不能覆盖，请恢复原安装配置。');
        $schemaOk = false;
        try { $this->schema(); $schemaOk = true; } catch (Throwable) {}
        $add('schema', '数据库结构文件完整', $schemaOk, $schemaOk ? '结构文件校验通过。' : '数据库结构或校验文件缺失、损坏，请重新上传完整安装包。');
        $url = ''; $siteRoot = false;
        try {
            $url = self::origin($server) . self::basePath($server);
            $siteRoot = self::basePath($server) === '';
        } catch (Throwable) {}
        $add('address', '安装页面地址', $url !== '', $url !== '' ? '当前站点与安装目录已识别。' : '请使用本站有效 HTTPS 域名下的 install.php 地址打开安装页面。');
        $add('site_root', '独立站点根部署', $siteRoot, $siteRoot ? '授权接口固定发布在本站 /10086/api.php。' : '请将本系统作为独立站点根部署，并将网站运行目录直接指向 web/public。');
        $ready = !in_array(false, array_column($checks, 'ok'), true) && $url !== '';
        return ['installed' => $locked, 'ready' => $ready, 'checks' => $checks, 'site_url' => $url];
    }

    private function ensureVar(array $server): string {
        if (!$this->privateRootSafe($server)) throw new InstallerError('INSTALL_READINESS', '网站运行目录不安全，请将公开运行目录设为 public。', 503);
        $var = $this->root . '/var';
        if (is_link($var) || (self::exists($var) && !is_dir($var))) throw new InstallerError('INSTALL_READINESS', '私有运行目录不正确，请联系服务器管理员。', 503);
        if (!is_dir($var) && !@mkdir($var, 0700)) throw new InstallerError('INSTALL_READINESS', '无法创建私有运行目录，请检查本站 PHP 用户的写入权限。', 503);
        if (!@chmod($var, 0700) || realpath($var) !== $var || !is_writable($var)) throw new InstallerError('INSTALL_READINESS', '无法设置私有目录权限，请检查本站 PHP 用户的写入权限。', 503);
        return $var;
    }

    /** Create the per-installation license identity directory before the first licensed request. */
    private function ensureLicenseRuntime(): string {
        $parent = $this->root . '/private/ip-license';
        $directory = $parent . '/.license-runtime';
        if (!is_dir($parent) || is_link($parent) || realpath($parent) !== $parent) {
            throw new InstallerError('INSTALL_READINESS', '授权组件目录不完整，请重新上传完整安装包。', 503);
        }
        if (is_link($directory) || (self::exists($directory) && !is_dir($directory))) {
            throw new InstallerError('INSTALL_READINESS', '授权运行目录不正确，请删除异常路径后重新上传干净安装包。', 503);
        }
        $old = umask(0077);
        try {
            if (!is_dir($directory) && !@mkdir($directory, 0700)) {
                throw new InstallerError('INSTALL_READINESS', '无法初始化授权运行目录，请让本站 PHP 用户拥有 private/ip-license 的写入权限。', 503);
            }
        } finally { umask($old); }
        clearstatcache(true, $directory);
        $stat = @lstat($directory);
        if (!is_array($stat) || ($stat['mode'] & 0170000) !== 0040000 || is_link($directory)
            || realpath($directory) !== $directory || !@chmod($directory, 0700) || !is_readable($directory) || !is_writable($directory)) {
            throw new InstallerError('INSTALL_READINESS', '授权运行目录须为本站 PHP 用户可读写的 0700 私有目录。', 503);
        }
        return $directory;
    }

    public function startSession(array $server): void {
        $this->assertFresh();
        self::origin($server);
        self::assertSiteRoot($server);
        if (session_status() === PHP_SESSION_ACTIVE) {
            if (session_name() !== 'license_installer') throw new InstallerError('INSTALL_READINESS', '安装会话发生冲突，请关闭此页面后重新打开。', 503);
            return;
        }
        $old = umask(0077);
        try {
            $directory = $this->ensureVar($server) . '/installer-sessions';
            if (is_link($directory) || (self::exists($directory) && !is_dir($directory))) throw new InstallerError('INSTALL_READINESS', '安装会话目录不正确。', 503);
            if (!is_dir($directory) && !@mkdir($directory, 0700)) throw new InstallerError('INSTALL_READINESS', '无法创建安装会话，请检查私有目录权限。', 503);
            if (!@chmod($directory, 0700)) throw new InstallerError('INSTALL_READINESS', '无法保护安装会话目录。', 503);
            session_save_path($directory);
            session_name('license_installer');
            ini_set('session.use_strict_mode', '1');
            ini_set('session.use_only_cookies', '1');
            session_set_cookie_params(['lifetime' => 0, 'path' => self::basePath($server) . '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
            if (!session_start()) throw new InstallerError('INSTALL_READINESS', '无法保存安全安装会话，请检查目录权限。', 503);
            $_SESSION['installer_csrf'] ??= bin2hex(random_bytes(32));
        } finally { umask($old); }
    }

    public static function assertSubmission(array $server, array $session): void {
        if (($server['REQUEST_METHOD'] ?? '') !== 'POST') throw new InstallerError('METHOD_NOT_ALLOWED', '请使用安装表单提交。', 405);
        $origin = self::origin($server);
        if (!is_string($server['HTTP_ORIGIN'] ?? null) || !hash_equals($origin, $server['HTTP_ORIGIN'])) throw new InstallerError('INVALID_ORIGIN', '请求来源不允许，请从当前站点重新打开安装页面。', 403);
        $csrf = $server['HTTP_X_CSRF_TOKEN'] ?? null;
        if (!is_string($csrf) || !is_string($session['installer_csrf'] ?? null) || strlen($csrf) !== 64 || !hash_equals($session['installer_csrf'], $csrf)) throw new InstallerError('CSRF', '安装页面已过期，请刷新后重试。', 403);
    }

    private function inputs(array $input, array $server): array {
        $allowed = ['db_host', 'db_port', 'db_name', 'db_user', 'db_password', 'site_url', 'admin_username', 'admin_password', 'admin_confirm'];
        if (array_diff(array_keys($input), $allowed)) throw new InstallerError('VALIDATION', '安装参数不正确。');
        foreach ($allowed as $name) if (!is_string($input[$name] ?? null)) throw new InstallerError('VALIDATION', '请完整填写数据库、站点地址和管理员信息。');
        $host = trim($input['db_host']); $port = $input['db_port']; $name = trim($input['db_name']); $user = trim($input['db_user']);
        if (preg_match('/\A[A-Za-z0-9_.:-]{1,253}\z/D', $host) !== 1 || (filter_var($host, FILTER_VALIDATE_IP) === false && filter_var($host, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) === false)) throw new InstallerError('VALIDATION', '数据库地址格式不正确，请填写主机名或 IP，不含协议和路径。');
        if (preg_match('/\A[0-9]{1,5}\z/D', $port) !== 1 || (int)$port < 1 || (int)$port > 65535) throw new InstallerError('VALIDATION', '数据库端口须为 1–65535。');
        if (preg_match('/\A[A-Za-z0-9_]{1,64}\z/D', $name) !== 1 || $user === '' || strlen($user) > 128 || preg_match('/[\x00-\x1f\x7f]/', $user)) throw new InstallerError('VALIDATION', '数据库名称或账号格式不正确。');
        if (strlen($input['db_password']) > 1024 || preg_match('/[\x00-\x1f\x7f]/', $input['db_password'])) throw new InstallerError('VALIDATION', '数据库密码不能包含换行或控制字符，长度不能超过 1024 字节。');
        $username = trim($input['admin_username']); $password = $input['admin_password'];
        if (preg_match('/\A[A-Za-z0-9_]{3,64}\z/D', $username) !== 1) throw new InstallerError('VALIDATION', '管理员账号须为 3–64 位字母、数字或下划线。');
        if (strlen($password) < 12 || strlen($password) > 72 || preg_match('/[\x00-\x1f\x7f]/', $password)) throw new InstallerError('VALIDATION', '管理员密码须为 12–72 字节，且不含换行或控制字符。');
        if (!hash_equals($password, $input['admin_confirm'])) throw new InstallerError('VALIDATION', '两次管理员密码不一致。');
        $expected = self::origin($server) . self::basePath($server);
        if (rtrim($input['site_url'], '/') !== $expected) throw new InstallerError('VALIDATION', '站点 HTTPS 地址须与当前安装页面的域名和目录一致。');
        return ['host' => $host, 'port' => (int)$port, 'database' => $name, 'user' => $user, 'password' => $input['db_password'], 'site_url' => $expected, 'admin' => $username, 'admin_password' => $password];
    }

    /** Split trusted DDL, respecting quoted semicolons. Executable comments are never accepted. */
    private function schema(): array {
        $path = $this->root . '/deploy/schema.mysql.sql'; $manifest = $this->root . '/deploy/schema.sha256';
        if (!is_file($path) || is_link($path) || !is_file($manifest) || is_link($manifest) || filesize($path) > 2097152 || filesize($manifest) > 256) throw new InstallerError('INSTALL_READINESS', '完整数据库结构文件及校验文件缺失。', 503);
        $bytes = file_get_contents($path); $digest = trim((string)file_get_contents($manifest));
        if (!is_string($bytes) || preg_match('/\A[a-f0-9]{64}\z/D', $digest) !== 1 || !hash_equals($digest, hash('sha256', $bytes)) || str_contains($bytes, "\0")) throw new InstallerError('INSTALL_READINESS', '数据库结构文件校验失败，请重新上传完整安装包。', 503);
        $statements = []; $statement = ''; $plain = ''; $quote = null; $length = strlen($bytes);
        for ($i = 0; $i < $length; $i++) {
            $character = $bytes[$i];
            if ($quote !== null) {
                $statement .= $character;
                if ($character === '\\' && $quote !== '`' && $i + 1 < $length) { $statement .= $bytes[++$i]; continue; }
                if ($character === $quote) {
                    if ($i + 1 < $length && $bytes[$i + 1] === $quote) { $statement .= $bytes[++$i]; continue; }
                    $quote = null;
                }
                continue;
            }
            if ($character === "'" || $character === '"' || $character === '`') { $quote = $character; $statement .= $character; $plain .= ' '; continue; }
            if ($character === '#' || ($character === '-' && substr($bytes, $i, 2) === '--' && ($i + 2 === $length || ctype_space($bytes[$i + 2])))) {
                while ($i < $length && $bytes[$i] !== "\n") $i++;
                $statement .= "\n"; $plain .= "\n"; continue;
            }
            if ($character === '/' && substr($bytes, $i, 2) === '/*') throw new InstallerError('INSTALL_READINESS', '数据库结构文件不允许包含可执行或块注释。', 503);
            if ($character === ';') {
                if (trim($statement) !== '') $statements[] = [trim($statement), $plain];
                $statement = ''; $plain = ''; continue;
            }
            $statement .= $character; $plain .= $character;
        }
        if ($quote !== null || trim($statement) !== '' || count($statements) < 1 || count($statements) > 96) throw new InstallerError('INSTALL_READINESS', '数据库结构文件格式不完整。', 503);
        $tables = []; $sql = [];
        foreach ($statements as [$statement, $plain]) {
            if (preg_match('/\ACREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-z][a-z0-9_]{0,63})`?\s*\(/iD', $statement, $matches) !== 1 || preg_match('/\b(?:DROP|ALTER|INSERT|UPDATE|DELETE|SELECT|TRIGGER|GRANT|REVOKE|OUTFILE|INFILE|CONNECTION|TABLESPACE|DIRECTORY|REFERENCES)\b/i', $plain) || preg_match('/\)\s+ENGINE\s*=\s*InnoDB\b/i', $statement) !== 1) throw new InstallerError('INSTALL_READINESS', '安装结构仅允许本地可信的 InnoDB 建表语句。', 503);
            $table = strtolower($matches[1]);
            if (isset($tables[$table])) throw new InstallerError('INSTALL_READINESS', '数据库结构存在重复表定义。', 503);
            $tables[$table] = true;
            // A concurrent external CREATE must fail, never silently adopt a table.
            $sql[] = preg_replace('/\ACREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+/i', 'CREATE TABLE ', $statement);
        }
        if (!isset($tables['fa_admin'], $tables['fa_app'], $tables['fa_agent'], $tables['fa_kami'])) throw new InstallerError('INSTALL_READINESS', '核心数据库结构缺失，请重新上传完整安装包。', 503);
        return ['statements' => $sql, 'sha256' => $digest, 'tables' => array_keys($tables)];
    }

    private static function writeNew(string $path, string $bytes): void {
        $stream = @fopen($path, 'x');
        if (!$stream) throw new InstallerError('INSTALL_WRITE_FAILED', '无法创建私有安装文件；已有文件不会被覆盖。', 503);
        try {
            if (!@chmod($path, 0600)) throw new InstallerError('INSTALL_WRITE_FAILED', '无法保护私有安装文件。', 503);
            $offset = 0;
            while ($offset < strlen($bytes)) {
                $written = fwrite($stream, substr($bytes, $offset));
                if (!is_int($written) || $written < 1) throw new InstallerError('INSTALL_WRITE_FAILED', '私有安装文件写入失败，请检查磁盘。', 503);
                $offset += $written;
            }
            if (!fflush($stream) || (function_exists('fsync') && !fsync($stream))) throw new InstallerError('INSTALL_WRITE_FAILED', '私有安装文件同步失败，请检查磁盘。', 503);
        } finally { fclose($stream); }
    }

    private static function privatePem(): string {
        $key = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
        if (!$key || !openssl_pkey_export($key, $pem)) throw new InstallerError('INSTALL_CRYPTO_FAILED', '安装密钥生成失败，请检查 OpenSSL 扩展。', 503);
        return $pem;
    }

    private function publishTrust(string $signing): void {
        $key = openssl_pkey_get_private($signing); $details = $key ? openssl_pkey_get_details($key) : false;
        if (!is_array($details) || ($details['ec']['curve_name'] ?? '') !== 'prime256v1') throw new InstallerError('INSTALL_CRYPTO_FAILED', '无法生成本站签名公钥。', 503);
        $point = "\x04" . str_pad($details['ec']['x'], 32, "\0", STR_PAD_LEFT) . str_pad($details['ec']['y'], 32, "\0", STR_PAD_LEFT);
        if (strlen($point) !== 65) throw new InstallerError('INSTALL_CRYPTO_FAILED', '本站签名公钥格式不正确。', 503);
        $assets = $this->root . '/public/assets'; $target = $assets . '/client-trust.json';
        if (is_link($assets) || realpath($assets) !== $assets || is_link($target) || (self::exists($target) && !is_file($target))) throw new InstallerError('INSTALL_WRITE_FAILED', '本站公钥文件位置不安全。', 503);
        $temporary = $assets . '/.client-trust.install-' . bin2hex(random_bytes(12)) . '.json';
        $bytes = json_encode(['alg' => 'ES256', 'format' => 'X9.63', 'public_key' => base64_encode($point), 'sha256' => hash('sha256', $point)], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
        try {
            self::writeNew($temporary, $bytes);
            if (!chmod($temporary, 0644) || !@rename($temporary, $target)) throw new InstallerError('INSTALL_WRITE_FAILED', '无法原子保存本站公钥文件。', 503);
        } finally { if (is_file($temporary) && !is_link($temporary)) @unlink($temporary); }
    }

    public function install(array $input, array $server): array {
        $this->assertFresh();
        self::assertSubmission($server, $_SESSION ?? []);
        $readiness = $this->readiness($server);
        if (!$readiness['ready']) throw new InstallerError('INSTALL_READINESS', '安装环境检查未通过，请先处理页面列出的项目。', 503);
        $now = time(); $attempts = array_filter((array)($_SESSION['installer_attempts'] ?? []), static fn($time): bool => is_int($time) && $time > $now - 900);
        if (count($attempts) >= 8) throw new InstallerError('RATE_LIMITED', '当前安装会话尝试过多，请 15 分钟后再试。', 429);
        $_SESSION['installer_attempts'] = [...$attempts, $now];
        $settings = $this->inputs($input, $server); $schema = $this->schema();
        $old = umask(0077); $mutex = null; $db = null; $databaseLock = ''; $claimed = false;
        try {
            $var = $this->ensureVar($server); $mutexPath = $var . '/.installer.mutex';
            if (is_link($mutexPath)) throw new InstallerError('INSTALL_READINESS', '安装互斥文件不正确。', 503);
            $mutex = @fopen($mutexPath, 'c');
            if (!$mutex) throw new InstallerError('INSTALL_READINESS', '无法创建私有安装锁。', 503);
            $stat = fstat($mutex); clearstatcache(true, $mutexPath); $pathStat = @lstat($mutexPath);
            if ($stat === false || $pathStat === false || ($stat['mode'] & 0170000) !== 0100000 || $stat['dev'] !== $pathStat['dev'] || $stat['ino'] !== $pathStat['ino'] || !chmod($mutexPath, 0600)) throw new InstallerError('INSTALL_READINESS', '安装互斥文件不安全。', 503);
            if (!flock($mutex, LOCK_EX | LOCK_NB)) throw new InstallerError('INSTALL_BUSY', '另一个安装请求正在处理，请等待结果后刷新页面。', 409);
            $this->assertFresh();
            try {
                $db = new PDO('mysql:host=' . $settings['host'] . ';port=' . $settings['port'] . ';dbname=' . $settings['database'] . ';charset=utf8mb4', $settings['user'], $settings['password'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_EMULATE_PREPARES => false, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC, PDO::ATTR_TIMEOUT => 3]);
                if ($db->query('SELECT DATABASE()')->fetchColumn() !== $settings['database']) throw new RuntimeException('Unexpected database');
                $db->exec('SET SESSION lock_wait_timeout=5');
                $db->exec('SET SESSION innodb_lock_wait_timeout=5');
                $databaseLock = 'license-install:' . substr(hash('sha256', $settings['database']), 0, 40);
                $lock = $db->prepare('SELECT GET_LOCK(?,0)'); $lock->execute([$databaseLock]);
                if ((int)$lock->fetchColumn() !== 1) throw new InstallerError('INSTALL_BUSY', '该数据库的另一个安装请求正在处理中。', 409);
                $tables = $db->prepare('SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=?'); $tables->execute([$settings['database']]);
                if ((int)$tables->fetchColumn() !== 0) throw new InstallerError('DATABASE_NOT_EMPTY', '此数据库已有表或视图，安装不会覆盖它。请选择新建的空数据库后重试。', 409);
                foreach (['ROUTINES', 'EVENTS'] as $objects) {
                    $column = $objects === 'ROUTINES' ? 'ROUTINE_SCHEMA' : 'EVENT_SCHEMA';
                    $check = $db->prepare('SELECT COUNT(*) FROM information_schema.' . $objects . ' WHERE ' . $column . '=?'); $check->execute([$settings['database']]);
                    if ((int)$check->fetchColumn() !== 0) throw new InstallerError('DATABASE_NOT_EMPTY', '此数据库已有存储对象，安装不会覆盖它。请选择新建的空数据库后重试。', 409);
                }
            } catch (InstallerError $error) { throw $error; }
            catch (Throwable) { throw new InstallerError('DATABASE_CONNECTION', '无法连接数据库或数据库权限不足。请检查地址、端口、数据库名称、账号和密码。', 503); }
            // MySQL DDL cannot be rolled back. Claim before any schema or key is written;
            // every interruption from this point is deliberately locked against re-adoption.
            $this->assertFresh();
            $adminHash = password_hash($settings['admin_password'], PASSWORD_DEFAULT);
            if (!is_string($adminHash)) throw new InstallerError('INSTALL_CRYPTO_FAILED', '无法创建管理员密码摘要。', 503);
            $master = bin2hex(random_bytes(32)) . "\n"; $signing = self::privatePem(); $wire = self::privatePem(); $toolWire = self::privatePem();
            self::writeNew($var . '/install.lock', json_encode(['claimed_at' => $now, 'schema_sha256' => $schema['sha256']], JSON_THROW_ON_ERROR) . "\n"); $claimed = true;
            self::writeNew($var . '/license-master.key', $master);
            self::writeNew($var . '/license-signing-private.pem', $signing);
            self::writeNew($var . '/license-wire-private.pem', $wire);
            self::writeNew($var . '/tool-wire-private.pem', $toolWire);
            foreach ($schema['statements'] as $statement) $db->exec($statement);
            $db->beginTransaction();
            $insert = $db->prepare('INSERT INTO fa_admin(userid,password) VALUES(?,?)'); $insert->execute([$settings['admin'], $adminHash]);
            $db->commit();
            $this->publishTrust($signing);
            $values = ['DB_DRIVER' => 'mysql', 'DB_HOST' => $settings['host'], 'DB_PORT' => (string)$settings['port'], 'DB_DATABASE' => $settings['database'], 'DB_USERNAME' => $settings['user'], 'DB_PASSWORD' => $settings['password'], 'APP_URL' => $settings['site_url'], 'APP_TIMEZONE' => 'Asia/Shanghai', 'LICENSE_MASTER_KEY_FILE' => $var . '/license-master.key', 'LICENSE_SIGNING_KEY_FILE' => $var . '/license-signing-private.pem', 'LICENSE_WIRE_KEY_FILE' => $var . '/license-wire-private.pem'];
            $environment = "# Generated by the first-install wizard. Keep this file private.\n";
            foreach ($values as $name => $value) $environment .= $name . '="' . $value . '"' . "\n";
            self::writeNew($this->root . '/.env', $environment);
            // The browser verifies this fixed same-origin path before displaying
            // completion. No server-side loopback request or customer routing
            // configuration is needed.
            return [
                'installed' => true,
                'login_url' => self::basePath($server) . '/index.php',
                'endpoint_url' => '/10086/api.php',
            ];
        } catch (Throwable $error) {
            if ($db instanceof PDO && $db->inTransaction()) { try { $db->rollBack(); } catch (Throwable) {} }
            if ($claimed || self::exists($this->root . '/var/install.lock')) throw new InstallerError('INSTALL_INCOMPLETE', '安装未完成，保护锁已保留，系统不会重用或覆盖此数据库。请由服务器管理员检查；需要重新安装时，请使用新的空数据库和干净安装包，或恢复可信备份。', 503);
            if ($error instanceof InstallerError) throw $error;
            throw new InstallerError('INSTALL_FAILED', '安装无法完成，请检查运行目录权限、PHP 扩展和数据库设置。未执行任何自动覆盖或清库。', 503);
        } finally {
            if ($db instanceof PDO && $databaseLock !== '') { try { $release = $db->prepare('SELECT RELEASE_LOCK(?)'); $release->execute([$databaseLock]); } catch (Throwable) {} }
            if (is_resource($mutex)) { flock($mutex, LOCK_UN); fclose($mutex); }
            umask($old);
            unset($settings['password'], $settings['admin_password'], $master, $signing, $wire, $toolWire, $environment, $values);
        }
    }
}
