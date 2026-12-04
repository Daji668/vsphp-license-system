#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

PRODUCT="VSPHP XLoad 自动部署器"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
ASSET_DIR="$SCRIPT_DIR/deploy/xload/linux-x86_64-nts"
MANIFEST="$SCRIPT_DIR/deploy/xload/loaders.sha256"
MANIFEST_SHA256="2297aa1e0d52969d3193189cabeb75422cdb50fd2098f508bdb2d948736d65d4"
ENCRYPTED_PROBE="$SCRIPT_DIR/deploy/xload/probe.xload.php"
ENCRYPTED_PROBE_SHA256="f377cec705118e7cd0d4fa66cb02f2d060005e3d70904a106fad9c3a05157108"
STATE_ROOT="/var/lib/vsphp/xload"
LOCK_FILE="$STATE_ROOT/installer.lock"
RUNTIME_CLEANUP_JOURNAL="$STATE_ROOT/runtime-cleanup.env"
BEGIN_MARKER="; BEGIN VSPHP XLOAD MANAGED"
END_MARKER="; END VSPHP XLOAD MANAGED"
FPM_CONFIG_TEST_TIMEOUT_SECONDS=60
INI_DISCOVERY_TIMEOUT_SECONDS=60
FPM_RESTART_TIMEOUT_SECONDS=120
FPM_STATUS_TIMEOUT_SECONDS=30
FPM_PROBE_BUDGET_SECONDS=60
FPM_PROBE_ATTEMPT_TIMEOUT_SECONDS=10
FPM_PROBE_RETRY_DELAY_SECONDS=2
FPM_PROBE_ROOT="/run/vsphp-xload-probes"
FPM_CLIENT_MAX_BYTES=65536
FPM_CLIENT_MAX_RECORDS=4096
DEPENDENCY_INSTALL_TIMEOUT_SECONDS=300
BOOTSTRAP_LOCK_FILE="/var/lock/vsphp-xload-dependency-bootstrap.lock"
BOOTSTRAP_EMPTY_LOCK_STALE_SECONDS=30

ACTION="install"
PHP_BIN=""
SITE_ROOT="$SCRIPT_DIR"
DOMAIN=""
WEB_SERVER=""
TRANSACTION=""
STAGE="startup"
CHANGED=0
COMMITTED=0
CLI_STATE="UNKNOWN"
FPM_STATE="UNKNOWN"
CLI_NEEDS_CONFIG=0
FPM_NEEDS_CONFIG=0
FPM_CONFIG_TOUCHED=0
FPM_RESTART_ATTEMPTED=0
FPM_RESTART_REQUIRED=0
FPM_BASELINE_REPAIR=0
CLI_USES_TARGET=0
FPM_USES_TARGET=0
CLI_MANAGED_TARGET=0
FPM_MANAGED_TARGET=0
LOADER_CONTENT_MATCH=0
LOADER_NEEDS_INSTALL=0
LOADER_CHANGED=0
CLI_CONFIG_TARGET=""
CLI_CONFIG_EXISTED=0
FPM_CONFIG_TARGET=""
FPM_CONFIG_EXISTED=0
LOADER_TARGET=""
LOADER_EXISTED=0
LOADER_PARENT_EXISTED=0
LOADER_EXISTING_ANCESTOR=""
SERVICE_KIND=""
SERVICE_VALUE=""
FPM_BIN=""
FPM_MASTER_IDENTITY=""
FPM_CONFIG_ARGS=()
PROBE_FILE=""
FPM_PROBE_SHA256=""
FPM_ENCRYPTED_PROBE_FILE=""
FPM_PROBE_DIR=""
FPM_PROBE_NAME=""
FPM_PROBE_NONCE=""
FPM_LISTEN_DISCOVERED=0
FPM_LISTEN_ENDPOINTS=()
SITE_VHOST_FILES=()
SITE_FPM_CONFIG_FILES=()
SITE_FPM_ENDPOINTS=()
SITE_FPM_DIRECTIVE_SEEN=0
FPM_CLIENT_FILE=""
FPM_CLIENT_SHA256=""
FPM_ATTESTED_ENDPOINT=""
FPM_ATTESTED_INODE=""
FPM_ATTESTED_PATH_IDENTITY=""
FPM_ATTESTED_MASTER_IDENTITY=""
FPM_PIN_DIR=""
FPM_PIN_SOCKET=""
TX_DIR=""
TX_ID=""
TX_PREP_DIR=""
RUN_STDOUT=""
RUN_STDERR=""
RUN_RC=0
RUN_ELAPSED_MS=0
FPM_RESPONSE=""
RUN_TMP_OUT=""
RUN_TMP_ERR=""
LOADER_TMP=""
STAGING_DIR=""
CONFIG_TMP=""
BOOTSTRAP_LOCK_HELD=0
BOOTSTRAP_LOCK_TOKEN=""
BOOTSTRAP_LOCK_POISONED=0
DEPENDENCY_PACKAGES=()
DEPENDENCY_MANAGER=""
DEPENDENCY_MANAGER_BIN=""
CLI_CONFIG_BEFORE_SHA256="ABSENT"
FPM_CONFIG_BEFORE_SHA256="ABSENT"
LOADER_BEFORE_SHA256="ABSENT"
CLI_CONFIG_BEFORE_SECURITY_META="ABSENT"
FPM_CONFIG_BEFORE_SECURITY_META="ABSENT"
LOADER_BEFORE_SECURITY_META="ABSENT"
CLI_CONFIG_TARGET_SHA256="ABSENT"
FPM_CONFIG_TARGET_SHA256="ABSENT"
LOADER_TARGET_SHA256="ABSENT"
CLI_CONFIG_TARGET_SECURITY_META="ABSENT"
FPM_CONFIG_TARGET_SECURITY_META="ABSENT"
LOADER_TARGET_SECURITY_META="ABSENT"
CLI_CONFIG_WILL_CHANGE=0
FPM_CONFIG_WILL_CHANGE=0
CLI_PROBE_RC=0
CLI_PROBE_STDOUT=""
CLI_PROBE_STDERR=""
CLI_PROBE_ELAPSED_MS=0
CLI_PROBE_TOKEN=""
SYNC_FILE_SUPPORTED=-1
SYNC_PROBE_TMP=""

log() { printf '[%s] %s\n' "$1" "$2"; }
info() { log INFO "$*"; }
ok() { log OK "$*"; }
warn() { log WARN "$*" >&2; }
die() { local code="$1"; shift; log ERROR "$*" >&2; exit "$code"; }

proc_start_time() {
  local pid="$1" line rest fields=()
  [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/stat" ]] || return 1
  IFS= read -r line <"/proc/$pid/stat" || return 1
  [[ "$line" == *") "* ]] || return 1
  rest="${line##*) }"
  read -r -a fields <<<"$rest"
  ((${#fields[@]} >= 20)) || return 1
  [[ "${fields[19]}" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "${fields[19]}"
}

release_bootstrap_lock() {
  local owner_file current_record="" candidate
  local poison_files=()
  [[ "$BOOTSTRAP_LOCK_HELD" -eq 1 && "$BOOTSTRAP_LOCK_FILE" == /var/lock/vsphp-xload-* ]] || return 0
  if [[ "$BOOTSTRAP_LOCK_POISONED" -eq 1 ]]; then return 0; fi
  shopt -s nullglob
  poison_files=("$BOOTSTRAP_LOCK_FILE"/poison.*)
  shopt -u nullglob
  ((${#poison_files[@]} == 0)) || return 0
  owner_file="$BOOTSTRAP_LOCK_FILE/owner"
  if [[ -d "$BOOTSTRAP_LOCK_FILE" && ! -L "$BOOTSTRAP_LOCK_FILE" && -f "$owner_file" && ! -L "$owner_file" ]]; then
    IFS= read -r current_record <"$owner_file" || true
    if [[ "$current_record" == "$BOOTSTRAP_LOCK_TOKEN" ]]; then
      rm -f -- "$owner_file" 2>/dev/null || true
      rmdir -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true
    fi
  elif [[ -d "$BOOTSTRAP_LOCK_FILE" && ! -L "$BOOTSTRAP_LOCK_FILE" ]]; then
    rmdir -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true
  fi
  BOOTSTRAP_LOCK_HELD=0
  BOOTSTRAP_LOCK_TOKEN=""
}

process_identity_is_live_in_group() {
  local identity="$1" expected_pgid="$2" pid start observed_start observed_pgid
  [[ "$identity" =~ ^([0-9]+):([0-9]+)$ ]] || return 1
  pid="${BASH_REMATCH[1]}"; start="${BASH_REMATCH[2]}"
  [[ "$expected_pgid" =~ ^[0-9]+$ ]] || return 1
  observed_start="$(proc_start_time "$pid" 2>/dev/null || true)"
  observed_pgid="$(proc_group_id "$pid" 2>/dev/null || true)"
  [[ "$observed_start" == "$start" && "$observed_pgid" == "$expected_pgid" ]]
}

collect_process_group_identities() {
  local pgid="$1" stat_file pid line rest fields=() state member_pgid start
  [[ "$pgid" =~ ^[0-9]+$ ]] || return 1
  for stat_file in /proc/[0-9]*/stat; do
    [[ -r "$stat_file" ]] || continue
    pid="${stat_file#/proc/}"; pid="${pid%/stat}"
    IFS= read -r line <"$stat_file" || continue
    [[ "$line" == *") "* ]] || continue
    rest="${line##*) }"
    fields=()
    read -r -a fields <<<"$rest"
    ((${#fields[@]} >= 20)) || continue
    state="${fields[0]}"; member_pgid="${fields[2]}"; start="${fields[19]}"
    [[ "$member_pgid" == "$pgid" && "$state" != "Z" && "$state" != "X" && "$start" =~ ^[0-9]+$ ]] || continue
    printf '%s:%s\n' "$pid" "$start"
  done
}

poison_bootstrap_lock_for_group() {
  local pgid="$1" owner_file poison_file current_boot identity record count=0
  local identities=()
  [[ "$BOOTSTRAP_LOCK_HELD" -eq 1 && "$BOOTSTRAP_LOCK_POISONED" -eq 0 ]] || return 1
  [[ "$BOOTSTRAP_LOCK_FILE" == /var/lock/vsphp-xload-* && -d "$BOOTSTRAP_LOCK_FILE" && ! -L "$BOOTSTRAP_LOCK_FILE" ]] || return 1
  owner_file="$BOOTSTRAP_LOCK_FILE/owner"
  [[ -f "$owner_file" && ! -L "$owner_file" ]] || return 1
  IFS= read -r current_boot </proc/sys/kernel/random/boot_id || return 1
  while IFS= read -r identity; do
    [[ -n "$identity" ]] && identities+=("$identity")
  done < <(collect_process_group_identities "$pgid")
  count="${#identities[@]}"
  (( count > 0 )) || return 1
  poison_file="$BOOTSTRAP_LOCK_FILE/poison.$current_boot.$pgid"
  [[ ! -e "$poison_file" && ! -L "$poison_file" ]] || return 1
  mv -- "$owner_file" "$poison_file" || return 1
  BOOTSTRAP_LOCK_POISONED=1
  record="v1 poison $current_boot $pgid $count"
  for identity in "${identities[@]}"; do record+=" $identity"; done
  printf '%s\n' "$record" >"$poison_file" || return 1
  chmod 0600 -- "$poison_file" || return 1
  [[ "$(stat -c '%u:%a:%h' -- "$poison_file" 2>/dev/null || true)" == "0:600:1" ]] || return 1
  IFS= read -r identity <"$poison_file" || return 1
  [[ "$identity" == "$record" ]] || return 1
  BOOTSTRAP_LOCK_TOKEN=""
  return 0
}

publish_bootstrap_lock() {
  local current_boot="$1" self_start="$2" candidate owner_file candidate_inode published_inode owner_token current_record=""
  candidate="$(mktemp -d /var/lock/.vsphp-xload-dependency-bootstrap.init.XXXXXX)" || return 1
  chmod 0700 -- "$candidate" || { rmdir -- "$candidate" 2>/dev/null || true; return 1; }
  owner_token="${RANDOM}${RANDOM}${RANDOM}"
  BOOTSTRAP_LOCK_TOKEN="v1 owner $$ $current_boot $self_start $owner_token"
  owner_file="$candidate/owner"
  if ! printf '%s\n' "$BOOTSTRAP_LOCK_TOKEN" >"$owner_file" || ! chmod 0600 -- "$owner_file"; then
    rm -f -- "$owner_file" 2>/dev/null || true
    rmdir -- "$candidate" 2>/dev/null || true
    BOOTSTRAP_LOCK_TOKEN=""
    return 1
  fi
  [[ "$(stat -c '%u:%a:%h' -- "$owner_file" 2>/dev/null || true)" == "0:600:1" ]] || {
    rm -f -- "$owner_file" 2>/dev/null || true
    rmdir -- "$candidate" 2>/dev/null || true
    BOOTSTRAP_LOCK_TOKEN=""
    return 1
  }
  candidate_inode="$(stat -c '%d:%i' -- "$candidate" 2>/dev/null || true)"
  if [[ ! "$candidate_inode" =~ ^[0-9]+:[0-9]+$ ]]; then
    rm -f -- "$owner_file" 2>/dev/null || true
    rmdir -- "$candidate" 2>/dev/null || true
    BOOTSTRAP_LOCK_TOKEN=""
    return 1
  fi
  if ! mv -T -- "$candidate" "$BOOTSTRAP_LOCK_FILE" 2>/dev/null; then
    rm -f -- "$owner_file" 2>/dev/null || true
    rmdir -- "$candidate" 2>/dev/null || true
    BOOTSTRAP_LOCK_TOKEN=""
    return 1
  fi
  BOOTSTRAP_LOCK_HELD=1
  BOOTSTRAP_LOCK_POISONED=0
  published_inode="$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)"
  if [[ ! "$published_inode" =~ ^[0-9]+:[0-9]+$ || "$published_inode" != "$candidate_inode" || ! -f "$BOOTSTRAP_LOCK_FILE/owner" || -L "$BOOTSTRAP_LOCK_FILE/owner" ]]; then
    BOOTSTRAP_LOCK_HELD=0
    BOOTSTRAP_LOCK_TOKEN=""
    return 1
  fi
  IFS= read -r current_record <"$BOOTSTRAP_LOCK_FILE/owner" || true
  if [[ "$current_record" != "$BOOTSTRAP_LOCK_TOKEN" || "$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)" != "$candidate_inode" ]]; then
    BOOTSTRAP_LOCK_HELD=0
    BOOTSTRAP_LOCK_TOKEN=""
    return 1
  fi
  return 0
}

acquire_bootstrap_lock() {
  local owner_file owner_pid="" owner_boot="" owner_start="" owner_token="" record="" record_kind=""
  local poison_file="" poison_boot="" poison_pgid="" poison_count="" identity="" active_poison=0
  local current_boot self_start observed_start attempt uid mode links inode_before inode_after empty_mtime empty_inode now age
  local fields=() identities=() poison_files=()
  [[ -r /proc/sys/kernel/random/boot_id ]] || die 13 "无法读取 Linux boot_id，不能安全管理依赖安装锁。"
  IFS= read -r current_boot </proc/sys/kernel/random/boot_id
  self_start="$(proc_start_time "$$")" || die 13 "无法读取安装器进程启动时间，不能安全管理依赖安装锁。"
  [[ "$current_boot" =~ ^[A-Fa-f0-9-]{36}$ ]] || die 13 "Linux boot_id 格式异常。"
  for attempt in 1 2; do
    if [[ ! -e "$BOOTSTRAP_LOCK_FILE" && ! -L "$BOOTSTRAP_LOCK_FILE" ]] && publish_bootstrap_lock "$current_boot" "$self_start"; then return 0; fi
    [[ -d "$BOOTSTRAP_LOCK_FILE" && ! -L "$BOOTSTRAP_LOCK_FILE" ]] ||
      die 13 "依赖安装锁状态异常；为避免并发修改系统，安装器已停止。"
    command -v stat >/dev/null 2>&1 || die 13 "依赖安装锁已存在且缺少 stat，无法安全判断是否为残留锁。"
    uid="$(stat -c '%u' -- "$BOOTSTRAP_LOCK_FILE")"
    mode="$(stat -c '%a' -- "$BOOTSTRAP_LOCK_FILE")"
    inode_before="$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE")"
    [[ "$uid" == "0" && "$mode" == "700" ]] || die 13 "依赖安装锁的所有权或权限异常。"

    shopt -s nullglob
    poison_files=("$BOOTSTRAP_LOCK_FILE"/poison.*)
    shopt -u nullglob
    ((${#poison_files[@]} <= 1)) || die 13 "依赖安装故障锁包含多个残留进程记录，已停止。"
    if ((${#poison_files[@]} == 1)); then
      poison_file="${poison_files[0]}"
      [[ -f "$poison_file" && ! -L "$poison_file" ]] || die 13 "依赖安装故障锁记录不是安全普通文件。"
      uid="$(stat -c '%u' -- "$poison_file")"; mode="$(stat -c '%a' -- "$poison_file")"; links="$(stat -c '%h' -- "$poison_file")"
      [[ "$uid" == "0" && "$mode" == "600" && "$links" == "1" ]] || die 13 "依赖安装故障锁记录的权限或硬链接数异常。"
      [[ "$(basename -- "$poison_file")" =~ ^poison\.([A-Fa-f0-9-]{36})\.([0-9]+)$ ]] || die 13 "依赖安装故障锁文件名异常。"
      poison_boot="${BASH_REMATCH[1]}"; poison_pgid="${BASH_REMATCH[2]}"
      fields=(); IFS= read -r record <"$poison_file" || true; read -r -a fields <<<"$record"
      identities=(); record_kind="pending"
      if ((${#fields[@]} >= 6)) && [[ "${fields[0]}" == v1 && "${fields[1]}" == poison ]]; then
        [[ "${fields[2]}" == "$poison_boot" && "${fields[3]}" == "$poison_pgid" && "${fields[4]}" =~ ^[0-9]+$ ]] ||
          die 13 "依赖安装故障锁内容与文件名不一致，已停止。"
        poison_count="${fields[4]}"; identities=("${fields[@]:5}")
        [[ "$poison_count" -eq "${#identities[@]}" && "$poison_count" -gt 0 ]] ||
          die 13 "依赖安装故障锁的成员数量异常，已停止。"
        record_kind="complete"
      fi
      active_poison=0
      if [[ "$poison_boot" == "$current_boot" ]]; then
        if [[ "$record_kind" == complete ]]; then
          for identity in "${identities[@]}"; do
            [[ "$identity" =~ ^[0-9]+:[0-9]+$ ]] || die 13 "依赖安装故障锁的进程身份异常，已停止。"
            if process_identity_is_live_in_group "$identity" "$poison_pgid"; then active_poison=1; break; fi
          done
        elif process_group_has_live_members "$poison_pgid"; then
          active_poison=1
        fi
      fi
      if [[ "$active_poison" -eq 1 ]]; then
        die 13 "上一次依赖安装超时后仍有不可终止的包管理器进程；已保持故障锁，拒绝并发安装。"
      fi
      [[ ! -e "$BOOTSTRAP_LOCK_FILE/owner" && ! -L "$BOOTSTRAP_LOCK_FILE/owner" ]] ||
        die 13 "依赖安装故障锁同时存在所有者记录，已停止。"
      inode_after="$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)"
      [[ "$inode_after" == "$inode_before" ]] || die 13 "依赖安装故障锁在清理前发生变化，已停止。"
      rm -f -- "$poison_file" || die 13 "无法清理已结束的依赖安装残留进程记录。"
      rmdir -- "$BOOTSTRAP_LOCK_FILE" || die 13 "无法清理已结束的依赖安装故障锁。"
      continue
    fi

    owner_file="$BOOTSTRAP_LOCK_FILE/owner"
    if [[ ! -e "$owner_file" && ! -L "$owner_file" ]]; then
      empty_inode="$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)"
      empty_mtime="$(stat -c '%Y' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)"
      now="$(date +%s 2>/dev/null || true)"
      [[ "$empty_mtime" =~ ^[0-9]+$ && "$now" =~ ^[0-9]+$ ]] || die 13 "无法判断空依赖安装锁是否已失效。"
      age=$((now - empty_mtime))
      (( age >= BOOTSTRAP_EMPTY_LOCK_STALE_SECONDS )) || die 13 "另一项依赖安装任务正在初始化；本次尚未修改站点。"
      sleep 1
      [[ "$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)" == "$empty_inode" && ! -e "$owner_file" && ! -L "$owner_file" ]] ||
        die 13 "依赖安装锁在空锁复核期间发生变化，已停止。"
      rmdir -- "$BOOTSTRAP_LOCK_FILE" || die 13 "无法清理初始化中断的空依赖安装锁。"
      continue
    fi
    [[ -f "$owner_file" && ! -L "$owner_file" ]] || die 13 "依赖安装锁缺少安全的所有者记录。"
    uid="$(stat -c '%u' -- "$owner_file")"; mode="$(stat -c '%a' -- "$owner_file")"; links="$(stat -c '%h' -- "$owner_file")"
    [[ "$uid" == "0" && "$mode" == "600" && "$links" == "1" ]] || die 13 "依赖安装锁所有者记录的权限或硬链接数异常。"
    fields=(); IFS= read -r record <"$owner_file" || true; read -r -a fields <<<"$record"
    if ((${#fields[@]} == 6)) && [[ "${fields[0]}" == v1 && "${fields[1]}" == owner ]]; then
      owner_pid="${fields[2]}"; owner_boot="${fields[3]}"; owner_start="${fields[4]}"; owner_token="${fields[5]}"
    elif ((${#fields[@]} == 4)); then
      owner_pid="${fields[0]}"; owner_boot="${fields[1]}"; owner_start="${fields[2]}"; owner_token="${fields[3]}"
    else
      die 13 "依赖安装锁所有者记录格式异常；为避免并发修改系统，已停止。"
    fi
    [[ "$owner_pid" =~ ^[0-9]+$ && "$owner_boot" =~ ^[A-Fa-f0-9-]{36}$ && "$owner_start" =~ ^[0-9]+$ && "$owner_token" =~ ^[0-9]+$ ]] ||
      die 13 "依赖安装锁所有者记录异常；为避免并发修改系统，已停止。"
    if [[ "$owner_boot" == "$current_boot" ]] && observed_start="$(proc_start_time "$owner_pid" 2>/dev/null)" && [[ "$observed_start" == "$owner_start" ]]; then
      die 13 "另一项依赖安装任务正在运行；本次尚未修改站点。"
    fi
    inode_after="$(stat -c '%d:%i' -- "$BOOTSTRAP_LOCK_FILE" 2>/dev/null || true)"
    [[ "$inode_after" == "$inode_before" ]] || die 13 "依赖安装锁在清理前发生变化，已停止。"
    rm -f -- "$owner_file" || die 13 "无法清理已失效依赖锁的所有者记录。"
    rmdir -- "$BOOTSTRAP_LOCK_FILE" || die 13 "无法清理已失效的依赖安装锁。"
  done
  die 13 "无法取得依赖安装锁；本次尚未修改站点。"
}

proc_group_id() {
  local pid="$1" line rest fields=()
  [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/stat" ]] || return 1
  IFS= read -r line <"/proc/$pid/stat" || return 1
  [[ "$line" == *") "* ]] || return 1
  rest="${line##*) }"
  read -r -a fields <<<"$rest"
  ((${#fields[@]} >= 3)) && [[ "${fields[2]}" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "${fields[2]}"
}

process_group_has_live_members() {
  local pgid="$1" stat_file line rest fields=() state member_pgid
  [[ "$pgid" =~ ^[0-9]+$ ]] || return 1
  for stat_file in /proc/[0-9]*/stat; do
    [[ -r "$stat_file" ]] || continue
    IFS= read -r line <"$stat_file" || continue
    [[ "$line" == *") "* ]] || continue
    rest="${line##*) }"
    fields=()
    read -r -a fields <<<"$rest"
    ((${#fields[@]} >= 3)) || continue
    state="${fields[0]}"; member_pgid="${fields[2]}"
    [[ "$member_pgid" == "$pgid" && "$state" != "Z" && "$state" != "X" ]] && return 0
  done
  return 1
}

run_bootstrap_timed() {
  local seconds="$1" pid pgid="" rc verify_deadline deadline grace_deadline kill_deadline escalated=0
  shift
  command -v setsid >/dev/null 2>&1 && command -v sleep >/dev/null 2>&1 || return 125
  setsid "$@" &
  pid=$!

  verify_deadline=$((SECONDS + 2))
  while (( SECONDS <= verify_deadline )); do
    if [[ ! -r "/proc/$pid/stat" ]]; then
      if wait "$pid"; then return 0; else rc=$?; return "$rc"; fi
    fi
    pgid="$(proc_group_id "$pid" 2>/dev/null || true)"
    [[ "$pgid" == "$pid" ]] && break
    sleep 0.05
  done
  if [[ "$pgid" != "$pid" ]]; then
    kill -KILL "$pid" 2>/dev/null || true
    if wait "$pid"; then :; else :; fi
    return 125
  fi

  deadline=$((SECONDS + seconds))
  while process_group_has_live_members "$pgid"; do
    (( SECONDS < deadline )) || break
    sleep 1
  done
  if ! process_group_has_live_members "$pgid"; then
    if wait "$pid"; then rc=0; else rc=$?; fi
    return "$rc"
  fi

  kill -TERM -- "-$pgid" 2>/dev/null || true
  grace_deadline=$((SECONDS + 5))
  while process_group_has_live_members "$pgid"; do
    (( SECONDS < grace_deadline )) || break
    sleep 0.1
  done
  if process_group_has_live_members "$pgid"; then
    escalated=1
    kill -KILL -- "-$pgid" 2>/dev/null || true
    kill_deadline=$((SECONDS + 5))
    while process_group_has_live_members "$pgid"; do
      (( SECONDS < kill_deadline )) || break
      sleep 0.1
    done
    if process_group_has_live_members "$pgid"; then
      if poison_bootstrap_lock_for_group "$pgid"; then return 125; fi
      warn "无法持久化依赖安装残留进程身份；将继续持锁等待进程组退出。"
      while process_group_has_live_members "$pgid"; do sleep 5; done
    fi
  fi
  if wait "$pid"; then :; else :; fi
  [[ "$escalated" -eq 1 ]] && return 137
  return 124
}

detect_dependency_manager() {
  local key value os_id="" os_like="" token family="" os_file uid mode id_count=0 like_count=0
  [[ -r /etc/os-release ]] ||
    die 13 "无法安全识别 Linux 发行版；依赖尚未安装，站点尚未修改。"
  command -v readlink >/dev/null 2>&1 && command -v stat >/dev/null 2>&1 ||
    die 13 "缺少 readlink/stat，无法安全验证发行版标识文件。"
  os_file="$(readlink -f -- /etc/os-release 2>/dev/null || true)"
  [[ -n "$os_file" && -f "$os_file" && ! -L "$os_file" ]] || die 13 "Linux 发行版标识文件目标不安全。"
  uid="$(stat -c '%u' -- "$os_file")"; mode="$(stat -c '%a' -- "$os_file")"
  [[ "$uid" == "0" ]] || die 13 "Linux 发行版标识文件不是 root 所有。"
  (( (8#$mode & 022) == 0 )) || die 13 "Linux 发行版标识文件可被 group/world 写入。"
  while IFS='=' read -r key value || [[ -n "$key$value" ]]; do
    case "$key" in
      ID|ID_LIKE)
        case "$value" in
          \"*\") value="${value#\"}"; value="${value%\"}" ;;
          \'*\') value="${value#\'}"; value="${value%\'}" ;;
        esac
        if [[ "$key" == ID ]]; then id_count=$((id_count + 1)); os_id="$value"; else like_count=$((like_count + 1)); os_like="$value"; fi
        ;;
    esac
  done <"$os_file"
  [[ "$id_count" == "1" && "$like_count" -le 1 ]] || die 13 "Linux 发行版标识包含重复或缺失的 ID/ID_LIKE 字段。"
  [[ "$os_id" =~ ^[A-Za-z0-9._-]+$ && "$os_like" =~ ^[A-Za-z0-9._[:space:]-]*$ ]] ||
    die 13 "Linux 发行版标识包含异常字符；已拒绝以 root 调用包管理器。"
  for token in $os_id $os_like; do
    case "$token" in
      debian|ubuntu|linuxmint) [[ -z "$family" || "$family" == debian ]] || die 13 "Linux 发行版族标识冲突。"; family="debian" ;;
      rhel|fedora|centos|rocky|almalinux|amzn|ol) [[ -z "$family" || "$family" == rpm ]] || die 13 "Linux 发行版族标识冲突。"; family="rpm" ;;
    esac
  done
  case "$family" in
    debian)
      DEPENDENCY_MANAGER_BIN="$(type -P apt-get 2>/dev/null || true)"
      [[ "$DEPENDENCY_MANAGER_BIN" == /usr/bin/apt-get || "$DEPENDENCY_MANAGER_BIN" == /bin/apt-get ]] || die 13 "系统声明为 Debian 系，但未找到受信任路径的 apt-get。"
      DEPENDENCY_MANAGER="apt"
      ;;
    rpm)
      DEPENDENCY_MANAGER_BIN="$(type -P dnf 2>/dev/null || true)"
      if [[ "$DEPENDENCY_MANAGER_BIN" == /usr/bin/dnf || "$DEPENDENCY_MANAGER_BIN" == /bin/dnf ]]; then DEPENDENCY_MANAGER="dnf"
      else
        DEPENDENCY_MANAGER_BIN="$(type -P yum 2>/dev/null || true)"
        if [[ "$DEPENDENCY_MANAGER_BIN" == /usr/bin/yum || "$DEPENDENCY_MANAGER_BIN" == /bin/yum ]]; then DEPENDENCY_MANAGER="yum"
        else die 13 "系统声明为 RPM 系，但未找到受信任路径的 dnf/yum。"
        fi
      fi
      ;;
    *) die 13 "当前 Linux 发行版不在自动依赖安装白名单；站点尚未修改。" ;;
  esac
}

append_unique_package() {
  local package="$1" current
  for current in "${DEPENDENCY_PACKAGES[@]:-}"; do
    [[ "$current" == "$package" ]] && return 0
  done
  DEPENDENCY_PACKAGES+=("$package")
}

ensure_runtime_dependencies() {
  local command_name
  local required_commands=(awk basename cat chmod chown cp cut date dirname file find flock grep head id install ldd ln mkdir mktemp mv openssl readlink rm rmdir sed setsid sha256sum sleep sort stat tail timeout tr uname wc getfacl getfattr sync)
  local missing_commands=()
  command -v setsid >/dev/null 2>&1 && command -v sleep >/dev/null 2>&1 ||
    die 13 "系统缺少安全监督依赖 setsid/sleep；为避免包管理器超时后遗留进程，安装器已在修改系统前停止。"
  if [[ -r /sys/fs/selinux/enforce ]]; then
    required_commands+=(chcon matchpathcon)
  fi
  DEPENDENCY_PACKAGES=()
  for command_name in "${required_commands[@]}"; do
    command -v "$command_name" >/dev/null 2>&1 || missing_commands+=("$command_name")
  done
  ((${#missing_commands[@]})) || return 0

  acquire_bootstrap_lock

  detect_dependency_manager

  for command_name in "${missing_commands[@]}"; do
    case "$command_name" in
      basename|cat|chcon|chmod|chown|cp|cut|date|dirname|head|id|install|ln|mkdir|mktemp|mv|readlink|rm|rmdir|sha256sum|sleep|sort|stat|tail|timeout|tr|uname|wc|sync) append_unique_package coreutils ;;
      flock|setsid) append_unique_package util-linux ;;
      file) append_unique_package file ;;
      openssl) append_unique_package openssl ;;
      getfacl) append_unique_package acl ;;
      getfattr) append_unique_package attr ;;
      awk) if [[ "$DEPENDENCY_MANAGER" == apt ]]; then append_unique_package mawk; else append_unique_package gawk; fi ;;
      grep) append_unique_package grep ;;
      sed) append_unique_package sed ;;
      find) append_unique_package findutils ;;
      matchpathcon) append_unique_package policycoreutils ;;
      ldd) release_bootstrap_lock; die 13 "系统缺少 ldd；为避免自动升级 glibc，安装器已在修改站点前停止。" ;;
      *) release_bootstrap_lock; die 13 "没有受信任的自动依赖映射：$command_name" ;;
    esac
  done

  info "缺少 ${missing_commands[*]}，正在自动安装固定白名单依赖：${DEPENDENCY_PACKAGES[*]}"
  case "$DEPENDENCY_MANAGER" in
    apt)
      export DEBIAN_FRONTEND=noninteractive
      if ! run_bootstrap_timed "$DEPENDENCY_INSTALL_TIMEOUT_SECONDS" \
        "$DEPENDENCY_MANAGER_BIN" -o Dpkg::Options::=--force-confold -o DPkg::Lock::Timeout=30 \
          -o Acquire::Retries=1 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 \
          -y --no-install-recommends install "${DEPENDENCY_PACKAGES[@]}"; then
        release_bootstrap_lock
        die 13 "系统依赖自动安装失败或超时；站点和 PHP 配置未修改，依赖包可能已部分变更，请运行 dpkg --audit 核对。"
      fi
      ;;
    dnf)
      if ! run_bootstrap_timed "$DEPENDENCY_INSTALL_TIMEOUT_SECONDS" "$DEPENDENCY_MANAGER_BIN" -y --setopt=timeout=30 --setopt=retries=1 \
        --setopt=install_weak_deps=False install "${DEPENDENCY_PACKAGES[@]}"; then
        release_bootstrap_lock
        die 13 "系统依赖自动安装失败或超时；站点和 PHP 配置未修改，依赖包可能已部分变更，请运行 rpm -Va 核对。"
      fi
      ;;
    yum)
      if ! run_bootstrap_timed "$DEPENDENCY_INSTALL_TIMEOUT_SECONDS" "$DEPENDENCY_MANAGER_BIN" -y --setopt=timeout=30 --setopt=retries=1 install "${DEPENDENCY_PACKAGES[@]}"; then
        release_bootstrap_lock
        die 13 "系统依赖自动安装失败或超时；站点和 PHP 配置未修改，依赖包可能已部分变更，请运行 rpm -Va 核对。"
      fi
      ;;
  esac

  for command_name in "${required_commands[@]}"; do
    command -v "$command_name" >/dev/null 2>&1 || {
      release_bootstrap_lock
      die 13 "依赖安装完成后仍缺少 $command_name；安装器尚未修改站点。"
    }
  done
  release_bootstrap_lock
  ok "系统依赖预检通过。"
}

require_offline_commands() {
  local action_label="$1" command_name missing=()
  shift
  for command_name in "$@"; do
    command -v "$command_name" >/dev/null 2>&1 || missing+=("$command_name")
  done
  ((${#missing[@]} == 0)) || die 13 "$action_label 缺少必要系统工具（${missing[*]}）；为保持只读/紧急恢复语义，未自动安装软件包。"
}

now_ms() {
  local value seconds
  value="$(date +%s%N 2>/dev/null || true)"
  if [[ "$value" =~ ^[0-9]{13,19}$ ]]; then
    printf '%s\n' "$(( value / 1000000 ))"
    return 0
  fi
  seconds="$(date +%s 2>/dev/null || true)"
  [[ "$seconds" =~ ^[0-9]+$ ]] || seconds=0
  printf '%s000\n' "$seconds"
}

run_timed_capture() {
  local seconds="$1" started_ms ended_ms
  shift
  RUN_TMP_OUT="$(mktemp)"
  RUN_TMP_ERR="$(mktemp)"
  started_ms="$(now_ms)"
  set +e
  # The installer owns fd 9 for its flock. Close that descriptor in every
  # child so a daemonized php-fpm master cannot inherit and hold the lock
  # after this installer exits.
  timeout --signal=TERM --kill-after=5s "${seconds}s" "$@" >"$RUN_TMP_OUT" 2>"$RUN_TMP_ERR" 9>&-
  RUN_RC=$?
  set -e
  ended_ms="$(now_ms)"
  if (( ended_ms >= started_ms )); then RUN_ELAPSED_MS=$(( ended_ms - started_ms )); else RUN_ELAPSED_MS=0; fi
  RUN_STDOUT="$(<"$RUN_TMP_OUT")"
  RUN_STDERR="$(<"$RUN_TMP_ERR")"
  rm -f -- "$RUN_TMP_OUT" "$RUN_TMP_ERR"
  RUN_TMP_OUT=""
  RUN_TMP_ERR=""
}

timed_failure_text() {
  local label="$1" detail=""
  case "$RUN_RC" in
    124) detail="达到超时时间，进程已终止" ;;
    137) detail="进程忽略 TERM，已由 SIGKILL 强制终止" ;;
    132) detail="进程发生非法指令" ;;
    139) detail="进程发生段错误" ;;
    *) detail="退出码 $RUN_RC" ;;
  esac
  warn "${label} 失败：${detail}（${RUN_ELAPSED_MS}ms）。"
  [[ -z "$RUN_STDERR" ]] || warn "${label} stderr：${RUN_STDERR:0:800}"
}

extract_cli_probe_token() {
  printf '%s\n' "$1" | tr -d '\r' | awk '
    /^VSPHP_XLOAD_(ABSENT|COMPATIBLE)$/ { token=$0; count++ }
    END { if (count == 1) print token }
  '
}

cli_probe_failure_text() {
  local label="$1"
  if [[ "$CLI_PROBE_RC" -ne 0 ]]; then
    timed_failure_text "$label"
    return 0
  fi
  warn "${label} 失败：进程退出码为 0，但未返回唯一有效状态标记（${CLI_PROBE_ELAPSED_MS}ms）。"
  [[ -z "$CLI_PROBE_STDOUT" ]] || warn "${label} stdout：${CLI_PROBE_STDOUT:0:800}"
  [[ -z "$CLI_PROBE_STDERR" ]] || warn "${label} stderr：${CLI_PROBE_STDERR:0:800}"
}

has_xload_failure_evidence() {
  printf '%s\n' "$1" | grep -Fqi 'xload'
}

persist_probe_cleanup_namespace() {
  local parent
  parent="$(dirname -- "$FPM_PROBE_ROOT")"
  [[ -d "$parent" && ! -L "$parent" ]] || return 1
  if [[ -L "$FPM_PROBE_ROOT" ]]; then
    return 1
  elif [[ -d "$FPM_PROBE_ROOT" ]]; then
    sync_path "$FPM_PROBE_ROOT" || return 1
    if rmdir -- "$FPM_PROBE_ROOT" 2>/dev/null; then
      sync_path "$parent" || return 1
    elif [[ ! -d "$FPM_PROBE_ROOT" || -L "$FPM_PROBE_ROOT" ]]; then
      return 1
    fi
  elif [[ -e "$FPM_PROBE_ROOT" ]]; then
    return 1
  else
    sync_path "$parent" || return 1
  fi
}

validate_runtime_cleanup_paths() {
  local base parent
  if [[ -n "$FPM_PIN_DIR" ]]; then
    [[ "$FPM_PIN_DIR" == /* && "$FPM_PIN_DIR" != *'..'* ]] || return 1
    base="$(basename -- "$FPM_PIN_DIR")"
    [[ "$base" =~ ^\.vsphp-xload-fpm-pin\.[a-f0-9]{24}$ && "$FPM_PIN_SOCKET" == "$FPM_PIN_DIR/socket" ]] || return 1
  else
    [[ -z "$FPM_PIN_SOCKET" ]] || return 1
  fi
  if [[ -n "$FPM_PROBE_DIR" ]]; then
    parent="$(dirname -- "$FPM_PROBE_DIR")"; base="$(basename -- "$FPM_PROBE_DIR")"
    [[ "$parent" == "$FPM_PROBE_ROOT" && "$base" =~ ^session\.[a-f0-9]{24}$ ]] || return 1
    if [[ -n "$PROBE_FILE" ]]; then
      [[ "$(dirname -- "$PROBE_FILE")" == "$FPM_PROBE_DIR" && "$(basename -- "$PROBE_FILE")" =~ ^vsphp-xload-probe-[a-f0-9]{24}\.php$ ]] || return 1
    fi
    if [[ -n "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
      [[ "$(dirname -- "$FPM_ENCRYPTED_PROBE_FILE")" == "$FPM_PROBE_DIR" && "$(basename -- "$FPM_ENCRYPTED_PROBE_FILE")" =~ ^vsphp-xload-encrypted-probe-[a-f0-9]{24}\.php$ ]] || return 1
    fi
  else
    [[ -z "$PROBE_FILE" && -z "$FPM_ENCRYPTED_PROBE_FILE" ]] || return 1
  fi
}

persist_runtime_cleanup_journal() {
  local tmp tmp_base
  validate_runtime_cleanup_paths || return 1
  if [[ -z "$FPM_PIN_DIR" && -z "$FPM_PROBE_DIR" ]]; then
    if [[ -e "$RUNTIME_CLEANUP_JOURNAL" || -L "$RUNTIME_CLEANUP_JOURNAL" ]]; then
      [[ -f "$RUNTIME_CLEANUP_JOURNAL" && ! -L "$RUNTIME_CLEANUP_JOURNAL" ]] || return 1
      rm -f -- "$RUNTIME_CLEANUP_JOURNAL" || return 1
    fi
    # A previous unlink may have reached the namespace but not the directory
    # durability point. Always retry the parent sync, even when the journal is
    # already absent on this invocation.
    sync_path "$STATE_ROOT" || return 1
    return 0
  fi
  tmp="$(mktemp "$STATE_ROOT/.runtime-cleanup.XXXXXX")" || return 1
  tmp_base="$(basename -- "$tmp")"
  if [[ "$(dirname -- "$tmp")" != "$STATE_ROOT" || ! "$tmp_base" =~ ^\.runtime-cleanup\.[A-Za-z0-9]{6,}$ || ! -f "$tmp" || -L "$tmp" ]]; then
    [[ "$tmp" == "$STATE_ROOT/".runtime-cleanup.* && -f "$tmp" && ! -L "$tmp" ]] && rm -f -- "$tmp" 2>/dev/null || true
    return 1
  fi
  if ! {
    {
      printf 'FORMAT_VERSION=1\n'
      printf 'FPM_PIN_DIR=%s\nFPM_PIN_SOCKET=%s\n' "$FPM_PIN_DIR" "$FPM_PIN_SOCKET"
      printf 'FPM_PROBE_DIR=%s\nPROBE_FILE=%s\nFPM_PROBE_SHA256=%s\n' "$FPM_PROBE_DIR" "$PROBE_FILE" "$FPM_PROBE_SHA256"
      printf 'FPM_ENCRYPTED_PROBE_FILE=%s\n' "$FPM_ENCRYPTED_PROBE_FILE"
    } >"$tmp" &&
    chmod 0600 -- "$tmp" &&
    sync_path "$tmp"
  }; then
    rm -f -- "$tmp" 2>/dev/null || true
    sync_path "$STATE_ROOT" >/dev/null 2>&1 || true
    return 1
  fi
  if ! mv -T -- "$tmp" "$RUNTIME_CLEANUP_JOURNAL"; then
    rm -f -- "$tmp" 2>/dev/null || true
    sync_path "$STATE_ROOT" >/dev/null 2>&1 || true
    return 1
  fi
  sync_path "$STATE_ROOT" || return 1
}

recover_runtime_cleanup_journal() {
  local key value format="" uid mode links pin_ok=0 probe_ok=0
  [[ -e "$RUNTIME_CLEANUP_JOURNAL" || -L "$RUNTIME_CLEANUP_JOURNAL" ]] || return 0
  [[ -f "$RUNTIME_CLEANUP_JOURNAL" && ! -L "$RUNTIME_CLEANUP_JOURNAL" ]] || die 23 "运行时清理日志不是安全普通文件。"
  uid="$(stat -c '%u' -- "$RUNTIME_CLEANUP_JOURNAL")"; mode="$(stat -c '%a' -- "$RUNTIME_CLEANUP_JOURNAL")"; links="$(stat -c '%h' -- "$RUNTIME_CLEANUP_JOURNAL")"
  [[ "$uid" == "0" && "$mode" == "600" && "$links" == "1" ]] || die 23 "运行时清理日志的所有权、权限或硬链接数异常。"
  FPM_PIN_DIR=""; FPM_PIN_SOCKET=""; FPM_PROBE_DIR=""; PROBE_FILE=""; FPM_PROBE_SHA256=""; FPM_ENCRYPTED_PROBE_FILE=""
  while IFS='=' read -r key value || [[ -n "$key$value" ]]; do
    case "$key" in
      FORMAT_VERSION) format="$value" ;;
      FPM_PIN_DIR) FPM_PIN_DIR="$value" ;;
      FPM_PIN_SOCKET) FPM_PIN_SOCKET="$value" ;;
      FPM_PROBE_DIR) FPM_PROBE_DIR="$value" ;;
      PROBE_FILE) PROBE_FILE="$value" ;;
      FPM_PROBE_SHA256) FPM_PROBE_SHA256="$value" ;;
      FPM_ENCRYPTED_PROBE_FILE) FPM_ENCRYPTED_PROBE_FILE="$value" ;;
      '') ;;
      *) die 23 "运行时清理日志包含未知字段。" ;;
    esac
  done <"$RUNTIME_CLEANUP_JOURNAL"
  [[ "$format" == 1 ]] || die 23 "运行时清理日志版本不受支持。"
  validate_runtime_cleanup_paths || die 23 "运行时清理日志包含不安全路径。"
  cleanup_fpm_endpoint_pin && pin_ok=1
  cleanup_probe && probe_ok=1
  [[ "$pin_ok" -eq 1 && "$probe_ok" -eq 1 ]] || die 23 "上一次 FPM 临时资源未能安全清理。"
  ok "已恢复并清理上一次中断留下的 FPM 临时资源。"
}

cleanup_probe() {
  local failed=0 uid="" mode=""
  if [[ -n "$FPM_PROBE_DIR" ]]; then
    if [[ "$FPM_PROBE_DIR" != "$FPM_PROBE_ROOT/session."* || -L "$FPM_PROBE_DIR" ]]; then
      warn "临时 FPM 探针目录状态异常，已拒绝按不可信路径清理：$FPM_PROBE_DIR"
      failed=1
    elif [[ ! -e "$FPM_PROBE_DIR" ]]; then
      if { [[ -z "$PROBE_FILE" ]] || [[ ! -e "$PROBE_FILE" && ! -L "$PROBE_FILE" ]]; } &&
         { [[ -z "$FPM_ENCRYPTED_PROBE_FILE" ]] || [[ ! -e "$FPM_ENCRYPTED_PROBE_FILE" && ! -L "$FPM_ENCRYPTED_PROBE_FILE" ]]; }; then
        if persist_probe_cleanup_namespace; then
          PROBE_FILE=""; FPM_PROBE_SHA256=""; FPM_ENCRYPTED_PROBE_FILE=""
          FPM_PROBE_DIR=""; FPM_PROBE_NAME=""; FPM_PROBE_NONCE=""
          persist_runtime_cleanup_journal || return 1
          return 0
        fi
        warn "无法持久化临时 FPM 探针清理结果：$FPM_PROBE_ROOT"
        return 1
      fi
      warn "临时 FPM 探针目录已消失但受跟踪文件仍存在。"
      failed=1
    elif [[ ! -d "$FPM_PROBE_DIR" ]]; then
      warn "临时 FPM 探针路径不是目录：$FPM_PROBE_DIR"
      failed=1
    else
      uid="$(stat -c '%u' -- "$FPM_PROBE_DIR" 2>/dev/null || true)"
      mode="$(stat -c '%a' -- "$FPM_PROBE_DIR" 2>/dev/null || true)"
      if [[ "$uid" != "0" || ! "$mode" =~ ^[0-7]{3,4}$ ]] || (( (8#$mode & 022) != 0 )); then
        warn "临时 FPM 探针目录所有权或权限异常，已拒绝清理：$FPM_PROBE_DIR"
        failed=1
      else
        if [[ -n "$PROBE_FILE" ]]; then
          if [[ "$PROBE_FILE" != "$FPM_PROBE_DIR/"* || -L "$PROBE_FILE" ]]; then
            warn "临时 FPM 入口探针路径异常：$PROBE_FILE"
            failed=1
          else
            if [[ -e "$PROBE_FILE" ]]; then
              if [[ -n "$FPM_PROBE_SHA256" && "$(hash_or_absent "$PROBE_FILE")" != "$FPM_PROBE_SHA256" ]]; then
                warn "临时 FPM 入口探针在验证期间发生变化：$PROBE_FILE"
                failed=1
              else
                rm -f -- "$PROBE_FILE" 2>/dev/null || { warn "无法删除临时 FPM 探针：$PROBE_FILE"; failed=1; }
              fi
            fi
            if [[ -e "$PROBE_FILE" || -L "$PROBE_FILE" ]]; then
              warn "临时 FPM 探针删除后仍存在：$PROBE_FILE"; failed=1
            else
              PROBE_FILE=""; FPM_PROBE_SHA256=""
            fi
          fi
        fi
        if [[ -n "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
          if [[ "$FPM_ENCRYPTED_PROBE_FILE" != "$FPM_PROBE_DIR/"* || -L "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
            warn "临时 FPM 加密探针路径异常：$FPM_ENCRYPTED_PROBE_FILE"
            failed=1
          else
            if [[ -e "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
              if [[ "$(hash_or_absent "$FPM_ENCRYPTED_PROBE_FILE")" != "$ENCRYPTED_PROBE_SHA256" ]]; then
                warn "临时 FPM 加密探针在验证期间发生变化：$FPM_ENCRYPTED_PROBE_FILE"
                failed=1
              else
                rm -f -- "$FPM_ENCRYPTED_PROBE_FILE" 2>/dev/null || { warn "无法删除临时 FPM 加密探针：$FPM_ENCRYPTED_PROBE_FILE"; failed=1; }
              fi
            fi
            if [[ -e "$FPM_ENCRYPTED_PROBE_FILE" || -L "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
              warn "临时 FPM 加密探针删除后仍存在：$FPM_ENCRYPTED_PROBE_FILE"; failed=1
            else
              FPM_ENCRYPTED_PROBE_FILE=""
            fi
          fi
        fi
        if [[ -z "$PROBE_FILE" && -z "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
          if ! sync_path "$FPM_PROBE_DIR"; then
            warn "无法持久化临时 FPM 探针目录内容删除结果：$FPM_PROBE_DIR"
            failed=1
          elif ! rmdir -- "$FPM_PROBE_DIR" 2>/dev/null; then
            warn "无法删除临时 FPM 探针目录：$FPM_PROBE_DIR"
            failed=1
          fi
          if [[ -e "$FPM_PROBE_DIR" || -L "$FPM_PROBE_DIR" ]]; then
            warn "临时 FPM 探针目录清理后仍存在：$FPM_PROBE_DIR"; failed=1
          fi
        fi
        if [[ -z "$PROBE_FILE" && -z "$FPM_ENCRYPTED_PROBE_FILE" && ! -e "$FPM_PROBE_DIR" && ! -L "$FPM_PROBE_DIR" ]]; then
          if persist_probe_cleanup_namespace; then
            FPM_PROBE_DIR=""; FPM_PROBE_NAME=""; FPM_PROBE_NONCE=""
          else
            warn "无法持久化临时 FPM 探针清理结果：$FPM_PROBE_ROOT"
            failed=1
          fi
        fi
      fi
    fi
  fi
  if [[ "$failed" -eq 0 ]]; then persist_runtime_cleanup_journal || return 1; fi
  [[ "$failed" -eq 0 ]]
}

cleanup_runtime_files() {
  local cleanup_ok=0 attempt pin_ok probe_ok
  for attempt in 1 2 3; do
    pin_ok=0; probe_ok=0
    cleanup_fpm_endpoint_pin && pin_ok=1
    cleanup_probe && probe_ok=1
    if [[ "$pin_ok" -eq 1 && "$probe_ok" -eq 1 ]]; then cleanup_ok=1; break; fi
    sleep 0.1
  done
  if [[ "$cleanup_ok" -eq 0 ]]; then
    warn "临时 FPM 资源清理未完成：pin=${FPM_PIN_DIR:-ABSENT} probe=${FPM_PROBE_DIR:-ABSENT}"
  fi
  release_bootstrap_lock
  [[ -z "$RUN_TMP_OUT" ]] || rm -f -- "$RUN_TMP_OUT" 2>/dev/null || true
  [[ -z "$RUN_TMP_ERR" ]] || rm -f -- "$RUN_TMP_ERR" 2>/dev/null || true
  [[ -z "$LOADER_TMP" ]] || rm -f -- "$LOADER_TMP" 2>/dev/null || true
  [[ -z "$CONFIG_TMP" ]] || rm -f -- "$CONFIG_TMP" 2>/dev/null || true
  [[ -z "$SYNC_PROBE_TMP" ]] || rm -f -- "$SYNC_PROBE_TMP" 2>/dev/null || true
  if [[ -n "$STAGING_DIR" && "$STAGING_DIR" == "$STATE_ROOT/staging/"* ]]; then
    rm -rf -- "$STAGING_DIR" 2>/dev/null || true
  fi
  RUN_TMP_OUT=""
  RUN_TMP_ERR=""
  LOADER_TMP=""
  CONFIG_TMP=""
  SYNC_PROBE_TMP=""
  STAGING_DIR=""
  [[ "$cleanup_ok" -eq 1 ]]
}

stage_verified_control_files() {
  local source_manifest="$1" source_probe="$2" staged_manifest staged_probe
  STAGING_DIR="$(mktemp -d "$STATE_ROOT/staging/preflight.XXXXXX")"
  chmod 0700 "$STAGING_DIR"
  staged_manifest="$STAGING_DIR/loaders.sha256"
  staged_probe="$STAGING_DIR/probe.xload.php"
  install -o root -g root -m 0600 "$source_manifest" "$staged_manifest"
  install -o root -g root -m 0600 "$source_probe" "$staged_probe"
  [[ "$(sha256sum "$staged_manifest" | awk '{print $1}')" == "$MANIFEST_SHA256" ]] || die 13 "Loader 清单安全暂存后二次哈希校验失败。"
  [[ "$(sha256sum "$staged_probe" | awk '{print $1}')" == "$ENCRYPTED_PROBE_SHA256" ]] || die 13 "加密探针安全暂存后二次哈希校验失败。"
  MANIFEST="$staged_manifest"
  ENCRYPTED_PROBE="$staged_probe"
}

stage_verified_loader() {
  local source_asset="$1" staged_asset
  [[ -n "$STAGING_DIR" && -d "$STAGING_DIR" ]] || die 13 "安全暂存目录不存在。"
  staged_asset="$STAGING_DIR/$ASSET_NAME"
  install -o root -g root -m 0600 "$source_asset" "$staged_asset"
  [[ "$(sha256sum "$staged_asset" | awk '{print $1}')" == "$EXPECTED_HASH" ]] || die 13 "Loader 安全暂存后二次哈希校验失败。"
  [[ "$(stat -c '%s' "$staged_asset")" == "$EXPECTED_SIZE" ]] || die 13 "Loader 安全暂存后二次大小校验失败。"
  ASSET_FILE="$staged_asset"
}

hash_or_absent() {
  local target="$1"
  if [[ -f "$target" && ! -L "$target" ]]; then
    sha256sum "$target" | awk '{print $1}'
  elif [[ -e "$target" || -L "$target" ]]; then
    printf 'UNSAFE\n'
  else
    printf 'ABSENT\n'
  fi
}

meta_or_absent() {
  local target="$1"
  if [[ -f "$target" && ! -L "$target" ]]; then
    stat -c '%u:%g:%a' -- "$target"
  elif [[ -e "$target" || -L "$target" ]]; then
    printf 'UNSAFE\n'
  else
    printf 'ABSENT\n'
  fi
}

security_meta_or_absent() {
  local target="$1" stat_data context acl_data xattr_data
  if [[ -f "$target" && ! -L "$target" ]]; then
    stat_data="$(stat -c 'stat=%u:%g:%a:%h' -- "$target")" || return 1
    if ! context="$(stat -c '%C' -- "$target" 2>/dev/null)"; then context="UNAVAILABLE"; fi
    acl_data="$(LC_ALL=C getfacl -cn -- "$target" 2>/dev/null)" || return 1
    xattr_data="$(LC_ALL=C getfattr -d -m - -e hex -- "$target" 2>/dev/null | sed '/^# file:/d' | LC_ALL=C sort)" || return 1
    printf '%s\ncontext=%s\n--ACL--\n%s\n--XATTR--\n%s\n' "$stat_data" "$context" "$acl_data" "$xattr_data" |
      LC_ALL=C sha256sum | awk '{print $1}'
  elif [[ -e "$target" || -L "$target" ]]; then
    printf 'UNSAFE\n'
  else
    printf 'ABSENT\n'
  fi
}

usage() {
  cat <<'EOF'
VSPHP XLoad 自动部署器

用法：
  sudo bash install.sh [--site-root 路径] [--domain 域名] [--php PHP路径] [--web-server nginx|apache]
  sudo bash install.sh --check [--site-root 路径] [--domain 域名] [--php PHP路径] [--web-server nginx|apache]
  sudo bash install.sh --rollback 事务目录

默认会自动识别宝塔站点绑定的 PHP，无需手动修改 php.ini。
宝塔保留了另一 Web 服务器的旧配置时，可用 --web-server 明确选择当前使用的 Nginx 或 Apache。
未指定时仍检查全部配置；指定后仍核对所选服务器的站点根目录、FPM 映射与监听身份。
EOF
}

while (($#)); do
  case "$1" in
    --check) ACTION="check"; shift ;;
    --php) [[ $# -ge 2 ]] || die 2 "--php 缺少路径。"; PHP_BIN="$2"; shift 2 ;;
    --site-root) [[ $# -ge 2 ]] || die 2 "--site-root 缺少路径。"; SITE_ROOT="$2"; shift 2 ;;
    --domain) [[ $# -ge 2 ]] || die 2 "--domain 缺少域名。"; DOMAIN="$2"; shift 2 ;;
    --web-server)
      [[ $# -ge 2 ]] || die 2 "--web-server 缺少 nginx 或 apache。"
      case "$2" in
        nginx|apache) WEB_SERVER="$2" ;;
        *) die 2 "--web-server 只接受 nginx 或 apache。" ;;
      esac
      shift 2
      ;;
    --rollback) [[ $# -ge 2 ]] || die 2 "--rollback 缺少事务目录。"; ACTION="rollback"; TRANSACTION="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die 2 "未知参数：$1" ;;
  esac
done

require_root() {
  [[ "$(id -u)" -eq 0 ]] || die 11 "需要 root 权限。请运行：sudo bash install.sh"
}

ensure_state_root() {
  local dir parent uid mode
  [[ -d /var/lib && ! -L /var/lib ]] || die 13 "系统状态目录 /var/lib 不安全。"
  uid="$(stat -c '%u' -- /var/lib)"; mode="$(stat -c '%a' -- /var/lib)"
  [[ "$uid" == "0" ]] && (( (8#$mode & 022) == 0 )) || die 13 "系统状态目录 /var/lib 的所有权或权限不安全。"
  for dir in /var/lib/vsphp "$STATE_ROOT"; do
    parent="$(dirname -- "$dir")"
    if [[ ! -e "$dir" && ! -L "$dir" ]]; then
      mkdir -m 0700 -- "$dir" || die 13 "无法创建安全状态目录：$dir"
      chown root:root -- "$dir" || die 13 "无法设置状态目录所有者：$dir"
      sync_path "$parent" || die 13 "无法持久化状态目录：$dir"
    fi
    [[ -d "$dir" && ! -L "$dir" ]] || die 13 "状态路径不是安全目录：$dir"
    uid="$(stat -c '%u' -- "$dir")"; mode="$(stat -c '%a' -- "$dir")"
    [[ "$uid" == "0" ]] && (( (8#$mode & 022) == 0 )) || die 13 "状态目录可被非 root 修改：$dir"
  done
}

ensure_state_subdirs() {
  local dir uid mode acl_data
  for dir in "$STATE_ROOT/transactions" "$STATE_ROOT/staging"; do
    if [[ ! -e "$dir" && ! -L "$dir" ]]; then
      mkdir -m 0700 -- "$dir" || die 13 "无法创建安装器私有目录：$dir"
      chown root:root -- "$dir" || die 13 "无法设置安装器私有目录所有者：$dir"
      sync_path "$STATE_ROOT" || die 13 "无法持久化安装器私有目录：$dir"
    fi
    [[ -d "$dir" && ! -L "$dir" ]] || die 13 "安装器私有路径不是安全目录：$dir"
    uid="$(stat -c '%u' -- "$dir")"; mode="$(stat -c '%a' -- "$dir")"
    [[ "$uid" == "0" ]] && (( (8#$mode & 022) == 0 )) ||
      die 13 "安装器私有目录可被非 root 修改：$dir"
    if [[ "$mode" != "700" ]]; then
      chmod 0700 -- "$dir" || die 13 "无法收紧安装器私有目录权限：$dir"
      sync_path "$dir" || die 13 "无法持久化安装器私有目录权限：$dir"
      mode="$(stat -c '%a' -- "$dir")"
      [[ "$mode" == "700" ]] || die 13 "安装器私有目录权限未能收紧为 0700：$dir"
    fi
    acl_data="$(LC_ALL=C getfacl -cn -- "$dir" 2>/dev/null)" || die 13 "无法读取安装器私有目录 ACL：$dir"
    if printf '%s\n' "$acl_data" | grep -Eq '^(user|group):[^:]|^default:'; then
      die 13 "安装器私有目录带有扩展 ACL，已拒绝继续：$dir"
    fi
  done
}

acquire_main_lock() {
  local error_code="$1" error_text="$2" uid mode links
  initialize_sync_mode || die "$error_code" "无法验证当前系统的安全磁盘同步方式。"
  ensure_state_root
  if [[ ! -e "$LOCK_FILE" && ! -L "$LOCK_FILE" ]]; then
    install -o root -g root -m 0600 /dev/null "$LOCK_FILE" || die "$error_code" "无法创建安装器主锁。"
    sync_path "$LOCK_FILE" || die "$error_code" "无法持久化安装器主锁。"
    sync_path "$STATE_ROOT" || die "$error_code" "无法持久化安装器主锁目录。"
  fi
  [[ -f "$LOCK_FILE" && ! -L "$LOCK_FILE" ]] || die "$error_code" "安装器主锁不是安全普通文件。"
  uid="$(stat -c '%u' -- "$LOCK_FILE")"; mode="$(stat -c '%a' -- "$LOCK_FILE")"; links="$(stat -c '%h' -- "$LOCK_FILE")"
  [[ "$uid" == "0" && "$mode" == "600" && "$links" == "1" ]] || die "$error_code" "安装器主锁的所有权、权限或硬链接数异常。"
  exec 9<>"$LOCK_FILE"
  flock -n 9 || die "$error_code" "$error_text"
  ensure_state_subdirs
  recover_runtime_cleanup_journal
}

canonical_dir() {
  local value="$1"
  [[ -d "$value" ]] || die 2 "站点目录不存在：$value"
  (cd -- "$value" && pwd -P)
}

safe_asset_file() {
  local file="$1" links
  [[ -f "$file" && ! -L "$file" ]] || die 13 "Loader 不是普通文件或是符号链接：$file"
  links="$(stat -c '%h' -- "$file" 2>/dev/null || printf '0')"
  [[ "$links" == "1" ]] || die 13 "Loader 硬链接数异常：$file"
}

validate_existing_loader_security() {
  local file="$1" uid mode
  [[ -f "$file" && ! -L "$file" ]] || return 0
  uid="$(stat -c '%u' -- "$file")"
  mode="$(stat -c '%a' -- "$file")"
  [[ "$uid" == "0" ]] || die 13 "现有受管 Loader 不是 root 所有，已拒绝覆盖：$file"
  (( (8#$mode & 022) == 0 )) || die 13 "现有受管 Loader 可被 group/world 写入，已拒绝覆盖：$file"
  if getfacl -c -- "$file" 2>/dev/null | grep -Eq '^(user|group):[^:]|^mask:|^default:'; then
    die 13 "现有受管 Loader 带有扩展 ACL，已拒绝静默替换：$file"
  fi
  if getfattr -n security.capability --only-values -- "$file" >/dev/null 2>&1; then
    die 13 "现有受管 Loader 带有 Linux capability，已拒绝静默替换：$file"
  fi
}

extract_vhost_authority_roots() {
  local conf="$1"
  awk '
    {
      line=$0
      sub(/[[:space:]]*#.*/, "", line)
      sub(/^[[:space:]]+/, "", line)
      sub(/[[:space:]]+$/, "", line)
      if (line == "") next
      lower=tolower(line)

      if (lower ~ /^<virtualhost([[:space:]>])/) {
        apache_scope++
        next
      }
      if (lower ~ /^<\/virtualhost[[:space:]]*>/) {
        if (apache_scope > 0) apache_scope--
        next
      }
      if (apache_scope > 0 && lower ~ /^documentroot[[:space:]]+/) {
        count=split(line, field, /[[:space:]]+/)
        if (count >= 2) {
          value=field[2]
          gsub(/[";\047]/, "", value)
          print value
        }
      }

      if (server_depth > 0 && brace_depth == server_depth && lower ~ /^root[[:space:]]+/) {
        count=split(line, field, /[[:space:]]+/)
        if (count >= 2) {
          value=field[2]
          gsub(/[";\047]/, "", value)
          print value
        }
      }

      starts_server=(lower ~ /^server([[:space:]]*\{|[[:space:]]*$)/)
      if (starts_server) pending_server=1
      brace_copy=line
      opens=gsub(/\{/, "", brace_copy)
      brace_copy=line
      closes=gsub(/\}/, "", brace_copy)
      previous_depth=brace_depth
      brace_depth += opens - closes
      if (pending_server && opens > 0) {
        server_depth=previous_depth + 1
        pending_server=0
      }
      if (server_depth > 0 && brace_depth < server_depth) server_depth=0
    }
  ' "$conf" 2>/dev/null
}

vhost_references_site_root() {
  local conf="$1" candidate resolved
  while IFS= read -r candidate; do
    [[ "$candidate" == /* ]] || continue
    resolved="$(readlink -m -- "$candidate" 2>/dev/null || true)"
    [[ "$resolved" == "$SITE_ROOT" || "$resolved" == "$SITE_ROOT/web/public" ]] && return 0
  done < <(extract_vhost_authority_roots "$conf")
  return 1
}

vhost_scope_is_unambiguous() {
  local conf="$1" nginx_scopes apache_scopes candidate resolved
  local roots=()
  nginx_scopes="$(awk '
    {
      line=$0; sub(/^[[:space:]]+/, "", line); if (line ~ /^#/) next
      sub(/[[:space:]]*#.*/, "", line)
      if (line ~ /^server([[:space:]]*\{|[[:space:]]*$)/) count++
    }
    END {print count+0}
  ' "$conf" 2>/dev/null)"
  apache_scopes="$(awk '
    {
      line=$0; sub(/^[[:space:]]+/, "", line); if (line ~ /^#/) next
      if (tolower(line) ~ /^<virtualhost([[:space:]>])/) count++
    }
    END {print count+0}
  ' "$conf" 2>/dev/null)"
  [[ "$nginx_scopes" =~ ^[0-9]+$ && "$apache_scopes" =~ ^[0-9]+$ ]] || return 1
  (( nginx_scopes <= 1 && apache_scopes <= 1 && ! (nginx_scopes == 1 && apache_scopes == 1) )) || return 1
  while IFS= read -r candidate; do
    [[ "$candidate" == /* ]] || continue
    resolved="$(readlink -m -- "$candidate" 2>/dev/null || true)"
    [[ -n "$resolved" ]] && roots+=("$resolved")
  done < <(extract_vhost_authority_roots "$conf")
  if ((${#roots[@]} > 1)); then
    mapfile -t roots < <(printf '%s\n' "${roots[@]}" | LC_ALL=C sort -u)
  fi
  # Multiple roots inside one Nginx server are legal (for example a
  # location-specific document root). With exactly one server/VirtualHost the
  # roots still belong to the same selected vhost; only root-only fragments
  # without an enclosing scope must remain single-root.
  (( nginx_scopes + apache_scopes == 1 || ${#roots[@]} <= 1 ))
}

assert_unambiguous_vhost_scope() {
  local conf="$1"
  vhost_scope_is_unambiguous "$conf" ||
    die 21 "站点配置包含多个 server/VirtualHost 或多个不同根目录，无法把目标站点与 PHP-FPM 安全关联：$conf"
}

validate_fpm_mapping_config() {
  local conf="$1" uid mode links parent resolved
  [[ -f "$conf" && ! -L "$conf" ]] || die 21 "站点 FPM 映射配置不是安全普通文件：$conf"
  uid="$(stat -c '%u' -- "$conf")"; mode="$(stat -c '%a' -- "$conf")"; links="$(stat -c '%h' -- "$conf")"
  [[ "$uid" == "0" && "$mode" =~ ^[0-7]{3,4}$ && "$links" == "1" ]] ||
    die 21 "站点 FPM 映射配置的所有权、权限或硬链接数异常：$conf"
  (( (8#$mode & 022) == 0 )) || die 21 "站点 FPM 映射配置可被非 root 修改：$conf"
  parent="$(dirname -- "$conf")"
  while :; do
    resolved="$(readlink -f -- "$parent" 2>/dev/null || true)"
    [[ "$resolved" == "$parent" && -d "$parent" && ! -L "$parent" ]] || die 21 "站点 FPM 映射配置父链不安全：$parent"
    uid="$(stat -c '%u' -- "$parent")"; mode="$(stat -c '%a' -- "$parent")"
    [[ "$uid" == "0" && "$mode" =~ ^[0-7]{3,4}$ ]] || die 21 "站点 FPM 映射配置父链所有权异常：$parent"
    (( (8#$mode & 022) == 0 )) || die 21 "站点 FPM 映射配置父链可被非 root 修改：$parent"
    [[ "$parent" == / ]] && break
    parent="$(dirname -- "$parent")"
  done
}

discover_baota_php_code() {
  local roots=() conf hit code
  [[ "$WEB_SERVER" != apache && -d /www/server/panel/vhost/nginx ]] && roots+=(/www/server/panel/vhost/nginx)
  [[ "$WEB_SERVER" != nginx && -d /www/server/panel/vhost/apache ]] && roots+=(/www/server/panel/vhost/apache)
  ((${#roots[@]})) || return 1

  while IFS= read -r -d '' conf; do
    vhost_scope_is_unambiguous "$conf" || continue
    vhost_references_site_root "$conf" || continue
    hit="$(grep -Eo 'enable-php-[0-9]{2,3}\.conf|php-cgi-[0-9]{2,3}\.sock' "$conf" 2>/dev/null | head -n1 || true)"
    code="$(printf '%s' "$hit" | grep -Eo '[0-9]{2,3}' | head -n1 || true)"
    [[ -n "$code" && -x "/www/server/php/$code/bin/php" ]] || continue
    printf '%s\n' "$code"
  done < <(find "${roots[@]}" -maxdepth 1 -type f -name '*.conf' -print0 2>/dev/null) | sort -u
}

discover_php() {
  local candidates=() code path version_id
  if [[ -n "$PHP_BIN" ]]; then
    [[ -x "$PHP_BIN" ]] || die 10 "指定 PHP 不可执行：$PHP_BIN"
    PHP_BIN="$(readlink -f -- "$PHP_BIN")"
    return
  fi

  while IFS= read -r code; do
    [[ -n "$code" ]] && candidates+=("/www/server/php/$code/bin/php")
  done < <(discover_baota_php_code || true)

  if ((${#candidates[@]} == 0)); then
    for path in /www/server/php/*/bin/php; do
      [[ -x "$path" ]] || continue
      run_timed_capture 10 "$path" -n -r 'echo PHP_VERSION_ID;'
      if [[ "$RUN_RC" -eq 0 ]]; then version_id="$RUN_STDOUT"; else version_id=""; fi
      [[ "$version_id" =~ ^[0-9]+$ && "$version_id" -ge 80100 ]] && candidates+=("$path")
    done
  fi

  if ((${#candidates[@]} == 0)) && command -v php >/dev/null 2>&1; then
    path="$(command -v php)"
    run_timed_capture 10 "$path" -n -r 'echo PHP_VERSION_ID;'
    if [[ "$RUN_RC" -eq 0 ]]; then version_id="$RUN_STDOUT"; else version_id=""; fi
    [[ "$version_id" =~ ^[0-9]+$ && "$version_id" -ge 80100 ]] && candidates+=("$path")
  fi

  mapfile -t candidates < <(printf '%s\n' ${candidates[@]+"${candidates[@]}"} | awk 'NF && !seen[$0]++')
  ((${#candidates[@]})) || die 10 "未找到 PHP 8.1 以上运行环境。"
  if ((${#candidates[@]} > 1)); then
    printf '检测到多个 PHP，无法安全猜测站点绑定版本：\n' >&2
    printf '  %s\n' "${candidates[@]}" >&2
    die 10 "请使用 --php 指定一次；宝塔站点配置正确时会自动识别，无需指定。"
  fi
  PHP_BIN="$(readlink -f -- "${candidates[0]}")"
}

discover_domain_and_vhost() {
  local conf candidate resolved roots=()
  SITE_VHOST_FILES=()
  [[ "$WEB_SERVER" != apache && -d /www/server/panel/vhost/nginx ]] && roots+=(/www/server/panel/vhost/nginx)
  [[ "$WEB_SERVER" != nginx && -d /www/server/panel/vhost/apache ]] && roots+=(/www/server/panel/vhost/apache)
  if ((${#roots[@]} == 0)); then
    [[ -z "$WEB_SERVER" ]] || die 21 "指定 Web 服务器的宝塔配置目录不存在：$WEB_SERVER"
    return 0
  fi
  while IFS= read -r -d '' conf; do
    vhost_references_site_root "$conf" || continue
    assert_unambiguous_vhost_scope "$conf"
    resolved="$(readlink -f -- "$conf" 2>/dev/null || true)"
    [[ -n "$resolved" ]] || die 21 "无法解析站点 vhost 配置：$conf"
    validate_fpm_mapping_config "$resolved"
    SITE_VHOST_FILES+=("$resolved")
    if [[ -z "$DOMAIN" ]]; then
      if [[ "$conf" == */nginx/* ]]; then
        candidate="$(awk '$1=="server_name" {for(i=2;i<=NF;i++){gsub(/;/,"",$i); if($i!="_" && $i!~ /^\*/){print $i; exit}}}' "$conf")"
      else
        candidate="$(awk 'tolower($1)=="servername" {gsub(/;/,"",$2); print $2; exit} tolower($1)=="serveralias" {for(i=2;i<=NF;i++){if($i!~ /^\*/){gsub(/;/,"",$i); print $i; exit}}}' "$conf")"
      fi
      [[ -n "$candidate" ]] && DOMAIN="$candidate"
    fi
  done < <(find "${roots[@]}" -maxdepth 1 -type f -name '*.conf' -print0 2>/dev/null)
  if ((${#SITE_VHOST_FILES[@]})); then
    mapfile -t SITE_VHOST_FILES < <(printf '%s\n' "${SITE_VHOST_FILES[@]}" | LC_ALL=C sort -u)
  elif [[ -n "$WEB_SERVER" ]]; then
    die 21 "指定 Web 服务器没有匹配本站点根目录的配置：$WEB_SERVER ($SITE_ROOT)"
  fi
}

discover_cli_ini_target() {
  local loaded scan baota_root baota_cli_ini

  # Baota uses a stable, version-local CLI ini. Resolve it without launching
  # configured PHP: loading XLoad merely to discover its own ini can trigger
  # third-party loader initialization repeatedly before the real health probe.
  if [[ "$PHP_BIN" =~ ^/www/server/php/[0-9]{2,3}/bin/php$ ]]; then
    baota_root="$(dirname "$(dirname "$PHP_BIN")")"
    baota_cli_ini="$baota_root/etc/php-cli.ini"
    if [[ -f "$baota_cli_ini" && ! -L "$baota_cli_ini" ]]; then
      CLI_CONFIG_TARGET="$baota_cli_ini"
      return 0
    fi
  fi

  # Generic layouts use one configured PHP process, not the previous two.
  run_timed_capture "$INI_DISCOVERY_TIMEOUT_SECONDS" "$PHP_BIN" --ini
  [[ "$RUN_RC" -eq 0 ]] || { timed_failure_text "CLI ini 定位"; die 20 "无法安全读取 CLI ini 配置。"; }
  loaded="$(printf '%s\n' "$RUN_STDOUT" | sed -n 's/^Loaded Configuration File:[[:space:]]*//p' | head -n1)"
  scan="$(printf '%s\n' "$RUN_STDOUT" | sed -n 's/^Scan for additional .ini files in:[[:space:]]*//p' | head -n1)"
  if [[ -n "$scan" && "$scan" != "(none)" && -d "$scan" ]]; then
    CLI_CONFIG_TARGET="$scan/99-vsphp-xload.ini"
  else
    [[ -n "$loaded" && -f "$loaded" ]] || die 20 "无法定位当前 PHP 的 php.ini。"
    CLI_CONFIG_TARGET="$loaded"
  fi
}

discover_running_fpm_config_args() {
  local proc_dir pid exe uid_line start arg index value title_config="" saw_fpm_config=0
  local masters=() cmdline=() discovered=()
  FPM_CONFIG_ARGS=(); FPM_MASTER_IDENTITY=""
  for proc_dir in /proc/[0-9]*; do
    [[ -d "$proc_dir" ]] || continue
    pid="${proc_dir#/proc/}"
    exe="$(readlink -f -- "$proc_dir/exe" 2>/dev/null || true)"
    [[ "$exe" == "$FPM_BIN" ]] || continue
    uid_line="$(awk '/^Uid:/ {print $2; exit}' "$proc_dir/status" 2>/dev/null || true)"
    [[ "$uid_line" == "0" ]] || continue
    start="$(proc_start_time "$pid" 2>/dev/null || true)"
    [[ "$start" =~ ^[0-9]+$ ]] && masters+=("$pid:$start")
  done
  ((${#masters[@]} == 1)) || die 22 "无法唯一识别运行中的 root PHP-FPM master。"
  FPM_MASTER_IDENTITY="${masters[0]}"; pid="${FPM_MASTER_IDENTITY%%:*}"
  while IFS= read -r -d '' arg; do cmdline+=("$arg"); done <"/proc/$pid/cmdline"
  ((${#cmdline[@]} >= 1)) || die 22 "无法读取运行中 PHP-FPM master 的启动参数。"
  if [[ "${cmdline[0]}" =~ ^php-fpm:\ master\ process\ \((/[^\)]*)\)$ ]]; then
    title_config="${BASH_REMATCH[1]}"
    [[ "$title_config" != *'..'* ]] || die 22 "PHP-FPM master 进程标题中的配置路径不安全。"
    validate_fpm_mapping_config "$title_config"
  fi
  index=1
  while (( index < ${#cmdline[@]} )); do
    arg="${cmdline[$index]}"
    case "$arg" in
      -y|-p|-c|--fpm-config|--prefix|--php-ini)
        (( index + 1 < ${#cmdline[@]} )) || die 22 "PHP-FPM master 启动参数不完整：$arg"
        value="${cmdline[$((index + 1))]}"
        [[ "$value" == /* && "$value" != *'..'* ]] || die 22 "PHP-FPM master 配置参数路径不安全：$arg"
        discovered+=("$arg" "$value")
        [[ "$arg" == -y || "$arg" == --fpm-config ]] && saw_fpm_config=1
        index=$((index + 2)); continue
        ;;
      --fpm-config=*|--prefix=*|--php-ini=*)
        value="${arg#*=}"
        [[ "$value" == /* && "$value" != *'..'* ]] || die 22 "PHP-FPM master 配置参数路径不安全。"
        discovered+=("$arg")
        [[ "$arg" == --fpm-config=* ]] && saw_fpm_config=1
        ;;
      -n)
        discovered+=("$arg")
        ;;
      -d|--define)
        (( index + 1 < ${#cmdline[@]} )) || die 22 "PHP-FPM master 定义参数不完整：$arg"
        value="${cmdline[$((index + 1))]}"
        [[ -n "$value" && ${#value} -le 4096 && "$value" != *$'\n'* && "$value" != *$'\r'* ]] ||
          die 22 "PHP-FPM master 定义参数不安全：$arg"
        discovered+=("$arg" "$value"); index=$((index + 2)); continue
        ;;
      -d?*|--define=*)
        value="${arg#-d}"; [[ "$arg" == --define=* ]] && value="${arg#*=}"
        [[ -n "$value" && ${#value} -le 4096 && "$value" != *$'\n'* && "$value" != *$'\r'* ]] ||
          die 22 "PHP-FPM master 定义参数不安全。"
        discovered+=("$arg")
        ;;
    esac
    index=$((index + 1))
  done
  if [[ "$saw_fpm_config" -eq 0 && -n "$title_config" ]]; then discovered=(-y "$title_config" ${discovered[@]+"${discovered[@]}"}); fi
  FPM_CONFIG_ARGS=(${discovered[@]+"${discovered[@]}"})
  validate_fpm_config_args_vector || die 22 "PHP-FPM master 的配置参数无法安全复现。"
}

validate_fpm_config_args_vector() {
  local index=0 arg value
  (( ${#FPM_CONFIG_ARGS[@]} <= 64 )) || return 1
  while (( index < ${#FPM_CONFIG_ARGS[@]} )); do
    arg="${FPM_CONFIG_ARGS[$index]}"
    case "$arg" in
      -n) index=$((index + 1)) ;;
      -y|--fpm-config|-p|--prefix|-c|--php-ini)
        (( index + 1 < ${#FPM_CONFIG_ARGS[@]} )) || return 1
        value="${FPM_CONFIG_ARGS[$((index + 1))]}"
        [[ "$value" == /* && "$value" != *'..'* && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || return 1
        if [[ "$arg" == -y || "$arg" == --fpm-config ]]; then validate_fpm_mapping_config "$value"; fi
        index=$((index + 2))
        ;;
      --fpm-config=*|--prefix=*|--php-ini=*)
        value="${arg#*=}"
        [[ "$value" == /* && "$value" != *'..'* && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || return 1
        if [[ "$arg" == --fpm-config=* ]]; then validate_fpm_mapping_config "$value"; fi
        index=$((index + 1))
        ;;
      -d|--define)
        (( index + 1 < ${#FPM_CONFIG_ARGS[@]} )) || return 1
        value="${FPM_CONFIG_ARGS[$((index + 1))]}"
        [[ -n "$value" && ${#value} -le 4096 && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || return 1
        index=$((index + 2))
        ;;
      -d?*|--define=*)
        value="${arg#-d}"; [[ "$arg" == --define=* ]] && value="${arg#*=}"
        [[ -n "$value" && ${#value} -le 4096 && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || return 1
        index=$((index + 1))
        ;;
      *) return 1 ;;
    esac
  done
}

write_fpm_config_args_file() {
  local target="$1" arg
  validate_fpm_config_args_vector || die 24 "PHP-FPM 配置参数无法安全持久化。"
  {
    printf 'V1\n%s\n' "${#FPM_CONFIG_ARGS[@]}"
    for arg in ${FPM_CONFIG_ARGS[@]+"${FPM_CONFIG_ARGS[@]}"}; do printf '%s\n' "$arg"; done
  } >"$target" || die 24 "无法持久化 PHP-FPM 配置参数。"
  chmod 0600 -- "$target" || die 24 "无法收紧 PHP-FPM 配置参数文件权限。"
  sync_path "$target" || die 24 "无法同步 PHP-FPM 配置参数文件。"
}

load_fpm_config_args_file() {
  local target="$1" count mode links
  local lines=()
  secure_transaction_node "$target" file
  mode="$(stat -c '%a' -- "$target")"; links="$(stat -c '%h' -- "$target")"
  [[ "$mode" == "600" && "$links" == "1" ]] || die 24 "PHP-FPM 配置参数文件权限或硬链接数异常。"
  mapfile -t lines <"$target"
  ((${#lines[@]} >= 2)) && [[ "${lines[0]}" == V1 && "${lines[1]}" =~ ^[0-9]+$ ]] ||
    die 24 "PHP-FPM 配置参数文件格式异常。"
  count="${lines[1]}"
  (( count == ${#lines[@]} - 2 && count <= 64 )) || die 24 "PHP-FPM 配置参数数量异常。"
  FPM_CONFIG_ARGS=("${lines[@]:2}")
  validate_fpm_config_args_vector || die 24 "PHP-FPM 配置参数文件包含不安全参数。"
}

restore_fpm_config_args_for_transaction() {
  local dir="$1" args_required="${2:-0}"
  [[ "$args_required" =~ ^[01]$ ]] || die 24 "PHP-FPM 配置参数持久化策略无效。"
  if [[ -e "$dir/fpm-config.args" || -L "$dir/fpm-config.args" ]]; then
    [[ -f "$dir/fpm-config.args" && ! -L "$dir/fpm-config.args" ]] ||
      die 24 "PHP-FPM 配置参数记录不是安全普通文件。"
    load_fpm_config_args_file "$dir/fpm-config.args"
    return 0
  fi
  [[ "$args_required" == "0" ]] ||
    die 24 "当前格式事务缺少 PHP-FPM 配置参数记录，已拒绝从现场重新猜测。"
  warn "旧事务未持久化 PHP-FPM 配置参数，将仅从当前同一 master 精确恢复。"
  discover_running_fpm_config_args
}

discover_fpm() {
  local code="${PHP_MAJOR}${PHP_MINOR}" candidate
  candidate="$(dirname "$(dirname "$PHP_BIN")")/sbin/php-fpm"
  [[ -x "$candidate" ]] && FPM_BIN="$candidate"
  if [[ -z "$FPM_BIN" ]]; then
    for candidate in "$(dirname "$PHP_BIN")/php-fpm" "/usr/sbin/php-fpm${PHP_MAJOR}.${PHP_MINOR}" /usr/sbin/php-fpm; do
      [[ -x "$candidate" ]] && { FPM_BIN="$candidate"; break; }
    done
  fi
  [[ -n "$FPM_BIN" ]] || die 21 "找不到与 $PHP_BIN 对应的 php-fpm。"
  FPM_BIN="$(readlink -f -- "$FPM_BIN")"

  if [[ -x "/etc/init.d/php-fpm-$code" ]]; then
    SERVICE_KIND="init"
    SERVICE_VALUE="/etc/init.d/php-fpm-$code"
    discover_running_fpm_config_args
    return
  fi
  if command -v systemctl >/dev/null 2>&1; then
    for candidate in "php${PHP_MAJOR}.${PHP_MINOR}-fpm.service" "php${code}-php-fpm.service" php-fpm.service; do
      run_timed_capture 10 systemctl show -p ExecStart --value "$candidate"
      if [[ "$RUN_RC" -eq 0 ]] && printf '%s\n' "$RUN_STDOUT" | grep -Fq -- "$FPM_BIN"; then
        SERVICE_KIND="systemd"; SERVICE_VALUE="$candidate"; discover_running_fpm_config_args; return
      fi
    done
  fi
  die 22 "找不到与 PHP ${PHP_MAJOR}.${PHP_MINOR} 精确对应的 FPM 服务，已停止，未重启其他 PHP。"
}

discover_fpm_ini_target() {
  local ini_info loaded scan baota_root baota_fpm baota_ini
  if [[ "$PHP_BIN" =~ ^/www/server/php/[0-9]{2,3}/bin/php$ ]]; then
    baota_root="$(dirname "$(dirname "$PHP_BIN")")"
    baota_fpm="$baota_root/sbin/php-fpm"
    baota_ini="$baota_root/etc/php.ini"
    if [[ "$(readlink -f -- "$FPM_BIN" 2>/dev/null || true)" == "$(readlink -f -- "$baota_fpm" 2>/dev/null || true)" ]]; then
      [[ -f "$baota_ini" && ! -L "$baota_ini" ]] || die 21 "宝塔 PHP-FPM 配置不存在或不安全：$baota_ini"
      FPM_CONFIG_TARGET="$baota_ini"
      return 0
    fi
  fi

  run_timed_capture "$INI_DISCOVERY_TIMEOUT_SECONDS" "$FPM_BIN" -i
  [[ "$RUN_RC" -eq 0 ]] || { timed_failure_text "PHP-FPM php.ini 定位"; die 21 "无法安全读取 PHP-FPM 配置路径。"; }
  ini_info="$RUN_STDOUT"
  loaded="$(printf '%s\n' "$ini_info" | sed -n 's/^Loaded Configuration File =>[[:space:]]*//p' | head -n1)"
  scan="$(printf '%s\n' "$ini_info" | sed -n 's/^Scan this dir for additional .ini files =>[[:space:]]*//p' | head -n1)"
  if [[ -n "$scan" && "$scan" != "(none)" && -d "$scan" ]]; then
    FPM_CONFIG_TARGET="$scan/99-vsphp-xload.ini"
  elif [[ -n "$loaded" && "$loaded" != "(none)" && -f "$loaded" ]]; then
    FPM_CONFIG_TARGET="$loaded"
  else
    die 21 "PHP-FPM 未返回可验证的 php.ini 路径。"
  fi
}

restart_fpm() {
  case "$SERVICE_KIND" in
    init) run_timed_capture "$FPM_RESTART_TIMEOUT_SECONDS" "$SERVICE_VALUE" restart ;;
    systemd) run_timed_capture "$FPM_RESTART_TIMEOUT_SECONDS" systemctl restart "$SERVICE_VALUE" ;;
    *) RUN_RC=1; RUN_STDOUT=""; RUN_STDERR="未知服务类型" ;;
  esac
  if [[ "$RUN_RC" -eq 0 ]]; then
    FPM_LISTEN_DISCOVERED=0; FPM_LISTEN_ENDPOINTS=(); SITE_FPM_ENDPOINTS=()
    return 0
  fi
  return 1
}

fpm_is_active() {
  case "$SERVICE_KIND" in
    init) run_timed_capture "$FPM_STATUS_TIMEOUT_SECONDS" "$SERVICE_VALUE" status ;;
    systemd) run_timed_capture "$FPM_STATUS_TIMEOUT_SECONDS" systemctl is-active --quiet "$SERVICE_VALUE" ;;
    *) RUN_RC=1; RUN_STDOUT=""; RUN_STDERR="未知服务类型" ;;
  esac
  [[ "$RUN_RC" -eq 0 ]]
}

fpm_config_test() {
  validate_fpm_config_args_vector || { RUN_RC=1; RUN_STDOUT=""; RUN_STDERR="PHP-FPM 配置参数不安全或不完整"; RUN_ELAPSED_MS=0; return 1; }
  run_timed_capture "$FPM_CONFIG_TEST_TIMEOUT_SECONDS" "$FPM_BIN" ${FPM_CONFIG_ARGS[@]+"${FPM_CONFIG_ARGS[@]}"} -t
  [[ "$RUN_RC" -eq 0 ]]
}

validate_managed_markers() {
  local target="$1" begin_count end_count begin_line end_line
  [[ -e "$target" ]] || return 0
  [[ -f "$target" && ! -L "$target" ]] || die 20 "PHP 配置不是普通文件或是符号链接：$target"
  begin_count="$(grep -Fxc -- "$BEGIN_MARKER" "$target" 2>/dev/null || true)"
  end_count="$(grep -Fxc -- "$END_MARKER" "$target" 2>/dev/null || true)"
  if [[ "$begin_count" == "0" && "$end_count" == "0" ]]; then return 0; fi
  [[ "$begin_count" == "1" && "$end_count" == "1" ]] ||
    die 20 "PHP 配置中的 VSPHP 管理标记残缺或重复，已停止且未修改：$target"
  begin_line="$(grep -Fn -- "$BEGIN_MARKER" "$target" | cut -d: -f1)"
  end_line="$(grep -Fn -- "$END_MARKER" "$target" | cut -d: -f1)"
  [[ "$begin_line" -lt "$end_line" ]] ||
    die 20 "PHP 配置中的 VSPHP 管理标记顺序错误，已停止且未修改：$target"
}

has_unmanaged_xload_directive() {
  local target="$1"
  [[ -f "$target" ]] || return 1
  awk -v begin="$BEGIN_MARKER" -v end="$END_MARKER" '
    $0==begin {managed=1; next}
    $0==end {managed=0; next}
    !managed && tolower($0) ~ /^[[:space:]]*(zend_)?extension[[:space:]]*=.*xload/ {found=1}
    END {exit found ? 0 : 1}
  ' "$target"
}

config_references_loader() {
  local target="$1" loader="$2"
  [[ -f "$target" ]] || return 1
  awk -v loader="$loader" '
    /^[[:space:]]*[;#]/ { next }
    {
      line=$0
      if (line !~ /^[[:space:]]*(zend_)?extension[[:space:]]*=/) next
      sub(/^[[:space:]]*(zend_)?extension[[:space:]]*=[[:space:]]*/, "", line)
      sub(/[[:space:]]*[;#].*$/, "", line)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
      if (line == loader || line == "\"" loader "\"" || line == "\047" loader "\047") found=1
    }
    END { exit found ? 0 : 1 }
  ' "$target"
}

managed_config_references_loader() {
  local target="$1" loader="$2"
  [[ -f "$target" ]] || return 1
  awk -v begin="$BEGIN_MARKER" -v end="$END_MARKER" -v loader="$loader" '
    $0==begin { managed=1; next }
    $0==end { managed=0; next }
    managed && $0 == "extension=" loader { found=1 }
    END { exit found ? 0 : 1 }
  ' "$target"
}

plan_loader_actions() {
  LOADER_NEEDS_INSTALL=0
  LOADER_CHANGED=0
  FPM_RESTART_REQUIRED=0
  if [[ "$LOADER_CONTENT_MATCH" -eq 0 ]] &&
     [[ "$CLI_NEEDS_CONFIG" -eq 1 || "$FPM_NEEDS_CONFIG" -eq 1 || "$CLI_MANAGED_TARGET" -eq 1 || "$FPM_MANAGED_TARGET" -eq 1 ]]; then
    LOADER_NEEDS_INSTALL=1
  fi
  LOADER_CHANGED="$LOADER_NEEDS_INSTALL"
  # A loaded extension may come from another parsed ini in the same FPM scan
  # directory. When Loader bytes change, refresh every non-missing FPM runtime
  # even if the exact directive was outside our selected config target.
  if [[ "$FPM_NEEDS_CONFIG" -eq 1 || ( "$LOADER_CHANGED" -eq 1 && "$FPM_STATE" != "MISSING" ) ]]; then
    FPM_RESTART_REQUIRED=1
  fi
}

build_managed_config_image() {
  local target="$1" output="$2" tmp content_tmp="" mode owner group before_security_meta target_security_meta links
  [[ ! -e "$output" && ! -L "$output" ]] || die 20 "配置目标镜像路径已存在：$output"
  tmp="$(mktemp "${target}.vsphp.XXXXXX")"
  CONFIG_TMP="$tmp"
  if [[ -f "$target" ]]; then
    links="$(stat -c '%h' -- "$target")"
    [[ "$links" == "1" ]] || { rm -f -- "$tmp"; die 20 "PHP 配置硬链接数异常，已停止以免影响其他文件：$target"; }
    before_security_meta="$(security_meta_or_absent "$target")"
    cp -a -- "$target" "$tmp" || { rm -f -- "$tmp"; die 20 "无法完整复制 PHP 配置元数据：$target"; }
    [[ "$(security_meta_or_absent "$tmp")" == "$before_security_meta" ]] || { rm -f -- "$tmp"; die 20 "PHP 配置复制期间发生变化或元数据未完整保留：$target"; }
    validate_managed_markers "$tmp"
    content_tmp="$(mktemp "${target}.vsphp-content.XXXXXX")"
    awk -v begin="$BEGIN_MARKER" -v end="$END_MARKER" '
      $0==begin {skip=1; next}
      $0==end {skip=0; next}
      !skip {lines[++count]=$0}
      END {
        while (count > 0 && lines[count] ~ /^[[:space:]]*$/) count--
        for (i=1; i<=count; i++) print lines[i]
      }
    ' "$tmp" >"$content_tmp"
    cat -- "$content_tmp" >"$tmp"
    rm -f -- "$content_tmp"
    content_tmp=""
    mode="$(stat -c '%a' "$tmp")"
    owner="$(stat -c '%u' "$tmp")"
    group="$(stat -c '%g' "$tmp")"
  else
    before_security_meta="ABSENT"
    validate_managed_markers "$target"
    : >"$tmp"; mode=644; owner=0; group=0
  fi
  {
    [[ ! -s "$tmp" ]] || printf '\n'
    printf '%s\n' "$BEGIN_MARKER"
    printf 'extension=%s\n' "$LOADER_TARGET"
    printf '%s\n' "$END_MARKER"
  } >>"$tmp"
  if [[ "$before_security_meta" == "ABSENT" ]]; then
    chown "$owner:$group" "$tmp"
    chmod "$mode" "$tmp"
  else
    [[ "$(security_meta_or_absent "$tmp")" == "$before_security_meta" ]] || {
      rm -f -- "$tmp"
      die 20 "PHP 配置的 ACL/xattr/SELinux 元数据无法完整保留：$target"
    }
  fi
  target_security_meta="$(security_meta_or_absent "$tmp")"
  cp -a -- "$tmp" "$output" || { rm -f -- "$tmp"; die 20 "无法持久保存 PHP 配置目标镜像：$target"; }
  rm -f -- "$tmp"
  CONFIG_TMP=""
  [[ "$(security_meta_or_absent "$output")" == "$target_security_meta" ]] ||
    die 20 "PHP 配置目标镜像的 ACL/xattr/SELinux 元数据校验失败：$target"
}

write_managed_config() {
  local target="$1" image_dir image expected_security_meta
  image_dir="$(mktemp -d "$STATE_ROOT/staging/config-image.XXXXXX")"
  chmod 0700 "$image_dir"
  image="$image_dir/value"
  build_managed_config_image "$target" "$image"
  expected_security_meta="$(security_meta_or_absent "$image")"
  atomic_replace_file "$image" "$target" || {
    rm -rf -- "$image_dir" 2>/dev/null || true
    die 20 "PHP 配置原子替换失败：$target"
  }
  rm -rf -- "$image_dir" 2>/dev/null || true
  [[ "$(security_meta_or_absent "$target")" == "$expected_security_meta" ]] ||
    die 20 "PHP 配置原子替换后的 ACL/xattr/SELinux 元数据校验失败：$target"
}

atomic_replace_file() {
  local source="$1" target="$2" parent tempdir staged
  [[ -f "$source" && ! -L "$source" ]] || return 1
  parent="$(dirname -- "$target")"
  [[ -d "$parent" ]] || return 1
  tempdir="$(mktemp -d "$parent/.vsphp-restore.XXXXXX")" || return 1
  chmod 0700 "$tempdir" || { rm -rf -- "$tempdir" 2>/dev/null || true; return 1; }
  staged="$tempdir/value"
  if ! cp -a -- "$source" "$staged"; then
    rm -rf -- "$tempdir" 2>/dev/null || true
    return 1
  fi
  if ! mv -f -- "$staged" "$target"; then
    rm -rf -- "$tempdir" 2>/dev/null || true
    return 1
  fi
  if ! sync_path "$target" || ! sync_path "$parent"; then
    rm -rf -- "$tempdir" 2>/dev/null || true
    return 1
  fi
  rmdir -- "$tempdir" 2>/dev/null || rm -rf -- "$tempdir" 2>/dev/null || true
}

restore_expected_state() {
  local target="$1" existed="$2" source="$3"
  if [[ "$existed" == "1" ]]; then
    atomic_replace_file "$source" "$target"
  else
    rm -f -- "$target" || return 1
    sync_path "$(dirname -- "$target")"
  fi
}

restore_snapshot_state() {
  local target="$1" snapshot="$2"
  if [[ -f "$snapshot" && ! -L "$snapshot" ]]; then
    atomic_replace_file "$snapshot" "$target"
  elif [[ -f "${snapshot}.ABSENT" && ! -L "${snapshot}.ABSENT" ]]; then
    rm -f -- "$target" || return 1
    sync_path "$(dirname -- "$target")"
  else
    return 1
  fi
}

initialize_sync_mode() {
  local help_text
  [[ "$SYNC_FILE_SUPPORTED" -eq -1 ]] || return 0
  SYNC_PROBE_TMP="$(mktemp /tmp/vsphp-sync-probe.XXXXXX)" || return 1
  chmod 0600 "$SYNC_PROBE_TMP" || return 1
  help_text="$(LC_ALL=C sync --help 2>&1 || true)"
  if printf '%s\n' "$help_text" | grep -Fq -- '-f, --file-system'; then
    sync -f -- "$SYNC_PROBE_TMP" >/dev/null 2>&1 || return 1
    SYNC_FILE_SUPPORTED=1
  else
    sync >/dev/null 2>&1 || return 1
    SYNC_FILE_SUPPORTED=0
  fi
  rm -f -- "$SYNC_PROBE_TMP" || return 1
  SYNC_PROBE_TMP=""
}

sync_path() {
  local path="$1"
  [[ "$SYNC_FILE_SUPPORTED" -ne -1 ]] || return 1
  if [[ "$SYNC_FILE_SUPPORTED" -eq 1 ]]; then
    sync -f -- "$path" >/dev/null 2>&1
    return $?
  fi
  if [[ "$SYNC_FILE_SUPPORTED" -eq 0 ]]; then
    sync >/dev/null 2>&1
    return $?
  fi
  return 1
}

write_tx_phase() {
  local dir="$1" phase="$2" tmp
  case "$phase" in
    PREPARED|MUTATING|RECOVERING|COMMITTED|ROLLBACK_PREPARED|ROLLING_BACK|ROLLBACK_RECOVERING|ROLLED_BACK|RECOVERED_NOOP|RECOVERED_ROLLBACK|CONFLICT) ;;
    *) die 24 "拒绝写入未知事务阶段：$phase" ;;
  esac
  [[ -d "$dir" && ! -L "$dir" ]] || die 24 "事务阶段目录不安全：$dir"
  if [[ -e "$dir/phase" || -L "$dir/phase" ]]; then
    [[ -f "$dir/phase" && ! -L "$dir/phase" ]] || die 24 "事务阶段目标不是安全普通文件：$dir/phase"
  fi
  tmp="$(mktemp "$dir/.phase.XXXXXX")" || die 24 "无法创建事务阶段临时文件：$dir"
  printf 'phase=%s\n' "$phase" >"$tmp" || { rm -f -- "$tmp"; die 24 "无法写入事务阶段临时文件：$dir"; }
  chmod 0600 "$tmp" || { rm -f -- "$tmp"; die 24 "无法保护事务阶段临时文件：$dir"; }
  sync_path "$tmp" || { rm -f -- "$tmp"; die 24 "事务阶段无法同步到磁盘：$dir"; }
  mv -f -- "$tmp" "$dir/phase" || { rm -f -- "$tmp"; die 24 "事务阶段原子替换失败：$dir"; }
  secure_transaction_node "$dir/phase" file
  sync_path "$dir/phase" || die 24 "事务阶段文件同步失败：$dir"
  sync_path "$dir" || die 24 "事务目录同步失败：$dir"
}

read_tx_phase() {
  local dir="$1" line lines
  TX_PHASE=""
  [[ -f "$dir/phase" && ! -L "$dir/phase" ]] || return 1
  lines="$(wc -l <"$dir/phase" | tr -d ' ')"
  [[ "$lines" == "1" && "$(stat -c '%s' -- "$dir/phase")" -le 64 ]] || die 24 "事务阶段文件格式异常：$dir/phase"
  IFS= read -r line <"$dir/phase"
  [[ "$line" == phase=* ]] || die 24 "事务阶段文件缺少 phase 字段：$dir/phase"
  TX_PHASE="${line#phase=}"
}

validate_recovery_hash() {
  local label="$1" value="$2"
  [[ "$value" == ABSENT || "$value" =~ ^[a-f0-9]{64}$ ]] || die 24 "$label 哈希格式无效。"
}

validate_recovery_security_meta() {
  local label="$1" value="$2"
  [[ "$value" == ABSENT || "$value" =~ ^[a-f0-9]{64}$ ]] || die 24 "$label 安全元数据格式无效。"
}

validate_snapshot_against_baseline() {
  local label="$1" snapshot="$2" existed="$3" before_sha="$4" before_meta="$5"
  if [[ "$existed" == "1" ]]; then
    [[ "$before_sha" != ABSENT && "$before_meta" != ABSENT ]] || die 24 "$label 的存在标记与基线不一致。"
    [[ -f "$snapshot" && ! -L "$snapshot" ]] || die 24 "$label 原始快照缺失或不安全：$snapshot"
    [[ "$(hash_or_absent "$snapshot")" == "$before_sha" ]] || die 24 "$label 原始快照内容与基线不一致。"
    [[ "$(security_meta_or_absent "$snapshot")" == "$before_meta" ]] || die 24 "$label 原始快照安全元数据与基线不一致。"
  else
    [[ "$before_sha" == ABSENT && "$before_meta" == ABSENT ]] || die 24 "$label 的缺失标记与基线不一致。"
    [[ ! -e "$snapshot" && ! -L "$snapshot" ]] || die 24 "$label 标记为不存在但仍带原始快照。"
  fi
}

validate_recovery_target_invariants() {
  local label="$1" will_change="$2" target_sha="$3" target_meta="$4"
  if [[ "$will_change" == "1" ]]; then
    [[ "$target_sha" != ABSENT && "$target_meta" != ABSENT ]] || die 24 "$label 需要变更但目标镜像不完整。"
  fi
}

find_loader_existing_ancestor() {
  local loader_target="$1" current parent resolved
  resolved="$(readlink -m -- "$loader_target")" || return 1
  [[ "$resolved" == "$loader_target" ]] || return 1
  current="$(dirname -- "$loader_target")"
  while [[ ! -e "$current" && ! -L "$current" ]]; do
    parent="$(dirname -- "$current")"
    [[ "$parent" != "$current" ]] || return 1
    current="$parent"
  done
  [[ -d "$current" && ! -L "$current" ]] || return 1
  case "$current" in /opt|/opt/*) ;; *) return 1 ;; esac
  printf '%s\n' "$current"
}

validate_loader_existing_ancestor() {
  local loader_target="$1" ancestor="$2" parent current resolved uid mode
  parent="$(dirname -- "$loader_target")"
  resolved="$(readlink -m -- "$loader_target")" || return 1
  [[ "$resolved" == "$loader_target" ]] || return 1
  [[ "$ancestor" == /opt || "$ancestor" == /opt/* ]] || return 1
  [[ "$parent" == "$ancestor" || "$parent" == "$ancestor/"* ]] || return 1
  current="$ancestor"
  while :; do
    [[ -d "$current" && ! -L "$current" ]] || return 1
    uid="$(stat -c '%u' -- "$current")" || return 1
    mode="$(stat -c '%a' -- "$current")" || return 1
    [[ "$uid" == "0" ]] && (( (8#$mode & 022) == 0 )) || return 1
    [[ "$current" == /opt ]] && break
    current="$(dirname -- "$current")"
    [[ "$current" == /opt || "$current" == /opt/* ]] || return 1
  done
}

loader_missing_chain_is_absent() {
  local loader_target="$1" ancestor="$2" current
  validate_loader_existing_ancestor "$loader_target" "$ancestor" || return 1
  current="$(dirname -- "$loader_target")"
  while [[ "$current" != "$ancestor" ]]; do
    [[ ! -e "$current" && ! -L "$current" ]] || return 1
    current="$(dirname -- "$current")"
  done
}

create_loader_parent_tree() {
  local loader_target="$1" ancestor="$2" allow_existing="${3:-0}" current parent i j uid mode cleanup_failed=0 dirs=() created=()
  validate_loader_existing_ancestor "$loader_target" "$ancestor" || return 1
  current="$(dirname -- "$loader_target")"
  while [[ "$current" != "$ancestor" ]]; do
    dirs=("$current" ${dirs[@]+"${dirs[@]}"})
    current="$(dirname -- "$current")"
  done
  for ((i=0; i<${#dirs[@]}; i++)); do
    current="${dirs[$i]}"
    if [[ -e "$current" || -L "$current" ]]; then
      if [[ "$allow_existing" != "1" || ! -d "$current" || -L "$current" ]]; then
        for ((j=${#created[@]}-1; j>=0; j--)); do rmdir -- "${created[$j]}" 2>/dev/null || cleanup_failed=1; done
        [[ "$cleanup_failed" -eq 0 ]] && return 1 || return 2
      fi
      if ! uid="$(stat -c '%u' -- "$current")" || ! mode="$(stat -c '%a' -- "$current")" || [[ "$uid" != "0" || "$mode" != "755" ]]; then
        for ((j=${#created[@]}-1; j>=0; j--)); do rmdir -- "${created[$j]}" 2>/dev/null || cleanup_failed=1; done
        [[ "$cleanup_failed" -eq 0 ]] && return 1 || return 2
      fi
      continue
    fi
    parent="$(dirname -- "$current")"
    if ! mkdir -m 0755 -- "$current"; then
      for ((j=${#created[@]}-1; j>=0; j--)); do rmdir -- "${created[$j]}" 2>/dev/null || cleanup_failed=1; done
      [[ "$cleanup_failed" -eq 0 ]] && return 1 || return 2
    fi
    created+=("$current")
    if ! chown root:root -- "$current" || ! sync_path "$parent"; then
      for ((j=${#created[@]}-1; j>=0; j--)); do rmdir -- "${created[$j]}" 2>/dev/null || cleanup_failed=1; done
      [[ "$cleanup_failed" -eq 0 ]] && return 1 || return 2
    fi
  done
}

cleanup_created_loader_tree() {
  local loader_target="$1" ancestor="$2" current parent uid mode
  validate_loader_existing_ancestor "$loader_target" "$ancestor" || return 1
  current="$(dirname -- "$loader_target")"
  while [[ "$current" != "$ancestor" ]]; do
    parent="$(dirname -- "$current")"
    if [[ -e "$current" || -L "$current" ]]; then
      [[ -d "$current" && ! -L "$current" ]] || return 1
      uid="$(stat -c '%u' -- "$current")" || return 1
      mode="$(stat -c '%a' -- "$current")" || return 1
      [[ "$uid" == "0" && "$mode" == "755" ]] || return 1
      rmdir -- "$current" 2>/dev/null || return 1
      sync_path "$parent" || return 1
    fi
    current="$parent"
  done
}

cleanup_created_loader_parent() {
  local loader_target="$1" parent_existed="$2" ancestor="${3:-}" parent
  [[ "$parent_existed" == "0" ]] || return 0
  if [[ -n "$ancestor" ]]; then
    cleanup_created_loader_tree "$loader_target" "$ancestor"
    return $?
  fi
  parent="$(dirname -- "$loader_target")"
  [[ ! -e "$parent" && ! -L "$parent" ]] && return 0
  [[ -d "$parent" && ! -L "$parent" ]] || return 1
  rmdir -- "$parent" 2>/dev/null || return 1
  sync_path "$(dirname -- "$parent")"
}

classify_recovery_resource() {
  local target="$1" before_sha="$2" target_sha="$3" before_meta="$4" target_meta="$5"
  local current_sha current_meta identity_before identity_after
  if [[ -f "$target" && ! -L "$target" ]]; then
    identity_before="$(stat -c '%d:%i:%s:%y:%z:%h' -- "$target")" || { RECOVERY_CLASS="CONFLICT"; return 0; }
  elif [[ -e "$target" || -L "$target" ]]; then
    identity_before="UNSAFE"
  else
    identity_before="ABSENT"
  fi
  current_sha="$(hash_or_absent "$target")"
  current_meta="$(security_meta_or_absent "$target")"
  if [[ -f "$target" && ! -L "$target" ]]; then
    identity_after="$(stat -c '%d:%i:%s:%y:%z:%h' -- "$target")" || { RECOVERY_CLASS="CONFLICT"; return 0; }
  elif [[ -e "$target" || -L "$target" ]]; then
    identity_after="UNSAFE"
  else
    identity_after="ABSENT"
  fi
  if [[ "$identity_before" != "$identity_after" ]]; then
    RECOVERY_CLASS="CONFLICT"
    return 0
  fi
  if [[ "$current_sha" == "$before_sha" && "$current_meta" == "$before_meta" ]]; then
    RECOVERY_CLASS="BEFORE"
  elif [[ "$current_sha" == "$target_sha" && "$current_meta" == "$target_meta" ]]; then
    RECOVERY_CLASS="TARGET"
  else
    RECOVERY_CLASS="CONFLICT"
  fi
}

recover_incomplete_transaction() (
  local dir="$1" phase key value format_version=""
  local r_cli_target="" r_cli_existed="" r_cli_change="" r_cli_before_sha="" r_cli_target_sha="" r_cli_before_meta="" r_cli_target_meta=""
  local r_fpm_target="" r_fpm_existed="" r_fpm_change="" r_fpm_before_sha="" r_fpm_target_sha="" r_fpm_before_meta="" r_fpm_target_meta=""
  local r_loader_target="" r_loader_existed="" r_loader_parent_existed="" r_loader_existing_ancestor="" r_loader_change="" r_loader_before_sha="" r_loader_target_sha="" r_loader_before_meta="" r_loader_target_meta=""
  local r_fpm_bin="" r_service_kind="" r_service_value="" r_restart_required="" r_fpm_args_required="" target_count=0 saw_target=0 recovery_failed=0
  local cli_class="SKIP" fpm_class="SKIP" loader_class="SKIP" preimage_dir

  secure_transaction_node "$dir" dir
  secure_transaction_node "$dir/phase" file
  secure_transaction_node "$dir/recovery.env" file
  read_tx_phase "$dir" || die 24 "事务缺少阶段文件：$dir"
  phase="$TX_PHASE"
  [[ "$phase" == PREPARED || "$phase" == MUTATING || "$phase" == RECOVERING ]] ||
    die 24 "事务不处于可自动恢复阶段：$dir ($phase)"

  while IFS='=' read -r key value || [[ -n "$key$value" ]]; do
    case "$key" in
      FORMAT_VERSION) format_version="$value" ;;
      CLI_CONFIG_TARGET) r_cli_target="$value" ;;
      CLI_CONFIG_EXISTED) r_cli_existed="$value" ;;
      CLI_CONFIG_WILL_CHANGE) r_cli_change="$value" ;;
      CLI_CONFIG_BEFORE_SHA256) r_cli_before_sha="$value" ;;
      CLI_CONFIG_TARGET_SHA256) r_cli_target_sha="$value" ;;
      CLI_CONFIG_BEFORE_SECURITY_META) r_cli_before_meta="$value" ;;
      CLI_CONFIG_TARGET_SECURITY_META) r_cli_target_meta="$value" ;;
      FPM_CONFIG_TARGET) r_fpm_target="$value" ;;
      FPM_CONFIG_EXISTED) r_fpm_existed="$value" ;;
      FPM_CONFIG_WILL_CHANGE) r_fpm_change="$value" ;;
      FPM_CONFIG_BEFORE_SHA256) r_fpm_before_sha="$value" ;;
      FPM_CONFIG_TARGET_SHA256) r_fpm_target_sha="$value" ;;
      FPM_CONFIG_BEFORE_SECURITY_META) r_fpm_before_meta="$value" ;;
      FPM_CONFIG_TARGET_SECURITY_META) r_fpm_target_meta="$value" ;;
      LOADER_TARGET) r_loader_target="$value" ;;
      LOADER_EXISTED) r_loader_existed="$value" ;;
      LOADER_PARENT_EXISTED) r_loader_parent_existed="$value" ;;
      LOADER_EXISTING_ANCESTOR) r_loader_existing_ancestor="$value" ;;
      LOADER_WILL_CHANGE) r_loader_change="$value" ;;
      LOADER_BEFORE_SHA256) r_loader_before_sha="$value" ;;
      LOADER_TARGET_SHA256) r_loader_target_sha="$value" ;;
      LOADER_BEFORE_SECURITY_META) r_loader_before_meta="$value" ;;
      LOADER_TARGET_SECURITY_META) r_loader_target_meta="$value" ;;
      FPM_BIN) r_fpm_bin="$value" ;;
      SERVICE_KIND) r_service_kind="$value" ;;
      SERVICE_VALUE) r_service_value="$value" ;;
      FPM_RESTART_REQUIRED) r_restart_required="$value" ;;
      FPM_CONFIG_ARGS_REQUIRED) r_fpm_args_required="$value" ;;
      '') ;;
      *) die 24 "恢复清单包含未知字段：$key" ;;
    esac
  done <"$dir/recovery.env"

  [[ "$format_version" == "2" ]] || die 24 "恢复清单版本不受支持：$dir"
  [[ -n "$r_fpm_args_required" ]] || r_fpm_args_required=0
  for value in "$r_cli_existed" "$r_cli_change" "$r_fpm_existed" "$r_fpm_change" "$r_loader_existed" "$r_loader_parent_existed" "$r_loader_change" "$r_restart_required"; do
    [[ "$value" =~ ^[01]$ ]] || die 24 "恢复清单布尔值无效：$dir"
  done
  [[ "$r_fpm_args_required" =~ ^[01]$ ]] || die 24 "恢复清单的 PHP-FPM 参数策略无效：$dir"
  [[ -n "$r_cli_target" && -n "$r_fpm_target" && -n "$r_loader_target" && -n "$r_fpm_bin" && -n "$r_service_kind" && -n "$r_service_value" ]] ||
    die 24 "恢复清单字段不完整：$dir"
  for value in "$r_cli_before_sha" "$r_cli_target_sha" "$r_fpm_before_sha" "$r_fpm_target_sha" "$r_loader_before_sha" "$r_loader_target_sha"; do
    validate_recovery_hash "事务" "$value"
  done
  for value in "$r_cli_before_meta" "$r_cli_target_meta" "$r_fpm_before_meta" "$r_fpm_target_meta" "$r_loader_before_meta" "$r_loader_target_meta"; do
    validate_recovery_security_meta "事务" "$value"
  done
  validate_recovery_target_invariants "CLI 配置" "$r_cli_change" "$r_cli_target_sha" "$r_cli_target_meta"
  validate_recovery_target_invariants "FPM 配置" "$r_fpm_change" "$r_fpm_target_sha" "$r_fpm_target_meta"
  validate_recovery_target_invariants "Loader" "$r_loader_change" "$r_loader_target_sha" "$r_loader_target_meta"

  CLI_CONFIG_TARGET="$r_cli_target"; CLI_CONFIG_EXISTED="$r_cli_existed"
  FPM_CONFIG_TARGET="$r_fpm_target"; FPM_CONFIG_EXISTED="$r_fpm_existed"
  LOADER_TARGET="$r_loader_target"; LOADER_EXISTED="$r_loader_existed"
  FPM_BIN="$r_fpm_bin"; SERVICE_KIND="$r_service_kind"; SERVICE_VALUE="$r_service_value"
  validate_saved_runtime_targets
  restore_fpm_config_args_for_transaction "$dir" "$r_fpm_args_required"
  if [[ -n "$r_loader_existing_ancestor" ]]; then
    validate_loader_existing_ancestor "$r_loader_target" "$r_loader_existing_ancestor" || die 24 "恢复清单中的 Loader 既存祖先目录无效：$dir"
  fi
  [[ "$r_cli_target" != "$r_fpm_target" || "$r_fpm_change" == "0" ]] ||
    die 24 "同一 PHP 配置路径在恢复清单中被登记为重复写入：$dir"

  if [[ "$r_cli_change" == "1" ]]; then
    target_count=$((target_count + 1)); secure_transaction_node "$dir/cli-config.target" file
    [[ "$(hash_or_absent "$dir/cli-config.target")" == "$r_cli_target_sha" ]] || die 24 "CLI 配置目标镜像哈希不符：$dir"
    [[ "$(security_meta_or_absent "$dir/cli-config.target")" == "$r_cli_target_meta" ]] || die 24 "CLI 配置目标镜像元数据不符：$dir"
    [[ "$r_cli_existed" == "0" ]] || secure_transaction_node "$dir/cli-config.original" file
    validate_snapshot_against_baseline "CLI 配置" "$dir/cli-config.original" "$r_cli_existed" "$r_cli_before_sha" "$r_cli_before_meta"
    classify_recovery_resource "$r_cli_target" "$r_cli_before_sha" "$r_cli_target_sha" "$r_cli_before_meta" "$r_cli_target_meta"; cli_class="$RECOVERY_CLASS"
  fi
  if [[ "$r_fpm_change" == "1" ]]; then
    target_count=$((target_count + 1)); secure_transaction_node "$dir/fpm-config.target" file
    [[ "$(hash_or_absent "$dir/fpm-config.target")" == "$r_fpm_target_sha" ]] || die 24 "FPM 配置目标镜像哈希不符：$dir"
    [[ "$(security_meta_or_absent "$dir/fpm-config.target")" == "$r_fpm_target_meta" ]] || die 24 "FPM 配置目标镜像元数据不符：$dir"
    [[ "$r_fpm_existed" == "0" ]] || secure_transaction_node "$dir/fpm-config.original" file
    validate_snapshot_against_baseline "FPM 配置" "$dir/fpm-config.original" "$r_fpm_existed" "$r_fpm_before_sha" "$r_fpm_before_meta"
    classify_recovery_resource "$r_fpm_target" "$r_fpm_before_sha" "$r_fpm_target_sha" "$r_fpm_before_meta" "$r_fpm_target_meta"; fpm_class="$RECOVERY_CLASS"
  fi
  if [[ "$r_loader_change" == "1" ]]; then
    target_count=$((target_count + 1)); secure_transaction_node "$dir/loader.target" file
    [[ "$(hash_or_absent "$dir/loader.target")" == "$r_loader_target_sha" ]] || die 24 "Loader 目标镜像哈希不符：$dir"
    [[ "$(security_meta_or_absent "$dir/loader.target")" == "$r_loader_target_meta" ]] || die 24 "Loader 目标镜像元数据不符：$dir"
    [[ "$r_loader_existed" == "0" ]] || secure_transaction_node "$dir/loader.original" file
    validate_snapshot_against_baseline "Loader" "$dir/loader.original" "$r_loader_existed" "$r_loader_before_sha" "$r_loader_before_meta"
    classify_recovery_resource "$r_loader_target" "$r_loader_before_sha" "$r_loader_target_sha" "$r_loader_before_meta" "$r_loader_target_meta"; loader_class="$RECOVERY_CLASS"
  fi
  (( target_count > 0 )) || die 24 "恢复清单没有任何待变更对象：$dir"
  if [[ "$cli_class" == CONFLICT || "$fpm_class" == CONFLICT || "$loader_class" == CONFLICT ]]; then
    write_tx_phase "$dir" CONFLICT
    die 24 "检测到未完成事务之外的文件改动，已停止自动恢复且未覆盖：$dir"
  fi
  [[ "$cli_class" != TARGET && "$fpm_class" != TARGET && "$loader_class" != TARGET ]] || saw_target=1

  if [[ "$phase" == PREPARED ]]; then
    [[ "$saw_target" -eq 0 ]] || { write_tx_phase "$dir" CONFLICT; die 24 "PREPARED 事务出现目标态文件，已拒绝自动覆盖：$dir"; }
    if [[ "$r_loader_change" == "1" && "$r_loader_parent_existed" == "0" ]]; then
      if { [[ -n "$r_loader_existing_ancestor" ]] && ! loader_missing_chain_is_absent "$r_loader_target" "$r_loader_existing_ancestor"; } ||
         { [[ -z "$r_loader_existing_ancestor" ]] && { [[ -e "$(dirname -- "$r_loader_target")" || -L "$(dirname -- "$r_loader_target")" ]]; }; }; then
        write_tx_phase "$dir" CONFLICT
        die 24 "PREPARED 事务的 Loader 父路径被外部创建，已拒绝自动清理：$dir"
      fi
    fi
    write_tx_phase "$dir" RECOVERED_NOOP
    ok "已清理未开始写入的中断事务：$dir"
    exit 0
  fi
  if [[ "$phase" == MUTATING && "$saw_target" -eq 0 ]]; then
    [[ "$r_loader_change" == "0" ]] || cleanup_created_loader_parent "$r_loader_target" "$r_loader_parent_existed" "$r_loader_existing_ancestor" || {
      write_tx_phase "$dir" CONFLICT
      die 24 "中断事务的 Loader 父目录非空或不安全，已拒绝删除：$dir"
    }
    write_tx_phase "$dir" RECOVERED_NOOP
    ok "中断事务尚未改变系统，已安全关闭：$dir"
    exit 0
  fi

  if [[ "$saw_target" -eq 1 ]]; then
    preimage_dir="$dir/recovery-preimage-$(date -u +%Y%m%dT%H%M%SZ)-$$"
    install -d -o root -g root -m 0700 "$preimage_dir"
    [[ "$r_cli_change" == "0" ]] || snapshot_or_mark_absent "$r_cli_target" "$preimage_dir/cli-config.current"
    [[ "$r_fpm_change" == "0" ]] || snapshot_or_mark_absent "$r_fpm_target" "$preimage_dir/fpm-config.current"
    [[ "$r_loader_change" == "0" ]] || snapshot_or_mark_absent "$r_loader_target" "$preimage_dir/loader.current"
    [[ "$r_cli_change" == "0" ]] || { classify_recovery_resource "$r_cli_target" "$r_cli_before_sha" "$r_cli_target_sha" "$r_cli_before_meta" "$r_cli_target_meta"; [[ "$RECOVERY_CLASS" != CONFLICT ]] || die 24 "CLI 配置在恢复前发生并发改动：$dir"; }
    [[ "$r_fpm_change" == "0" ]] || { classify_recovery_resource "$r_fpm_target" "$r_fpm_before_sha" "$r_fpm_target_sha" "$r_fpm_before_meta" "$r_fpm_target_meta"; [[ "$RECOVERY_CLASS" != CONFLICT ]] || die 24 "FPM 配置在恢复前发生并发改动：$dir"; }
    [[ "$r_loader_change" == "0" ]] || { classify_recovery_resource "$r_loader_target" "$r_loader_before_sha" "$r_loader_target_sha" "$r_loader_before_meta" "$r_loader_target_meta"; [[ "$RECOVERY_CLASS" != CONFLICT ]] || die 24 "Loader 在恢复前发生并发改动：$dir"; }
    write_tx_phase "$dir" RECOVERING
    [[ "$r_cli_change" == "0" ]] || restore_expected_state "$r_cli_target" "$r_cli_existed" "$dir/cli-config.original" || recovery_failed=1
    [[ "$r_fpm_change" == "0" ]] || restore_expected_state "$r_fpm_target" "$r_fpm_existed" "$dir/fpm-config.original" || recovery_failed=1
    [[ "$r_loader_change" == "0" ]] || restore_expected_state "$r_loader_target" "$r_loader_existed" "$dir/loader.original" || recovery_failed=1
    [[ "$recovery_failed" -eq 0 ]] || die 24 "中断事务自动恢复未完整完成，将在下次运行继续：$dir"
  fi

  [[ "$r_cli_change" == "0" ]] || { classify_recovery_resource "$r_cli_target" "$r_cli_before_sha" "$r_cli_target_sha" "$r_cli_before_meta" "$r_cli_target_meta"; [[ "$RECOVERY_CLASS" == BEFORE ]] || die 24 "CLI 配置未恢复到事务前状态：$dir"; }
  [[ "$r_fpm_change" == "0" ]] || { classify_recovery_resource "$r_fpm_target" "$r_fpm_before_sha" "$r_fpm_target_sha" "$r_fpm_before_meta" "$r_fpm_target_meta"; [[ "$RECOVERY_CLASS" == BEFORE ]] || die 24 "FPM 配置未恢复到事务前状态：$dir"; }
  [[ "$r_loader_change" == "0" ]] || { classify_recovery_resource "$r_loader_target" "$r_loader_before_sha" "$r_loader_target_sha" "$r_loader_before_meta" "$r_loader_target_meta"; [[ "$RECOVERY_CLASS" == BEFORE ]] || die 24 "Loader 未恢复到事务前状态：$dir"; }
  [[ "$r_loader_change" == "0" ]] || cleanup_created_loader_parent "$r_loader_target" "$r_loader_parent_existed" "$r_loader_existing_ancestor" || {
    write_tx_phase "$dir" CONFLICT
    die 24 "Loader 已恢复，但新建父目录非空或不安全，已保留并停止：$dir"
  }
  if ! fpm_config_test; then timed_failure_text "中断事务恢复后的 php-fpm 配置检查"; die 24 "中断事务恢复后配置检查失败：$dir"; fi
  if [[ "$r_restart_required" == "1" ]]; then
    restart_fpm >/dev/null 2>&1 || die 24 "中断事务恢复后 PHP-FPM 重启失败：$dir"
    fpm_is_active >/dev/null 2>&1 || die 24 "中断事务恢复后 PHP-FPM 未运行：$dir"
  fi
  write_tx_phase "$dir" RECOVERED_ROLLBACK
  ok "已自动恢复上次异常中断的事务：$dir"
)

validate_manual_preimage_snapshot() {
  local label="$1" snapshot="$2" expected_sha="$3" expected_meta="$4" marker_mode
  validate_recovery_hash "$label" "$expected_sha"
  validate_recovery_security_meta "$label" "$expected_meta"
  if [[ "$expected_sha" == ABSENT && "$expected_meta" == ABSENT ]]; then
    secure_transaction_node "${snapshot}.ABSENT" file
    marker_mode="$(stat -c '%a' -- "${snapshot}.ABSENT")"
    [[ "$marker_mode" == "600" && "$(<"${snapshot}.ABSENT")" == ABSENT ]] || die 24 "$label 缺失标记无效。"
    [[ ! -e "$snapshot" && ! -L "$snapshot" ]] || die 24 "$label 同时存在快照和缺失标记。"
  elif [[ "$expected_sha" != ABSENT && "$expected_meta" != ABSENT ]]; then
    secure_transaction_node "$snapshot" file
    [[ "$(hash_or_absent "$snapshot")" == "$expected_sha" ]] || die 24 "$label 快照内容与安装后状态不一致。"
    [[ "$(security_meta_or_absent "$snapshot")" == "$expected_meta" ]] || die 24 "$label 快照安全元数据与安装后状态不一致。"
    [[ ! -e "${snapshot}.ABSENT" && ! -L "${snapshot}.ABSENT" ]] || die 24 "$label 快照带有冲突的缺失标记。"
  else
    die 24 "$label 快照的哈希与安全元数据状态不一致。"
  fi
}

recover_interrupted_manual_rollback() (
  local dir="$1" key value phase format_version="" preimage_name="" preimage_dir
  local cli_target="" cli_changed="" cli_sha="" cli_meta="" cli_baseline_sha="" cli_baseline_meta=""
  local fpm_target="" fpm_changed="" fpm_sha="" fpm_meta="" fpm_baseline_sha="" fpm_baseline_meta=""
  local loader_target="" loader_changed="" loader_sha="" loader_meta="" loader_baseline_sha="" loader_baseline_meta="" loader_parent_existed="" loader_ancestor=""
  local fpm_bin="" service_kind="" service_value="" restart_required="" fpm_args_required="" failed=0
  secure_transaction_node "$dir" dir
  secure_transaction_node "$dir/phase" file
  secure_transaction_node "$dir/rollback.env" file
  read_tx_phase "$dir" || die 24 "人工回滚事务缺少阶段文件：$dir"
  phase="$TX_PHASE"
  [[ "$phase" == ROLLBACK_PREPARED || "$phase" == ROLLING_BACK || "$phase" == ROLLBACK_RECOVERING ]] ||
    die 24 "事务不处于人工回滚恢复阶段：$dir ($phase)"
  while IFS='=' read -r key value || [[ -n "$key$value" ]]; do
    case "$key" in
      FORMAT_VERSION) format_version="$value" ;;
      PREIMAGE_DIR) preimage_name="$value" ;;
      CLI_CONFIG_TARGET) cli_target="$value" ;;
      CLI_CONFIG_CHANGED) cli_changed="$value" ;;
      CLI_PREIMAGE_SHA256) cli_sha="$value" ;;
      CLI_PREIMAGE_SECURITY_META) cli_meta="$value" ;;
      CLI_BASELINE_SHA256) cli_baseline_sha="$value" ;;
      CLI_BASELINE_SECURITY_META) cli_baseline_meta="$value" ;;
      FPM_CONFIG_TARGET) fpm_target="$value" ;;
      FPM_CONFIG_CHANGED) fpm_changed="$value" ;;
      FPM_PREIMAGE_SHA256) fpm_sha="$value" ;;
      FPM_PREIMAGE_SECURITY_META) fpm_meta="$value" ;;
      FPM_BASELINE_SHA256) fpm_baseline_sha="$value" ;;
      FPM_BASELINE_SECURITY_META) fpm_baseline_meta="$value" ;;
      LOADER_TARGET) loader_target="$value" ;;
      LOADER_CHANGED) loader_changed="$value" ;;
      LOADER_PREIMAGE_SHA256) loader_sha="$value" ;;
      LOADER_PREIMAGE_SECURITY_META) loader_meta="$value" ;;
      LOADER_BASELINE_SHA256) loader_baseline_sha="$value" ;;
      LOADER_BASELINE_SECURITY_META) loader_baseline_meta="$value" ;;
      LOADER_PARENT_EXISTED) loader_parent_existed="$value" ;;
      LOADER_EXISTING_ANCESTOR) loader_ancestor="$value" ;;
      FPM_BIN) fpm_bin="$value" ;;
      SERVICE_KIND) service_kind="$value" ;;
      SERVICE_VALUE) service_value="$value" ;;
      FPM_RESTART_REQUIRED) restart_required="$value" ;;
      FPM_CONFIG_ARGS_REQUIRED) fpm_args_required="$value" ;;
      '') ;;
      *) die 24 "人工回滚恢复清单包含未知字段：$key" ;;
    esac
  done <"$dir/rollback.env"
  [[ "$format_version" == "2" && "$preimage_name" =~ ^rollback-preimage-[0-9TZ-]+-[0-9]+$ ]] || die 24 "人工回滚恢复清单版本或目录名无效。"
  [[ -n "$fpm_args_required" ]] || fpm_args_required=0
  for value in "$cli_changed" "$fpm_changed" "$loader_changed" "$loader_parent_existed" "$restart_required"; do
    [[ "$value" =~ ^[01]$ ]] || die 24 "人工回滚恢复清单布尔值无效。"
  done
  [[ "$fpm_args_required" =~ ^[01]$ ]] || die 24 "人工回滚恢复清单的 PHP-FPM 参数策略无效。"
  (( cli_changed + fpm_changed + loader_changed > 0 )) || die 24 "人工回滚恢复清单没有待恢复对象。"
  preimage_dir="$dir/$preimage_name"
  secure_transaction_node "$preimage_dir" dir
  CLI_CONFIG_TARGET="$cli_target"; FPM_CONFIG_TARGET="$fpm_target"; LOADER_TARGET="$loader_target"
  FPM_BIN="$fpm_bin"; SERVICE_KIND="$service_kind"; SERVICE_VALUE="$service_value"
  validate_saved_runtime_targets
  restore_fpm_config_args_for_transaction "$dir" "$fpm_args_required"
  [[ "$CLI_CONFIG_TARGET" != "$FPM_CONFIG_TARGET" || "$fpm_changed" == "0" ]] || die 24 "人工回滚恢复清单重复登记同一配置路径。"
  [[ "$cli_changed" == "0" ]] || validate_manual_preimage_snapshot "CLI 配置" "$preimage_dir/cli-config.current" "$cli_sha" "$cli_meta"
  [[ "$fpm_changed" == "0" ]] || validate_manual_preimage_snapshot "FPM 配置" "$preimage_dir/fpm-config.current" "$fpm_sha" "$fpm_meta"
  if [[ "$cli_changed" == "1" ]]; then validate_recovery_hash "CLI 回滚基线" "$cli_baseline_sha"; validate_recovery_security_meta "CLI 回滚基线" "$cli_baseline_meta"; fi
  if [[ "$fpm_changed" == "1" ]]; then validate_recovery_hash "FPM 回滚基线" "$fpm_baseline_sha"; validate_recovery_security_meta "FPM 回滚基线" "$fpm_baseline_meta"; fi
  if [[ "$loader_changed" == "1" ]]; then
    [[ -n "$loader_ancestor" ]] && validate_loader_existing_ancestor "$LOADER_TARGET" "$loader_ancestor" || die 24 "人工回滚恢复清单中的 Loader 祖先目录无效。"
    validate_manual_preimage_snapshot "Loader" "$preimage_dir/loader.current" "$loader_sha" "$loader_meta"
    validate_recovery_hash "Loader 回滚基线" "$loader_baseline_sha"
    validate_recovery_security_meta "Loader 回滚基线" "$loader_baseline_meta"
  fi
  write_tx_phase "$dir" ROLLBACK_RECOVERING
  if [[ "$cli_changed" == "1" ]]; then classify_recovery_resource "$CLI_CONFIG_TARGET" "$cli_baseline_sha" "$cli_sha" "$cli_baseline_meta" "$cli_meta"; [[ "$RECOVERY_CLASS" != CONFLICT ]] || { write_tx_phase "$dir" CONFLICT; die 24 "CLI 配置在人工回滚中断后发生外部改动，已拒绝覆盖：$dir"; }; fi
  if [[ "$fpm_changed" == "1" ]]; then classify_recovery_resource "$FPM_CONFIG_TARGET" "$fpm_baseline_sha" "$fpm_sha" "$fpm_baseline_meta" "$fpm_meta"; [[ "$RECOVERY_CLASS" != CONFLICT ]] || { write_tx_phase "$dir" CONFLICT; die 24 "FPM 配置在人工回滚中断后发生外部改动，已拒绝覆盖：$dir"; }; fi
  if [[ "$loader_changed" == "1" ]]; then classify_recovery_resource "$LOADER_TARGET" "$loader_baseline_sha" "$loader_sha" "$loader_baseline_meta" "$loader_meta"; [[ "$RECOVERY_CLASS" != CONFLICT ]] || { write_tx_phase "$dir" CONFLICT; die 24 "Loader 在人工回滚中断后发生外部改动，已拒绝覆盖：$dir"; }; fi
  if [[ "$cli_changed" == "1" ]]; then
    classify_recovery_resource "$CLI_CONFIG_TARGET" "$cli_baseline_sha" "$cli_sha" "$cli_baseline_meta" "$cli_meta"
    [[ "$RECOVERY_CLASS" != CONFLICT ]] || { write_tx_phase "$dir" CONFLICT; die 24 "CLI 配置在恢复紧前发生外部改动，已拒绝覆盖：$dir"; }
    restore_snapshot_state "$CLI_CONFIG_TARGET" "$preimage_dir/cli-config.current" || failed=1
  fi
  if [[ "$fpm_changed" == "1" ]]; then
    classify_recovery_resource "$FPM_CONFIG_TARGET" "$fpm_baseline_sha" "$fpm_sha" "$fpm_baseline_meta" "$fpm_meta"
    [[ "$RECOVERY_CLASS" != CONFLICT ]] || { write_tx_phase "$dir" CONFLICT; die 24 "FPM 配置在恢复紧前发生外部改动，已拒绝覆盖：$dir"; }
    restore_snapshot_state "$FPM_CONFIG_TARGET" "$preimage_dir/fpm-config.current" || failed=1
  fi
  if [[ "$loader_changed" == "1" ]]; then
    classify_recovery_resource "$LOADER_TARGET" "$loader_baseline_sha" "$loader_sha" "$loader_baseline_meta" "$loader_meta"
    [[ "$RECOVERY_CLASS" != CONFLICT ]] || { write_tx_phase "$dir" CONFLICT; die 24 "Loader 在恢复紧前发生外部改动，已拒绝覆盖：$dir"; }
    if [[ "$loader_parent_existed" == "0" && ! -d "$(dirname -- "$LOADER_TARGET")" ]]; then
      create_loader_parent_tree "$LOADER_TARGET" "$loader_ancestor" 1 || failed=1
    fi
    restore_snapshot_state "$LOADER_TARGET" "$preimage_dir/loader.current" || failed=1
  fi
  [[ "$cli_changed" == "0" ]] || target_matches_snapshot "$CLI_CONFIG_TARGET" "$preimage_dir/cli-config.current" || failed=1
  [[ "$fpm_changed" == "0" ]] || target_matches_snapshot "$FPM_CONFIG_TARGET" "$preimage_dir/fpm-config.current" || failed=1
  [[ "$loader_changed" == "0" ]] || target_matches_snapshot "$LOADER_TARGET" "$preimage_dir/loader.current" || failed=1
  [[ "$failed" -eq 0 ]] || die 24 "人工回滚中断状态未能完整恢复，将在下次运行继续：$dir"
  fpm_config_test || die 24 "人工回滚中断恢复后的 php-fpm 配置检查失败：$dir"
  if [[ "$restart_required" == "1" ]]; then
    restart_fpm >/dev/null 2>&1 || die 24 "人工回滚中断恢复后 PHP-FPM 重启失败：$dir"
    fpm_is_active >/dev/null 2>&1 || die 24 "人工回滚中断恢复后 PHP-FPM 未运行：$dir"
  fi
  write_tx_phase "$dir" COMMITTED
  ok "已恢复被异常中断的人工回滚，系统回到回滚执行前状态：$dir"
)

recover_incomplete_transactions() {
  local root dir phase base abandoned
  root="$STATE_ROOT/transactions"
  [[ -d "$root" && ! -L "$root" ]] || return 0
  find "$root" -mindepth 1 -maxdepth 1 -type d -print >/dev/null || die 24 "无法枚举事务目录：$root"
  while IFS= read -r -d '' dir; do
    base="$(basename -- "$dir")"
    if ! read_tx_phase "$dir"; then
      if [[ "$base" == .prepare.* ]]; then
        secure_transaction_node "$dir" dir
        abandoned="$root/.abandoned.${base#.prepare.}.$(date -u +%Y%m%dT%H%M%SZ).$$"
        mv -- "$dir" "$abandoned"
        sync_path "$root" || die 24 "无法同步未完成准备目录的隔离结果。"
        warn "已隔离未进入写入阶段的准备目录：$abandoned"
      else
        die 24 "事务目录缺少阶段文件，已拒绝静默跳过：$dir"
      fi
      continue
    fi
    phase="$TX_PHASE"
    case "$phase" in
      PREPARED|MUTATING|RECOVERING)
        [[ "$ACTION" != check ]] || die 24 "发现未完成事务；--check 不会修改系统，请先运行安装命令自动恢复：$dir"
        recover_incomplete_transaction "$dir" || die 24 "未完成事务自动恢复失败：$dir"
        ;;
      ROLLBACK_PREPARED|ROLLING_BACK|ROLLBACK_RECOVERING)
        [[ "$ACTION" != check ]] || die 24 "发现被中断的人工回滚；--check 不会修改系统，请先运行安装命令自动恢复：$dir"
        recover_interrupted_manual_rollback "$dir" || die 24 "人工回滚中断状态自动恢复失败：$dir"
        ;;
      CONFLICT) die 24 "存在发生外部改动的冲突事务，已拒绝自动覆盖：$dir" ;;
      COMMITTED|ROLLED_BACK|RECOVERED_NOOP|RECOVERED_ROLLBACK) ;;
      *) die 24 "事务阶段未知：$dir ($phase)" ;;
    esac
  done < <(find "$root" -mindepth 1 -maxdepth 1 -type d -print0)
}

rollback_current() {
  local rc="${1:-1}" recovery_rc
  [[ "$COMMITTED" -eq 0 && "$CHANGED" -eq 1 && -n "$TX_DIR" ]] || return "$rc"
  warn "阶段 $STAGE 失败，正在自动回滚……"
  set +e
  (set -Eeuo pipefail; recover_incomplete_transaction "$TX_DIR")
  recovery_rc=$?
  set -e
  if [[ "$recovery_rc" -eq 0 ]]; then
    CHANGED=0
    warn "自动回滚 COMPLETE：已恢复安装前配置；事务证据：$TX_DIR"
  else
    warn "自动回滚 INCOMPLETE 或检测到外部改动，未覆盖冲突文件；事务证据：$TX_DIR"
  fi
  return "$rc"
}

secure_transaction_node() {
  local path="$1" kind="$2" uid links mode
  [[ ! -L "$path" ]] || die 24 "事务节点不能是符号链接：$path"
  if [[ "$kind" == "dir" ]]; then [[ -d "$path" ]] || die 24 "事务目录不存在：$path"; else [[ -f "$path" ]] || die 24 "事务文件不存在：$path"; fi
  uid="$(stat -c '%u' -- "$path")"
  links="$(stat -c '%h' -- "$path")"
  mode="$(stat -c '%a' -- "$path")"
  [[ "$uid" == "0" ]] || die 24 "事务节点不是 root 所有：$path"
  [[ "$links" == "1" || "$kind" == "dir" ]] || die 24 "事务文件硬链接数异常：$path"
  if [[ "$kind" == "dir" || "$path" == */state.env || "$path" == */recovery.env || "$path" == */rollback.env || "$path" == */phase ]]; then
    (( (8#$mode & 077) == 0 )) || die 24 "事务节点允许 group/world 访问：$path"
  fi
}

validate_saved_config_target() {
  local value resolved
  value="$1"
  [[ "$value" == /* && "$value" != *$'\n'* ]] || die 24 "事务中的 PHP 配置路径无效。"
  resolved="$(readlink -m -- "$value")"
  case "$resolved" in
    /www/server/php/*/etc/*|/etc/php/*|/usr/local/etc/php*|/opt/*/etc/php*) ;;
    *) die 24 "事务中的 PHP 配置路径不在允许范围：$resolved" ;;
  esac
  [[ ! -L "$value" ]] || die 24 "拒绝恢复到符号链接 PHP 配置：$value"
}

validate_saved_runtime_targets() {
  local resolved uid
  validate_saved_config_target "$CLI_CONFIG_TARGET"
  validate_saved_config_target "$FPM_CONFIG_TARGET"
  resolved="$(readlink -m -- "$LOADER_TARGET")"
  [[ "$resolved" =~ ^/opt/vsphp/xload/php[0-9]+/nts/x86_64/XLoader_Lin_php[0-9]+_nts_x64\.so$ ]] ||
    die 24 "事务中的 Loader 路径不在允许范围：$resolved"
  [[ ! -L "$LOADER_TARGET" ]] || die 24 "拒绝恢复到符号链接 Loader：$LOADER_TARGET"
  resolved="$(readlink -f -- "$FPM_BIN" 2>/dev/null || true)"
  case "$resolved" in
    /www/server/php/*/sbin/php-fpm|/usr/sbin/php-fpm*|/usr/local/sbin/php-fpm*) ;;
    *) die 24 "事务中的 php-fpm 路径不在允许范围：$resolved" ;;
  esac
  [[ -x "$resolved" && ! -L "$resolved" ]] || die 24 "事务中的 php-fpm 不安全或不可执行：$resolved"
  uid="$(stat -c '%u' -- "$resolved")"
  [[ "$uid" == "0" ]] || die 24 "事务中的 php-fpm 不是 root 所有：$resolved"
  FPM_BIN="$resolved"
  case "$SERVICE_KIND" in
    init)
      [[ "$SERVICE_VALUE" =~ ^/etc/init\.d/php-fpm-[0-9]+$ && -x "$SERVICE_VALUE" && ! -L "$SERVICE_VALUE" ]] ||
        die 24 "事务中的 init 服务不在允许范围：$SERVICE_VALUE"
      ;;
    systemd)
      [[ "$SERVICE_VALUE" =~ ^php([0-9]+\.[0-9]+|[0-9]+-php)?-?fpm\.service$ || "$SERVICE_VALUE" == "php-fpm.service" ]] ||
        die 24 "事务中的 systemd 服务名不在允许范围：$SERVICE_VALUE"
      ;;
    *) die 24 "事务中的服务类型无效：$SERVICE_KIND" ;;
  esac
}

assert_saved_hash_match() {
  local label="$1" target="$2" expected="$3" current
  [[ -n "$expected" ]] || return 0
  current="$(hash_or_absent "$target")"
  [[ "$current" == "$expected" ]] || die 24 "$label 在安装后又被修改，已拒绝覆盖；请先备份并核对：$target"
}

assert_saved_meta_match() {
  local label="$1" target="$2" expected="$3" current
  [[ -n "$expected" ]] || return 0
  current="$(meta_or_absent "$target")"
  [[ "$current" == "$expected" ]] || die 24 "$label 的所有者或权限在安装后又被修改，已拒绝覆盖；请先备份并核对：$target"
}

assert_saved_security_meta_match() {
  local label="$1" target="$2" expected="$3" current
  [[ -n "$expected" ]] || return 0
  current="$(security_meta_or_absent "$target")"
  [[ "$current" == "$expected" ]] || die 24 "$label 的 ACL/xattr/SELinux 元数据在安装后又被修改，已拒绝覆盖：$target"
}

snapshot_or_mark_absent() {
  local source="$1" destination="$2" source_hash source_meta
  if [[ -f "$source" && ! -L "$source" ]]; then
    source_hash="$(hash_or_absent "$source")"
    source_meta="$(security_meta_or_absent "$source")"
    cp -a -- "$source" "$destination" || return 1
    [[ "$(hash_or_absent "$destination")" == "$source_hash" && "$(security_meta_or_absent "$destination")" == "$source_meta" ]] || return 1
    sync_path "$destination" || return 1
  elif [[ -e "$source" || -L "$source" ]]; then
    return 1
  else
    printf 'ABSENT\n' >"${destination}.ABSENT"
    chmod 0600 "${destination}.ABSENT"
    sync_path "${destination}.ABSENT" || return 1
  fi
  sync_path "$(dirname -- "$destination")" || return 1
}

target_matches_snapshot() {
  local target="$1" snapshot="$2"
  if [[ -f "$snapshot" && ! -L "$snapshot" ]]; then
    [[ "$(hash_or_absent "$target")" == "$(hash_or_absent "$snapshot")" &&
       "$(security_meta_or_absent "$target")" == "$(security_meta_or_absent "$snapshot")" ]]
  elif [[ -f "${snapshot}.ABSENT" && ! -L "${snapshot}.ABSENT" ]]; then
    [[ ! -e "$target" && ! -L "$target" ]]
  else
    return 1
  fi
}

target_matches_baseline() {
  local target="$1" existed="$2" expected_sha="$3" expected_meta="$4"
  if [[ "$existed" == "1" ]]; then
    [[ "$(hash_or_absent "$target")" == "$expected_sha" &&
       "$(security_meta_or_absent "$target")" == "$expected_meta" ]]
  else
    [[ "$expected_sha" == ABSENT && "$expected_meta" == ABSENT && ! -e "$target" && ! -L "$target" ]]
  fi
}

restore_manual_rollback_preimage() {
  local preimage_dir="$1" saved_cli_changed="$2" saved_fpm_changed="$3" saved_loader_changed="$4" restart_after_restore="$5" saved_loader_parent_existed="$6" saved_loader_existing_ancestor="$7" restore_failed=0
  [[ "$saved_cli_changed" == "0" ]] || restore_snapshot_state "$CLI_CONFIG_TARGET" "$preimage_dir/cli-config.current" || restore_failed=1
  if [[ "$saved_fpm_changed" == "1" ]]; then
    restore_snapshot_state "$FPM_CONFIG_TARGET" "$preimage_dir/fpm-config.current" || restore_failed=1
  fi
  if [[ "$saved_loader_changed" == "1" ]]; then
    if [[ "$saved_loader_parent_existed" == "0" && ! -d "$(dirname -- "$LOADER_TARGET")" ]]; then
      create_loader_parent_tree "$LOADER_TARGET" "$saved_loader_existing_ancestor" 1 || restore_failed=1
    fi
    restore_snapshot_state "$LOADER_TARGET" "$preimage_dir/loader.current" || restore_failed=1
  fi
  [[ "$saved_cli_changed" == "0" ]] || target_matches_snapshot "$CLI_CONFIG_TARGET" "$preimage_dir/cli-config.current" || restore_failed=1
  if [[ "$saved_fpm_changed" == "1" ]]; then
    target_matches_snapshot "$FPM_CONFIG_TARGET" "$preimage_dir/fpm-config.current" || restore_failed=1
  fi
  if [[ "$saved_loader_changed" == "1" ]]; then
    target_matches_snapshot "$LOADER_TARGET" "$preimage_dir/loader.current" || restore_failed=1
  fi
  [[ "$restore_failed" -eq 0 ]] || return 1
  if ! fpm_config_test; then
    timed_failure_text "回滚失败后执行前状态配置检查"
    return 1
  fi
  if [[ "$restart_after_restore" == "1" ]]; then
    restart_fpm >/dev/null 2>&1 || return 1
    fpm_is_active >/dev/null 2>&1 || return 1
  fi
}

rollback_saved() {
  local dir="$1" key value canonical root phase rollback_failed=0 rollback_restart_attempted=0 saved_cli_changed="" saved_fpm_changed="" saved_fpm_restart_required="" saved_fpm_args_required="" saved_loader_changed=1
  local saved_cli_installed_sha="" saved_fpm_installed_sha="" saved_loader_installed_sha="" legacy_mode hash_field_count meta_field_count preimage_dir preimage_name rollback_env_archive
  local saved_cli_installed_meta="" saved_fpm_installed_meta="" saved_loader_installed_meta="" security_meta_field_count
  local saved_cli_installed_security_meta="" saved_fpm_installed_security_meta="" saved_loader_installed_security_meta=""
  local saved_cli_before_sha="" saved_fpm_before_sha="" saved_loader_before_sha=""
  local saved_cli_before_meta="" saved_fpm_before_meta="" saved_loader_before_meta=""
  local saved_loader_parent_existed="" saved_loader_existing_ancestor=""
  require_root
  command -v flock >/dev/null 2>&1 || die 24 "系统缺少 flock，不能安全执行回滚。"
  command -v sha256sum >/dev/null 2>&1 || die 24 "系统缺少 sha256sum，不能安全核对回滚漂移。"
  acquire_main_lock 24 "另一项 XLoad 安装或回滚任务正在运行。"
  root="$(readlink -f -- "$STATE_ROOT/transactions" 2>/dev/null || true)"
  canonical="$(readlink -f -- "$dir" 2>/dev/null || true)"
  [[ -n "$root" && -n "$canonical" && "$canonical" == "$root/"* ]] || die 24 "事务目录不在受管范围：$dir"
  dir="$canonical"
  secure_transaction_node "$dir" dir
  secure_transaction_node "$dir/phase" file
  read_tx_phase "$dir" || die 24 "事务缺少持久阶段文件：$dir"
  phase="$TX_PHASE"
  case "$phase" in
    COMMITTED) ;;
    ROLLBACK_PREPARED|ROLLING_BACK|ROLLBACK_RECOVERING)
      recover_interrupted_manual_rollback "$dir" || die 24 "无法恢复上次被中断的人工回滚：$dir"
      read_tx_phase "$dir" || die 24 "人工回滚恢复后缺少阶段文件：$dir"
      [[ "$TX_PHASE" == COMMITTED ]] || die 24 "人工回滚恢复后阶段异常：$TX_PHASE"
      ;;
    ROLLED_BACK) ok "事务已经回滚：$dir"; return 0 ;;
    *) die 24 "当前事务阶段不允许人工回滚：$phase" ;;
  esac
  secure_transaction_node "$dir/state.env" file
  while IFS='=' read -r key value || [[ -n "$key$value" ]]; do
    case "$key" in
      '') ;;
      CLI_CONFIG_TARGET) CLI_CONFIG_TARGET="$value" ;;
      CLI_CONFIG_EXISTED) CLI_CONFIG_EXISTED="$value" ;;
      CLI_CONFIG_CHANGED) saved_cli_changed="$value" ;;
      FPM_CONFIG_TARGET) FPM_CONFIG_TARGET="$value" ;;
      FPM_CONFIG_EXISTED) FPM_CONFIG_EXISTED="$value" ;;
      CONFIG_TARGET) CLI_CONFIG_TARGET="$value"; FPM_CONFIG_TARGET="$value" ;;
      CONFIG_EXISTED) CLI_CONFIG_EXISTED="$value"; FPM_CONFIG_EXISTED="$value" ;;
      LOADER_TARGET) LOADER_TARGET="$value" ;;
      LOADER_EXISTED) LOADER_EXISTED="$value" ;;
      LOADER_CHANGED) saved_loader_changed="$value" ;;
      LOADER_PARENT_EXISTED) saved_loader_parent_existed="$value" ;;
      LOADER_EXISTING_ANCESTOR) saved_loader_existing_ancestor="$value" ;;
      CLI_CONFIG_BEFORE_SHA256) saved_cli_before_sha="$value" ;;
      CLI_CONFIG_BEFORE_SECURITY_META) saved_cli_before_meta="$value" ;;
      FPM_CONFIG_BEFORE_SHA256) saved_fpm_before_sha="$value" ;;
      FPM_CONFIG_BEFORE_SECURITY_META) saved_fpm_before_meta="$value" ;;
      LOADER_BEFORE_SHA256) saved_loader_before_sha="$value" ;;
      LOADER_BEFORE_SECURITY_META) saved_loader_before_meta="$value" ;;
      FPM_BIN) FPM_BIN="$value" ;;
      SERVICE_KIND) SERVICE_KIND="$value" ;;
      SERVICE_VALUE) SERVICE_VALUE="$value" ;;
      FPM_CONFIG_CHANGED) saved_fpm_changed="$value" ;;
      FPM_RESTART_REQUIRED) saved_fpm_restart_required="$value" ;;
      FPM_CONFIG_ARGS_REQUIRED) saved_fpm_args_required="$value" ;;
      CLI_CONFIG_INSTALLED_SHA256) saved_cli_installed_sha="$value" ;;
      FPM_CONFIG_INSTALLED_SHA256) saved_fpm_installed_sha="$value" ;;
      LOADER_INSTALLED_SHA256) saved_loader_installed_sha="$value" ;;
      CLI_CONFIG_INSTALLED_META) saved_cli_installed_meta="$value" ;;
      FPM_CONFIG_INSTALLED_META) saved_fpm_installed_meta="$value" ;;
      LOADER_INSTALLED_META) saved_loader_installed_meta="$value" ;;
      CLI_CONFIG_INSTALLED_SECURITY_META) saved_cli_installed_security_meta="$value" ;;
      FPM_CONFIG_INSTALLED_SECURITY_META) saved_fpm_installed_security_meta="$value" ;;
      LOADER_INSTALLED_SECURITY_META) saved_loader_installed_security_meta="$value" ;;
      *) die 24 "事务状态包含未知字段：$key" ;;
    esac
  done <"$dir/state.env"
  # Older transactions did not record whether replacing the Loader required a
  # restart. Restart conservatively during legacy rollback so disk and workers
  # cannot remain on different Loader generations.
  [[ -n "$saved_fpm_restart_required" ]] || saved_fpm_restart_required=1
  [[ -n "$saved_fpm_args_required" ]] || saved_fpm_args_required=0
  [[ -n "$CLI_CONFIG_TARGET" && -n "$FPM_CONFIG_TARGET" && -n "$LOADER_TARGET" && -n "$FPM_BIN" ]] || die 24 "事务状态不完整。"
  [[ "$CLI_CONFIG_EXISTED" =~ ^[01]$ && "$FPM_CONFIG_EXISTED" =~ ^[01]$ && "$LOADER_EXISTED" =~ ^[01]$ && "$saved_cli_changed" =~ ^[01]$ && "$saved_loader_changed" =~ ^[01]$ && "$saved_loader_parent_existed" =~ ^[01]$ && "$saved_fpm_changed" =~ ^[01]$ && "$saved_fpm_restart_required" =~ ^[01]$ && "$saved_fpm_args_required" =~ ^[01]$ ]] || die 24 "事务状态布尔值无效。"
  validate_saved_runtime_targets
  restore_fpm_config_args_for_transaction "$dir" "$saved_fpm_args_required"
  [[ "$CLI_CONFIG_TARGET" != "$FPM_CONFIG_TARGET" || "$saved_fpm_changed" == "0" ]] || die 24 "事务把同一 PHP 配置路径登记为重复物理写入。"
  for value in "$saved_cli_before_sha" "$saved_fpm_before_sha" "$saved_loader_before_sha"; do
    validate_recovery_hash "人工回滚基线" "$value"
  done
  for value in "$saved_cli_before_meta" "$saved_fpm_before_meta" "$saved_loader_before_meta"; do
    validate_recovery_security_meta "人工回滚基线" "$value"
  done
  if [[ "$saved_loader_changed" == "1" ]]; then
    [[ -n "$saved_loader_existing_ancestor" ]] || die 24 "事务缺少 Loader 既存祖先目录，已拒绝不完整回滚。"
    validate_loader_existing_ancestor "$LOADER_TARGET" "$saved_loader_existing_ancestor" || die 24 "事务中的 Loader 既存祖先目录无效。"
  fi
  hash_field_count=0
  [[ -n "$saved_cli_installed_sha" ]] && hash_field_count=$((hash_field_count + 1))
  [[ -n "$saved_fpm_installed_sha" ]] && hash_field_count=$((hash_field_count + 1))
  [[ -n "$saved_loader_installed_sha" ]] && hash_field_count=$((hash_field_count + 1))
  if [[ "$hash_field_count" -eq 0 ]]; then
    [[ -f "$dir/VERIFICATION.txt" ]] || die 24 "旧事务缺少安装后哈希与 VERIFICATION.txt，无法安全自动回滚。"
    secure_transaction_node "$dir/VERIFICATION.txt" file
    legacy_mode="$(stat -c '%a' -- "$dir/VERIFICATION.txt")"
    (( (8#$legacy_mode & 077) == 0 )) || die 24 "旧事务 VERIFICATION.txt 允许 group/world 访问，已拒绝信任。"
    saved_cli_installed_sha="$(awk -F= '$1=="cli_config_after_sha256" {print substr($0,index($0,"=")+1); exit}' "$dir/VERIFICATION.txt")"
    saved_fpm_installed_sha="$(awk -F= '$1=="fpm_config_after_sha256" {print substr($0,index($0,"=")+1); exit}' "$dir/VERIFICATION.txt")"
    saved_loader_installed_sha="$(awk -F= '$1=="loader_after_sha256" {print substr($0,index($0,"=")+1); exit}' "$dir/VERIFICATION.txt")"
    [[ -n "$saved_cli_installed_sha" && -n "$saved_fpm_installed_sha" && -n "$saved_loader_installed_sha" ]] ||
      die 24 "旧事务 VERIFICATION.txt 缺少完整安装后哈希，无法安全自动回滚。"
  elif [[ "$hash_field_count" -ne 3 ]]; then
    die 24 "事务状态只包含部分安装后哈希，已拒绝不完整回滚。"
  fi
  meta_field_count=0
  [[ -n "$saved_cli_installed_meta" ]] && meta_field_count=$((meta_field_count + 1))
  [[ -n "$saved_fpm_installed_meta" ]] && meta_field_count=$((meta_field_count + 1))
  [[ -n "$saved_loader_installed_meta" ]] && meta_field_count=$((meta_field_count + 1))
  [[ "$meta_field_count" -eq 3 ]] || die 24 "旧事务缺少完整安装后权限元数据，已拒绝自动覆盖；请保留证据并人工核对。"
  for value in "$saved_cli_installed_sha" "$saved_fpm_installed_sha" "$saved_loader_installed_sha"; do
    [[ -z "$value" || "$value" == "ABSENT" || "$value" =~ ^[a-f0-9]{64}$ ]] || die 24 "事务状态中的安装后哈希无效。"
  done
  for value in "$saved_cli_installed_meta" "$saved_fpm_installed_meta" "$saved_loader_installed_meta"; do
    [[ -z "$value" || "$value" == "ABSENT" || "$value" =~ ^[0-9]+:[0-9]+:[0-7]{3,4}$ ]] || die 24 "事务状态中的安装后权限元数据无效。"
  done
  security_meta_field_count=0
  [[ -n "$saved_cli_installed_security_meta" ]] && security_meta_field_count=$((security_meta_field_count + 1))
  [[ -n "$saved_fpm_installed_security_meta" ]] && security_meta_field_count=$((security_meta_field_count + 1))
  [[ -n "$saved_loader_installed_security_meta" ]] && security_meta_field_count=$((security_meta_field_count + 1))
  [[ "$security_meta_field_count" -eq 3 ]] || die 24 "旧事务缺少完整 ACL/xattr/SELinux 元数据，已拒绝自动覆盖；请保留证据并人工核对。"
  for value in "$saved_cli_installed_security_meta" "$saved_fpm_installed_security_meta" "$saved_loader_installed_security_meta"; do
    [[ -z "$value" || "$value" == "ABSENT" || "$value" =~ ^[a-f0-9]{64}$ ]] || die 24 "事务状态中的安装后安全元数据无效。"
  done
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_hash_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_sha"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_hash_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_sha"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_hash_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_sha"; fi
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_meta_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_meta"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_meta_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_meta"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_meta_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_meta"; fi
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_security_meta_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_security_meta"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_security_meta_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_security_meta"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_security_meta_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_security_meta"; fi
  if [[ "$saved_cli_changed" == "1" && "$CLI_CONFIG_EXISTED" == "1" ]]; then
    if [[ -f "$dir/cli-config.original" ]]; then secure_transaction_node "$dir/cli-config.original" file; else secure_transaction_node "$dir/config.original" file; fi
  fi
  if [[ "$saved_fpm_changed" == "1" && "$FPM_CONFIG_EXISTED" == "1" ]]; then
    if [[ -f "$dir/fpm-config.original" ]]; then secure_transaction_node "$dir/fpm-config.original" file; else secure_transaction_node "$dir/config.original" file; fi
  fi
  if [[ "$saved_loader_changed" == "1" && "$LOADER_EXISTED" == "1" ]]; then secure_transaction_node "$dir/loader.original" file; fi
  if [[ "$saved_cli_changed" == "1" ]]; then
    if [[ "$CLI_CONFIG_EXISTED" == "1" && -f "$dir/cli-config.original" ]]; then
      validate_snapshot_against_baseline "CLI 配置" "$dir/cli-config.original" 1 "$saved_cli_before_sha" "$saved_cli_before_meta"
    elif [[ "$CLI_CONFIG_EXISTED" == "1" ]]; then
      validate_snapshot_against_baseline "CLI 配置" "$dir/config.original" 1 "$saved_cli_before_sha" "$saved_cli_before_meta"
    else
      validate_snapshot_against_baseline "CLI 配置" "$dir/cli-config.original" 0 "$saved_cli_before_sha" "$saved_cli_before_meta"
    fi
  fi
  if [[ "$FPM_CONFIG_TARGET" == "$CLI_CONFIG_TARGET" ]]; then
    [[ "$saved_fpm_changed" == "0" && "$FPM_CONFIG_EXISTED" == "$CLI_CONFIG_EXISTED" && "$saved_fpm_before_sha" == "$saved_cli_before_sha" && "$saved_fpm_before_meta" == "$saved_cli_before_meta" ]] ||
      die 24 "共用 PHP 配置的人工回滚基线不一致。"
  elif [[ "$saved_fpm_changed" == "1" ]]; then
    if [[ "$FPM_CONFIG_EXISTED" == "1" && -f "$dir/fpm-config.original" ]]; then
      validate_snapshot_against_baseline "FPM 配置" "$dir/fpm-config.original" 1 "$saved_fpm_before_sha" "$saved_fpm_before_meta"
    elif [[ "$FPM_CONFIG_EXISTED" == "1" ]]; then
      validate_snapshot_against_baseline "FPM 配置" "$dir/config.original" 1 "$saved_fpm_before_sha" "$saved_fpm_before_meta"
    else
      validate_snapshot_against_baseline "FPM 配置" "$dir/fpm-config.original" 0 "$saved_fpm_before_sha" "$saved_fpm_before_meta"
    fi
  fi
  if [[ "$saved_loader_changed" == "1" ]]; then
    validate_snapshot_against_baseline "Loader" "$dir/loader.original" "$LOADER_EXISTED" "$saved_loader_before_sha" "$saved_loader_before_meta"
  fi
  if [[ -e "$dir/rollback.env" || -L "$dir/rollback.env" ]]; then
    secure_transaction_node "$dir/rollback.env" file
    rollback_env_archive="$dir/rollback-recovered-$(date -u +%Y%m%dT%H%M%SZ)-$$.env"
    mv -- "$dir/rollback.env" "$rollback_env_archive" || die 24 "无法归档上一次人工回滚恢复清单。"
    sync_path "$dir" || die 24 "无法持久化人工回滚恢复清单归档。"
  fi
  preimage_name="rollback-preimage-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  preimage_dir="$dir/$preimage_name"
  install -d -o root -g root -m 0700 "$preimage_dir"
  [[ "$saved_cli_changed" == "0" ]] || snapshot_or_mark_absent "$CLI_CONFIG_TARGET" "$preimage_dir/cli-config.current"
  [[ "$saved_fpm_changed" == "0" ]] || snapshot_or_mark_absent "$FPM_CONFIG_TARGET" "$preimage_dir/fpm-config.current"
  if [[ "$saved_loader_changed" == "1" ]]; then
    snapshot_or_mark_absent "$LOADER_TARGET" "$preimage_dir/loader.current"
  fi
  # Re-check immediately after preserving the current state. If another writer
  # raced with rollback, stop before overwriting and leave the preimage intact.
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_hash_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_sha"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_hash_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_sha"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_hash_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_sha"; fi
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_meta_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_meta"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_meta_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_meta"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_meta_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_meta"; fi
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_security_meta_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_security_meta"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_security_meta_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_security_meta"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_security_meta_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_security_meta"; fi
  cat >"$dir/rollback.env" <<EOF
FORMAT_VERSION=2
PREIMAGE_DIR=$preimage_name
CLI_CONFIG_TARGET=$CLI_CONFIG_TARGET
CLI_CONFIG_CHANGED=$saved_cli_changed
CLI_PREIMAGE_SHA256=$saved_cli_installed_sha
CLI_PREIMAGE_SECURITY_META=$saved_cli_installed_security_meta
CLI_BASELINE_SHA256=$saved_cli_before_sha
CLI_BASELINE_SECURITY_META=$saved_cli_before_meta
FPM_CONFIG_TARGET=$FPM_CONFIG_TARGET
FPM_CONFIG_CHANGED=$saved_fpm_changed
FPM_PREIMAGE_SHA256=$saved_fpm_installed_sha
FPM_PREIMAGE_SECURITY_META=$saved_fpm_installed_security_meta
FPM_BASELINE_SHA256=$saved_fpm_before_sha
FPM_BASELINE_SECURITY_META=$saved_fpm_before_meta
LOADER_TARGET=$LOADER_TARGET
LOADER_CHANGED=$saved_loader_changed
LOADER_PREIMAGE_SHA256=$saved_loader_installed_sha
LOADER_PREIMAGE_SECURITY_META=$saved_loader_installed_security_meta
LOADER_BASELINE_SHA256=$saved_loader_before_sha
LOADER_BASELINE_SECURITY_META=$saved_loader_before_meta
LOADER_PARENT_EXISTED=$saved_loader_parent_existed
LOADER_EXISTING_ANCESTOR=$saved_loader_existing_ancestor
FPM_BIN=$FPM_BIN
SERVICE_KIND=$SERVICE_KIND
SERVICE_VALUE=$SERVICE_VALUE
FPM_RESTART_REQUIRED=$saved_fpm_restart_required
FPM_CONFIG_ARGS_REQUIRED=$saved_fpm_args_required
EOF
  chmod 0600 "$dir/rollback.env"
  sync_path "$dir/rollback.env" || die 24 "无法持久化人工回滚恢复清单。"
  sync_path "$preimage_dir" || die 24 "无法持久化人工回滚执行前快照。"
  sync_path "$dir" || die 24 "无法持久化人工回滚事务目录。"
  write_tx_phase "$dir" ROLLBACK_PREPARED
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_hash_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_sha"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_hash_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_sha"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_hash_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_sha"; fi
  [[ "$saved_cli_changed" == "0" ]] || assert_saved_security_meta_match "CLI 配置" "$CLI_CONFIG_TARGET" "$saved_cli_installed_security_meta"
  [[ "$saved_fpm_changed" == "0" ]] || assert_saved_security_meta_match "FPM 配置" "$FPM_CONFIG_TARGET" "$saved_fpm_installed_security_meta"
  if [[ "$saved_loader_changed" == "1" ]]; then assert_saved_security_meta_match "Loader" "$LOADER_TARGET" "$saved_loader_installed_security_meta"; fi
  write_tx_phase "$dir" ROLLING_BACK
  if [[ "$saved_cli_changed" == "1" ]]; then
    if [[ "$CLI_CONFIG_EXISTED" == "1" ]]; then
      if [[ -f "$dir/cli-config.original" ]]; then restore_expected_state "$CLI_CONFIG_TARGET" 1 "$dir/cli-config.original" || rollback_failed=1; else restore_expected_state "$CLI_CONFIG_TARGET" 1 "$dir/config.original" || rollback_failed=1; fi
    else restore_expected_state "$CLI_CONFIG_TARGET" 0 "" || rollback_failed=1; fi
  fi
  if [[ "$saved_fpm_changed" == "1" ]]; then
    if [[ "$FPM_CONFIG_EXISTED" == "1" ]]; then
      if [[ -f "$dir/fpm-config.original" ]]; then restore_expected_state "$FPM_CONFIG_TARGET" 1 "$dir/fpm-config.original" || rollback_failed=1; else restore_expected_state "$FPM_CONFIG_TARGET" 1 "$dir/config.original" || rollback_failed=1; fi
    else restore_expected_state "$FPM_CONFIG_TARGET" 0 "" || rollback_failed=1; fi
  fi
  if [[ "$saved_loader_changed" == "1" ]]; then
    restore_expected_state "$LOADER_TARGET" "$LOADER_EXISTED" "$dir/loader.original" || rollback_failed=1
  fi
  [[ "$saved_cli_changed" == "0" ]] || target_matches_baseline "$CLI_CONFIG_TARGET" "$CLI_CONFIG_EXISTED" "$saved_cli_before_sha" "$saved_cli_before_meta" || rollback_failed=1
  [[ "$saved_fpm_changed" == "0" ]] || target_matches_baseline "$FPM_CONFIG_TARGET" "$FPM_CONFIG_EXISTED" "$saved_fpm_before_sha" "$saved_fpm_before_meta" || rollback_failed=1
  if [[ "$saved_loader_changed" == "1" ]]; then
    target_matches_baseline "$LOADER_TARGET" "$LOADER_EXISTED" "$saved_loader_before_sha" "$saved_loader_before_meta" || rollback_failed=1
  fi
  if [[ "$rollback_failed" -eq 0 ]] && ! fpm_config_test; then
    timed_failure_text "人工回滚后的 php-fpm 配置检查"
    rollback_failed=1
  fi
  if [[ "$rollback_failed" -eq 0 && "$saved_fpm_restart_required" == "1" ]]; then
    rollback_restart_attempted=1
    restart_fpm >/dev/null 2>&1 || rollback_failed=1
    if [[ "$rollback_failed" -eq 0 ]]; then fpm_is_active >/dev/null 2>&1 || rollback_failed=1; fi
  fi
  if [[ "$rollback_failed" -eq 0 && "$saved_loader_changed" == "1" ]]; then
    cleanup_created_loader_parent "$LOADER_TARGET" "$saved_loader_parent_existed" "$saved_loader_existing_ancestor" || rollback_failed=1
  fi
  if [[ "$rollback_failed" -eq 0 ]]; then
    write_tx_phase "$dir" ROLLED_BACK || die 24 "文件已恢复，但人工回滚完成阶段未能持久化：$dir"
    ok "回滚 COMPLETE：$dir"
    return 0
  fi
  warn "人工回滚未完成，正在恢复回滚执行前状态：$preimage_dir"
  if restore_manual_rollback_preimage "$preimage_dir" "$saved_cli_changed" "$saved_fpm_changed" "$saved_loader_changed" "$rollback_restart_attempted" "$saved_loader_parent_existed" "$saved_loader_existing_ancestor"; then
    write_tx_phase "$dir" COMMITTED || die 24 "已恢复回滚执行前文件，但阶段未能持久化；下次运行将继续恢复：$dir"
    die 24 "回滚未完成，已恢复回滚执行前状态；事务证据：$preimage_dir"
  fi
  die 24 "回滚 INCOMPLETE：回滚执行前状态也未能完整恢复，请保留并人工核对：$preimage_dir"
}

on_exit() {
  local rc=$? cleanup_rc=0
  trap - EXIT INT TERM
  cleanup_runtime_files || cleanup_rc=$?
  if [[ "$rc" -eq 0 && "$cleanup_rc" -ne 0 ]]; then rc=23; fi
  rollback_current "$rc" || true
  exit "$rc"
}

run_cli_application_probe() {
  local mode="$1" probe_code
  [[ -f "$ENCRYPTED_PROBE" && ! -L "$ENCRYPTED_PROBE" ]] || die 20 "加密探针文件不存在：$ENCRYPTED_PROBE"
  # Presence, loader initialization and encrypted-code execution are verified
  # in one PHP process. This avoids a loader-sensitive multi-start sequence and
  # makes install, --check and idempotent reruns share exactly the same probe.
  probe_code='
    $file=$argv[1];
    $probeComplete=false;
    register_shutdown_function(static function() use (&$probeComplete): void {
      if ($probeComplete) return;
      $error=error_get_last();
      $fatal=[E_ERROR,E_PARSE,E_CORE_ERROR,E_COMPILE_ERROR,E_USER_ERROR,E_RECOVERABLE_ERROR];
      if (is_array($error) && in_array((int)$error["type"],$fatal,true)) fwrite(STDERR,"VSPHP_XLOAD_PROBE_FATAL\n");
    });
    if (!extension_loaded("XLOAD")) { $probeComplete=true; echo "VSPHP_XLOAD_ABSENT\n"; exit(0); }
    try { require $file; }
    catch (Throwable $error) { $probeComplete=true; fwrite(STDERR,"VSPHP_XLOAD_PROBE_FATAL\n"); exit(73); }
    if (!class_exists("AppPolicy", false)) { $probeComplete=true; fwrite(STDERR,"XLOAD_APP_PROBE_FAILED\n"); exit(73); }
    $probeComplete=true;
    echo "VSPHP_XLOAD_COMPATIBLE\n";
  '
  if [[ "$mode" == "preflight" ]]; then
    run_timed_capture 60 "$PHP_BIN" -n -d "extension=$ASSET_FILE" -r "$probe_code" "$ENCRYPTED_PROBE"
  else
    run_timed_capture 60 "$PHP_BIN" -r "$probe_code" "$ENCRYPTED_PROBE"
  fi

  CLI_PROBE_RC="$RUN_RC"
  CLI_PROBE_STDOUT="$RUN_STDOUT"
  CLI_PROBE_STDERR="$RUN_STDERR"
  CLI_PROBE_ELAPSED_MS="$RUN_ELAPSED_MS"
  CLI_PROBE_TOKEN="$(extract_cli_probe_token "$CLI_PROBE_STDOUT")"
}

verify_cli_application() {
  local mode="$1"
  run_cli_application_probe "$mode"
  if [[ "$CLI_PROBE_RC" -ne 0 || "$CLI_PROBE_TOKEN" != "VSPHP_XLOAD_COMPATIBLE" ]]; then
    cli_probe_failure_text "CLI XLoad 单进程应用检查"
    return 1
  fi
}

ensure_fpm_probe_root() {
  local parent uid mode acl_data
  parent="$(dirname -- "$FPM_PROBE_ROOT")"
  [[ -d "$parent" && ! -L "$parent" ]] || die 23 "FPM 探针父目录不安全：$parent"
  uid="$(stat -c '%u' -- "$parent")"; mode="$(stat -c '%a' -- "$parent")"
  [[ "$uid" == "0" && "$mode" =~ ^[0-7]{3,4}$ ]] && (( (8#$mode & 022) == 0 )) ||
    die 23 "FPM 探针父目录可被非 root 修改：$parent"
  if [[ ! -e "$FPM_PROBE_ROOT" && ! -L "$FPM_PROBE_ROOT" ]]; then
    mkdir -m 0711 -- "$FPM_PROBE_ROOT" || die 23 "无法创建可信 FPM 探针根目录。"
    sync_path "$parent" || die 23 "无法持久化可信 FPM 探针根目录。"
  fi
  [[ -d "$FPM_PROBE_ROOT" && ! -L "$FPM_PROBE_ROOT" ]] || die 23 "FPM 探针根路径不是安全目录。"
  uid="$(stat -c '%u' -- "$FPM_PROBE_ROOT")"; mode="$(stat -c '%a' -- "$FPM_PROBE_ROOT")"
  [[ "$uid" == "0" && "$mode" =~ ^[0-7]{3,4}$ ]] && (( (8#$mode & 022) == 0 )) ||
    die 23 "FPM 探针根目录可被非 root 修改。"
  if [[ "$mode" != "711" ]]; then
    chmod 0711 -- "$FPM_PROBE_ROOT" || die 23 "无法设置 FPM 探针根目录权限。"
  fi
  acl_data="$(LC_ALL=C getfacl -cn -- "$FPM_PROBE_ROOT" 2>/dev/null)" || die 23 "无法读取 FPM 探针根目录 ACL。"
  if printf '%s\n' "$acl_data" | grep -Eq '^(user|group):[^:]|^default:'; then
    die 23 "FPM 探针根目录带有扩展 ACL，已拒绝继续。"
  fi
}

normalize_fpm_endpoint() {
  local candidate="$1" port normalized
  candidate="${candidate#unix:}"
  candidate="${candidate%\"}"; candidate="${candidate#\"}"
  candidate="${candidate%\'}"; candidate="${candidate#\'}"
  case "$candidate" in
    /*)
      [[ "$candidate" != *'..'* && "$candidate" =~ ^/[A-Za-z0-9_./+:-]+$ ]] || return 1
      normalized="$(readlink -m -- "$candidate" 2>/dev/null || true)"
      [[ "$normalized" == /* ]] || return 1
      printf '%s\n' "$normalized"
      ;;
    *)
      if [[ "$candidate" =~ ^(127\.0\.0\.1|localhost|0\.0\.0\.0):([0-9]{1,5})$ ]]; then
        port="${BASH_REMATCH[2]}"; normalized="127.0.0.1:$port"
      elif [[ "$candidate" =~ ^\[(::1|::)\]:([0-9]{1,5})$ ]]; then
        port="${BASH_REMATCH[2]}"; normalized="[::1]:$port"
      elif [[ "$candidate" =~ ^[0-9]{1,5}$ ]]; then
        port="$candidate"; normalized="127.0.0.1:$port"
      else
        return 1
      fi
      (( 10#$port >= 1 && 10#$port <= 65535 )) || return 1
      printf '%s\n' "$normalized"
      ;;
  esac
}

site_fpm_include_context() {
  local conf="$1"
  case "$conf" in
    /www/server/panel/vhost/nginx/*|/www/server/nginx/conf/*)
      SITE_FPM_INCLUDE_FAMILY=nginx
      SITE_FPM_INCLUDE_BASE=/www/server/nginx/conf
      ;;
    /www/server/panel/vhost/apache/*|/www/server/apache/*)
      SITE_FPM_INCLUDE_FAMILY=apache
      SITE_FPM_INCLUDE_BASE=/www/server/apache
      ;;
    /www/server/nginx/*)
      SITE_FPM_INCLUDE_FAMILY=nginx
      SITE_FPM_INCLUDE_BASE=/www/server/nginx
      ;;
    /etc/nginx/*)
      SITE_FPM_INCLUDE_FAMILY=nginx
      SITE_FPM_INCLUDE_BASE=/etc/nginx
      ;;
    /etc/httpd/*)
      SITE_FPM_INCLUDE_FAMILY=apache
      SITE_FPM_INCLUDE_BASE=/etc/httpd
      ;;
    /etc/apache2/*)
      SITE_FPM_INCLUDE_FAMILY=apache
      SITE_FPM_INCLUDE_BASE=/etc/apache2
      ;;
    *)
      SITE_FPM_INCLUDE_FAMILY=generic
      SITE_FPM_INCLUDE_BASE="$(dirname -- "$conf")"
      ;;
  esac
}

validate_site_include_pattern() {
  local pattern="$1" index character in_class=0 class_length=0
  [[ -n "$pattern" && ${#pattern} -le 4096 && "$pattern" != *'..'* &&
     "$pattern" != *$'\n'* && "$pattern" != *$'\r'* && "$pattern" != *$'\t'* &&
     "$pattern" != *'\\'* ]] || return 1
  for ((index=0; index<${#pattern}; index++)); do
    character="${pattern:index:1}"
    case "$character" in
      '[')
        (( in_class == 0 )) || return 1
        in_class=1
        class_length=0
        ;;
      ']')
        (( in_class == 1 && class_length > 0 )) || return 1
        in_class=0
        ;;
      '/'|'*'|'?')
        (( in_class == 0 )) || return 1
        ;;
      [A-Za-z0-9]|'_'|'.'|'+'|':'|'!'|'^'|'-')
        (( in_class == 0 )) || class_length=$((class_length + 1))
        ;;
      *) return 1 ;;
    esac
  done
  (( in_class == 0 ))
}

collect_site_fpm_config_files() {
  local item conf depth family resolution_base include_pattern expanded match resolved context_key scope_key scope_count seen_value already_seen count=0
  local nginx_family_seen=0 apache_family_seen=0 nginx_scope_count=0 apache_scope_count=0
  local queue=() candidates=() include_patterns=() matches=() seen_context=() seen_file=() scope_seen=()
  SITE_FPM_CONFIG_FILES=()
  for conf in ${SITE_VHOST_FILES[@]+"${SITE_VHOST_FILES[@]}"}; do
    site_fpm_include_context "$conf"
    queue+=("0|$SITE_FPM_INCLUDE_FAMILY|$SITE_FPM_INCLUDE_BASE|$conf")
  done
  while ((${#queue[@]})); do
    item="${queue[0]}"; queue=("${queue[@]:1}")
    IFS='|' read -r depth family resolution_base conf <<<"$item"
    [[ "$depth" =~ ^[0-9]+$ && "$family" =~ ^(nginx|apache|generic)$ && "$resolution_base" == /* && -n "$conf" ]] ||
      die 21 "站点 FPM include 队列上下文无效。"
    resolved="$(readlink -f -- "$conf" 2>/dev/null || true)"
    [[ -n "$resolved" ]] || die 21 "无法解析站点 FPM include 配置：$conf"
    context_key="$family|$resolution_base|$resolved"
    already_seen=0
    for seen_value in ${seen_context[@]+"${seen_context[@]}"}; do
      [[ "$seen_value" == "$context_key" ]] && { already_seen=1; break; }
    done
    (( already_seen == 0 )) || continue
    seen_context+=("$context_key")
    count=$((count + 1)); (( count <= 128 )) || die 21 "站点 FPM include 配置数量异常，已停止。"
    validate_fpm_mapping_config "$resolved"
    already_seen=0
    for seen_value in ${seen_file[@]+"${seen_file[@]}"}; do
      [[ "$seen_value" == "$resolved" ]] && { already_seen=1; break; }
    done
    if (( already_seen == 0 )); then
      seen_file+=("$resolved")
      SITE_FPM_CONFIG_FILES+=("$resolved")
    fi
    scope_key="$family|$resolved"
    already_seen=0
    for seen_value in ${scope_seen[@]+"${scope_seen[@]}"}; do
      [[ "$seen_value" == "$scope_key" ]] && { already_seen=1; break; }
    done
    if (( already_seen == 0 )); then
      scope_seen+=("$scope_key")
      case "$family" in
        nginx)
          nginx_family_seen=1
          scope_count="$(awk '
            {
              line=$0; sub(/^[[:space:]]+/, "", line); if (line ~ /^#/) next
              sub(/[[:space:]]*#.*/, "", line)
              if (line ~ /^server([[:space:]]*\{|[[:space:]]*$)/) count++
            }
            END {print count+0}
          ' "$resolved" 2>/dev/null)"
          [[ "$scope_count" =~ ^[0-9]+$ ]] || die 21 "无法统计 Nginx server 作用域：$resolved"
          nginx_scope_count=$((nginx_scope_count + scope_count))
          (( nginx_scope_count <= 1 )) || die 21 "站点 include 闭包包含多个 Nginx server，无法安全关联 PHP-FPM：$resolved"
          ;;
        apache)
          apache_family_seen=1
          scope_count="$(awk '
            {
              line=$0; sub(/^[[:space:]]+/, "", line); if (line ~ /^#/) next
              if (tolower(line) ~ /^<virtualhost([[:space:]>])/) count++
            }
            END {print count+0}
          ' "$resolved" 2>/dev/null)"
          [[ "$scope_count" =~ ^[0-9]+$ ]] || die 21 "无法统计 Apache VirtualHost 作用域：$resolved"
          apache_scope_count=$((apache_scope_count + scope_count))
          (( apache_scope_count <= 1 )) || die 21 "站点 include 闭包包含多个 Apache VirtualHost，无法安全关联 PHP-FPM：$resolved"
          ;;
      esac
    fi
    include_patterns=()
    mapfile -t include_patterns < <(
      awk '
        {
          line=$0; sub(/^[[:space:]]+/, "", line); if (line ~ /^#/) next
          sub(/[[:space:]]*#.*/, "", line)
          gsub(/[";\047]/, "", line); n=split(line, f, /[[:space:]]+/); key=tolower(f[1])
          if (n >= 2 && (key == "include" || key == "includeoptional")) print f[2]
        }
      ' "$resolved"
    )
    if (( depth >= 6 )); then
      ((${#include_patterns[@]} == 0)) || die 21 "站点 FPM include 深度超过安全上限：$resolved"
      continue
    fi
    for include_pattern in ${include_patterns[@]+"${include_patterns[@]}"}; do
      validate_site_include_pattern "$include_pattern" ||
        die 21 "站点配置包含无法安全解析的 include：$resolved"
      candidates=()
      if [[ "$include_pattern" == /* ]]; then
        candidates+=("$include_pattern")
      else
        candidates+=("$resolution_base/$include_pattern")
      fi
      matches=()
      for expanded in "${candidates[@]}"; do
        while IFS= read -r match; do
          [[ -f "$match" && ! -L "$match" ]] || continue
          match="$(readlink -f -- "$match" 2>/dev/null || true)"
          [[ -n "$match" ]] && matches+=("$match")
        done < <(compgen -G "$expanded" 2>/dev/null || true)
      done
      if ((${#matches[@]})); then
        mapfile -t matches < <(printf '%s\n' "${matches[@]}" | LC_ALL=C sort -u)
        for match in "${matches[@]}"; do
          queue+=("$((depth + 1))|$family|$resolution_base|$match")
        done
      fi
    done
  done
  (( nginx_family_seen + apache_family_seen <= 1 )) ||
    die 21 "同一站点同时匹配 Nginx 与 Apache 配置，无法确定权威 PHP-FPM 映射。"
  (( nginx_family_seen == 0 || nginx_scope_count == 1 )) ||
    die 21 "Nginx 站点 include 闭包缺少唯一 server 作用域。"
  (( apache_family_seen == 0 || apache_scope_count == 1 )) ||
    die 21 "Apache 站点 include 闭包缺少唯一 VirtualHost 作用域。"
}

extract_fpm_endpoints_from_config() {
  local conf="$1" candidate normalized
  while IFS= read -r candidate; do
    normalized="$(normalize_fpm_endpoint "$candidate" 2>/dev/null || true)"
    [[ -n "$normalized" ]] && printf '%s\n' "$normalized"
  done < <(
    sed -nE \
      -e 's/[[:space:]]*#.*$//' \
      -e 's/^.*fastcgi_pass[[:space:]]+([^;[:space:]]+).*$/\1/p' \
      -e 's/^.*proxy:unix:([^|"[:space:]]+)\|fcgi:\/\/.*$/unix:\1/p' \
      -e 's/^.*fcgi:\/\/((127\.0\.0\.1|localhost|0\.0\.0\.0):[0-9]{1,5}).*$/\1/p' \
      -e 's/^.*fcgi:\/\/(\[(::1|::)\]:[0-9]{1,5}).*$/\1/p' \
      "$conf" 2>/dev/null
  )
}

active_fpm_unix_endpoints() {
  local identity="$1" pid fd link inode endpoint
  [[ "$identity" =~ ^([0-9]+):[0-9]+$ ]] || return 1
  pid="${BASH_REMATCH[1]}"
  for fd in "/proc/$pid"/fd/*; do
    [[ -e "$fd" || -L "$fd" ]] || continue
    link="$(readlink -- "$fd" 2>/dev/null || true)"
    [[ "$link" =~ ^socket:\[([0-9]+)\]$ ]] || continue
    inode="${BASH_REMATCH[1]}"
    while IFS= read -r endpoint; do
      [[ "$endpoint" == /* ]] && normalize_fpm_endpoint "$endpoint" 2>/dev/null || true
    done < <(awk -v wanted="$inode" 'NF >= 8 && $6 == "01" && $7 == wanted {print $8}' /proc/net/unix 2>/dev/null)
  done | LC_ALL=C sort -u
}

config_contains_fpm_directive() {
  local conf="$1"
  awk '
    {
      line=$0; sub(/^[[:space:]]+/, "", line); if (line ~ /^#/) next
      lower=tolower(line)
      if (lower ~ /fastcgi_pass[[:space:]]/ || lower ~ /sethandler.*fcgi/ || lower ~ /proxypassmatch.*fcgi/) {found=1; exit}
    }
    END {exit found ? 0 : 1}
  ' "$conf"
}

discover_fpm_listeners() {
  local candidate endpoint mapped master_before snapshot_before snapshot_after
  local active=() selected=()
  [[ "$FPM_LISTEN_DISCOVERED" -eq 0 ]] || return 0
  discover_running_fpm_config_args
  master_before="$FPM_MASTER_IDENTITY"
  mapfile -t active < <(active_fpm_unix_endpoints "$master_before")
  ((${#active[@]} > 0)) || return 1

  SITE_FPM_ENDPOINTS=()
  SITE_FPM_DIRECTIVE_SEEN=0
  collect_site_fpm_config_files
  for candidate in ${SITE_FPM_CONFIG_FILES[@]+"${SITE_FPM_CONFIG_FILES[@]}"}; do
    snapshot_before="$(stat -c '%d:%i:%s:%Y:%Z:%u:%g:%a:%h' -- "$candidate" 2>/dev/null || true):$(sha256sum "$candidate" 2>/dev/null | awk '{print $1}')"
    if config_contains_fpm_directive "$candidate"; then SITE_FPM_DIRECTIVE_SEEN=1; fi
    while IFS= read -r mapped; do [[ -n "$mapped" ]] && SITE_FPM_ENDPOINTS+=("$mapped"); done < <(extract_fpm_endpoints_from_config "$candidate")
    snapshot_after="$(stat -c '%d:%i:%s:%Y:%Z:%u:%g:%a:%h' -- "$candidate" 2>/dev/null || true):$(sha256sum "$candidate" 2>/dev/null | awk '{print $1}')"
    [[ "$snapshot_before" == "$snapshot_after" ]] || return 1
  done
  discover_running_fpm_config_args
  [[ "$FPM_MASTER_IDENTITY" == "$master_before" ]] || return 1
  if ((${#SITE_FPM_ENDPOINTS[@]})); then
    mapfile -t SITE_FPM_ENDPOINTS < <(printf '%s\n' "${SITE_FPM_ENDPOINTS[@]}" | LC_ALL=C sort -u)
    for mapped in "${SITE_FPM_ENDPOINTS[@]}"; do
      for endpoint in "${active[@]}"; do [[ "$mapped" == "$endpoint" ]] && selected+=("$endpoint"); done
    done
    if ((${#selected[@]})); then mapfile -t selected < <(printf '%s\n' "${selected[@]}" | LC_ALL=C sort -u); fi
    ((${#selected[@]} == 1)) || return 1
  else
    # A listener that is merely unique on the host is not proof that the
    # selected vhost uses that pool. Refuse the ambiguous mapping instead of
    # probing an unrelated customer pool.
    return 1
  fi
  FPM_LISTEN_ENDPOINTS=("${selected[0]}")
  FPM_LISTEN_DISCOVERED=1
}

ensure_fpm_client() {
  local uid mode links
  [[ -n "$STAGING_DIR" && -d "$STAGING_DIR" && ! -L "$STAGING_DIR" ]] || die 23 "FPM 客户端安全暂存目录不存在。"
  [[ -z "$FPM_CLIENT_FILE" ]] || return 0
  FPM_CLIENT_FILE="$STAGING_DIR/fcgi-client.php"
  (umask 077; cat >"$FPM_CLIENT_FILE" <<'PHP'
<?php
declare(strict_types=1);
function fail(string $message, int $code = 74): never { fwrite(STDERR, $message . "\n"); exit($code); }
function writeAll($stream, string $data): void {
    $offset = 0; $length = strlen($data);
    while ($offset < $length) {
        $written = fwrite($stream, substr($data, $offset));
        if ($written === false || $written === 0) fail('FastCGI write failed');
        $offset += $written;
    }
}
function readExact($stream, int $length): string {
    $data = '';
    while (strlen($data) < $length) {
        $chunk = fread($stream, $length - strlen($data));
        if ($chunk === false) fail('FastCGI read failed');
        if ($chunk === '') {
            $meta = stream_get_meta_data($stream);
            if (($meta['timed_out'] ?? false) === true) fail('FastCGI read timed out', 75);
            if (feof($stream)) fail('FastCGI peer closed early', 75);
            continue;
        }
        $data .= $chunk;
    }
    return $data;
}
function sendRecord($stream, int $type, int $requestId, string $content): void {
    if ($content === '') { writeAll($stream, pack('CCnnCC', 1, $type, $requestId, 0, 0, 0)); return; }
    $offset = 0; $total = strlen($content);
    while ($offset < $total) {
        $part = substr($content, $offset, 65535); $length = strlen($part); $padding = (8 - ($length % 8)) % 8;
        writeAll($stream, pack('CCnnCC', 1, $type, $requestId, $length, $padding, 0) . $part . str_repeat("\0", $padding));
        $offset += $length;
    }
}
function encodeLength(int $length): string { return $length < 128 ? chr($length) : pack('N', $length | 0x80000000); }
function encodePair(string $name, string $value): string { return encodeLength(strlen($name)) . encodeLength(strlen($value)) . $name . $value; }
$endpoint = $argv[1] ?? ''; $script = $argv[2] ?? ''; $nonce = $argv[3] ?? ''; $host = $argv[4] ?? 'localhost';
$ioTimeout = max(1, min(30, (int)($argv[5] ?? 10)));
$maxBytes = max(1024, min(1048576, (int)($argv[6] ?? 65536)));
$maxRecords = max(32, min(16384, (int)($argv[7] ?? 4096)));
if ($endpoint === '' || $script === '' || $nonce === '') fail('FastCGI arguments are incomplete', 64);
if (!is_file($script) || is_link($script)) fail('FastCGI probe script is not a safe regular file', 66);
if ($endpoint[0] === '/') {
    if (!preg_match('#^/[A-Za-z0-9_./+:-]+$#D', $endpoint) || str_contains($endpoint, '..')) fail('Unsafe FastCGI unix endpoint', 64);
    $target = 'unix://' . $endpoint;
} elseif (ctype_digit($endpoint)) {
    $port = (int)$endpoint; if ($port < 1 || $port > 65535) fail('Invalid FastCGI port', 64);
    $target = 'tcp://127.0.0.1:' . $port;
} elseif (preg_match('/^(127\.0\.0\.1|localhost|0\.0\.0\.0):([0-9]{1,5})$/D', $endpoint, $match)) {
    $port = (int)$match[2]; if ($port < 1 || $port > 65535) fail('Invalid FastCGI port', 64);
    $target = 'tcp://127.0.0.1:' . $port;
} elseif (preg_match('/^\[(::1|::)\]:([0-9]{1,5})$/D', $endpoint, $match)) {
    $port = (int)$match[2]; if ($port < 1 || $port > 65535) fail('Invalid FastCGI port', 64);
    $target = 'tcp://[::1]:' . $port;
} else fail('FastCGI endpoint is not local', 64);
$errno = 0; $error = '';
$socket = @stream_socket_client($target, $errno, $error, 5, STREAM_CLIENT_CONNECT);
if (!is_resource($socket)) fail('FastCGI connect failed: ' . $errno . ' ' . $error, 75);
stream_set_timeout($socket, $ioTimeout); $requestId = 1;
sendRecord($socket, 1, $requestId, pack('nC', 1, 0) . str_repeat("\0", 5));
$scriptName = '/' . basename($script); $query = 'nonce=' . rawurlencode($nonce);
$params = [
    'GATEWAY_INTERFACE'=>'CGI/1.1','SERVER_SOFTWARE'=>'VSPHP-XLoad-Installer','SERVER_PROTOCOL'=>'HTTP/1.1',
    'REQUEST_METHOD'=>'GET','SCRIPT_FILENAME'=>$script,'SCRIPT_NAME'=>$scriptName,'DOCUMENT_ROOT'=>dirname($script),
    'QUERY_STRING'=>$query,'REQUEST_URI'=>$scriptName.'?'.$query,'SERVER_NAME'=>$host !== '' ? $host : 'localhost',
    'HTTP_HOST'=>$host !== '' ? $host : 'localhost','SERVER_ADDR'=>'127.0.0.1','SERVER_PORT'=>'80',
    'REMOTE_ADDR'=>'127.0.0.1','REMOTE_PORT'=>'0','CONTENT_TYPE'=>'','CONTENT_LENGTH'=>'0','REDIRECT_STATUS'=>'200'
];
$encodedParams = ''; foreach ($params as $name => $value) $encodedParams .= encodePair($name, $value);
sendRecord($socket, 4, $requestId, $encodedParams); sendRecord($socket, 4, $requestId, ''); sendRecord($socket, 5, $requestId, '');
$stdout = ''; $stderr = ''; $appStatus = 1; $protocolStatus = 1; $done = false; $records = 0; $receivedBytes = 0;
while (!$done) {
    if (++$records > $maxRecords) fail('FastCGI record limit exceeded', 75);
    $header = unpack('Cversion/Ctype/nrequestId/ncontentLength/CpaddingLength/Creserved', readExact($socket, 8));
    if (($header['version'] ?? 0) !== 1 || ($header['requestId'] ?? 0) !== $requestId) fail('Unexpected FastCGI record header', 75);
    $contentLength = (int)$header['contentLength']; $paddingLength = (int)$header['paddingLength'];
    $content = $contentLength > 0 ? readExact($socket, $contentLength) : '';
    if ($paddingLength > 0) readExact($socket, $paddingLength);
    switch ((int)$header['type']) {
        case 6:
        case 7:
            $receivedBytes += strlen($content);
            if ($receivedBytes > $maxBytes) fail('FastCGI response limit exceeded', 75);
            if ((int)$header['type'] === 6) $stdout .= $content; else $stderr .= $content;
            break;
        case 3:
            if (strlen($content) !== 8) fail('Invalid FastCGI end record', 75);
            $end = unpack('NappStatus/CprotocolStatus', substr($content, 0, 5));
            $appStatus = (int)$end['appStatus']; $protocolStatus = (int)$end['protocolStatus']; $done = true; break;
    }
}
fclose($socket); if ($stderr !== '') fwrite(STDERR, $stderr);
$body = $stdout; $separatorLength = 4; $separator = strpos($body, "\r\n\r\n");
if ($separator === false) { $separatorLength = 2; $separator = strpos($body, "\n\n"); }
if ($separator !== false) $body = substr($body, $separator + $separatorLength);
echo trim($body); exit($appStatus === 0 && $protocolStatus === 0 ? 0 : 75);
PHP
  ) || die 23 "无法创建可信 FastCGI 客户端。"
  uid="$(stat -c '%u' -- "$FPM_CLIENT_FILE")"; mode="$(stat -c '%a' -- "$FPM_CLIENT_FILE")"; links="$(stat -c '%h' -- "$FPM_CLIENT_FILE")"
  [[ "$uid" == "0" && "$mode" == "600" && "$links" == "1" && -f "$FPM_CLIENT_FILE" && ! -L "$FPM_CLIENT_FILE" ]] ||
    die 23 "FastCGI 客户端安全元数据校验失败。"
  FPM_CLIENT_SHA256="$(sha256sum "$FPM_CLIENT_FILE" | awk '{print $1}')"
  [[ "$FPM_CLIENT_SHA256" =~ ^[a-f0-9]{64}$ ]] || die 23 "FastCGI 客户端哈希校验失败。"
}

fpm_root_process_identities_for_socket_inode() {
  local inode="$1" proc_dir pid exe uid_line fd link start held
  [[ "$inode" =~ ^[0-9]+$ ]] || return 1
  for proc_dir in /proc/[0-9]*; do
    [[ -d "$proc_dir" ]] || continue
    pid="${proc_dir#/proc/}"
    exe="$(readlink -f -- "$proc_dir/exe" 2>/dev/null || true)"
    [[ "$exe" == "$FPM_BIN" ]] || continue
    uid_line="$(awk '/^Uid:/ {print $2; exit}' "$proc_dir/status" 2>/dev/null || true)"
    [[ "$uid_line" == "0" ]] || continue
    held=0
    for fd in "$proc_dir"/fd/*; do
      [[ -e "$fd" || -L "$fd" ]] || continue
      link="$(readlink -- "$fd" 2>/dev/null || true)"
      if [[ "$link" == "socket:[$inode]" ]]; then held=1; break; fi
    done
    if [[ "$held" -eq 1 ]]; then
      start="$(proc_start_time "$pid" 2>/dev/null || true)"
      [[ "$start" =~ ^[0-9]+$ ]] && printf '%s:%s\n' "$pid" "$start"
    fi
  done
}

fpm_master_identity_holds_socket_inode() {
  local identity="$1" inode="$2" pid start observed_start exe uid_line fd link
  [[ "$identity" =~ ^([0-9]+):([0-9]+)$ ]] || return 1
  pid="${BASH_REMATCH[1]}"; start="${BASH_REMATCH[2]}"
  [[ "$inode" =~ ^[0-9]+$ ]] || return 1
  observed_start="$(proc_start_time "$pid" 2>/dev/null || true)"
  exe="$(readlink -f -- "/proc/$pid/exe" 2>/dev/null || true)"
  uid_line="$(awk '/^Uid:/ {print $2; exit}' "/proc/$pid/status" 2>/dev/null || true)"
  [[ "$observed_start" == "$start" && "$exe" == "$FPM_BIN" && "$uid_line" == "0" ]] || return 1
  for fd in "/proc/$pid"/fd/*; do
    [[ -e "$fd" || -L "$fd" ]] || continue
    link="$(readlink -- "$fd" 2>/dev/null || true)"
    [[ "$link" == "socket:[$inode]" ]] && return 0
  done
  return 1
}

tcp_listener_inode() {
  local endpoint="$1" port port_hex proc_file
  if [[ "$endpoint" =~ ^127\.0\.0\.1:([0-9]{1,5})$ ]]; then
    port="${BASH_REMATCH[1]}"; proc_file=/proc/net/tcp
  elif [[ "$endpoint" =~ ^\[::1\]:([0-9]{1,5})$ ]]; then
    port="${BASH_REMATCH[1]}"; proc_file=/proc/net/tcp6
  else
    return 1
  fi
  [[ -r "$proc_file" ]] || return 1
  printf -v port_hex '%04X' "$port"
  awk -v wanted="$port_hex" '
    NR > 1 && $4 == "0A" {
      split($2, local, ":")
      if (toupper(local[2]) == wanted && $10 ~ /^[0-9]+$/) print $10
    }
  ' "$proc_file" | LC_ALL=C sort -u
}

unix_listener_inode() {
  local endpoint="$1"
  [[ "$endpoint" == /* && -r /proc/net/unix ]] || return 1
  awk -v wanted="$endpoint" 'NF >= 8 && $6 == "01" && $8 == wanted && $7 ~ /^[0-9]+$/ {print $7}' /proc/net/unix | LC_ALL=C sort -u
}

validate_unix_socket_parent_chain() {
  local parent="$1" resolved uid mode
  while :; do
    resolved="$(readlink -f -- "$parent" 2>/dev/null || true)"
    [[ "$resolved" == "$parent" && -d "$parent" && ! -L "$parent" ]] || return 1
    uid="$(stat -c '%u' -- "$parent" 2>/dev/null || true)"; mode="$(stat -c '%a' -- "$parent" 2>/dev/null || true)"
    [[ "$uid" == "0" && "$mode" =~ ^[0-7]{3,4}$ ]] || return 1
    if (( (8#$mode & 022) != 0 )); then (( (8#$mode & 01000) != 0 )) || return 1; fi
    [[ "$parent" == / ]] && break
    parent="$(dirname -- "$parent")"
  done
}

cleanup_fpm_endpoint_pin() {
  local failed=0 uid mode parent
  [[ -n "$FPM_PIN_DIR" ]] || return 0
  parent="$(dirname -- "$FPM_PIN_DIR")"
  if [[ ! -e "$FPM_PIN_DIR" && ! -L "$FPM_PIN_DIR" ]]; then
    if [[ -n "$FPM_PIN_SOCKET" && ( -e "$FPM_PIN_SOCKET" || -L "$FPM_PIN_SOCKET" ) ]]; then return 1; fi
    FPM_PIN_SOCKET=""; FPM_PIN_DIR=""
    persist_runtime_cleanup_journal
    return $?
  fi
  if [[ ! "$(basename -- "$FPM_PIN_DIR")" =~ ^\.vsphp-xload-fpm-pin\.[a-f0-9]{24}$ || ! -d "$FPM_PIN_DIR" || -L "$FPM_PIN_DIR" ]]; then
    warn "FPM socket 固定目录状态异常，已拒绝清理：$FPM_PIN_DIR"
    return 1
  fi
  uid="$(stat -c '%u' -- "$FPM_PIN_DIR" 2>/dev/null || true)"; mode="$(stat -c '%a' -- "$FPM_PIN_DIR" 2>/dev/null || true)"
  [[ "$uid" == "0" && "$mode" == "700" ]] || { warn "FPM socket 固定目录权限异常：$FPM_PIN_DIR"; return 1; }
  [[ "$FPM_PIN_SOCKET" == "$FPM_PIN_DIR/socket" ]] || { warn "FPM socket 固定路径异常：$FPM_PIN_SOCKET"; return 1; }
  rm -f -- "$FPM_PIN_SOCKET" 2>/dev/null || failed=1
  [[ ! -e "$FPM_PIN_SOCKET" && ! -L "$FPM_PIN_SOCKET" ]] || failed=1
  [[ "$failed" -ne 0 ]] || sync_path "$FPM_PIN_DIR" || failed=1
  rmdir -- "$FPM_PIN_DIR" 2>/dev/null || failed=1
  [[ ! -e "$FPM_PIN_DIR" && ! -L "$FPM_PIN_DIR" ]] || failed=1
  [[ "$failed" -ne 0 ]] || sync_path "$parent" || failed=1
  if [[ "$failed" -eq 0 ]]; then
    FPM_PIN_SOCKET=""; FPM_PIN_DIR=""
    persist_runtime_cleanup_journal || return 1
    return 0
  fi
  warn "无法完整清理 FPM socket 固定目录：$FPM_PIN_DIR"
  return 1
}

prepare_fpm_attested_endpoint() {
  local endpoint="$1" parent parent_resolved uid mode before after socket_inode before_links after_links current pin_token
  local inodes=() masters=()
  FPM_ATTESTED_ENDPOINT=""; FPM_ATTESTED_INODE=""; FPM_ATTESTED_PATH_IDENTITY=""; FPM_ATTESTED_MASTER_IDENTITY=""
  cleanup_fpm_endpoint_pin || return 1
  if [[ "$endpoint" == /* ]]; then
    [[ -S "$endpoint" && ! -L "$endpoint" ]] || return 1
    parent="$(dirname -- "$endpoint")"; parent_resolved="$(readlink -f -- "$parent" 2>/dev/null || true)"
    [[ "$parent_resolved" == "$parent" && -d "$parent" && ! -L "$parent" ]] || return 1
    validate_unix_socket_parent_chain "$parent" || return 1
    uid="$(stat -c '%u' -- "$parent")"; mode="$(stat -c '%a' -- "$parent")"
    [[ "$uid" == "0" && "$mode" =~ ^[0-7]{3,4}$ ]] || return 1
    if (( (8#$mode & 022) != 0 )); then (( (8#$mode & 01000) != 0 )) || return 1; fi
    before="$(stat -c '%d:%i' -- "$endpoint" 2>/dev/null || true)"
    [[ "$before" =~ ^[0-9]+:[0-9]+$ ]] || return 1
    mapfile -t inodes < <(unix_listener_inode "$endpoint")
    ((${#inodes[@]} == 1)) || return 1
    socket_inode="${inodes[0]}"
    mapfile -t masters < <(fpm_root_process_identities_for_socket_inode "$socket_inode" | LC_ALL=C sort -u)
    ((${#masters[@]} == 1)) || return 1
    before_links="$(stat -c '%h' -- "$endpoint" 2>/dev/null || true)"
    [[ "$before_links" =~ ^[0-9]+$ ]] || return 1
    pin_token="$(openssl rand -hex 12)" || return 1
    [[ "$pin_token" =~ ^[a-f0-9]{24}$ ]] || return 1
    FPM_PIN_DIR="$parent/.vsphp-xload-fpm-pin.$pin_token"
    FPM_PIN_SOCKET="$FPM_PIN_DIR/socket"
    persist_runtime_cleanup_journal || { FPM_PIN_DIR=""; FPM_PIN_SOCKET=""; return 1; }
    mkdir -m 0700 -- "$FPM_PIN_DIR" || { cleanup_fpm_endpoint_pin || true; return 1; }
    chmod 0700 -- "$FPM_PIN_DIR" || { cleanup_fpm_endpoint_pin || true; return 1; }
    [[ "$(stat -c '%u:%a' -- "$FPM_PIN_DIR" 2>/dev/null || true)" == "0:700" ]] || { cleanup_fpm_endpoint_pin || true; return 1; }
    ln -P -- "$endpoint" "$FPM_PIN_SOCKET" 2>/dev/null || { cleanup_fpm_endpoint_pin || true; return 1; }
    after="$(stat -c '%d:%i' -- "$FPM_PIN_SOCKET" 2>/dev/null || true)"
    after_links="$(stat -c '%h' -- "$FPM_PIN_SOCKET" 2>/dev/null || true)"
    [[ "$after" == "$before" && "$(stat -c '%d:%i' -- "$endpoint" 2>/dev/null || true)" == "$before" ]] || { cleanup_fpm_endpoint_pin || true; return 1; }
    [[ "$after_links" =~ ^[0-9]+$ && "$after_links" -eq $((before_links + 1)) ]] || { cleanup_fpm_endpoint_pin || true; return 1; }
    fpm_master_identity_holds_socket_inode "${masters[0]}" "$socket_inode" || { cleanup_fpm_endpoint_pin || true; return 1; }
    FPM_ATTESTED_ENDPOINT="$FPM_PIN_SOCKET"; FPM_ATTESTED_INODE="$socket_inode"; FPM_ATTESTED_PATH_IDENTITY="$before"; FPM_ATTESTED_MASTER_IDENTITY="${masters[0]}"
    return 0
  fi
  return 1
}

verify_fpm_attested_endpoint() {
  local original_endpoint="$1" inode_data
  local inodes=()
  [[ "$FPM_ATTESTED_INODE" =~ ^[0-9]+$ ]] || return 1
  fpm_master_identity_holds_socket_inode "$FPM_ATTESTED_MASTER_IDENTITY" "$FPM_ATTESTED_INODE" || return 1
  if [[ "$original_endpoint" == /* ]]; then
    inode_data="$(stat -c '%d:%i' -- "$FPM_PIN_SOCKET" 2>/dev/null || true)"
    [[ "$inode_data" == "$FPM_ATTESTED_PATH_IDENTITY" ]] || return 1
    [[ "$(stat -c '%d:%i' -- "$original_endpoint" 2>/dev/null || true)" == "$FPM_ATTESTED_PATH_IDENTITY" ]] || return 1
  else
    mapfile -t inodes < <(tcp_listener_inode "$original_endpoint")
    ((${#inodes[@]} == 1)) && [[ "${inodes[0]}" == "$FPM_ATTESTED_INODE" ]] || return 1
  fi
}

run_fpm_fastcgi_probe() {
  local endpoint="$1" timeout_seconds="$2"
  [[ "$(hash_or_absent "$FPM_CLIENT_FILE")" == "$FPM_CLIENT_SHA256" ]] || die 23 "FastCGI 客户端在验证前发生变化。"
  if ! prepare_fpm_attested_endpoint "$endpoint"; then
    RUN_RC=75; RUN_STDOUT=""; RUN_STDERR="FastCGI listener 无法关联到预期的 root PHP-FPM master"; RUN_ELAPSED_MS=0
    return 0
  fi
  run_timed_capture "$timeout_seconds" "$PHP_BIN" -n "$FPM_CLIENT_FILE" "$FPM_ATTESTED_ENDPOINT" "$PROBE_FILE" "$FPM_PROBE_NONCE" "${DOMAIN:-localhost}" "$timeout_seconds" "$FPM_CLIENT_MAX_BYTES" "$FPM_CLIENT_MAX_RECORDS"
  if ! verify_fpm_attested_endpoint "$endpoint"; then
    RUN_RC=75; RUN_STDOUT=""; RUN_STDERR="FastCGI listener 身份在探针期间发生变化"
  fi
  if ! cleanup_fpm_endpoint_pin; then
    RUN_RC=75; RUN_STDOUT=""; RUN_STDERR="FastCGI listener 固定路径清理失败"
  fi
  FPM_ATTESTED_ENDPOINT=""; FPM_ATTESTED_INODE=""; FPM_ATTESTED_PATH_IDENTITY=""; FPM_ATTESTED_MASTER_IDENTITY=""
  return 0
}

prepare_fpm_probe() {
  local kind="$1" nonce name encrypted_name uid mode links session_token
  cleanup_probe || die 23 "上一次 FPM 探针未能安全清理。"
  ensure_fpm_probe_root
  ensure_fpm_client
  session_token="$(openssl rand -hex 12)"
  [[ "$session_token" =~ ^[a-f0-9]{24}$ ]] || die 23 "无法生成可信 FPM 探针会话标识。"
  FPM_PROBE_DIR="$FPM_PROBE_ROOT/session.$session_token"
  persist_runtime_cleanup_journal || die 23 "无法持久化 FPM 探针清理日志。"
  mkdir -m 0711 -- "$FPM_PROBE_DIR" || die 23 "无法创建可信 FPM 探针目录。"
  chmod 0711 -- "$FPM_PROBE_DIR" || die 23 "无法设置可信 FPM 探针目录权限。"
  uid="$(stat -c '%u' -- "$FPM_PROBE_DIR")"; mode="$(stat -c '%a' -- "$FPM_PROBE_DIR")"
  [[ "$uid" == "0" && "$mode" == "711" && -d "$FPM_PROBE_DIR" && ! -L "$FPM_PROBE_DIR" ]] ||
    die 23 "可信 FPM 探针目录安全元数据校验失败。"
  nonce="$(openssl rand -hex 24)"
  name="vsphp-xload-probe-$(openssl rand -hex 12).php"
  [[ "$nonce" =~ ^[a-f0-9]{48}$ && "$name" =~ ^vsphp-xload-probe-[a-f0-9]{24}\.php$ ]] || die 23 "FPM 探针随机标识生成失败。"
  PROBE_FILE="$FPM_PROBE_DIR/$name"
  persist_runtime_cleanup_journal || die 23 "无法更新 FPM 探针清理日志。"
  if [[ "$kind" == "presence" ]]; then
    (umask 022; cat >"$PROBE_FILE" <<PHP
<?php
if (!hash_equals('${nonce}', (string)(\$_GET['nonce'] ?? ''))) { http_response_code(404); exit; }
echo extension_loaded('XLOAD') ? 'VSPHP_XLOAD_PRESENT' : 'VSPHP_XLOAD_ABSENT';
PHP
    ) || die 23 "无法创建可信 FPM 状态探针。"
  else
    encrypted_name="vsphp-xload-encrypted-probe-$(openssl rand -hex 12).php"
    [[ "$encrypted_name" =~ ^vsphp-xload-encrypted-probe-[a-f0-9]{24}\.php$ ]] || die 23 "FPM 加密探针随机标识生成失败。"
    FPM_ENCRYPTED_PROBE_FILE="$FPM_PROBE_DIR/$encrypted_name"
    persist_runtime_cleanup_journal || die 23 "无法更新 FPM 加密探针清理日志。"
    install -o root -g root -m 0644 "$ENCRYPTED_PROBE" "$FPM_ENCRYPTED_PROBE_FILE" || die 23 "无法创建真实 FPM 加密探针副本。"
    [[ "$(hash_or_absent "$FPM_ENCRYPTED_PROBE_FILE")" == "$ENCRYPTED_PROBE_SHA256" ]] || die 23 "真实 FPM 加密探针副本哈希校验失败。"
    (umask 022; cat >"$PROBE_FILE" <<PHP
<?php
if (!hash_equals('${nonce}', (string)(\$_GET['nonce'] ?? ''))) { http_response_code(404); exit; }
if (!extension_loaded('XLOAD')) { http_response_code(503); exit('XLOAD_MISSING'); }
require __DIR__ . '/${encrypted_name}';
if (!class_exists('AppPolicy', false)) { http_response_code(503); exit('XLOAD_DECRYPT_FAILED'); }
echo 'VSPHP_XLOAD_FPM_OK';
PHP
    ) || die 23 "无法创建可信 FPM 加密入口探针。"
  fi
  uid="$(stat -c '%u' -- "$PROBE_FILE")"; mode="$(stat -c '%a' -- "$PROBE_FILE")"; links="$(stat -c '%h' -- "$PROBE_FILE")"
  [[ "$uid" == "0" && "$mode" == "644" && "$links" == "1" && -f "$PROBE_FILE" && ! -L "$PROBE_FILE" ]] ||
    die 23 "临时 FPM 入口探针安全元数据校验失败。"
  if [[ -n "$FPM_ENCRYPTED_PROBE_FILE" ]]; then
    uid="$(stat -c '%u' -- "$FPM_ENCRYPTED_PROBE_FILE")"; mode="$(stat -c '%a' -- "$FPM_ENCRYPTED_PROBE_FILE")"; links="$(stat -c '%h' -- "$FPM_ENCRYPTED_PROBE_FILE")"
    [[ "$uid" == "0" && "$mode" == "644" && "$links" == "1" ]] || die 23 "临时 FPM 加密探针安全元数据校验失败。"
  fi
  FPM_PROBE_SHA256="$(hash_or_absent "$PROBE_FILE")"
  [[ "$FPM_PROBE_SHA256" =~ ^[a-f0-9]{64}$ ]] || die 23 "临时 FPM 入口探针哈希校验失败。"
  persist_runtime_cleanup_journal || die 23 "无法持久化 FPM 探针哈希清理日志。"
  sync_path "$PROBE_FILE" || die 23 "无法同步临时 FPM 探针。"
  if [[ -n "$FPM_ENCRYPTED_PROBE_FILE" ]]; then sync_path "$FPM_ENCRYPTED_PROBE_FILE" || die 23 "无法同步临时 FPM 加密探针。"; fi
  sync_path "$FPM_PROBE_DIR" || die 23 "无法同步临时 FPM 探针目录。"
  FPM_PROBE_NONCE="$nonce"
  FPM_PROBE_NAME="$name"
}

is_fpm_probe_token() {
  case "$1" in
    VSPHP_XLOAD_PRESENT|VSPHP_XLOAD_ABSENT|VSPHP_XLOAD_FPM_OK|XLOAD_MISSING|XLOAD_DECRYPT_FAILED) return 0 ;;
    *) return 1 ;;
  esac
}

fetch_fpm_probe() {
  local deadline remaining request_timeout candidate last_response="" endpoint
  FPM_RESPONSE=""
  if ! discover_fpm_listeners; then
    warn "无法从 PHP-FPM 生效配置中定位本机 FastCGI listener。"
    cleanup_probe || true
    return 1
  fi
  deadline=$((SECONDS + FPM_PROBE_BUDGET_SECONDS))
  while (( SECONDS < deadline )); do
    for endpoint in "${FPM_LISTEN_ENDPOINTS[@]}"; do
      remaining=$((deadline - SECONDS))
      (( remaining > 5 )) || break 2
      request_timeout="$FPM_PROBE_ATTEMPT_TIMEOUT_SECONDS"
      (( request_timeout <= remaining - 5 )) || request_timeout=$((remaining - 5))
      (( request_timeout >= 1 )) || break 2
      run_fpm_fastcgi_probe "$endpoint" "$request_timeout"
      candidate="$RUN_STDOUT"
      [[ -z "$candidate" ]] || last_response="$candidate"
      if [[ "$RUN_RC" -eq 0 ]] && is_fpm_probe_token "$candidate"; then
        FPM_RESPONSE="$candidate"
        if cleanup_probe; then return 0; fi
        FPM_RESPONSE=""
        return 1
      fi
    done
    remaining=$((deadline - SECONDS))
    (( remaining > FPM_PROBE_RETRY_DELAY_SECONDS + 5 )) || break
    sleep "$FPM_PROBE_RETRY_DELAY_SECONDS"
  done
  FPM_RESPONSE="$last_response"
  if ! cleanup_probe; then
    FPM_RESPONSE=""
    return 1
  fi
}

probe_fpm_presence() {
  prepare_fpm_probe presence
  fetch_fpm_probe
  [[ "$FPM_RESPONSE" == "VSPHP_XLOAD_PRESENT" || "$FPM_RESPONSE" == "VSPHP_XLOAD_ABSENT" ]]
}

verify_fpm_application() {
  prepare_fpm_probe decrypt
  fetch_fpm_probe
  [[ "$FPM_RESPONSE" == "VSPHP_XLOAD_FPM_OK" ]]
}

detect_cli_state() {
  run_cli_application_probe installed
  if [[ "$CLI_PROBE_RC" -eq 0 && "$CLI_PROBE_TOKEN" == "VSPHP_XLOAD_ABSENT" ]]; then
    CLI_STATE="MISSING"
  elif [[ "$CLI_PROBE_RC" -eq 0 && "$CLI_PROBE_TOKEN" == "VSPHP_XLOAD_COMPATIBLE" ]]; then
    CLI_STATE="COMPATIBLE"
  elif [[ "$CLI_PROBE_RC" =~ ^(70|73|132|134|136|139)$ ]] ||
       { [[ "$CLI_PROBE_RC" -eq 255 ]] && printf '%s\n' "$CLI_PROBE_STDERR" | grep -Fxq 'VSPHP_XLOAD_PROBE_FATAL'; }; then
    cli_probe_failure_text "CLI XLoad 单进程状态检查"
    CLI_STATE="INCOMPATIBLE"
  elif [[ "$CLI_MANAGED_TARGET" -eq 1 && "$LOADER_CONTENT_MATCH" -eq 0 ]] && has_xload_failure_evidence "$CLI_PROBE_STDERR"; then
    cli_probe_failure_text "CLI XLoad 单进程状态检查"
    CLI_STATE="INCOMPATIBLE"
  elif [[ "$CLI_PROBE_RC" -ne 0 ]]; then
    cli_probe_failure_text "CLI XLoad 单进程状态检查"
    CLI_STATE="UNREACHABLE"
  else
    cli_probe_failure_text "CLI XLoad 单进程状态检查"
    CLI_STATE="UNREACHABLE"
  fi
}

detect_fpm_state() {
  if ! probe_fpm_presence; then
    if [[ "$FPM_BASELINE_REPAIR" -eq 1 ]]; then
      warn "FPM 受管旧 Loader 已阻断当前探针，将在事务中自动替换并重新验证。"
      FPM_STATE="INCOMPATIBLE"
    else
      warn "FPM 状态探针无有效响应：${FPM_RESPONSE:0:400}"
      FPM_STATE="UNREACHABLE"
    fi
  elif [[ "$FPM_RESPONSE" == "VSPHP_XLOAD_ABSENT" ]]; then
    FPM_STATE="MISSING"
  elif verify_fpm_application; then
    FPM_STATE="COMPATIBLE"
  else
    warn "FPM 已加载 XLoad，但无法执行本批加密文件：${FPM_RESPONSE:0:400}"
    FPM_STATE="INCOMPATIBLE"
  fi
}

validate_config_targets() {
  if [[ "$CLI_STATE" == "MISSING" ]] && has_unmanaged_xload_directive "$CLI_CONFIG_TARGET"; then
    die 20 "CLI 配置已有非本安装器管理的 XLoad 指令，但扩展未正常加载；已停止且未修改。"
  fi
  if [[ "$FPM_STATE" == "MISSING" ]] && has_unmanaged_xload_directive "$FPM_CONFIG_TARGET"; then
    die 20 "FPM 配置已有非本安装器管理的 XLoad 指令，但扩展未正常加载；已停止且未修改。"
  fi
}

trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

require_root
case "$ACTION" in
  install) ensure_runtime_dependencies ;;
  check)
    require_offline_commands "检查模式" awk basename cat chmod chown cp cut date dirname file find flock getfacl getfattr grep head id install ldd mkdir mktemp mv openssl readlink rm rmdir sed sha256sum sleep sort stat tail timeout tr uname wc sync
    ;;
  rollback)
    require_offline_commands "紧急回滚" awk basename chmod chown cp date dirname find flock grep id install mkdir mktemp mv readlink rm rmdir sed sha256sum sleep sort stat timeout tr wc getfacl getfattr sync
    rollback_saved "$TRANSACTION"
    exit 0
    ;;
esac
SITE_ROOT="$(canonical_dir "$SITE_ROOT")"

[[ -f "$MANIFEST" && ! -L "$MANIFEST" ]] || die 13 "Loader 哈希清单缺失或不安全：$MANIFEST"
[[ "$(sha256sum "$MANIFEST" | awk '{print $1}')" == "$MANIFEST_SHA256" ]] || die 13 "Loader 哈希清单被修改，已拒绝安装。"
safe_asset_file "$ENCRYPTED_PROBE"
[[ "$(sha256sum "$ENCRYPTED_PROBE" | awk '{print $1}')" == "$ENCRYPTED_PROBE_SHA256" ]] || die 13 "XLoad 加密探针被修改，已拒绝安装。"

acquire_main_lock 20 "另一项 XLoad 安装任务正在运行。"
recover_incomplete_transactions
stage_verified_control_files "$MANIFEST" "$ENCRYPTED_PROBE"

discover_php
run_timed_capture 15 "$PHP_BIN" -n -r 'echo PHP_VERSION,"|",PHP_VERSION_ID,"|",PHP_MAJOR_VERSION,"|",PHP_MINOR_VERSION,"|",(PHP_ZTS ? 1 : 0),"|",(PHP_INT_SIZE * 8);'
if [[ "$RUN_RC" -ne 0 ]]; then
  timed_failure_text "PHP 运行时元数据读取"
  die 10 "无法安全读取 PHP 版本、线程模式和位数。"
fi
IFS='|' read -r PHP_VERSION PHP_VERSION_ID PHP_MAJOR PHP_MINOR PHP_ZTS_VALUE PHP_BITS <<<"$RUN_STDOUT"
[[ "$PHP_VERSION_ID" =~ ^[0-9]+$ && "$PHP_VERSION_ID" -ge 80100 ]] || die 10 "只支持 PHP 8.1 以上：当前 $PHP_VERSION"
[[ "$PHP_ZTS_VALUE" == "0" ]] || die 10 "当前是 ZTS 版 PHP；内置公开 Loader 为 NTS，已拒绝装错版本。"
[[ "$PHP_BITS" == "64" ]] || die 10 "当前是 32 位 PHP；本发行包只内置 x86_64 Loader。"
[[ "$(uname -s)" == "Linux" ]] || die 10 "自动安装只支持 Linux。"
case "$(uname -m)" in x86_64|amd64) ;; *) die 10 "当前 CPU 架构不受内置 Loader 支持：$(uname -m)" ;; esac
if ldd --version 2>&1 | grep -qi musl; then die 10 "当前是 musl/Alpine，不能加载内置 glibc Loader。"; fi

PHP_CODE="${PHP_MAJOR}${PHP_MINOR}"
ASSET_NAME="XLoader_Lin_php${PHP_CODE}_nts_x64.so"
ASSET_FILE="$ASSET_DIR/$ASSET_NAME"
EXPECTED_HASH="$(awk -v file="$ASSET_NAME" '$2==file {print $1}' "$MANIFEST")"
EXPECTED_SIZE="$(awk -v file="$ASSET_NAME" '$2==file {print $3}' "$MANIFEST")"
[[ "$EXPECTED_HASH" =~ ^[a-f0-9]{64}$ && "$EXPECTED_SIZE" =~ ^[0-9]+$ ]] || die 10 "PHP ${PHP_MAJOR}.${PHP_MINOR} 不在内置 Loader 支持矩阵。"
safe_asset_file "$ASSET_FILE"
[[ "$(sha256sum "$ASSET_FILE" | awk '{print $1}')" == "$EXPECTED_HASH" ]] || die 13 "Loader SHA-256 校验失败：$ASSET_NAME"
[[ "$(stat -c '%s' "$ASSET_FILE")" == "$EXPECTED_SIZE" ]] || die 13 "Loader 大小校验失败：$ASSET_NAME"
stage_verified_loader "$ASSET_FILE"
safe_asset_file "$ASSET_FILE"
file "$ASSET_FILE" | grep -Eq 'ELF 64-bit LSB shared object.*x86-64' || die 13 "Loader ELF/架构不正确：$ASSET_NAME"
run_timed_capture 15 ldd "$ASSET_FILE"
if [[ "$RUN_RC" -ne 0 ]]; then
  timed_failure_text "Loader 动态依赖检查"
  die 13 "无法安全完成 Loader 动态依赖检查。"
fi
if printf '%s\n%s\n' "$RUN_STDOUT" "$RUN_STDERR" | grep -q 'not found'; then
  printf '%s\n%s\n' "$RUN_STDOUT" "$RUN_STDERR" >&2
  die 13 "Loader 存在未满足的动态依赖。"
fi

discover_domain_and_vhost
discover_fpm
discover_cli_ini_target
discover_fpm_ini_target
LOADER_TARGET="/opt/vsphp/xload/php${PHP_CODE}/nts/x86_64/$ASSET_NAME"
validate_managed_markers "$CLI_CONFIG_TARGET"
if [[ "$FPM_CONFIG_TARGET" != "$CLI_CONFIG_TARGET" ]]; then
  validate_managed_markers "$FPM_CONFIG_TARGET"
fi
if [[ -e "$LOADER_TARGET" || -L "$LOADER_TARGET" ]]; then
  safe_asset_file "$LOADER_TARGET"
fi
if [[ "$(hash_or_absent "$LOADER_TARGET")" == "$EXPECTED_HASH" ]]; then LOADER_CONTENT_MATCH=1; fi
if config_references_loader "$CLI_CONFIG_TARGET" "$LOADER_TARGET"; then CLI_USES_TARGET=1; fi
if config_references_loader "$FPM_CONFIG_TARGET" "$LOADER_TARGET"; then FPM_USES_TARGET=1; fi
if managed_config_references_loader "$CLI_CONFIG_TARGET" "$LOADER_TARGET"; then CLI_MANAGED_TARGET=1; fi
if managed_config_references_loader "$FPM_CONFIG_TARGET" "$LOADER_TARGET"; then FPM_MANAGED_TARGET=1; fi

info "站点：$SITE_ROOT"
info "PHP：$PHP_VERSION · NTS · x86_64"
info "CLI 配置：$CLI_CONFIG_TARGET"
info "FPM 配置：$FPM_CONFIG_TARGET"
info "Loader：$ASSET_NAME"
info "FPM：$SERVICE_VALUE"

if ! fpm_config_test; then
  if [[ "$FPM_MANAGED_TARGET" -eq 1 && "$LOADER_CONTENT_MATCH" -eq 0 ]] &&
     has_xload_failure_evidence "$RUN_STDOUT"$'\n'"$RUN_STDERR"; then
    FPM_BASELINE_REPAIR=1
    warn "当前 php-fpm 配置检查被 VSPHP 受管旧/损坏 Loader 阻断，将先用内置 Loader 预检，再事务化修复。"
  else
    timed_failure_text "php-fpm 配置检查"
    die 21 "当前 php-fpm 配置检查失败，安装器未修改系统。"
  fi
fi
if ! fpm_is_active; then
  timed_failure_text "PHP-FPM 运行状态检查"
  die 22 "当前 PHP-FPM 未运行，安装器未修改系统。"
fi

STAGE="detect-existing"
detect_cli_state
detect_fpm_state
info "CLI XLoad 状态：$CLI_STATE"
info "FPM XLoad 状态：$FPM_STATE"
validate_config_targets

if [[ "$ACTION" == "check" ]]; then
  [[ "$CLI_STATE" == "COMPATIBLE" ]] || die 20 "CLI XLoad 检查未通过：$CLI_STATE"
  [[ "$FPM_STATE" == "COMPATIBLE" ]] || die 23 "FPM XLoad 检查未通过：$FPM_STATE"
  if [[ "$CLI_MANAGED_TARGET" -eq 1 || "$FPM_MANAGED_TARGET" -eq 1 ]]; then
    [[ "$LOADER_CONTENT_MATCH" -eq 1 ]] || die 13 "受管 Loader 与当前发行包哈希不一致，请运行安装命令自动升级。"
  fi
  ok "XLoad CLI、PHP-FPM 和加密文件三重检查全部通过。"
  exit 0
fi

[[ "$CLI_STATE" == "MISSING" ]] && CLI_NEEDS_CONFIG=1
[[ "$FPM_STATE" == "MISSING" ]] && FPM_NEEDS_CONFIG=1

case "$CLI_STATE" in
  COMPATIBLE|MISSING) ;;
  INCOMPATIBLE)
    [[ "$CLI_MANAGED_TARGET" -eq 1 && "$LOADER_CONTENT_MATCH" -eq 0 ]] ||
      die 20 "CLI 已加载不兼容的 XLoad，且不是可自动升级的 VSPHP 受管旧版本；安装器未修改配置。"
    warn "检测到 CLI 使用 VSPHP 受管旧 Loader，将事务化自动升级。"
    ;;
  *) die 20 "CLI XLoad 状态无法可靠确认：${CLI_STATE}；安装器未修改配置。" ;;
esac
case "$FPM_STATE" in
  COMPATIBLE|MISSING) ;;
  INCOMPATIBLE)
    [[ "$FPM_MANAGED_TARGET" -eq 1 && "$LOADER_CONTENT_MATCH" -eq 0 ]] ||
      die 23 "FPM 已加载不兼容的 XLoad，且不是可自动升级的 VSPHP 受管旧版本；安装器未修改配置。"
    warn "检测到 FPM 使用 VSPHP 受管旧 Loader，将事务化自动升级。"
    ;;
  *) die 23 "FPM XLoad 状态无法可靠确认：${FPM_STATE}；安装器未修改配置。" ;;
esac

if [[ "$CLI_CONFIG_TARGET" == "$FPM_CONFIG_TARGET" && "$CLI_STATE" != "$FPM_STATE" ]]; then
  case "$CLI_STATE:$FPM_STATE" in
    COMPATIBLE:INCOMPATIBLE|INCOMPATIBLE:COMPATIBLE)
      [[ "$CLI_MANAGED_TARGET" -eq 1 && "$FPM_MANAGED_TARGET" -eq 1 && "$LOADER_CONTENT_MATCH" -eq 0 ]] ||
        die 20 "CLI 与 FPM 共用同一配置文件但 XLoad 状态不一致；已停止且未修改。"
      ;;
    *) die 20 "CLI 与 FPM 共用同一配置文件但 XLoad 状态不一致；已停止且未修改。" ;;
  esac
fi

plan_loader_actions
if [[ "$LOADER_NEEDS_INSTALL" -eq 1 && -f "$LOADER_TARGET" ]]; then
  validate_existing_loader_security "$LOADER_TARGET"
fi

if [[ "$CLI_STATE" == "COMPATIBLE" && "$FPM_STATE" == "COMPATIBLE" && "$LOADER_NEEDS_INSTALL" -eq 0 ]]; then
  ok "已存在兼容 XLOAD；CLI、PHP-FPM、加密文件验证通过，无需重复安装或重启。"
  exit 0
fi

STAGE="preflight"
verify_cli_application preflight || die 20 "内置 Loader 预检失败，尚未修改系统。"
ok "内置 Loader 隔离预检通过。"

TX_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$-$(openssl rand -hex 4)"
TX_PREP_DIR="$STATE_ROOT/transactions/.prepare.$TX_ID"
TX_DIR="$STATE_ROOT/transactions/$TX_ID"
install -d -o root -g root -m 0700 "$TX_PREP_DIR"
CLI_CONFIG_BEFORE_SHA256="$(hash_or_absent "$CLI_CONFIG_TARGET")"
FPM_CONFIG_BEFORE_SHA256="$(hash_or_absent "$FPM_CONFIG_TARGET")"
LOADER_BEFORE_SHA256="$(hash_or_absent "$LOADER_TARGET")"
CLI_CONFIG_BEFORE_SECURITY_META="$(security_meta_or_absent "$CLI_CONFIG_TARGET")"
FPM_CONFIG_BEFORE_SECURITY_META="$(security_meta_or_absent "$FPM_CONFIG_TARGET")"
LOADER_BEFORE_SECURITY_META="$(security_meta_or_absent "$LOADER_TARGET")"
CLI_CONFIG_WILL_CHANGE="$CLI_NEEDS_CONFIG"
if [[ "$FPM_NEEDS_CONFIG" -eq 1 && ( "$FPM_CONFIG_TARGET" != "$CLI_CONFIG_TARGET" || "$CLI_NEEDS_CONFIG" -eq 0 ) ]]; then
  FPM_CONFIG_WILL_CHANGE=1
else
  FPM_CONFIG_WILL_CHANGE=0
fi
if [[ -f "$CLI_CONFIG_TARGET" ]]; then CLI_CONFIG_EXISTED=1; cp -a -- "$CLI_CONFIG_TARGET" "$TX_PREP_DIR/cli-config.original"; fi
if [[ "$FPM_CONFIG_TARGET" == "$CLI_CONFIG_TARGET" ]]; then
  FPM_CONFIG_EXISTED="$CLI_CONFIG_EXISTED"
elif [[ -f "$FPM_CONFIG_TARGET" ]]; then
  FPM_CONFIG_EXISTED=1
  cp -a -- "$FPM_CONFIG_TARGET" "$TX_PREP_DIR/fpm-config.original"
fi
if [[ "$LOADER_CHANGED" -eq 1 && -f "$LOADER_TARGET" ]]; then
  LOADER_EXISTED=1
  cp -a -- "$LOADER_TARGET" "$TX_PREP_DIR/loader.original"
fi
validate_snapshot_against_baseline "CLI 配置" "$TX_PREP_DIR/cli-config.original" "$CLI_CONFIG_EXISTED" "$CLI_CONFIG_BEFORE_SHA256" "$CLI_CONFIG_BEFORE_SECURITY_META"
if [[ "$FPM_CONFIG_TARGET" != "$CLI_CONFIG_TARGET" ]]; then
  validate_snapshot_against_baseline "FPM 配置" "$TX_PREP_DIR/fpm-config.original" "$FPM_CONFIG_EXISTED" "$FPM_CONFIG_BEFORE_SHA256" "$FPM_CONFIG_BEFORE_SECURITY_META"
fi
if [[ "$LOADER_CHANGED" -eq 1 ]]; then
  validate_snapshot_against_baseline "Loader" "$TX_PREP_DIR/loader.original" "$LOADER_EXISTED" "$LOADER_BEFORE_SHA256" "$LOADER_BEFORE_SECURITY_META"
fi
if [[ "$CLI_CONFIG_WILL_CHANGE" -eq 1 ]]; then
  build_managed_config_image "$CLI_CONFIG_TARGET" "$TX_PREP_DIR/cli-config.target"
  CLI_CONFIG_TARGET_SHA256="$(hash_or_absent "$TX_PREP_DIR/cli-config.target")"
  CLI_CONFIG_TARGET_SECURITY_META="$(security_meta_or_absent "$TX_PREP_DIR/cli-config.target")"
else
  CLI_CONFIG_TARGET_SHA256="$CLI_CONFIG_BEFORE_SHA256"
  CLI_CONFIG_TARGET_SECURITY_META="$CLI_CONFIG_BEFORE_SECURITY_META"
fi
if [[ "$FPM_CONFIG_WILL_CHANGE" -eq 1 ]]; then
  build_managed_config_image "$FPM_CONFIG_TARGET" "$TX_PREP_DIR/fpm-config.target"
  FPM_CONFIG_TARGET_SHA256="$(hash_or_absent "$TX_PREP_DIR/fpm-config.target")"
  FPM_CONFIG_TARGET_SECURITY_META="$(security_meta_or_absent "$TX_PREP_DIR/fpm-config.target")"
else
  FPM_CONFIG_TARGET_SHA256="$FPM_CONFIG_BEFORE_SHA256"
  FPM_CONFIG_TARGET_SECURITY_META="$FPM_CONFIG_BEFORE_SECURITY_META"
fi
if [[ "$LOADER_CHANGED" -eq 1 ]]; then
  loader_parent="$(dirname -- "$LOADER_TARGET")"
  LOADER_EXISTING_ANCESTOR="$(find_loader_existing_ancestor "$LOADER_TARGET")" ||
    die 13 "无法确定 Loader 目标的安全既存祖先目录：$loader_parent"
  validate_loader_existing_ancestor "$LOADER_TARGET" "$LOADER_EXISTING_ANCESTOR" ||
    die 13 "Loader 目标的既存祖先目录所有权或权限不安全：$LOADER_EXISTING_ANCESTOR"
  if [[ "$LOADER_EXISTING_ANCESTOR" == "$loader_parent" ]]; then
    LOADER_PARENT_EXISTED=1
  else
    LOADER_PARENT_EXISTED=0
  fi
  install -o root -g root -m 0644 "$ASSET_FILE" "$TX_PREP_DIR/loader.target"
  if [[ -r /sys/fs/selinux/enforce ]]; then
    loader_context="$(matchpathcon -n "$LOADER_TARGET")"
    [[ -n "$loader_context" && "$loader_context" != *$'\n'* && "$loader_context" =~ ^[A-Za-z0-9_:.+-]+$ ]] ||
      die 13 "无法确定 Loader 目标的 SELinux context：$LOADER_TARGET"
    chcon "$loader_context" "$TX_PREP_DIR/loader.target" || die 13 "无法为 Loader 目标镜像设置 SELinux context。"
  fi
  LOADER_TARGET_SHA256="$(hash_or_absent "$TX_PREP_DIR/loader.target")"
  LOADER_TARGET_SECURITY_META="$(security_meta_or_absent "$TX_PREP_DIR/loader.target")"
  [[ "$LOADER_TARGET_SHA256" == "$EXPECTED_HASH" ]] || die 13 "Loader 目标镜像哈希校验失败。"
else
  LOADER_TARGET_SHA256="$LOADER_BEFORE_SHA256"
  LOADER_TARGET_SECURITY_META="$LOADER_BEFORE_SECURITY_META"
fi
write_fpm_config_args_file "$TX_PREP_DIR/fpm-config.args"
cat >"$TX_PREP_DIR/state.env" <<EOF
CLI_CONFIG_TARGET=$CLI_CONFIG_TARGET
CLI_CONFIG_EXISTED=$CLI_CONFIG_EXISTED
CLI_CONFIG_CHANGED=$CLI_CONFIG_WILL_CHANGE
FPM_CONFIG_TARGET=$FPM_CONFIG_TARGET
FPM_CONFIG_EXISTED=$FPM_CONFIG_EXISTED
LOADER_TARGET=$LOADER_TARGET
LOADER_EXISTED=$LOADER_EXISTED
LOADER_CHANGED=$LOADER_CHANGED
LOADER_PARENT_EXISTED=$LOADER_PARENT_EXISTED
LOADER_EXISTING_ANCESTOR=$LOADER_EXISTING_ANCESTOR
CLI_CONFIG_BEFORE_SHA256=$CLI_CONFIG_BEFORE_SHA256
CLI_CONFIG_BEFORE_SECURITY_META=$CLI_CONFIG_BEFORE_SECURITY_META
FPM_CONFIG_BEFORE_SHA256=$FPM_CONFIG_BEFORE_SHA256
FPM_CONFIG_BEFORE_SECURITY_META=$FPM_CONFIG_BEFORE_SECURITY_META
LOADER_BEFORE_SHA256=$LOADER_BEFORE_SHA256
LOADER_BEFORE_SECURITY_META=$LOADER_BEFORE_SECURITY_META
FPM_BIN=$FPM_BIN
SERVICE_KIND=$SERVICE_KIND
SERVICE_VALUE=$SERVICE_VALUE
FPM_CONFIG_CHANGED=$FPM_CONFIG_WILL_CHANGE
FPM_RESTART_REQUIRED=$FPM_RESTART_REQUIRED
FPM_CONFIG_ARGS_REQUIRED=1
EOF
chmod 0600 "$TX_PREP_DIR/state.env"
cat >"$TX_PREP_DIR/recovery.env" <<EOF
FORMAT_VERSION=2
CLI_CONFIG_TARGET=$CLI_CONFIG_TARGET
CLI_CONFIG_EXISTED=$CLI_CONFIG_EXISTED
CLI_CONFIG_WILL_CHANGE=$CLI_CONFIG_WILL_CHANGE
CLI_CONFIG_BEFORE_SHA256=$CLI_CONFIG_BEFORE_SHA256
CLI_CONFIG_TARGET_SHA256=$CLI_CONFIG_TARGET_SHA256
CLI_CONFIG_BEFORE_SECURITY_META=$CLI_CONFIG_BEFORE_SECURITY_META
CLI_CONFIG_TARGET_SECURITY_META=$CLI_CONFIG_TARGET_SECURITY_META
FPM_CONFIG_TARGET=$FPM_CONFIG_TARGET
FPM_CONFIG_EXISTED=$FPM_CONFIG_EXISTED
FPM_CONFIG_WILL_CHANGE=$FPM_CONFIG_WILL_CHANGE
FPM_CONFIG_BEFORE_SHA256=$FPM_CONFIG_BEFORE_SHA256
FPM_CONFIG_TARGET_SHA256=$FPM_CONFIG_TARGET_SHA256
FPM_CONFIG_BEFORE_SECURITY_META=$FPM_CONFIG_BEFORE_SECURITY_META
FPM_CONFIG_TARGET_SECURITY_META=$FPM_CONFIG_TARGET_SECURITY_META
LOADER_TARGET=$LOADER_TARGET
LOADER_EXISTED=$LOADER_EXISTED
LOADER_WILL_CHANGE=$LOADER_CHANGED
LOADER_PARENT_EXISTED=$LOADER_PARENT_EXISTED
LOADER_EXISTING_ANCESTOR=$LOADER_EXISTING_ANCESTOR
LOADER_BEFORE_SHA256=$LOADER_BEFORE_SHA256
LOADER_TARGET_SHA256=$LOADER_TARGET_SHA256
LOADER_BEFORE_SECURITY_META=$LOADER_BEFORE_SECURITY_META
LOADER_TARGET_SECURITY_META=$LOADER_TARGET_SECURITY_META
FPM_BIN=$FPM_BIN
SERVICE_KIND=$SERVICE_KIND
SERVICE_VALUE=$SERVICE_VALUE
FPM_RESTART_REQUIRED=$FPM_RESTART_REQUIRED
FPM_CONFIG_ARGS_REQUIRED=1
EOF
chmod 0600 "$TX_PREP_DIR/recovery.env"
while IFS= read -r -d '' value; do sync_path "$value" || die 24 "事务准备文件无法同步到磁盘：$value"; done < <(find "$TX_PREP_DIR" -maxdepth 1 -type f -print0)
write_tx_phase "$TX_PREP_DIR" PREPARED
[[ ! -e "$TX_DIR" && ! -L "$TX_DIR" ]] || die 24 "事务 ID 冲突：$TX_DIR"
mv -T -- "$TX_PREP_DIR" "$TX_DIR"
TX_PREP_DIR=""
sync_path "$STATE_ROOT/transactions" || die 24 "事务目录重命名后无法同步到磁盘。"
baseline_conflict=0
if [[ "$CLI_CONFIG_WILL_CHANGE" -eq 1 ]] &&
   [[ "$(hash_or_absent "$CLI_CONFIG_TARGET")" != "$CLI_CONFIG_BEFORE_SHA256" || "$(security_meta_or_absent "$CLI_CONFIG_TARGET")" != "$CLI_CONFIG_BEFORE_SECURITY_META" ]]; then
  baseline_conflict=1
fi
if [[ "$FPM_CONFIG_WILL_CHANGE" -eq 1 ]] &&
   [[ "$(hash_or_absent "$FPM_CONFIG_TARGET")" != "$FPM_CONFIG_BEFORE_SHA256" || "$(security_meta_or_absent "$FPM_CONFIG_TARGET")" != "$FPM_CONFIG_BEFORE_SECURITY_META" ]]; then
  baseline_conflict=1
fi
if [[ "$LOADER_CHANGED" -eq 1 ]] &&
   [[ "$(hash_or_absent "$LOADER_TARGET")" != "$LOADER_BEFORE_SHA256" || "$(security_meta_or_absent "$LOADER_TARGET")" != "$LOADER_BEFORE_SECURITY_META" ]]; then
  baseline_conflict=1
fi
if [[ "$LOADER_CHANGED" -eq 1 ]] &&
   ! validate_loader_existing_ancestor "$LOADER_TARGET" "$LOADER_EXISTING_ANCESTOR"; then
  baseline_conflict=1
fi
if [[ "$LOADER_CHANGED" -eq 1 && "$LOADER_PARENT_EXISTED" -eq 0 ]] &&
   ! loader_missing_chain_is_absent "$LOADER_TARGET" "$LOADER_EXISTING_ANCESTOR"; then
  baseline_conflict=1
fi
if [[ "$baseline_conflict" -eq 1 ]]; then
  write_tx_phase "$TX_DIR" CONFLICT
  die 24 "事务准备期间检测到外部文件改动，已停止且未覆盖任何目标文件：$TX_DIR"
fi
CHANGED=1
write_tx_phase "$TX_DIR" MUTATING

STAGE="install-loader"
if [[ "$LOADER_NEEDS_INSTALL" -eq 1 ]]; then
  loader_parent="$(dirname -- "$LOADER_TARGET")"
  validate_loader_existing_ancestor "$LOADER_TARGET" "$LOADER_EXISTING_ANCESTOR" ||
    die 13 "Loader 目标目录链在写入前不再安全：$LOADER_EXISTING_ANCESTOR"
  if [[ "$LOADER_PARENT_EXISTED" -eq 1 ]]; then
    [[ -d "$loader_parent" && ! -L "$loader_parent" ]] || die 13 "Loader 目标父目录在事务期间发生变化：$loader_parent"
  else
    if ! loader_missing_chain_is_absent "$LOADER_TARGET" "$LOADER_EXISTING_ANCESTOR"; then
      write_tx_phase "$TX_DIR" CONFLICT
      CHANGED=0
      die 24 "Loader 目标目录链在事务期间被外部创建；已停止且未删除外部目录。"
    fi
    if create_loader_parent_tree "$LOADER_TARGET" "$LOADER_EXISTING_ANCESTOR"; then
      :
    else
      loader_dir_rc=$?
      if [[ "$loader_dir_rc" -eq 1 ]]; then
        write_tx_phase "$TX_DIR" RECOVERED_NOOP
        CHANGED=0
        die 24 "Loader 多层目标目录创建失败，已清理本次新建目录；未覆盖站点或 PHP 配置。"
      fi
      die 24 "Loader 多层目标目录创建失败且目录清理不完整；恢复引擎将继续核对并清理。"
    fi
  fi
  atomic_replace_file "$TX_DIR/loader.target" "$LOADER_TARGET" || die 13 "Loader 原子安装失败。"
  [[ "$(hash_or_absent "$LOADER_TARGET")" == "$LOADER_TARGET_SHA256" ]] || die 13 "Loader 安装后哈希校验失败。"
  [[ "$(security_meta_or_absent "$LOADER_TARGET")" == "$LOADER_TARGET_SECURITY_META" ]] || die 13 "Loader 安装后安全元数据校验失败。"
fi

STAGE="write-config"
if [[ "$CLI_NEEDS_CONFIG" -eq 1 ]]; then
  atomic_replace_file "$TX_DIR/cli-config.target" "$CLI_CONFIG_TARGET" || die 20 "CLI 配置原子写入失败。"
  [[ "$(security_meta_or_absent "$CLI_CONFIG_TARGET")" == "$CLI_CONFIG_TARGET_SECURITY_META" ]] || die 20 "CLI 配置写入后安全元数据校验失败。"
  [[ "$CLI_CONFIG_TARGET" != "$FPM_CONFIG_TARGET" ]] || FPM_CONFIG_TOUCHED=1
fi
if [[ "$FPM_NEEDS_CONFIG" -eq 1 && ( "$FPM_CONFIG_TARGET" != "$CLI_CONFIG_TARGET" || "$CLI_NEEDS_CONFIG" -eq 0 ) ]]; then
  atomic_replace_file "$TX_DIR/fpm-config.target" "$FPM_CONFIG_TARGET" || die 20 "FPM 配置原子写入失败。"
  [[ "$(security_meta_or_absent "$FPM_CONFIG_TARGET")" == "$FPM_CONFIG_TARGET_SECURITY_META" ]] || die 20 "FPM 配置写入后安全元数据校验失败。"
  FPM_CONFIG_TOUCHED=1
fi

STAGE="fpm-config-test"
if ! fpm_config_test; then
  timed_failure_text "安装后 php-fpm 配置检查"
  die 21 "安装后 php-fpm 配置检查失败。"
fi

if [[ "$FPM_RESTART_REQUIRED" -eq 1 ]]; then
  STAGE="restart-fpm"
  FPM_RESTART_ATTEMPTED=1
  if ! restart_fpm; then
    timed_failure_text "PHP-FPM 重启"
    die 22 "PHP-FPM 自动重启失败。"
  fi
  if ! fpm_is_active; then
    timed_failure_text "PHP-FPM 重启后状态检查"
    die 22 "PHP-FPM 重启后未处于运行状态。"
  fi
fi

STAGE="verify-cli"
verify_cli_application installed || die 20 "安装后 CLI 无法执行本批加密文件。"

STAGE="verify-fpm"
verify_fpm_application || die 23 "安装后真实 FPM 加密探针失败。"

STAGE="commit"
printf '%s' "$CLI_PROBE_STDOUT" >"$TX_DIR/cli-probe.stdout"
printf '%s' "$CLI_PROBE_STDERR" >"$TX_DIR/cli-probe.stderr"
chmod 0600 "$TX_DIR/cli-probe.stdout" "$TX_DIR/cli-probe.stderr"
cat >>"$TX_DIR/state.env" <<EOF
CLI_CONFIG_INSTALLED_SHA256=$(hash_or_absent "$CLI_CONFIG_TARGET")
FPM_CONFIG_INSTALLED_SHA256=$(hash_or_absent "$FPM_CONFIG_TARGET")
LOADER_INSTALLED_SHA256=$(hash_or_absent "$LOADER_TARGET")
CLI_CONFIG_INSTALLED_META=$(meta_or_absent "$CLI_CONFIG_TARGET")
FPM_CONFIG_INSTALLED_META=$(meta_or_absent "$FPM_CONFIG_TARGET")
LOADER_INSTALLED_META=$(meta_or_absent "$LOADER_TARGET")
CLI_CONFIG_INSTALLED_SECURITY_META=$(security_meta_or_absent "$CLI_CONFIG_TARGET")
FPM_CONFIG_INSTALLED_SECURITY_META=$(security_meta_or_absent "$FPM_CONFIG_TARGET")
LOADER_INSTALLED_SECURITY_META=$(security_meta_or_absent "$LOADER_TARGET")
EOF
chmod 0600 "$TX_DIR/state.env"
cat >"$TX_DIR/VERIFICATION.txt" <<EOF
transaction=$TX_ID
php=$PHP_VERSION
php_binary=$PHP_BIN
php_zts=$PHP_ZTS_VALUE
php_bits=$PHP_BITS
loader=$LOADER_TARGET
loader_sha256=$EXPECTED_HASH
loader_before_sha256=$LOADER_BEFORE_SHA256
loader_after_sha256=$(hash_or_absent "$LOADER_TARGET")
loader_changed=$LOADER_CHANGED
cli_config=$CLI_CONFIG_TARGET
cli_config_before_sha256=$CLI_CONFIG_BEFORE_SHA256
cli_config_after_sha256=$(hash_or_absent "$CLI_CONFIG_TARGET")
fpm_config=$FPM_CONFIG_TARGET
fpm_config_before_sha256=$FPM_CONFIG_BEFORE_SHA256
fpm_config_after_sha256=$(hash_or_absent "$FPM_CONFIG_TARGET")
cli_config_security_meta=$(security_meta_or_absent "$CLI_CONFIG_TARGET")
fpm_config_security_meta=$(security_meta_or_absent "$FPM_CONFIG_TARGET")
loader_security_meta=$(security_meta_or_absent "$LOADER_TARGET")
fpm=$SERVICE_VALUE
cli_config_changed=$CLI_NEEDS_CONFIG
fpm_config_changed=$FPM_NEEDS_CONFIG
fpm_config_touched=$FPM_CONFIG_TOUCHED
fpm_restart_required=$FPM_RESTART_REQUIRED
fpm_restart_attempted=$FPM_RESTART_ATTEMPTED
cli_probe_mode=single-process
cli_application_probe_rc=$CLI_PROBE_RC
cli_application_probe_elapsed_ms=$CLI_PROBE_ELAPSED_MS
cli_application_probe_token=$CLI_PROBE_TOKEN
cli_application_probe_stdout_bytes=$(LC_ALL=C printf '%s' "$CLI_PROBE_STDOUT" | wc -c | tr -d ' ')
cli_application_probe_stdout_sha256=$(printf '%s' "$CLI_PROBE_STDOUT" | sha256sum | awk '{print $1}')
cli_application_probe_stderr_bytes=$(LC_ALL=C printf '%s' "$CLI_PROBE_STDERR" | wc -c | tr -d ' ')
cli_application_probe_stderr_sha256=$(printf '%s' "$CLI_PROBE_STDERR" | sha256sum | awk '{print $1}')
fpm_probe_token=$FPM_RESPONSE
cli=PASS
fpm=PASS
encrypted_application_probe=PASS
EOF
chmod 0600 "$TX_DIR/VERIFICATION.txt"
for value in "$TX_DIR/cli-probe.stdout" "$TX_DIR/cli-probe.stderr" "$TX_DIR/state.env" "$TX_DIR/VERIFICATION.txt"; do
  sync_path "$value" || die 24 "提交证据无法同步到磁盘：$value"
done
write_tx_phase "$TX_DIR" COMMITTED
COMMITTED=1
ok "自动安装完成：CLI、PHP-FPM、加密文件三重验证通过。"
ok "客户无需手动修改 php.ini。事务与回滚记录：$TX_DIR"
if [[ -n "$DOMAIN" ]]; then info "现在打开：https://$DOMAIN/install.php"; fi

