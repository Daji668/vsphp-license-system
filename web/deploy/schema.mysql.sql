CREATE TABLE `audit_logs` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `admin_id` int(10) unsigned DEFAULT NULL,
  `action` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `detail` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` bigint(20) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_audit_logs_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `binary_integrity_captures` (
  `app_id` bigint(20) unsigned NOT NULL,
  `device_id` varchar(128) COLLATE utf8mb4_bin NOT NULL,
  `key_id` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `app_version` varchar(32) COLLATE utf8mb4_bin NOT NULL,
  `policy_revision` bigint(20) unsigned NOT NULL,
  `started_at` bigint(20) NOT NULL,
  `expires_at` bigint(20) NOT NULL,
  `completed_at` bigint(20) DEFAULT NULL,
  `release_id` bigint(20) unsigned DEFAULT NULL,
  `started_by` bigint(20) unsigned NOT NULL,
  PRIMARY KEY (`app_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `binary_integrity_policies` (
  `app_id` bigint(20) unsigned NOT NULL,
  `revision` bigint(20) unsigned NOT NULL,
  `mode` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  PRIMARY KEY (`app_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `binary_integrity_releases` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `app_id` bigint(20) unsigned NOT NULL,
  `measurement_id` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `scheme` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sha256` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `scope` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `arch` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `image_name` varchar(128) COLLATE utf8mb4_bin NOT NULL,
  `app_version` varchar(32) COLLATE utf8mb4_bin NOT NULL,
  `first_seen_at` bigint(20) NOT NULL,
  `last_seen_at` bigint(20) NOT NULL,
  `report_count` bigint(20) unsigned NOT NULL DEFAULT '0',
  `approved` tinyint(3) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_binary_release` (`app_id`,`measurement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `cloud_function_definitions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `app_id` bigint(20) unsigned NOT NULL,
  `function_name` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `title` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `description` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `definition_json` mediumtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` bigint(20) unsigned NOT NULL DEFAULT '1',
  `deleted_at` bigint(20) DEFAULT NULL,
  `created_at` bigint(20) NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_managed_cloud_name` (`app_id`,`function_name`),
  KEY `ix_managed_cloud_app` (`app_id`,`deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `cloud_functions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `app_id` bigint(20) unsigned NOT NULL,
  `function_name` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `enabled` tinyint(3) unsigned NOT NULL DEFAULT '1',
  `allow_free` tinyint(3) unsigned NOT NULL DEFAULT '0',
  `call_count` bigint(20) unsigned NOT NULL DEFAULT '0',
  `error_count` bigint(20) unsigned NOT NULL DEFAULT '0',
  `last_called_at` bigint(20) DEFAULT NULL,
  `created_at` bigint(20) NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cloud_functions_app_function` (`app_id`,`function_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `device_blacklist` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `app_id` bigint(20) unsigned NOT NULL,
  `device_id` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `note` varchar(255) NOT NULL DEFAULT '',
  `created_at` bigint(20) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_device_blacklist` (`app_id`,`device_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `device_presence` (
  `app_id` bigint(20) unsigned NOT NULL,
  `device_id` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `last_seen_at` bigint(20) NOT NULL,
  `ip` varchar(45) NOT NULL DEFAULT '',
  `auth_source` varchar(16) NOT NULL,
  `lease_expires_at` bigint(20) NOT NULL,
  `offline_at` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`app_id`,`device_id`),
  KEY `idx_presence_seen` (`last_seen_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `device_proof_challenges` (
  `nonce_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `app_id` bigint(20) unsigned NOT NULL,
  `device_id` varchar(128) COLLATE utf8mb4_bin NOT NULL,
  `key_id` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `intent` varchar(32) CHARACTER SET ascii NOT NULL,
  `jti_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `token_hash` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `body_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `api_url` varchar(255) COLLATE utf8mb4_bin NOT NULL,
  `issued_at` bigint(20) NOT NULL,
  `expires_at` bigint(20) NOT NULL,
  `used_at` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`nonce_hash`),
  KEY `idx_proof_challenge_expiry` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `device_proof_migrations` (
  `version` varchar(64) CHARACTER SET ascii NOT NULL,
  `applied_at` bigint(20) NOT NULL,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `device_proof_refresh_retries` (
  `app_id` bigint(20) unsigned NOT NULL,
  `key_id` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `old_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `refresh_id` char(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `session_id` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `ciphertext` text CHARACTER SET ascii NOT NULL,
  `expires_at` bigint(20) NOT NULL,
  PRIMARY KEY (`app_id`,`key_id`,`old_hash`,`refresh_id`),
  KEY `idx_proof_refresh_expiry` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `device_proof_replays` (
  `app_id` bigint(20) unsigned NOT NULL,
  `key_id` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `jti_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `expires_at` bigint(20) NOT NULL,
  PRIMARY KEY (`app_id`,`key_id`,`jti_hash`),
  KEY `idx_proof_replay_expiry` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `fa_admin` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `userid` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `password` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fa_admin_userid` (`userid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `fa_agent` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `username` varchar(64) NOT NULL,
  `password` varchar(255) NOT NULL,
  `level` tinyint(4) NOT NULL,
  `parent_id` int(10) unsigned NOT NULL DEFAULT '0',
  `balance` decimal(12,2) NOT NULL DEFAULT '0.00',
  `enabled` tinyint(4) NOT NULL DEFAULT '1',
  `permissions` text,
  `note` varchar(255) NOT NULL DEFAULT '',
  `created_by` varchar(64) NOT NULL DEFAULT '',
  `created_at` int(11) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_agent_username` (`username`),
  KEY `idx_agent_parent` (`parent_id`),
  KEY `idx_agent_level` (`level`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `fa_agent_pricing` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appid` varchar(32) NOT NULL,
  `type` tinyint(3) unsigned NOT NULL,
  `agent_id` int(10) unsigned NOT NULL DEFAULT '0',
  `price` decimal(10,2) NOT NULL DEFAULT '0.00',
  `updated_at` int(10) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_app_type_agent` (`appid`,`type`,`agent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `fa_agent_wallet_log` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `agent_id` int(10) unsigned NOT NULL,
  `change_amount` decimal(12,2) NOT NULL,
  `balance_after` decimal(12,2) NOT NULL,
  `type` varchar(32) NOT NULL,
  `detail` varchar(255) NOT NULL DEFAULT '',
  `operator` varchar(64) NOT NULL DEFAULT '',
  `created_at` int(11) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_wallet_agent` (`agent_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `fa_app` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `appid` bigint(20) unsigned NOT NULL,
  `name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `type` tinyint(3) unsigned NOT NULL DEFAULT '1',
  `xttype` tinyint(3) unsigned NOT NULL DEFAULT '0',
  `xintiao` int(10) unsigned NOT NULL DEFAULT '60',
  `ggtype` tinyint(3) unsigned NOT NULL DEFAULT '0',
  `messeg` text COLLATE utf8mb4_unicode_ci,
  `enabled` int(11) NOT NULL DEFAULT '1',
  `api_url` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `app_version` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '1.0',
  `card_length` tinyint(3) unsigned NOT NULL DEFAULT '15',
  `communication_key_cipher` text COLLATE utf8mb4_unicode_ci,
  `license_mode` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'paid',
  `free_until` bigint(20) DEFAULT NULL,
  `announcement_enabled` tinyint(3) unsigned NOT NULL DEFAULT '0',
  `announcement_title` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `announcement_content` text COLLATE utf8mb4_unicode_ci,
  `announcement_revision` bigint(20) NOT NULL DEFAULT '0',
  `maintenance_started_at` bigint(20) DEFAULT NULL,
  `deleted_at` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fa_app_appid` (`appid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `fa_black` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `udid` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `appid` bigint(20) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_fa_black_app_device` (`appid`,`udid`(128))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `fa_category` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `weigh` bigint(20) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_fa_category_weigh` (`weigh`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `fa_daili` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `daiid` bigint(20) unsigned NOT NULL,
  `appid` bigint(20) unsigned NOT NULL DEFAULT '0',
  `password` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `kmyp` tinyint(3) unsigned NOT NULL DEFAULT '1',
  `kmint` bigint(20) NOT NULL DEFAULT '0',
  `text` text COLLATE utf8mb4_unicode_ci,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fa_daili_daiid` (`daiid`),
  KEY `idx_fa_daili_appid` (`appid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `fa_kami` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `kami` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `appid` bigint(20) unsigned NOT NULL DEFAULT '0',
  `type` tinyint(3) unsigned NOT NULL DEFAULT '1',
  `jh` tinyint(3) unsigned NOT NULL DEFAULT '0',
  `udid` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `addtime` bigint(20) NOT NULL DEFAULT '0',
  `usertime` bigint(20) NOT NULL DEFAULT '0',
  `endtime` bigint(20) NOT NULL DEFAULT '0',
  `daiid` bigint(20) unsigned NOT NULL DEFAULT '0',
  `add_status` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '0',
  `uuid` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `usetime` bigint(20) NOT NULL DEFAULT '0',
  `kmyp` tinyint(3) unsigned NOT NULL DEFAULT '1',
  `web_batch_id` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `web_note` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `deleted_at` bigint(20) DEFAULT NULL,
  `custom_duration_seconds` bigint(20) DEFAULT NULL,
  `frozen_at` bigint(20) DEFAULT NULL,
  `frozen_remaining_seconds` bigint(20) DEFAULT NULL,
  `freeze_source` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `proof_key_id` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `proof_enrollment_allowed` tinyint(4) NOT NULL DEFAULT '0',
  `proof_ever_enrolled` tinyint(4) NOT NULL DEFAULT '0',
  `agent_id` int(10) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fa_kami_card_app` (`kami`,`appid`),
  KEY `idx_fa_kami_app_device_end` (`appid`,`udid`(128),`endtime`),
  KEY `idx_fa_kami_agent_app` (`daiid`,`appid`),
  KEY `idx_fa_kami_app_created` (`appid`,`addtime`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `guard_digest_policies` (
  `app_id` bigint(20) unsigned NOT NULL,
  `revision` bigint(20) unsigned NOT NULL,
  `mode` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  PRIMARY KEY (`app_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `guard_digest_releases` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `app_id` bigint(20) unsigned NOT NULL,
  `measurement_id` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `app_version` varchar(32) COLLATE utf8mb4_bin NOT NULL,
  `build_id` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `arch` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sha256` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `first_seen_at` bigint(20) NOT NULL,
  `last_seen_at` bigint(20) NOT NULL,
  `report_count` bigint(20) unsigned NOT NULL DEFAULT '0',
  `approved` tinyint(3) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_guard_release` (`app_id`,`measurement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `license_sessions` (
  `session_id` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `license_id` bigint(20) unsigned NOT NULL,
  `app_id` bigint(20) unsigned NOT NULL,
  `device_id` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `access_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `refresh_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `access_expires_at` bigint(20) NOT NULL,
  `refresh_expires_at` bigint(20) NOT NULL,
  `created_at` bigint(20) NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  `revoked_at` bigint(20) DEFAULT NULL,
  `proof_key_id` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `protocol_version` int(11) NOT NULL DEFAULT '1',
  `client_profile` varchar(32) NOT NULL DEFAULT 'sdk_v2',
  PRIMARY KEY (`session_id`),
  UNIQUE KEY `uq_license_sessions_access_hash` (`access_hash`),
  UNIQUE KEY `uq_license_sessions_refresh_hash` (`refresh_hash`),
  KEY `idx_license_sessions_license_revoked` (`license_id`,`revoked_at`),
  KEY `idx_license_sessions_app_device` (`app_id`,`device_id`),
  KEY `idx_license_sessions_refresh_expires` (`refresh_expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `standalone_client_profiles` (
  `profile_id` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  `build_id` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  `app_id` bigint NOT NULL,
  `app_version` varchar(32) NOT NULL,
  `artifact_sha256` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `creator` bigint NOT NULL,
  `created_at` bigint NOT NULL,
  `revoked_at` bigint DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `standalone_license_scopes` (
  `session_id` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  `profile_id` char(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `rate_limits` (
  `key_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `failures` int(11) NOT NULL DEFAULT '0',
  `window_start` bigint(20) NOT NULL,
  PRIMARY KEY (`key_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `remote_values` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `app_id` bigint(20) NOT NULL,
  `variable_key` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `value_type` varchar(16) COLLATE utf8mb4_bin NOT NULL DEFAULT 'text',
  `value_content` mediumtext COLLATE utf8mb4_bin NOT NULL,
  `enabled` tinyint(4) NOT NULL DEFAULT '1',
  `revision` bigint(20) unsigned NOT NULL DEFAULT '1',
  `created_at` bigint(20) NOT NULL,
  `updated_at` bigint(20) NOT NULL,
  `deleted_at` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_remote_values_app_key` (`app_id`,`variable_key`),
  KEY `idx_remote_values_app_deleted_updated` (`app_id`,`deleted_at`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `tls_trust_candidates` (
  `candidate_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `app_id` bigint(20) unsigned NOT NULL,
  `admin_id` bigint(20) unsigned NOT NULL,
  `origin` varchar(320) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `spki_sha256` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `certificate_expires_at` bigint(20) NOT NULL,
  `observed_at` bigint(20) NOT NULL,
  `expires_at` bigint(20) NOT NULL,
  `used_at` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`candidate_hash`),
  KEY `ix_tls_candidate_expiry` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tls_trust_policies` (
  `app_id` bigint(20) unsigned NOT NULL,
  `origin` varchar(320) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `revision` bigint(20) unsigned NOT NULL,
  `enabled` tinyint(3) unsigned NOT NULL,
  `current_pin` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `backup_pins_json` text NOT NULL,
  `certificate_expires_at` bigint(20) DEFAULT NULL,
  `observed_at` bigint(20) DEFAULT NULL,
  `updated_at` bigint(20) NOT NULL,
  PRIMARY KEY (`app_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


CREATE TABLE IF NOT EXISTS fa_balance_card_batches (request_id VARCHAR(32) PRIMARY KEY,created_by BIGINT NOT NULL,amount_cents BIGINT NOT NULL,card_count INTEGER NOT NULL,note VARCHAR(255) NOT NULL,expires_at BIGINT NULL,created_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS fa_balance_recharge_cards (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,batch_id VARCHAR(32) NOT NULL,code_hash VARCHAR(64) NOT NULL UNIQUE,code_hint VARCHAR(24) NOT NULL,code_cipher TEXT NOT NULL,amount_cents BIGINT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,created_by BIGINT NOT NULL,created_at BIGINT NOT NULL,expires_at BIGINT NULL,used_by BIGINT NULL,used_at BIGINT NULL,revision BIGINT NOT NULL DEFAULT 1,note VARCHAR(255) NOT NULL,record_tag VARCHAR(64) NOT NULL, KEY ix_balance_card_batch (batch_id,id), KEY ix_balance_card_used (used_by,used_at), KEY ix_balance_card_created (created_at,id), KEY ix_balance_card_state (enabled,used_at,expires_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS fa_balance_card_redemptions (card_id BIGINT PRIMARY KEY,agent_id BIGINT NOT NULL,amount_cents BIGINT NOT NULL,balance_after VARCHAR(32) NOT NULL,created_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS fa_agent_balance_adjustments (request_id VARCHAR(32) PRIMARY KEY,admin_id BIGINT NOT NULL,agent_id BIGINT NOT NULL,amount_cents BIGINT NOT NULL,note VARCHAR(200) NOT NULL,balance_after VARCHAR(32) NOT NULL,created_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS tool_auth_sessions (account_id BIGINT PRIMARY KEY,device_public VARCHAR(64) NOT NULL,token_hash CHAR(64) NOT NULL,credential_version CHAR(64) NOT NULL,username VARCHAR(128) NOT NULL,last_active BIGINT NOT NULL,expires_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS tool_auth_nonces (nonce_hash CHAR(64) PRIMARY KEY,expires_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS tool_account_profiles (admin_id BIGINT PRIMARY KEY,avatar_jpeg MEDIUMBLOB NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
